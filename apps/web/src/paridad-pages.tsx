import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, BarChart3, CheckCircle2, Circle, Clock3, FileCheck2, Inbox, Layers, LoaderCircle, PiggyBank, TrendingUp, XCircle } from 'lucide-react';
import { api } from './api';
import { Empty, Loading, Notice, PageHeader } from './components';
import { EditorDrawer } from './editor-drawer';
import { Etiqueta, ImportarCorreo } from './expo-panels';
import { useEsAdmin } from './rol';

const usd = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `US$ ${Math.round(n).toLocaleString('es-AR')}`);
const fecha = (s: string | null | undefined) => (s ? new Date(String(s).includes('T') || String(s).endsWith('Z') ? s : String(s).replace(' ', 'T') + 'Z').toLocaleString('es-AR') : '—');

// ───────────────────────── Resumen (se agrega al Panel)
type Resumen = {
  kpis: { recibidas: number; hoy: number; procesadas: number; enRevision: number; bloqueadas: number; csvGenerados: number; fichasAbiertas: number; horasLiberadas: number | null; ahorroUsd: number | null; ahorroConfigurado: boolean };
  porMercado: { mercado: string; oc: number; valor: number }[];
  cuelloDeBotella: { ocBloqueadas: number; valorInmovilizado: number; sinPrecio: number };
  actividad: { cuando: string; texto: string; actor: string; recurso: string; id: string }[];
};
export function ResumenOperativo() {
  const q = useQuery({ queryKey: ['expo-resumen'], queryFn: () => api<Resumen>('/expo/resumen'), refetchInterval: 30000 });
  if (q.isError) return <div className="mb-6"><Notice kind="error">{String(q.error)}</Notice></div>;
  if (!q.data) return null;
  const { kpis: k, porMercado, cuelloDeBotella: cb, actividad } = q.data;
  const max = Math.max(1, ...porMercado.map((m) => m.oc));
  return <div className="mb-6 space-y-4">
    <div className="grid gap-3 sm:grid-cols-3">
      <div className="panel p-5"><p className="text-xs font-medium text-slate-500">Fichas abiertas</p><p className="mt-2 text-3xl font-bold">{k.fichasAbiertas}</p><p className="text-xs text-slate-500"><Link to="/fichas" className="text-brand-600">Ver tablero de fichas</Link></p></div>
      <div className="panel p-5"><p className="text-xs font-medium text-slate-500">Horas liberadas</p><p className="mt-2 text-3xl font-bold">{k.horasLiberadas ?? '—'}</p><p className="text-xs text-slate-500">{k.ahorroConfigurado ? 'según supuestos cargados' : <Link to="/ahorro" className="text-brand-600">Cargar supuestos de ahorro</Link>}</p></div>
      <div className="panel p-5"><p className="text-xs font-medium text-slate-500">Ahorro estimado</p><p className="mt-2 text-3xl font-bold">{usd(k.ahorroUsd)}</p><p className="text-xs text-slate-500"><Link to="/impacto" className="text-brand-600">Simular impacto financiero</Link></p></div>
    </div>
    <div className="grid gap-4 lg:grid-cols-3">
      <section className="panel p-5">
        <h2 className="mb-3 flex items-center gap-2 font-bold"><BarChart3 size={18} /> OC por mercado</h2>
        {porMercado.length ? <ul className="space-y-2 text-sm">{porMercado.map((m) => <li key={m.mercado}>
          <div className="flex justify-between"><span>{m.mercado}</span><span className="text-slate-500">{m.oc} OC · {usd(m.valor)}</span></div>
          <div className="mt-1 h-2 rounded bg-slate-100"><div className="h-2 rounded bg-brand-600" style={{ width: `${(100 * m.oc) / max}%` }} /></div></li>)}</ul> : <p className="text-sm text-slate-500">Todavía no hay OC.</p>}
      </section>
      <section className="panel p-5">
        <h2 className="mb-3 flex items-center gap-2 font-bold"><AlertTriangle size={18} /> Cuello de botella</h2>
        <p className="text-3xl font-bold text-red-700">{usd(cb.valorInmovilizado)}</p>
        <p className="mt-1 text-sm text-slate-600">en {cb.ocBloqueadas} OC bloqueadas (fichas sin confirmar o datos faltantes){cb.sinPrecio ? ` · ${cb.sinPrecio} sin precio, no suman` : ''}.</p>
        <div className="mt-3 flex flex-wrap gap-2"><Link className="btn-secondary" to="/ordenes?estado=blocked">Ver bloqueadas</Link><Link className="btn-secondary" to="/fichas">Ver fichas</Link></div>
      </section>
      <section className="panel p-5">
        <h2 className="mb-3 font-bold">Qué está pasando</h2>
        {actividad.length ? <ul className="space-y-2 text-sm">{actividad.slice(0, 7).map((a, i) => <li key={i} className="flex justify-between gap-2"><span className="truncate">{a.texto}</span><span className="whitespace-nowrap text-xs text-slate-500">{fecha(a.cuando)}</span></li>)}</ul> : <p className="text-sm text-slate-500">Sin actividad registrada.</p>}
        <Link to="/auditoria" className="mt-3 inline-block text-sm font-semibold text-brand-600">Ver auditoría completa</Link>
      </section>
    </div>
  </div>;
}

