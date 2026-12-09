import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkLoyal, loyalConfigurado } from '../src/loyal';
import { interpretarBusqueda, _reiniciarSesionQms, explorarCatalogoQms } from '../src/loyal-qms';

const BASE = 'https://loyal.prueba.example';
const env: any = { APP_ENV: 'production', LOYAL_QMS_URL: BASE, LOYAL_QMS_USER: 'tecnico', LOYAL_QMS_PASSWORD: 'clave-de-prueba' };
const accion = (code: string, state: string, status_i18n: string) => ({ code: `<B>${code}</B>`, viewEngineCode: code, abstractFormName: 'Acción', state, status_i18n, title: 'Producto ' + code });
const nc = (code: string) => ({ code, viewEngineCode: code, abstractFormName: 'No Conformidad', state: 'Cerrado', status_i18n: 'comm.nonconformity.status.closed' });
const busqueda = (results: unknown[]) => ({ search_term: 'x', batch: { current: 1, size: 50, total: results.length }, results });

describe('Loyal QMS: interpretación de la búsqueda', () => {
  it('Cumplida con código exacto = aprobada; se ignoran resultados parecidos', () => {
    const r = interpretarBusqueda('341-26SC', busqueda([accion('341-26SC', 'Cumplida', 'comm.action.status.complete'), nc('CD-TS-71-2023')]));
    expect(r).toMatchObject({ status: 'approved', source: 'loyal-api', stage: 'Cumplida' });
  });
  it('una acción abierta con el mismo código frena aunque haya otra cumplida', () => {
    const r = interpretarBusqueda('2744-23-407', busqueda([accion('2744-23-407', 'Cumplida', 'comm.action.status.complete'), accion('2744-23-407', 'Acción Inmediata', 'comm.action.status.immediate')]));
    expect(r).toMatchObject({ status: 'pending', stage: 'Acción Inmediata' });
  });
  it('sin acción con el código exacto = sin ficha (un sufijo -A no cuenta)', () => {
    expect(interpretarBusqueda('2853-25-407', busqueda([accion('2853-25-407-A', 'Cumplida', 'comm.action.status.complete'), nc('2853-25-407')])).status).toBe('missing');
  });
  it('respuesta irreconocible o sin estado = sin confirmar', () => {
    expect(interpretarBusqueda('1', { foo: 1 }).status).toBe('unknown');
    expect(interpretarBusqueda('1', busqueda([{ viewEngineCode: '1', abstractFormName: 'Accion' }])).status).toBe('unknown');
  });
});

