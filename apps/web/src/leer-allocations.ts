// Lectura del Excel de allocations en el navegador (sin dependencias). Solo columnas CLIENTE, CODIGO, PRODUCTO y PRECIO UNIT.
async function inflar(datos: Uint8Array): Promise<string> {
  const flujo = new Blob([datos as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return await new Response(flujo).text();
}

export async function leerAllocations(archivo: Blob, avance: (t: string) => void = () => {}) {
  const buf = new Uint8Array(await archivo.arrayBuffer()), dv = new DataView(buf.buffer);
  let eocd = buf.length - 22;
  while (eocd >= 0 && dv.getUint32(eocd, true) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('No es un archivo .xlsx');
  const total = dv.getUint16(eocd + 10, true);
  const entradas = new Map<string, { metodo: number; comp: number; off: number }>();
  for (let i = 0, p = dv.getUint32(eocd + 16, true); i < total; i++) {
    const nLen = dv.getUint16(p + 28, true), xLen = dv.getUint16(p + 30, true), cLen = dv.getUint16(p + 32, true);
    entradas.set(new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nLen)), { metodo: dv.getUint16(p + 10, true), comp: dv.getUint32(p + 20, true), off: dv.getUint32(p + 42, true) });
    p += 46 + nLen + xLen + cLen;
  }
  const leer = async (nombre: string) => {
    const e = entradas.get(nombre); if (!e) return '';
    const ini = e.off + 30 + dv.getUint16(e.off + 26, true) + dv.getUint16(e.off + 28, true);
    const datos = buf.subarray(ini, ini + e.comp);
    return e.metodo === 8 ? inflar(datos) : new TextDecoder().decode(datos);
  };
  const dec = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  avance('Leyendo textos del Excel…');
  const ss = [...(await leer('xl/sharedStrings.xml')).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => dec([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')));
  const rels = await leer('xl/_rels/workbook.xml.rels');
  const destino = Object.fromEntries([...rels.matchAll(/Id="([^"]+)"[^>]*Target="([^"]+)"/g)].map((m) => [m[1], m[2].replace(/^\/?xl\//, '')]));
  const hojas = [...(await leer('xl/workbook.xml')).matchAll(/<sheet [^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)].map((m) => ({ nombre: dec(m[1]), ruta: 'xl/' + destino[m[2]] }));
  const hoja = hojas.find((h) => h.nombre.toUpperCase() === 'BASE DE DATOS') ?? hojas[0];
  avance(`Leyendo la hoja "${hoja.nombre}"…`);
  const xml = await leer(hoja.ruta);
  const col = (ref: string) => { let n = 0; for (const ch of ref) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
  let idx: Record<string, number> | null = null;
  const prod = new Map<string, { codigo: string; producto: string; cliente: string | null; precio: number | null; veces: number }>();
  const cli = new Map<string, { cliente: string; sufijo: string; veces: number }>();
  let filas = 0;
  for (const r of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const fila: Record<number, string> = {};
    for (const c of r[1].matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const t = /t="(\w+)"/.exec(c[2])?.[1], v = /<v>([\s\S]*?)<\/v>/.exec(c[3] ?? '')?.[1], is = /<t[^>]*>([\s\S]*?)<\/t>/.exec(c[3] ?? '')?.[1];
      fila[col(c[1])] = (t === 's' ? ss[Number(v)] : t === 'inlineStr' ? dec(is ?? '') : v !== undefined ? dec(v) : '') ?? '';
    }
    if (!idx) {
      const cab = Object.fromEntries(Object.entries(fila).map(([k, v]) => [String(v).trim().toUpperCase(), Number(k)]));
      if (['CLIENTE', 'CODIGO', 'PRODUCTO', 'PRECIO UNIT.'].every((k) => k in cab)) idx = { cliente: cab['CLIENTE'], codigo: cab['CODIGO'], producto: cab['PRODUCTO'], precio: cab['PRECIO UNIT.'] };
      continue;
    }
    const t = (v?: string) => String(v ?? '').replace(/\s+/g, ' ').trim();
    const codigo = t(fila[idx.codigo]), partes = codigo.split('-');
    if (partes.length !== 3 || !/^\d+$/.test(partes[0])) continue;
    filas++;
    const cliente = t(fila[idx.cliente]) || null, precio = Number(fila[idx.precio]);
    const p = prod.get(codigo) ?? { codigo, producto: '', cliente: null, precio: null, veces: 0 };
    p.veces++; p.producto = t(fila[idx.producto]) || p.producto; p.cliente = cliente ?? p.cliente;
    if (Number.isFinite(precio) && precio > 0) p.precio = Math.round(precio * 10000) / 10000; // última fila = último precio
    prod.set(codigo, p);
    if (cliente && /^\d{3}$/.test(partes[2])) { const k = `${cliente}\u0000${partes[2]}`; const x = cli.get(k) ?? { cliente, sufijo: partes[2], veces: 0 }; x.veces++; cli.set(k, x); }
  }
  if (!idx) throw new Error('No se encontraron las columnas CLIENTE, CODIGO, PRODUCTO y PRECIO UNIT.');
  return { productos: [...prod.values()].map((p) => ({ ...p, producto: p.producto.slice(0, 200), cliente: p.cliente?.slice(0, 200) ?? null })), clientes: [...cli.values()].map((c) => ({ ...c, cliente: c.cliente.slice(0, 200) })), filas };
}

