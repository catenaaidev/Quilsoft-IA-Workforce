import { Hono } from 'hono';
import { z } from 'zod';
import { parseWorknetCsv, worknetCsvText } from '@workforce/domain';
import { requirePermission } from './auth';
import { Store } from './store';
import { WORKNET_MAPPING_ID } from './worknet-draft';
import type { Bindings, AppVariables } from './types';

/**
 * Un CSV por cliente y por día (como WINEBOW_23-10_.csv): junta los CSV oficiales que se generaron ese día
 * para las OC de un mismo cliente (incluidas las dos mitades de una consolidada V + J). Una persona lo descarga,
 * lo carga en Worknet y avisa acá: todas las OC del archivo pasan a "cargada en Worknet".
 */
const routes = new Hono<{ Bindings: Bindings; Variables: AppVariables }>();
routes.onError((e, c) => { const m = String(e?.message || e); return c.json({ error: m.slice(0, 200) }, m === 'FORBIDDEN' ? 403 : m === 'NOT_FOUND' ? 404 : 400); });

/** Fecha de hoy en Argentina (UTC-3), AAAA-MM-DD. */
export const hoyAr = (d = new Date()) => new Date(d.getTime() - 3 * 3600_000).toISOString().slice(0, 10);
const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export type GrupoDia = { codCliente: string; cliente: string; archivo: string; ordenes: { id: string; oc: string | null; status: string; csvId: string }[]; filas: string[][] };

export function nombreArchivo(cliente: string, codCliente: string, fecha: string): string {
  const nombre = (cliente.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().match(/[A-Z0-9]+/g) ?? [])
    .find((p) => p.length > 1 && !['THE', 'LA', 'EL', 'LOS', 'LAS'].includes(p)) ?? codCliente;
  const [, mes, dia] = fecha.split('-');
  return `${nombre}_${dia}-${mes}_.csv`;
}

export async function gruposDelDia(env: Bindings, fecha: string): Promise<GrupoDia[]> {
  // El último CSV oficial de cada OC generado ese día (hora de Argentina).
  const csvs = (await env.DB.prepare(
    `SELECT g.id, g.order_id, g.r2_key, o.order_number, o.status FROM generated_csvs g JOIN orders o ON o.id = g.order_id
     WHERE g.mapping_id = ? AND date(g.created_at, '-3 hours') = ?
       AND g.created_at = (SELECT MAX(x.created_at) FROM generated_csvs x WHERE x.order_id = g.order_id)
     ORDER BY g.created_at ASC`,
  ).bind(WORKNET_MAPPING_ID, fecha).all<{ id: string; order_id: string; r2_key: string; order_number: string | null; status: string }>()).results ?? [];
  const grupos = new Map<string, GrupoDia>();
  for (const c of csvs) {
    const obj = await env.DOCS.get(c.r2_key);
    if (!obj) continue;
    // Filas de datos en las 22 columnas internas (sin el encabezado).
    const filas = parseWorknetCsv(await obj.text()).filter((r) => r.some((v) => v.trim()));
    const cod = (filas[0]?.[4] ?? '').trim() || 'SIN-CLIENTE';
    const g = grupos.get(cod) ?? { codCliente: cod, cliente: '', archivo: '', ordenes: [], filas: [] };
    g.ordenes.push({ id: c.order_id, oc: c.order_number, status: c.status, csvId: c.id });
    g.filas.push(...filas);
    grupos.set(cod, g);
  }
  for (const g of grupos.values()) {
    const suf = /^\d{3}(\d{3})/.exec(g.codCliente)?.[1];
    const h = suf ? await env.DB.prepare('SELECT cliente FROM historial_clientes WHERE sufijo = ? ORDER BY veces DESC LIMIT 1').bind(suf).first<{ cliente: string }>().catch(() => null) : null;
    g.cliente = h?.cliente ?? g.codCliente;
    g.archivo = nombreArchivo(g.cliente, g.codCliente, fecha);
  }
  return [...grupos.values()];
}

/** Texto del CSV combinado: mismo formato que el de cada OC (21 columnas, ";", CRLF, sin BOM). */
export const textoCombinado = (filas: string[][]) => worknetCsvText(filas);

routes.get('/expo/csv-del-dia', async (c) => {
  requirePermission(c.get('actor'), 'orders.csv');
  const fecha = Fecha.catch(hoyAr()).parse(c.req.query('fecha') ?? hoyAr());
  const grupos = await gruposDelDia(c.env, fecha);
  return c.json({ fecha, grupos: grupos.map(({ filas, ...g }) => ({ ...g, lineas: filas.length, pendientes: g.ordenes.filter((o) => o.status === 'csv_generated').length })) });
});

routes.get('/expo/csv-del-dia/descargar', async (c) => {
  requirePermission(c.get('actor'), 'orders.csv');
  const fecha = Fecha.parse(c.req.query('fecha'));
  const cod = z.string().min(1).max(40).parse(c.req.query('cliente'));
  const g = (await gruposDelDia(c.env, fecha)).find((x) => x.codCliente === cod);
  if (!g) return c.json({ error: 'CSV_NOT_FOUND' }, 404);
  await new Store(c.env).audit(c.get('actor').subject, 'csv.daily_downloaded', 'client', cod, { fecha, archivo: g.archivo, ordenes: g.ordenes.map((o) => o.oc ?? o.id), lineas: g.filas.length });
  return new Response(textoCombinado(g.filas), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${g.archivo}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
});

/** Confirmación manual: la persona cargó el archivo del día en Worknet. Marca todas sus OC como cargadas. */
routes.post('/expo/csv-del-dia/cargado', async (c) => {
  requirePermission(c.get('actor'), 'orders.csv');
  const b = z.object({ fecha: Fecha, cliente: z.string().min(1).max(40), reference: z.string().trim().min(3).max(200), confirmedManualUpload: z.literal(true) }).parse(await c.req.json());
  const g = (await gruposDelDia(c.env, b.fecha)).find((x) => x.codCliente === b.cliente);
  if (!g) return c.json({ error: 'CSV_NOT_FOUND' }, 404);
  const store = new Store(c.env), actor = c.get('actor').subject, marcadas: string[] = [];
  for (const o of g.ordenes) {
    const record = await store.getOrder(o.id);
    if (!record || record.order.status !== 'csv_generated') continue;
    if (!(await store.transition(record.order, 'completed'))) continue;
    await store.patch('generated_csvs', o.csvId, { loaded_by: actor, loaded_at: new Date().toISOString() });
    await store.audit(actor, 'erp.manual_upload_confirmed', 'order', o.id, { reference: b.reference, archivo: g.archivo });
    marcadas.push(o.oc ?? o.id);
  }
  return c.json({ archivo: g.archivo, marcadas });
});

export default routes;
