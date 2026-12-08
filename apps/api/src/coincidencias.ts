import { coincidirProducto, sufijosCliente, CODIGO_WORKNET, type ProductoHistorial, type ClienteHistorial } from '@workforce/domain';
import { Store } from './store';
import { cargarHistorial } from './worknet-draft';
import type { Bindings } from './types';

/**
 * Traduce los productos de una OC a códigos Worknet con el histórico de pedidos, SIN IA.
 * - Cliente: por código Worknet, nombre extraído, remitente o asunto del correo.
 * - Producto: coincidencia por marca, variedad, cosecha y formato contra los códigos del cliente.
 * - Solo reemplaza el código si la coincidencia es inequívoca; el texto original queda en client_sku.
 * - Precio: solo si la OC no lo trae, se toma el último del histórico (queda marcado como tal).
 */
export async function aplicarCoincidencias(env: Bindings, orderId: string): Promise<{ lineas: number; asignadas: number; sufijo: string | null; cliente: string | null }> {
  const store = new Store(env);
  let clientes: ClienteHistorial[];
  try { clientes = (await env.DB.prepare('SELECT cliente, sufijo, veces FROM historial_clientes').all<ClienteHistorial>()).results ?? []; }
  catch { return { lineas: 0, asignadas: 0, sufijo: null, cliente: null }; } // antes de la migración 0009
  const o = await env.DB.prepare('SELECT id, client FROM orders WHERE id = ?').bind(orderId).first<{ id: string; client: string | null }>();
  if (!o) return { lineas: 0, asignadas: 0, sufijo: null, cliente: null };
  const correo = await env.DB.prepare('SELECT sender_address, subject FROM received_emails WHERE order_id = ? LIMIT 1').bind(orderId).first<{ sender_address: string | null; subject: string | null }>();
  const lineas = (await env.DB.prepare('SELECT id, sku, description, unit_price, currency, client_sku FROM order_lines WHERE order_id = ? ORDER BY sort_order').bind(orderId).all<{ id: string; sku: string; description: string; unit_price: number | null; currency: string | null; client_sku: string | null }>()).results ?? [];
  if (!lineas.length) return { lineas: 0, asignadas: 0, sufijo: null, cliente: null };

  const sufijos = sufijosCliente({ codigoCliente: o.client, nombre: o.client, remitente: correo?.sender_address, asunto: correo?.subject }, clientes);
  // Si la OC trae códigos Worknet, el sufijo sale de ahí.
  for (const l of lineas) { const c = CODIGO_WORKNET.exec(`${l.sku} ${l.description}`)?.[1]; if (c && !sufijos.some((s) => s.sufijo === c.split('-')[2])) sufijos.unshift({ sufijo: c.split('-')[2], cliente: '', puntaje: 1 }); }
  const usados = sufijos.slice(0, 3).map((s) => s.sufijo);
  const candidatos: ProductoHistorial[] = usados.length
    ? ((await env.DB.prepare(`SELECT codigo, sufijo, cosecha, producto, marca, variedad, ultimo_precio, moneda, veces, ultima_fecha, deposito FROM historial_productos WHERE sufijo IN (${usados.map(() => '?').join(',')})`).bind(...usados).all<ProductoHistorial>()).results ?? [])
    : [];

  let asignadas = 0;
  const votos = new Map<string, number>();
  // 1ª pasada: contra todos los sufijos posibles del cliente; define qué cliente es por mayoría.
  const texto = (l: (typeof lineas)[number]) => `${l.client_sku ?? l.sku} ${l.description}`;
  const primera = lineas.map((l) => coincidirProducto(texto(l), candidatos));
  for (const r of primera) if (r.asignar && r.codigo) { const s = r.codigo.split('-')[2]; votos.set(s, (votos.get(s) ?? 0) + 1); }
  const sufijoOrden = [...votos.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  // 2ª pasada: las líneas dudosas se comparan solo contra los códigos del cliente de la OC.
  const delCliente = sufijoOrden ? candidatos.filter((c) => c.sufijo === sufijoOrden) : candidatos;
  const resultados = lineas.map((l, i) => (primera[i].asignar || !sufijoOrden ? primera[i] : coincidirProducto(texto(l), delCliente)));
  votos.clear();
  for (const [i, l] of lineas.entries()) {
    const original = l.client_sku ?? l.sku;
    const r = resultados[i];
    const elegido = r.codigo ? candidatos.find((c) => c.codigo === r.codigo) : undefined;
    const cambios: Record<string, unknown> = { client_sku: original, match_code: r.codigo, match_confidence: r.confianza, match_candidates: JSON.stringify({ motivo: r.motivo, candidatos: r.candidatos, precioOc: l.unit_price !== null && l.unit_price > 0 ? l.unit_price : null }) };
    if (r.asignar && elegido) {
      asignadas++;
      votos.set(elegido.sufijo, (votos.get(elegido.sufijo) ?? 0) + 1);
      if (l.sku !== elegido.codigo) { cambios.sku = elegido.codigo; cambios.technical_status = 'unknown'; cambios.loyal_state = null; }
      // Precio: del histórico de pedidos (allocations), como indica Comercial. El de la OC queda guardado para comparar.
      if (elegido.ultimo_precio !== null) { cambios.unit_price = elegido.ultimo_precio; cambios.currency = elegido.moneda ?? (l.currency || 'USD'); cambios.price_source = 'historial'; }
      else cambios.price_source = l.unit_price === null || l.unit_price <= 0 ? null : 'oc';
    } else cambios.price_source = l.unit_price === null || l.unit_price <= 0 ? null : 'oc';
    const keys = Object.keys(cambios);
    await env.DB.prepare(`UPDATE order_lines SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => cambios[k] as any), l.id).run();
  }

  // Cliente: si la OC no lo identifica (o puso al proveedor), se toma el del sufijo con más líneas asignadas.
  let cliente: string | null = null;
  const sufijoGanador = [...votos.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? (sufijos.length === 1 ? sufijos[0].sufijo : null);
  const sinCliente = !o.client?.trim() || /ESMERALDA|CATENA/i.test(o.client);
  if (sufijoGanador && sinCliente) {
    const h = await cargarHistorial(env);
    const codigos = [...h.clients.keys()].filter((k) => /^\d{6}/.test(k) && k.slice(3, 6) === sufijoGanador);
    cliente = codigos.length === 1 ? codigos[0] : (sufijos.find((s) => s.sufijo === sufijoGanador)?.cliente || null);
    if (cliente) await store.patch('orders', orderId, { client: cliente, updated_at: new Date().toISOString() });
  }
  await store.audit('system', 'order.products_matched', 'order', orderId, { lineas: lineas.length, asignadas, sufijos: usados, cliente });
  return { lineas: lineas.length, asignadas, sufijo: sufijoGanador, cliente };
}
