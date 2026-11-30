import { beforeEach, describe, expect, it } from 'vitest';
import { processDocument } from '../src/processing';
import { limpiarCacheHistorial } from '../src/worknet-draft';
import { MODELO_ECONOMICO_DEFECTO } from '../src/ai';
import { crearEnv, crearAI, cargarHistorial } from './helpers/entorno';

let env: any;
beforeEach(() => {
  env = crearEnv(); cargarHistorial(env); limpiarCacheHistorial();
  const db = env.DB.raw;
  // Diccionario del histórico de pedidos (allocations), anonimizado: cliente 999001EXP = sufijo 001.
  db.prepare("INSERT INTO historial_clientes(cliente,sufijo,pais,veces) VALUES ('Importador Prueba SA','001','EE.UU.',50), ('Otro Cliente','777','UK',10)").run();
  const p = db.prepare('INSERT INTO historial_productos(codigo,sufijo,base,cosecha,producto,marca,variedad,cliente,ultimo_precio,moneda,ultima_fecha,veces,deposito,fuente) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  p.run('5970-25-001', '001', '5970', '2025', 'AL CS 25 12X750 GOFRA MOAI', 'ALAMOS', 'CABERNET SAUVIGNON', 'Importador Prueba SA', 24.42, 'USD', '2026-11-20', 15, '77', 'test');
  p.run('5975-25-001', '001', '5975', '2025', 'AL MB 25 12X750 GOFRA MOAI M/N', 'ALAMOS', 'MALBEC', 'Importador Prueba SA', 24.85, 'USD', '2026-11-20', 129, '77', 'test');
  p.run('5971-25-001', '001', '5971', '2025', 'ALAMOS MB 25 12X750 GOFRA MOAI', 'ALAMOS', 'MALBEC', 'Importador Prueba SA', 24.85, 'USD', '2026-10-01', 5, '15', 'test');
});

function ordenConCorreo(remitente: string) {
  const db = env.DB.raw, orderId = crypto.randomUUID(), documentId = crypto.randomUUID();
  db.prepare("INSERT INTO orders(id,status,origin,created_by,received_at) VALUES (?,'received','correo_importado','system','2026-11-20T10:00:00Z')").run(orderId);
  db.prepare("INSERT INTO received_emails(id,graph_message_id,order_id,sender_address,subject,status) VALUES (?,?,?,?,?,'received')").run(crypto.randomUUID(), 'manual:' + orderId, orderId, remitente, 'Shipping report');
  env.DOCS.put(`original/${orderId}/${documentId}`, '%PDF-1.4');
  db.prepare('INSERT INTO documents(id,order_id,original_filename,mime_type,size_bytes,sha256,r2_key) VALUES (?,?,?,?,?,?,?)').run(documentId, orderId, 'po.pdf', 'application/pdf', 8, 'h' + orderId, `original/${orderId}/${documentId}`);
  return { orderId, documentId };
}

describe('Productos → códigos Worknet con el histórico (sin IA)', () => {
  it('asigna el código inequívoco con precio del histórico, deja a confirmar el ambiguo y corrige el cliente', async () => {
    env.AI = crearAI({ [MODELO_ECONOMICO_DEFECTO]: [{ response: {
      orderNumber: '4503495615', client: 'BODEGAS ESMERALDA SA', issuedAt: '2026-11-10',
      lines: [
        { sku: '433263', description: 'ALAMS MEN CABSV 750ML 12EA V25 OS', quantity: 1575, unit: 'cases', unitPrice: null, currency: null },
        { sku: '433264', description: 'ALAMS MEN MALBEC 750ML 12EA V25 OS', quantity: 1425, unit: 'cases', unitPrice: 25, currency: 'USD' },
      ] }, usage: { prompt_tokens: 400, completion_tokens: 300 } }] });
    const { orderId, documentId } = ordenConCorreo('compras@importadorprueba.example');
    env.DB.raw.prepare("UPDATE historial_clientes SET cliente = 'Importadorprueba Holdings' WHERE sufijo = '001'").run();
    await processDocument(env, orderId, documentId);
    const l = env.DB.raw.prepare('SELECT sku, client_sku, match_code, match_confidence, unit_price, price_source, match_candidates FROM order_lines WHERE order_id = ? ORDER BY sort_order').all(orderId);
    expect(l[0]).toMatchObject({ sku: '5970-25-001', client_sku: '433263', match_code: '5970-25-001', unit_price: 24.42, price_source: 'historial' });
    expect(l[0].match_confidence).toBeGreaterThanOrEqual(0.8);
    // Malbec: dos códigos posibles → no se reemplaza; queda la sugerencia y el precio de la OC.
    expect(l[1]).toMatchObject({ sku: '433264', match_code: '5975-25-001', unit_price: 25, price_source: 'oc' });
    expect(JSON.parse(l[1].match_candidates).candidatos.map((c: any) => c.codigo)).toEqual(expect.arrayContaining(['5975-25-001', '5971-25-001']));
    // El cliente no queda "Bodegas Esmeralda": se toma el código Worknet del cliente del sufijo 001.
    expect(env.DB.raw.prepare('SELECT client FROM orders WHERE id = ?').get(orderId).client).toBe('999001EXP');
    expect(env.AI.llamadas[0].input.messages[0].content).toContain('nunca lo pongas como client');
  });

  it('el borrador toma el depósito habitual de cada producto del histórico', async () => {
    env.AI = crearAI({ [MODELO_ECONOMICO_DEFECTO]: [{ response: { orderNumber: 'PO-77', client: '999001EXP', issuedAt: '2026-11-10',
      lines: [{ sku: '5971-25-001', description: 'Alamos Malbec', quantity: 140, unit: 'cases', unitPrice: 24.85, currency: 'USD' }] } }] });
    const { orderId, documentId } = ordenConCorreo('x@otro.example');
    await processDocument(env, orderId, documentId);
    const { borradorWorknet } = await import('../src/worknet-draft');
    const b = await borradorWorknet(env, orderId);
    expect(b!.draft.rows[0][11]).toBe('15'); // Junín, según el histórico de ese código
    expect(b!.draft.origins[0][11]).toBe('historial');
  });
});

describe('Borrador editable con las reglas de Comercial', () => {
  it('lista del Dashboard, precio de allocations, correcciones por celda y bloqueo después de aprobar', async () => {
    const app = (await import('../src/app')).default;
    const { COOKIE } = await import('./helpers/entorno');
    const H = { ...COOKIE, origin: 'http://localhost', 'content-type': 'application/json' };
    // El maestro "Dashboard Reporte de Ventas ME" tiene otra lista para el cliente del sufijo 001.
    env.DB.raw.prepare("UPDATE customer_price_lists SET primary_list_code = '351' WHERE client_name = 'Importador Prueba SA'").run();
    env.AI = crearAI({ [MODELO_ECONOMICO_DEFECTO]: [{ response: { orderNumber: '10981642', client: '999001EXP', issuedAt: '2026-11-10',
      lines: [{ sku: 'X', description: 'ALAMS MEN CABSV 750ML 12EA V25 OS', quantity: 70, unit: 'cases', unitPrice: 30, currency: 'USD' }] } }] });
    const { orderId, documentId } = ordenConCorreo('x@otro.example');
    await processDocument(env, orderId, documentId);
    const linea = env.DB.raw.prepare('SELECT sku, unit_price, price_source, match_candidates FROM order_lines WHERE order_id = ?').get(orderId);
    expect(linea).toMatchObject({ sku: '5970-25-001', unit_price: 24.42, price_source: 'historial' });
    expect(JSON.parse(linea.match_candidates).precioOc).toBe(30); // el precio de la OC queda para comparar
    const put = (body: unknown) => app.request(`/api/expo/ordenes/${orderId}/borrador`, { method: 'PUT', headers: H, body: JSON.stringify(body) }, env);
    expect((await put({ fila: 0, columna: 11, valor: '20' })).status).toBe(400);
    expect((await put({ fila: 0, columna: 10, valor: 'OTRO' })).status).toBe(400);
    expect((await put({ fila: 0, columna: 11, valor: '15' })).status).toBe(200);
    expect((await put({ fila: -1, columna: 18, valor: 'FCA' })).status).toBe(200);
    expect((await put({ fila: -1, columna: 20, valor: 'CONSOLIDADO ARMAR 1 PALLET' })).status).toBe(200);
    const b = await (await app.request(`/api/orders/${orderId}/csv-draft?preview=1`, { headers: COOKIE }, env)).json() as any;
    const r = b.rows[0], o = b.origins[0];
    expect([r[7], r[11], r[18], r[20]]).toEqual(['351', '15', 'FCA', 'CONSOLIDADO ARMAR 1 PALLET']);
    expect([o[11], o[18], o[13]]).toEqual(['persona', 'persona', 'historial']);
    expect([r[15], r[19]]).toEqual(['1', '70']); // 70 cajas de 12 botellas = 1 pallet
    expect((await put({ fila: -1, columna: 18, valor: null })).status).toBe(200); // se puede volver al valor calculado
    env.DB.raw.prepare("UPDATE orders SET status = 'approved' WHERE id = ?").run(orderId);
    expect((await put({ fila: 0, columna: 11, valor: '77' })).status).toBe(409);
  });
});

describe('Actualizar el histórico de allocations desde la pantalla', () => {
  it('reemplaza el diccionario por lotes, solo administradores, y queda auditado', async () => {
    const app = (await import('../src/app')).default;
    const { COOKIE } = await import('./helpers/entorno');
    const H = { ...COOKIE, origin: 'http://localhost', 'content-type': 'application/json' };
    const lote = (b: unknown) => app.request('/api/expo/historial-productos/lote', { method: 'POST', headers: H, body: JSON.stringify(b) }, env);
    expect((await lote({ inicio: true, fin: false, fuente: 'allocations nuevo.xlsx', productos: [{ codigo: '1111-26-001', producto: 'AL MB 26 6X750', cliente: 'Importador Prueba SA', precio: 20, veces: 3 }], clientes: [{ cliente: 'Importador Prueba SA', sufijo: '001', veces: 3 }] })).status).toBe(200);
    expect((await lote({ inicio: false, fin: true, fuente: 'allocations nuevo.xlsx', productos: [{ codigo: '2222-26-001', producto: 'AL CS 26 6X750', cliente: null, precio: null, veces: 1 }], clientes: [] })).status).toBe(200);
    const db = env.DB.raw;
    expect(db.prepare('SELECT codigo, cosecha FROM historial_productos ORDER BY codigo').all()).toEqual([{ codigo: '1111-26-001', cosecha: '2026' }, { codigo: '2222-26-001', cosecha: '2026' }]); // el anterior se reemplazó
    expect(db.prepare("SELECT COUNT(*) n FROM audit_events WHERE action = 'allocations.imported'").get().n).toBe(1);
    expect((await lote({ inicio: false, fin: false, fuente: 'x', productos: [{ codigo: 'NO-ES-CODIGO-VALIDO', producto: 'x', cliente: null, precio: null, veces: 1 }], clientes: [] })).status).toBe(400);
    env.IDENTITY = { fetch: async () => Response.json({ ok: true, principal_id: '22222222-2222-4222-8222-222222222222', name: 'Op', app_role: 'usuario' }) };
    expect((await lote({ inicio: true, fin: true, fuente: 'x', productos: [], clientes: [] })).status).toBe(403);
  });
});
