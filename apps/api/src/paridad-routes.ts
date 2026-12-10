import { Hono } from 'hono';
import { z } from 'zod';
import { requirePermission } from './auth';
import { Store } from './store';
import { borradorWorknet, cargarHistorial } from './worknet-draft';
import { aplicarCoincidencias, claveProducto } from './coincidencias';
import { clienteAprendido, guardarClienteAprendido } from './cliente-aprendido';
import { parejaConsolidada } from './consolidadas';
import { asignarOrden, registrarUsuario, responsables, usuariosApp, type Responsable } from './asignacion';
import { CODIGO_WORKNET as CODIGO_WORKNET_ESTRICTO, explorarCatalogoQms } from './loyal-qms';
import { fuenteCorreo } from './expo-routes';
import type { Bindings, AppVariables } from './types';
import { loyalConfigurado } from './loyal';
import { synchronizeLoyal, proximaRevisionLoyal } from './loyal-sync';
import { sincronizarCatalogoLoyal, fichasDeProducto } from './loyal-catalogo';

/** Incoterms que se cargan en Worknet (desplegable del borrador). */
export const INCOTERMS = ['FCA', 'FOB', 'EXW'] as const;

/**
 * Pantallas de resumen, fichas técnicas, rutinas, ahorro e impacto. Todo se calcula con datos
 * reales de la base. Donde hace falta un supuesto (valor hora, minutos por OC, SLA de fichas),
 * lo carga un administrador; si no está cargado, se informa "sin configurar" en lugar de inventarlo.
 */
const routes = new Hono<{ Bindings: Bindings; Variables: AppVariables }>();
const fail = (c: any, e: unknown) => {
  const m = String((e as Error)?.message || e);
  return c.json({ error: m.slice(0, 200) }, m === 'FORBIDDEN' ? 403 : m === 'NOT_FOUND' ? 404 : 400);
};

// ───────────────────────── Ajustes (supuestos cargados por administradores)
export const AJUSTES = {
  ahorro_minutos_por_oc: { min: 1, max: 600, label: 'Minutos de trabajo manual por OC' },
  ahorro_valor_hora_usd: { min: 1, max: 1000, label: 'Valor hora (USD)' },
  fichas_sla_dias: { min: 1, max: 90, label: 'SLA de fichas por etapa (días)' },
} as const;
type ClaveAjuste = keyof typeof AJUSTES;

async function leerAjustes(env: Bindings): Promise<Record<ClaveAjuste, number | null>> {
  const rows = (await env.DB.prepare('SELECT key, value FROM expo_settings').all<{ key: string; value: string }>()).results ?? [];
  const m = new Map(rows.map((r) => [r.key, Number(r.value)]));
  return Object.fromEntries(Object.keys(AJUSTES).map((k) => [k, Number.isFinite(m.get(k)) ? m.get(k)! : null])) as Record<ClaveAjuste, number | null>;
}

routes.get('/expo/ajustes', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.read');
    const v = await leerAjustes(c.env);
    return c.json(Object.entries(AJUSTES).map(([key, d]) => ({ key, label: d.label, min: d.min, max: d.max, value: v[key as ClaveAjuste] })));
  } catch (e) { return fail(c, e); }
});

routes.put('/expo/ajustes/:key', async (c) => {
  try {
    requirePermission(c.get('actor'), 'admin.agent');
    const key = z.enum(Object.keys(AJUSTES) as [ClaveAjuste, ...ClaveAjuste[]]).parse(c.req.param('key'));
    const d = AJUSTES[key];
    const { value } = z.object({ value: z.number().min(d.min).max(d.max) }).parse(await c.req.json());
    const antes = await c.env.DB.prepare('SELECT value FROM expo_settings WHERE key = ?').bind(key).first<{ value: string }>();
    await c.env.DB.prepare(`INSERT INTO expo_settings(key,value,updated_by,updated_at) VALUES (?,?,?,CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_by=excluded.updated_by, updated_at=CURRENT_TIMESTAMP`).bind(key, String(value), c.get('actor').subject).run();
    await new Store(c.env).audit(c.get('actor').subject, 'settings.updated', 'expo_setting', key, { before: antes?.value ?? null, after: value });
    return c.json({ ok: true });
  } catch (e) { return fail(c, e); }
});

// ───────────────────────── Datos por OC: formato, valor, mercado
const etiquetaFormato = (mime: string | null) => {
  if (!mime) return 'Sin documento';
  if (mime === 'application/pdf') return 'PDF';
  if (/sheet|excel|csv/.test(mime)) return mime === 'text/csv' ? 'CSV' : 'Excel';
  if (/word/.test(mime)) return 'Word';
  if (mime.startsWith('image/')) return 'Imagen';
  if (mime.startsWith('text/')) return 'Texto';
  return 'Otro';
};

/** Ficha que frena una OC bloqueada: estado en la OC y, si se sigue internamente, etapa y desde cuándo. */
type FichaQueFrena = { sku: string; estado: string; estadoLoyal: string | null; etapa: string | null; etapaDesde: string | null };
type FilaOrden = { id: string; status: string; client: string | null; origin: string; formato: string; valor: number | null; moneda: string | null; mercado: string; lineas: number;
  statusSince: string | null; frenadaPor: FichaQueFrena[]; responsable?: Responsable };

/** Formato del documento, valor total, moneda y mercado de cada OC (para bandeja y resumen). */
export async function datosOrdenes(env: Bindings): Promise<FilaOrden[]> {
  const ordenes = (await env.DB.prepare('SELECT id, status, client, origin, COALESCE(status_since, updated_at, received_at) status_since FROM orders ORDER BY received_at DESC LIMIT 1000')
    .all<{ id: string; status: string; client: string | null; origin: string; status_since: string | null }>()).results ?? [];
  if (!ordenes.length) return [];
  // Solo para OC bloqueadas: qué códigos no tienen ficha aprobada (uno por código, en el orden de la OC).
  const frenos = (await env.DB.prepare(`SELECT l.order_id, l.sku, l.technical_status estado, l.loyal_state estado_loyal, f.stage etapa, f.stage_since etapa_desde
      FROM order_lines l JOIN orders o ON o.id = l.order_id LEFT JOIN fichas_seguimiento f ON f.sku = l.sku
      WHERE o.status = 'blocked' AND l.technical_status <> 'approved' ORDER BY l.order_id, l.sort_order`)
    .all<{ order_id: string; sku: string; estado: string; estado_loyal: string | null; etapa: string | null; etapa_desde: string | null }>()).results ?? [];
  const frenosPorOrden = new Map<string, FichaQueFrena[]>();
  for (const f of frenos) {
    const lista = frenosPorOrden.get(f.order_id) ?? [];
    const sku = f.sku || '(sin código)';
    if (!lista.some((x) => x.sku === sku)) lista.push({ sku, estado: f.estado, estadoLoyal: f.estado_loyal ?? null, etapa: f.etapa, etapaDesde: f.etapa_desde });
    frenosPorOrden.set(f.order_id, lista);
  }
  const docs = (await env.DB.prepare('SELECT order_id, mime_type FROM documents ORDER BY created_at').all<{ order_id: string; mime_type: string }>()).results ?? [];
  const lineas = (await env.DB.prepare(`SELECT order_id, COUNT(*) n, SUM(CASE WHEN unit_price IS NOT NULL THEN quantity * unit_price END) valor,
      MAX(currency) moneda, MIN(sku) sku FROM order_lines GROUP BY order_id`).all<{ order_id: string; n: number; valor: number | null; moneda: string | null; sku: string | null }>()).results ?? [];
  const mercadosPorNombre = new Map(((await env.DB.prepare(`SELECT lower(client_name) k, market FROM customer_price_lists WHERE market <> ''`).all<{ k: string; market: string }>()).results ?? []).map((r) => [r.k, r.market]));
  const mercadosPorLista = new Map(((await env.DB.prepare(`SELECT a.order_id, p.market FROM order_price_list_assignments a JOIN customer_price_lists p ON p.primary_list_code = a.list_code WHERE p.market <> ''`).all<{ order_id: string; market: string }>()).results ?? []).map((r) => [r.order_id, r.market]));
  // Código de cliente Worknet (p. ej. 980637EXP) → su lista de precios en el historial → mercado de esa lista.
  const listas = (await env.DB.prepare(`SELECT primary_list_code k, market FROM customer_price_lists WHERE market <> ''`).all<{ k: string; market: string }>()).results ?? [];
  const mercadosDeLista = new Map<string, Set<string>>();
  for (const x of listas) mercadosDeLista.set(x.k, (mercadosDeLista.get(x.k) ?? new Set()).add(x.market));
  const historial = await cargarHistorial(env);
  const mercadoPorCodigoCliente = (codigo: string | null) => {
    const lista = codigo ? historial.clients.get(codigo.trim())?.priceListCode : undefined;
    const m = lista ? mercadosDeLista.get(lista) : undefined;
    return m && m.size === 1 ? [...m][0] : undefined; // ambiguo → no se elige
  };
  const docPorOrden = new Map<string, string>();
  for (const d of docs) if (!docPorOrden.has(d.order_id)) docPorOrden.set(d.order_id, d.mime_type);
  const lin = new Map(lineas.map((l) => [l.order_id, l]));
  const skus = [...new Set(lineas.map((l) => l.sku).filter(Boolean))] as string[];
  const mercadoSku = new Map<string, string>();
  for (let i = 0; i < skus.length; i += 50) {
    const lote = skus.slice(i, i + 50);
    const r = (await env.DB.prepare(`SELECT code, market FROM worknet_product_catalog WHERE market IS NOT NULL AND market <> '' AND code IN (${lote.map(() => '?').join(',')})`).bind(...lote).all<{ code: string; market: string }>()).results ?? [];
    for (const x of r) mercadoSku.set(x.code, x.market);
  }
  const filas = ordenes.map((o) => {
    const l = lin.get(o.id);
    const mercado = (o.client && mercadosPorNombre.get(o.client.toLowerCase())) || mercadosPorLista.get(o.id) || mercadoPorCodigoCliente(o.client) || (l?.sku && mercadoSku.get(l.sku)) || 'Sin identificar';
    return { id: o.id, status: o.status, client: o.client, origin: o.origin, formato: etiquetaFormato(docPorOrden.get(o.id) ?? null), valor: l?.valor != null ? Math.round(l.valor * 100) / 100 : null, moneda: l?.moneda ?? null, mercado, lineas: Number(l?.n ?? 0),
      statusSince: o.status_since, frenadaPor: frenosPorOrden.get(o.id) ?? [] };
  });
  const resp = await responsables(env, filas);
  return filas.map((x) => ({ ...x, responsable: resp.get(x.id) }));
}

