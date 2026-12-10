import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../src/app';
import { tocaRevisarLoyal, proximaRevisionLoyal } from '../src/loyal-sync';
import { fichasDeProducto, sincronizarCatalogoLoyal, fichasDelCliente } from '../src/loyal-catalogo';
import { _reiniciarSesionQms } from '../src/loyal-qms';
import { crearEnv, COOKIE } from './helpers/entorno';

const BASE = 'https://loyal.prueba.example';
const LOYAL = { LOYAL_QMS_URL: BASE, LOYAL_QMS_USER: 'tecnico', LOYAL_QMS_PASSWORD: 'clave-de-prueba' };
const H = { ...COOKIE, origin: 'http://localhost', 'content-type': 'application/json' };
const json = (b: unknown) => Response.json(b);
const accion = (code: string, state: string, i18n: string, title = 'Producto ' + code) => ({ code, viewEngineCode: code, abstractFormName: 'Acción', state, status_i18n: i18n, title });
const CUMPLIDA = 'comm.action.status.complete';

/** Loyal simulado: login + buscador. `buscar(texto, start, length)` devuelve las filas. */
function loyalFalso(buscar: (texto: string, start: number, length: number) => { results: unknown[]; total?: number }) {
  const posts: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url.endsWith('/login.jsp')) return new Response('<html></html>', { headers: { 'set-cookie': 'JSESSIONID=previa; Path=/' } });
    if (url.includes('/rest/companies')) return json({ companies: [[1, 'BESA']] });
    if (init?.method === 'POST') posts.push(new URL(url).pathname);
    if (url.endsWith('/j_spring_security_check')) return new Response(null, { status: 302, headers: { location: BASE + '/', 'set-cookie': 'JSESSIONID=abc; Path=/' } });
    const b = JSON.parse(String(init!.body));
    const r = buscar(b.search, b.start, b.length);
    return json({ success: true, search_term: b.search, batch: { current: 1, size: b.length, total: r.total ?? r.results.length }, results: r.results });
  });
  return posts;
}

beforeEach(() => _reiniciarSesionQms());
afterEach(() => vi.unstubAllGlobals());

describe('Frecuencia de revisión de Loyal', () => {
  it('cada 30 min en horario laboral argentino; cada 4 h el resto', () => {
    expect(tocaRevisarLoyal(new Date('2026-12-09T14:30:00Z'))).toBe(true);   // miércoles 11:30 AR
    expect(tocaRevisarLoyal(new Date('2026-12-09T14:15:00Z'))).toBe(false);
    expect(tocaRevisarLoyal(new Date('2026-12-12T14:30:00Z'))).toBe(false);  // sábado
    expect(tocaRevisarLoyal(new Date('2026-12-12T16:00:00Z'))).toBe(true);   // sábado, múltiplo de 4 h
    expect(proximaRevisionLoyal(new Date('2026-12-09T14:31:00Z'))).toBe('2026-12-09T15:00:00.000Z');
  });
});

describe('Botón "Actualizar estados desde Loyal"', () => {
  it('desbloquea la OC y pasa la ficha a Completa cuando Loyal dice Cumplida (solo búsquedas)', async () => {
    const env = crearEnv(LOYAL);
    const db = env.DB.raw;
    const orderId = crypto.randomUUID(), fichaId = crypto.randomUUID();
    db.prepare("INSERT INTO orders(id,order_number,client,status,origin,created_by,received_at) VALUES (?,'OC-1','987248EXP','blocked','graph','system','2026-12-01T10:00:00Z')").run(orderId);
    db.prepare("INSERT INTO order_lines(id,order_id,sku,description,quantity,unit,unit_price,currency,technical_status,sort_order) VALUES (?,?,'5974-25-248','Alamos Chardonnay',224,'cajas',34.6,'USD','pending',0)").run(crypto.randomUUID(), orderId);
    db.prepare("INSERT INTO fichas_seguimiento(id,sku,stage,created_by) VALUES (?,'5974-25-248','aprobacion','system')").run(fichaId);
    const posts = loyalFalso(() => ({ results: [accion('5974-25-248', 'Cumplida', CUMPLIDA)] }));
    const r = await app.request('/api/expo/loyal/actualizar', { method: 'POST', headers: H }, env);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ checked: 1, desbloqueadas: ['OC-1'], fichasCumplidas: ['5974-25-248'] });
    expect(db.prepare('SELECT status FROM orders WHERE id = ?').get(orderId).status).toBe('review');
    expect(db.prepare('SELECT stage, loyal_state FROM fichas_seguimiento WHERE id = ?').get(fichaId)).toEqual({ stage: 'completa', loyal_state: 'Cumplida' });
    expect(new Set(posts)).toEqual(new Set(['/j_spring_security_check', '/rest/search/simpleSearch']));
    const f = await (await app.request('/api/expo/fichas', { headers: COOKIE }, env)).json() as any;
    expect(f.loyal.ultimaRevision).toBeTruthy();
  });

  it('si Loyal la tiene en curso, la ficha muestra el estado y no se completa', async () => {
    const env = crearEnv(LOYAL);
    const fichaId = crypto.randomUUID();
    env.DB.raw.prepare("INSERT INTO fichas_seguimiento(id,sku,stage,created_by) VALUES (?,'5974-25-248','aprobacion','system')").run(fichaId);
    loyalFalso(() => ({ results: [accion('5974-25-248', 'Verificada Efectiva', 'comm.action.status.effectiveverificated')] }));
    await app.request('/api/expo/loyal/actualizar', { method: 'POST', headers: H }, env);
    expect(env.DB.raw.prepare('SELECT stage, loyal_state FROM fichas_seguimiento WHERE id = ?').get(fichaId)).toEqual({ stage: 'aprobacion', loyal_state: 'Verificada Efectiva' });
  });
});

