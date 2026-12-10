/**
 * CSV Worknet — código determinístico, sin IA.
 *
 * Formato tomado de 15 CSV reales hechos a mano (nov. 2026): separador ";", decimales
 * con coma, fechas D/M/AAAA sin ceros a la izquierda, fin de línea CRLF, sin BOM.
 * Aparecen tres variantes: 21 columnas (la mayoría) y 22 con una columna extra de nombre
 * del producto en la posición 10 (encabezado vacío o "Producto").
 * Internamente se trabaja siempre con 22 columnas (la 10ª = nombre del producto, útil para
 * revisar); el archivo para Worknet se genera con las 21 columnas de la variante mayoritaria.
 *
 * Los datos fijos del cliente (destino, condición, lista, descuento, contenedor,
 * tipo de pallet, incoterm) y los datos por producto (abreviatura, cajas por pallet)
 * se toman SOLO de CSV históricos oficiales. Si no hay fuente, el campo queda
 * pendiente: nunca se inventa.
 */
import { csvEscape } from './index.js';

export const WORKNET_HEADERS = [
  'OC', 'Fecha PI', 'Fecha PO', 'Fecha Req. Carga', 'Cod. Cliente', 'Destino', 'Cod. Condicion', 'Cod. Lista de Precio',
  'Desc. A Nivel Pedido (S / N) ?', '', 'Codigo de producto', 'Deposito (VF / Junin) = Cod. Deposito Detalle', 'Cantidad de cajas',
  'Precio unit(USD)', '% Desc.', 'Cantidad de Pallet', 'Contenedor', 'Tipo de Pallet', 'Incoterm', 'Cajas x Pallet', 'Observaciones',
  'Observaciones Ampliada',
] as const;

/** Variante mayoritaria de los CSV reales: sin la columna de nombre del producto. */
export const WORKNET_HEADERS_OFICIAL: readonly string[] = WORKNET_HEADERS.filter((_, i) => i !== 9);

export type WorknetLayout = 'w21' | 'w22';
/** Detecta la variante por los encabezados; null si no es un CSV Worknet. */
export function worknetLayout(row: readonly string[]): WorknetLayout | null {
  const h = row.map((x) => x.trim());
  if (h.length === 21 && h.every((x, i) => x === WORKNET_HEADERS_OFICIAL[i])) return 'w21';
  if (h.length === 22 && ['', 'Producto'].includes(h[9]) && h.every((x, i) => i === 9 || x === WORKNET_HEADERS[i])) return 'w22';
  return null;
}
/** Lleva una fila de cualquier variante a las 22 columnas internas. */
export function toCanonicalRow(row: readonly string[], layout: WorknetLayout): string[] {
  return layout === 'w21' ? [...row.slice(0, 9), '', ...row.slice(9)] : [...row];
}

export const COL = {
  oc: 0, fechaPI: 1, fechaPO: 2, fechaReq: 3, codCliente: 4, destino: 5, condicion: 6, lista: 7, descPedido: 8, abreviatura: 9,
  producto: 10, deposito: 11, cajas: 12, precio: 13, descPct: 14, pallets: 15, contenedor: 16, tipoPallet: 17, incoterm: 18,
  cajasPallet: 19, observaciones: 20, obsAmpliada: 21,
} as const;

/**
 * Columnas obligatorias del CSV. Fecha PI puede ir vacía (hay CSV reales cargados así).
 * Fecha Req. Carga la define el equipo y es obligatoria: sin esa fecha la OC no pasa al CSV
 * (regla confirmada con Exportación, aunque algunos CSV viejos como Shinsegae la tengan vacía).
 */
export const WORKNET_REQUIRED = [0, 2, 3, 4, 5, 6, 7, 10, 11, 12, 13, 15, 16, 17, 18, 19] as const;

/** 'sugerido': el último valor que usó el cliente cuando el historial no es unánime; una persona lo revisa. */
export type Origen = 'oc' | 'historial' | 'regla' | 'persona' | 'sugerido' | 'pendiente';

