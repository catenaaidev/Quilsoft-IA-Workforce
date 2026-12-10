import { describe, expect, it } from 'vitest';
import app from '../src/app';
import { crearEnv, COOKIE } from './helpers/entorno';

const H = { ...COOKIE, origin: 'http://localhost', 'content-type': 'application/json' };

describe('Responsable de la OC', () => {
  it('se deduce de Mis clientes y cualquier usuario la puede pasar a otro', async () => {
    const env = crearEnv();
    const id = crypto.randomUUID();
    env.DB.raw.prepare("INSERT INTO orders(id,order_number,client,status,origin,created_by,received_at) VALUES (?,'PO9','X','blocked','graph','system','2026-12-01T10:00:00Z')").run(id);
    env.DB.raw.prepare("INSERT INTO usuarios_app(subject, nombre) VALUES ('ana', 'Ana'), ('beto', 'Beto')").run();
    const fila = async () => ((await (await app.request('/api/expo/ordenes-datos', { headers: COOKIE }, env)).json()) as any[]).find((x) => x.id === id);
    expect((await fila()).responsable).toMatchObject({ asignada: false });

    const yo = ((await (await app.request('/api/expo/usuarios', { headers: COOKIE }, env)).json()) as any).yo;
    expect(yo).toBeTruthy();
    const mal = await app.request(`/api/expo/ordenes/${id}/asignar`, { method: 'POST', headers: H, body: JSON.stringify({ subject: 'nadie' }) }, env);
    expect(mal.status).toBe(400);
    const ok = await app.request(`/api/expo/ordenes/${id}/asignar`, { method: 'POST', headers: H, body: JSON.stringify({ subject: 'beto', nota: 'es de USA' }) }, env);
    expect(ok.status).toBe(200);
    expect((await fila()).responsable).toMatchObject({ asignada: true, nota: 'es de USA', personas: [{ subject: 'beto', nombre: 'Beto' }] });
  });
});
