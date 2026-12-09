import { describe, expect, it } from 'vitest';
import app from '../src/app';
import { crearEnv, COOKIE } from './helpers/entorno';

const H = { ...COOKIE, origin: 'http://localhost', 'content-type': 'application/json' };

describe('¿De qué cliente es esta OC?', () => {
  it('una persona elige el cliente, queda en la OC y la próxima OC del mismo nombre lo toma sola', async () => {
    const env = crearEnv();
    env.DB.raw.prepare("INSERT INTO historial_clientes(cliente, sufijo, veces) VALUES ('WINEBOW INC.', '407', 3953), ('Gallo Family Vineyards', '247', 3646)").run();
    const nueva = () => {
      const id = crypto.randomUUID();
      env.DB.raw.prepare("INSERT INTO orders(id,order_number,client,status,origin,created_by,received_at) VALUES (?,'PO1','JOHNSON BROTHERS','review','graph','system','2026-12-01T10:00:00Z')").run(id);
      return id;
    };
    const lista = await (await app.request('/api/expo/clientes-conocidos', { headers: COOKIE }, env)).json() as any[];
    expect(lista[0]).toEqual({ cliente: 'WINEBOW INC.', sufijo: '407' });

    const a = nueva();
    const r = await app.request(`/api/expo/ordenes/${a}/cliente`, { method: 'POST', headers: H, body: JSON.stringify({ sufijo: '407' }) }, env);
    expect(r.status).toBe(200);
    expect((await r.json() as any).cliente).toBe('WINEBOW INC.');
    const vista = await (await app.request(`/api/expo/ordenes/${a}/vista`, { headers: COOKIE }, env)).json() as any;
    expect(vista.clienteElegido).toMatchObject({ sufijo: '407', cliente: 'WINEBOW INC.' });

    const b = nueva();
    const vistaB = await (await app.request(`/api/expo/ordenes/${b}/vista`, { headers: COOKIE }, env)).json() as any;
    expect(vistaB.clienteElegido).toMatchObject({ sufijo: '407' });
  });

  it('rechaza un cliente que no está en el histórico', async () => {
    const env = crearEnv();
    const id = crypto.randomUUID();
    env.DB.raw.prepare("INSERT INTO orders(id,order_number,client,status,origin,created_by,received_at) VALUES (?,'PO2','X','review','graph','system','2026-12-01T10:00:00Z')").run(id);
    expect((await app.request(`/api/expo/ordenes/${id}/cliente`, { method: 'POST', headers: H, body: JSON.stringify({ sufijo: '999' }) }, env)).status).toBe(400);
  });
});
