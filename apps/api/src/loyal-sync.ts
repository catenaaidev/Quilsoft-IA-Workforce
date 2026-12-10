import type { Bindings } from './types';
import { checkLoyal, loyalConfigurado, type LoyalResult } from './loyal';
import { Store } from './store';
import { baseConsolidada } from './consolidadas';
import { guardarFichasConsultadas } from './loyal-catalogo';

/**
 * Cuándo se revalida Loyal sola: cada 30 min en horario laboral de Argentina (lun–vie, 8 a 19 h = 11 a 22 UTC)
 * y cada 4 horas el resto del tiempo. Loyal se consulta SOLO en modo lectura.
 */
export function tocaRevisarLoyal(d: Date): boolean {
  const h = d.getUTCHours(), m = d.getUTCMinutes(), dia = d.getUTCDay();
  const laboral = dia >= 1 && dia <= 5 && h >= 11 && h < 22;
  return laboral ? m % 30 === 0 : h % 4 === 0 && m === 0;
}
export function proximaRevisionLoyal(desde: Date): string {
  const d = new Date(desde); d.setUTCSeconds(0, 0);
  for (let i = 0; i < 60 * 24 * 3; i++) { d.setUTCMinutes(d.getUTCMinutes() + 1); if (tocaRevisarLoyal(d)) return d.toISOString(); }
  return d.toISOString();
}

export type ResultadoSync = { configured: boolean; checked: number; desbloqueadas: string[]; bloqueadas: string[]; fichasCumplidas: string[]; consultadas: number };

/**
 * Revalida en Loyal las OC abiertas y las fichas del tablero. Errores = la OC queda bloqueada (falla cerrado).
 * - Una OC pasa a "En revisión" solo si TODAS sus fichas están "Cumplida"; la aprobación sigue siendo manual.
 * - Una ficha del tablero pasa a "Completa" cuando Loyal la informa "Cumplida".
 */
