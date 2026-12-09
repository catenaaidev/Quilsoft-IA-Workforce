import type { Bindings } from './types';
import { checkLoyal, loyalConfigurado, type LoyalResult } from './loyal';
import { Store } from './store';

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
  for (let i = 0; i < pendientes.length; i += 6) await Promise.all(pendientes.slice(i, i + 6).map((s) => consultar(s)));

  const orders = await env.DB.prepare("SELECT id, status FROM orders WHERE status IN ('review','blocked') ORDER BY updated_at ASC LIMIT 100").all<{ id: string; status: string }>();
  for (const row of orders.results || []) {
    const record = await store.getOrder(row.id);
    if (!record || !record.lines.length) continue;
    let approved = true;
    for (const line of record.lines) {
      const result = await consultar(line.sku);
      if (result.status !== 'approved') approved = false;
      if (line.id) await store.patch('order_lines', line.id, { technical_status: result.status, technical_checked_at: ahora(), loyal_state: etapaLoyal(result) });
    }
    const wanted = approved ? 'review' : 'blocked';
    if (record.order.status !== wanted && await store.transition(record.order, wanted)) {
      (approved ? res.desbloqueadas : res.bloqueadas).push(record.order.orderNumber || record.order.id);
      // Solo se audita lo que cambia (antes se registraba cada revisión y llenaba la actividad).
      await store.audit(actor, approved ? 'loyal.order_unblocked' : 'loyal.order_blocked', 'order', row.id, { origen, source: 'read-only' });
    }
    res.checked++;
  }

  // Fichas del tablero: estado de Loyal y paso automático a "Completa" cuando está "Cumplida".
  try {
    const fichas = (await env.DB.prepare("SELECT id, sku, stage FROM fichas_seguimiento WHERE stage <> 'completa' LIMIT 300").all<{ id: string; sku: string; stage: string }>()).results ?? [];
    for (const f of fichas) {
      const r = await consultar(f.sku);
      const stmts = [env.DB.prepare('UPDATE fichas_seguimiento SET loyal_state = ?, loyal_checked_at = ? WHERE id = ?').bind(etapaLoyal(r), ahora(), f.id)];
      if (r.status === 'approved' && r.source === 'loyal-api') {
        stmts.push(env.DB.prepare('INSERT INTO fichas_eventos(id,ficha_id,kind,from_stage,to_stage,detail,actor) VALUES (?,?,?,?,?,?,?)').bind(crypto.randomUUID(), f.id, 'etapa', f.stage, 'completa', `Cumplida en Loyal (${r.stage ?? 'Cumplida'})`, actor));
        stmts.push(env.DB.prepare("UPDATE fichas_seguimiento SET stage = 'completa', stage_since = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(f.id));
        res.fichasCumplidas.push(f.sku);
      }
      await env.DB.batch(stmts);
    }
  } catch { /* antes de la migración 0016 */ }

  res.consultadas = cache.size;
  await store.audit(actor, 'loyal.sync_run', 'loyal', origen, { ordenes: res.checked, consultadas: res.consultadas, desbloqueadas: res.desbloqueadas.length, bloqueadas: res.bloqueadas.length, fichasCumplidas: res.fichasCumplidas.length });
  return res;
}
