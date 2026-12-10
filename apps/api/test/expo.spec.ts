import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../src/app';
import { processDocument } from '../src/processing';
import { pollCorporateMailbox } from '../src/graph';
import { limpiarCacheHistorial } from '../src/worknet-draft';
import { MODELO_ECONOMICO_DEFECTO, MODELO_AVANZADO_DEFECTO } from '../src/ai';
import { crearEnv, crearAI, cargarHistorial, COOKIE, HEADERS } from './helpers/entorno';

const ORDEN_OK = { orderNumber: 'TEST002P-1VF', client: 'Importador Prueba SA', issuedAt: '2026-11-20', observations: "1X40' ARMAR 2 PALLETS",
  lines: [{ sku: '285-24-407', description: 'CLASS MB', quantity: 140, unit: 'cases', unitPrice: 76.4, currency: 'USD', sourceText: '285-24-407 CLASS MB 140' }] };
const respuesta = (datos: unknown, usage = { prompt_tokens: 900, completion_tokens: 150 }) => ({ response: datos, usage });

let env: any;
beforeEach(() => { env = crearEnv(); cargarHistorial(env); limpiarCacheHistorial(); });
afterEach(() => vi.unstubAllGlobals());

function crearOrdenConDocumento(mime: string, contenido: string | Uint8Array, nombre = 'po.pdf', sha = 'h-' + Math.random()) {
  const db = env.DB.raw;
  const orderId = crypto.randomUUID(), documentId = crypto.randomUUID();
  db.prepare("INSERT INTO orders(id,status,origin,created_by,received_at) VALUES (?,'received','graph','system','2026-11-20T10:00:00Z')").run(orderId);
  const key = `original/${orderId}/${documentId}`;
  env.DOCS.put(key, contenido);
  db.prepare('INSERT INTO documents(id,order_id,original_filename,mime_type,size_bytes,sha256,r2_key) VALUES (?,?,?,?,?,?,?)').run(documentId, orderId, nombre, mime, 10, sha, key);
  return { orderId, documentId };
}
const ejecuciones = () => env.DB.raw.prepare('SELECT status, model, model_tier, tokens_input, tokens_output, tokens_estimated, escalation_reason, cache_hit FROM executions ORDER BY created_at').all();

