import { useEffect, useMemo, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowRight, Bot, CheckCircle2, Circle, ClipboardList, FileCheck2, LayoutDashboard, LayoutGrid, Layers, LoaderCircle, LogOut, Moon, PiggyBank, PlugZap,
  Search, Sun, TrendingUp, X, XCircle, Download, ExternalLink, Menu, Inbox, Database, ShieldCheck, Mail, FileSpreadsheet, KeyRound,
} from 'lucide-react';
import { api, type Actor, type OrderStatus } from './api';
import { Notice } from './components';
import { ImportarCorreo, MetricasAgenteOC, FormatoWorknet, CargarHistorialWorknet } from './expo-panels';
import { CsvDraftPreview } from './csv-draft-preview';
import { CargarAllocations } from './cargar-allocations';
import { useEsAdmin } from './rol';
import { ActualizarLoyal } from './paridad-pages';

const CENTRAL_PORTAL = 'https://besa-identidad-central.besa-junin.workers.dev/';
const usd = (n: number | null | undefined, m = 'US$') => (n === null || n === undefined ? '—' : `${m} ${Math.round(n).toLocaleString('es-AR')}`);
const hora = (s?: string | null) => (s ? new Date(String(s).includes('T') ? s : String(s).replace(' ', 'T') + 'Z').toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }) : '');
const fechaHora = (s?: string | null) => (s ? new Date(String(s).includes('T') ? s : String(s).replace(' ', 'T') + 'Z').toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const aFecha = (s: string) => new Date(String(s).includes('T') ? s : String(s).replace(' ', 'T') + 'Z');
/** Tiempo transcurrido desde s, en texto corto ("2 d 4 h", "3 h 10 min", "5 min"). */
const transcurrido = (s?: string | null) => {
  if (!s) return '—';
  const min = Math.max(0, Math.floor((Date.now() - aFecha(s).getTime()) / 60000));
  if (Number.isNaN(min)) return '—';
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${min % 60} min` : `${min} min`;
};
const hoyTexto = () => new Date().toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });

// Clases comunes (tema claro y oscuro)
export const card = 'rounded-2xl border border-slate-200 bg-white dark:border-[#1f2f3a] dark:bg-[#111c25]';
const muted = 'text-slate-500 dark:text-slate-400';
const strong = 'text-slate-900 dark:text-slate-50';
const accentBtn = 'inline-flex items-center justify-center gap-2 rounded-lg bg-teal-600 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-700 dark:bg-teal-400 dark:text-[#04201c] dark:hover:bg-teal-300';
const ghostBtn = 'inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-[#2a3c49] dark:text-slate-200 dark:hover:bg-[#162430]';

type Resumen = {
  kpis: { recibidas: number; hoy: number; procesadas: number; enRevision: number; bloqueadas: number; csvGenerados: number; fichasAbiertas: number; horasLiberadas: number | null; ahorroUsd: number | null; ahorroConfigurado: boolean };
  porMercado: { mercado: string; oc: number; valor: number }[];
  cuelloDeBotella: { ocBloqueadas: number; valorInmovilizado: number; sinPrecio: number; otrasMonedas?: number };
  actividad: { cuando: string; texto: string; actor: string; recurso: string; id: string }[];
};
const useResumen = () => useQuery({ queryKey: ['expo-resumen'], queryFn: () => api<Resumen>('/expo/resumen'), refetchInterval: 30000, retry: false });

// ───────────────────────── Marco de la aplicación (barra lateral como la demo)
const nav = [
  { to: '/', name: 'Resumen', icon: LayoutDashboard },
  { to: '/ordenes', name: 'Órdenes de compra', icon: ClipboardList, badge: 'bloqueadas' as const },
  { to: '/fichas', name: 'Fichas técnicas', icon: FileCheck2, badge: 'fichas' as const },
];
// Pantallas de gestión: plegadas bajo "Más" para que el uso diario sean solo 3 opciones.
const navMas = [
  { to: '/integraciones', name: 'Integraciones', icon: PlugZap },
  { to: '/ahorro', name: 'Ahorro', icon: PiggyBank },
  { to: '/impacto', name: 'Impacto financiero', icon: TrendingUp },
  // Solo administradores (la API también lo exige).
  { to: '/agentes', name: 'Agentes', icon: Bot, soloAdmin: true },
  { to: '/automatizaciones', name: 'Automatizaciones', icon: Layers, soloAdmin: true },
  { to: '/apps', name: 'Administración', icon: LayoutGrid, soloAdmin: true },
];

export function Shell() {
  const loc = useLocation(), navigate = useNavigate();
  const [abierto, setAbierto] = useState(false), [buscar, setBuscar] = useState('');
  const [oscuro, setOscuro] = useState(() => { try { return localStorage.getItem('expo-tema') !== 'claro'; } catch { return true; } });
  useEffect(() => { document.documentElement.classList.toggle('dark', oscuro); try { localStorage.setItem('expo-tema', oscuro ? 'oscuro' : 'claro'); } catch { /* sin almacenamiento */ } }, [oscuro]);
  const who = useQuery({ queryKey: ['me'], queryFn: () => api<{ actor: Actor; environment: string }>('/me'), retry: false, staleTime: 60000 });
  const r = useResumen();
  const esAdmin = who.data?.actor.role === 'admin';
  const navMasVisible = navMas.filter((n) => !('soloAdmin' in n) || esAdmin);
  const badge = (b?: 'bloqueadas' | 'fichas') => (b === 'bloqueadas' ? r.data?.kpis.bloqueadas : b === 'fichas' ? r.data?.kpis.fichasAbiertas : 0) || 0;
  const salir = async () => { try { await api('/sso/logout', { method: 'POST' }); } catch { /* igual se redirige */ } location.href = CENTRAL_PORTAL; };
  const iniciales = (who.data?.actor.displayName || 'EX').split(/\s+/).map((x) => x[0]).slice(0, 2).join('').toUpperCase();
  const lateral = <div className="flex h-full flex-col">
    <div className="flex items-center gap-3 px-5 py-6">
      <img src="/expo-ai-agent-icon.png" alt="" className="h-10 w-10 rounded-xl" />
      <div><div className="text-base font-bold text-white">EXPO AI Agent</div><div className="text-[11px] text-slate-400">Catena Zapata · Comercio exterior</div></div>
    </div>
    <nav className="flex-1 space-y-1 px-3" aria-label="Navegación principal">
      {nav.map((n) => <NavLink key={n.to} to={n.to} end={n.to === '/'} onClick={() => setAbierto(false)}
        className={({ isActive }) => `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition ${isActive ? 'bg-teal-400/10 font-semibold text-white ring-1 ring-teal-400/40' : 'text-slate-300 hover:bg-white/5 hover:text-white'}`}>
        <n.icon size={17} /><span className="flex-1">{n.name}</span>
        {n.badge && badge(n.badge) > 0 && <span className="rounded-full bg-rose-500 px-2 py-0.5 text-[11px] font-bold text-white">{badge(n.badge)}</span>}
      </NavLink>)}
      <details className="pt-3" open={navMasVisible.some((n) => loc.pathname.startsWith(n.to))}>
        <summary className="cursor-pointer list-none px-3 py-2 text-xs font-semibold uppercase tracking-wider text-slate-500 hover:text-slate-300">Más ▾</summary>
        {navMasVisible.map((n) => <NavLink key={n.to} to={n.to} onClick={() => setAbierto(false)}
          className={({ isActive }) => `flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition ${isActive ? 'bg-teal-400/10 font-semibold text-white ring-1 ring-teal-400/40' : 'text-slate-400 hover:bg-white/5 hover:text-white'}`}>
          <n.icon size={16} /><span className="flex-1">{n.name}</span></NavLink>)}
      </details>
    </nav>
    <div className="m-3 space-y-3 rounded-xl border border-white/10 p-3">
      <div className="flex items-center gap-2 text-sm"><span className="h-2 w-2 rounded-full bg-emerald-400" /><div><div className="font-semibold text-white">Catena Zapata</div><div className="text-[11px] text-slate-400">{who.data?.actor.displayName ?? 'Acceso BESA'} · 1 agente activo</div></div></div>
      <div className="grid grid-cols-2 gap-2">
        <button onClick={() => setOscuro(!oscuro)} className="flex items-center justify-center gap-1 rounded-lg border border-white/15 py-1.5 text-xs text-slate-200 hover:bg-white/5">{oscuro ? <Sun size={13} /> : <Moon size={13} />}{oscuro ? 'Claro' : 'Oscuro'}</button>
        <button onClick={salir} className="flex items-center justify-center gap-1 rounded-lg border border-white/15 py-1.5 text-xs text-slate-200 hover:bg-white/5"><LogOut size={13} />Cerrar sesión</button>
      </div>
      <div className="text-center text-[10px] text-slate-500">Acceso con cuenta de la empresa (BESA)</div>
    </div>
  </div>;
  return <div className="min-h-screen bg-slate-100 text-slate-800 dark:bg-[#0b141b] dark:text-slate-200 lg:flex">
    <aside className="sticky top-0 hidden h-screen w-64 shrink-0 bg-[#0d1820] lg:block">{lateral}</aside>
    {abierto && <div className="fixed inset-0 z-50 flex lg:hidden"><div className="absolute inset-0 bg-black/60" onClick={() => setAbierto(false)} /><aside className="relative w-64 bg-[#0d1820]"><button className="absolute right-3 top-3 text-white" onClick={() => setAbierto(false)} aria-label="Cerrar menú"><X size={18} /></button>{lateral}</aside></div>}
    <div className="min-w-0 flex-1">
      <header className="flex items-center gap-3 px-5 pt-5 md:px-8">
        <button className="lg:hidden" onClick={() => setAbierto(true)} aria-label="Abrir menú"><Menu /></button>
        <div className="flex-1" />
        <form role="search" className="hidden w-80 md:block" onSubmit={(e) => { e.preventDefault(); const t = buscar.trim(); navigate(t ? `/ordenes?q=${encodeURIComponent(t)}` : '/ordenes'); }}>
          <label className="relative block"><Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={buscar} onChange={(e) => setBuscar(e.target.value)} aria-label="Buscar OC, producto o importador" placeholder="Buscar OC, producto o importador…" className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:ring-2 focus:ring-teal-400/40 dark:border-[#24343f] dark:bg-[#111c25] dark:text-slate-100" /></label>
        </form>
        <div className="flex h-9 w-9 items-center justify-center rounded-full bg-teal-400/15 text-xs font-bold text-teal-600 dark:text-teal-300" title={who.data?.actor.displayName}>{iniciales}</div>
      </header>
      <main className="mx-auto max-w-[1500px] px-5 pb-10 pt-2 md:px-8">
        {who.isLoading ? <div className={`p-8 ${muted}`}>Cargando…</div> : who.isError ? <div className="mx-auto mt-10 max-w-xl space-y-4">
          <h1 className={`text-2xl font-bold ${strong}`}>EXPO AI Agent</h1>
          <Notice kind="error">Necesitás iniciar sesión con el acceso central de Bodegas Esmeralda.</Notice>
          <a href={CENTRAL_PORTAL} className={accentBtn}>Ir al acceso central BESA</a>
        </div> : <Outlet key={loc.pathname} />}
      </main>
    </div>
  </div>;
}

function Titulo({ titulo, sub, accion }: { titulo: string; sub?: string; accion?: React.ReactNode }) {
  return <div className="mb-5 flex flex-wrap items-end justify-between gap-3"><div><h1 className={`text-2xl font-bold ${strong}`}>{titulo}</h1>{sub && <p className={`mt-1 text-sm ${muted}`}>{sub}</p>}</div>{accion}</div>;
}

// ───────────────────────── Resumen
export function ResumenPage() {
  const r = useResumen();
  const fichas = useQuery({ queryKey: ['fichas'], queryFn: () => api<{ kpis: { abiertas: number; fueraSla: number | null; slaDias: number | null } }>('/expo/fichas') });
  const [importar, setImportar] = useState(false);
  if (r.isError) return <Notice kind="error">{String(r.error)}</Notice>;
  if (!r.data) return <div className={muted}>Cargando…</div>;
  const { kpis: k, porMercado, cuelloDeBotella: cb, actividad } = r.data;
  const max = Math.max(1, ...porMercado.map((m) => m.oc));
  const kpi = (t: string, v: React.ReactNode, s: React.ReactNode) => <div className={`${card} p-5`}><p className={`text-sm ${muted}`}>{t}</p><p className={`mt-3 text-3xl font-bold ${strong}`}>{v}</p><p className={`mt-1 text-xs ${muted}`}>{s}</p></div>;
  return <>
    <Titulo titulo="Resumen" sub={`Operación de comercio exterior · ${hoyTexto()}`} accion={<button className={accentBtn} onClick={() => setImportar(!importar)}><Inbox size={16} />Importar correo</button>} />
    {importar && <ImportarCorreo />}
    <CsvDelDiaPanel />
    <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {kpi('Órdenes recibidas hoy', k.hoy, <><span>{k.procesadas} procesadas</span> · <span className="text-amber-500">{k.bloqueadas} bloqueadas</span></>)}
      {kpi('Horas liberadas', k.horasLiberadas === null ? '—' : <>{k.horasLiberadas}<span className="text-base"> h</span></>, k.ahorroConfigurado ? 'según supuestos cargados' : <Link className="text-teal-600 dark:text-teal-300" to="/ahorro">Cargar supuestos</Link>)}
      {kpi('Ahorro estimado', usd(k.ahorroUsd), <Link className="text-teal-600 dark:text-teal-300" to="/impacto">Ver impacto financiero</Link>)}
      {kpi('Fichas fuera de SLA', <span className="text-amber-500">{fichas.data?.kpis.fueraSla ?? '—'}</span>, `de ${k.fichasAbiertas} abiertas`)}
    </div>
    <div className="mb-4 grid gap-4 lg:grid-cols-3">
      <section className={`${card} p-5 lg:col-span-2`}>
        <div className="mb-4 flex items-center justify-between"><h2 className={`font-semibold ${strong}`}>Órdenes por mercado</h2><span className="rounded-full bg-teal-400/15 px-2.5 py-1 text-xs font-semibold text-teal-700 dark:text-teal-300">{k.recibidas} OC</span></div>
        {porMercado.length ? <div className="flex h-56 items-end gap-3">{porMercado.slice(0, 8).map((m) => <div key={m.mercado} className="flex h-full flex-1 flex-col items-center justify-end gap-2" title={`${m.oc} OC · ${usd(m.valor)}`}>
          <span className={`text-xs ${muted}`}>{m.oc}</span>
          <div className="w-full rounded-t-md bg-gradient-to-t from-teal-700 to-teal-400" style={{ height: `${Math.max(6, (85 * m.oc) / max)}%` }} />
          <span className={`line-clamp-2 text-center text-[11px] ${muted}`}>{m.mercado}</span></div>)}</div>
          : <p className={`text-sm ${muted}`}>Todavía no hay órdenes.</p>}
      </section>
      <section className={`${card} flex flex-col p-5`}>
        <h2 className={`mb-3 font-semibold ${strong}`}>Estado del día</h2>
        {[['Procesadas', k.procesadas, 'text-emerald-500'], ['Bloqueadas por ficha', k.bloqueadas, 'text-amber-500'], ['En revisión', k.enRevision, ''], ['CSV generados', k.csvGenerados, '']].map(([t, v, c]) =>
          <div key={String(t)} className="flex justify-between border-b border-slate-100 py-2.5 text-sm dark:border-[#1c2b36]"><span>{t}</span><span className={`font-bold ${c}`}>{v}</span></div>)}
        <div className="flex-1" />
        <Link to="/ordenes" className={`${accentBtn} mt-4 w-full`}>Abrir bandeja de OC</Link>
      </section>
    </div>
    <div className="grid gap-4 lg:grid-cols-2">
      <section className={`${card} p-5`}>
        <h2 className={`mb-3 font-semibold ${strong}`}>Qué está pasando ahora</h2>
        {actividad.length ? <ul className="space-y-2.5 text-sm">{actividad.slice(0, 6).map((a, i) => <li key={i} className="flex items-center justify-between gap-3"><span className="flex items-center gap-2"><span className="h-1.5 w-1.5 rounded-full bg-teal-400" />{a.texto}</span><span className={`text-xs ${muted}`}>{hora(a.cuando)}</span></li>)}</ul> : <p className={`text-sm ${muted}`}>Sin actividad todavía.</p>}
      </section>
      <section className={`${card} p-5`}>
        <h2 className={`mb-3 font-semibold ${strong}`}>El cuello de botella</h2>
        <p className="text-sm leading-relaxed">Una orden se frena entera si falta una sola ficha técnica. Hoy hay <strong className="text-amber-500">{cb.ocBloqueadas} OC bloqueadas</strong> por fichas o datos pendientes: <strong className={strong}>{usd(cb.valorInmovilizado)} inmovilizados</strong>{cb.sinPrecio || cb.otrasMonedas ? ` (no suman: ${[cb.sinPrecio ? `${cb.sinPrecio} sin precio` : '', cb.otrasMonedas ? `${cb.otrasMonedas} en otra moneda` : ''].filter(Boolean).join(', ')})` : ''}. Resolver la ficha desbloquea la orden.</p>
        <Link to="/fichas" className={`${ghostBtn} mt-4`}>Ver fichas pendientes <ArrowRight size={14} /></Link>
      </section>
    </div>
  </>;
}

// ───────────────────────── Órdenes de compra (bandeja + panel lateral)
type Orden = { id: string; orderNumber: string | null; client: string | null; status: OrderStatus; receivedAt?: string };
type FichaQueFrena = { sku: string; estado: string; estadoLoyal?: string | null; etapa: string | null; etapaDesde: string | null };
type Dato = { id: string; formato: string; valor: number | null; moneda: string | null; mercado: string; lineas: number; statusSince?: string | null; frenadaPor?: FichaQueFrena[]; responsable?: Responsable };
type Persona = { subject: string; nombre: string };
type Responsable = { personas: Persona[]; asignada: boolean; nota: string | null; por: string | null };
const useUsuarios = () => useQuery({ queryKey: ['expo-usuarios'], queryFn: () => api<{ yo: string; usuarios: Persona[] }>('/expo/usuarios'), staleTime: 300000, retry: false });
const nombresResp = (r?: Responsable) => !r?.personas.length ? '' : r.personas[0].nombre + (r.personas.length > 1 ? ` y ${r.personas.length - 1} más` : '');

/** Quién atiende la OC y el botón para pasársela a otro usuario de la app (queda en Auditoría). */
function ResponsableOc({ id }: { id: string }) {
  const qc = useQueryClient();
  const datos = useQuery({ queryKey: ['expo-ordenes-datos'], queryFn: () => api<Dato[]>('/expo/ordenes-datos') });
  const us = useUsuarios();
  const r = datos.data?.find((x) => x.id === id)?.responsable;
  const [abierto, setAbierto] = useState(false), [destino, setDestino] = useState(''), [nota, setNota] = useState('');
  const pasar = useMutation({ mutationFn: (subject: string) => api(`/expo/ordenes/${id}/asignar`, { method: 'POST', body: JSON.stringify({ subject, nota: nota || undefined }) }),
    onSuccess: () => { setAbierto(false); setNota(''); setDestino(''); qc.invalidateQueries({ queryKey: ['expo-ordenes-datos'] }); } });
  const yo = us.data?.yo, esMio = !!yo && !!r?.personas.some((p) => p.subject === yo);
  const otros = (us.data?.usuarios ?? []).filter((u) => !(r?.asignada && r.personas[0]?.subject === u.subject));
  return <div className="mt-2 rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-[#1f2f3a]">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className={muted}>Responsable:</span>
      <span className={`font-semibold ${strong}`}>{nombresResp(r) || 'Sin asignar'}</span>
      {r?.asignada && r.por && <span className={`text-xs ${muted}`}>(se la pasó {r.por}{r.nota ? `: "${r.nota}"` : ''})</span>}
      {!r?.asignada && !!r?.personas.length && <span className={`text-xs ${muted}`}>(por sus clientes)</span>}
      <span className="ml-auto flex gap-3">
        {!esMio && yo && <button type="button" disabled={pasar.isPending} onClick={() => pasar.mutate(yo)} className="text-xs font-semibold text-sky-600 hover:underline">Es mía</button>}
        <button type="button" onClick={() => setAbierto(!abierto)} className="text-xs font-semibold text-sky-600 hover:underline">{esMio ? 'No es mía: pasarla' : 'Pasar a otro usuario'}</button>
      </span>
    </div>
    {abierto && <div className="mt-2 flex flex-wrap items-center gap-2">
      <select value={destino} onChange={(e) => setDestino(e.target.value)} className="rounded border border-slate-300 bg-white px-2 py-1 text-sm text-slate-900">
        <option value="">Elegí a quién…</option>{otros.map((u) => <option key={u.subject} value={u.subject}>{u.nombre}{u.subject === yo ? ' (yo)' : ''}</option>)}</select>
      <input value={nota} onChange={(e) => setNota(e.target.value)} maxLength={300} placeholder="Motivo (opcional)" className="min-w-[180px] flex-1 rounded border border-slate-300 bg-white px-2 py-1 text-sm text-slate-900" />
      <button type="button" disabled={!destino || pasar.isPending} onClick={() => pasar.mutate(destino)} className={accentBtn}>{pasar.isPending ? 'Pasando…' : 'Pasar'}</button>
      {!otros.length && <span className={`text-xs ${muted}`}>Solo aparecen los usuarios que ya entraron a la app.</span>}
    </div>}
    {pasar.isError && <p className="mt-1 text-xs text-rose-500">{(pasar.error as Error).message}</p>}
  </div>;
}
const estadoFicha: Record<string, string> = { pending: 'pendiente', rejected: 'rechazada', missing: 'sin ficha', unknown: 'sin confirmar' };
const etapaFicha: Record<string, string> = { back_office: 'Back office', diseno: 'Diseño', legales: 'Legales', insumos: 'Insumos', aprobacion: 'Aprobación', completa: 'Completa' };
function FrenadaPor({ fichas }: { fichas: FichaQueFrena[] }) {
  if (!fichas.length) return <span className={muted}>—</span>;
  const visibles = fichas.slice(0, 3);
  return <div className="space-y-0.5">{visibles.map((f) => <div key={f.sku} className="whitespace-nowrap text-xs">
    <span className="font-mono font-semibold">{f.sku}</span> <span className="text-amber-500">{estadoFicha[f.estado] ?? f.estado}</span>
    {f.estadoLoyal && <span className="text-sky-500"> · Loyal: {f.estadoLoyal}</span>}
    {f.etapa && <span className={muted}> · {etapaFicha[f.etapa] ?? f.etapa}{f.etapaDesde ? ` hace ${transcurrido(f.etapaDesde)}` : ''}</span>}</div>)}
    {fichas.length > visibles.length && <div className={`text-xs ${muted}`}>y {fichas.length - visibles.length} más</div>}</div>;
}
const etiquetaEstado: Record<string, [string, string]> = {
  received: ['Recibida', 'bg-slate-500/15 text-slate-500'], processing: ['Procesando', 'bg-sky-500/15 text-sky-500'], review: ['Procesada', 'bg-emerald-500/15 text-emerald-500'],
  blocked: ['Bloqueada', 'bg-amber-500/15 text-amber-500'], approved: ['Aprobada', 'bg-teal-500/15 text-teal-500'], csv_generated: ['CSV generado', 'bg-violet-500/15 text-violet-400'],
  completed: ['Cargada', 'bg-emerald-600/20 text-emerald-400'], error: ['Error', 'bg-rose-500/15 text-rose-500'],
};
const Estado = ({ s }: { s: string }) => { const [t, c] = etiquetaEstado[s] ?? [s, '']; return <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${c}`}>{t}</span>; };