routes.get('/expo/ordenes-datos', async (c) => {
  try { requirePermission(c.get('actor'), 'orders.read'); return c.json(await datosOrdenes(c.env)); } catch (e) { return fail(c, e); }
});

// ───────────────────────── Exploración de Loyal como catálogo (SOLO LECTURA, solo administradores)
routes.get('/expo/loyal/explorar', async (c) => {
  try {
    requirePermission(c.get('actor'), 'loyal.explore'); // solo admin ('*')
    const q = z.object({ q: z.string().trim().min(1).max(60), start: z.coerce.number().int().min(0).max(100000).default(0), length: z.coerce.number().int().min(1).max(10000).default(50), variante: z.coerce.number().int().min(0).max(7).default(0), resumen: z.boolean().default(false) })
      .parse({ q: c.req.query('q'), start: c.req.query('start') ?? undefined, length: c.req.query('length') ?? undefined, variante: c.req.query('variante') ?? undefined, resumen: c.req.query('resumen') === '1' });
    const r0 = await explorarCatalogoQms(c.env, q.q, q.start, q.length, q.variante);
    // resumen=1: sin las filas (para pedidos grandes), con cuántas son fichas de producto.
    const r = q.resumen && r0.ok ? { ...r0, filas: r0.filas.slice(0, 5), fichasDeProducto: fichasDeProducto(r0.filas).length, clientes: new Set(fichasDeProducto(r0.filas).map((f) => f.sufijo)).size } : r0;
    await new Store(c.env).audit(c.get('actor').subject, 'loyal.explored', 'loyal', q.q, { start: q.start, length: q.length, ok: r.ok });
    return c.json(r);
  } catch (e) { return fail(c, e); }
});

// ───────────────────────── "Mis clientes": cada usuario se asigna los mercados que atiende (preferencia de vista, no permiso)
routes.get('/expo/mis-clientes', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.read');
    const yo = c.get('actor').subject;
    await registrarUsuario(c.env, yo, c.get('actor').displayName);
    const [mios, todos, disponibles] = await Promise.all([
      c.env.DB.prepare('SELECT mercado FROM usuario_clientes WHERE actor_subject = ? ORDER BY mercado').bind(yo).all<{ mercado: string }>().then((r) => (r.results ?? []).map((x) => x.mercado)).catch(() => [] as string[]),
      c.env.DB.prepare('SELECT mercado, COUNT(*) n FROM usuario_clientes WHERE actor_subject <> ? GROUP BY mercado').bind(yo).all<{ mercado: string; n: number }>().then((r) => r.results ?? []).catch(() => []),
      datosOrdenes(c.env).then((f) => f.map((x) => x.mercado)),
    ]);
    const listas = (await c.env.DB.prepare(`SELECT DISTINCT market FROM customer_price_lists WHERE market <> ''`).all<{ market: string }>().catch(() => ({ results: [] as { market: string }[] }))).results ?? [];
    const otros = new Map(todos.map((x) => [x.mercado, Number(x.n)]));
    const nombres = [...new Set([...listas.map((x) => x.market), ...disponibles, ...mios])].filter((m) => m && m !== 'Sin identificar').sort((a, b) => a.localeCompare(b));
    return c.json({ mios, mercados: nombres.map((m) => ({ mercado: m, otrosUsuarios: otros.get(m) ?? 0 })) });
  } catch (e) { return fail(c, e); }
});
// ───────────────────────── Responsable de cada OC: se puede pasar a otro usuario de la app
routes.get('/expo/usuarios', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.read');
    await registrarUsuario(c.env, c.get('actor').subject, c.get('actor').displayName);
    return c.json({ yo: c.get('actor').subject, usuarios: await usuariosApp(c.env) });
  } catch (e) { return fail(c, e); }
});
routes.post('/expo/ordenes/:id/asignar', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.write');
    const actor = c.get('actor'), id = c.req.param('id');
    const b = z.object({ subject: z.string().trim().min(1).max(200), nota: z.string().trim().max(300).optional() }).parse(await c.req.json());
    const o = await c.env.DB.prepare('SELECT id FROM orders WHERE id = ?').bind(id).first();
    if (!o) return c.json({ error: 'La OC no existe' }, 404);
    const destino = (await usuariosApp(c.env)).find((u) => u.subject === b.subject);
    if (!destino) return c.json({ error: 'Ese usuario todavía no entró a la app' }, 400);
    await asignarOrden(c.env, id, destino.subject, actor.subject, b.nota || null);
    await new Store(c.env).audit(actor.subject, 'order.reassigned', 'order', id, { a: destino.nombre, nota: b.nota ?? null });
    return c.json({ ok: true, responsable: destino });
  } catch (e) { return fail(c, e); }
});
routes.put('/expo/mis-clientes', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.read');
    const yo = c.get('actor').subject;
    const b = z.object({ mercados: z.array(z.string().trim().min(1).max(120)).max(200) }).parse(await c.req.json());
    const mercados = [...new Set(b.mercados)];
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM usuario_clientes WHERE actor_subject = ?').bind(yo),
      ...mercados.map((m) => c.env.DB.prepare('INSERT INTO usuario_clientes(actor_subject, mercado) VALUES (?, ?)').bind(yo, m)),
    ]);
    await new Store(c.env).audit(yo, 'user.clients_updated', 'user', yo, { mercados });
    return c.json({ mios: mercados });
  } catch (e) { return fail(c, e); }
});

