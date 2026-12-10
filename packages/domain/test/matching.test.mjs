import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coincidirProducto, sufijosCliente, cosechaDe, formatoDe, normalizar } from '../dist/index.js';

// Descripciones Worknet reales (sin precios) de productos de Gallo (sufijo 247) y Canadá (248).
const P = (codigo, producto, marca, variedad, veces = 10, fecha = '2026-11-01') => ({ codigo, sufijo: codigo.split('-')[2], cosecha: '20' + codigo.split('-')[1], producto, marca, variedad, ultimo_precio: null, moneda: 'USD', veces, ultima_fecha: fecha });
const GALLO = [
  P('5970-25-247', 'AL CS 25 12X750 GOFRA MOAI', 'ALAMOS', 'CABERNET SAUVIGNON'),
  P('5971-25-247', 'ALAMOS MB 25 12X750 GOFRA MOAI', 'ALAMOS', 'MALBEC', 5),
  P('5975-25-247', 'AL MB 25 12X750 GOFRA MOAI M/N', 'ALAMOS', 'MALBEC', 129),
  P('5976-25-247', 'AL SEL MB 25 12X75 GOFRA M/N', 'ALAMOS SELECCION', 'MALBEC'),
  P('5970-26-247', 'AL CS 26 12X750 GOFRA MOAI', 'ALAMOS', 'CABERNET SAUVIGNON'),
  P('5975-26-247', 'AL MB 26 12X750 GOFRA MOAI M/N', 'ALAMOS', 'MALBEC'),
];

test('normaliza abreviaturas, cosecha y formato como los escriben los clientes', () => {
  assert.match(normalizar('ALAMS MEN CABSV 750ML'), /ALAMOS .*CABERNETSAUVIGNON/);
  assert.equal(cosechaDe('ALAMS MEN MALBEC 750ML 12EA V25 OS'), '25');
  assert.equal(cosechaDe('Catena Malbec 2024'), '24');
  assert.equal(cosechaDe('AL MB 25 12X750 GOFRA'), '25');
  assert.equal(formatoDe('750ML 12EA'), '12');
  assert.equal(formatoDe('6x750'), '6');
});

test('Gallo: Cabernet V25 se asigna solo; Malbec queda a confirmar con la sugerencia correcta', () => {
  const cs = coincidirProducto('ALAMS MEN CABSV 750ML 12EA V25 OS', GALLO);
  assert.equal(cs.codigo, '5970-25-247');
  assert.equal(cs.asignar, true);
  assert.ok(cs.confianza >= 0.8);
  // Dos códigos Malbec 12x750 2025: no se elige solo; primero el más usado/reciente.
  const mb = coincidirProducto('ALAMS MEN MALBEC 750ML 12EA V25 OS', GALLO);
  assert.equal(mb.asignar, false);
  assert.equal(mb.candidatos[0].codigo, '5975-25-247');
  assert.ok(mb.candidatos.some((c) => c.codigo === '5971-25-247'));
  const sel = coincidirProducto('ALAMS MEN MALBEC SEL 750ML 12EA V25 OS', GALLO);
  assert.equal(sel.codigo, '5976-25-247');
  // La cosecha manda: V26 no toma el código 2025.
  assert.equal(coincidirProducto('ALAMS MEN CABSV 750ML 12EA V26 OS', GALLO).codigo, '5970-26-247');
});

test('un código Worknet escrito en la OC se toma tal cual; sin parecido no se inventa nada', () => {
  assert.deepEqual(coincidirProducto('Item 5976-25-247 Alamos', GALLO).codigo, '5976-25-247');
  const nada = coincidirProducto('Producto desconocido XYZ', GALLO);
  assert.equal(nada.codigo, null);
  assert.equal(nada.asignar, false);
  assert.equal(coincidirProducto('ALAMS MEN CABSV', []).codigo, null);
});

test('cliente por código Worknet, remitente o asunto; Bodegas Esmeralda nunca es el cliente', () => {
  const C = [
    { cliente: 'Gallo Family Vineyards', sufijo: '247', veces: 3646 }, { cliente: 'E&J Gallo Winery (CANADA)', sufijo: '248', veces: 1326 },
    { cliente: 'GALL & GALL', sufijo: '787', veces: 900 }, { cliente: 'WINEBOW INC.', sufijo: '407', veces: 3956 }, { cliente: 'Litriva S.A.', sufijo: '637', veces: 1166 },
    { cliente: 'BODEGAS ESMERALDA S.A.', sufijo: '001', veces: 50 },
  ];
  assert.deepEqual(sufijosCliente({ codigoCliente: '980637EXP' }, C)[0].sufijo, '637');
  const gallo = sufijosCliente({ remitente: 'Jackie.Johnsen@ejgallo.com' }, C).map((x) => x.sufijo);
  assert.deepEqual(gallo.sort(), ['247', '248']); // "GALL & GALL" no entra por tener "GALL"
  assert.equal(sufijosCliente({ remitente: 'sandra@winebow.com' }, C)[0].sufijo, '407');
  assert.equal(sufijosCliente({ nombre: 'BODEGAS ESMERALDA SA', remitente: 'smaza@catenazapata.com', asunto: 'Nueva orden Litriva 2668' }, C)[0].sufijo, '637');
  assert.deepEqual(sufijosCliente({ nombre: 'BODEGAS ESMERALDA SA' }, C), []);
});

test('el precio de la OC desempata productos con el mismo nombre, sin asignar solo', () => {
  const c = (codigo, producto, ultimo_precio) => ({ codigo, sufijo: '407', cosecha: '2025', producto, marca: null, variedad: null, ultimo_precio, moneda: 'USD', veces: 5, ultima_fecha: null, deposito: null });
  const cands = [c('1573-25-407', 'TILIA ORG MALBEC 25 12X75 SC', 40), c('1555-25-407', 'WELCOME TO ARG MB 25 SC 12X750', 43.5)];
  const barato = coincidirProducto('ARGENTINA MALBEC 2025 12 750ML', cands, 39.15);
  assert.equal(barato.candidatos[0].codigo, '1573-25-407');
  assert.equal(barato.candidatos[0].precio, 40);
  const caro = coincidirProducto('ARGENTINA MALBEC 2025 12 750ML', cands, 43.5);
  assert.equal(caro.candidatos[0].codigo, '1555-25-407');
  assert.equal(caro.asignar, false); // el nombre no alcanza: decide una persona
});

test('mismo producto con otra cosecha: arma el código con la cosecha de la OC y lo deja para confirmar', () => {
  const c = (codigo, producto, cosecha) => ({ codigo, sufijo: '407', cosecha, producto, marca: null, variedad: null, ultimo_precio: null, moneda: 'USD', veces: 3, ultima_fecha: null, deposito: null });
  const r = coincidirProducto('ENEMIGO EL ENEMIGO MALBEC 2024 750ML', [
    c('2853-24-407', 'Appellation Paraje Altamira 2024 - Winebow · CAT MB APP PARAJ ALTA 24 12X75', '2024'),
    c('1573-24-407', 'TILIA ORG MALBEC 24 12X75 SC', '2024'),
    c('486-21-407', 'El Enemigo Malbec - 12x750 - Winebow', '2021'),
  ]);
  assert.equal(r.candidatos[0].codigo, '486-24-407');
  assert.equal(r.asignar, false);
  assert.match(r.motivo, /código armado/);
});