type MisClientes = { mios: string[]; mercados: { mercado: string; otrosUsuarios: number }[] };

/** Selector "Mis clientes": cada uno marca los mercados que atiende. Se guarda al tocar "Guardar". */
function ElegirMisClientes({ datos, onClose }: { datos: MisClientes; onClose: () => void }) {
  const qc = useQueryClient();
  const [sel, setSel] = useState(() => new Set(datos.mios)), [buscar, setBuscar] = useState('');
  const guardar = useMutation({ mutationFn: () => api('/expo/mis-clientes', { method: 'PUT', body: JSON.stringify({ mercados: [...sel] }) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['mis-clientes'] }); onClose(); } });
  const lista = datos.mercados.filter((m) => !buscar || m.mercado.toLowerCase().includes(buscar.toLowerCase()));
  return <div className={`${card} mb-4 p-4`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h3 className={`font-semibold ${strong}`}>Mis clientes</h3><p className={`text-sm ${muted}`}>Tocá los clientes que atendés. En "Mis OC" vas a ver solo esas (y las que todavía no tienen cliente identificado).</p></div>
      <input value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="Buscar cliente…" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-[#24343f] dark:bg-[#111c25]" />
    </div>
    <div className="mt-3 flex max-h-64 flex-wrap gap-2 overflow-y-auto">{lista.map((m) => { const on = sel.has(m.mercado); return <button key={m.mercado} type="button" aria-pressed={on}
      onClick={() => { const s = new Set(sel); if (on) s.delete(m.mercado); else s.add(m.mercado); setSel(s); }}
      className={`rounded-full border px-3 py-1.5 text-sm ${on ? 'border-teal-500 bg-teal-500 font-semibold text-white dark:text-[#04201c]' : 'border-slate-300 dark:border-[#2a3c49]'}`}
      title={m.otrosUsuarios ? `También lo tiene${m.otrosUsuarios > 1 ? 'n' : ''} ${m.otrosUsuarios} usuario${m.otrosUsuarios > 1 ? 's' : ''} más` : undefined}>
      {on ? '✓ ' : ''}{m.mercado}{m.otrosUsuarios ? <span className="opacity-60"> · {m.otrosUsuarios}👤</span> : null}</button>; })}</div>
    {guardar.isError && <p className="mt-2 text-sm text-rose-500">{(guardar.error as Error).message}</p>}
    <div className="mt-3 flex gap-2"><button type="button" className={accentBtn} disabled={guardar.isPending} onClick={() => guardar.mutate()}>Guardar ({sel.size})</button><button type="button" className={ghostBtn} onClick={onClose}>Cancelar</button></div>
  </div>;
}

export function OrdenesPage() {
  const [params] = useSearchParams();
  const mis = useQuery({ queryKey: ['mis-clientes'], queryFn: () => api<MisClientes>('/expo/mis-clientes'), retry: false });
  const [soloMias, setSoloMias] = useState<boolean | null>(null), [editarMis, setEditarMis] = useState(false);
  const mios = new Set(mis.data?.mios ?? []);
  // Por defecto "Mis OC" si el usuario ya eligió sus clientes.
  const verMias = (soloMias ?? mios.size > 0) && mios.size > 0;
  const ordenes = useQuery({ queryKey: ['orders'], queryFn: () => api<Orden[]>('/orders'), refetchInterval: 20000 });
  const datos = useQuery({ queryKey: ['expo-ordenes-datos'], queryFn: () => api<Dato[]>('/expo/ordenes-datos'), refetchInterval: 20000 });
  const r = useResumen();
  const [tab, setTab] = useState<'todas' | 'procesadas' | 'bloqueadas'>(params.get('estado') === 'blocked' ? 'bloqueadas' : 'todas');
  const [q, setQ] = useState(params.get('q') ?? ''), [abierta, setAbierta] = useState<string | null>(null), [importar, setImportar] = useState(false);
  const mapa = useMemo(() => new Map((datos.data ?? []).map((d) => [d.id, d])), [datos.data]);
  const yo = useUsuarios().data?.yo;
  // Si alguien se la pasó a una persona, es de esa persona; si no, se decide por "Mis clientes".
  const esMia = (id: string) => { const d = mapa.get(id); if (d?.responsable?.asignada) return d.responsable.personas[0]?.subject === yo; const m = d?.mercado; return !m || m === 'Sin identificar' || mios.has(m); };
  const todas = (ordenes.data ?? []).filter((o) => !verMias || esMia(o.id));
  const filtradas = todas.filter((o) => (tab === 'todas' || (tab === 'bloqueadas' ? o.status === 'blocked' : ['review', 'approved', 'csv_generated', 'completed'].includes(o.status)))
    && (!q || [o.orderNumber, o.client, mapa.get(o.id)?.mercado, ...(mapa.get(o.id)?.frenadaPor ?? []).map((f) => f.sku)].some((x) => x?.toLowerCase().includes(q.toLowerCase()))));
  // En "Bloqueadas", primero las que llevan más tiempo frenadas.
  if (tab === 'bloqueadas') filtradas.sort((a, b) => (mapa.get(a.id)?.statusSince ?? '').localeCompare(mapa.get(b.id)?.statusSince ?? ''));
  const nBloq = todas.filter((o) => o.status === 'blocked').length, nProc = todas.filter((o) => ['review', 'approved', 'csv_generated', 'completed'].includes(o.status)).length;
  return <>
    <Titulo titulo="Órdenes de compra" sub={`${todas.length} recibidas · ${nProc} procesadas · ${nBloq} bloqueadas · llegan a exportorders@catenazapata.com`}
      accion={<div className="flex flex-wrap items-start gap-2"><ActualizarLoyal /><button className={ghostBtn} onClick={() => setImportar(!importar)}><Inbox size={16} />Importar correo</button></div>} />
    {importar && <ImportarCorreo />}
    {(editarMis || (mis.isSuccess && mios.size === 0 && soloMias === null)) && mis.data && (editarMis
      ? <ElegirMisClientes datos={mis.data} onClose={() => setEditarMis(false)} />
      : <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-500/40 bg-teal-500/10 px-4 py-3 text-sm">
        <span>¿Qué clientes atendés? Elegilos una vez y vas a ver solo tus OC.</span>
        <span className="flex gap-2"><button type="button" className={accentBtn} onClick={() => setEditarMis(true)}>Elegir mis clientes</button><button type="button" className={ghostBtn} onClick={() => setSoloMias(false)}>Ahora no</button></span></div>)}
    <div className="mb-3 flex flex-wrap items-center gap-2">
      {mios.size > 0 && <div className="inline-flex rounded-lg border border-slate-300 p-0.5 dark:border-[#2a3c49]">{([[true, 'Mis OC'], [false, 'Todas las OC']] as const).map(([v, t]) =>
        <button key={t} type="button" onClick={() => setSoloMias(v)} className={`rounded-md px-3 py-1.5 text-sm font-semibold ${verMias === v ? 'bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900' : muted}`}>{t}</button>)}</div>}
      {mis.isSuccess && !editarMis && (mios.size > 0 || soloMias !== null) && <button type="button" className={`text-sm underline decoration-dotted ${muted}`} onClick={() => setEditarMis(!editarMis)}>{mios.size ? `Mis clientes (${mios.size})` : 'Elegir mis clientes'}</button>}
    </div>
    <div className="mb-4 flex flex-wrap items-center gap-2">
      {([['todas', `Todas (${todas.length})`], ['procesadas', `Procesadas (${nProc})`], ['bloqueadas', `Bloqueadas (${nBloq})`]] as const).map(([k, t]) =>
        <button key={k} onClick={() => setTab(k)} className={`rounded-lg px-3.5 py-2 text-sm font-semibold ${tab === k ? 'bg-teal-500 text-white dark:bg-teal-400 dark:text-[#04201c]' : 'text-slate-500 hover:bg-slate-200 dark:text-slate-400 dark:hover:bg-[#162430]'}`}>{t}</button>)}
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filtrar…" className="ml-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-[#24343f] dark:bg-[#111c25]" />
      <div className="flex-1" />
      {r.data && r.data.cuelloDeBotella.ocBloqueadas > 0 && <span className="rounded-full bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-500">{r.data.cuelloDeBotella.ocBloqueadas} bloqueadas · {usd(r.data.cuelloDeBotella.valorInmovilizado)} inmovilizados</span>}
    </div>
    <div className={`${card} overflow-x-auto`}>
      <table className="w-full text-sm">
        <thead><tr className={`text-left text-[11px] uppercase tracking-wider ${muted}`}>{['Orden', 'Importador', 'Mercado', 'Responsable', 'Formato', 'Líneas', 'Valor', 'Estado', 'En este paso', 'Frenada por', 'Recibida'].map((h) => <th key={h} className="px-4 py-3 font-semibold">{h}</th>)}</tr></thead>
        <tbody>{filtradas.map((o) => { const d = mapa.get(o.id); return <tr key={o.id} onClick={() => setAbierta(o.id)} className="cursor-pointer border-t border-slate-100 hover:bg-slate-50 dark:border-[#1c2b36] dark:hover:bg-[#142230]">
          <td className={`px-4 py-3 font-mono font-semibold ${strong}`}>{o.orderNumber || 'Sin número'}</td><td className="px-4 py-3">{o.client || <span className={muted}>Sin identificar</span>}</td>
          <td className="px-4 py-3">{d?.mercado ?? '—'}</td><td className="px-4 py-3">{nombresResp(d?.responsable) || <span className={muted}>Sin asignar</span>}</td><td className="px-4 py-3">{d?.formato ?? '—'}</td><td className="px-4 py-3">{d?.lineas ?? '—'}</td>
          <td className="px-4 py-3">{d?.valor === null || !d ? <span className={muted}>—</span> : usd(d.valor, d.moneda ?? 'US$')}</td><td className="px-4 py-3"><Estado s={o.status} /></td>
          <td className={`whitespace-nowrap px-4 py-3 ${o.status === 'blocked' ? 'font-semibold text-amber-500' : muted}`} title={d?.statusSince ? 'Desde ' + fechaHora(d.statusSince) : undefined}>{transcurrido(d?.statusSince)}</td>
          <td className="px-4 py-3"><FrenadaPor fichas={d?.frenadaPor ?? []} /></td>
          <td className={`whitespace-nowrap px-4 py-3 ${muted}`}>{fechaHora(o.receivedAt)}</td></tr>; })}</tbody>
      </table>
      {!filtradas.length && <p className={`p-10 text-center text-sm ${muted}`}>{ordenes.isLoading ? 'Cargando…' : 'No hay órdenes con este filtro. Importá un correo para empezar.'}</p>}
    </div>
    {abierta && <PanelOrden id={abierta} onClose={() => setAbierta(null)} />}
  </>;
}

type Vista = {
  orden: { id: string; order_number: string | null; client: string | null; received_at: string; status: string; mercado: string; formato: string; valor: number | null; moneda: string | null };
  correo: { de: string | null; asunto: string | null; fecha: string | null; adjuntos: string[]; texto: string } | null;
  documentos?: { id: string; mime_type: string; original_filename: string }[];
  clienteElegido?: { sufijo: string; cliente: string } | null;
  consolidadaCon?: { id: string; order_number: string; status: string } | null;
  total: number;
  lineas: { id: string; productoOc: string; codigoOc: string | null; codigo: string; sugerido: string | null; confianza: number | null; motivo: string | null; candidatos: { codigo: string; producto: string }[]; productoWorknet: string | null; nombreLoyal?: string | null; cosecha: string | null; cajas: number; precio: number | null; moneda: string | null; origenPrecio: string | null; estado: string; estadoLoyal?: string | null }[];
};
type Paso = { paso: string; estado: 'hecho' | 'en_curso' | 'pendiente' | 'error'; detalle: string };
const estadoLinea: Record<string, [string, string]> = {
  lista: ['Lista', 'bg-emerald-500/15 text-emerald-500'], falta_ficha: ['Falta ficha', 'bg-amber-500/15 text-amber-500'], ficha_rechazada: ['Ficha rechazada', 'bg-rose-500/15 text-rose-500'],
  a_confirmar: ['A confirmar', 'bg-sky-500/15 text-sky-500'], sin_codigo: ['Sin código', 'bg-rose-500/15 text-rose-500'], ficha_sin_confirmar: ['Ficha sin confirmar', 'bg-slate-500/15 text-slate-400'],
};

type ResultadoLoyal = { sku: string; status: string; stage?: string; blockReason?: string };
const textoLoyal: Record<string, [string, string]> = {
  approved: ['Aprobada', 'text-emerald-500'], pending: ['Pendiente', 'text-amber-500'], missing: ['Sin ficha', 'text-rose-500'],
  rejected: ['Rechazada', 'text-rose-500'], unknown: ['Sin confirmar', 'text-slate-400'],
};
/** Consulta en Loyal QMS (solo lectura) las fichas de todas las líneas de la OC. */
function ConsultarLoyal({ id }: { id: string }) {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: () => api<{ results: ResultadoLoyal[] }>(`/orders/${id}/check-loyal`, { method: 'POST' }),
    onSettled: () => { for (const k of [['vista', id], ['pasos', id], ['orders'], ['expo-ordenes-datos']]) qc.invalidateQueries({ queryKey: k }); },
  });
  const res = m.data?.results ?? [];
  const cuenta = res.reduce<Record<string, number>>((a, r) => ({ ...a, [r.status]: (a[r.status] ?? 0) + 1 }), {});
  return <div className="rounded-xl border border-slate-200 p-4 text-sm dark:border-[#1f2f3a]">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <span className={muted}>Fichas técnicas en Loyal QMS (solo lectura)</span>
      <button className={accentBtn} disabled={m.isPending} onClick={() => m.mutate()}>{m.isPending ? <><LoaderCircle size={16} className="animate-spin" />Consultando…</> : <><FileCheck2 size={16} />Consultar Loyal</>}</button>
    </div>
    {m.isError && <p className="mt-3 text-rose-500">{String(m.error)}</p>}
    {res.length > 0 && <div className="mt-3 space-y-1">
      <p className={`font-semibold ${strong}`}>{Object.entries(cuenta).map(([k, n]) => `${n} ${(textoLoyal[k]?.[0] ?? k).toLowerCase()}`).join(' · ')}</p>
      <ul className="space-y-0.5">{res.map((r, i) => { const [t, c] = textoLoyal[r.status] ?? [r.status, '']; return <li key={i} className="text-xs">
        <span className="font-mono">{r.sku}</span> <span className={`font-semibold ${c}`}>{t}</span>{r.stage && r.status !== 'approved' ? <span className={muted}> · {r.stage}</span> : null}{r.blockReason && !r.stage ? <span className={muted}> · {r.blockReason}</span> : null}</li>; })}</ul>
    </div>}
  </div>;
}

