import { afterEach, describe, expect, it, vi } from 'vitest';
import app from '../src/app';
import { worknetCsvText } from '@workforce/domain';
import { baseConsolidada } from '../src/consolidadas';
import { nombreArchivo, hoyAr } from '../src/csv-del-dia';
import { _reiniciarSesionQms } from '../src/loyal-qms';
import { crearEnv, COOKIE } from './helpers/entorno';

const H = { ...COOKIE, origin: 'http://localhost', 'content-type': 'application/json' };
afterEach(() => { vi.unstubAllGlobals(); _reiniciarSesionQms(); });

function orden(env: any, numero: string, status: string, sku = '285-25-407') {
  const id = crypto.randomUUID();
  env.DB.raw.prepare("INSERT INTO orders(id,order_number,client,status,origin,created_by,received_at) VALUES (?,?,'WINEBOW INC.',?,'graph','system','2026-12-01T10:00:00Z')").run(id, numero, status);
  env.DB.raw.prepare("INSERT INTO order_lines(id,order_id,sku,description,quantity,unit,unit_price,currency,technical_status,sort_order) VALUES (?,?,?,'Vino',10,'cajas',20,'USD','pending',0)").run(crypto.randomUUID(), id, sku);
  return id;
}

describe('OC consolidadas V + J', () => {
  it('reconoce las dos mitades por la letra final', () => {
    expect(baseConsolidada('MD2AR265582-0776115V')).toEqual({ base: 'MD2AR265582-0776115', letra: 'V' });
    expect(baseConsolidada('MD2AR265582-0776115J')).toEqual({ base: 'MD2AR265582-0776115', letra: 'J' });
    expect(baseConsolidada('TEST002P-1VF')).toBeNull();
    expect(baseConsolidada('PO0784042')).toBeNull();
  });

  it('no se aprueba una mitad si la otra sigue frenada', async () => {
    const env = crearEnv();
    const v = orden(env, 'MD2AR265582-0776115V', 'review');
    orden(env, 'MD2AR265582-0776115J', 'blocked');
    const r = await app.request(`/api/orders/${v}/approve`, { method: 'POST', headers: H }, env);
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: 'CONSOLIDADA_BLOQUEADA', pareja: 'MD2AR265582-0776115J' });
    const vista = await (await app.request(`/api/expo/ordenes/${v}/vista`, { headers: COOKIE }, env)).json() as any;
    expect(vista.consolidadaCon).toMatchObject({ order_number: 'MD2AR265582-0776115J', status: 'blocked' });
  });

  it('la revisión de Loyal frena las dos si una mitad tiene un producto sin ficha', async () => {
    const env = crearEnv({ LOYAL_QMS_URL: 'https://loyal.prueba.example', LOYAL_QMS_USER: 'u', LOYAL_QMS_PASSWORD: 'p' });
    const v = orden(env, 'MD2AR1-0001V', 'review', '285-25-407');
    const j = orden(env, 'MD2AR1-0001J', 'review', '999-25-407');
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.endsWith('/login.jsp')) return new Response('<html></html>', { headers: { 'set-cookie': 'JSESSIONID=x; Path=/' } });
      if (url.includes('/rest/companies')) return Response.json({ companies: [[1, 'BESA']] });
      if (url.endsWith('/j_spring_security_check')) return new Response(null, { status: 302, headers: { location: 'https://loyal.prueba.example/', 'set-cookie': 'JSESSIONID=abc; Path=/' } });
      const b = JSON.parse(String(init!.body));
      const ok = b.search === '285-25-407';
      return Response.json({ success: true, search_term: b.search, batch: { current: 1, size: 10, total: 1 }, results: [{ code: b.search, viewEngineCode: b.search, abstractFormName: 'Acción', state: ok ? 'Cumplida' : 'En curso', status_i18n: ok ? 'comm.action.status.complete' : 'comm.action.status.open', title: 'x' }] });
    });
    const r = await app.request('/api/expo/loyal/actualizar', { method: 'POST', headers: H }, env);
    expect(r.status).toBe(200);
    const st = (id: string) => env.DB.raw.prepare('SELECT status FROM orders WHERE id = ?').get(id).status;
    expect(st(j)).toBe('blocked');
    expect(st(v)).toBe('blocked');
  });
});

describe('Un CSV por cliente y por día', () => {
  it('nombre del archivo como los de Exportación', () => {
    expect(nombreArchivo('WINEBOW INC.', '986407EXP', '2026-10-23')).toBe('WINEBOW_23-10_.csv');
    expect(nombreArchivo('THE STACOLE COMPANY, INC.', '123456EXP', '2026-12-09')).toBe('STACOLE_09-12_.csv');
  });

  it('junta las OC del mismo cliente generadas hoy y al confirmar la carga marca todas', async () => {
    const env = crearEnv();
    const db = env.DB.raw;
    db.prepare("INSERT INTO historial_clientes(cliente, sufijo, veces) VALUES ('WINEBOW INC.', '407', 10)").run();
    const csv = (oc: string, cod: string) => { const r = Array(22).fill(''); r[0] = oc; r[2] = '1/12/2026'; r[3] = '28/12/2026'; r[4] = cod; return worknetCsvText([r]); };
    const ids: string[] = [];
    for (const [oc, cod] of [['A-1V', '986407EXP'], ['A-1J', '986407EXP'], ['B-9', '999247EXP']]) {
      const id = orden(env, oc, 'csv_generated'); ids.push(id);
      const key = `csv/${id}/x.csv`;
      await env.DOCS.put(key, csv(oc, cod));
      db.prepare("INSERT INTO generated_csvs(id,order_id,mapping_id,r2_key,hash,generated_by,created_at) VALUES (?,?,'worknet-22-v1',?,'h','u',datetime('now'))").run(crypto.randomUUID(), id, key);
    }
    const d = await (await app.request('/api/expo/csv-del-dia', { headers: COOKIE }, env)).json() as any;
    expect(d).toMatchObject({ fecha: hoyAr() });
    const w = d.grupos.find((g: any) => g.codCliente === '986407EXP');
    expect(w).toMatchObject({ cliente: 'WINEBOW INC.', lineas: 2, pendientes: 2 });
    expect(w.archivo).toMatch(/^WINEBOW_\d{2}-\d{2}_\.csv$/);
    expect(d.grupos).toHaveLength(2);

    const res = await app.request(`/api/expo/csv-del-dia/descargar?fecha=${d.fecha}&cliente=986407EXP`, { headers: COOKIE }, env);
    expect(res.headers.get('content-disposition')).toContain(w.archivo);
    const texto = await res.text();
    expect(texto.split('\r\n').filter(Boolean)).toHaveLength(3); // encabezado + 2 líneas
    expect(texto.startsWith('﻿')).toBe(false);

    const c = await app.request('/api/expo/csv-del-dia/cargado', { method: 'POST', headers: H, body: JSON.stringify({ fecha: d.fecha, cliente: '986407EXP', reference: 'PED-123', confirmedManualUpload: true }) }, env);
    expect((await c.json() as any).marcadas.sort()).toEqual(['A-1J', 'A-1V']);
    const st = (id: string) => db.prepare('SELECT status FROM orders WHERE id = ?').get(id).status;
    expect([st(ids[0]), st(ids[1]), st(ids[2])]).toEqual(['completed', 'completed', 'csv_generated']);
  });
});