// ───────────────────────── Datos extra de la bandeja (formato, mercado, valor)
type DatoOrden = { id: string; formato: string; valor: number | null; moneda: string | null; mercado: string; lineas: number };
export function useDatosOrdenes() {
  const q = useQuery({ queryKey: ['expo-ordenes-datos'], queryFn: () => api<DatoOrden[]>('/expo/ordenes-datos'), refetchInterval: 30000 });
  return useMemo(() => new Map((q.data ?? []).map((d) => [d.id, d])), [q.data]);
}
export function CeldaOrden({ id, campo }: { id: string; campo: 'formato' | 'mercado' | 'valor' }) {
  const m = useDatosOrdenes();
  const d = m.get(id);
  if (!d) return <span className="text-slate-400">—</span>;
  if (campo === 'valor') return <span>{d.valor === null ? <span className="text-slate-400">sin precio</span> : `${d.moneda ?? ''} ${d.valor.toLocaleString('es-AR')}`}</span>;
  return <span>{d[campo]}</span>;
}

// ───────────────────────── Pasos del agente (detalle de la OC)
type Paso = { paso: string; estado: 'hecho' | 'en_curso' | 'pendiente' | 'error'; detalle: string; cuando?: string | null };
export function PasosAgente({ orderId }: { orderId: string }) {
  const q = useQuery({ queryKey: ['pasos', orderId], queryFn: () => api<{ pasos: Paso[] }>(`/expo/ordenes/${orderId}/pasos`), refetchInterval: 15000 });
  if (!q.data) return null;
  const icono = (e: Paso['estado']) => e === 'hecho' ? <CheckCircle2 size={18} className="text-emerald-600" /> : e === 'error' ? <XCircle size={18} className="text-red-600" /> : e === 'en_curso' ? <LoaderCircle size={18} className="text-amber-600" /> : <Circle size={18} className="text-slate-300" />;
  return <section className="panel p-5">
    <h2 className="mb-4 font-bold">Pasos del agente</h2>
    <ol className="space-y-3">{q.data.pasos.map((p, i) => <li key={i} className="flex gap-3 text-sm">
      <div className="mt-0.5">{icono(p.estado)}</div>
      <div className="min-w-0"><div className="font-semibold">{p.paso}</div><div className="text-slate-600">{p.detalle}</div>{p.cuando && <div className="text-xs text-slate-400">{fecha(p.cuando)}</div>}</div>
    </li>)}</ol>
  </section>;
}

// ───────────────────────── Fichas técnicas
type Ficha = { id: string; sku: string; client_code: string | null; product_name: string | null; nombre_loyal?: string | null; stage: string; loyal_state?: string | null; owner: string | null; stage_since: string; dias_en_etapa: number; fuera_sla: boolean; oc_afectadas: number };
const nombreEtapa: Record<string, string> = { back_office: 'Back office', diseno: 'Diseño y Desarrollo', legales: 'Legales', insumos: 'Insumos', aprobacion: 'Aprobación', completa: 'Completa' };
const haceCuanto = (s: string | null | undefined) => {
  if (!s) return 'nunca';
  const min = Math.max(0, Math.round((Date.now() - new Date(String(s).includes('T') || String(s).endsWith('Z') ? s : String(s).replace(' ', 'T') + 'Z').getTime()) / 60000));
  return min < 1 ? 'recién' : min < 60 ? `hace ${min} min` : min < 1440 ? `hace ${Math.floor(min / 60)} h ${min % 60} min` : `hace ${Math.floor(min / 1440)} d`;
};

