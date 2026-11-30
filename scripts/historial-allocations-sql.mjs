// Genera el SQL del diccionario de productos y clientes a partir del Excel de "allocations"
// (histórico de pedidos). Lee SOLO las columnas que Comercial marcó en amarillo: CLIENTE, CODIGO,
// PRODUCTO y PRECIO UNIT. Un registro por código Worknet; el último precio es el de la última fila
// del archivo (está ordenado por fecha). La cosecha sale del propio código (base-cosecha-cliente).
// Uso: node scripts/historial-allocations-sql.mjs "26.11.24 allocations.xlsx" > historial.sql
//      npx wrangler d1 execute ia-workforce-catena-db --remote --file historial.sql
// El SQL contiene precios y clientes: no subirlo al repositorio.
import { basename } from 'node:path';
import { abrirXlsx } from './lib/xlsx.mjs';

const archivo = process.argv[2];
if (!archivo) { console.error('Uso: node scripts/historial-allocations-sql.mjs "<allocations.xlsx>"'); process.exit(1); }
const x = abrirXlsx(archivo);
const filas = x.filas(x.hojas.includes('BASE DE DATOS') ? 'BASE DE DATOS' : x.hojas[0]);
const h = filas[0].map((s) => String(s).trim().toUpperCase());
const I = (n) => { const i = h.indexOf(n); if (i < 0) throw new Error(`Falta la columna "${n}"`); return i; };
const C = { cliente: I('CLIENTE'), codigo: I('CODIGO'), producto: I('PRODUCTO'), precio: I('PRECIO UNIT.') };
const t = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

const prod = new Map(), cli = new Map();
for (const r of filas.slice(1)) {
  const codigo = t(r[C.codigo]);
  const partes = codigo.split('-');
  if (partes.length !== 3 || !/^\d+$/.test(partes[0])) continue; // solo códigos de producto Worknet
  const sufijo = partes[2], cliente = t(r[C.cliente]);
  const p = prod.get(codigo) ?? { codigo, sufijo, base: partes[0], veces: 0 };
  p.veces++;
  const precio = Number(r[C.precio]);
  // Filas en orden cronológico: la última pisa a las anteriores.
  Object.assign(p, { producto: t(r[C.producto]) || p.producto, cosecha: /^\d{2}$/.test(partes[1]) ? '20' + partes[1] : null, cliente: cliente || p.cliente,
    precio: Number.isFinite(precio) && precio > 0 ? Math.round(precio * 10000) / 10000 : p.precio ?? null });
  prod.set(codigo, p);
  if (cliente && /^\d{3}$/.test(sufijo)) {
    const k = `${cliente}\u0000${sufijo}`;
    const c = cli.get(k) ?? { cliente, sufijo, veces: 0 };
    c.veces++;
    cli.set(k, c);
  }
}
const q = (v) => (v === null || v === undefined || v === '' ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replaceAll("'", "''")}'`);
const fuente = basename(archivo);
const out = ['DELETE FROM historial_productos;', 'DELETE FROM historial_clientes;'];
const lote = (cab, vals) => { for (let i = 0; i < vals.length; i += 200) out.push(`${cab} VALUES\n${vals.slice(i, i + 200).join(',\n')};`); };
lote('INSERT INTO historial_productos(codigo,sufijo,base,cosecha,producto,marca,variedad,cliente,pais,ultimo_precio,moneda,ultima_fecha,veces,deposito,fuente)',
  [...prod.values()].map((p) => `(${[p.codigo, p.sufijo, p.base, p.cosecha, p.producto, null, null, p.cliente, null, p.precio, null, null, p.veces, null, fuente].map(q).join(',')})`));
lote('INSERT INTO historial_clientes(cliente,sufijo,pais,veces,ultima_fecha)', [...cli.values()].map((c) => `(${[c.cliente, c.sufijo, null, c.veces, null].map(q).join(',')})`));
console.log(out.join('\n'));
console.error(`${prod.size} productos, ${cli.size} cliente/sufijo, desde ${filas.length - 1} filas`);
