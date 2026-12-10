import type { Bindings } from './types';

/**
 * OC consolidadas: la misma orden partida en dos, una por depósito, con el número terminado en V (Vista Flores)
 * y en J (Junín), p. ej. MD2AR265582-0776115V y MD2AR265582-0776115J. Se cargan juntas: si una parte tiene un
 * producto sin ficha aprobada, se frenan las dos.
 */
export function baseConsolidada(numero: string | null | undefined): { base: string; letra: 'V' | 'J' } | null {
  const m = /^(.*\d)\s*([VJ])$/i.exec(String(numero ?? '').trim());
  return m ? { base: m[1].toUpperCase(), letra: m[2].toUpperCase() as 'V' | 'J' } : null;
}

export type Pareja = { id: string; order_number: string; status: string };

/** La otra mitad de una OC consolidada (si existe). */
export async function parejaConsolidada(env: Bindings, orderId: string): Promise<Pareja | null> {
  const o = await env.DB.prepare('SELECT order_number FROM orders WHERE id = ?').bind(orderId).first<{ order_number: string | null }>();
  const b = baseConsolidada(o?.order_number);
  if (!b) return null;
  const otra = b.base + (b.letra === 'V' ? 'J' : 'V');
  return await env.DB.prepare("SELECT id, order_number, status FROM orders WHERE id <> ? AND upper(trim(order_number)) = ? ORDER BY received_at DESC LIMIT 1")
    .bind(orderId, otra).first<Pareja>() ?? null;
}

/** Estados en los que la otra mitad todavía no se puede cargar. */
export const PAREJA_FRENADA = ['received', 'processing', 'blocked', 'error'];