/** Botón "Actualizar estados desde Loyal" + cuándo fue la última consulta y cuándo es la próxima. Solo lee Loyal. */
/** Consulta Loyal (sin IA: solo búsquedas de lectura) y actualiza el estado de todas las OC abiertas y fichas. */
export function ActualizarLoyal({ info: infoProp }: { info?: { configurado: boolean; ultimaRevision: string | null; proximaRevision: string } }) {
  const qc = useQueryClient();
  const propia = useQuery({ queryKey: ['fichas-loyal-estado'], queryFn: () => api<{ loyal?: { configurado: boolean; ultimaRevision: string | null; proximaRevision: string } }>('/expo/fichas'), enabled: !infoProp });
  const info = infoProp ?? propia.data?.loyal;
  const m = useMutation({
    mutationFn: () => api<{ checked: number; desbloqueadas: string[]; bloqueadas: string[]; fichasCumplidas: string[]; consultadas: number; configured: boolean }>('/expo/loyal/actualizar', { method: 'POST' }),
    onSettled: () => { for (const k of ['fichas', 'fichas-loyal-estado', 'orders', 'expo-ordenes-datos', 'expo-resumen', 'vista', 'csv-del-dia']) qc.invalidateQueries({ queryKey: [k] }); },
  });
  if (info && !info.configurado) return <span className="text-sm text-slate-500">Loyal no está conectado</span>;
  const r = m.data;
  return <div className="flex flex-col items-end gap-1 text-right">
    <button type="button" className="btn-primary inline-flex items-center gap-2" disabled={m.isPending} onClick={() => m.mutate()}>
      {m.isPending ? <><LoaderCircle size={16} className="animate-spin" />Consultando Loyal…</> : 'Actualizar estados'}</button>
    <span className="text-xs text-slate-500">Última consulta: {haceCuanto(info?.ultimaRevision)} · se revisa sola cada 30 min (lun a vie, 8 a 19 h)</span>
    {m.isError && <span className="text-sm text-red-700">{(m.error as Error).message}</span>}
    {r && <span className="max-w-md text-sm text-emerald-700">
      {r.fichasCumplidas.length || r.desbloqueadas.length
        ? [r.fichasCumplidas.length ? `${r.fichasCumplidas.length} ficha${r.fichasCumplidas.length > 1 ? 's' : ''} pasaron a Cumplida (${r.fichasCumplidas.slice(0, 5).join(', ')})` : '', r.desbloqueadas.length ? `OC desbloqueadas: ${r.desbloqueadas.join(', ')}` : ''].filter(Boolean).join(' · ')
        : `Sin cambios: se consultaron ${r.consultadas} fichas en Loyal.`}</span>}
  </div>;
}