/**
 * Datos fijos del cliente aprendidos del historial. Un campo es null cuando el historial
 * no es unánime (p. ej. el cliente despacha a varios destinos): queda para que una persona
 * elija entre `candidates`, nunca se completa con "el más frecuente".
 */
export interface ClientProfile {
  clientCode: string;
  destination: string | null;
  conditionCode: string | null;
  /** Moda (se usa para vincular el cliente con su lista de precios, no para completar). */
  priceListCode: string;
  orderDiscount: string | null;
  lineDiscount: string | null;
  container: string | null;
  palletType: string | null;
  incoterm: string | null;
  deposit: string | null;
  candidates: Partial<Record<CampoCliente, string[]>>;
  /** Valor del pedido más reciente del cliente, para sugerir cuando el historial no es unánime. */
  recent?: Partial<Record<CampoCliente, string>>;
  /** Cajas por pallet unánimes en todos los pedidos del cliente (p. ej. slip sheets de 75). */
  boxesPerPallet?: number | null;
  recentBoxesPerPallet?: number | null;
  /** Observaciones del pedido más reciente (se adapta la cantidad de pallets). */
  recentObservation?: string | null;
  samples: number;
}
export type CampoCliente = 'destination' | 'conditionCode' | 'orderDiscount' | 'lineDiscount' | 'container' | 'palletType' | 'incoterm' | 'deposit';

export interface ProductProfile {
  sku: string;
  shortName: string;
  /** Unánime en el historial del producto; null si varía. */
  boxesPerPallet: number | null;
  /** Cajas por pallet observadas para cada cliente (unánimes por cliente). */
  boxesPerPalletByClient?: Record<string, number>;
}

const mode = (values: string[]): string => {
  const c = new Map<string, number>();
  for (const v of values.map((x) => x.trim()).filter(Boolean)) c.set(v, (c.get(v) ?? 0) + 1);
  return [...c.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
};
/** Valores distintos (sin vacíos). Los códigos numéricos se comparan sin ceros a la izquierda ("002" = "2"). */
const distintos = (values: string[]): string[] => {
  const vistos = new Map<string, string>();
  for (const v of values.map((x) => x.trim()).filter(Boolean)) {
    const k = /^\d+$/.test(v) ? String(Number(v)) : v;
    if (!vistos.has(k)) vistos.set(k, v);
  }
  return [...vistos.values()];
};
/** Mínimo de órdenes distintas que deben coincidir para completar un dato desde el historial. */
export const MIN_ORDENES_COINCIDENTES = 2;
/**
 * El valor solo si es unánime en al menos MIN_ORDENES_COINCIDENTES órdenes distintas; si no, null.
 * Con una sola orden previa no hay evidencia de que el dato sea fijo (en las pruebas con CSV
 * reales, destino, contenedor e incoterm cambiaban entre la 1ª y la 2ª orden del cliente).
 */
const unanimeEn = (rs: string[][], col: number): string | null => {
  const values = rs.map((r) => r[col]);
  const ordenes = new Set(rs.filter((r) => r[col]?.trim()).map((r) => r[COL.oc].trim()));
  return distintos(values).length === 1 && ordenes.size >= MIN_ORDENES_COINCIDENTES ? mode(values) : null;
};

export function parseDmy(v: string): Date | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v.trim());
  if (!m) return null;
  const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
  return d.getUTCDate() === +m[1] ? d : null;
}

export function formatDmy(d: Date): string {
  return `${d.getUTCDate()}/${d.getUTCMonth() + 1}/${d.getUTCFullYear()}`;
}

/** Fecha ISO (AAAA-MM-DD) → D/M/AAAA (como en los CSV hechos a mano), o null si no es válida. */
export function isoToDmy(v: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? ''));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCDate() === +m[3] ? formatDmy(d) : null;
}

