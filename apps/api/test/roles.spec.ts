import { describe, expect, it } from 'vitest';
import app from '../src/app';
import { crearEnv, COOKIE } from './helpers/entorno';

const H = { ...COOKIE, origin: 'http://localhost', 'content-type': 'application/json' };
/** Usuario común de comercio exterior (en el acceso central no es administrador ni supervisor). */
const envUsuario = () => crearEnv({ IDENTITY: { fetch: async () => Response.json({ ok: true, principal_id: '22222222-2222-4222-8222-222222222222', name: 'Uma Usuaria', app_role: 'usuario' }) } });
const req = (env: any, metodo: string, ruta: string, body?: unknown) => app.request(ruta, { method: metodo, headers: metodo === 'GET' ? COOKIE : H, body: body === undefined ? undefined : JSON.stringify(body) }, env);

describe('Qué puede hacer un usuario común y qué queda para administradores', () => {
  it('trabaja sus OC de punta a punta: ve, aprueba y genera el CSV (no recibe "sin permiso")', async () => {
    const env = envUsuario();
    expect((await (await req(env, 'GET', '/api/me')).json() as any).actor.role).toBe('operator');
    const id = crypto.randomUUID();
    env.DB.raw.prepare("INSERT INTO orders(id,order_number,client,status,origin,created_by,received_at) VALUES (?,'OC-9','X','blocked','graph','system','2026-12-01T10:00:00Z')").run(id);
    for (const [m, r] of [['GET', '/api/expo/ordenes-datos'], ['GET', '/api/expo/ahorro'], ['GET', '/api/integrations'], ['GET', '/api/expo/fichas']] as const) expect((await req(env, m, r)).status).toBe(200);
    // Aprobar y generar CSV: con permiso (la OC no está lista, así que responde 409, no 403).
    expect((await req(env, 'POST', `/api/orders/${id}/approve`)).status).toBe(409);
    expect((await req(env, 'POST', `/api/orders/${id}/csv`)).status).not.toBe(403);
  });

  it('no puede cambiar configuración, cargar historiales ni leer el catálogo de Loyal a demanda', async () => {
    const env = envUsuario();
    expect((await req(env, 'PUT', '/api/expo/ajustes/fichas_sla_dias', { value: 5 })).status).toBe(403);
    expect((await req(env, 'POST', '/api/expo/loyal/catalogo/actualizar')).status).toBe(403);
    expect((await req(env, 'GET', '/api/expo/loyal/explorar?q=20')).status).toBe(403);
    expect((await req(env, 'GET', '/api/audit')).status).toBe(403);
  });
});