/** Catálogo de fichas de producto leído de Loyal (de noche). Un administrador puede recorrerlo ahora. */
function CatalogoLoyal() {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<{ actor: { role: string } }>('/me'), retry: false, staleTime: 60000 });
  const cat = useQuery({ queryKey: ['catalogo-loyal'], queryFn: () => api<{ total: number; cumplidas: number; clientes: number; ultimaCorrida: { inicio: string; fin: string | null; paginas: number; fichas: number; error: string | null } | null }>('/expo/loyal/catalogo'), retry: false });
  const [progreso, setProgreso] = useState<string | null>(null), [error, setError] = useState('');
  const recorrer = async () => {
    setError('');
    try {
      // Por tramos: cada llamada lee unas páginas; se repite hasta terminar (máx. ~40 vueltas).
      for (let i = 0; i < 40; i++) {
        const r = await api<{ ok: boolean; terminado: boolean; motivo?: string; corrida: { paginas: number; fichas: number } }>('/expo/loyal/catalogo/actualizar', { method: 'POST' });
        if (!r.ok) throw new Error(r.motivo || 'Loyal no respondió');
        setProgreso(`Leyendo Loyal… ${r.corrida.paginas} páginas, ${r.corrida.fichas} fichas de producto`);
        if (r.terminado) break;
      }
    } catch (e) { setError((e as Error).message); }
    setProgreso(null);
    qc.invalidateQueries({ queryKey: ['catalogo-loyal'] });
  };
  if (!cat.data) return null;
  const u = cat.data.ultimaCorrida;
  return <div className="panel mb-4 flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
    <div><span className="font-semibold">Catálogo de Loyal:</span> {cat.data.total ? `${cat.data.total.toLocaleString('es-AR')} fichas de producto de ${cat.data.clientes} clientes (${cat.data.cumplidas.toLocaleString('es-AR')} Cumplida)` : 'todavía sin leer'}
      <span className="text-slate-500"> · {u?.fin ? `actualizado ${haceCuanto(u.fin)}` : u ? 'lectura en curso' : 'se lee cada noche'}. Se usa para reconocer los productos de las OC.</span>
      {u?.error && <span className="text-red-700"> Último error: {u.error}</span>}</div>
    {me.data?.actor.role === 'admin' && <button type="button" className="rounded-lg border px-3 py-2 font-semibold hover:bg-slate-50 disabled:opacity-60" disabled={!!progreso} onClick={recorrer}>{progreso ?? 'Leer catálogo ahora'}</button>}
    {error && <span className="w-full text-red-700">{error}</span>}
  </div>;
}

export function Fichas() {
  const q = useQuery({ queryKey: ['fichas'], queryFn: () => api<{ kpis: { abiertas: number; fueraSla: number | null; slaDias: number | null; completas: number; ocAfectadas: number }; etapas: string[]; fichas: Ficha[]; loyal?: { configurado: boolean; ultimaRevision: string | null; proximaRevision: string } }>('/expo/fichas'), refetchInterval: 30000 });
  const [abierta, setAbierta] = useState<string | null>(null);
  return <>
    <PageHeader title="Fichas técnicas" subtitle="Seguimiento interno de las fichas que frenan OC. Loyal sigue siendo la fuente oficial del estado de cada ficha." action={<ActualizarLoyal info={q.data?.loyal} />} />
    <CatalogoLoyal />
    {q.isLoading ? <Loading /> : q.isError ? <Notice kind="error">{String(q.error)}</Notice> : q.data && <>
      <div className="mb-5 grid gap-3 sm:grid-cols-4">
        {[['Abiertas', q.data.kpis.abiertas], ['Fuera de SLA', q.data.kpis.fueraSla ?? '—'], ['OC afectadas', q.data.kpis.ocAfectadas], ['Completas', q.data.kpis.completas]].map(([k, v]) => <div key={String(k)} className="panel p-4"><p className="text-xs text-slate-500">{k}</p><p className="mt-1 text-2xl font-bold">{v}</p></div>)}
      </div>
      {q.data.kpis.slaDias === null && <div className="mb-4"><Notice>Sin SLA cargado: no se marcan fichas atrasadas. Un administrador lo define en <Link className="font-semibold" to="/ahorro">Ahorro → Supuestos</Link>.</Notice></div>}
      {q.data.fichas.length === 0 ? <div className="panel"><Empty message="No hay fichas pendientes: todas las líneas de OC abiertas tienen ficha aprobada." /></div> :
        <div className="grid gap-3 overflow-x-auto md:grid-cols-3 xl:grid-cols-6">{q.data.etapas.map((e) => {
          const items = q.data.fichas.filter((f) => f.stage === e);
          return <div key={e} className="min-w-[200px] rounded-xl bg-slate-100 p-3">
            <div className="mb-2 flex justify-between text-xs font-bold uppercase tracking-wide text-slate-600"><span>{nombreEtapa[e]}</span><span>{items.length}</span></div>
            <div className="space-y-2">{items.map((f) => <button key={f.id} onClick={() => setAbierta(f.id)} className="w-full rounded-lg border bg-white p-3 text-left text-sm shadow-sm hover:border-brand-500">
              <div className="font-semibold">{f.sku}</div>
              <div className="truncate text-xs text-slate-600" title={f.nombre_loyal || f.product_name || undefined}>{f.nombre_loyal || f.product_name || 'Sin descripción'}</div>{f.loyal_state && <div className={`mt-1 text-xs font-semibold ${f.loyal_state === 'Cumplida' ? 'text-emerald-700' : 'text-amber-700'}`}>Loyal: {f.loyal_state}</div>}
              <div className="mt-2 flex items-center justify-between text-xs"><span className={f.fuera_sla ? 'font-semibold text-red-700' : 'text-slate-500'}><Clock3 size={12} className="mr-1 inline" />{f.dias_en_etapa} d</span>{f.oc_afectadas > 0 && <span className="text-amber-800">{f.oc_afectadas} OC</span>}</div>
            </button>)}</div>
          </div>;
        })}</div>}
    </>}
    {abierta && <DetalleFicha id={abierta} onClose={() => setAbierta(null)} />}
  </>;
}