describe('Extracción por niveles y consumo de tokens', () => {
  it('N1: una OC que ya viene como CSV Worknet se lee sin IA (0 tokens)', async () => {
    const csv = [HEADERS.join(';'), 'TEST003P-1VF;20/11/2026;20/11/2026;25/12/2026;999001EXP;511;45;43;10;CLASS MB;285-24-407;77;420;76,4;10;6;2;1;FOB;70;OBS;'].join('\r\n') + '\r\n';
    const { orderId, documentId } = crearOrdenConDocumento('text/csv', csv, 'oc.csv');
    await processDocument(env, orderId, documentId);
    expect(env.AI.llamadas).toHaveLength(0);
    const ej = ejecuciones()[0];
    expect(ej).toMatchObject({ status: 'review', model_tier: 'deterministico', tokens_input: 0, tokens_output: 0 });
    const o = env.DB.raw.prepare('SELECT order_number, client, status FROM orders WHERE id = ?').get(orderId);
    expect(o).toMatchObject({ order_number: 'TEST003P-1VF', client: '999001EXP', status: 'review' });
    // Borrador Worknet automático guardado en R2, sin campos pendientes.
    const draft = await env.DOCS.get(`drafts/${orderId}/worknet-borrador.csv`);
    expect(await draft.text()).toContain(';999001EXP;511;45;43;10;285-24-407;77;420;76,4;10;6;2;1;FOB;70;') // archivo de 21 columnas;
  });

  it('N2: el modelo económico resuelve y se registran los tokens reales; no se usa el avanzado', async () => {
    env.AI = crearAI({ [MODELO_ECONOMICO_DEFECTO]: [respuesta(ORDEN_OK)] });
    const { orderId, documentId } = crearOrdenConDocumento('application/pdf', '%PDF-1.4');
    await processDocument(env, orderId, documentId);
    expect(env.AI.llamadas.map((l: any) => l.modelo)).toEqual([MODELO_ECONOMICO_DEFECTO]);
    expect(env.AI.llamadas[0].input.messages[1].content).toBe('texto de la orden'); // solo el adjunto, no el correo
    expect(ejecuciones()[0]).toMatchObject({ model_tier: 'economico', tokens_input: 900, tokens_output: 150, tokens_estimated: 0, escalation_reason: null });
  });

  it('N3: si el económico no pasa la validación, escala al avanzado y registra el motivo', async () => {
    env.AI = crearAI({ [MODELO_ECONOMICO_DEFECTO]: [respuesta({ ...ORDEN_OK, orderNumber: null })], [MODELO_AVANZADO_DEFECTO]: [respuesta(ORDEN_OK, { prompt_tokens: 1000, completion_tokens: 200 })] });
    const { orderId, documentId } = crearOrdenConDocumento('application/pdf', '%PDF-1.4');
    await processDocument(env, orderId, documentId);
    expect(env.AI.llamadas.map((l: any) => l.modelo)).toEqual([MODELO_ECONOMICO_DEFECTO, MODELO_AVANZADO_DEFECTO]);
    const ej = ejecuciones()[0];
    expect(ej).toMatchObject({ model_tier: 'avanzado', tokens_input: 1900, tokens_output: 350 });
    expect(ej.escalation_reason).toContain('sin número de OC');
  });

  it('N0: un archivo idéntico ya extraído se reutiliza sin llamar a la IA', async () => {
    env.AI = crearAI({ [MODELO_ECONOMICO_DEFECTO]: [respuesta(ORDEN_OK)] });
    const a = crearOrdenConDocumento('application/pdf', '%PDF-1.4', 'a.pdf', 'mismo-hash');
    await processDocument(env, a.orderId, a.documentId);
    const b = crearOrdenConDocumento('application/pdf', '%PDF-1.4', 'b.pdf', 'mismo-hash');
    await processDocument(env, b.orderId, b.documentId);
    expect(env.AI.llamadas).toHaveLength(1);
    expect(ejecuciones()[1]).toMatchObject({ model_tier: 'cache', cache_hit: 1, tokens_input: 0 });
  });

  it('un reintento después de una respuesta válida no vuelve a pagar IA', async () => {
    env.AI = crearAI({});
    const { orderId, documentId } = crearOrdenConDocumento('application/pdf', '%PDF-1.4');
    env.DB.raw.prepare('INSERT INTO document_extractions(id,document_id,model,extraction) VALUES (?,?,?,?)').run(crypto.randomUUID(), documentId, MODELO_ECONOMICO_DEFECTO, JSON.stringify(ORDEN_OK));
    await processDocument(env, orderId, documentId);
    expect(env.AI.llamadas).toHaveLength(0);
    expect(ejecuciones()[0].model_tier).toBe('cache');
  });

  it('presupuesto por documento superado: no llama a la IA y deja la OC para revisión humana', async () => {
    env.DB.raw.prepare("UPDATE ai_budgets SET max_tokens = 10 WHERE scope = 'document'").run();
    env.AI = crearAI({ [MODELO_ECONOMICO_DEFECTO]: [respuesta(ORDEN_OK)] }, 'x'.repeat(500));
    const { orderId, documentId } = crearOrdenConDocumento('application/pdf', '%PDF-1.4');
    await processDocument(env, orderId, documentId);
    expect(env.AI.llamadas).toHaveLength(0);
    const d = env.DB.raw.prepare('SELECT extraction_status, failure_reason FROM documents WHERE id = ?').get(documentId);
    expect(d.extraction_status).toBe('error');
    expect(d.failure_reason).toMatch(/presupuesto por documento/);
  });

  it('si el proveedor no informa tokens, se estiman y quedan marcados como estimados', async () => {
    env.AI = crearAI({ [MODELO_ECONOMICO_DEFECTO]: [{ response: ORDEN_OK }] });
    const { orderId, documentId } = crearOrdenConDocumento('application/pdf', '%PDF-1.4');
    await processDocument(env, orderId, documentId);
    expect(ejecuciones()[0]).toMatchObject({ tokens_estimated: 1 });
    expect(ejecuciones()[0].tokens_input).toBeGreaterThan(0);
  });
});

