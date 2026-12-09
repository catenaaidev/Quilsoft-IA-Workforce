import { describe, expect, it } from 'vitest';
import { extraerPedidoInterno } from '../src/ai';

// Formato de ancho fijo del "PEDIDO INTERNO DE PRODUCCION" (datos de ejemplo, no reales).
const TXT = [
  '---------------------------------------------------------------------------------------------------------------',
  '    BODEGAS ESMERALDA S.A.                        ',
  '                 PEDIDO INTERNO DE PRODUCCION Nro. : E00000012345/01',
  '',
  'RAZON SOCIAL     :IMPORTADOR PRUEBA INC.         CLIENTE :900001EXP  ',
  'DOMICILIO CLIENTE:1 Main Street                  FECHA   :04/12/26',
  'CIUDAD           :Springfield                    P.O.    :PO-TEST-0001',
  'MONEDA           :DOLAR                          L.PRECIO:043',
  'DESTINATARIO     :PRUEBA- VA                                   F.CARGA :08/01/27',
  'PAIS DE ENTREGA  :UNITED STATES OF AMERICA                      DEP.VTA.:VEX',
  '---------------------------------------------------------------------------------------------------------------',
  "OBSERVACIONES : 1X40' ARMAR 9 PALLETS APLICA 10% DTO COMPLEMENTA CON E",
  '   12346                                                              ',
  '---------------------------------------------------------------------------------------------------------------',
  'CANTIDAD CODIGO      DESCRIPCION                    DEP %Desc PR Unit Bruto PR Unit Neto TOTAL BRUTO TOTAL NETO',
  '      35 1154-26-407 TILIA TORRONTES 26 12X75 SC    15  10.00         36.00        32.40     1260.00    1134.00',
  '          098709670303          30098709670304      ',
  '      70 1576-26-407 TILIA ORG CAB SAUV 26 12X75 SC 15  10.00         40.00        36.00     2800.00    2520.00',
  '      70 286-25-407  CATENA CHARDONNAY 25 12X750    77  10.00         62.50        56.25     4375.00    3937.50',
  '     175  TOTAL BRUTO                                                   8435.00',
  'INCOTERMS      : FOB                FORWARDER        : ALBATRANS           ',
  'TIPO DE PALLET : ARLOG CERTIFICADOS PUERTO DE LLEGADA: NEW YORK, U.S.A.    ',
  'FECHA DESPACHO :                    TIPO CONTENEDOR  : DRY 40',
].join('\r\n');

describe('Pedido interno de producción (TXT)', () => {
  it('se lee sin IA, con códigos Worknet, precio bruto y depósito', () => {
    const e = extraerPedidoInterno(TXT)!;
    expect(e).toMatchObject({
      orderNumber: 'PO-TEST-0001', client: 'IMPORTADOR PRUEBA INC.', issuedAt: '2026-12-04', requestedLoadAt: '2027-01-08',
      currency: 'USD', incoterm: 'FOB', destination: 'NEW YORK, U.S.A.',
    });
    expect(e.observations).toContain('Pedido interno E00000012345/01');
    expect(e.observations).toContain('COMPLEMENTA CON E 12346');
    // Precio BRUTO (el 10 % va en "% Desc.") y depósito de la OC: 15 = Junín, 77 = Vista Flores.
    expect(e.lines.map((l) => [l.sku, l.description, l.quantity, l.unitPrice, l.deposit])).toEqual([
      ['1154-26-407', 'TILIA TORRONTES 26 12X75 SC', 35, 36, '15'],
      ['1576-26-407', 'TILIA ORG CAB SAUV 26 12X75 SC', 70, 40, '15'],
      ['286-25-407', 'CATENA CHARDONNAY 25 12X750', 70, 62.5, '77'],
    ]);
  });

  it('otro texto no es pedido interno', () => {
    expect(extraerPedidoInterno('Purchase order 123\nqty 10 malbec')).toBeNull();
  });
});