function DetalleFicha({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['ficha', id], queryFn: () => api<{ ficha: Ficha & { notes: string | null }; eventos: { kind: string; from_stage: string | null; to_stage: string | null; detail: string | null; actor: string; created_at: string }[]; ordenes: { id: string; order_number: string | null; client: string | null; status: string; technical_status: string }[]; catalogo: Record<string, string | null> | null }>(`/expo/fichas/${id}`) });
  const [pedido, setPedido] = useState(''), [nota, setNota] = useState(''), [responsable, setResponsable] = useState<string | null>(null);
  const refrescar = () => { qc.invalidateQueries({ queryKey: ['ficha', id] }); qc.invalidateQueries({ queryKey: ['fichas'] }); };
  const accion = useMutation({ mutationFn: ({ path, body }: { path: string; body: unknown }) => api(`/expo/fichas/${id}/${path}`, { method: 'POST', body: JSON.stringify(body) }), onSuccess: () => { setPedido(''); setNota(''); setResponsable(null); refrescar(); } });
  const f = q.data?.ficha;
  return <EditorDrawer title={f ? `Ficha ${f.sku}` : 'Ficha'} subtitle={f?.nombre_loyal ?? f?.product_name ?? undefined} onClose={onClose} busy={accion.isPending} wide>
    {!q.data ? <Loading /> : <div className="space-y-5 text-sm">
      <div className="flex flex-wrap gap-1">{['back_office', 'diseno', 'legales', 'insumos', 'aprobacion', 'completa'].map((e) =>
        <button key={e} disabled={accion.isPending || f!.stage === e} onClick={() => accion.mutate({ path: 'etapa', body: { etapa: e, nota: nota || undefined } })}
          className={`rounded-full px-3 py-1 text-xs font-semibold ${f!.stage === e ? 'bg-brand-600 text-white' : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`}>{nombreEtapa[e]}</button>)}</div>
      <p className="text-slate-600">En <strong>{nombreEtapa[f!.stage]}</strong> hace {f!.dias_en_etapa} días · Responsable: <strong>{f!.owner || 'sin asignar'}</strong>{f!.client_code ? ` · Cliente: ${f!.client_code}` : ''}</p>
      {q.data.catalogo && <div className="rounded-lg border p-3"><div className="mb-2 font-semibold">Datos del maestro de productos</div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">{Object.entries({ Descripción: q.data.catalogo.description, Presentación: q.data.catalogo.presentation, 'Unid./caja': q.data.catalogo.units_per_box, Cosecha: q.data.catalogo.vintage, 'EAN unidad': q.data.catalogo.barcode_unit, 'EAN caja': q.data.catalogo.barcode_box, Cliente: q.data.catalogo.client_name, Destino: q.data.catalogo.destination_country, Versión: q.data.catalogo.version_label }).map(([k, v]) => <div key={k} className="contents"><dt className="text-slate-500">{k}</dt><dd>{v || '—'}</dd></div>)}</dl></div>}
      <div className="rounded-lg border p-3"><div className="mb-2 font-semibold">Pedir a Diseño y Desarrollo</div>
        <p className="mb-2 text-xs text-slate-500">Queda registrado en el historial para que el área lo tome. No se envía ningún correo.</p>
        <textarea className="field min-h-20" value={pedido} onChange={(e) => setPedido(e.target.value)} placeholder="Ej.: etiquetas frente y contra para cosecha 2025" />
        <button className="btn-primary mt-2" disabled={accion.isPending || pedido.trim().length < 3} onClick={() => accion.mutate({ path: 'pedido-diseno', body: { detalle: pedido } })}>Registrar pedido</button></div>
      <div className="rounded-lg border p-3"><div className="mb-2 font-semibold">Nota o responsable</div>
        <input className="field mb-2" value={responsable ?? f!.owner ?? ''} onChange={(e) => setResponsable(e.target.value)} placeholder="Responsable (área o persona)" />
        <textarea className="field min-h-16" value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Nota (también se adjunta si cambiás de etapa)" />
        <button className="btn-secondary mt-2" disabled={accion.isPending || (!nota.trim() && responsable === null)} onClick={() => accion.mutate({ path: 'nota', body: { nota: nota || undefined, responsable: responsable ?? undefined } })}>Guardar</button></div>
      {accion.isError && <Notice kind="error">{String(accion.error)}</Notice>}
      <div><div className="mb-2 font-semibold">OC con este producto</div>
        {q.data.ordenes.length ? <ul className="divide-y rounded-lg border">{q.data.ordenes.map((o) => <li key={o.id} className="flex justify-between p-2"><Link className="font-semibold text-brand-600" to={`/ordenes/${o.id}`}>{o.order_number || 'Sin número'}</Link><span className="text-xs text-slate-500">{o.client || ''} · ficha {o.technical_status}</span></li>)}</ul> : <p className="text-slate-500">Ninguna.</p>}</div>
      <div><div className="mb-2 font-semibold">Historial</div>
        <ul className="space-y-2">{q.data.eventos.map((e, i) => <li key={i} className="border-l-2 border-slate-200 pl-3">
          <div className="text-xs text-slate-500">{fecha(e.created_at)} · {e.actor}</div>
          <div>{e.kind === 'creada' ? 'Ficha creada' : e.kind === 'pedido_diseno' ? 'Pedido a Diseño' : e.kind === 'etapa' ? `${nombreEtapa[e.from_stage ?? ''] ?? e.from_stage} → ${nombreEtapa[e.to_stage ?? ''] ?? e.to_stage}` : 'Nota'}{e.detail ? `: ${e.detail}` : ''}</div></li>)}</ul></div>
    </div>}
  </EditorDrawer>;
}

