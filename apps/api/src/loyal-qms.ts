import type { Bindings } from './types';
import type { LoyalResult } from './loyal';

/**
 * Consulta de fichas técnicas en Loyal QMS (besa.loyal-solutions.com), SOLO LECTURA.
 *
 * Loyal no publica una API oficial: se usa la misma API interna que usa su página
 * (inicio de sesión Spring Security + búsqueda simple). Puede cambiar con una actualización
 * de Loyal; por eso cualquier respuesta inesperada deja la ficha "sin confirmar" (fail-closed).
 *
 * Regla acordada con el negocio (08/12/2026): la ficha está aprobada cuando la Acción con el
 * código EXACTO del producto está "Cumplida" (status_i18n = comm.action.status.complete).
 */
const COMPLETA = 'comm.action.status.complete';
const SESION_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 12000;
/** Producto-cosecha y, opcionalmente, sufijo de cliente/variante: 5974-25-248, 341-26SC, 2853-25-407-A. */
export const CODIGO_WORKNET = /^\d{1,6}-\d{2,4}[A-Za-z0-9-]{0,14}$/;

type Sesion = { base: string; usuario: string; cookie: string; vence: number };
let sesion: Sesion | null = null; // se reutiliza dentro del mismo isolate; nunca se persiste
/** Tras un inicio de sesión rechazado no se reintenta por un tiempo: evita bloquear el usuario en Loyal. */
const PAUSA_LOGIN_MS = 30 * 60 * 1000;
let loginRechazado: { credencial: string; hasta: number; motivo: string } | null = null;
/** Huella en memoria de usuario+contraseña: si se cargan credenciales nuevas, la pausa se levanta. Nunca se guarda ni se registra. */
async function huella(env: Bindings) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${env.LOYAL_QMS_USER}\u0000${env.LOYAL_QMS_PASSWORD}`));
  return [...new Uint8Array(d)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}
/** Códigos que Loyal devuelve en login.jsp?login_error=N (tomados de su pantalla de inicio). */
const MOTIVO_LOGIN: Record<string, string> = {
  '1': 'usuario o contraseña incorrectos', '2': 'usuario bloqueado', '3': 'sin licencia disponible',
  '4': 'empresa incorrecta', '5': 'usuario deshabilitado',
};
class LoginRechazado extends Error {}

export const qmsConfigurado = (env: Bindings) => Boolean(env.LOYAL_QMS_URL && env.LOYAL_QMS_USER && env.LOYAL_QMS_PASSWORD);

/** Solo HTTPS a un host público; sin credenciales en la URL; sin ruta (las rutas son fijas). */
function baseSegura(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return null;
    if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2[0-9]|3[01])\.)/i.test(u.hostname)) return null;
    return u.origin;
  } catch { return null; }
}

const normalizar = (s: string) => s.replace(/<[^>]*>/g, '').trim().toUpperCase();
const esAccion = (s: unknown) => typeof s === 'string' && s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase() === 'accion';

function cookiesDe(res: Response): string {
  const h = res.headers as Headers & { getSetCookie?: () => string[]; getAll?: (n: string) => string[] };
  const lista = h.getSetCookie?.() ?? h.getAll?.('set-cookie') ?? (res.headers.get('set-cookie') ? [res.headers.get('set-cookie') as string] : []);
  return lista.map((c) => c.split(';')[0].trim()).filter((c) => /^[A-Za-z0-9_.-]+=/.test(c)).join('; ');
}

/** Une cookies: las nuevas reemplazan a las de igual nombre. */
function unir(a: string, b: string): string {
  const m = new Map<string, string>();
  for (const c of [...a.split('; '), ...b.split('; ')]) { const i = c.indexOf('='); if (i > 0) m.set(c.slice(0, i), c); }
  return [...m.values()].join('; ');
}

/**
 * Reproduce el inicio de sesión del navegador: abre login.jsp (cookie de sesión), pide empresas
 * y módulos de la empresa (la pantalla lo hace antes de enviar) y recién entonces envía el formulario.
 */
async function iniciarSesion(env: Bindings, base: string): Promise<string> {
  const empresa = (env.LOYAL_QMS_COMPANY_ID || '1').trim();
  const comunes = { 'user-agent': 'Mozilla/5.0 (EXPO AI Agent; lectura de fichas)', 'accept-language': 'es' };
  const previo = await fetch(`${base}/login.jsp`, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { ...comunes, accept: 'text/html' } });
  let cookie = cookiesDe(previo);
  for (const ruta of ['/rest/companies', `/rest/companies/${encodeURIComponent(empresa)}/modules`]) {
    const r = await fetch(`${base}${ruta}`, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { ...comunes, accept: 'application/json', cookie, referer: `${base}/login.jsp` } });
    cookie = unir(cookie, cookiesDe(r));
  }
  const cuerpo = new URLSearchParams({
    j_loginType: 'form', username: (env.LOYAL_QMS_USER || '').trim(), password: (env.LOYAL_QMS_PASSWORD || '').replace(/[\r\n]+$/, ''),
    j_companyId: empresa, j_moduleId: '2' /* QMS */, j_userLang: 'es',
  });
  const res = await fetch(`${base}/j_spring_security_check`, {
    method: 'POST', body: cuerpo.toString(), redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { ...comunes, 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html', origin: base, referer: `${base}/login.jsp`, ...(cookie ? { cookie } : {}) },
  });
  const destino = res.headers.get('location') || '';
  cookie = unir(cookie, cookiesDe(res));
  // Éxito = redirección fuera de la página de login, con cookie de sesión.
  if (res.status < 300 || res.status >= 400 || /login\.jsp|error/i.test(destino) || !cookie) {
    const codigo = destino.match(/login_error=(\d+)/)?.[1];
    throw new LoginRechazado(codigo ? (MOTIVO_LOGIN[codigo] ?? `código ${codigo}`) : `respuesta inesperada (HTTP ${res.status})`);
  }
  return cookie;
}

/**
 * Formas de pedir la página N al buscador (Loyal ignora "start" y responde con batch {current, size, total}).
 * Mientras no se sepa cuál usa, el catálogo prueba la que esté configurada; la exploración permite comparar.
 */
export const VARIANTES_PAGINA = [
  { nombre: 'start', cuerpo: (_n: number, _l: number) => ({}), query: (_n: number, _l: number) => '' },
  { nombre: 'current+size', cuerpo: (n: number, l: number) => ({ current: n, size: l }), query: () => '' },
  { nombre: 'page+size', cuerpo: (n: number, l: number) => ({ page: n, size: l }), query: () => '' },
  { nombre: 'batch{}', cuerpo: (n: number, l: number) => ({ batch: { current: n, size: l } }), query: () => '' },
  { nombre: 'batch=n', cuerpo: (n: number) => ({ batch: n }), query: () => '' },
  { nombre: 'query batch', cuerpo: () => ({}), query: (n: number, l: number) => `?batch=${n}&size=${l}` },
  { nombre: 'query page', cuerpo: () => ({}), query: (n: number, l: number) => `?page=${n}&size=${l}` },
  { nombre: 'draw=n', cuerpo: (n: number) => ({ draw: n }), query: () => '' },
] as const;

async function buscar(base: string, cookie: string, codigo: string, start = 0, length = 50, variante = 0): Promise<Response> {
  const v = VARIANTES_PAGINA[variante] ?? VARIANTES_PAGINA[0];
  const n = Math.floor(start / Math.max(1, length)) + 1; // página 1-based
  return fetch(`${base}/rest/search/simpleSearch${v.query(n, length)}`, {
    // Pedidos grandes (catálogo completo en una sola consulta) tienen más tiempo.
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(length > 500 ? 60000 : TIMEOUT_MS),
    headers: { 'content-type': 'application/json', accept: 'application/json', cookie },
    body: JSON.stringify({ draw: 1, start, length, search: codigo, total: 0, ...v.cuerpo(n, length) }),
  });
}

/**
 * Exploración de SOLO LECTURA del buscador de Loyal (para evaluar si sirve como catálogo de productos):
 * devuelve el total que informa Loyal, las claves de la respuesta y las filas resumidas. No modifica nada.
 */
export async function explorarCatalogoQms(env: Bindings, texto: string, start = 0, length = 50, variante = 0) {
  const base = baseSegura(env.LOYAL_QMS_URL || '');
  if (!base || !env.LOYAL_QMS_USER || !env.LOYAL_QMS_PASSWORD) return { ok: false as const, motivo: 'Loyal QMS no está configurado' };
  try {
    for (let intento = 0; intento < 2; intento++) {
      if (!sesion || sesion.base !== base || sesion.usuario !== env.LOYAL_QMS_USER || sesion.vence < Date.now() || intento > 0)
        sesion = { base, usuario: env.LOYAL_QMS_USER!, cookie: await iniciarSesion(env, base), vence: Date.now() + SESION_MS };
      const res = await buscar(base, sesion.cookie, texto, start, length, variante);
      if (!(res.ok && (res.headers.get('content-type') || '').includes('json'))) { sesion = null; continue; }
      const body = await res.json() as Record<string, unknown>;
      const results = Array.isArray(body.results) ? body.results as Record<string, unknown>[] : [];
      const lote = (body.batch ?? {}) as Record<string, unknown>;
      const total = [lote.total, body.recordsTotal, body.recordsFiltered, body.total].find((v) => typeof v === 'number') ?? null;
      const txt = (v: unknown) => (typeof v === 'string' ? v.slice(0, 200) : v == null ? null : String(v).slice(0, 200));
      return {
        ok: true as const, total, devueltas: results.length, lote: { current: lote.current ?? null, size: lote.size ?? null, total: lote.total ?? null },
        clavesRespuesta: Object.keys(body).slice(0, 30), clavesFila: results[0] ? Object.keys(results[0]).slice(0, 40) : [],
        filas: results.map((x) => ({ codigo: txt(x.viewEngineCode ?? x.code), titulo: txt(x.title), formulario: txt(x.abstractFormName), estado: txt(x.state), estadoI18n: txt(x.status_i18n) })),
      };
    }
    return { ok: false as const, motivo: 'Loyal QMS no devolvió datos' };
  } catch (e) {
    sesion = null;
    return { ok: false as const, motivo: e instanceof LoginRechazado ? `Login rechazado (${e.message})` : 'No se pudo consultar Loyal QMS' };
  }
}

type Resultado = { code?: unknown; viewEngineCode?: unknown; abstractFormName?: unknown; state?: unknown; status_i18n?: unknown; title?: unknown };

/** Interpreta la respuesta de búsqueda. Exportada para pruebas. */
export function interpretarBusqueda(sku: string, body: unknown): LoyalResult {
  const r = body as { results?: unknown };
  if (!r || !Array.isArray(r.results)) return { sku, status: 'unknown', source: 'loyal-api', blockReason: 'Respuesta de Loyal QMS no reconocida' };
  const buscado = normalizar(sku);
  const acciones = (r.results as Resultado[]).filter((x) => esAccion(x.abstractFormName)
    && [x.viewEngineCode, x.code].some((c) => typeof c === 'string' && normalizar(c) === buscado));
  if (!acciones.length) return { sku, status: 'missing', source: 'loyal-api', blockReason: 'Loyal QMS no tiene una Acción con este código exacto' };
  if (acciones.some((x) => typeof x.status_i18n !== 'string' || typeof x.state !== 'string'))
    return { sku, status: 'unknown', source: 'loyal-api', blockReason: 'Respuesta de Loyal QMS sin estado verificable' };
  const abiertas = acciones.filter((x) => x.status_i18n !== COMPLETA);
  // Nombre de la ficha tal como figura en Loyal (p. ej. "Alamos Cabernet Sauvignon 2025 - Gallo Canada b/liviana").
  const title = String(acciones[0].title ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, 200) || undefined;
  if (!abiertas.length) return { sku, status: 'approved', source: 'loyal-api', stage: String(acciones[0].state).slice(0, 120), title };
  const etapa = String(abiertas[0].state).slice(0, 120);
  return { sku, status: 'pending', source: 'loyal-api', stage: etapa, title, blockReason: `Ficha en curso en Loyal QMS: ${etapa}` };
}

export async function consultarQms(env: Bindings, sku: string): Promise<LoyalResult> {
  const base = baseSegura(env.LOYAL_QMS_URL || '');
  if (!base) return { sku, status: 'unknown', source: 'unconfigured', blockReason: 'URL de Loyal QMS inválida o no autorizada' };
  if (!sku.trim()) return { sku, status: 'unknown', source: 'unconfigured', blockReason: 'Línea sin código de producto' };
  // Loyal usa el código Worknet (p. ej. 5974-25-248 o 341-26SC). Un código del cliente o una
  // descripción daría "sin ficha" engañoso: primero hay que confirmar el código Worknet.
  if (!CODIGO_WORKNET.test(sku.trim())) return { sku, status: 'unknown', source: 'unconfigured', blockReason: 'Falta confirmar el código Worknet de esta línea' };
  const credencial = await huella(env);
  if (loginRechazado && loginRechazado.credencial === credencial && loginRechazado.hasta > Date.now())
    return { sku, status: 'unknown', source: 'loyal-api', blockReason: `Loyal QMS rechazó el inicio de sesión (${loginRechazado.motivo}); se reintenta más tarde` };
  try {
    for (let intento = 0; intento < 2; intento++) {
      if (!sesion || sesion.base !== base || sesion.usuario !== env.LOYAL_QMS_USER || sesion.vence < Date.now() || intento > 0)
        sesion = { base, usuario: env.LOYAL_QMS_USER!, cookie: await iniciarSesion(env, base), vence: Date.now() + SESION_MS };
      const res = await buscar(base, sesion.cookie, sku.trim());
      const json = res.ok && (res.headers.get('content-type') || '').includes('json');
      if (!json) { sesion = null; continue; } // sesión vencida (redirige al login) → un reintento
      return interpretarBusqueda(sku, await res.json());
    }
    return { sku, status: 'unknown', source: 'loyal-api', blockReason: 'Loyal QMS no devolvió datos; no se desbloquea la OC' };
  } catch (e) {
    sesion = null;
    if (e instanceof LoginRechazado) {
      loginRechazado = { credencial, hasta: Date.now() + PAUSA_LOGIN_MS, motivo: e.message };
      console.error('LOYAL_QMS_LOGIN_REJECTED', e.message); // solo el motivo; nunca usuario ni contraseña
      return { sku, status: 'unknown', source: 'loyal-api', blockReason: `Loyal QMS rechazó el inicio de sesión (${e.message})` };
    }
    console.error('LOYAL_QMS_QUERY_FAILED', String((e as Error)?.message ?? e).slice(0, 200));
    return { sku, status: 'unknown', source: 'loyal-api', blockReason: 'No se pudo consultar Loyal QMS; no se desbloquea la OC' };
  }
}

/** Solo para pruebas. */
export const _reiniciarSesionQms = () => { sesion = null; loginRechazado = null; };