export const decimalComma = (n: number): string => String(Math.round(n * 10000) / 10000).replace('.', ',');

/** Valida que unos encabezados correspondan a alguna variante de CSV Worknet. */
export function isWorknetHeader(row: readonly string[]): boolean {
  return worknetLayout(row) !== null;
}

/** Aprende el perfil fijo de cada cliente y de cada producto desde CSV históricos oficiales. */
export function learnFromHistory(rows: string[][]): { clients: Map<string, ClientProfile>; products: Map<string, ProductProfile> } {
  const porCliente = new Map<string, string[][]>();
  for (const r of rows) {
    if (r.length !== 22 || !r[COL.codCliente]?.trim()) continue;
    const k = r[COL.codCliente].trim();
    porCliente.set(k, [...(porCliente.get(k) ?? []), r]);
  }
  const clients = new Map<string, ClientProfile>();
  const campos = { destination: COL.destino, conditionCode: COL.condicion, orderDiscount: COL.descPedido, lineDiscount: COL.descPct, container: COL.contenedor, palletType: COL.tipoPallet, incoterm: COL.incoterm, deposit: COL.deposito } as const;
  for (const [code, rs] of porCliente) {
    const perfil: ClientProfile = {
      clientCode: code, destination: null, conditionCode: null, priceListCode: mode(rs.map((r) => r[COL.lista])), orderDiscount: null,
      lineDiscount: null, container: null, palletType: null, incoterm: null, deposit: null, candidates: {}, recent: {}, samples: rs.length,
    };
    // Más reciente al final: por Fecha PO (o PI); a igual fecha, el orden de carga.
    const orden = rs.map((r, i) => ({ r, i, t: (parseDmy(r[COL.fechaPO] ?? '') ?? parseDmy(r[COL.fechaPI] ?? ''))?.getTime() ?? 0 })).sort((a, b) => a.t - b.t || a.i - b.i).map((x) => x.r);
    const ultimo = (col: number) => [...orden].reverse().map((r) => r[col]?.trim()).find(Boolean) ?? null;
    for (const [campo, col] of Object.entries(campos) as [keyof typeof campos, number][]) {
      perfil[campo] = unanimeEn(rs, col);
      if (perfil[campo] === null) { perfil.candidates[campo] = distintos(rs.map((r) => r[col])); const u = ultimo(col); if (u) perfil.recent![campo] = u; }
    }
    const cxp = unanimeEn(rs, COL.cajasPallet), ucxp = ultimo(COL.cajasPallet);
    perfil.boxesPerPallet = cxp && /^\d+$/.test(cxp) ? Number(cxp) : null;
    perfil.recentBoxesPerPallet = ucxp && /^\d+$/.test(ucxp) ? Number(ucxp) : null;
    perfil.recentObservation = ultimo(COL.observaciones);
    clients.set(code, perfil);
  }
  const products = new Map<string, ProductProfile>();
  const porSku = new Map<string, string[][]>();
  for (const r of rows) {
    const sku = r[COL.producto]?.trim();
    if (r.length === 22 && sku) porSku.set(sku, [...(porSku.get(sku) ?? []), r]);
  }
  const entero = (v: string | null) => (v && /^\d+$/.test(v) ? Number(v) : null);
  for (const [sku, rs] of porSku) {
    const porCli: Record<string, number> = {};
    for (const cli of new Set(rs.map((r) => r[COL.codCliente].trim()))) {
      const n = entero(unanimeEn(rs.filter((r) => r[COL.codCliente].trim() === cli), COL.cajasPallet));
      if (n !== null) porCli[cli] = n;
    }
    products.set(sku, { sku, shortName: mode(rs.map((r) => r[COL.abreviatura])), boxesPerPallet: entero(unanimeEn(rs, COL.cajasPallet)), boxesPerPalletByClient: porCli });
  }
  return { clients, products };
}