// ───────────────────────── Rutinas
type Rutina = { id: string; nombre: string; agente: string; frecuencia: string; ultima: string | null; proxima: string | null; estado: string; detalle: string; error: string | null };
export function Rutinas() {
  const q = useQuery({ queryKey: ['rutinas'], queryFn: () => api<Rutina[]>('/expo/rutinas'), refetchInterval: 30000 });
  const tono: Record<string, string> = { ok: 'conectado', sin_corridas: 'configurado', pendiente: 'pendiente', revisar: 'atrasado', error: 'error' };
  return <>
    <PageHeader title="Automatizaciones" subtitle="Rutinas que corren solas, con su última y próxima ejecución reales" />
    {q.isLoading ? <Loading /> : q.isError ? <Notice kind="error">{String(q.error)}</Notice> :
      <div className="panel overflow-x-auto"><table className="w-full"><thead className="bg-slate-50"><tr>{['Rutina', 'Frecuencia', 'Última', 'Próxima', 'Estado'].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
        <tbody>{q.data!.map((r) => <tr key={r.id}><td className="td"><div className="font-semibold">{r.nombre}</div><div className="text-xs text-slate-500">{r.detalle}</div>{r.error && <div className="text-xs text-red-700">{r.error}</div>}</td>
          <td className="td">{r.frecuencia}</td><td className="td text-xs">{fecha(r.ultima)}</td><td className="td text-xs">{fecha(r.proxima)}</td><td className="td"><Etiqueta valor={tono[r.estado] ?? r.estado} /></td></tr>)}</tbody></table></div>}
    <p className="mt-3 text-xs text-slate-500">Las rutinas se definen en el código y en Cloudflare (cron cada minuto y cola de documentos). Ninguna envía correos ni escribe en Worknet o Loyal.</p>
  </>;
}

// ───────────────────────── Ahorro y supuestos
type Ajuste = { key: string; label: string; min: number; max: number; value: number | null };
type Ahorro = { configurado: boolean; supuestos: { minutosPorOc: number | null; valorHoraUsd: number | null }; ocProcesadas: number; horasLiberadas: number | null; ahorroUsd: number | null; porMes: { mes: string; oc: number; horas: number | null }[]; nota: string };
export function AhorroPage() {
  const qc = useQueryClient();
  const esAdmin = useEsAdmin();
  const a = useQuery({ queryKey: ['ahorro'], queryFn: () => api<Ahorro>('/expo/ahorro') });
  const aj = useQuery({ queryKey: ['ajustes'], queryFn: () => api<Ajuste[]>('/expo/ajustes') });
  const [editando, setEditando] = useState<Ajuste | null>(null), [valor, setValor] = useState('');
  const guardar = useMutation({ mutationFn: () => api(`/expo/ajustes/${editando!.key}`, { method: 'PUT', body: JSON.stringify({ value: Number(valor) }) }), onSuccess: () => { setEditando(null); for (const k of ['ahorro', 'ajustes', 'expo-resumen', 'fichas']) qc.invalidateQueries({ queryKey: [k] }); } });
  const d = a.data;
  return <>
    <PageHeader title="Ahorro" subtitle="Horas de trabajo manual que la plataforma libera, con supuestos explícitos" />
    {a.isError ? <Notice kind="error">{String(a.error)}</Notice> : !d ? <Loading /> : <>
      {!d.configurado && <div className="mb-4"><Notice>Para calcular el ahorro, un administrador tiene que cargar los minutos de trabajo manual por OC y el valor hora. No se usan valores inventados.</Notice></div>}
      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        <div className="panel p-5"><p className="text-xs text-slate-500">OC procesadas por la plataforma</p><p className="mt-2 text-3xl font-bold">{d.ocProcesadas}</p></div>
        <div className="panel p-5"><p className="text-xs text-slate-500">Horas liberadas</p><p className="mt-2 text-3xl font-bold">{d.horasLiberadas ?? '—'}</p></div>
        <div className="panel p-5"><p className="text-xs text-slate-500">Ahorro estimado</p><p className="mt-2 text-3xl font-bold">{usd(d.ahorroUsd)}</p><p className="text-xs text-slate-500">Proyección anual al ritmo actual: {d.ahorroUsd !== null && d.porMes.length ? usd((d.ahorroUsd / d.porMes.length) * 12) : '—'}</p></div>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="panel p-5"><h2 className="mb-3 font-bold">Por mes</h2>
          {d.porMes.length ? <table className="w-full text-sm"><thead><tr><th className="th">Mes</th><th className="th">OC</th><th className="th">Horas</th></tr></thead><tbody>{d.porMes.map((m) => <tr key={m.mes}><td className="td">{m.mes}</td><td className="td">{m.oc}</td><td className="td">{m.horas ?? '—'}</td></tr>)}</tbody></table> : <p className="text-sm text-slate-500">Todavía no hay OC procesadas.</p>}</section>
        <section className="panel p-5"><h2 className="mb-3 font-bold">Supuestos (administradores)</h2>
          <ul className="divide-y text-sm">{(aj.data ?? []).map((x) => <li key={x.key} className="flex items-center justify-between py-2"><span>{x.label}: <strong>{x.value ?? 'sin cargar'}</strong></span>{esAdmin && <button className="font-semibold text-brand-600" onClick={() => { setEditando(x); setValor(x.value === null ? '' : String(x.value)); }}>Editar</button>}</li>)}</ul>
          <p className="mt-3 text-xs text-slate-500">{d.nota}</p></section>
      </div>
    </>}
    {editando && <EditorDrawer title={editando.label} subtitle={`Entre ${editando.min} y ${editando.max}. Queda en Auditoría.`} onClose={() => setEditando(null)} busy={guardar.isPending}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); guardar.mutate(); }}>
        <input className="field" type="number" step="any" min={editando.min} max={editando.max} value={valor} onChange={(e) => setValor(e.target.value)} />
        {guardar.isError && <Notice kind="error">{String(guardar.error)}</Notice>}
        <button className="btn-primary" disabled={guardar.isPending || valor === ''}>Guardar</button>
      </form>
    </EditorDrawer>}
  </>;
}