export async function synchronizeLoyal(env: Bindings, actor = 'system', origen: 'programada' | 'manual' = 'programada'): Promise<ResultadoSync> {
  const vacio: ResultadoSync = { configured: false, checked: 0, desbloqueadas: [], bloqueadas: [], fichasCumplidas: [], consultadas: 0 };
  if (!loyalConfigurado(env)) return vacio;
  const store = new Store(env);
  const cache = new Map<string, LoyalResult>();
  const consultar = async (sku: string) => { const k = sku.trim(); if (!cache.has(k)) cache.set(k, await checkLoyal(env, k)); return cache.get(k)!; };
  const etapaLoyal = (r: LoyalResult) => (r.source === 'loyal-api' ? (r.stage ?? (r.status === 'missing' ? 'Sin ficha en Loyal' : null)) : null);
  const res: ResultadoSync = { ...vacio, configured: true };
  const ahora = () => new Date().toISOString();

  // Consultas a Loyal en paralelo (de a 6): la primera sola para iniciar sesión una vez, el resto en tandas.
  const skus = new Set<string>();
  try {
    for (const r of (await env.DB.prepare(`SELECT DISTINCT trim(l.sku) sku FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.status IN ('review','blocked') AND trim(l.sku) <> ''
      UNION SELECT DISTINCT trim(sku) FROM fichas_seguimiento WHERE stage <> 'completa'`).all<{ sku: string }>()).results ?? []) skus.add(r.sku);
  } catch { /* antes de la migración de fichas: se consulta línea por línea */ }
  const pendientes = [...skus];
  if (pendientes.length) await consultar(pendientes.shift()!);
  for (let i = 0; i < pendientes.length; i += 10) await Promise.all(pendientes.slice(i, i + 10).map((s) => consultar(s)));

  // Todas las líneas de las OC abiertas en una sola lectura; las actualizaciones van en tandas (no una por una).
  const orders = (await env.DB.prepare("SELECT id, status, order_number FROM orders WHERE status IN ('review','blocked') ORDER BY updated_at ASC LIMIT 100").all<{ id: string; status: string; order_number: string | null }>()).results ?? [];
  const lineasPorOrden = new Map<string, { id: string; sku: string }[]>();
  if (orders.length) for (const l of (await env.DB.prepare(`SELECT id, order_id, sku FROM order_lines WHERE order_id IN (${orders.map(() => '?').join(',')})`).bind(...orders.map((o) => o.id)).all<{ id: string; order_id: string; sku: string }>()).results ?? [])
    lineasPorOrden.set(l.order_id, [...(lineasPorOrden.get(l.order_id) ?? []), l]);
  const updates: D1PreparedStatement[] = [];
  const cambios: { id: string; aprobada: boolean }[] = [];
  const aprobadas = new Map<string, boolean>();
  for (const row of orders) {
    const lineas = lineasPorOrden.get(row.id) ?? [];
    if (!lineas.length) continue;
    let approved = true;
    for (const line of lineas) {
      const result = await consultar(line.sku);
      if (result.status !== 'approved') approved = false;
      updates.push(env.DB.prepare('UPDATE order_lines SET technical_status = ?, technical_checked_at = ?, loyal_state = ? WHERE id = ?').bind(result.status, ahora(), etapaLoyal(result), line.id));
    }
    aprobadas.set(row.id, approved);
    res.checked++;
  }
  // OC consolidadas V + J: se cargan juntas; si una mitad está frenada, la otra también.
  const frenadaPorBase = new Map<string, boolean>();
  for (const row of orders) { const b = baseConsolidada(row.order_number); if (b && aprobadas.get(row.id) === false) frenadaPorBase.set(b.base, true); }
  for (const row of orders) {
    if (!aprobadas.has(row.id)) continue;
    const b = baseConsolidada(row.order_number);
    const approved = aprobadas.get(row.id)! && !(b && frenadaPorBase.get(b.base));
    if (row.status !== (approved ? 'review' : 'blocked')) cambios.push({ id: row.id, aprobada: approved });
  }
  updates.push(...guardarFichasConsultadas(env, [...cache.values()]));
  for (let i = 0; i < updates.length; i += 100) await env.DB.batch(updates.slice(i, i + 100));
  for (const { id, aprobada } of cambios) {
    const record = await store.getOrder(id);
    if (!record) continue;
    const wanted = aprobada ? 'review' : 'blocked';
    const approved = aprobada, row = { id };
    if (record.order.status !== wanted && await store.transition(record.order, wanted)) {
      (approved ? res.desbloqueadas : res.bloqueadas).push(record.order.orderNumber || record.order.id);
      // Solo se audita lo que cambia (antes se registraba cada revisión y llenaba la actividad).
      await store.audit(actor, approved ? 'loyal.order_unblocked' : 'loyal.order_blocked', 'order', row.id, { origen, source: 'read-only' });
    }
  }

  // Fichas del tablero: estado de Loyal y paso automático a "Completa" cuando está "Cumplida".
  try {
    const fichas = (await env.DB.prepare("SELECT id, sku, stage FROM fichas_seguimiento WHERE stage <> 'completa' LIMIT 300").all<{ id: string; sku: string; stage: string }>()).results ?? [];
    const todas: D1PreparedStatement[] = [];
    for (const f of fichas) {
      const r = await consultar(f.sku);
      const stmts = [env.DB.prepare('UPDATE fichas_seguimiento SET loyal_state = ?, loyal_checked_at = ? WHERE id = ?').bind(etapaLoyal(r), ahora(), f.id)];
      if (r.status === 'approved' && r.source === 'loyal-api') {
        stmts.push(env.DB.prepare('INSERT INTO fichas_eventos(id,ficha_id,kind,from_stage,to_stage,detail,actor) VALUES (?,?,?,?,?,?,?)').bind(crypto.randomUUID(), f.id, 'etapa', f.stage, 'completa', `Cumplida en Loyal (${r.stage ?? 'Cumplida'})`, actor));
        stmts.push(env.DB.prepare("UPDATE fichas_seguimiento SET stage = 'completa', stage_since = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(f.id));
        res.fichasCumplidas.push(f.sku);
      }
      todas.push(...stmts);
    }
    for (let i = 0; i < todas.length; i += 100) await env.DB.batch(todas.slice(i, i + 100));
  } catch { /* antes de la migración 0016 */ }

  res.consultadas = cache.size;
  await store.audit(actor, 'loyal.sync_run', 'loyal', origen, { ordenes: res.checked, consultadas: res.consultadas, desbloqueadas: res.desbloqueadas.length, bloqueadas: res.bloqueadas.length, fichasCumplidas: res.fichasCumplidas.length });
  return res;
}