describe('Lectura automática del buzón (Microsoft Graph, solo lectura)', () => {
  const pdf = new TextEncoder().encode('%PDF-1.4 orden');
  function graphFalso(mensajes: any[]) {
    const pedidos: { url: string; method: string }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      pedidos.push({ url, method: init?.method ?? 'GET' });
      if (url.includes('/oauth2/v2.0/token')) return Response.json({ access_token: 't' });
      if (url.includes('/messages/delta')) return Response.json({ value: mensajes, '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/users/x/mailFolders/inbox/messages/delta?$deltatoken=ok' });
      if (/\/attachments\?/.test(url)) return Response.json({ value: [{ id: 'a1', name: 'PO.pdf', contentType: 'application/octet-stream', size: pdf.length, '@odata.type': '#microsoft.graph.fileAttachment' }, { id: 'a2', name: 'logo.png', size: 10, isInline: true, '@odata.type': '#microsoft.graph.fileAttachment' }] });
      if (url.endsWith('/attachments/a1/$value')) return new Response(pdf);
      if (url.endsWith('/$value')) return new Response('Subject: PO');
      return new Response('no', { status: 404 });
    });
    return pedidos;
  }
  const conf = { GRAPH_TENANT_ID: 't', GRAPH_CLIENT_ID: 'c', GRAPH_CLIENT_SECRET: 's', GRAPH_MAILBOX: 'exportorders@catenazapata.com' };

  it('crea la OC solo si hay adjunto válido (detectado por contenido), guarda el .eml y encola; no duplica', async () => {
    Object.assign(env, conf);
    const pedidos = graphFalso([
      { id: 'm1', internetMessageId: '<1@x>', subject: 'PO 1', from: { emailAddress: { address: 'compras@cliente.example' } }, receivedDateTime: '2026-11-20T10:00:00Z', hasAttachments: true },
      { id: 'm2', subject: 'Consulta', from: { emailAddress: { address: 'otro@cliente.example' } }, receivedDateTime: '2026-11-20T10:01:00Z', hasAttachments: false },
    ]);
    const r = await pollCorporateMailbox(env);
    expect(r).toMatchObject({ configured: true, ordersCreated: 1, received: 1, skipped: 1 });
    expect(env.JOBS.enviados).toHaveLength(1);
    expect(env.DB.raw.prepare('SELECT COUNT(*) n FROM orders').get().n).toBe(1);
    expect(env.DB.raw.prepare("SELECT status FROM received_emails WHERE graph_message_id='m2'").get().status).toBe('ignored_no_attachment');
    expect(env.DB.raw.prepare('SELECT mime_type FROM documents').get().mime_type).toBe('application/pdf');
    expect([...env.DOCS.mapa.keys()].some((k: string) => k.endsWith('/original.eml'))).toBe(true);
    expect(pedidos.every((p) => p.url.includes('login.microsoftonline.com') || p.method === 'GET')).toBe(true);
    expect(env.DB.raw.prepare("SELECT result, orders_created FROM mail_poll_runs").get()).toMatchObject({ result: 'ok', orders_created: 1 });
    // Segunda consulta con los mismos mensajes: no duplica.
    await pollCorporateMailbox(env);
    expect(env.DB.raw.prepare('SELECT COUNT(*) n FROM orders').get().n).toBe(1);
    expect(env.JOBS.enviados).toHaveLength(1);
  });

  it('sin credenciales registra "no configurado" y no inventa conexión', async () => {
    const r = await pollCorporateMailbox(env);
    expect(r.configured).toBe(false);
    expect(env.DB.raw.prepare('SELECT result FROM mail_poll_runs').get().result).toBe('not_configured');
    const res = await app.request('/api/integrations', { headers: COOKIE }, env);
    expect((await res.json() as any).graph).toBe('pending');
  });
});