// ───────────────────────── Ahorro (horas liberadas con supuestos cargados)
const PROCESADAS = ['review', 'blocked', 'approved', 'csv_generated', 'completed'];
async function calcularAhorro(env: Bindings) {
  const a = await leerAjustes(env);
  const meses = (await env.DB.prepare(`SELECT substr(received_at,1,7) mes, COUNT(*) n FROM orders WHERE status IN (${PROCESADAS.map(() => '?').join(',')}) GROUP BY 1 ORDER BY 1`).bind(...PROCESADAS).all<{ mes: string; n: number }>()).results ?? [];
  const total = meses.reduce((s, m) => s + Number(m.n), 0);
  const configurado = a.ahorro_minutos_por_oc !== null && a.ahorro_valor_hora_usd !== null;
  const horas = a.ahorro_minutos_por_oc !== null ? Math.round((total * a.ahorro_minutos_por_oc) / 6) / 10 : null;
  const usd = horas !== null && a.ahorro_valor_hora_usd !== null ? Math.round(horas * a.ahorro_valor_hora_usd) : null;
  return {
    configurado, supuestos: { minutosPorOc: a.ahorro_minutos_por_oc, valorHoraUsd: a.ahorro_valor_hora_usd },
    ocProcesadas: total, horasLiberadas: horas, ahorroUsd: usd,
    porMes: meses.map((m) => ({ mes: m.mes, oc: Number(m.n), horas: a.ahorro_minutos_por_oc !== null ? Math.round((Number(m.n) * a.ahorro_minutos_por_oc) / 6) / 10 : null })),
    nota: 'Estimación: OC procesadas por la plataforma × minutos manuales por OC × valor hora. Los supuestos los carga un administrador; no es una medición contra el ERP.',
  };
}
routes.get('/expo/ahorro', async (c) => {
  try { requirePermission(c.get('actor'), 'orders.read'); return c.json(await calcularAhorro(c.env)); } catch (e) { return fail(c, e); }
});

// ───────────────────────── Resumen (tablero)
const textoAccion: Record<string, string> = {
  'email.imported_manually': 'Correo importado', 'graph.message_received': 'Correo recibido del buzón', 'order.line_corrected': 'Línea corregida',
  'order.approved': 'OC aprobada', 'csv.generated': 'CSV generado', 'csv.draft_downloaded': 'Borrador CSV descargado', 'erp.manual_upload_confirmed': 'Carga manual confirmada',
  'loyal.checked': 'Consulta a Loyal', 'loyal.scheduled_check': 'Revalidación de Loyal', 'loyal.sync_run': 'Revalidación de Loyal', 'loyal.order_unblocked': 'OC desbloqueada: fichas Cumplida en Loyal', 'loyal.order_blocked': 'OC bloqueada por una ficha en Loyal', 'loyal.catalog_synced': 'Catálogo de fichas de Loyal actualizado', 'ficha.stage_changed': 'Ficha cambió de etapa', 'ficha.design_requested': 'Pedido a Diseño registrado',
  'worknet.history_imported': 'Historial Worknet cargado', 'ai.budget_updated': 'Presupuesto de IA modificado', 'settings.updated': 'Ajuste modificado',
  'csv.draft_prepared': 'Borrador CSV preparado', 'csv.draft_failed': 'No se pudo preparar el borrador',
  'document.extracted': 'Documento leído', 'document.uploaded': 'Documento adjuntado', 'document.retry_requested': 'Reproceso pedido', 'email.original_archived': 'Correo original archivado',
  'email.archive_pending': 'Correo original sin archivar', 'order.created': 'OC registrada', 'order.corrected': 'OC corregida', 'order.price_list_selected': 'Lista de precios confirmada',
  'erp.masters_imported': 'Maestros del ERP importados', 'agent.created': 'Agente creado', 'agent.updated': 'Agente modificado', 'agent.instructions_versioned': 'Instrucciones del agente actualizadas',
  'agent.smoke_test': 'Prueba de IA', 'catalog.created': 'Producto agregado al maestro', 'catalog.updated': 'Producto del maestro modificado', 'price_list.created': 'Lista de precios creada',
  'price_list.updated': 'Lista de precios modificada', 'order.client_chosen': 'Cliente de la OC elegido por una persona', 'order.reassigned': 'OC pasada a otro usuario', 'csv.daily_downloaded': 'CSV del día del cliente descargado', 'csv.worknet_format_validated': 'Formato Worknet validado', 'graph.manual_poll': 'Consulta manual del buzón', 'csv.draft_edited': 'Borrador CSV corregido', 'user.clients_updated': 'Clientes asignados actualizados', 'allocations.imported': 'Histórico de allocations actualizado', 'order.products_matched': 'Productos traducidos a códigos Worknet', 'order.products_rematched': 'Códigos recalculados con el histórico', 'order.products_match_failed': 'No se pudieron traducir los productos',
};
const esDolar = (m?: string | null) => !m || /^(USD|US\$|U\$S|DOLAR(ES)?)$/i.test(m.trim());
routes.get('/expo/resumen', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.read');
    const env = c.env;
    const filas = await datosOrdenes(env);
    await sincronizarFichas(env, 'system').catch(() => 0);
    const hoy = new Date().toISOString().slice(0, 10);
    const [hoyN, csvs, actividad, ahorro, fichas] = await Promise.all([
      env.DB.prepare('SELECT COUNT(*) n FROM orders WHERE substr(received_at,1,10) = ?').bind(hoy).first<{ n: number }>(),
      env.DB.prepare('SELECT COUNT(*) n FROM generated_csvs').first<{ n: number }>(),
      env.DB.prepare('SELECT action, resource_type, resource_id, actor_subject, occurred_at, details FROM audit_events ORDER BY occurred_at DESC LIMIT 60').all<any>(),
      calcularAhorro(env),
      env.DB.prepare(`SELECT COUNT(*) n FROM fichas_seguimiento WHERE stage <> 'completa'`).first<{ n: number }>().catch(() => ({ n: 0 })),
    ]);
    const cuenta = (s: string[]) => filas.filter((f) => s.includes(f.status)).length;
    const porMercado = new Map<string, { mercado: string; oc: number; valor: number }>();
    for (const f of filas) {
      const m = porMercado.get(f.mercado) ?? { mercado: f.mercado, oc: 0, valor: 0 };
      m.oc++; m.valor += f.valor ?? 0; porMercado.set(f.mercado, m);
    }
    const bloqueadas = filas.filter((f) => f.status === 'blocked');
    return c.json({
      kpis: {
        recibidas: filas.length, hoy: Number(hoyN?.n ?? 0), procesadas: cuenta(PROCESADAS), enRevision: cuenta(['review']), bloqueadas: bloqueadas.length,
        csvGenerados: Number(csvs?.n ?? 0), fichasAbiertas: Number(fichas?.n ?? 0), horasLiberadas: ahorro.horasLiberadas, ahorroUsd: ahorro.ahorroUsd, ahorroConfigurado: ahorro.configurado,
      },
      porMercado: [...porMercado.values()].sort((a, b) => b.oc - a.oc).map((m) => ({ ...m, valor: Math.round(m.valor) })),
      cuelloDeBotella: { ocBloqueadas: bloqueadas.length, // Solo se suman OC en dólares: mezclar pesos con dólares da un número sin sentido.
      valorInmovilizado: Math.round(bloqueadas.filter((f) => esDolar(f.moneda)).reduce((s, f) => s + (f.valor ?? 0), 0)), otrasMonedas: bloqueadas.filter((f) => f.valor !== null && !esDolar(f.moneda)).length, sinPrecio: bloqueadas.filter((f) => f.valor === null).length },
      // Sin repetir el mismo evento en fila (p. ej. la revalidación automática de Loyal).
      actividad: (actividad.results ?? []).map((a: any) => ({ cuando: a.occurred_at, texto: textoAccion[a.action] ?? a.action, actor: a.actor_subject, recurso: a.resource_type, id: a.resource_id }))
        .filter((a: any, i: number, xs: any[]) => i === 0 || xs[i - 1].texto !== a.texto).slice(0, 12),
    });
  } catch (e) { return fail(c, e); }
});

