import {
  buildWorknetDraft, formatoDe, learnFromHistory, toCanonicalRow, worknetLayout, validateWorknetRows, worknetCsvText,
  type ClientProfile, type ProductProfile, type WorknetDraft,
} from '@workforce/domain';
import type { Bindings } from './types';
import { clienteAprendido } from './cliente-aprendido';

/**
 * Borrador CSV Worknet para una OC, sin IA:
 *  - Datos de la OC (número, fechas, códigos, cantidades, precios) de la extracción y las correcciones humanas.
 *  - Datos fijos del cliente y por producto aprendidos SOLO de CSV Worknet históricos oficiales
 *    importados en "Fuentes comerciales".
 *  - Cliente resuelto por: código Worknet en la OC, lista de precios confirmada por una persona,
 *    o el maestro de listas por cliente. Si hay más de un candidato, no se elige: queda pendiente.
 */
export const WORKNET_MAPPING_ID = 'worknet-22-v1';

type Historia = { clients: Map<string, ClientProfile>; products: Map<string, ProductProfile>; sources: number; rows: number };
let cache: { at: number; data: Historia } | null = null;
/** Para pruebas o después de importar un CSV histórico nuevo. */
export function limpiarCacheHistorial() { cache = null; }

export async function cargarHistorial(env: Bindings, fresco = false): Promise<Historia> {
  if (!fresco && cache && Date.now() - cache.at < 5 * 60_000) return cache.data;
  const fuentes = (await env.DB.prepare(`SELECT id, headers_json FROM workforce_import_sources WHERE kind = 'csv'`).all<{ id: string; headers_json: string }>()).results ?? [];
  // Acepta las variantes de 21 y 22 columnas que aparecen en los CSV reales.
  const validas = fuentes.flatMap((f) => { try { const l = worknetLayout(JSON.parse(f.headers_json)); return l ? [{ ...f, layout: l }] : []; } catch { return []; } });
  const filas: string[][] = [];
  for (const f of validas) {
    const n = f.layout === 'w21' ? 21 : 22;
    const r = (await env.DB.prepare('SELECT values_json FROM workforce_import_rows WHERE source_id = ? ORDER BY row_number').bind(f.id).all<{ values_json: string }>()).results ?? [];
    for (const x of r) { try { const v = JSON.parse(x.values_json); if (Array.isArray(v) && v.length === n) filas.push(toCanonicalRow(v.map(String), f.layout)); } catch { /* fila inválida: se ignora */ } }
  }
  const { clients, products } = learnFromHistory(filas);
  const data = { clients, products, sources: validas.length, rows: filas.length };
  cache = { at: Date.now(), data };
  return data;
}

export interface ResolucionCliente {
  perfil: ClientProfile | null;
  motivo: string;
  candidatos: string[];
}

