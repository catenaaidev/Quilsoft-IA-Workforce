// Lector mínimo de .xlsx (zip + XML) sin dependencias externas. Solo lectura.
import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';

const dec = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&amp;/g, '&');
const col = (ref) => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

export function abrirXlsx(archivo) {
  const buf = readFileSync(archivo);
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('No es un archivo .xlsx válido');
  const total = buf.readUInt16LE(eocd + 10), cdOff = buf.readUInt32LE(eocd + 16);
  const entradas = new Map();
  for (let i = 0, p = cdOff; i < total; i++) {
    const metodo = buf.readUInt16LE(p + 10), comp = buf.readUInt32LE(p + 20), nLen = buf.readUInt16LE(p + 28), xLen = buf.readUInt16LE(p + 30), cLen = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    entradas.set(buf.toString('utf8', p + 46, p + 46 + nLen), { metodo, comp, off });
    p += 46 + nLen + xLen + cLen;
  }
  const leer = (nombre) => {
    const e = entradas.get(nombre); if (!e) return null;
    const n = buf.readUInt16LE(e.off + 26), x = buf.readUInt16LE(e.off + 28);
    const datos = buf.subarray(e.off + 30 + n + x, e.off + 30 + n + x + e.comp);
    return (e.metodo === 8 ? inflateRawSync(datos) : datos).toString('utf8');
  };
  const ss = [...(leer('xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => dec([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')));
  const rels = leer('xl/_rels/workbook.xml.rels') ?? '';
  const destino = Object.fromEntries([...rels.matchAll(/<Relationship[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)].map((m) => [m[1], m[2].replace(/^\/?xl\//, '')]));
  const hojas = [...(leer('xl/workbook.xml') ?? '').matchAll(/<sheet [^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)].map((m) => ({ nombre: dec(m[1]), ruta: 'xl/' + destino[m[2]] }));
  return {
    hojas: hojas.map((h) => h.nombre),
    filas(nombreHoja) {
      const h = hojas.find((x) => x.nombre === nombreHoja) ?? hojas[0];
      const xml = leer(h.ruta) ?? '';
      const out = [];
      for (const r of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
        const fila = [];
        for (const c of r[1].matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          const t = /t="(\w+)"/.exec(c[2])?.[1], v = /<v>([\s\S]*?)<\/v>/.exec(c[3] ?? '')?.[1], is = /<t[^>]*>([\s\S]*?)<\/t>/.exec(c[3] ?? '')?.[1];
          fila[col(c[1])] = t === 's' ? ss[+v] : t === 'inlineStr' ? dec(is ?? '') : v !== undefined ? dec(v) : '';
        }
        out.push(Array.from(fila, (x) => x ?? ''));
      }
      return out;
    },
  };
}

/** Fecha serial de Excel → AAAA-MM-DD (null si no es válida). */
export const fechaExcel = (n) => {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 20000) return null; // antes de 1954: dato vacío o inválido
  return new Date(Date.UTC(1899, 11, 30) + v * 86400000).toISOString().slice(0, 10);
};