// ───────────────────────── Vista de una OC para el panel lateral (correo + extracción + coincidencias)
routes.get('/expo/ordenes/:id/vista', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.read');
    const id = z.string().uuid().parse(c.req.param('id'));
    const env = c.env;
    const o = await env.DB.prepare('SELECT id, order_number, client, issued_at, received_at, status, origin, notes FROM orders WHERE id = ?').bind(id).first<any>();
    if (!o) throw new Error('NOT_FOUND');
    const lineas = (await env.DB.prepare(`SELECT l.id, l.sku, l.description, l.quantity, l.unit, l.unit_price, l.currency, l.technical_status, l.loyal_state, l.client_sku, l.match_code, l.match_confidence, l.match_candidates, l.price_source,
        h.producto, h.cosecha, (SELECT k.titulo FROM catalogo_loyal k WHERE k.codigo = trim(l.sku)) nombre_loyal FROM order_lines l LEFT JOIN historial_productos h ON h.codigo = l.sku WHERE l.order_id = ? ORDER BY l.sort_order`).bind(id).all<any>().catch(async () =>
      env.DB.prepare('SELECT id, sku, description, quantity, unit, unit_price, currency, technical_status FROM order_lines WHERE order_id = ? ORDER BY sort_order').bind(id).all<any>())).results ?? [];
    const datos = (await datosOrdenes(env)).find((d) => d.id === id);
    const rec = await env.DB.prepare('SELECT sender_address, subject, received_at FROM received_emails WHERE order_id = ? LIMIT 1').bind(id).first<any>();
    const docs = (await env.DB.prepare('SELECT id, original_filename, mime_type FROM documents WHERE order_id = ? ORDER BY created_at').bind(id).all<any>()).results ?? [];
    // Correo original archivado (.eml): solo lectura, se muestra un extracto.
    let correo: { de: string | null; asunto: string | null; fecha: string | null; adjuntos: string[]; texto: string } | null = null;
    try {
      const eml = await env.DOCS.get(`emails/${id}/original.eml`);
      if (eml) {
        const { default: PostalMime } = await import('postal-mime');
        const m = await PostalMime.parse(new Uint8Array(await eml.arrayBuffer()));
        correo = { de: m.from ? `${m.from.name ? m.from.name + ' ' : ''}<${m.from.address}>` : null, asunto: m.subject ?? null, fecha: m.date ? new Date(m.date).toISOString() : null,
          adjuntos: m.attachments.filter((a) => a.disposition !== 'inline').map((a) => a.filename ?? 'adjunto'), texto: (m.text ?? '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1500) };
      }
    } catch { correo = null; }
    // Correos del lector de Outlook: se guardó remitente, asunto y texto (el .msg original queda aparte).
    if (!correo) { try { const j = await env.DOCS.get(`emails/${id}/correo.json`); if (j) { const x = JSON.parse(await j.text()); correo = { de: x.de ?? null, asunto: x.asunto ?? null, fecha: x.fecha ?? null, adjuntos: x.adjuntos ?? [], texto: String(x.texto ?? '').slice(0, 1500) }; } } catch { /* sin datos */ } }
    if (!correo && rec) correo = { de: rec.sender_address, asunto: rec.subject, fecha: rec.received_at, adjuntos: docs.map((d: any) => d.original_filename), texto: '' };
    const total = lineas.reduce((s: number, l: any) => s + (l.unit_price !== null ? Number(l.quantity) * Number(l.unit_price) : 0), 0);
    return c.json({
      orden: { ...o, mercado: datos?.mercado ?? 'Sin identificar', formato: datos?.formato ?? '—', valor: datos?.valor ?? null, moneda: datos?.moneda ?? null },
      correo, documentos: docs, total: Math.round(total * 100) / 100,
      clienteElegido: await clienteAprendido(env, id),
      consolidadaCon: await parejaConsolidada(env, id),
      lineas: lineas.map((l: any) => {
        let cand: any = null; try { cand = l.match_candidates ? JSON.parse(l.match_candidates) : null; } catch { cand = null; }
        const estado = l.technical_status === 'approved' ? 'lista' : l.technical_status === 'rejected' ? 'ficha_rechazada' : l.technical_status === 'missing' ? 'falta_ficha'
          : l.match_code && l.sku !== l.match_code ? 'a_confirmar' : !/^\d{2,5}-\d{2}-\d{3}$/.test(String(l.sku).trim()) ? 'sin_codigo' : 'ficha_sin_confirmar';
        return { id: l.id, productoOc: l.client_sku && l.client_sku !== l.sku ? `${l.description || l.client_sku}` : l.description || l.sku, codigoOc: l.client_sku ?? null, codigo: l.sku, sugerido: l.match_code ?? null,
          confianza: l.match_confidence ?? null, motivo: cand?.motivo ?? null, candidatos: cand?.candidatos ?? [], productoWorknet: l.producto ?? null, cosecha: l.cosecha ?? null,
          cajas: Number(l.quantity), precio: l.unit_price, moneda: l.currency, origenPrecio: l.price_source ?? null, estado, estadoLoyal: l.loyal_state ?? null, nombreLoyal: l.nombre_loyal ?? null };
      }),
    });
  } catch (e) { return fail(c, e); }
});

/** Clientes de Catena conocidos (del histórico), para elegir "¿De qué cliente es esta OC?". */
routes.get('/expo/clientes-conocidos', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.read');
    const r = await c.env.DB.prepare('SELECT cliente, sufijo, MAX(veces) veces FROM historial_clientes WHERE sufijo IS NOT NULL GROUP BY sufijo, cliente ORDER BY veces DESC').all<{ cliente: string; sufijo: string; veces: number }>();
    return c.json((r.results ?? []).map((x) => ({ cliente: x.cliente, sufijo: x.sufijo })));
  } catch (e) { return fail(c, e); }
});

/** Una persona dice de qué cliente es la OC: queda aprendido (nombre/remitente) y se recalculan los códigos. */
routes.post('/expo/ordenes/:id/cliente', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.write');
    const id = z.string().uuid().parse(c.req.param('id'));
    const { sufijo } = z.object({ sufijo: z.string().regex(/^\d{3}$/) }).parse(await c.req.json());
    const o = await c.env.DB.prepare('SELECT status FROM orders WHERE id = ?').bind(id).first<{ status: string }>();
    if (!o) throw new Error('NOT_FOUND');
    if (['approved', 'csv_generated', 'completed'].includes(o.status)) return c.json({ error: 'La OC ya fue aprobada: no se cambia el cliente' }, 409);
    const cli = await c.env.DB.prepare('SELECT cliente FROM historial_clientes WHERE sufijo = ? ORDER BY veces DESC LIMIT 1').bind(sufijo).first<{ cliente: string }>();
    if (!cli) return c.json({ error: 'Ese cliente no está en el histórico' }, 400);
    const actor = c.get('actor').subject;
    const claves = await guardarClienteAprendido(c.env, id, sufijo, cli.cliente, actor);
    const r = await aplicarCoincidencias(c.env, id);
    await new Store(c.env).audit(actor, 'order.client_chosen', 'order', id, { ...r, sufijo, cliente: cli.cliente, claves });
    return c.json({ ...r, cliente: cli.cliente, sufijo });
  } catch (e) { return fail(c, e); }
});

/** Vuelve a traducir los productos de una OC con el histórico (p. ej. después de cargar un histórico nuevo). */
routes.post('/expo/ordenes/:id/recalcular-codigos', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.write');
    const id = z.string().uuid().parse(c.req.param('id'));
    const o = await c.env.DB.prepare('SELECT status FROM orders WHERE id = ?').bind(id).first<{ status: string }>();
    if (!o) throw new Error('NOT_FOUND');
    if (['approved', 'csv_generated', 'completed'].includes(o.status)) return c.json({ error: 'La OC ya fue aprobada: no se recalculan sus códigos' }, 409);
    const r = await aplicarCoincidencias(c.env, id);
    await new Store(c.env).audit(c.get('actor').subject, 'order.products_rematched', 'order', id, r);
    return c.json(r);
  } catch (e) { return fail(c, e); }
});

/**
 * Corrección manual de una celda del borrador Worknet (fila -1 = toda la OC). Código, cajas y precio
 * se corrigen en la línea de la OC; el resto (depósito, incoterm, contenedor, % desc., observaciones…) acá.
 */
/**
 * Una persona elige (o escribe) el código Worknet de una línea. Se aplica a la línea y queda
 * aprendido para los próximos pedidos de ese cliente (equivalencias_producto).
 */
