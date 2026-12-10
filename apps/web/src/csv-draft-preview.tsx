import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { Download } from 'lucide-react';
import { celdaOrigen, nombresOrigen } from './expo-panels';

type Draft = { source: string; format?: 'worknet-22' | 'mapping'; columns: string[]; rows: string[][]; missing: string[]; officialMapping: boolean; origins?: string[][]; errors?: string[]; client?: { code: string | null; reason: string; candidates: string[] }; history?: { fuentes: number; filas: number } };

/** Columnas que valen para toda la OC (se corrigen una vez); el resto se corrige por línea. */
const DE_LA_OC = new Set([0, 1, 2, 3, 4, 5, 6, 7, 16, 17, 18, 20]);
/** Código, cajas y precio se guardan en la línea de la OC (el código queda aprendido para el cliente). */
const DE_LA_LINEA = new Set([10, 12, 13]);
/** Incoterms que se cargan en Worknet. */
const INCOTERMS = ['FCA', 'FOB', 'EXW'];
const AYUDA: Record<number, string> = {
  1: 'Igual o posterior a la Fecha PO', 2: 'Cuando el cliente mandó la OC', 5: 'Cliente final', 6: 'A mano si hace falta', 7: 'Del Dashboard Reporte de Ventas ME',
  8: 'Algunos productos pueden no tenerlo', 10: 'Código Worknet: queda aprendido para el próximo pedido del cliente', 12: 'Entero mayor a 0', 13: 'Decimal con coma (ej.: 24,85)', 11: '77 (Vista Flores) o 15 (Junín)', 14: 'A mano por ahora', 15: 'Cajas ÷ cajas por pallet (6 bot. = 140, 12 bot. = 70)',
  16: 'A mano', 17: 'A mano', 18: 'FCA, FOB…', 19: 'De la OC o regla 6 → 140 / 12 → 70', 20: 'Se puede agregar si hace falta',
};