/** Elegir o escribir el código Worknet de una línea; queda aprendido para el próximo pedido del cliente. */
/** Código ya asignado pero equivocado: se cambia acá (queda aprendido igual que al elegirlo). */
function CambiarCodigo(p: { orderId: string; lineId: string; candidatos: { codigo: string; producto: string; precio?: number | null }[] }) {
  const [abierto, setAbierto] = useState(false);
  if (!abierto) return <button type="button" onClick={() => setAbierto(true)} className="mt-1 block font-sans text-[11px] font-semibold text-sky-600 hover:underline">Cambiar código</button>;
  return <div>{<ElegirCodigo {...p} />}<button type="button" onClick={() => setAbierto(false)} className={`mt-1 font-sans text-[11px] ${muted} hover:underline`}>Cancelar</button></div>;
}

function ElegirCodigo({ orderId, lineId, candidatos }: { orderId: string; lineId: string; candidatos: { codigo: string; producto: string; precio?: number | null }[] }) {
  const qc = useQueryClient();
  const [otro, setOtro] = useState('');
  const m = useMutation({
    mutationFn: (codigo: string) => api<{ ok: boolean; aviso: string | null }>(`/expo/ordenes/${orderId}/lineas/${lineId}/codigo`, { method: 'POST', body: JSON.stringify({ codigo }) }),
    onSuccess: () => { setOtro(''); for (const k of [['vista', orderId], ['pasos', orderId], ['orders'], ['expo-ordenes-datos'], ['csv-preview', orderId]]) qc.invalidateQueries({ queryKey: k }); },
  });
  return <div className="mt-2 space-y-1 font-sans">
    {candidatos.slice(0, 3).map((x) => <button key={x.codigo} type="button" disabled={m.isPending} onClick={() => m.mutate(x.codigo)}
      className="block w-full rounded-lg border border-sky-500/40 px-2 py-1 text-left text-[11px] hover:bg-sky-500/10 disabled:opacity-50">
      <span className="font-mono font-semibold">{x.codigo}</span> <span className={muted}>{x.producto}</span>{x.precio ? <span className={muted}> · último precio US$ {x.precio.toFixed(2)}</span> : null}</button>)}
    <form className="flex gap-1" onSubmit={(e) => { e.preventDefault(); if (otro.trim()) m.mutate(otro.trim()); }}>
      <input value={otro} onChange={(e) => setOtro(e.target.value)} placeholder="Otro código Worknet" aria-label="Código Worknet"
        className="w-32 rounded-lg border border-slate-300 bg-transparent px-2 py-1 font-mono text-[11px] dark:border-[#2a3b47]" />
      <button type="submit" disabled={m.isPending || !otro.trim()} className="rounded-lg bg-sky-600 px-2 py-1 text-[11px] font-semibold text-white disabled:opacity-50">Usar</button>
    </form>
    {m.isError && <p className="text-[11px] text-rose-500">{String((m.error as Error)?.message ?? m.error)}</p>}
    {m.data?.aviso && <p className="text-[11px] text-amber-500">{m.data.aviso}</p>}
  </div>;
}