async function asignarCodigoLinea(env: Bindings, id: string, lineId: string, codigo: string, actor: string, clienteOc: string | null) {
  const l = await env.DB.prepare('SELECT sku, description, client_sku FROM order_lines WHERE id = ? AND order_id = ?').bind(lineId, id)
    .first<{ sku: string; description: string; client_sku: string | null }>();
  if (!l) throw new Error('NOT_FOUND');
  const h = await env.DB.prepare('SELECT producto, ultimo_precio, moneda FROM historial_productos WHERE codigo = ?').bind(codigo)
    .first<{ producto: string; ultimo_precio: number | null; moneda: string | null }>().catch(() => null);
  const cat = h ? null : await env.DB.prepare('SELECT description FROM worknet_product_catalog WHERE code = ?').bind(codigo).first<{ description: string }>().catch(() => null);
  const original = l.client_sku ?? l.sku;
  const cambios: Record<string, unknown> = {
    client_sku: original, sku: codigo, match_code: codigo, match_confidence: 1, technical_status: 'unknown', loyal_state: null,
    match_candidates: JSON.stringify({ motivo: 'Elegido por una persona (queda aprendido para este cliente)', candidatos: [] }),
  };
  if (h?.ultimo_precio != null) { cambios.unit_price = h.ultimo_precio; cambios.currency = h.moneda ?? 'USD'; cambios.price_source = 'historial'; }
  const keys = Object.keys(cambios);
  await env.DB.batch([
    env.DB.prepare(`UPDATE order_lines SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => cambios[k] as any), lineId),
    env.DB.prepare('UPDATE orders SET updated_at = ? WHERE id = ?').bind(new Date().toISOString(), id),
    env.DB.prepare(`INSERT INTO equivalencias_producto(cliente,codigo_cliente,codigo_worknet,descripcion,actor) VALUES (?,?,?,?,?)
      ON CONFLICT(cliente,codigo_cliente) DO UPDATE SET codigo_worknet=excluded.codigo_worknet, descripcion=excluded.descripcion, actor=excluded.actor,
      veces=CASE WHEN equivalencias_producto.codigo_worknet=excluded.codigo_worknet THEN equivalencias_producto.veces+1 ELSE 1 END, actualizado=CURRENT_TIMESTAMP`)
      .bind((clienteOc ?? '').trim(), claveProducto(original), codigo, (l.description || '').slice(0, 200), actor),
  ]);
  await new Store(env).audit(actor, 'order.line_code_chosen', 'order', id, { lineId, codigoCliente: original, codigo, anterior: l.sku });
  return { producto: h?.producto ?? cat?.description ?? null, aviso: h || cat ? null : 'El código no figura en el catálogo ni en el histórico: verificalo antes de aprobar' };
}
const CODIGO_INVALIDO = 'Código Worknet inválido (ej.: 5964-25-248)';
const OC_CERRADA = ['approved', 'csv_generated', 'completed'];

routes.post('/expo/ordenes/:id/lineas/:lineId/codigo', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.write');
    const id = z.string().uuid().parse(c.req.param('id')), lineId = z.string().uuid().parse(c.req.param('lineId'));
    const p = z.object({ codigo: z.string().trim().toUpperCase().regex(CODIGO_WORKNET_ESTRICTO) }).safeParse(await c.req.json().catch(() => null));
    if (!p.success) return c.json({ error: CODIGO_INVALIDO }, 400);
    const o = await c.env.DB.prepare('SELECT status, client FROM orders WHERE id = ?').bind(id).first<{ status: string; client: string | null }>();
    if (!o) throw new Error('NOT_FOUND');
    if (OC_CERRADA.includes(o.status)) return c.json({ error: 'La OC ya fue aprobada: el código no se puede cambiar' }, 409);
    const r = await asignarCodigoLinea(c.env, id, lineId, p.data.codigo, c.get('actor').subject, o.client);
    return c.json({ ok: true, codigo: p.data.codigo, ...r });
  } catch (e) { return fail(c, e); }
});

routes.put('/expo/ordenes/:id/borrador', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.write');
    const id = z.string().uuid().parse(c.req.param('id'));
    const b = z.object({ fila: z.number().int().min(-1).max(500), columna: z.number().int().min(0).max(21), valor: z.string().trim().max(500).nullable() }).parse(await c.req.json());
    if (b.columna === 11 && b.valor !== null && !['77', '15'].includes(b.valor)) return c.json({ error: 'El depósito debe ser 77 (Vista Flores) o 15 (Junín)' }, 400);
    if (b.columna === 18 && b.valor !== null && !(INCOTERMS as readonly string[]).includes(b.valor.trim().toUpperCase())) return c.json({ error: `El incoterm debe ser ${INCOTERMS.join(' o ')}` }, 400);
    if (b.columna === 18 && b.valor !== null) b.valor = b.valor.trim().toUpperCase();
    const o = await c.env.DB.prepare('SELECT status, client FROM orders WHERE id = ?').bind(id).first<{ status: string; client: string | null }>();
    if (!o) throw new Error('NOT_FOUND');
    if (OC_CERRADA.includes(o.status)) return c.json({ error: 'La OC ya fue aprobada: el borrador no se puede cambiar' }, 409);
    // Código, cajas y precio son datos de la línea de la OC: se corrigen ahí (y el código queda aprendido).
    if ([10, 12, 13].includes(b.columna)) {
      if (b.fila < 0) return c.json({ error: 'Código, cajas y precio se corrigen línea por línea' }, 400);
      const linea = await c.env.DB.prepare('SELECT id FROM order_lines WHERE order_id = ? ORDER BY sort_order LIMIT 1 OFFSET ?').bind(id, b.fila).first<{ id: string }>();
      if (!linea) throw new Error('NOT_FOUND');
      const actor = c.get('actor').subject;
      if (b.columna === 10) {
        const codigo = (b.valor ?? '').toUpperCase();
        if (!CODIGO_WORKNET_ESTRICTO.test(codigo)) return c.json({ error: CODIGO_INVALIDO }, 400);
        const r = await asignarCodigoLinea(c.env, id, linea.id, codigo, actor, o.client);
        return c.json({ ok: true, aviso: r.aviso });
      }
      const n = Number((b.valor ?? '').replace(/\./g, '').replace(',', '.'));
      if (b.columna === 12 && !(Number.isInteger(n) && n > 0)) return c.json({ error: 'Las cajas deben ser un número entero mayor a 0' }, 400);
      if (b.columna === 13 && !(Number.isFinite(n) && n > 0)) return c.json({ error: 'El precio debe ser un número mayor a 0 (ej.: 24,85)' }, 400);
      const cambio = b.columna === 12 ? { quantity: n } : { unit_price: n, price_source: 'persona' };
      const keys = Object.keys(cambio) as (keyof typeof cambio)[];
      await c.env.DB.prepare(`UPDATE order_lines SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => (cambio as any)[k]), linea.id).run();
      await new Store(c.env).audit(actor, 'order.line_corrected', 'order', id, { lineId: linea.id, ...cambio });
      return c.json({ ok: true });
    }
    if (b.valor === null) await c.env.DB.prepare('DELETE FROM borrador_ajustes WHERE order_id = ? AND fila = ? AND columna = ?').bind(id, b.fila, b.columna).run();
    else await c.env.DB.prepare(`INSERT INTO borrador_ajustes(order_id,fila,columna,valor,actor,actualizado) VALUES (?,?,?,?,?,CURRENT_TIMESTAMP)
      ON CONFLICT(order_id,fila,columna) DO UPDATE SET valor=excluded.valor, actor=excluded.actor, actualizado=CURRENT_TIMESTAMP`).bind(id, b.fila, b.columna, b.valor, c.get('actor').subject).run();
    await new Store(c.env).audit(c.get('actor').subject, 'csv.draft_edited', 'order', id, b);
    return c.json({ ok: true });
  } catch (e) { return fail(c, e); }
});

/**
 * Actualiza el diccionario de productos desde el Excel de allocations. El navegador lee el Excel
 * (solo las columnas CLIENTE, CODIGO, PRODUCTO y PRECIO UNIT.) y manda el resultado por lotes.
 * El primer lote (inicio) vacía el diccionario anterior; el último (fin) deja registro en Auditoría.
 */