describe('Loyal QMS: sesión y consultas', () => {
  let llamadas: { url: string; init?: RequestInit }[];
  beforeEach(() => { _reiniciarSesionQms(); llamadas = []; });
  afterEach(() => vi.unstubAllGlobals());

  const login = (ok = true) => new Response(null, { status: 302, headers: ok ? { location: BASE + '/', 'set-cookie': 'JSESSIONID=abc123; Path=/; Secure; HttpOnly' } : { location: 'login.jsp?login_error=1', 'set-cookie': 'JSESSIONID=nueva; Path=/' } });
  const json = (b: unknown) => Response.json(b);
  // Pasos previos del navegador: login.jsp da la cookie inicial y la pantalla pide empresas y módulos.
  const previo = (url: string) => url.endsWith('/login.jsp') ? new Response('<html></html>', { headers: { 'set-cookie': 'JSESSIONID=previa; Path=/' } }) : url.includes('/rest/companies') ? json({ companies: [[1, 'BESA']] }) : null;

  it('explorar el catálogo: solo búsquedas (lectura), con paginado y total del lote', async () => {
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      llamadas.push({ url, init });
      const p = previo(url); if (p) return p;
      return url.endsWith('/j_spring_security_check') ? login() : json({ ...busqueda([accion('341-26SC', 'Cumplida', 'comm.action.status.complete')]), batch: { current: 1, size: 20, total: 437 } });
    });
    const r = await explorarCatalogoQms(env, '-25-', 40, 20) as any;
    expect(r).toMatchObject({ ok: true, total: 437, devueltas: 1, filas: [{ codigo: '341-26SC', titulo: 'Producto 341-26SC', estado: 'Cumplida' }] });
    expect(JSON.parse(String(llamadas.at(-1)!.init!.body))).toMatchObject({ search: '-25-', start: 40, length: 20 });
    expect(llamadas.filter((l) => l.init?.method === 'POST').map((l) => new URL(l.url).pathname)).toEqual(['/j_spring_security_check', '/rest/search/simpleSearch']);
  });

  it('inicia sesión una vez, reutiliza la cookie y solo lee', async () => {
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      llamadas.push({ url, init });
      const p = previo(url); if (p) return p;
      return url.endsWith('/j_spring_security_check') ? login() : json(busqueda([accion(JSON.parse(String(init!.body)).search, 'Cumplida', 'comm.action.status.complete')]));
    });
    expect(loyalConfigurado(env)).toBe(true);
    expect((await checkLoyal(env, '341-26SC')).status).toBe('approved');
    expect((await checkLoyal(env, '283-25-236')).status).toBe('approved');
    expect(llamadas.map((l) => new URL(l.url).pathname)).toEqual(['/login.jsp', '/rest/companies', '/rest/companies/1/modules', '/j_spring_security_check', '/rest/search/simpleSearch', '/rest/search/simpleSearch']);
    const busq = llamadas[4].init!;
    expect((busq.headers as Record<string, string>).cookie).toBe('JSESSIONID=abc123');
    expect(JSON.parse(String(busq.body))).toMatchObject({ search: '341-26SC', start: 0, length: 50 });
    const form = new URLSearchParams(String(llamadas[3].init!.body));
    expect((llamadas[3].init!.headers as Record<string, string>).cookie).toBe('JSESSIONID=previa');
    expect(Object.fromEntries(form)).toMatchObject({ username: 'tecnico', j_companyId: '1', j_moduleId: '2' });
    expect(llamadas.every((l) => l.init?.redirect === 'manual')).toBe(true);
    expect(llamadas.filter((l) => l.init?.method === 'POST').map((l) => new URL(l.url).pathname)).toEqual(['/j_spring_security_check', '/rest/search/simpleSearch', '/rest/search/simpleSearch']);
  });

  it('si la sesión vence (redirige al login) vuelve a entrar una vez', async () => {
    let busquedas = 0;
    vi.stubGlobal('fetch', async (url: string) => {
      const p = previo(url); if (p) return p;
      if (url.endsWith('/j_spring_security_check')) return login();
      busquedas++;
      return busquedas === 1 ? new Response(null, { status: 302, headers: { location: BASE + '/login.jsp' } }) : json(busqueda([accion('900-25-100', 'Ejecución de Acción', 'comm.action.status.execution')]));
    });
    expect(await checkLoyal(env, '900-25-100')).toMatchObject({ status: 'pending', stage: 'Ejecución de Acción' });
  });

  it('usuario o contraseña incorrectos, error de red o host privado: nunca aprueba', async () => {
    const intentos = vi.fn(async () => login(false));
    vi.stubGlobal('fetch', async (url: string) => previo(url) ?? intentos());
    expect(await checkLoyal(env, '900-25-100')).toMatchObject({ status: 'unknown', blockReason: 'Loyal QMS rechazó el inicio de sesión (usuario o contraseña incorrectos)' });
    // Pausa: las líneas siguientes no vuelven a intentar (evita bloquear el usuario en Loyal)
    expect((await checkLoyal(env, '901-25-100')).blockReason).toContain('se reintenta más tarde');
    expect((await checkLoyal(env, '902-25-100')).status).toBe('unknown');
    expect(intentos).toHaveBeenCalledTimes(1);
    // Con credenciales nuevas la pausa se levanta y vuelve a intentar
    await checkLoyal({ ...env, LOYAL_QMS_PASSWORD: 'clave-nueva' }, '903-25-100');
    expect(intentos).toHaveBeenCalledTimes(2);
    _reiniciarSesionQms();
    vi.stubGlobal('fetch', async () => { throw new Error('red caída'); });
    expect((await checkLoyal(env, '900-25-100')).status).toBe('unknown');
    const llamado = vi.fn();
    vi.stubGlobal('fetch', llamado);
    expect((await checkLoyal({ ...env, LOYAL_QMS_URL: 'http://192.168.0.5' }, '900-25-100')).source).toBe('unconfigured');
    expect(llamado).not.toHaveBeenCalled();
  });

  it('no consulta Loyal con un código del cliente o una descripción', async () => {
    const llamado = vi.fn();
    vi.stubGlobal('fetch', llamado);
    for (const sku of ['110120722', 'MALBEC 750ML'])
      expect(await checkLoyal(env, sku)).toMatchObject({ status: 'unknown', blockReason: 'Falta confirmar el código Worknet de esta línea' });
    expect(llamado).not.toHaveBeenCalled();
  });

  it('sin usuario técnico cargado no se considera configurado', () => {
    expect(loyalConfigurado({ APP_ENV: 'production', LOYAL_QMS_URL: BASE } as any)).toBe(false);
  });
});
