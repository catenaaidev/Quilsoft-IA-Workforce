/**
 * Coincidencia de productos SIN IA: traduce cómo escribe el cliente un producto
 * ("ALAMS MEN CABSV 750ML 12EA V25 OS") al código Worknet de Catena ("5970-25-247"),
 * usando el histórico de pedidos (allocations). Devuelve código + confianza; solo se
 * asigna solo cuando el ganador supera claramente a las alternativas. Si no, quedan
 * candidatos para que una persona elija. Nunca inventa un código que no existe.
 */

export interface ProductoHistorial {
  codigo: string;
  sufijo: string;
  cosecha: string | null;
  producto: string;
  marca: string | null;
  variedad: string | null;
  ultimo_precio: number | null;
  moneda: string | null;
  veces: number;
  ultima_fecha: string | null;
  deposito?: string | null;
}

export interface Coincidencia {
  codigo: string | null;
  confianza: number; // 0..1
  asignar: boolean; // true solo si es inequívoca
  candidatos: { codigo: string; producto: string; puntaje: number; precio?: number | null }[];
  motivo: string;
}

export const UMBRAL_ASIGNACION = 0.8;

// Sinónimos y abreviaturas observados en OC reales y en las descripciones Worknet.
const SINONIMOS: [RegExp, string][] = [
  [/\bCAB(?:ERNET)?[\s.]*SAU(?:V|VIGNON)?\b|\bCB[\s.]*SV\b|\bCABSV\b|\bCS\b/g, ' CABERNETSAUVIGNON '],
  [/\bCAB(?:ERNET)?[\s.]*FRANC\b|\bCF\b/g, ' CABERNETFRANC '],
  [/\bSAUV(?:IGNON)?[\s.]*BLANC\b|\bSB\b/g, ' SAUVIGNONBLANC '],
  [/\bRED\s*BLEND\b/g, ' REDBLEND '],
  [/\bMALBEC\b|\bMALB\b|\bMB\b/g, ' MALBEC '],
  [/\bCHARDONNAY\b|\bCHARD\b|\bCHAR\b|\bCH\b/g, ' CHARDONNAY '],
  [/\bPINOT\s*NOIR\b|\bPN\b/g, ' PINOTNOIR '],
  [/\bALAMOS\b|\bALAMS\b|\bALAM\b|\bAL\b/g, ' ALAMOS '],
  [/\bSELECCION\b|\bSELECTION\b|\bSEL\b/g, ' SELECCION '],
  [/\bD\s*V\s*CATENA\b|\bDVC\b|\bDV\b/g, ' DVCATENA '],
  [/\bANGELICA\s*ZAPATA\b|\bANG(?:ELICA)?[\s.]*ZAP\b\.?|\bAZ\b/g, ' ANGELICAZAPATA '],
  [/\bCAT(?:ENA)?[\s.]*ZAP(?:ATA)?\b\.?/g, ' CATENAZAPATA '],
  [/\bSAINT\s*FELICIEN\b|\bST\.?\s*FELICIEN\b|\bSF\b/g, ' SAINTFELICIEN '],
  [/\bCATENA\s*ALTA\b/g, ' CATENAALTA '],
  [/\bWHITE\s*BONES\b/g, ' WHITEBONES '], [/\bWHITE\s*STONES?\b/g, ' WHITESTONES '], [/\bRIVER\s*STONES?\b/g, ' RIVERSTONES '],
  [/\bADRIANNA\b/g, ' ADRIANNA '], [/\bNICASIA\b/g, ' NICASIA '], [/\bESTIBA\b/g, ' ESTIBA '],
];
// Palabras que no ayudan a distinguir productos.
const VACIAS = new Set(['VINO', 'WINE', 'TINTO', 'RED', 'BLANCO', 'WHITE', 'ML', 'CL', 'LT', 'EA', 'OS', 'CI', 'MEN', 'ARG', 'ARGENTINA', 'MENDOZA', 'DE', 'LA', 'EL', 'THE', 'OF', 'Y', 'AND', 'BOT', 'BOTELLA', 'CAJA', 'CAJAS', 'CASE', 'CASES', 'X', 'GOFRA', 'MOAI', 'VERT', 'M', 'N']);
const PESO: Record<string, number> = { CABERNETSAUVIGNON: 3, CABERNETFRANC: 3, SAUVIGNONBLANC: 3, MALBEC: 3, CHARDONNAY: 3, PINOTNOIR: 3, REDBLEND: 3, SELECCION: 2, ALAMOS: 2, DVCATENA: 2, ANGELICAZAPATA: 2, SAINTFELICIEN: 2, CATENAALTA: 2, CATENA: 2, WHITEBONES: 2, WHITESTONES: 2, RIVERSTONES: 2, ADRIANNA: 2, NICASIA: 2, ESTIBA: 2 };

export function normalizar(s: string): string {
  let t = ` ${String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9/.\s-]/g, ' ')} `;
  for (const [re, v] of SINONIMOS) t = t.replace(re, v);
  return t.replace(/\s+/g, ' ').trim();
}