routes.post('/expo/historial-productos/lote', async (c) => {
  try {
    requirePermission(c.get('actor'), 'admin.agent');
    const b = z.object({
      inicio: z.boolean(), fin: z.boolean(), fuente: z.string().trim().min(1).max(200),
      productos: z.array(z.object({ codigo: z.string().regex(/^\d{1,6}-\d{2,4}-[\w]{1,12}$/), producto: z.string().max(200), cliente: z.string().max(200).nullable(), precio: z.number().nonnegative().nullable(), veces: z.number().int().min(1) })).max(2000),
      clientes: z.array(z.object({ cliente: z.string().min(1).max(200), sufijo: z.string().regex(/^\d{3}$/), veces: z.number().int().min(1) })).max(2000),
    }).parse(await c.req.json());
    const db = c.env.DB, stmts: D1PreparedStatement[] = [];
    if (b.inicio) stmts.push(db.prepare('DELETE FROM historial_productos'), db.prepare('DELETE FROM historial_clientes'));
    for (const p of b.productos) {
      const [base, cos, suf] = p.codigo.split('-');
      stmts.push(db.prepare(`INSERT INTO historial_productos(codigo,sufijo,base,cosecha,producto,cliente,ultimo_precio,veces,fuente) VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT(codigo) DO UPDATE SET producto=excluded.producto, cliente=excluded.cliente, ultimo_precio=COALESCE(excluded.ultimo_precio, historial_productos.ultimo_precio), veces=historial_productos.veces+excluded.veces, fuente=excluded.fuente, actualizado=CURRENT_TIMESTAMP`)
        .bind(p.codigo, suf, base, /^\d{2}$/.test(cos) ? `20${cos}` : null, p.producto, p.cliente, p.precio, p.veces, b.fuente));
    }
    for (const x of b.clientes) stmts.push(db.prepare(`INSERT INTO historial_clientes(cliente,sufijo,veces) VALUES (?,?,?) ON CONFLICT(cliente,sufijo) DO UPDATE SET veces=historial_clientes.veces+excluded.veces`).bind(x.cliente, x.sufijo, x.veces));
    for (let i = 0; i < stmts.length; i += 500) await db.batch(stmts.slice(i, i + 500));
    if (b.fin) {
      const n = await db.prepare('SELECT COUNT(*) n FROM historial_productos').first<{ n: number }>();
      await new Store(c.env).audit(c.get('actor').subject, 'allocations.imported', 'historial_productos', b.fuente, { productos: Number(n?.n ?? 0) });
    }
    return c.json({ ok: true, productos: b.productos.length, clientes: b.clientes.length });
  } catch (e) { return fail(c, e); }
});

/** Estado del histórico de pedidos cargado (para Integraciones). */
routes.get('/expo/historial-estado', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.read');
    const r = await c.env.DB.prepare('SELECT COUNT(*) productos, COUNT(DISTINCT sufijo) sufijos, MAX(ultima_fecha) hasta, MAX(fuente) fuente FROM historial_productos').first<any>().catch(() => null);
    const cl = await c.env.DB.prepare('SELECT COUNT(DISTINCT cliente) n FROM historial_clientes').first<any>().catch(() => null);
    return c.json({ productos: Number(r?.productos ?? 0), clientes: Number(cl?.n ?? 0), hasta: r?.hasta ?? null, fuente: r?.fuente ?? null });
  } catch (e) { return fail(c, e); }
});

// ───────────────────────── Pasos del agente para una OC (línea de tiempo real)
routes.get('/expo/ordenes/:id/pasos', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.read');
    const id = z.string().uuid().parse(c.req.param('id'));
    const env = c.env;
    const o = await env.DB.prepare('SELECT id, status, origin, received_at, order_number FROM orders WHERE id = ?').bind(id).first<any>();
    if (!o) throw new Error('NOT_FOUND');
    const [docs, ej, lineas, eventos, csv, correo] = await Promise.all([
      env.DB.prepare('SELECT original_filename, extraction_status, failure_reason, created_at FROM documents WHERE order_id = ? ORDER BY created_at').bind(id).all<any>(),
      env.DB.prepare('SELECT status, model_tier, tokens_input, tokens_output, escalation_reason, error, created_at FROM executions WHERE order_id = ? ORDER BY created_at DESC LIMIT 1').bind(id).first<any>().catch(() => null),
      env.DB.prepare('SELECT technical_status, COUNT(*) n FROM order_lines WHERE order_id = ? GROUP BY technical_status').bind(id).all<{ technical_status: string; n: number }>(),
      env.DB.prepare(`SELECT action, actor_subject, occurred_at FROM audit_events WHERE resource_id = ? AND action IN ('order.approved','csv.generated','erp.manual_upload_confirmed') ORDER BY occurred_at`).bind(id).all<any>(),
      env.DB.prepare('SELECT created_at generated_at FROM generated_csvs WHERE order_id = ? ORDER BY created_at DESC LIMIT 1').bind(id).first<any>().catch(() => null),
      env.DB.prepare('SELECT sender_address, subject, received_at FROM received_emails WHERE order_id = ? LIMIT 1').bind(id).first<any>(),
    ]);
    const d = docs.results ?? [];
    const lin = Object.fromEntries((lineas.results ?? []).map((l) => [l.technical_status, Number(l.n)]));
    const totalLineas = Object.values(lin).reduce((a, b) => a + b, 0);
    const ev = (a: string) => (eventos.results ?? []).find((x: any) => x.action === a);
    type Paso = { paso: string; estado: 'hecho' | 'en_curso' | 'pendiente' | 'error'; detalle: string; cuando?: string | null };
    const pasos: Paso[] = [];
    pasos.push({ paso: o.origin === 'graph' ? 'Correo leído del buzón' : o.origin === 'correo_importado' ? 'Correo importado' : 'OC registrada', estado: 'hecho', detalle: correo ? `${correo.sender_address ?? 'remitente desconocido'} · ${correo.subject ?? ''}` : `Origen: ${o.origin}`, cuando: correo?.received_at ?? o.received_at });
    const docErr = d.find((x: any) => x.extraction_status === 'error');
    pasos.push({ paso: 'Documento leído', estado: !d.length ? 'pendiente' : docErr ? 'error' : d.every((x: any) => x.extraction_status === 'review') ? 'hecho' : 'en_curso', detalle: d.length ? d.map((x: any) => `${x.original_filename}${x.extraction_status === 'error' ? ` (error: ${x.failure_reason ?? ''})` : ''}`).join(', ') : 'Sin adjuntos', cuando: d[0]?.created_at ?? null });
    pasos.push({ paso: 'Datos extraídos', estado: !ej ? 'pendiente' : ej.status === 'error' ? 'error' : 'hecho', detalle: ej ? `${totalLineas} líneas · nivel ${ej.model_tier ?? 'sin dato'}${ej.tokens_input || ej.tokens_output ? ` · ${(ej.tokens_input ?? 0) + (ej.tokens_output ?? 0)} tokens` : ' · sin IA'}${ej.escalation_reason ? ` · escaló: ${ej.escalation_reason}` : ''}` : 'Esperando procesamiento', cuando: ej?.created_at ?? null });
    const aprobadas = lin.approved ?? 0, pendientesFicha = totalLineas - aprobadas;
    pasos.push({ paso: 'Validación de fichas (Loyal)', estado: !totalLineas ? 'pendiente' : pendientesFicha === 0 ? 'hecho' : 'en_curso', detalle: totalLineas ? `${aprobadas} de ${totalLineas} líneas con ficha aprobada${pendientesFicha ? ` · ${pendientesFicha} sin confirmar` : ''}` : 'Sin líneas' });
    const aprob = ev('order.approved'), gen = ev('csv.generated'), fin = ev('erp.manual_upload_confirmed');
    pasos.push({ paso: 'Aprobación humana', estado: aprob ? 'hecho' : ['approved', 'csv_generated', 'completed'].includes(o.status) ? 'hecho' : 'pendiente', detalle: aprob ? `Aprobó ${aprob.actor_subject}` : 'Ninguna OC se aprueba solo por IA', cuando: aprob?.occurred_at ?? null });
    if (gen || csv) pasos.push({ paso: 'CSV para Worknet', estado: 'hecho', detalle: 'CSV generado y registrado con hash', cuando: gen?.occurred_at ?? csv?.generated_at ?? null });
    else if (!totalLineas) pasos.push({ paso: 'CSV para Worknet', estado: 'pendiente', detalle: 'Se arma apenas se extraen las líneas', cuando: null });
    else {
      // El CSV ya está armado (borrador): se informa qué falta para que sea el definitivo.
      let faltan = 0, sugeridos = 0;
      try { const b = await borradorWorknet(env, id); faltan = new Set(b?.draft.missing.map((m) => m.column)).size; sugeridos = (b?.draft.origins ?? []).flat().filter((x) => x === 'sugerido').length; } catch { /* sin borrador */ }
      const falta = [faltan && `completar ${faltan} ${faltan === 1 ? 'dato' : 'datos'}`, sugeridos && `revisar ${sugeridos} ${sugeridos === 1 ? 'sugerencia' : 'sugerencias'}`,
        pendientesFicha && `${pendientesFicha} ${pendientesFicha === 1 ? 'ficha' : 'fichas'} en Loyal`, !['approved'].includes(o.status) && 'aprobación'].filter(Boolean);
      pasos.push({ paso: 'CSV para Worknet', estado: 'en_curso', detalle: `CSV armado (borrador)${falta.length ? ' · falta: ' + falta.join(', ') : ' · listo para generar el definitivo'}`, cuando: null });
    }
    pasos.push({ paso: 'Carga manual en Worknet', estado: fin ? 'hecho' : 'pendiente', detalle: fin ? `Confirmó ${fin.actor_subject}` : 'La realiza una persona; la plataforma nunca escribe en el ERP', cuando: fin?.occurred_at ?? null });
    return c.json({ orderId: id, pasos });
  } catch (e) { return fail(c, e); }
});