/** "...VF" → depósito 77 (Vista Flores); "...J" → 15 (Junín). Regla observada en el CSV oficial. */
export function depositFromOrderNumber(orderNumber: string | null | undefined): string | null {
  const v = String(orderNumber ?? '').trim().toUpperCase();
  if (/VF$/.test(v)) return '77';
  if (/(JU|J)$/.test(v)) return '15'; // en los CSV reales: "...JU" / "...ju" → 15
  return null;
}

/** Regla de Comercial: un pallet completo lleva 140 cajas de 6 botellas o 70 cajas de 12. */
export const CAJAS_POR_PALLET: Record<number, number> = { 6: 140, 12: 70 };
export const cajasPorPalletPorFormato = (botellas: number | null | undefined) => (botellas ? CAJAS_POR_PALLET[botellas] ?? null : null);
/** Opciones de los desplegables del borrador. */
export const DEPOSITOS = ['77', '15'] as const;

export interface DraftInput {
  orderNumber: string | null;
  receivedAt: string | null; // ISO
  issuedAt: string | null; // ISO: Fecha PO = cuando el cliente manda la OC
  /** Fecha de hoy (ISO) para la Fecha PI: igual o posterior a la Fecha PO. */
  today?: string | null;
  requestedLoadAt?: string | null; // ISO, si la OC o una persona la indica
  observations?: string | null;
  /** Incoterm indicado en la OC (tiene prioridad sobre el historial). */
  incoterm?: string | null;
  client: ClientProfile | null;
  /** Lista de precios del maestro "Dashboard Reporte de Ventas ME" (tiene prioridad sobre el historial). */
  priceListCode?: string | null;
  lines: {
    sku: string; quantity: number | null; unitPrice: number | null; product: ProductProfile | null;
    /** depósito sugerido para el producto */ deposit?: string | null;
    /** depósito que indica la OC para la línea (77 Vista Flores / 15 Junín): manda sobre todo lo demás */ ocDeposit?: string | null;
    /** botellas por caja según la descripción Worknet (6, 12…) */ bottlesPerBox?: number | null;
    /** cajas por pallet indicadas en la OC */ boxesPerPallet?: number | null;
    /** origen del precio: de la OC o del histórico de pedidos (allocations) */ priceOrigin?: 'oc' | 'historial' | null;
  }[];
  /** Correcciones hechas por una persona: clave "fila:columna" (fila desde 0) o "*:columna" para toda la OC. */
  edits?: Record<string, string>;
}

export interface WorknetDraft {
  headers: readonly string[];
  rows: string[][];
  origins: Origen[][];
  missing: { line: number; column: string }[];
}