/**
 * Botón "Ver la OC original": PDF e imágenes se abren en otra pestaña (como blob de la app, así el visor
 * de PDF del navegador funciona); TXT/CSV se muestran acá mismo; Excel/Word se descargan.
 */
function VerOriginal({ docs }: { docs: NonNullable<Vista['documentos']> }) {
  const [texto, setTexto] = useState<{ nombre: string; t: string } | null>(null), [error, setError] = useState('');
  const abrir = async (doc: (typeof docs)[number]) => {
    setError('');
    try {
      const r = await fetch(`/api/documents/${doc.id}/original`, { credentials: 'include' });
      if (!r.ok) throw new Error();
      const blob = await r.blob();
      if (/^text\//.test(doc.mime_type) || /\.(txt|csv)$/i.test(doc.original_filename)) { setTexto({ nombre: doc.original_filename, t: await blob.text() }); return; }
      const url = URL.createObjectURL(new Blob([blob], { type: doc.mime_type }));
      // Solo PDF e imágenes rasterizadas (nunca SVG/HTML: correrían con la sesión de la app).
      if (['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(doc.mime_type)) window.open(url, '_blank', 'noopener');
      else Object.assign(document.createElement('a'), { href: url, download: doc.original_filename }).click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch { setError('No se pudo abrir el archivo. Probá de nuevo.'); }
  };
  if (!docs.length) return null;
  return <div>
    <div className="flex flex-wrap gap-2">{docs.map((x) => <button key={x.id} type="button" onClick={() => abrir(x)} className={ghostBtn} title={x.original_filename}>
      <FileSpreadsheet size={15} />Ver la OC original{docs.length > 1 ? `: ${x.original_filename.slice(0, 30)}` : ''}</button>)}</div>
    {error && <p className="mt-1 text-sm text-rose-500">{error}</p>}
    {texto && <div className="mt-2 rounded-xl border border-slate-200 dark:border-[#1f2f3a]">
      <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2 text-sm font-semibold dark:border-[#1f2f3a]">{texto.nombre}<button type="button" onClick={() => setTexto(null)} aria-label="Cerrar"><X size={16} /></button></div>
      <pre className="max-h-96 overflow-auto p-3 text-xs leading-relaxed">{texto.t}</pre></div>}
  </div>;
}

/**
 * "Qué tenés que hacer ahora": la lista de pasos de la OC en castellano llano, con UN solo botón
 * para el paso que toca. Todo se resuelve desde el panel (no hace falta ir a otra pantalla).
 */
/** "¿De qué cliente es esta OC?": buscador de los clientes del histórico. Lo elegido queda aprendido. */
function ElegirCliente({ id, onListo }: { id: string; onListo: () => void }) {
  const lista = useQuery({ queryKey: ['clientes-conocidos'], queryFn: () => api<{ cliente: string; sufijo: string }[]>('/expo/clientes-conocidos'), staleTime: 600000 });
  const [texto, setTexto] = useState('');
  const elegir = useMutation({ mutationFn: (sufijo: string) => api(`/expo/ordenes/${id}/cliente`, { method: 'POST', body: JSON.stringify({ sufijo }) }), onSuccess: onListo });
  const t = texto.trim().toLowerCase();
  const opciones = (lista.data ?? []).filter((c) => !t || c.cliente.toLowerCase().includes(t) || c.sufijo.includes(t)).slice(0, 8);
  return <div className="max-w-md">
    <input value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Buscá el cliente (ej.: Winebow)" aria-label="Buscar cliente" className="w-full rounded-lg border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-[#2a3b47]" />
    {lista.isLoading ? <p className="mt-2 text-sm text-slate-500">Cargando clientes…</p> : <ul className="mt-2 divide-y divide-slate-200 rounded-lg border border-slate-200 text-sm dark:divide-[#1f2f3a] dark:border-[#1f2f3a]">
      {opciones.map((c) => <li key={c.sufijo + c.cliente}><button type="button" disabled={elegir.isPending} onClick={() => elegir.mutate(c.sufijo)} className="flex w-full justify-between px-3 py-2 text-left hover:bg-teal-500/10"><span>{c.cliente}</span><span className="text-slate-500">-{c.sufijo}</span></button></li>)}
      {!opciones.length && <li className="px-3 py-2 text-slate-500">No hay clientes con ese nombre.</li>}
    </ul>}
    {elegir.isPending && <p className="mt-2 text-sm text-slate-500">Guardando y buscando los códigos de ese cliente…</p>}
    {elegir.isError && <p className="mt-2 text-sm text-rose-500">{(elegir.error as Error).message}</p>}
  </div>;
}

/** CSV del día para Worknet: uno por cliente, con todas sus OC de hoy. Solo aparece si hay alguno por cargar. */
function CsvDelDiaPanel() {
  const dia = useQuery({ queryKey: ['csv-del-dia'], queryFn: () => api<CsvDelDia>('/expo/csv-del-dia'), retry: false, refetchInterval: 60000 });
  const pendientes = (dia.data?.grupos ?? []).filter((g) => g.pendientes > 0);
  if (!pendientes.length) return null;
  return <div className="mb-4 rounded-xl border border-teal-500/40 bg-teal-500/10 px-4 py-3 text-sm">
    <p className={`font-semibold ${strong}`}>CSV de hoy para cargar en Worknet (uno por cliente)</p>
    <ul className="mt-2 space-y-1">{pendientes.map((g) => <li key={g.codCliente} className="flex flex-wrap items-center gap-2">
      <a className={ghostBtn} href={`/api/expo/csv-del-dia/descargar?fecha=${dia.data!.fecha}&cliente=${encodeURIComponent(g.codCliente)}`}><Download size={15} />{g.archivo}</a>
      <span className={muted}>{g.cliente} · {g.ordenes.map((o) => o.oc ?? 's/n').join(', ')} · {g.lineas} líneas</span></li>)}</ul>
    <p className={`mt-2 text-xs ${muted}`}>Después de cargarlo, abrí cualquiera de sus OC y avisá con el número de pedido de Worknet: se marcan todas juntas.</p>
  </div>;
}

type CsvDelDia = { fecha: string; grupos: { codCliente: string; cliente: string; archivo: string; lineas: number; pendientes: number; ordenes: { id: string; oc: string | null; status: string }[] }[] };

function ProximoPaso({ id, d }: { id: string; d: Vista }) {
  const qc = useQueryClient();
  const csv = useQuery({ queryKey: ['csv-preview', id], queryFn: () => api<{ missing: string[]; origins?: string[][] }>(`/orders/${id}/csv-draft?preview=1`), retry: false, refetchInterval: 15000, enabled: d.lineas.length > 0 });
  const refrescar = () => { for (const k of [['vista', id], ['pasos', id], ['csv-preview', id], ['orders'], ['expo-ordenes-datos'], ['csv-del-dia']]) qc.invalidateQueries({ queryKey: k }); };
  const accion = useMutation({ mutationFn: (x: { path: string; body?: unknown }) => api(x.path, { method: 'POST', body: x.body ? JSON.stringify(x.body) : undefined }), onSettled: refrescar });
  const s = d.orden.status;
  const ir = (ancla: string) => document.getElementById(ancla)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const sinCodigo = d.lineas.filter((l) => l.estado === 'a_confirmar' || l.estado === 'sin_codigo').length;
  const faltan = new Set((csv.data?.missing ?? []).map((m) => m.replace(/^L[ií]nea \d+: /, ''))).size;
  const sugeridos = (csv.data?.origins ?? []).flat().filter((x) => x === 'sugerido').length;
  const fichas = d.lineas.filter((l) => !['lista', 'a_confirmar', 'sin_codigo'].includes(l.estado));
  const cerrada = ['approved', 'csv_generated', 'completed'].includes(s);
  const plural = (n: number, a: string, b: string) => `${n} ${n === 1 ? a : b}`;

  type Item = { t: string; hecho: boolean; detalle?: string; boton?: React.ReactNode };
  const parejaFrenada = !!d.consolidadaCon && ['received', 'processing', 'blocked', 'error'].includes(d.consolidadaCon.status);
  // Un CSV por cliente y por día: si hoy se generaron otras OC del mismo cliente, se cargan en un solo archivo.
  const dia = useQuery({ queryKey: ['csv-del-dia'], queryFn: () => api<CsvDelDia>('/expo/csv-del-dia'), enabled: ['csv_generated', 'completed'].includes(s), retry: false });
  const grupo = dia.data?.grupos.find((g) => g.ordenes.some((o) => o.id === id));
  const btn = (texto: string, onClick: () => void, primario = true) => <button type="button" disabled={accion.isPending} onClick={onClick} className={primario ? accentBtn : ghostBtn}>{accion.isPending ? <LoaderCircle size={15} className="animate-spin" /> : null}{texto}</button>;
  // Solo aparece cuando la app no reconoció al cliente (o ya se eligió a mano).
  // También cuando hay códigos dudosos: elegir el cliente acota la búsqueda a sus productos.
  const pasoCliente: Item[] = d.orden.mercado === 'Sin identificar' || d.clienteElegido || sinCodigo > 0 ? [{ t: 'Cliente de la OC', hecho: cerrada || !!d.clienteElegido || (d.orden.mercado !== 'Sin identificar' && sinCodigo === 0),
    detalle: d.clienteElegido ? `Cliente: ${d.clienteElegido.cliente}` : '¿De qué cliente es esta OC? Elegilo una vez y la app lo recuerda para las próximas.',
    boton: <ElegirCliente id={id} onListo={refrescar} /> }] : [];
  const descargar = <a href={grupo ? `/api/expo/csv-del-dia/descargar?fecha=${dia.data!.fecha}&cliente=${encodeURIComponent(grupo.codCliente)}` : `/api/orders/${id}/csv`} className={accentBtn}><Download size={15} />{grupo ? `Descargar ${grupo.archivo}` : 'Descargar CSV'}</a>;
  const items: Item[] = [
    ...pasoCliente,
    { t: 'Códigos de producto', hecho: cerrada || sinCodigo === 0, detalle: sinCodigo ? `Elegí el código Worknet de ${plural(sinCodigo, 'producto', 'productos')} (queda aprendido para la próxima).` : undefined, boton: btn('Ir a los productos', () => ir('productos')) },
    { t: 'Datos del CSV', hecho: cerrada || (csv.isSuccess && faltan === 0), detalle: faltan ? `Completá ${plural(faltan, 'dato', 'datos')} en amarillo del CSV.` : undefined, boton: btn('Ir al CSV', () => ir('csv')) },
    { t: 'Fichas técnicas en Loyal', hecho: cerrada || fichas.length === 0,
      detalle: fichas.length ? `Esperando que ${fichas.length === 1 ? 'esté "Cumplida" la ficha de' : 'estén "Cumplida" las fichas de'} ${fichas.map((l) => l.codigo).join(', ')}. Se revisa sola cada 30 min en horario laboral.` : undefined,
      boton: btn('Consultar Loyal ahora', () => accion.mutate({ path: `/orders/${id}/check-loyal` }), false) },
    { t: 'Aprobación', hecho: cerrada, detalle: parejaFrenada ? `OC consolidada con ${d.consolidadaCon!.order_number}: se frenan y se cargan juntas. Falta que esa parte tenga sus fichas "Cumplida".` : sugeridos ? `Revisá los ${sugeridos} datos en naranja del CSV (son sugerencias) y aprobá.` : 'Todo listo: revisá el CSV y aprobá.',
      // Si quedó "bloqueada" aunque las fichas ya estén, primero se vuelve a consultar Loyal (eso la desbloquea).
      boton: s === 'blocked' ? btn('Consultar Loyal y desbloquear', () => accion.mutate({ path: `/orders/${id}/check-loyal` })) : btn('Aprobar OC', () => accion.mutate({ path: `/orders/${id}/approve` })) },
    { t: 'Generar CSV', hecho: ['csv_generated', 'completed'].includes(s), detalle: 'Generá el CSV final.', boton: btn('Generar CSV', () => accion.mutate({ path: `/orders/${id}/csv` })) },
  ];
  // El paso que toca: el primero sin hacer. Mientras se lee el documento no hay nada que hacer.
  // Mientras se calcula el CSV no se marca ningún paso (evita mostrar uno equivocado unos segundos).
  const revisando = !cerrada && d.lineas.length > 0 && csv.isLoading;
  const actual = ['received', 'processing'].includes(s) || revisando ? -1 : items.findIndex((x) => !x.hecho);
  const titulo = s === 'error' ? 'No se pudo leer el documento: revisalo a mano.' : ['received', 'processing'].includes(s) ? 'Leyendo el documento… en un momento aparece todo.'
    : revisando ? 'Revisando la OC…'
    : actual === -1 ? '¡Listo! El CSV está generado: descargalo y cargalo en Worknet.' : items[actual].detalle ?? items[actual].t;
  return <div className="rounded-xl border-2 border-teal-500/60 bg-teal-500/5 p-4">
    <p className="text-xs font-semibold uppercase tracking-wider text-teal-600 dark:text-teal-400">Qué tenés que hacer ahora</p>
    <p className={`mt-1 text-lg font-bold ${strong}`}>{titulo}</p>
    {actual >= 0 ? <div className="mt-3">{items[actual].boton}</div> : ['csv_generated', 'completed'].includes(s) && <div className="mt-3">{descargar}</div>}
    {accion.isError && <p className="mt-2 text-sm text-rose-500">{(accion.error as Error).message}</p>}
    <ol className="mt-4 grid gap-1 text-sm sm:grid-cols-2">{items.map((x, i) => <li key={x.t} className={`flex items-center gap-2 ${i === actual ? `font-semibold ${strong}` : muted}`}>
      {x.hecho ? <CheckCircle2 size={16} className="text-emerald-500" /> : i === actual ? <ArrowRight size={16} className="text-teal-500" /> : <Circle size={16} className="text-slate-400" />}{i + 1}. {x.t}</li>)}</ol>
  </div>;
}

function PanelOrden({ id, onClose }: { id: string; onClose: () => void }) {
  const v = useQuery({ queryKey: ['vista', id], queryFn: () => api<Vista>(`/expo/ordenes/${id}/vista`), refetchInterval: 15000 });
  const p = useQuery({ queryKey: ['pasos', id], queryFn: () => api<{ pasos: Paso[] }>(`/expo/ordenes/${id}/pasos`), refetchInterval: 15000 });
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);
  const icono = (e: Paso['estado']) => e === 'hecho' ? <CheckCircle2 size={16} className="text-emerald-500" /> : e === 'error' ? <XCircle size={16} className="text-rose-500" /> : e === 'en_curso' ? <LoaderCircle size={16} className="text-amber-500" /> : <Circle size={16} className="text-slate-400" />;
  const d = v.data;
  const editable = !!d && !['approved', 'csv_generated', 'completed'].includes(d.orden.status);
  const sinCodigo = d ? d.lineas.filter((l) => l.estado === 'a_confirmar' || l.estado === 'sin_codigo').length : 0;
  return <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true">
    <div className="absolute inset-0 bg-black/50" onClick={onClose} />
    <div className="relative h-full w-full max-w-3xl overflow-y-auto bg-white p-6 shadow-2xl dark:bg-[#0f1a22]">
      <button onClick={onClose} className="absolute right-4 top-4 text-slate-400 hover:text-slate-200" aria-label="Cerrar"><X /></button>
      {!d ? <div className={muted}>Cargando…</div> : <div className="space-y-5">
        <div><h2 className={`pr-8 text-xl font-bold ${strong}`}>{d.orden.order_number || 'OC sin número'} · {d.orden.client || 'Cliente sin identificar'}</h2>
          <p className={`text-sm ${muted}`}>{d.orden.mercado} · recibida {fechaHora(d.orden.received_at)} · {d.orden.formato}</p><ResponsableOc id={id} /></div>
        <ProximoPaso id={id} d={d} />
        {d.correo && <details className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm dark:border-[#1f2f3a] dark:bg-[#0b141b]">
          <summary className="cursor-pointer font-semibold">Correo: {d.correo.asunto ?? '—'}</summary>
          <div className="mt-2"><span className={muted}>De:</span> {d.correo.de ?? '—'}</div>
          {d.correo.adjuntos.length > 0 && <div><span className={muted}>Adjunto:</span> {d.correo.adjuntos.join(', ')}</div>}
          {d.correo.texto && <p className="mt-3 max-h-40 overflow-y-auto whitespace-pre-line border-t border-slate-200 pt-3 dark:border-[#1f2f3a]">{d.correo.texto}</p>}</details>}
        <div id="productos" className="scroll-mt-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><h3 className={`font-semibold ${strong}`}>Productos</h3><VerOriginal docs={d.documentos ?? []} /></div>
          {sinCodigo > 0 && <p className="mb-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-600 dark:text-amber-400">
            {sinCodigo === 1 ? 'Una línea no tiene' : `${sinCodigo} líneas no tienen`} código Worknet seguro: compará con la OC original (botón de arriba) y elegí la opción correcta o escribí el código. Queda aprendido y en el próximo pedido de este cliente se completa solo.</p>}
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead><tr className={`text-left text-[11px] uppercase tracking-wider ${muted}`}>{['Producto en la OC', 'Código Worknet', 'Conf.', 'Cosecha', 'Cajas', 'Precio', 'Estado'].map((h) => <th key={h} className="px-2 py-2 font-semibold">{h}</th>)}</tr></thead>
            <tbody>{d.lineas.map((l) => { const [t, c] = estadoLinea[l.estado] ?? [l.estado, '']; const conf = l.confianza === null ? null : Math.round(l.confianza * 100); return <tr key={l.id} className="border-t border-slate-100 align-top dark:border-[#1c2b36]">
              <td className="px-2 py-2.5"><div className={`font-semibold ${strong}`}>{l.productoOc}</div>{l.codigoOc && l.codigoOc !== l.codigo && <div className={`text-xs ${muted}`}>código del cliente: {l.codigoOc}</div>}</td>
              <td className="px-2 py-2.5 font-mono text-xs">{/^\d{2,5}-\d{2}-\d{3}$/.test(l.codigo) ? l.codigo : l.sugerido ? (l.candidatos.length > 1 ? <span className="font-sans font-semibold text-sky-600" title={l.motivo ?? ''}>¿Cuál es?</span> : <span title={l.motivo ?? ''}>{l.sugerido}?</span>) : '—'}{l.nombreLoyal ? <div className={`font-sans ${strong}`} title={l.productoWorknet ? `Worknet: ${l.productoWorknet}` : undefined}>{l.nombreLoyal}</div> : l.productoWorknet && <div className={`font-sans ${muted}`}>{l.productoWorknet}</div>}
                {(l.estado === 'a_confirmar' || l.estado === 'sin_codigo') && (editable
                  ? <ElegirCodigo orderId={id} lineId={l.id} candidatos={l.candidatos} />
                  : l.candidatos.length > 1 && <div className={`font-sans text-[11px] ${muted}`}>o {l.candidatos.slice(1, 3).map((x) => x.codigo).join(', ')}</div>)}
                {editable && l.estado !== 'a_confirmar' && l.estado !== 'sin_codigo' && <CambiarCodigo orderId={id} lineId={l.id} candidatos={l.candidatos} />}
                {l.motivo?.startsWith('Aprendido') && <div className="font-sans text-[11px] text-emerald-500">aprendido de un pedido anterior</div>}</td>
              <td className="px-2 py-2.5">{conf === null ? <span className={muted}>—</span> : <span className={`rounded px-1.5 py-0.5 text-xs font-bold ${conf >= 80 ? 'bg-emerald-500/15 text-emerald-500' : conf >= 50 ? 'bg-amber-500/15 text-amber-500' : 'bg-rose-500/15 text-rose-500'}`}>{conf}%</span>}</td>
              <td className="px-2 py-2.5">{l.cosecha ?? '—'}</td><td className="px-2 py-2.5">{l.cajas}</td>
              <td className="px-2 py-2.5 whitespace-nowrap">{l.precio === null ? <span className={muted}>—</span> : `${l.moneda ?? ''} ${l.precio}`}{l.origenPrecio === 'historial' && <div className={`text-[11px] ${muted}`}>del histórico</div>}</td>
              <td className="px-2 py-2.5"><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${c}`}>{t}</span>{l.estadoLoyal && <div className={`mt-1 whitespace-nowrap text-xs ${muted}`}>Loyal: {l.estadoLoyal}</div>}</td></tr>; })}</tbody>
          </table></div>
          {!d.lineas.length && <p className={`text-sm ${muted}`}>Todavía no se extrajeron líneas (el documento se está leyendo).</p>}
          <div className="mt-3 flex justify-between border-t border-slate-200 pt-3 text-sm font-semibold dark:border-[#1f2f3a]"><span>Total</span><span>{usd(d.total, d.orden.moneda ?? 'US$')}</span></div>
        </div>
        {d.lineas.length > 0 && <div id="csv" className="scroll-mt-4"><CsvDraftPreview orderId={id} editable={!['approved', 'csv_generated', 'completed'].includes(d.orden.status)} /></div>}
        {/* Historial técnico del agente: plegado, para quien lo quiera ver. */}
        <details className="text-sm"><summary className={`cursor-pointer ${muted}`}>Historial del agente</summary>
          <ul className="mt-2 space-y-1.5">{(p.data?.pasos ?? []).map((x, i) => <li key={i} className="flex items-start gap-2">{icono(x.estado)}<span><span className={x.estado === 'en_curso' ? 'font-semibold text-amber-500' : ''}>{x.paso}</span> <span className={muted}>· {x.detalle}</span></span></li>)}</ul></details>
        <div className="flex flex-wrap gap-2">
          <Link to={`/ordenes/${id}`} className={ghostBtn}><ExternalLink size={15} />Más opciones de la OC</Link>
        </div>
        <p className={`text-xs ${muted}`}>Ninguna OC llega a Worknet sin que una persona la apruebe y cargue el CSV. El agente solo lee: no envía correos, no modifica Loyal ni escribe en el ERP.</p>
      </div>}
    </div>
  </div>;
}

// ───────────────────────── Agentes
export function AgentesPage({ extra }: { extra: React.ReactNode }) {
  const m = useQuery({ queryKey: ['agente-metricas'], queryFn: () => api<any>('/agents/purchase-orders/metricas'), retry: false });
  const actividad = useResumen().data?.actividad ?? [];
  const habilidades = ['Leer el buzón exportorders y los adjuntos', 'Extraer datos de PDF, Excel, Word e imágenes', 'Traducir productos a códigos Worknet con el histórico', 'Consultar fichas en Loyal (solo lectura)', 'Preparar el borrador CSV para Worknet'];
  return <>
    <Titulo titulo="Agentes" sub="Empleados digitales de comercio exterior" />
    <div className="mb-5 grid gap-4 lg:grid-cols-3">
      <section className={`${card} p-5 lg:col-span-2`}>
        <div className="flex items-start justify-between"><div className="flex items-center gap-3"><img src="/expo-ai-agent-icon.png" alt="" className="h-11 w-11 rounded-xl" /><div><h2 className={`font-bold ${strong}`}>Recepción de OC</h2><p className={`text-sm ${muted}`}>Back office COMEX</p></div></div>
          <span className="rounded-full bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-500">Activo</span></div>
        <div className="my-4 grid grid-cols-3 gap-3 text-sm">
          <div><div className={muted}>OC procesadas</div><div className={`text-xl font-bold ${strong}`}>{m.data?.ocProcesadas ?? '—'}</div></div>
          <div><div className={muted}>Sin modelo avanzado</div><div className={`text-xl font-bold ${strong}`}>{m.data?.porcentajeSinIAAvanzada ?? '—'}{m.data?.porcentajeSinIAAvanzada != null ? '%' : ''}</div></div>
          <div><div className={muted}>Última corrida</div><div className={`text-sm font-semibold ${strong}`}>{fechaHora(m.data?.ultimaEjecucion)}</div></div>
        </div>
        <ul className="space-y-1.5 text-sm">{habilidades.map((h) => <li key={h} className="flex items-center gap-2"><CheckCircle2 size={14} className="text-teal-500" />{h}</li>)}</ul>
      </section>
      <section className={`${card} p-5`}><h2 className={`mb-3 font-semibold ${strong}`}>Actividad reciente</h2>
        <ul className="space-y-2 text-sm">{actividad.slice(0, 6).map((a, i) => <li key={i} className="flex justify-between gap-2"><span>{a.texto}</span><span className={`text-xs ${muted}`}>{hora(a.cuando)}</span></li>)}</ul></section>
    </div>
    {extra}
  </>;
}

// ───────────────────────── Integraciones
export function IntegracionesPage({ extra }: { extra: React.ReactNode }) {
  const esAdmin = useEsAdmin();
  const i = useQuery({ queryKey: ['integrations'], queryFn: () => api<Record<string, any>>('/integrations') });
  const h = useQuery({ queryKey: ['historial-estado'], queryFn: () => api<{ productos: number; clientes: number; hasta: string | null; fuente: string | null }>('/expo/historial-estado') });
  const f = useQuery({ queryKey: ['formato-worknet'], queryFn: () => api<{ validadoEnWorknet: boolean; historial: { fuentes: number; filas: number } }>('/expo/formato-worknet') });
  const est = (s?: string) => s === 'connected' ? ['Conectado', 'bg-emerald-500/15 text-emerald-500'] : s === 'stale' ? ['Atrasado', 'bg-amber-500/15 text-amber-500'] : s?.includes('configured') ? ['Configurado', 'bg-sky-500/15 text-sky-500'] : s === 'error' ? ['Error', 'bg-rose-500/15 text-rose-500'] : ['Pendiente de IT', 'bg-amber-500/15 text-amber-500'];
  const items = [
    { icon: Mail, t: 'Buzón exportorders@catenazapata.com', d: i.data?.graphSource === 'outlook' ? `Lector de Outlook (en una PC con el buzón abierto). Solo lectura: no envía, no responde, no mueve ni marca correos.${i.data?.graphLastCheck ? ' Última lectura: ' + fechaHora(i.data.graphLastCheck.started_at) + '.' : ''}` : i.data?.graphSource === 'graph' ? 'Microsoft Graph, solo lectura del buzón.' : 'Sin lectura automática: falta el permiso de IT o instalar el lector de Outlook. Mientras tanto: Importar correo.', e: est(i.data?.graph === 'configured_not_verified' && i.data?.graphSource === 'outlook' ? 'configured' : i.data?.graph) },
    { icon: ShieldCheck, t: 'Loyal · fichas técnicas', d: 'Consulta por código si la ficha está aprobada y en qué paso. Solo lectura.', e: est(i.data?.loyal === 'pending_official_api' ? 'pending' : i.data?.loyal) },
    { icon: FileSpreadsheet, t: 'Worknet · CSV de pedidos', d: `Formato de 21 columnas. ${f.data?.validadoEnWorknet ? 'Validado con una importación real.' : 'Falta registrar una prueba de importación.'} La carga la hace una persona.`, e: f.data?.validadoEnWorknet ? ['Validado', 'bg-emerald-500/15 text-emerald-500'] : ['Carga manual', 'bg-sky-500/15 text-sky-500'] },
    { icon: Database, t: 'Histórico de pedidos (allocations)', d: h.data?.productos ? `${h.data.productos.toLocaleString('es-AR')} productos y ${h.data.clientes} clientes, hasta ${h.data.hasta ?? '—'}. Traduce productos y completa precios sin IA.` : 'Sin cargar.', e: h.data?.productos ? ['Cargado', 'bg-emerald-500/15 text-emerald-500'] : ['Pendiente', 'bg-amber-500/15 text-amber-500'] },
    { icon: FileSpreadsheet, t: 'CSV Worknet hechos a mano', d: `${f.data?.historial.fuentes ?? 0} archivos, ${f.data?.historial.filas ?? 0} filas: datos fijos de cada cliente (destino, condición, lista, incoterm).`, e: (f.data?.historial.fuentes ?? 0) > 0 ? ['Cargado', 'bg-emerald-500/15 text-emerald-500'] : ['Pendiente', 'bg-amber-500/15 text-amber-500'] },
    { icon: KeyRound, t: 'Acceso BESA (cuenta de la empresa)', d: 'Solo usuarios habilitados por IT. Los permisos se dan y se quitan desde el acceso central.', e: ['Conectado', 'bg-emerald-500/15 text-emerald-500'] },
  ];
  return <>
    <Titulo titulo="Integraciones" sub="Conexiones del agente y su estado real" />
    <div className="mb-6 grid gap-4 md:grid-cols-2">{items.map((x) => <div key={x.t} className={`${card} flex gap-4 p-5`}>
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-400/15 text-teal-600 dark:text-teal-300"><x.icon size={19} /></div>
      <div className="flex-1"><div className="flex items-start justify-between gap-2"><h2 className={`font-semibold ${strong}`}>{x.t}</h2><span className={`whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ${x.e[1]}`}>{x.e[0]}</span></div><p className={`mt-1 text-sm ${muted}`}>{x.d}</p></div></div>)}</div>
    {/* Carga de historiales, allocations y formato Worknet: solo administradores. */}
    {esAdmin && extra}
  </>;
}

// ───────────────────────── Apps (accesos + administración)
export function AppsPage() {
  const apps = [
    { to: '/ordenes', t: 'Bandeja de OC', d: 'Órdenes recibidas, estado y borrador Worknet', i: Inbox },
    { to: '/fichas', t: 'Tablero de fichas', d: 'Fichas que frenan órdenes, por etapa', i: FileCheck2 },
    { to: '/ahorro', t: 'Reporte de ahorro', d: 'Horas liberadas y supuestos', i: PiggyBank },
  ];
  const admin = [['/documentos', 'Documentos'], ['/fuentes-comerciales', 'Fuentes comerciales'], ['/maestro-productos', 'Maestro de productos'], ['/listas-precios', 'Listas de precios'], ['/ejecuciones', 'Ejecuciones'], ['/auditoria', 'Auditoría'], ['/configuracion', 'Configuración']];
  return <>
    <Titulo titulo="Apps" sub="Accesos rápidos" />
    <div className="mb-8 grid gap-4 md:grid-cols-3">{apps.map((a) => <Link key={a.to} to={a.to} className={`${card} block p-6 hover:ring-1 hover:ring-teal-400/50`}><a.i className="text-teal-500" /><h2 className={`mt-3 font-semibold ${strong}`}>{a.t}</h2><p className={`mt-1 text-sm ${muted}`}>{a.d}</p></Link>)}</div>
    <h2 className={`mb-3 text-sm font-semibold uppercase tracking-wider ${muted}`}>Administración</h2>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{admin.map(([to, t]) => <Link key={to} to={to} className={`${card} flex items-center justify-between px-4 py-3 text-sm hover:ring-1 hover:ring-teal-400/50`}><span>{t}</span><ArrowRight size={14} className={muted} /></Link>)}</div>
  </>;
}

export function AgentesExtra() { return <MetricasAgenteOC />; }
export function IntegracionesExtra() { return <><CargarAllocations /><FormatoWorknet /><CargarHistorialWorknet /></>; }