// ───────────────────────── Fichas técnicas (seguimiento interno)
export const ETAPAS = ['back_office', 'diseno', 'legales', 'insumos', 'aprobacion', 'completa'] as const;
type Etapa = (typeof ETAPAS)[number];

/** Crea fichas para productos de OC abiertas cuya ficha no figura aprobada. No duplica (UNIQUE sku). */
async function sincronizarFichas(env: Bindings, actor: string) {
  const faltan = (await env.DB.prepare(`SELECT l.sku, COALESCE(NULLIF(MAX(l.description), ''), (SELECT c.description FROM worknet_product_catalog c WHERE c.code = l.sku)) descripcion, MAX(o.client) cliente
      FROM order_lines l JOIN orders o ON o.id = l.order_id
      WHERE l.technical_status <> 'approved' AND o.status NOT IN ('completed') AND trim(l.sku) <> ''
        AND NOT EXISTS (SELECT 1 FROM fichas_seguimiento f WHERE f.sku = l.sku)
      GROUP BY l.sku LIMIT 200`).all<{ sku: string; descripcion: string | null; cliente: string | null }>()).results ?? [];
  for (const f of faltan) {
    const id = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare('INSERT OR IGNORE INTO fichas_seguimiento(id,sku,client_code,product_name,stage,created_by) VALUES (?,?,?,?,?,?)').bind(id, f.sku.trim(), f.cliente, f.descripcion, 'back_office', actor),
      env.DB.prepare(`INSERT INTO fichas_eventos(id,ficha_id,kind,to_stage,detail,actor) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM fichas_seguimiento WHERE id = ?)`).bind(crypto.randomUUID(), id, 'creada', 'back_office', 'Creada desde una OC con ficha sin confirmar', actor, id),
    ]);
  }
  return faltan.length;
}

routes.get('/expo/fichas', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.read');
    const creadas = await sincronizarFichas(c.env, 'system');
    const sla = (await leerAjustes(c.env)).fichas_sla_dias;
    const rows = (await c.env.DB.prepare(`SELECT f.*, COALESCE(f.product_name, (SELECT c.description FROM worknet_product_catalog c WHERE c.code = f.sku)) product_name, (SELECT k.titulo FROM catalogo_loyal k WHERE k.codigo = trim(f.sku)) nombre_loyal, (SELECT COUNT(DISTINCT l.order_id) FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE l.sku = f.sku AND o.status IN ('review','blocked')) oc_afectadas
      FROM fichas_seguimiento f ORDER BY f.stage_since`).all<any>()).results ?? [];
    const ahora = Date.now();
    const fichas = rows.map((f) => {
      const dias = Math.floor((ahora - new Date(String(f.stage_since).replace(' ', 'T') + (String(f.stage_since).includes('Z') ? '' : 'Z')).getTime()) / 86400000);
      return { ...f, dias_en_etapa: dias, fuera_sla: sla !== null && f.stage !== 'completa' && dias > sla };
    });
    const abiertas = fichas.filter((f) => f.stage !== 'completa');
    const ult = await c.env.DB.prepare(`SELECT occurred_at FROM audit_events WHERE action IN ('loyal.sync_run','loyal.scheduled_check') ORDER BY occurred_at DESC LIMIT 1`).first<{ occurred_at: string }>().catch(() => null);
    return c.json({
      kpis: { abiertas: abiertas.length, fueraSla: sla === null ? null : abiertas.filter((f) => f.fuera_sla).length, slaDias: sla, completas: fichas.length - abiertas.length, ocAfectadas: abiertas.reduce((s, f) => s + Number(f.oc_afectadas ?? 0), 0) },
      creadasAhora: creadas, etapas: ETAPAS, fichas,
      loyal: { configurado: loyalConfigurado(c.env), ultimaRevision: ult?.occurred_at ?? null, proximaRevision: proximaRevisionLoyal(new Date()) },
    });
  } catch (e) { return fail(c, e); }
});

/** Catálogo de fichas de Loyal: resumen (todos) y recorrido a demanda por tramos (solo administradores). */
routes.get('/expo/loyal/catalogo', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.read');
    const [n, ult] = await Promise.all([
      c.env.DB.prepare('SELECT COUNT(*) total, SUM(cumplida) cumplidas, COUNT(DISTINCT sufijo_cliente) clientes FROM catalogo_loyal').first<{ total: number; cumplidas: number | null; clientes: number }>().catch(() => null),
      c.env.DB.prepare('SELECT inicio, fin, paginas, fichas, error FROM catalogo_loyal_corridas ORDER BY inicio DESC LIMIT 1').first<any>().catch(() => null),
    ]);
    return c.json({ total: Number(n?.total ?? 0), cumplidas: Number(n?.cumplidas ?? 0), clientes: Number(n?.clientes ?? 0), ultimaCorrida: ult ?? null });
  } catch (e) { return fail(c, e); }
});
routes.post('/expo/loyal/catalogo/actualizar', async (c) => {
  try {
    requirePermission(c.get('actor'), 'loyal.catalog'); // solo admin ('*')
    return c.json(await sincronizarCatalogoLoyal(c.env, { forzar: true, maxPaginas: 6, actor: c.get('actor').subject }));
  } catch (e) { return fail(c, e); }
});

/** Botón "Actualizar estados desde Loyal": revalida ya (SOLO LECTURA). Desbloquea OC y completa fichas "Cumplida". */
routes.post('/expo/loyal/actualizar', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.write');
    await sincronizarFichas(c.env, 'system');
    return c.json(await synchronizeLoyal(c.env, c.get('actor').subject, 'manual'));
  } catch (e) { return fail(c, e); }
});

routes.get('/expo/fichas/:id', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.read');
    const id = z.string().uuid().parse(c.req.param('id'));
    const f = await c.env.DB.prepare('SELECT * FROM fichas_seguimiento WHERE id = ?').bind(id).first<any>();
    if (!f) throw new Error('NOT_FOUND');
    const [ev, oc, cat] = await Promise.all([
      c.env.DB.prepare('SELECT kind, from_stage, to_stage, detail, actor, created_at FROM fichas_eventos WHERE ficha_id = ? ORDER BY created_at DESC').bind(id).all<any>(),
      c.env.DB.prepare(`SELECT DISTINCT o.id, o.order_number, o.client, o.status, l.technical_status FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE l.sku = ? ORDER BY o.received_at DESC LIMIT 20`).bind(f.sku).all<any>(),
      c.env.DB.prepare('SELECT description, presentation, units_per_box, vintage, barcode_unit, barcode_box, client_name, destination_country, version_label FROM worknet_product_catalog WHERE code = ?').bind(f.sku).first<any>().catch(() => null),
    ]);
    return c.json({ ficha: f, eventos: ev.results ?? [], ordenes: oc.results ?? [], catalogo: cat });
  } catch (e) { return fail(c, e); }
});

