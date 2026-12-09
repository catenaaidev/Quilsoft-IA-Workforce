import { beforeEach, describe, expect, it } from 'vitest';
import app from '../src/app';
import { crearEnv, COOKIE } from './helpers/entorno';

let env: any;
const H = { ...COOKIE, origin: 'http://localhost', 'content-type': 'application/json' };
const get = async (p: string) => { const r = await app.request(p, { headers: COOKIE }, env); return { status: r.status, body: await r.json() as any }; };
const send = async (m: string, p: string, body: unknown) => { const r = await app.request(p, { method: m, headers: H, body: JSON.stringify(body) }, env); return { status: r.status, body: await r.json() as any }; };

function sembrar() {
  const db = env.DB.raw;
  db.prepare("INSERT INTO customer_price_lists(id,client_name,market,primary_list_code) VALUES ('c1','Importador Prueba SA','EE.UU.','43')").run();
  const orden = (id: string, status: string, client: string, lineas: [string, number, number | null, string][], mime = 'application/pdf') => {
    db.prepare("INSERT INTO orders(id,order_number,client,status,origin,created_by,received_at) VALUES (?,?,?,?,'correo_importado','system',?)").run(id, 'OC-' + id.slice(0, 4), client, status, new Date().toISOString());
    lineas.forEach(([sku, q, p, tech], i) => db.prepare('INSERT INTO order_lines(id,order_id,sku,description,quantity,unit,unit_price,currency,technical_status,sort_order) VALUES (?,?,?,?,?,?,?,?,?,?)').run(crypto.randomUUID(), id, sku, 'Producto ' + sku, q, 'cases', p, 'USD', tech, i));
    db.prepare('INSERT INTO documents(id,order_id,original_filename,mime_type,size_bytes,sha256,r2_key,extraction_status) VALUES (?,?,?,?,?,?,?,?)').run(crypto.randomUUID(), id, 'po', mime, 10, 'h' + id, 'k' + id, 'review');
  };
  orden('11111111-0000-4000-8000-000000000001', 'blocked', 'Importador Prueba SA', [['285-24-407', 100, 10, 'missing'], ['2191-23-407', 50, 20, 'approved']]);
  orden('11111111-0000-4000-8000-000000000002', 'review', 'Otro Cliente', [['999-00-001', 10, null, 'unknown']], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  db.prepare("INSERT INTO executions(id,agent_slug,order_id,status,model_tier,tokens_input,tokens_output) VALUES (?, 'purchase-orders', '11111111-0000-4000-8000-000000000001', 'review', 'economico', 900, 100)").run(crypto.randomUUID());
}

beforeEach(() => { env = crearEnv(); sembrar(); });

describe('Resumen y bandeja con datos reales', () => {
  it('KPIs, OC por mercado y valor inmovilizado en OC bloqueadas', async () => {
    const { status, body } = await get('/api/expo/resumen');
    expect(status).toBe(200);
    expect(body.kpis).toMatchObject({ recibidas: 2, hoy: 2, procesadas: 2, bloqueadas: 1, enRevision: 1, horasLiberadas: null, ahorroUsd: null, ahorroConfigurado: false });
    expect(body.porMercado).toEqual(expect.arrayContaining([{ mercado: 'EE.UU.', oc: 1, valor: 2000 }, { mercado: 'Sin identificar', oc: 1, valor: 0 }]));
    expect(body.cuelloDeBotella).toEqual({ ocBloqueadas: 1, valorInmovilizado: 2000, sinPrecio: 0, otrasMonedas: 0 });
  });

  it('formato, valor y mercado de cada OC (precio faltante = valor desconocido, no cero)', async () => {
    const { body } = await get('/api/expo/ordenes-datos');
    const a = body.find((o: any) => o.id.endsWith('1')), b = body.find((o: any) => o.id.endsWith('2'));
    expect(a).toMatchObject({ formato: 'PDF', valor: 2000, moneda: 'USD', mercado: 'EE.UU.', lineas: 2 });
    expect(b).toMatchObject({ formato: 'Excel', valor: null, mercado: 'Sin identificar', lineas: 1 });
  });

  it('pasos del agente: reflejan lo que pasó de verdad con la OC', async () => {
    const { body } = await get('/api/expo/ordenes/11111111-0000-4000-8000-000000000001/pasos');
    const p = Object.fromEntries(body.pasos.map((x: any) => [x.paso, x]));
    expect(p['Correo importado'].estado).toBe('hecho');
    expect(p['Documento leído'].estado).toBe('hecho');
    expect(p['Datos extraídos'].detalle).toContain('nivel economico');
    expect(p['Validación de fichas (Loyal)']).toMatchObject({ estado: 'en_curso', detalle: expect.stringContaining('1 de 2') });
    expect(p['Aprobación humana'].estado).toBe('pendiente');
    expect(p['Carga manual en Worknet'].detalle).toContain('nunca escribe en el ERP');
  });

  it('OC bloqueada: qué ficha la frena (con etapa interna) y desde cuándo está en ese paso', async () => {
    const db = env.DB.raw;
    db.prepare("INSERT INTO fichas_seguimiento(id,sku,stage,created_by,stage_since) VALUES ('f1','285-24-407','diseno','system','2026-11-01 10:00:00')").run();
    db.prepare("UPDATE order_lines SET loyal_state = 'Verificada Efectiva' WHERE sku = '285-24-407'").run();
    const { body } = await get('/api/expo/ordenes-datos');
    const a = body.find((o: any) => o.id.endsWith('1')), b = body.find((o: any) => o.id.endsWith('2'));
    expect(a.frenadaPor).toEqual([{ sku: '285-24-407', estado: 'missing', estadoLoyal: 'Verificada Efectiva', etapa: 'diseno', etapaDesde: '2026-11-01 10:00:00' }]);
    expect(a.statusSince).toBeTruthy();
    expect(b.frenadaPor).toEqual([]); // no bloqueada: no se listan fichas aunque tenga una sin confirmar
  });

  it('el reloj del paso se reinicia solo cuando cambia el estado', () => {
    const db = env.DB.raw, id = '11111111-0000-4000-8000-000000000002';
    const since = () => (db.prepare('SELECT status_since s FROM orders WHERE id = ?').get(id) as any).s;
    db.prepare("UPDATE orders SET status_since = '2026-01-01 00:00:00' WHERE id = ?").run(id);
    db.prepare("UPDATE orders SET status = 'review', notes = 'x' WHERE id = ?").run(id); // mismo estado
    expect(since()).toBe('2026-01-01 00:00:00');
    db.prepare("UPDATE orders SET status = 'approved' WHERE id = ?").run(id);
    expect(since()).not.toBe('2026-01-01 00:00:00');
  });
});

describe('Fichas técnicas (seguimiento interno)', () => {
  it('crea fichas para productos sin ficha aprobada, sin duplicar, y las mueve por etapa con historial', async () => {
    const a = await get('/api/expo/fichas');
    expect(a.body.fichas.map((f: any) => f.sku).sort()).toEqual(['285-24-407', '999-00-001']);
    expect(a.body.kpis).toMatchObject({ abiertas: 2, fueraSla: null, slaDias: null });
    expect((await get('/api/expo/fichas')).body.fichas).toHaveLength(2);
    const ficha = a.body.fichas.find((f: any) => f.sku === '285-24-407');
    const ped = await send('POST', `/api/expo/fichas/${ficha.id}/pedido-diseno`, { detalle: 'Etiquetas cosecha 2025' });
    expect(ped.body).toMatchObject({ from: 'back_office', to: 'diseno', cambia: true });
    await send('POST', `/api/expo/fichas/${ficha.id}/etapa`, { etapa: 'legales', nota: 'Diseño entregó' });
    await send('POST', `/api/expo/fichas/${ficha.id}/nota`, { responsable: 'Legales — Juana' });
    const d = (await get(`/api/expo/fichas/${ficha.id}`)).body;
    expect(d.ficha).toMatchObject({ stage: 'legales', owner: 'Legales — Juana' });
    expect(d.eventos.map((e: any) => e.kind)).toEqual(expect.arrayContaining(['creada', 'pedido_diseno', 'etapa', 'nota']));
    expect(d.ordenes[0]).toMatchObject({ order_number: 'OC-1111' });
    expect(env.DB.raw.prepare("SELECT COUNT(*) n FROM audit_events WHERE action IN ('ficha.design_requested','ficha.stage_changed')").get().n).toBe(2);
    expect((await send('POST', `/api/expo/fichas/${ficha.id}/etapa`, { etapa: 'cualquiera' })).status).toBe(400);
  });

  it('con SLA cargado marca las fichas fuera de plazo', async () => {
    await get('/api/expo/fichas');
    env.DB.raw.prepare("UPDATE fichas_seguimiento SET stage_since = datetime('now','-10 days') WHERE sku = '285-24-407'").run();
    expect((await send('PUT', '/api/expo/ajustes/fichas_sla_dias', { value: 7 })).status).toBe(200);
    const { body } = await get('/api/expo/fichas');
    expect(body.kpis).toMatchObject({ fueraSla: 1, slaDias: 7 });
    expect(body.fichas.find((f: any) => f.sku === '285-24-407')).toMatchObject({ fuera_sla: true, dias_en_etapa: 10 });
  });
});

describe('Ahorro, ajustes y rutinas', () => {
  it('sin supuestos no inventa ahorro; con supuestos calcula y queda auditado; solo administradores', async () => {
    expect((await get('/api/expo/ahorro')).body).toMatchObject({ configurado: false, ocProcesadas: 2, horasLiberadas: null, ahorroUsd: null });
    await send('PUT', '/api/expo/ajustes/ahorro_minutos_por_oc', { value: 45 });
    await send('PUT', '/api/expo/ajustes/ahorro_valor_hora_usd', { value: 20 });
    expect((await get('/api/expo/ahorro')).body).toMatchObject({ configurado: true, horasLiberadas: 1.5, ahorroUsd: 30 });
    expect((await send('PUT', '/api/expo/ajustes/ahorro_valor_hora_usd', { value: -5 })).status).toBe(400);
    env.IDENTITY = { fetch: async () => Response.json({ ok: true, principal_id: '22222222-2222-4222-8222-222222222222', name: 'Op', app_role: 'usuario' }) };
    expect((await send('PUT', '/api/expo/ajustes/ahorro_valor_hora_usd', { value: 99 })).status).toBe(403);
    expect(env.DB.raw.prepare("SELECT COUNT(*) n FROM audit_events WHERE action='settings.updated'").get().n).toBe(2);
  });

  it('rutinas: estado real; sin credenciales el buzón y Loyal figuran pendientes, sin próxima corrida', async () => {
    const { body } = await get('/api/expo/rutinas');
    const r = Object.fromEntries(body.map((x: any) => [x.id, x]));
    expect(r.buzon).toMatchObject({ estado: 'pendiente', proxima: null });
    expect(r.loyal).toMatchObject({ estado: 'pendiente', proxima: null });
    expect(r.procesamiento.estado).toBe('ok');
    Object.assign(env, { GRAPH_TENANT_ID: 't', GRAPH_CLIENT_ID: 'c', GRAPH_CLIENT_SECRET: 's', GRAPH_MAILBOX: 'm' });
    const r2 = Object.fromEntries((await get('/api/expo/rutinas')).body.map((x: any) => [x.id, x]));
    expect(r2.buzon.estado).toBe('sin_corridas');
    expect(new Date(r2.buzon.proxima).getTime()).toBeGreaterThan(Date.now());
  });
});

describe('Código Worknet elegido a mano: queda aprendido', () => {
  it('se aplica a la línea, se guarda la equivalencia y el próximo pedido del cliente se completa solo', async () => {
    const db = env.DB.raw;
    const { aplicarCoincidencias } = await import('../src/coincidencias');
    const nueva = (id: string) => {
      db.prepare("INSERT INTO orders(id,order_number,client,status,origin,created_by,received_at) VALUES (?,?,?,'blocked','correo_importado','system',?)").run(id, 'OC-' + id.slice(-1), '987248EXP', new Date().toISOString());
      const linea = crypto.randomUUID();
      db.prepare("INSERT INTO order_lines(id,order_id,sku,description,quantity,unit,unit_price,currency,technical_status,sort_order) VALUES (?,?,'110120722','ALAMS ARG CABSV 750ML 12EA V25 CI',60,'cajas',NULL,'','unknown',0)").run(linea, id);
      return linea;
    };
    const o1 = '22222222-0000-4000-8000-000000000001', l1 = nueva(o1);
    expect((await send('POST', `/api/expo/ordenes/${o1}/lineas/${l1}/codigo`, { codigo: 'no-es-codigo' })).status).toBe(400);
    const r = await send('POST', `/api/expo/ordenes/${o1}/lineas/${l1}/codigo`, { codigo: '5964-25-248' });
    expect(r.status).toBe(200);
    expect(db.prepare('SELECT sku, client_sku, technical_status FROM order_lines WHERE id = ?').get(l1)).toMatchObject({ sku: '5964-25-248', client_sku: '110120722', technical_status: 'unknown' });
    expect(db.prepare('SELECT cliente, codigo_cliente, codigo_worknet FROM equivalencias_producto').all()).toEqual([{ cliente: '987248EXP', codigo_cliente: '110120722', codigo_worknet: '5964-25-248' }]);

    const o2 = '22222222-0000-4000-8000-000000000002', l2 = nueva(o2);
    await aplicarCoincidencias(env, o2);
    const fila = db.prepare('SELECT sku, client_sku, match_confidence, match_candidates FROM order_lines WHERE id = ?').get(l2) as any;
    expect(fila).toMatchObject({ sku: '5964-25-248', client_sku: '110120722', match_confidence: 1 });
    expect(JSON.parse(fila.match_candidates).motivo).toContain('Aprendido');
  });
});

describe('Mis clientes', () => {
  it('cada usuario guarda sus mercados y los ve listados con los disponibles', async () => {
    const antes = await get('/api/expo/mis-clientes');
    expect(antes.status).toBe(200);
    expect(antes.body.mios).toEqual([]);
    expect(antes.body.mercados.map((m: any) => m.mercado)).toContain('EE.UU.');
    expect((await send('PUT', '/api/expo/mis-clientes', { mercados: ['EE.UU.', 'EE.UU.'] })).body.mios).toEqual(['EE.UU.']);
    expect((await get('/api/expo/mis-clientes')).body.mios).toEqual(['EE.UU.']);
    expect((await send('PUT', '/api/expo/mis-clientes', { mercados: [] })).body.mios).toEqual([]);
  });
});
