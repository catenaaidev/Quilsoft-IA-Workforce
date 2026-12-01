import { beforeEach, describe, expect, it } from 'vitest';
import app from '../src/app';
import { crearEnv, COOKIE } from './helpers/entorno';

const CLAVE = 'k'.repeat(48);
let env: any;
beforeEach(() => { env = crearEnv({ EXPO_INGEST_TOKEN: CLAVE }); });

const enviar = (campos: Record<string, string>, archivos: { nombre: string; contenido: string | Uint8Array }[] = [], clave = CLAVE) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(campos)) fd.append(k, v);
  for (const a of archivos) fd.append('files', new File([a.contenido as BlobPart], a.nombre));
  return app.request('/api/correos/ingesta', { method: 'POST', headers: { authorization: `Bearer ${clave}` }, body: fd }, env);
};
const base = { messageId: '<abc@gallo.example>', remitente: 'Jackie.Johnsen@ejgallo.com', asunto: '12.2026.ALM International.02.xlsx', fecha: '2026-11-10T17:13:25Z', cuerpo: 'Attached is an updated shipping report.' };

describe('Lector de Outlook → ingesta (sin sesión BESA, con clave propia)', () => {
  it('rechaza sin clave configurada (503) y con clave incorrecta (401); no crea nada', async () => {
    expect((await enviar(base, [], 'otra-clave')).status).toBe(401);
    const sin = crearEnv(); // sin EXPO_INGEST_TOKEN
    const fd = new FormData(); fd.append('messageId', 'x');
    expect((await app.request('/api/correos/ingesta', { method: 'POST', headers: { authorization: `Bearer ${CLAVE}` }, body: fd }, sin)).status).toBe(503);
    expect(env.DB.raw.prepare('SELECT COUNT(*) n FROM orders').get().n).toBe(0);
  });

  it('crea la OC con el adjunto, guarda remitente/asunto/texto, encola la lectura y no duplica', async () => {
    const r = await (await enviar(base, [{ nombre: 'PO.pdf', contenido: '%PDF-1.4 orden' }, { nombre: 'virus.exe', contenido: new Uint8Array([0x4d, 0x5a, 0]) }])).json() as any;
    expect(r).toMatchObject({ estado: 'creada', adjuntos: ['PO.pdf'] });
    const o = env.DB.raw.prepare('SELECT origin, received_at FROM orders WHERE id = ?').get(r.orderId);
    expect(o).toMatchObject({ origin: 'outlook', received_at: '2026-11-10T17:13:25.000Z' });
    expect(env.DB.raw.prepare('SELECT sender_address, subject, status FROM received_emails').get()).toMatchObject({ sender_address: 'Jackie.Johnsen@ejgallo.com', status: 'received' });
    expect(env.JOBS.enviados).toHaveLength(1);
    const guardado = JSON.parse(await (await env.DOCS.get(`emails/${r.orderId}/correo.json`)).text());
    expect(guardado).toMatchObject({ de: 'Jackie.Johnsen@ejgallo.com', texto: 'Attached is an updated shipping report.' });
    // El panel de la OC muestra ese correo.
    const v = await (await app.request(`/api/expo/ordenes/${r.orderId}/vista`, { headers: COOKIE }, env)).json() as any;
    expect(v.correo).toMatchObject({ de: 'Jackie.Johnsen@ejgallo.com', asunto: base.asunto });
    expect((await (await enviar(base, [{ nombre: 'PO.pdf', contenido: '%PDF-1.4 orden' }])).json() as any).estado).toBe('duplicado');
    expect(env.DB.raw.prepare('SELECT COUNT(*) n FROM orders').get().n).toBe(1);
  });

  it('un correo sin adjuntos de OC queda registrado pero no crea orden', async () => {
    const r = await (await enviar({ ...base, messageId: '<consulta@x>', asunto: 'Consulta de precios' })).json() as any;
    expect(r.estado).toBe('sin_adjuntos_validos');
    expect(env.DB.raw.prepare('SELECT COUNT(*) n FROM orders').get().n).toBe(0);
    expect(env.DB.raw.prepare("SELECT status FROM received_emails WHERE subject = 'Consulta de precios'").get().status).toBe('ignored_no_valid_attachment');
  });

  it('el latido del lector deja la lectura registrada y el correo figura conectado (lector de Outlook)', async () => {
    const antes = await (await app.request('/api/expo/estado', { headers: COOKIE }, env)).json() as any;
    expect(antes.correo.estado).toBe('sin_consultas');
    const lat = await app.request('/api/correos/ingesta/latido', { method: 'POST', headers: { authorization: `Bearer ${CLAVE}`, 'content-type': 'application/json' }, body: JSON.stringify({ vistos: 12, enviados: 1, ignorados: 11 }) }, env);
    expect(lat.status).toBe(200);
    const despues = await (await app.request('/api/expo/estado', { headers: COOKIE }, env)).json() as any;
    expect(despues.correo).toMatchObject({ estado: 'conectado' });
    expect(despues.correo.detalle).toContain('Lector de Outlook');
    const integ = await (await app.request('/api/integrations', { headers: COOKIE }, env)).json() as any;
    expect(integ).toMatchObject({ graph: 'connected', graphSource: 'outlook' });
    expect((await app.request('/api/correos/ingesta/latido', { method: 'POST', headers: { authorization: 'Bearer mala', 'content-type': 'application/json' }, body: '{}' }, env)).status).toBe(401);
  });
});