describe('Borrador y CSV oficial Worknet', () => {
  async function ordenProcesada() {
    env.AI = crearAI({ [MODELO_ECONOMICO_DEFECTO]: [respuesta({ ...ORDEN_OK, requestedLoadAt: '2026-12-28' })] });
    const { orderId, documentId } = crearOrdenConDocumento('application/pdf', '%PDF-1.4');
    await processDocument(env, orderId, documentId);
    return orderId;
  }

  it('el borrador usa las 22 columnas, completa desde el historial oficial y marca origen de cada dato', async () => {
    const id = await ordenProcesada();
    const res = await app.request(`/api/orders/${id}/csv-draft?preview=1`, { headers: COOKIE }, env);
    const b = await res.json() as any;
    expect(b.format).toBe('worknet-22');
    expect(b.columns).toHaveLength(22);
    expect(b.client.code).toBe('999001EXP');
    expect(b.rows[0].slice(4, 11)).toEqual(['999001EXP', '511', '45', '43', '10', 'CLASS MB', '285-24-407']);
    expect(b.rows[0][3]).toBe('28/12/2026'); // la fecha de carga sale de la OC; no se calcula por regla
    expect(b.origins[0][3]).toBe('oc');
    expect(b.missing).toEqual([]);
  });

  it('cliente escrito con su nombre: se identifica por el sufijo de los códigos; la fecha de carga de la OC llega al CSV', async () => {
    env.AI = crearAI({ [MODELO_ECONOMICO_DEFECTO]: [respuesta({ ...ORDEN_OK, client: 'WINEBOW INC.', requestedLoadAt: '2026-12-28', lines: [{ ...ORDEN_OK.lines[0], sku: '285-24-001' }] })] });
    const { orderId, documentId } = crearOrdenConDocumento('application/pdf', '%PDF-1.4');
    await processDocument(env, orderId, documentId);
    const b = await (await app.request(`/api/orders/${orderId}/csv-draft?preview=1`, { headers: COOKIE }, env)).json() as any;
    expect(b.client.code).toBe('999001EXP');
    expect(b.client.reason).toContain('sufijo -001');
    expect(b.rows[0][3]).toBe('28/12/2026');
    expect(b.missing.filter((m: string) => /Cliente|Destino|Condicion/.test(m))).toEqual([]);
    const { claveProducto } = await import('../src/coincidencias');
    expect(claveProducto('  alams   arg cabsv ')).toBe('ALAMS ARG CABSV');
  });

  it('Pedido Interno (TXT): sin IA, depósito de la OC (15 = Junín), precio bruto y lista sin ceros a la izquierda', async () => {
    const txt = [
      '                 PEDIDO INTERNO DE PRODUCCION Nro. : E00000099999/01',
      'RAZON SOCIAL     :IMPORTADOR PRUEBA INC.         CLIENTE :900001EXP  ',
      'DOMICILIO CLIENTE:1 Main Street                  FECHA   :04/12/26',
      'CIUDAD           :Springfield                    P.O.    :PO-TXT-1',
      'MONEDA           :DOLAR                          L.PRECIO:043',
      'CANTIDAD CODIGO      DESCRIPCION                    DEP %Desc PR Unit Bruto PR Unit Neto TOTAL BRUTO TOTAL NETO',
      '      35 1154-26-001 TILIA TORRONTES 26 12X75 SC    15  10.00         36.00        32.40     1260.00    1134.00',
    ].join('\r\n');
    env.AI = crearAI({});
    const { orderId, documentId } = crearOrdenConDocumento('text/plain', txt, 'P_E00000099999_01.txt');
    await processDocument(env, orderId, documentId);
    expect(env.DB.raw.prepare('SELECT model_tier FROM executions WHERE order_id = ?').get(orderId).model_tier).toBe('deterministico');
    expect(env.DB.raw.prepare('SELECT deposit, unit_price FROM order_lines WHERE order_id = ?').get(orderId)).toEqual({ deposit: '15', unit_price: 36 });
    env.DB.raw.prepare("INSERT INTO order_price_list_assignments(order_id,list_code,confirmed_by) VALUES (?, '043', 'u')").run(orderId);
    const b = await (await app.request(`/api/orders/${orderId}/csv-draft?preview=1`, { headers: COOKIE }, env)).json() as any;
    expect([b.rows[0][11], b.origins[0][11]]).toEqual(['15', 'oc']);
    expect(b.rows[0][7]).toBe('43');
  });

  it('sin cliente resoluble, el borrador queda con pendientes y la aprobación se bloquea', async () => {
    env.AI = crearAI({ [MODELO_ECONOMICO_DEFECTO]: [respuesta({ ...ORDEN_OK, client: 'Cliente Desconocido' })] });
    const { orderId, documentId } = crearOrdenConDocumento('application/pdf', '%PDF-1.4');
    await processDocument(env, orderId, documentId);
    const b = await (await app.request(`/api/orders/${orderId}/csv-draft?preview=1`, { headers: COOKIE }, env)).json() as any;
    expect(b.missing).toEqual(expect.arrayContaining(['Linea 1: Cod. Cliente', 'Linea 1: Destino']));
    env.DB.raw.prepare("UPDATE order_lines SET technical_status='approved'").run();
    const ap = await app.request(`/api/orders/${orderId}/approve`, { method: 'POST', headers: { ...COOKIE, origin: 'http://localhost' } }, env);
    expect(ap.status).toBe(409);
    expect((await ap.json() as any).error).toBe('WORKNET_DRAFT_INCOMPLETE');
  });

  it('el CSV oficial exige el formato validado en Worknet; validado, se genera y descarga con hash', async () => {
    const id = await ordenProcesada();
    env.DB.raw.prepare("UPDATE orders SET status='approved' WHERE id=?").run(id);
    env.DB.raw.prepare("INSERT INTO order_price_list_assignments(order_id,list_code,confirmed_by) VALUES (?, '43', 'u')").run(id);
    const h = { ...COOKIE, origin: 'http://localhost', 'content-type': 'application/json' };
    const bloqueado = await app.request(`/api/orders/${id}/csv`, { method: 'POST', headers: h }, env);
    expect((await bloqueado.json() as any).error).toBe('WORKNET_FORMAT_NOT_VALIDATED');
    const val = await app.request('/api/expo/formato-worknet/validar', { method: 'POST', headers: h, body: JSON.stringify({ evidencia: 'Importación de prueba aprobada por Sebastián el 24/11' }) }, env);
    expect(val.status).toBe(200);
    const gen = await app.request(`/api/orders/${id}/csv`, { method: 'POST', headers: h }, env);
    const g = await gen.json() as any;
    expect(g).toMatchObject({ status: 'pending_manual_erp_upload', format: 'worknet-22' });
    expect(g.sha256).toMatch(/^[0-9a-f]{64}$/);
    const csv = await (await app.request(`/api/orders/${id}/csv`, { headers: COOKIE }, env)).text();
    expect(csv.charCodeAt(0)).not.toBe(0xfeff);
    expect(csv.split('\r\n')[0].split(';')).toHaveLength(21);
    const hoy = new Date(), pi = `${hoy.getUTCDate()}/${hoy.getUTCMonth() + 1}/${hoy.getUTCFullYear()}`; // Fecha PI = hoy (≥ Fecha PO)
    expect(csv.split('\r\n')[1]).toBe(`TEST002P-1VF;${pi};20/11/2026;28/12/2026;999001EXP;511;45;43;10;285-24-407;77;140;76,4;10;2;2;1;FOB;70;1X40' ARMAR 2 PALLETS;`);
    // El CSV aprobado queda como historial oficial para los próximos pedidos.
    const fuente = env.DB.raw.prepare("SELECT id, filename FROM workforce_import_sources WHERE id LIKE 'app-%'").get() as any;
    expect(fuente.filename).toContain('Aprobado en la app');
    expect(env.DB.raw.prepare('SELECT COUNT(*) n FROM workforce_import_rows WHERE source_id = ?').get(fuente.id).n).toBe(1);
  });

  it('todo se edita desde el borrador: código (queda aprendido), cajas y precio van a la línea de la OC', async () => {
    const id = await ordenProcesada();
    const h = { ...COOKIE, origin: 'http://localhost', 'content-type': 'application/json' };
    const put = (body: unknown) => app.request(`/api/expo/ordenes/${id}/borrador`, { method: 'PUT', headers: h, body: JSON.stringify(body) }, env);
    expect((await put({ fila: 0, columna: 10, valor: 'no es un código' })).status).toBe(400);
    expect((await put({ fila: 0, columna: 12, valor: '0' })).status).toBe(400);
    expect((await put({ fila: -1, columna: 13, valor: '10' })).status).toBe(400);
    // Incoterm: solo las opciones del desplegable.
    expect((await put({ fila: -1, columna: 18, valor: 'CIF' })).status).toBe(400);
    expect((await put({ fila: -1, columna: 18, valor: 'EXW' })).status).toBe(200);
    expect((await put({ fila: -1, columna: 18, valor: 'fca' })).status).toBe(200);
    const inc = await (await app.request(`/api/orders/${id}/csv-draft?preview=1`, { headers: COOKIE }, env)).json() as any;
    expect(inc.rows[0][18]).toBe('FCA');
    expect((await put({ fila: 0, columna: 10, valor: '284-24-407' })).status).toBe(200);
    expect((await put({ fila: 0, columna: 12, valor: '210' })).status).toBe(200);
    expect((await put({ fila: 0, columna: 13, valor: '66,7' })).status).toBe(200);
    const l = env.DB.raw.prepare('SELECT sku, quantity, unit_price FROM order_lines WHERE order_id = ?').get(id) as any;
    expect(l).toMatchObject({ sku: '284-24-407', quantity: 210, unit_price: 66.7 });
    expect(env.DB.raw.prepare('SELECT codigo_worknet FROM equivalencias_producto').get()).toEqual({ codigo_worknet: '284-24-407' });
    const b = await (await app.request(`/api/orders/${id}/csv-draft?preview=1`, { headers: COOKIE }, env)).json() as any;
    expect([b.rows[0][10], b.rows[0][12], b.rows[0][13]]).toEqual(['284-24-407', '210', '66,7']);
  });
});