// ───────────────────────── Impacto financiero (simulador)
export function ImpactoPage() {
  const datos = useQuery({ queryKey: ['expo-ordenes-datos'], queryFn: () => api<DatoOrden[]>('/expo/ordenes-datos') });
  const conValor = (datos.data ?? []).filter((d) => d.valor !== null && d.moneda === 'USD');
  const ticketReal = conValor.length ? Math.round(conValor.reduce((s, d) => s + (d.valor ?? 0), 0) / conValor.length) : null;
  const [ocDia, setOcDia] = useState(5), [ticket, setTicket] = useState<number | ''>(''), [dias, setDias] = useState(3), [tasa, setTasa] = useState(10);
  const t = ticket === '' ? ticketReal ?? 0 : ticket;
  const capital = ocDia * t * dias, costo = (capital * tasa) / 100;
  const control = (label: string, v: number, set: (n: number) => void, min: number, max: number, step: number, suf = '') => <label className="block text-sm"><span className="label">{label}: {v.toLocaleString('es-AR')}{suf}</span><input type="range" className="w-full" min={min} max={max} step={step} value={v} onChange={(e) => set(Number(e.target.value))} /></label>;
  return <>
    <PageHeader title="Impacto financiero" subtitle="Simulador: capital de trabajo que se libera al acortar el tiempo entre que llega la OC y se carga" />
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="panel space-y-4 p-5">
        {control('OC por día', ocDia, setOcDia, 1, 60, 1)}
        <label className="block text-sm"><span className="label">Ticket promedio por OC (USD)</span><input className="field" type="number" min={0} value={ticket} placeholder={ticketReal !== null ? `${ticketReal} (promedio real de ${conValor.length} OC)` : 'Sin OC con precio: ingresá un valor'} onChange={(e) => setTicket(e.target.value === '' ? '' : Number(e.target.value))} /></label>
        {control('Días que se acortan', dias, setDias, 1, 30, 1, ' d')}
        {control('Tasa anual de financiamiento', tasa, setTasa, 1, 60, 0.5, ' %')}
      </section>
      <section className="panel p-5">
        <div className="mb-4"><p className="text-xs text-slate-500">Capital de trabajo liberado</p><p className="text-3xl font-bold">{usd(capital)}</p></div>
        <div className="mb-4"><p className="text-xs text-slate-500">Costo financiero evitado por año</p><p className="text-3xl font-bold">{usd(costo)}</p></div>
        <p className="text-xs text-slate-500">Fórmula: capital = OC por día × ticket × días acortados; costo = capital × tasa. Es una simulación con los valores que se ingresan, no una medición.</p>
      </section>
    </div>
  </>;
}

// ───────────────────────── Apps (accesos rápidos)
export function Apps() {
  const apps = [
    { to: '/ordenes', t: 'Bandeja de OC', d: 'Órdenes recibidas, estado y borrador Worknet', i: Inbox },
    { to: '/fichas', t: 'Tablero de fichas', d: 'Fichas que frenan OC, por etapa', i: FileCheck2 },
    { to: '/automatizaciones', t: 'Automatizaciones', d: 'Rutinas y su última corrida', i: Layers },
    { to: '/ahorro', t: 'Ahorro', d: 'Horas liberadas y supuestos', i: PiggyBank },
    { to: '/impacto', t: 'Impacto financiero', d: 'Simulador de capital de trabajo', i: TrendingUp },
  ];
  return <>
    <PageHeader title="Apps" subtitle="Accesos rápidos" />
    <ImportarCorreo />
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{apps.map((a) => <Link key={a.to} to={a.to} className="panel block p-6 hover:border-brand-500">
      <a.i className="text-brand-600" /><h2 className="mt-3 font-bold">{a.t}</h2><p className="mt-1 text-sm text-slate-600">{a.d}</p><span className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-brand-600">Abrir <ArrowRight size={14} /></span></Link>)}</div>
  </>;
}