async function moverFicha(env: Bindings, actor: string, id: string, to: Etapa, kind: 'etapa' | 'pedido_diseno', detalle: string | null) {
  const f = await env.DB.prepare('SELECT id, stage FROM fichas_seguimiento WHERE id = ?').bind(id).first<{ id: string; stage: Etapa }>();
  if (!f) throw new Error('NOT_FOUND');
  const cambia = f.stage !== to;
  const stmts = [env.DB.prepare('INSERT INTO fichas_eventos(id,ficha_id,kind,from_stage,to_stage,detail,actor) VALUES (?,?,?,?,?,?,?)').bind(crypto.randomUUID(), id, kind, f.stage, to, detalle, actor)];
  if (cambia) stmts.push(env.DB.prepare('UPDATE fichas_seguimiento SET stage = ?, stage_since = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(to, id));
  await env.DB.batch(stmts);
  await new Store(env).audit(actor, kind === 'pedido_diseno' ? 'ficha.design_requested' : 'ficha.stage_changed', 'ficha', id, { from: f.stage, to, detalle });
  return { from: f.stage, to, cambia };
}

routes.post('/expo/fichas/:id/etapa', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.write');
    const id = z.string().uuid().parse(c.req.param('id'));
    const { etapa, nota } = z.object({ etapa: z.enum(ETAPAS), nota: z.string().trim().max(500).optional() }).parse(await c.req.json());
    return c.json(await moverFicha(c.env, c.get('actor').subject, id, etapa, 'etapa', nota || null));
  } catch (e) { return fail(c, e); }
});

/** Registra un pedido a Diseño y Desarrollo. NO envía correos: queda en el historial para que el área lo tome. */
routes.post('/expo/fichas/:id/pedido-diseno', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.write');
    const id = z.string().uuid().parse(c.req.param('id'));
    const { detalle } = z.object({ detalle: z.string().trim().min(3).max(500) }).parse(await c.req.json());
    const f = await c.env.DB.prepare('SELECT stage FROM fichas_seguimiento WHERE id = ?').bind(id).first<{ stage: Etapa }>();
    if (!f) throw new Error('NOT_FOUND');
    const destino: Etapa = f.stage === 'back_office' ? 'diseno' : f.stage;
    return c.json(await moverFicha(c.env, c.get('actor').subject, id, destino, 'pedido_diseno', detalle));
  } catch (e) { return fail(c, e); }
});

routes.post('/expo/fichas/:id/nota', async (c) => {
  try {
    requirePermission(c.get('actor'), 'orders.write');
    const id = z.string().uuid().parse(c.req.param('id'));
    const { nota, responsable } = z.object({ nota: z.string().trim().max(500).optional(), responsable: z.string().trim().max(120).optional() }).parse(await c.req.json());
    const f = await c.env.DB.prepare('SELECT stage FROM fichas_seguimiento WHERE id = ?').bind(id).first<{ stage: string }>();
    if (!f) throw new Error('NOT_FOUND');
    const stmts = [];
    if (responsable !== undefined) stmts.push(c.env.DB.prepare('UPDATE fichas_seguimiento SET owner = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(responsable || null, id));
    if (nota) stmts.push(c.env.DB.prepare('INSERT INTO fichas_eventos(id,ficha_id,kind,from_stage,to_stage,detail,actor) VALUES (?,?,?,?,?,?,?)').bind(crypto.randomUUID(), id, 'nota', f.stage, f.stage, responsable !== undefined ? `${nota} (responsable: ${responsable || 'sin asignar'})` : nota, c.get('actor').subject));
    else if (responsable !== undefined) stmts.push(c.env.DB.prepare('INSERT INTO fichas_eventos(id,ficha_id,kind,from_stage,to_stage,detail,actor) VALUES (?,?,?,?,?,?,?)').bind(crypto.randomUUID(), id, 'nota', f.stage, f.stage, `Responsable: ${responsable || 'sin asignar'}`, c.get('actor').subject));
    if (stmts.length) await c.env.DB.batch(stmts);
    return c.json({ ok: true });
  } catch (e) { return fail(c, e); }
});

// ───────────────────────── Rutinas (automatizaciones reales)
routes.get('/expo/rutinas', async (c) => {
  try {
    requirePermission(c.get('actor'), 'agents.read');
    const env = c.env;
    const fuente = fuenteCorreo(env), graph = fuente !== null;
    const loyal = loyalConfigurado(env);
    const [buzon, buzon24, proc, proc24, loyalUlt, imp] = await Promise.all([
      env.DB.prepare('SELECT started_at, result, error FROM mail_poll_runs ORDER BY started_at DESC LIMIT 1').first<any>().catch(() => null),
      env.DB.prepare(`SELECT COUNT(*) n, SUM(CASE WHEN result='error' THEN 1 ELSE 0 END) err FROM mail_poll_runs WHERE started_at >= ?`).bind(new Date(Date.now() - 86400000).toISOString()).first<any>().catch(() => null),
      env.DB.prepare(`SELECT created_at, status, error FROM executions WHERE agent_slug = 'purchase-orders' ORDER BY created_at DESC LIMIT 1`).first<any>(),
      env.DB.prepare(`SELECT COUNT(*) n, SUM(CASE WHEN status='error' THEN 1 ELSE 0 END) err FROM executions WHERE agent_slug = 'purchase-orders' AND created_at >= datetime('now','-1 day')`).first<any>(),
      env.DB.prepare(`SELECT occurred_at FROM audit_events WHERE action IN ('loyal.sync_run','loyal.scheduled_check') ORDER BY occurred_at DESC LIMIT 1`).first<any>(),
      env.DB.prepare(`SELECT occurred_at FROM audit_events WHERE action = 'email.imported_manually' ORDER BY occurred_at DESC LIMIT 1`).first<any>(),
    ]);
    const ahora = new Date();
    const proxMinuto = new Date(Math.ceil((ahora.getTime() + 1) / 60000) * 60000).toISOString();
    return c.json([
      { id: 'buzon', nombre: fuente === 'outlook' ? 'Lector de Outlook (buzón exportorders)' : 'Lectura del buzón exportorders', agente: 'Órdenes de compra', frecuencia: fuente === 'outlook' ? 'Cada 2 minutos, mientras la PC y Outlook estén abiertos' : 'Cada minuto', ultima: buzon?.started_at ?? null, proxima: fuente === 'graph' ? proxMinuto : null,
        estado: !graph ? 'pendiente' : buzon?.result === 'error' ? 'error' : buzon ? 'ok' : 'sin_corridas', detalle: !graph ? 'Sin lectura automática: falta el permiso de Microsoft Graph (IT) o instalar el lector de Outlook. Mientras tanto: Importar correo.' : `${Number(buzon24?.n ?? 0)} lecturas en 24 h, ${Number(buzon24?.err ?? 0)} con error`, error: buzon?.error ?? null },
      { id: 'procesamiento', nombre: 'Lectura y extracción de documentos', agente: 'Órdenes de compra', frecuencia: 'Al llegar cada documento (cola)', ultima: proc?.created_at ?? null, proxima: null,
        estado: proc?.status === 'error' ? 'revisar' : proc ? 'ok' : 'sin_corridas', detalle: `${Number(proc24?.n ?? 0)} documentos en 24 h, ${Number(proc24?.err ?? 0)} con error`, error: proc?.error ?? null },
      { id: 'loyal', nombre: 'Revalidación de fichas en Loyal', agente: 'Órdenes de compra', frecuencia: 'Cada 30 min (lun a vie, 8 a 19 h); cada 4 h el resto', ultima: loyalUlt?.occurred_at ?? null, proxima: loyal ? proximaRevisionLoyal(ahora) : null,
        estado: loyal ? (loyalUlt ? 'ok' : 'sin_corridas') : 'pendiente', detalle: loyal ? 'Solo lectura; si no responde, la OC queda bloqueada' : 'Falta la API oficial de Loyal (IT / proveedor)', error: null },
      { id: 'importacion', nombre: 'Importación manual de correos', agente: 'Órdenes de compra', frecuencia: 'A demanda', ultima: imp?.occurred_at ?? null, proxima: null,
        estado: 'ok', detalle: 'Arrastrar el correo (.eml) o el adjunto desde el Panel u Órdenes', error: null },
    ]);
  } catch (e) { return fail(c, e); }
});

export default routes;