export async function resolverCliente(env: Bindings, orderId: string, clienteOc: string | null, h: Historia, skus: string[] = []): Promise<ResolucionCliente> {
  const texto = (clienteOc ?? '').trim();
  if (texto && h.clients.has(texto)) return { perfil: h.clients.get(texto)!, motivo: 'Código de cliente Worknet presente en la OC', candidatos: [texto] };
  // Los códigos Worknet terminan en el sufijo del cliente (…-407 = 986407EXP): si todas las líneas
  // comparten un sufijo y un solo cliente del historial lo tiene, ese es el cliente.
  const sufijos = [...new Set(skus.map((x) => /^\d{1,6}-\d{2}-(\d{3})(?!\d)/.exec(x.trim())?.[1]).filter((x): x is string => !!x))];
  if (sufijos.length === 1) {
    const cand = [...h.clients.keys()].filter((k) => /^\d{6}/.test(k) && k.slice(3, 6) === sufijos[0]);
    if (cand.length === 1) return { perfil: h.clients.get(cand[0])!, motivo: `Por el sufijo -${sufijos[0]} de los códigos Worknet de la OC${texto ? ` (en la OC figura "${texto}")` : ''}`, candidatos: cand };
  }
  // Cliente elegido por una persona para esta OC (o aprendido por el nombre/remitente).
  const elegido = await clienteAprendido(env, orderId);
  if (elegido) {
    const cand = [...h.clients.keys()].filter((k) => /^\d{6}/.test(k) && k.slice(3, 6) === elegido.sufijo);
    if (cand.length === 1) return { perfil: h.clients.get(cand[0])!, motivo: `Cliente elegido por una persona: ${elegido.cliente}`, candidatos: cand };
  }
  const asignada = await env.DB.prepare('SELECT list_code FROM order_price_list_assignments WHERE order_id = ?').bind(orderId).first<{ list_code: string }>();
  let listas: string[] = [];
  let motivo = '';
  if (asignada?.list_code) { listas = [asignada.list_code]; motivo = `Lista ${asignada.list_code} confirmada por una persona`; }
  else if (texto) {
    const r = (await env.DB.prepare(`SELECT primary_list_code FROM customer_price_lists WHERE enabled = 1 AND client_name = ? COLLATE NOCASE`).bind(texto).all<{ primary_list_code: string }>()).results ?? [];
    listas = [...new Set(r.map((x) => x.primary_list_code))];
    motivo = listas.length ? `Lista del maestro de clientes para "${texto}"` : `El cliente "${texto}" no figura en el maestro de listas`;
  } else motivo = 'La OC no identifica al cliente';
  const candidatos = [...h.clients.values()].filter((p) => listas.includes(p.priceListCode)).map((p) => p.clientCode);
  if (candidatos.length === 1) return { perfil: h.clients.get(candidatos[0])!, motivo, candidatos };
  if (candidatos.length > 1) return { perfil: null, motivo: `${motivo}: hay ${candidatos.length} clientes Worknet posibles, requiere elección humana`, candidatos };
  return { perfil: null, motivo: listas.length ? `${motivo}: sin CSV histórico oficial para esa lista` : motivo, candidatos };
}

export interface BorradorOrden {
  draft: WorknetDraft;
  cliente: ResolucionCliente;
  errores: string[];
  historial: { fuentes: number; filas: number };
}