/** Arma el borrador Worknet. Cada celda informa su origen; las vacías obligatorias quedan como pendientes. */
export function buildWorknetDraft(input: DraftInput): WorknetDraft {
  const rows: string[][] = [];
  const origins: Origen[][] = [];
  const missing: WorknetDraft['missing'] = [];
  const po = isoToDmy(input.issuedAt) ?? isoToDmy(input.receivedAt);
  // Fecha PI: igual o posterior a la Fecha PO (regla de Comercial).
  const hoy = isoToDmy(input.today ?? null) ?? isoToDmy(input.receivedAt);
  const pi = po && hoy ? (parseDmy(hoy)! >= parseDmy(po)! ? hoy : po) : hoy ?? po;
  // La fecha de carga varía por orden (sale de la fecha de despacho de la OC): no se calcula por regla.
  const req = isoToDmy(input.requestedLoadAt ?? null);
  const reqOrigin: Origen = req ? 'oc' : 'pendiente';
  const c = input.client;
  const depSufijo = depositFromOrderNumber(input.orderNumber);
  /** Dato fijo del cliente: unánime → historial; si no, el último que usó → sugerido. */
  const delCliente = (campo: CampoCliente): [string | null, Origen] => {
    const v = c?.[campo];
    if (v) return [v, 'historial'];
    const u = c?.recent?.[campo];
    return u ? [u, 'sugerido'] : [null, 'historial'];
  };
  const cxpDe = (l: DraftInput['lines'][number]): [number | null, Origen] => {
    if (l.boxesPerPallet) return [l.boxesPerPallet, 'oc'];
    const h = (c && l.product?.boxesPerPalletByClient?.[c.clientCode]) ?? c?.boxesPerPallet ?? l.product?.boxesPerPallet ?? null;
    if (h) return [h, 'historial'];
    const r = cajasPorPalletPorFormato(l.bottlesPerBox);
    if (r) return [r, 'regla'];
    return c?.recentBoxesPerPallet ? [c.recentBoxesPerPallet, 'sugerido'] : [null, 'regla'];
  };
  // Observaciones: las de la OC; si no hay, las del último pedido del cliente con la cantidad de pallets de esta OC.
  const totalPallets = Math.ceil(input.lines.reduce((s, l) => { const [x] = cxpDe(l); return s + (l.quantity && x ? l.quantity / x : 0); }, 0));
  const obsOc = input.observations?.trim() || null;
  const obsSug = !obsOc && c?.recentObservation ? c.recentObservation.replace(/(ARMAR\s+)\d+/i, (_m, a) => `${a}${totalPallets || 1}`) : null;
  for (const [i, l] of input.lines.entries()) {
    // Cajas por pallet: de la OC; si no, del historial (producto y cliente, cliente, producto); si no, regla 6 → 140 / 12 → 70.
    const [cxp, cxpOrigin] = cxpDe(l);
    const [depCli, depCliOrigen] = delCliente('deposit');
    const deposit = l.ocDeposit || depSufijo || l.deposit || depCli;
    const depOrigin: Origen = l.ocDeposit ? 'oc' : depSufijo ? 'regla' : l.deposit ? 'historial' : depCliOrigen;
    const ocInco = input.incoterm?.trim().toUpperCase() || null;
    // Pallets de la línea (pueden ser fraccionarios cuando se mezclan cajas de 6 y de 12 en un pallet).
    const pallets = l.quantity !== null && l.quantity > 0 && cxp ? Math.round((l.quantity / cxp) * 10) / 10 : null;
    // Lista sin ceros a la izquierda ("043" → "43"), como en los CSV hechos a mano.
    const listaCruda = (input.priceListCode || c?.priceListCode || '').trim();
    const lista = /^\d+$/.test(listaCruda) ? String(Number(listaCruda)) : listaCruda || null;
    const celdas: [string | null, Origen][] = [
      [input.orderNumber?.trim() || null, 'oc'], [pi, 'oc'], [po, 'oc'], [req, reqOrigin],
      [c?.clientCode || null, 'historial'], delCliente('destination'), delCliente('conditionCode'),
      [lista, 'historial'], delCliente('orderDiscount'), [l.product?.shortName || null, 'historial'],
      [l.sku?.trim() || null, 'oc'], [deposit, depOrigin], [l.quantity !== null && l.quantity > 0 ? String(l.quantity) : null, 'oc'],
      [l.unitPrice !== null && l.unitPrice > 0 ? decimalComma(l.unitPrice) : null, l.priceOrigin === 'historial' ? 'historial' : 'oc'], delCliente('lineDiscount'),
      [pallets !== null ? decimalComma(pallets) : null, 'regla'], delCliente('container'), delCliente('palletType'),
      ocInco ? [ocInco, 'oc'] : delCliente('incoterm'), [cxp !== null ? String(cxp) : null, cxpOrigin], obsOc ? [obsOc, 'oc'] : [obsSug, 'sugerido'],
      ['', 'oc'],
    ];
    // Correcciones de una persona (tienen prioridad sobre todo lo calculado).
    for (let col = 0; col < celdas.length; col++) {
      const e = input.edits?.[`${i}:${col}`] ?? input.edits?.[`*:${col}`];
      if (e !== undefined) celdas[col] = [e, 'persona'];
    }
    rows.push(celdas.map(([v]) => v ?? ''));
    origins.push(celdas.map(([v, o]) => (v === null || (v === '' && o !== 'persona' && o !== 'oc') ? 'pendiente' : o)));
    for (const col of WORKNET_REQUIRED) {
      if (celdas[col][0] === null || celdas[col][0] === '') missing.push({ line: i + 1, column: WORKNET_HEADERS[col] || `Columna ${col + 1}` });
    }
  }
  return { headers: WORKNET_HEADERS, rows, origins, missing };
}