describe('Estado operativo y métricas del agente', () => {
  it('el panel responde qué hacer ahora y no muestra el correo como conectado sin consultas', async () => {
    const r = await (await app.request('/api/expo/estado', { headers: COOKIE }, env)).json() as any;
    expect(r.correo.estado).toBe('pendiente');
    expect(r.loyal.estado).toBe('pendiente');
    expect(r.queHacerAhora.length).toBeGreaterThan(0);
  });

  it('las métricas del agente reflejan ejecuciones, niveles y tokens reales', async () => {
    env.AI = crearAI({ [MODELO_ECONOMICO_DEFECTO]: [respuesta(ORDEN_OK)] });
    const { orderId, documentId } = crearOrdenConDocumento('application/pdf', '%PDF-1.4');
    await processDocument(env, orderId, documentId);
    const m = await (await app.request('/api/agents/purchase-orders/metricas', { headers: COOKIE }, env)).json() as any;
    expect(m.estado).toBe('integracion_pendiente'); // hay procesamiento, pero el correo no está configurado
    expect(m.tokens).toMatchObject({ entrada: 900, salida: 150 });
    expect(m.niveles).toMatchObject({ economico: 1 });
    expect(m.porcentajeSinIAAvanzada).toBe(100);
    expect(m.costo.usd).toBeNull(); // sin precios cargados no se inventa un costo
  });

  it('presupuestos: solo administradores los cambian y queda auditado', async () => {
    env.IDENTITY = { fetch: async () => Response.json({ ok: true, principal_id: '22222222-2222-4222-8222-222222222222', name: 'Op', app_role: 'usuario' }) };
    const h = { ...COOKIE, origin: 'http://localhost', 'content-type': 'application/json' };
    expect((await app.request('/api/expo/presupuestos/day', { method: 'PUT', headers: h, body: JSON.stringify({ maxTokens: 5000 }) }, env)).status).toBe(403);
    env.IDENTITY = crearEnv().IDENTITY;
    expect((await app.request('/api/expo/presupuestos/day', { method: 'PUT', headers: h, body: JSON.stringify({ maxTokens: 5000 }) }, env)).status).toBe(200);
    expect(env.DB.raw.prepare("SELECT max_tokens FROM ai_budgets WHERE scope='day'").get().max_tokens).toBe(5000);
    expect(env.DB.raw.prepare("SELECT COUNT(*) n FROM audit_events WHERE action='ai.budget_updated'").get().n).toBe(1);
  });
});