describe('Catálogo de fichas de Loyal', () => {
  it('se queda solo con las Acciones con código Worknet y limpia el resaltado', () => {
    expect(fichasDeProducto([
      { codigo: '5974-25-248', titulo: 'Alamos <B>Chardonnay</B> 2025 - Gallo Canada', formulario: 'Acción', estado: 'Cumplida', estadoI18n: CUMPLIDA },
      { codigo: 'R01-PG-17-0925-VF', titulo: 'Buzón de quejas', formulario: 'Tarea', estado: 'Pendiente', estadoI18n: 'x' },
      { codigo: 'CD-TS-71-2023', titulo: 'NC', formulario: 'Acción', estado: 'Cerrado', estadoI18n: 'x' },
    ])).toEqual([{ codigo: '5974-25-248', titulo: 'Alamos Chardonnay 2025 - Gallo Canada', sufijo: '248', estado: 'Cumplida', cumplida: true }]);
  });

  it('pide todo en una sola consulta (Loyal no pagina) y queda disponible por cliente', async () => {
    const env = crearEnv(LOYAL);
    const todas = [
      accion('5966-25-248', 'Cumplida', CUMPLIDA, 'Alamos Malbec 2025 - Gallo Canada'),
      accion('5200-25-407', 'Acción Inmediata', 'x', 'Catena Malbec 2025 - Winebow'),
      ...Array.from({ length: 300 }, (_, i) => ({ code: `T-${i}`, viewEngineCode: `T-${i}`, abstractFormName: 'Tarea', state: 'x', status_i18n: 'x', title: 't' })),
    ];
    const pedidos: number[] = [];
    // Igual que Loyal real: ignora "start", respeta el tamaño.
    loyalFalso((_t, _start, length) => { pedidos.push(length); return { total: todas.length, results: todas.slice(0, length) }; });
    const r = await sincronizarCatalogoLoyal(env, { forzar: true }) as any;
    expect(r).toMatchObject({ ok: true, terminado: true, corrida: { paginas: 1, fichas: 2, error: null } });
    expect(pedidos).toEqual([10000]);
    expect((await fichasDelCliente(env, '248')).map((f) => [f.codigo, f.titulo, f.cumplida])).toEqual([['5966-25-248', 'Alamos Malbec 2025 - Gallo Canada', true]]);
    // Recién terminado: sin "forzar" no vuelve a recorrer.
    expect(await sincronizarCatalogoLoyal(env, {}) as any).toMatchObject({ terminado: true });
    const resumen = await (await app.request('/api/expo/loyal/catalogo', { headers: COOKIE }, env)).json() as any;
    expect(resumen).toMatchObject({ total: 2, cumplidas: 1, clientes: 2 });
  });

  it('si Loyal entrega menos de lo que dice tener, guarda lo recibido y deja el aviso', async () => {
    const env = crearEnv(LOYAL);
    loyalFalso(() => ({ total: 6250, results: [accion('5966-25-248', 'Cumplida', CUMPLIDA)] }));
    const r = await sincronizarCatalogoLoyal(env, { forzar: true }) as any;
    expect(r).toMatchObject({ ok: true, terminado: true, corrida: { fichas: 1 } });
    expect(r.corrida.error).toBe('Loyal entregó 1 de 6250 resultados');
  });
});

describe('Nombre de la ficha de Loyal', () => {
  it('la consulta guarda el título de la ficha y la OC lo muestra junto al código', async () => {
    const env = crearEnv(LOYAL);
    const db = env.DB.raw;
    const orderId = crypto.randomUUID();
    db.prepare("INSERT INTO orders(id,order_number,client,status,origin,created_by,received_at) VALUES (?,'OC-7','987248EXP','blocked','graph','system','2026-12-01T10:00:00Z')").run(orderId);
    db.prepare("INSERT INTO order_lines(id,order_id,sku,description,quantity,unit,unit_price,currency,technical_status,sort_order) VALUES (?,?,'5964-25-248','ALAMS ARG CABSV',10,'cajas',30,'USD','pending',0)").run(crypto.randomUUID(), orderId);
    loyalFalso(() => ({ results: [accion('5964-25-248', 'Cumplida', CUMPLIDA, 'Alamos Cabernet Sauvignon 2025 - <B>Gallo Canada</B> b/liviana')] }));
    expect((await app.request('/api/expo/loyal/actualizar', { method: 'POST', headers: H }, env)).status).toBe(200);
    expect(db.prepare("SELECT titulo, sufijo_cliente, cumplida FROM catalogo_loyal WHERE codigo = '5964-25-248'").get())
      .toEqual({ titulo: 'Alamos Cabernet Sauvignon 2025 - Gallo Canada b/liviana', sufijo_cliente: '248', cumplida: 1 });
    const v = await (await app.request(`/api/expo/ordenes/${orderId}/vista`, { headers: COOKIE }, env)).json() as any;
    expect(v.lineas[0].nombreLoyal).toBe('Alamos Cabernet Sauvignon 2025 - Gallo Canada b/liviana');
  });
});