/** Cosecha de 2 dígitos ("25") a partir de "V25", "2025", "'25" o " 25 " junto a un formato. */
export function cosechaDe(s: string): string | null {
  const t = String(s ?? '').toUpperCase();
  const m = /\bV(\d{2})\b/.exec(t) ?? /\b20(\d{2})\b/.exec(t) ?? /'(\d{2})\b/.exec(t) ?? /\b(\d{2})\s+(?:\d{1,2}\s*X\s*\d{3})\b/.exec(t);
  return m ? m[1] : null;
}

/** Botellas por caja ("12EA", "12X750", "6x750", "6/750"). */
export function formatoDe(s: string): string | null {
  const t = String(s ?? '').toUpperCase();
  const m = /\b(\d{1,2})\s*(?:X|\/)\s*\d{3}\b/.exec(t) ?? /\b(\d{1,2})\s*EA\b/.exec(t) ?? /\b(\d{1,2})\s*(?:BT|BOT|BOTELLAS)\b/.exec(t);
  return m ? String(Number(m[1])) : null;
}

const tokens = (s: string) => new Set(normalizar(s).split(' ').filter((x) => x.length > 1 && !VACIAS.has(x) && !/^\d+$/.test(x) && !/^\d+X\d+$/.test(x) && !/^V\d{2}$/.test(x) && !/^\d+(?:ML|CL|LT?|EA|CS)$/.test(x)));

/** Código Worknet escrito tal cual en la OC (p. ej. "2002-24-637"). */
export const CODIGO_WORKNET = /\b(\d{2,5}-\d{2}-\d{3})\b/;

/**
 * `precioOc`: precio unitario que trae la OC. Desempata productos con el mismo nombre en la OC (p. ej. "ARGENTINA
 * MALBEC" puede ser Tilia Organic Malbec a 40 o Welcome to Argentina Malbec a 43,50): suma poco, nunca decide solo.
 */
export function coincidirProducto(texto: string, candidatos: ProductoHistorial[], precioOc: number | null = null): Coincidencia {
  const directo = CODIGO_WORKNET.exec(texto)?.[1];
  if (directo) {
    const c = candidatos.find((x) => x.codigo === directo);
    if (c) return { codigo: c.codigo, confianza: 1, asignar: true, candidatos: [{ codigo: c.codigo, producto: c.producto, puntaje: 1 }], motivo: 'Código Worknet presente en la OC' };
  }
  const q = tokens(texto), cos = cosechaDe(texto), fmt = formatoDe(texto);
  if (!q.size || !candidatos.length) return { codigo: null, confianza: 0, asignar: false, candidatos: [], motivo: candidatos.length ? 'Sin palabras para comparar' : 'Sin productos del cliente en el histórico' };
  const maxQ = [...q].reduce((s, t) => s + (PESO[t] ?? 1), 0);
  const puntuados = candidatos.map((c) => {
    const ct = tokens(`${c.producto} ${c.marca ?? ''} ${c.variedad ?? ''}`);
    let comun = 0, sobra = 0;
    for (const t of q) if (ct.has(t)) comun += PESO[t] ?? 1;
    for (const t of ct) if (!q.has(t) && PESO[t]) sobra += PESO[t]; // el candidato tiene marca/variedad que la OC no menciona
    let s = comun / maxQ - (0.15 * sobra) / Math.max(1, maxQ);
    const cc = (c.cosecha ?? '').slice(-2);
    if (cos) s += cc === cos ? 0.15 : -0.35;
    const cf = formatoDe(c.producto);
    if (fmt && cf) s += cf === fmt ? 0.05 : -0.2;
    if (precioOc && precioOc > 0 && c.ultimo_precio && c.ultimo_precio > 0) {
      const dif = Math.abs(precioOc - c.ultimo_precio) / c.ultimo_precio;
      s += dif <= 0.03 ? 0.1 : dif > 0.15 ? -0.1 : 0;
    }
    return { c, s: Math.max(0, Math.min(1, s)), r: s }; // r: puntaje sin tope, para desempatar (p. ej. por precio)
  });
  // El código Worknet es producto-cosecha-cliente (486-21-407 = El Enemigo Malbec 2021 de Winebow). Si el nombre
  // coincide pero la cosecha es otra, se arma el código del mismo producto con la cosecha de la OC (486-24-407):
  // nunca se asigna solo (puede no existir todavía en Worknet ni tener ficha en Loyal); lo confirma una persona.
  if (cos) {
    const existentes = new Set(candidatos.map((c) => c.codigo));
    for (const c of candidatos) {
      const m = /^(\d{1,6})-(\d{2})-(\d{3}[A-Z0-9-]*)$/.exec(c.codigo);
      if (!m || m[2] === cos) continue;
      const codigo = `${m[1]}-${cos}-${m[3]}`;
      if (existentes.has(codigo)) continue;
      const ct = tokens(`${c.producto} ${c.marca ?? ''} ${c.variedad ?? ''}`);
      let comun = 0, sobra = 0;
      for (const t of q) if (ct.has(t)) comun += PESO[t] ?? 1;
      for (const t of ct) if (!q.has(t) && PESO[t]) sobra += PESO[t];
      const nombre = comun / maxQ - (0.15 * sobra) / Math.max(1, maxQ);
      if (nombre < 0.9) continue; // solo cuando el nombre coincide de verdad
      existentes.add(codigo);
      puntuados.push({ c: { ...c, codigo, cosecha: '20' + cos, producto: `${c.producto} → cosecha 20${cos} (código armado: confirmá que exista en Worknet)`, armado: true } as ProductoHistorial & { armado: true }, s: Math.min(1, nombre + 0.15), r: nombre + 0.15 });
    }
  }
  puntuados.sort((a, b) => b.r - a.r || String(b.c.cosecha ?? '').localeCompare(String(a.c.cosecha ?? '')) || String(b.c.ultima_fecha).localeCompare(String(a.c.ultima_fecha)) || b.c.veces - a.c.veces);
  const [a, b] = puntuados;
  const margen = a.s - (b?.s ?? 0);
  const confianza = Math.round(Math.max(0, Math.min(1, a.s * (b ? Math.min(1, 0.6 + margen * 2) : 1))) * 100) / 100;
  const armado = 'armado' in a.c;
  const asignar = !armado && confianza >= UMBRAL_ASIGNACION && margen >= 0.1;
  return {
    codigo: a.s > 0.3 ? a.c.codigo : null, confianza, asignar,
    candidatos: puntuados.slice(0, 4).filter((x) => x.s > 0.2).map((x) => ({ codigo: x.c.codigo, producto: x.c.producto, puntaje: Math.round(x.s * 100) / 100, precio: x.c.ultimo_precio ?? null })),
    motivo: armado ? `Mismo producto que ${a.c.codigo.replace(/-\d{2}-/, '-xx-')} con la cosecha de la OC: código armado, confirmalo` : asignar ? 'Coincidencia clara con el histórico del cliente' : a.s <= 0.3 ? 'Ningún producto del cliente se parece lo suficiente' : 'Hay más de un producto parecido: requiere elección humana',
  };
}