/** Errores de formato que impiden generar el CSV oficial. */
export function validateWorknetRows(rows: string[][]): string[] {
  const errors: string[] = [];
  rows.forEach((r, i) => {
    const n = i + 1;
    if (r.length !== 22) errors.push(`Línea ${n}: tiene ${r.length} columnas (deben ser 22)`);
    for (const col of WORKNET_REQUIRED) if (!String(r[col] ?? '').trim()) errors.push(`Línea ${n}: falta ${WORKNET_HEADERS[col] || 'columna ' + (col + 1)}`);
    for (const col of [COL.fechaPI, COL.fechaPO, COL.fechaReq]) if (r[col] && !parseDmy(r[col])) errors.push(`Línea ${n}: fecha inválida en ${WORKNET_HEADERS[col]}`);
    for (const col of [COL.cajas, COL.cajasPallet]) if (r[col] && !/^\d+$/.test(r[col].trim())) errors.push(`Línea ${n}: ${WORKNET_HEADERS[col]} debe ser un entero`);
    if (r[COL.pallets] && !/^\d+(,\d+)?$/.test(r[COL.pallets].trim())) errors.push(`Línea ${n}: ${WORKNET_HEADERS[COL.pallets]} debe ser un número`);
    if (r[COL.deposito] && !(DEPOSITOS as readonly string[]).includes(r[COL.deposito].trim())) errors.push(`Línea ${n}: el depósito debe ser 77 o 15`);
    for (const col of [COL.precio, COL.descPct, COL.descPedido]) if (r[col] && !/^\d+(,\d+)?$/.test(r[col].trim())) errors.push(`Línea ${n}: formato decimal inválido en ${WORKNET_HEADERS[col]}`);
  });
  return errors;
}

/** Texto CSV para Worknet: 21 columnas (variante mayoritaria), ";", CRLF, sin BOM. Recibe filas internas de 22. */
export function worknetCsvText(rows: string[][]): string {
  const salida = rows.map((r) => r.filter((_, i) => i !== 9));
  return [WORKNET_HEADERS_OFICIAL, ...salida].map((r) => r.map((v) => csvEscape(v, ';')).join(';')).join('\r\n') + '\r\n';
}

/** Lee un CSV Worknet (para importar historial o leer una OC que ya viene en ese formato, sin IA). */
export function parseWorknetCsv(text: string): string[][] {
  const s = text.replace(/^﻿/, '');
  const rows: string[][] = [];
  let quoted = false, cell = '', row: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"') { if (quoted && s[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted; }
    else if (ch === ';' && !quoted) { row.push(cell); cell = ''; }
    else if ((ch === '\n' || ch === '\r') && !quoted) { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(cell); if (row.some((x) => x !== '')) rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (quoted) throw new Error('CSV: comillas sin cerrar');
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const layout = rows.length ? worknetLayout(rows[0]) : null;
  if (!layout) throw new Error('Los encabezados no coinciden con el formato Worknet (21 o 22 columnas)');
  const n = layout === 'w21' ? 21 : 22;
  const datos = rows.slice(1);
  if (datos.some((r) => r.length !== n)) throw new Error(`Hay líneas que no tienen ${n} columnas`);
  return datos.map((r) => toCanonicalRow(r, layout));
}