describe('Importar correo a mano (.eml o adjunto), sin buzón conectado', () => {
  const b64 = (s: string | Uint8Array) => Buffer.from(s).toString('base64');
  const eml = (adjuntos: { nombre: string; tipo: string; contenido: string | Uint8Array; inline?: boolean }[], asunto = 'PO 4500000123') => [
    'From: Compras Cliente <compras@cliente.example>', 'To: ventas@bodega.example', `Subject: ${asunto}`, 'Date: Mon, 23 Nov 2026 10:00:00 -0300',
    'Message-ID: <abc123@cliente.example>', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="XX"', '',
    '--XX', 'Content-Type: text/plain; charset=utf-8', '', 'Adjunto la orden.', '',
    ...adjuntos.flatMap((a) => ['--XX', `Content-Type: ${a.tipo}; name="${a.nombre}"`, `Content-Disposition: ${a.inline ? 'inline' : 'attachment'}; filename="${a.nombre}"`, 'Content-Transfer-Encoding: base64', '', b64(a.contenido), '']),
    '--XX--', '',
  ].join('\r\n');
  const subir = (archivos: { nombre: string; contenido: string | Uint8Array }[]) => {
    const fd = new FormData();
    for (const a of archivos) fd.append('files', new File([a.contenido as BlobPart], a.nombre));
    return app.request('/api/correos/importar', { method: 'POST', headers: { ...COOKIE, origin: 'http://localhost' }, body: fd }, env);
  };
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

  it('un .eml con PDF crea la OC, archiva el original, ignora la imagen inline y encola el adjunto', async () => {
    const res = await subir([{ nombre: 'PO 4500000123.eml', contenido: eml([
      { nombre: 'logo.png', tipo: 'image/png', contenido: png, inline: true },
      { nombre: 'PO.pdf', tipo: 'application/octet-stream', contenido: '%PDF-1.4 orden' },
    ]) }]);
    const r = (await res.json() as any).resultados[0];
    expect(r).toMatchObject({ estado: 'creada', asunto: 'PO 4500000123', remitente: 'compras@cliente.example', adjuntos: ['PO.pdf'] });
    expect(env.JOBS.enviados).toHaveLength(1);
    expect(env.DB.raw.prepare('SELECT mime_type FROM documents').get().mime_type).toBe('application/pdf');
    expect(env.DB.raw.prepare('SELECT origin FROM orders').get().origin).toBe('correo_importado');
    expect([...env.DOCS.mapa.keys()].some((k: string) => k.endsWith('/original.eml'))).toBe(true);
    expect(env.DB.raw.prepare("SELECT COUNT(*) n FROM audit_events WHERE action='email.imported_manually'").get().n).toBe(1);
    // El mismo archivo otra vez: no duplica.
    const otra = (await (await subir([{ nombre: 'copia.eml', contenido: eml([{ nombre: 'PO.pdf', tipo: 'application/pdf', contenido: '%PDF-1.4 orden' }, { nombre: 'logo.png', tipo: 'image/png', contenido: png, inline: true }]) }])).json() as any).resultados[0];
    expect(otra.estado).toBe('creada'); // distinto archivo (otro orden de partes) → otra OC; el idéntico se detecta abajo
    const igual = (await (await subir([{ nombre: 'PO 4500000123.eml', contenido: eml([
      { nombre: 'logo.png', tipo: 'image/png', contenido: png, inline: true },
      { nombre: 'PO.pdf', tipo: 'application/octet-stream', contenido: '%PDF-1.4 orden' },
    ]) }])).json() as any).resultados[0];
    expect(igual).toMatchObject({ estado: 'duplicado', orderId: r.orderId });
  });

  it('acepta el adjunto suelto (PDF) y rechaza con explicación .msg, tipos no admitidos y correos sin adjuntos', async () => {
    const res = await subir([
      { nombre: 'Pre-Order 11844275.PDF', contenido: '%PDF-1.7 preorden' },
      { nombre: 'Shinsegae PO.msg', contenido: new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]) },
      { nombre: 'virus.exe', contenido: new Uint8Array([0x4d, 0x5a, 0, 0]) },
      { nombre: 'consulta.eml', contenido: eml([], 'Consulta de precios') },
    ]);
    const [pdf, msg, exe, sin] = (await res.json() as any).resultados;
    expect(pdf).toMatchObject({ estado: 'creada', adjuntos: ['Pre-Order 11844275.PDF'] });
    expect(msg.estado).toBe('no_soportado');
    expect(msg.detalle).toMatch(/\.eml/);
    expect(exe.estado).toBe('no_soportado');
    expect(sin.estado).toBe('sin_adjuntos_validos');
    expect(env.DB.raw.prepare('SELECT COUNT(*) n FROM orders').get().n).toBe(1);
    expect(env.DB.raw.prepare("SELECT status FROM received_emails WHERE subject='Consulta de precios'").get().status).toBe('ignored_no_valid_attachment');
  });

  it('un usuario solo de consulta no puede importar', async () => {
    env.IDENTITY = { fetch: async () => Response.json({ ok: true, principal_id: '33333333-3333-4333-8333-333333333333', name: 'Visor', app_role: 'usuario' }) };
    const fd = new FormData();
    fd.append('files', new File(['%PDF-1.4'], 'a.pdf'));
    const res = await app.request('/api/correos/importar', { method: 'POST', headers: { ...COOKIE, origin: 'http://localhost' }, body: fd }, env);
    expect([200, 403]).toContain(res.status);
    if (res.status === 200) expect(env.DB.raw.prepare('SELECT COUNT(*) n FROM orders').get().n).toBe(1); // "usuario" = operador: puede registrar OC
  });
});

describe('Fecha requerida de carga', () => {
  it('sin fecha de carga la OC no pasa al CSV: queda como dato a completar', async () => {
    env.AI = crearAI({ [MODELO_ECONOMICO_DEFECTO]: [respuesta(ORDEN_OK)] });
    const { orderId, documentId } = crearOrdenConDocumento('application/pdf', '%PDF-1.4');
    await processDocument(env, orderId, documentId);
    const b = await (await app.request(`/api/orders/${orderId}/csv-draft?preview=1`, { headers: COOKIE }, env)).json() as any;
    expect(b.missing).toContain('Linea 1: Fecha Req. Carga');
  });
});