const GENERICAS = new Set(['INC', 'LTD', 'LTDA', 'SA', 'S', 'A', 'SRL', 'LLC', 'CO', 'CORP', 'GROUP', 'WINE', 'WINES', 'WINERY', 'IMPORTS', 'IMPORT', 'IMPORTADORA', 'VINEYARDS', 'FAMILY', 'THE', 'DE', 'LOS', 'LAS', 'DEL', 'Y', 'AND', 'COMPANY', 'TRADE', 'OFF', 'BEVERAGES', 'DISTRIBUIDORA', 'COM', 'WWW', 'MAIL', 'GMAIL', 'HOTMAIL', 'OUTLOOK']);
const PROVEEDOR = /ESMERALDA|CATENA/; // nosotros: nunca es el cliente

export interface ClienteHistorial { cliente: string; sufijo: string; veces: number }

/**
 * Sufijo de cliente (p. ej. "247" = Gallo) desde el código Worknet del cliente, el nombre
 * extraído, el remitente o el asunto. Devuelve los sufijos posibles ordenados; vacío si no hay señal.
 */
export function sufijosCliente(datos: { codigoCliente?: string | null; nombre?: string | null; remitente?: string | null; asunto?: string | null }, clientes: ClienteHistorial[]): { sufijo: string; cliente: string; puntaje: number }[] {
  const cod = /^\d{3}(\d{3})[A-Z]*$/.exec(String(datos.codigoCliente ?? '').trim().toUpperCase());
  if (cod) return [{ sufijo: cod[1], cliente: datos.codigoCliente!.trim(), puntaje: 1 }];
  const fuente = [datos.nombre, (datos.remitente ?? '').split('@')[1], datos.asunto].filter(Boolean).join(' ').toUpperCase();
  const pals = new Set(fuente.normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^A-Z0-9]+/).filter((x) => x.length > 2 && !GENERICAS.has(x) && !PROVEEDOR.test(x)));
  if (!pals.size) return [];
  const res: { sufijo: string; cliente: string; puntaje: number; veces: number }[] = [];
  for (const c of clientes) {
    if (PROVEEDOR.test(c.cliente.toUpperCase())) continue;
    const cp = c.cliente.toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^A-Z0-9]+/).filter((x) => x.length > 2 && !GENERICAS.has(x));
    let p = 0;
    for (const w of cp) if ([...pals].some((x) => x === w || (w.length >= 5 && x.length > w.length && x.includes(w)))) p++;
    if (p) res.push({ sufijo: c.sufijo, cliente: c.cliente, puntaje: p / cp.length, veces: c.veces });
  }
  const mejor = new Map<string, { sufijo: string; cliente: string; puntaje: number; veces: number }>();
  for (const r of res.sort((a, b) => b.puntaje - a.puntaje || b.veces - a.veces)) if (!mejor.has(r.sufijo)) mejor.set(r.sufijo, r);
  return [...mejor.values()].slice(0, 4).map(({ sufijo, cliente, puntaje }) => ({ sufijo, cliente, puntaje: Math.round(puntaje * 100) / 100 }));
}
