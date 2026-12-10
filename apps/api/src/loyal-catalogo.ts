import type { Bindings } from './types';
import { explorarCatalogoQms } from './loyal-qms';
import type { LoyalResult } from './loyal';
import { Store } from './store';

/**
 * Catálogo de fichas de producto leído de Loyal QMS (SOLO LECTURA).
 * El buscador de Loyal es de texto libre y no filtra por tipo, así que se recorre la búsqueda "20" (los títulos de
 * las fichas llevan la cosecha, p. ej. "Alamos Chardonnay 2025 - Gallo Canada") y se guardan solo las "Acción"
 * con código Worknet (1234-25-248). Se hace por tramos (pocas páginas por llamada) para no exceder los límites
 * de cada ejecución; el cron de la noche lo continúa minuto a minuto hasta terminar.
 */
export const TERMINO_CATALOGO = '20';
/** Loyal no pagina (siempre devuelve la página 1) pero respeta el tamaño: se pide todo en una sola consulta. */
const POR_PAGINA = 10000;
/** Forma de pedir páginas a Loyal (ver VARIANTES_PAGINA en loyal-qms.ts). [SUPUESTO] hasta confirmarla en producción. */
const VARIANTE_PAGINA = 0;
const CODIGO_FICHA = /^(\d{1,6})-(\d{2})-(\d{3})(?![\d])/;
const limpiar = (s: string | null) => (s ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
const esAccion = (s: string | null) => (s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase() === 'accion';

export type FichaCatalogo = { codigo: string; titulo: string; sufijo: string; estado: string | null; cumplida: boolean };

/** De las filas del buscador, solo las fichas de producto (exportada para pruebas). */
/**
 * Lo que devuelve cada consulta puntual a Loyal (botón, revisión cada 30 min, "Consultar Loyal" de una OC) también
 * actualiza el catálogo: nombre y estado de la ficha quedan al día sin esperar la lectura nocturna.
 */
export function guardarFichasConsultadas(env: Bindings, resultados: LoyalResult[]): D1PreparedStatement[] {
  return resultados.filter((r) => r.source === 'loyal-api' && r.title && ['approved', 'pending'].includes(r.status)).flatMap((r) => {
    const m = CODIGO_FICHA.exec(r.sku.trim());
    if (!m) return [];
    return [env.DB.prepare(
      `INSERT INTO catalogo_loyal(codigo, titulo, sufijo_cliente, estado, cumplida, actualizado) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(codigo) DO UPDATE SET titulo = excluded.titulo, estado = excluded.estado, cumplida = excluded.cumplida, actualizado = excluded.actualizado`,
    ).bind(r.sku.trim(), r.title!, m[3], r.stage ?? null, r.status === 'approved' ? 1 : 0, new Date().toISOString())];
  });
}

export function fichasDeProducto(filas: { codigo: string | null; titulo: string | null; formulario: string | null; estado: string | null; estadoI18n: string | null }[]): FichaCatalogo[] {
  const out: FichaCatalogo[] = [];
  for (const f of filas) {
    const codigo = limpiar(f.codigo);
    const m = CODIGO_FICHA.exec(codigo);
    if (!m || !esAccion(f.formulario) || codigo.length > 30) continue;
    out.push({ codigo, titulo: limpiar(f.titulo).slice(0, 200) || codigo, sufijo: m[3], estado: limpiar(f.estado) || null, cumplida: f.estadoI18n === 'comm.action.status.complete' });
  }
  return out;
}

type Corrida = { id: string; inicio: string; fin: string | null; paginas: number; fichas: number; error: string | null };

/**
 * Avanza el recorrido del catálogo. Sin `forzar`, no arranca uno nuevo si el último terminó hace menos de 20 h.
 * Devuelve el estado de la corrida (para mostrar progreso).
 */
export async function sincronizarCatalogoLoyal(env: Bindings, opciones: { forzar?: boolean; maxPaginas?: number; actor?: string } = {}) {
  const maxPaginas = opciones.maxPaginas ?? 8;
  if (!env.LOYAL_QMS_URL || !env.LOYAL_QMS_USER || !env.LOYAL_QMS_PASSWORD) return { ok: false as const, motivo: 'Loyal QMS no está configurado' };
  let corrida = await env.DB.prepare('SELECT * FROM catalogo_loyal_corridas ORDER BY inicio DESC LIMIT 1').first<Corrida>();
  const abierta = corrida && !corrida.fin && Date.now() - Date.parse(corrida.inicio.replace(' ', 'T') + (corrida.inicio.includes('Z') ? '' : 'Z')) < 6 * 3600000;
  if (!abierta) {
    const reciente = corrida?.fin && Date.now() - Date.parse(corrida.fin) < 20 * 3600000;
    if (reciente && !opciones.forzar) return { ok: true as const, corrida, terminado: true };
    const id = crypto.randomUUID();
    await env.DB.prepare('INSERT INTO catalogo_loyal_corridas(id, inicio) VALUES (?, ?)').bind(id, new Date().toISOString()).run();
    corrida = { id, inicio: new Date().toISOString(), fin: null, paginas: 0, fichas: 0, error: null };
  }
  let { paginas, fichas } = corrida!;
  let terminado = false, error: string | null = null, firmaAnterior = '';
  for (let i = 0; i < maxPaginas; i++) {
    const r = await explorarCatalogoQms(env, TERMINO_CATALOGO, paginas * POR_PAGINA, POR_PAGINA, VARIANTE_PAGINA);
    if (!r.ok) { error = r.motivo; break; }
    // Si Loyal devuelve la misma página otra vez, no tiene sentido seguir: se corta y se avisa.
    const firma = r.filas.slice(0, 5).map((f) => f.codigo).join('|');
    if (i > 0 && firma === firmaAnterior) { error = 'Loyal devolvió la misma página dos veces (paginado no reconocido)'; terminado = true; break; }
    firmaAnterior = firma;
    const nuevas = fichasDeProducto(r.filas);
    // Si Loyal entregó menos de lo que dice tener, se guarda lo recibido y queda el aviso.
    if (typeof r.total === 'number' && r.devueltas < r.total) error = `Loyal entregó ${r.devueltas} de ${r.total} resultados`;
    for (let k = 0; k < nuevas.length; k += 100) await env.DB.batch(nuevas.slice(k, k + 100).map((f) => env.DB.prepare(
      `INSERT INTO catalogo_loyal(codigo, titulo, sufijo_cliente, estado, cumplida, actualizado) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(codigo) DO UPDATE SET titulo = excluded.titulo, sufijo_cliente = excluded.sufijo_cliente, estado = excluded.estado, cumplida = excluded.cumplida, actualizado = excluded.actualizado`,
    ).bind(f.codigo, f.titulo, f.sufijo, f.estado, f.cumplida ? 1 : 0, new Date().toISOString())));
    paginas++; fichas += nuevas.length;
    if (r.devueltas < POR_PAGINA || (typeof r.total === 'number' && paginas * POR_PAGINA >= r.total) || paginas >= 200) { terminado = true; break; }
  }
  const fin = terminado ? new Date().toISOString() : null;
  await env.DB.prepare('UPDATE catalogo_loyal_corridas SET paginas = ?, fichas = ?, fin = ?, error = ? WHERE id = ?').bind(paginas, fichas, fin, error, corrida!.id).run();
  if (terminado) await new Store(env).audit(opciones.actor ?? 'system', 'loyal.catalog_synced', 'loyal', corrida!.id, { paginas, fichas });
  return { ok: terminado || !error, corrida: { ...corrida!, paginas, fichas, fin, error }, terminado, motivo: error ?? undefined };
}

/** Fichas del catálogo de un cliente (por el sufijo del código Worknet, p. ej. 248), para ofrecer candidatos. */
export async function fichasDelCliente(env: Bindings, sufijo: string, limite = 300): Promise<FichaCatalogo[]> {
  try {
    const rows = (await env.DB.prepare('SELECT codigo, titulo, sufijo_cliente, estado, cumplida FROM catalogo_loyal WHERE sufijo_cliente = ? ORDER BY codigo DESC LIMIT ?').bind(sufijo, limite)
      .all<{ codigo: string; titulo: string; sufijo_cliente: string; estado: string | null; cumplida: number }>()).results ?? [];
    return rows.map((r) => ({ codigo: r.codigo, titulo: r.titulo, sufijo: r.sufijo_cliente, estado: r.estado, cumplida: !!r.cumplida }));
  } catch { return []; }
}
