import type { Bindings } from './types';

/**
 * "¿De qué cliente es esta OC?": cuando la OC no identifica al cliente de Catena (p. ej. llega de un distribuidor
 * con códigos propios), una persona lo elige y queda aprendido por el nombre que figura en la OC o, si no trae
 * nombre, por el remitente del correo. La próxima OC igual se asigna sola.
 */
const normalizar = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toUpperCase().replace(/[^A-Z0-9@.]+/g, ' ').trim().slice(0, 150);

export async function clavesDeOrden(env: Bindings, orderId: string): Promise<string[]> {
  const o = await env.DB.prepare('SELECT client FROM orders WHERE id = ?').bind(orderId).first<{ client: string | null }>();
  const correo = await env.DB.prepare('SELECT sender_address FROM received_emails WHERE order_id = ? LIMIT 1').bind(orderId).first<{ sender_address: string | null }>().catch(() => null);
  // La propia OC primero (vale aunque no traiga nombre ni correo); después lo que sirve para la próxima.
  const claves: string[] = ['orden:' + orderId];
  // "Esmeralda/Catena" en el campo cliente es el proveedor, no el cliente: no sirve como clave.
  if (o?.client?.trim() && !/ESMERALDA|CATENA/i.test(o.client)) claves.push('nombre:' + normalizar(o.client));
  if (correo?.sender_address?.trim()) claves.push('correo:' + correo.sender_address.trim().toLowerCase().slice(0, 150));
  return claves;
}

export type ClienteElegido = { sufijo: string; cliente: string; clave: string };

export async function clienteAprendido(env: Bindings, orderId: string): Promise<ClienteElegido | null> {
  try {
    for (const clave of await clavesDeOrden(env, orderId)) {
      const r = await env.DB.prepare('SELECT sufijo, cliente FROM cliente_aprendido WHERE clave = ?').bind(clave).first<{ sufijo: string; cliente: string }>();
      if (r) return { ...r, clave };
    }
  } catch { /* antes de la migración 0017 */ }
  return null;
}

/** Guarda la elección para todas las claves de la OC (nombre y remitente). Devuelve las claves usadas. */
export async function guardarClienteAprendido(env: Bindings, orderId: string, sufijo: string, cliente: string, actor: string): Promise<string[]> {
  const claves = await clavesDeOrden(env, orderId);
  if (claves.length) await env.DB.batch(claves.map((clave) => env.DB.prepare(
    `INSERT INTO cliente_aprendido(clave, sufijo, cliente, actor, veces, actualizado) VALUES (?, ?, ?, ?, 1, CURRENT_TIMESTAMP)
     ON CONFLICT(clave) DO UPDATE SET sufijo = excluded.sufijo, cliente = excluded.cliente, actor = excluded.actor, veces = cliente_aprendido.veces + 1, actualizado = CURRENT_TIMESTAMP`,
  ).bind(clave, sufijo, cliente, actor)));
  return claves;
}