export function CsvDraftPreview({ orderId, editable = false }: { orderId: string; editable?: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['csv-preview', orderId], queryFn: () => api<Draft>(`/orders/${orderId}/csv-draft?preview=1`), retry: false, refetchInterval: 15000 });
  const [editando, setEditando] = useState<{ fila: number; col: number; valor: string } | null>(null);
  const guardar = useMutation({
    mutationFn: (x: { fila: number; columna: number; valor: string | null }) => api<{ ok: boolean; aviso?: string | null }>(`/expo/ordenes/${orderId}/borrador`, { method: 'PUT', body: JSON.stringify(x) }),
    onSuccess: () => { setEditando(null); for (const k of [['csv-preview', orderId], ['vista', orderId], ['pasos', orderId], ['expo-ordenes-datos']]) qc.invalidateQueries({ queryKey: k }); },
  });
  const d = q.data, worknet = d?.format === 'worknet-22';
  const maestro = useQuery({ queryKey: ['price-lists'], queryFn: () => api<{ client_name: string; primary_list_code: string | null; secondary_list_code: string | null; enabled: number }[]>('/price-lists'), staleTime: 600000, enabled: !!editable });
  const listas = (() => {
    const m = new Map<string, Set<string>>();
    for (const r of maestro.data ?? []) if (r.enabled !== 0) for (const c of [r.primary_list_code, r.secondary_list_code]) if (c?.trim()) m.set(c.trim(), (m.get(c.trim()) ?? new Set()).add(r.client_name));
    return [...m.entries()].map(([codigo, n]) => ({ codigo, clientes: [...n].slice(0, 3).join(', ') + (n.size > 3 ? ` y ${n.size - 3} más` : '') }))
      .sort((a, b) => a.codigo.localeCompare(b.codigo, 'es', { numeric: true }));
  })();
  const puedeEditar = editable && worknet;
  const sinCliente = worknet && !!d?.client && !d.client.code;
  // Lo que no depende del cliente (p. ej. la fecha de carga o un código) se sigue mostrando.
  const DEL_CLIENTE = /Cod\. Cliente|Destino|Condici|Lista de Precio|Deposito|Pallet|Contenedor|Incoterm|Desc\./i;
  const restoErrores = [...new Set((d?.errors ?? []).filter((e) => !DEL_CLIENTE.test(e)).map((e) => e.replace(/^L[ií]nea \d+: /, '')))];
  const confirmar = () => {
    if (!editando) return;
    const v = editando.valor.trim();
    if (DE_LA_LINEA.has(editando.col) && v === '') { setEditando(null); return; } // estos datos no vuelven a "calculado"
    guardar.mutate({ fila: DE_LA_OC.has(editando.col) ? -1 : editando.fila, columna: editando.col, valor: v === '' ? null : v });
  };
  const celda = (value: string, i: number, j: number) => {
    const origen = d?.origins?.[i]?.[j];
    const activa = editando && editando.col === j && (editando.fila === i || (DE_LA_OC.has(j) && editando.fila === i));
    if (activa) {
      const props = { autoFocus: true, className: 'w-full min-w-[90px] rounded border border-teal-500 bg-white px-1.5 py-1 text-sm text-slate-900', disabled: guardar.isPending,
        onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter') confirmar(); if (e.key === 'Escape') setEditando(null); } };
      if (j === 11) return <select {...props} value={editando.valor} onChange={(e) => guardar.mutate({ fila: i, columna: 11, valor: e.target.value || null })}><option value="">(calculado)</option><option value="77">77 · Vista Flores</option><option value="15">15 · Junín</option></select>;
      // Lista de precios: se elige de las listas cargadas en el maestro (con los clientes que la usan).
      if (j === 7) return <select {...props} value={editando.valor} onChange={(e) => guardar.mutate({ fila: -1, columna: 7, valor: e.target.value || null })}><option value="">(calculada)</option>{editando.valor && !listas.some((x) => x.codigo === editando.valor) && <option value={editando.valor}>{editando.valor}</option>}{listas.map((x) => <option key={x.codigo} value={x.codigo}>{x.codigo} · {x.clientes}</option>)}</select>;
      if (j === 18) return <select {...props} value={editando.valor} onChange={(e) => guardar.mutate({ fila: -1, columna: 18, valor: e.target.value || null })}><option value="">(calculado)</option>{INCOTERMS.map((x) => <option key={x} value={x}>{x}</option>)}</select>;
      return <><input {...props} value={editando.valor} onChange={(e) => setEditando({ ...editando, valor: e.target.value })} onBlur={confirmar} /></>;
    }
    const editableCelda = puedeEditar;
    return <button type="button" disabled={!editableCelda} onClick={() => setEditando({ fila: i, col: j, valor: value })}
      title={[origen ? nombresOrigen[origen] ?? origen : '', AYUDA[j], editableCelda ? (DE_LA_OC.has(j) ? 'Clic para corregir (toda la OC)' : 'Clic para corregir esta línea') : ''].filter(Boolean).join(' · ')}
      className={`block w-full text-left ${editableCelda ? 'cursor-text hover:underline hover:decoration-dotted' : 'cursor-default'}`}>
      {value || (origen === 'pendiente' || !worknet ? 'Pendiente' : '')}</button>;
  };
  return <section className="panel overflow-hidden">
    <div className="flex flex-wrap items-start justify-between gap-3 border-b p-5">
      <div><h2 className="text-lg font-bold">Borrador CSV Worknet · revisión humana</h2>
        <p className="mt-1 text-sm text-slate-600">{worknet ? 'Datos de la OC, códigos y precios del histórico de pedidos (allocations), lista del Dashboard y datos fijos de cada cliente. ' : ''}{puedeEditar ? 'Se puede corregir cualquier celda con un clic; vacía vuelve al valor calculado. Las naranjas son sugerencias (lo último que usó el cliente): revisalas.' : ''}</p></div>
      {d && <a href={`/api/orders/${orderId}/csv-draft`} className="btn-secondary"><Download size={16} /> Descargar borrador</a>}
    </div>
    {q.isLoading ? <p className="p-5 text-sm text-slate-500">Preparando el borrador…</p> : q.isError ? <p className="p-5 text-sm text-amber-800">Todavía no hay líneas extraídas.</p> : d && <>
      <div className="bg-amber-50 px-5 py-3 text-sm text-amber-900">{d.officialMapping ? 'Columnas según mapeo validado.' : worknet ? 'Formato Worknet de 21 columnas (el de los CSV hechos a mano). El CSV definitivo exige aprobación y una prueba de importación registrada.' : 'Formato preliminar.'} Nunca importar este borrador al ERP.</div>
      {worknet && d.client && <div className="border-b px-5 py-3 text-sm"><span className="font-semibold">Cliente Worknet: </span>{d.client.code ? <strong>{d.client.code}</strong> : <span className="text-amber-800">sin resolver</span>} · <span className="text-slate-600">{d.client.reason}</span>{d.client.candidates.length > 1 && <span className="text-amber-800"> · candidatos: {d.client.candidates.join(', ')}</span>}</div>}
      {worknet && <div className="flex flex-wrap gap-3 border-b px-5 py-2 text-xs text-slate-600">{Object.entries(nombresOrigen).map(([k, v]) => <span key={k} className={`rounded px-2 py-0.5 ${celdaOrigen(k) || 'border'}`}>{v}</span>)}</div>}
      <div className="max-h-[480px] overflow-auto"><table className="w-full min-w-max border-collapse">
        <thead className="sticky top-0 bg-slate-50"><tr>{d.columns.map((c, i) => <th className="th whitespace-nowrap" key={i} title={AYUDA[i]}>{c || '(nombre corto)'}</th>)}</tr></thead>
        <tbody>{d.rows.map((line, i) => <tr key={i} className="hover:bg-teal-50">{line.map((value, j) => <td key={j} className={`td whitespace-nowrap ${worknet ? celdaOrigen(d.origins?.[i]?.[j]) : !value ? 'bg-amber-50 text-amber-700' : ''}`}>{celda(value, i, j)}</td>)}</tr>)}</tbody>
      </table></div>
      {guardar.isError && <p className="border-t px-5 py-2 text-sm text-red-700">{String((guardar.error as Error)?.message ?? guardar.error)}</p>}
      {guardar.data?.aviso && <p className="border-t px-5 py-2 text-sm text-amber-800">{guardar.data.aviso}</p>}
      {/* Sin cliente, casi todo sale "pendiente": un solo aviso claro en vez de una lista larga. */}
      {sinCliente && <div className="border-t bg-amber-50 px-5 py-3 text-sm text-amber-900"><div className="font-semibold">Falta saber de qué cliente es esta OC</div>
        Elegilo arriba, en "Qué tenés que hacer ahora". Con el cliente se completan solos destino, condición, lista de precios, depósito, contenedor, pallets e incoterm.{restoErrores.length > 0 && <> Además: {restoErrores.join(' · ')}.</>}</div>}
      {!sinCliente && !!d.errors?.length && <div className="border-t px-5 py-3 text-sm text-red-800"><div className="font-semibold">Falta completar o corregir</div><ul className="list-inside list-disc">{d.errors.slice(0, 20).map((v, i) => <li key={i}>{v}</li>)}</ul></div>}
    </>}
  </section>;
}
