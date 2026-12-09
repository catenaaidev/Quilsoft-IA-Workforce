import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, type Actor } from './api';

/** Rol del usuario actual (viene del acceso central BESA). Comparte la consulta ['me'] con el resto de la app. */
export function useActor() {
  return useQuery({ queryKey: ['me'], queryFn: () => api<{ actor: Actor; environment: string }>('/me'), retry: false, staleTime: 60000 });
}
export function useEsAdmin(): boolean {
  return useActor().data?.actor.role === 'admin';
}

/**
 * Pantallas de administración. Ocultarlas es comodidad, no seguridad: la API igual exige el permiso de
 * administrador en cada acción. Un usuario que entra por el link ve un aviso en vez de la pantalla.
 */
export function SoloAdmin({ children }: { children: ReactNode }) {
  const me = useActor();
  if (me.isLoading) return <p className="p-6 text-sm text-slate-500">Cargando…</p>;
  if (me.data?.actor.role === 'admin') return <>{children}</>;
  return <div className="mx-auto mt-10 max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center dark:border-[#1f2f3a] dark:bg-[#0f1a22]">
    <h1 className="text-lg font-bold">Esta pantalla es para administradores</h1>
    <p className="mt-2 text-sm text-slate-500">Si necesitás algo de acá, pedíselo a un administrador.</p>
    <Link to="/ordenes" className="mt-4 inline-block rounded-lg bg-teal-600 px-4 py-2 text-sm font-semibold text-white">Ir a Órdenes de compra</Link>
  </div>;
}
