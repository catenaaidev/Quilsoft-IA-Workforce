import { Hono } from 'hono';
import { z } from 'zod';
import { sha256Hex, sniffMime } from '@workforce/domain';
import { Store } from './store';
import type { Bindings, AppVariables } from './types';

/**
 * Ingesta desde el "lector de Outlook": un script en una PC con Outlook clásico abierto con el
 * buzón exportorders lee los correos nuevos (solo lectura) y los manda acá. Sirve cuando no hay
 * permiso de lectura por Microsoft Graph ni un dominio para recibir correos.
 *
 * - No usa sesión BESA: se autentica con una clave propia (EXPO_INGEST_TOKEN, secreto del servidor).
 * - Mismas reglas que "Importar correo": tipo de archivo por contenido, sin duplicados, auditado.
 * - El script no envía, no responde, no mueve ni marca como leído ningún correo.
 */
const MAX_ADJUNTO = 12 * 1024 * 1024;
const routes = new Hono<{ Bindings: Bindings; Variables: AppVariables }>();

/** Comparación en tiempo constante (no revela cuántos caracteres coinciden). */
function iguales(a: string, b: string) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}
function autorizado(env: Bindings, header: string | undefined): 'ok' | 'sin_configurar' | 'no' {
  const clave = env.EXPO_INGEST_TOKEN?.trim();
  if (!clave || clave.length < 32) return 'sin_configurar';
  const dada = /^Bearer\s+(.+)$/i.exec(header ?? '')?.[1]?.trim() ?? '';
  return dada && iguales(dada, clave) ? 'ok' : 'no';
}
const negar = (c: any, r: 'sin_configurar' | 'no') => r === 'sin_configurar' ? c.json({ error: 'Ingesta no configurada en el servidor' }, 503) : c.json({ error: 'UNAUTHENTICATED' }, 401);

/** Un correo leído por el lector de Outlook (con sus adjuntos). */
routes.post('/correos/ingesta', async (c) => {
  const r = autorizado(c.env, c.req.header('authorization'));
  if (r !== 'ok') return negar(c, r);
  try {
    const form = await c.req.formData();
    const campo = (k: string, max: number) => { const v = form.get(k); return typeof v === 'string' ? v.trim().slice(0, max) : ''; };
    const messageId = campo('messageId', 500);
    if (!messageId) return c.json({ error: 'Falta messageId' }, 400);
    const remitente = campo('remitente', 320) || null, asunto = campo('asunto', 160) || '(sin asunto)', cuerpo = campo('cuerpo', 8000);
    const fechaTxt = campo('fecha', 40), fecha = fechaTxt && !Number.isNaN(Date.parse(fechaTxt)) ? new Date(fechaTxt).toISOString() : new Date().toISOString();
    const env = c.env, store = new Store(env);
    const clave = `outlook:${(await sha256Hex(new TextEncoder().encode(messageId).buffer as ArrayBuffer)).slice(0, 40)}`;
    const ya = await env.DB.prepare('SELECT order_id, status FROM received_emails WHERE graph_message_id = ?').bind(clave).first<{ order_id: string | null; status: string }>();
    if (ya) return c.json({ estado: 'duplicado', orderId: ya.order_id });

    const adjuntos: { name: string; mime: string; bytes: Uint8Array; hash: string }[] = [];
    for (const f of form.getAll('files')) {
      if (typeof f === 'string') continue;
      const bytes = new Uint8Array(await f.arrayBuffer());
      if (!bytes.length || bytes.length > MAX_ADJUNTO) continue;
      const mime = sniffMime(bytes.buffer as ArrayBuffer, f.name || '');
      if (!mime) continue;
      const hash = await sha256Hex(bytes.buffer as ArrayBuffer);
      if (!adjuntos.some((a) => a.hash === hash)) adjuntos.push({ name: (f.name || 'adjunto').slice(0, 200), mime, bytes, hash });
    }
    const registrar = (status: string, orderId: string | null) => store.upsert('received_emails', { graph_message_id: clave, order_id: orderId, sender_address: remitente, subject: asunto, received_at: fecha, status }, 'graph_message_id');
    if (!adjuntos.length) { await registrar('ignored_no_valid_attachment', null); return c.json({ estado: 'sin_adjuntos_validos' }); }

    const [order] = await store.insert('orders', { order_number: null, client: null, issued_at: null, status: 'received', origin: 'outlook', email_message_id: clave, created_by: 'lector-outlook', received_at: fecha });
    // Trazabilidad: el correo original (.msg de Outlook) y su texto quedan guardados.
    const original = form.get('original');
    if (original && typeof original !== 'string' && original.size > 0 && original.size <= 25 * 1024 * 1024) {
      const b = new Uint8Array(await original.arrayBuffer());
      await env.DOCS.put(`emails/${order.id}/original.msg`, b, { httpMetadata: { contentType: 'application/vnd.ms-outlook' }, customMetadata: { sha256: await sha256Hex(b.buffer as ArrayBuffer) } });
    }
    await env.DOCS.put(`emails/${order.id}/correo.json`, JSON.stringify({ de: remitente, asunto, fecha, texto: cuerpo, adjuntos: adjuntos.map((a) => a.name) }), { httpMetadata: { contentType: 'application/json' } });
    for (const a of adjuntos) {
      const key = `original/${order.id}/${crypto.randomUUID()}`;
      await env.DOCS.put(key, a.bytes, { httpMetadata: { contentType: a.mime }, customMetadata: { hash: a.hash } });
      const [doc] = await store.insert('documents', { order_id: order.id, original_filename: a.name, mime_type: a.mime, size_bytes: a.bytes.length, sha256: a.hash, r2_key: key });
      await env.JOBS.send({ orderId: order.id, documentId: doc.id });
    }
    await registrar('received', order.id);
    await store.audit('lector-outlook', 'email.outlook_received', 'order', order.id, { remitente, asunto, fecha, adjuntos: adjuntos.map((a) => ({ name: a.name, mime: a.mime, sha256: a.hash })) });
    return c.json({ estado: 'creada', orderId: order.id, adjuntos: adjuntos.map((a) => a.name) });
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e).slice(0, 200) }, 400);
  }
});

/** Latido de cada vuelta del lector: deja registro de la consulta (para "Conectado" y "Última lectura"). */
routes.post('/correos/ingesta/latido', async (c) => {
  const r = autorizado(c.env, c.req.header('authorization'));
  if (r !== 'ok') return negar(c, r);
  try {
    const b = z.object({ vistos: z.number().int().min(0).max(100000), enviados: z.number().int().min(0).max(100000), ignorados: z.number().int().min(0).max(100000).default(0), error: z.string().max(300).nullable().optional(), buzon: z.string().max(320).optional() }).parse(await c.req.json());
    const ahora = new Date().toISOString();
    await c.env.DB.prepare('INSERT INTO mail_poll_runs(id,started_at,finished_at,result,messages_seen,orders_created,attachments_queued,ignored,error) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(crypto.randomUUID(), ahora, ahora, b.error ? 'error' : 'ok', b.vistos, b.enviados, 0, b.ignorados, b.error ? `Lector de Outlook: ${b.error}` : null).run();
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: String((e as Error)?.message ?? e).slice(0, 200) }, 400); }
});

export default routes;