export async function borradorWorknet(env: Bindings, orderId: string): Promise<BorradorOrden | null> {
  const o = await env.DB.prepare('SELECT id, order_number, client, issued_at, received_at, notes FROM orders WHERE id = ?').bind(orderId)
    .first<{ id: string; order_number: string | null; client: string | null; issued_at: string | null; received_at: string | null; notes: string | null }>();
  if (!o) return null;
  let lineas: { sku: string; quantity: number; unit_price: number | null; price_source?: string | null; deposit?: string | null }[];
  try { lineas = (await env.DB.prepare('SELECT sku, quantity, unit_price, price_source, deposit FROM order_lines WHERE order_id = ? ORDER BY sort_order').bind(orderId).all<any>()).results ?? []; }
  catch { lineas = (await env.DB.prepare('SELECT sku, quantity, unit_price FROM order_lines WHERE order_id = ? ORDER BY sort_order').bind(orderId).all<any>()).results ?? []; }
  // Datos del producto en el histórico de pedidos (allocations): botellas por caja (para la regla de pallets).
  const productos = new Map<string, { deposito: string | null; producto: string }>();
  try {
    const skus = [...new Set(lineas.map((l) => l.sku.trim()).filter(Boolean))];
    if (skus.length) for (const x of (await env.DB.prepare(`SELECT codigo, deposito, producto FROM historial_productos WHERE codigo IN (${skus.map(() => '?').join(',')})`).bind(...skus).all<{ codigo: string; deposito: string | null; producto: string }>()).results ?? []) productos.set(x.codigo, x);
  } catch { /* sin histórico de productos */ }
  const h = await cargarHistorial(env);
  const cliente = await resolverCliente(env, orderId, o.client, h, lineas.map((l) => l.sku));
  // Fecha PO = cuando el cliente manda la OC (fecha del correo); si no hay correo, la fecha de la OC.
  const correo = await env.DB.prepare('SELECT received_at FROM received_emails WHERE order_id = ? LIMIT 1').bind(orderId).first<{ received_at: string | null }>().catch(() => null);
  const fechaPo = (correo?.received_at && /^\d{4}-\d{2}-\d{2}/.test(correo.received_at) ? correo.received_at : null) ?? o.issued_at ?? o.received_at;
  const listaDashboard = await listaDelDashboard(env, orderId, o.client, cliente.perfil?.clientCode ?? null);
  const ajustes: Record<string, string> = {};
  try { for (const a of (await env.DB.prepare('SELECT fila, columna, valor FROM borrador_ajustes WHERE order_id = ?').bind(orderId).all<{ fila: number; columna: number; valor: string }>()).results ?? []) ajustes[`${a.fila < 0 ? '*' : a.fila}:${a.columna}`] = a.valor; }
  catch { /* antes de la migración 0010 */ }
  // Datos de cabecera que trae la OC (fecha de carga, incoterm, observaciones): de la última extracción.
  let ext: { requestedLoadAt?: string | null; incoterm?: string | null; observations?: string | null } = {};
  try {
    const e = await env.DB.prepare(`SELECT e.extraction FROM document_extractions e JOIN documents d ON d.id = e.document_id WHERE d.order_id = ? ORDER BY e.created_at DESC LIMIT 1`).bind(orderId).first<{ extraction: string }>();
    if (e) ext = JSON.parse(e.extraction) ?? {};
  } catch { /* sin extracción */ }
  const iso = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v : null);
  const draft = buildWorknetDraft({
    orderNumber: o.order_number, receivedAt: o.received_at, issuedAt: fechaPo, today: new Date().toISOString().slice(0, 10),
    observations: o.notes || (typeof ext.observations === 'string' ? ext.observations.slice(0, 250) : null), client: cliente.perfil,
    requestedLoadAt: iso(ext.requestedLoadAt), incoterm: typeof ext.incoterm === 'string' && ['FCA', 'FOB', 'EXW'].includes(ext.incoterm.trim().toUpperCase()) ? ext.incoterm.trim().toUpperCase() : null,
    priceListCode: listaDashboard, edits: ajustes,
    lines: lineas.map((l) => {
      const p = productos.get(l.sku.trim());
      const botellas = p ? Number(formatoDe(p.producto)) || null : null;
      return { sku: l.sku, quantity: l.quantity > 0 ? Number(l.quantity) : null, unitPrice: l.unit_price === null ? null : Number(l.unit_price), product: h.products.get(l.sku.trim()) ?? null,
        deposit: p?.deposito ?? null, ocDeposit: l.deposit === '77' || l.deposit === '15' ? l.deposit : null, bottlesPerBox: botellas, priceOrigin: l.price_source === 'historial' ? 'historial' as const : 'oc' as const };
    }),
  });
  return { draft, cliente, errores: validateWorknetRows(draft.rows), historial: { fuentes: h.sources, filas: h.rows } };
}

/**
 * Lista de precios según el maestro "Dashboard Reporte de Ventas ME" (customer_price_lists):
 * primero la que confirmó una persona; si no, la del cliente por nombre (el de la OC o el del
 * histórico de pedidos para ese código de cliente). Solo si hay una única lista posible.
 */
async function listaDelDashboard(env: Bindings, orderId: string, clienteOc: string | null, codigoCliente: string | null): Promise<string | null> {
  const confirmada = await env.DB.prepare('SELECT list_code FROM order_price_list_assignments WHERE order_id = ?').bind(orderId).first<{ list_code: string }>().catch(() => null);
  if (confirmada?.list_code) return confirmada.list_code;
  const nombres = new Set<string>();
  if (clienteOc && !/^\d{6}[A-Z]*$/.test(clienteOc.trim())) nombres.add(clienteOc.trim());
  const suf = /^\d{3}(\d{3})/.exec(String(codigoCliente ?? clienteOc ?? '').trim())?.[1];
  if (suf) {
    try { for (const r of (await env.DB.prepare('SELECT cliente FROM historial_clientes WHERE sufijo = ? ORDER BY veces DESC LIMIT 3').bind(suf).all<{ cliente: string }>()).results ?? []) nombres.add(r.cliente); }
    catch { /* sin histórico */ }
  }
  for (const n of nombres) {
    const r = (await env.DB.prepare('SELECT DISTINCT primary_list_code FROM customer_price_lists WHERE enabled = 1 AND client_name = ? COLLATE NOCASE').bind(n).all<{ primary_list_code: string }>()).results ?? [];
    if (r.length === 1) return r[0].primary_list_code;
  }
  return null;
}

export const textoCsvWorknet = worknetCsvText;
