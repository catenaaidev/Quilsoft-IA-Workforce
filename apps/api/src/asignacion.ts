import type { Bindings } from './types';

export type Persona = { subject: string; nombre: string };
/** Responsable de una OC: elegido por una persona (asignada) o deducido de "Mis clientes" por mercado. */
export type Responsable = { personas: Persona[]; asignada: boolean; nota: string | null; por: string | null };

/** Registra al usuario en la lista de "usuarios de la app" (a quienes se les puede pasar una OC). */
export async function registrarUsuario(env: Bindings, subject: string, nombre: string) {
  await env.DB.prepare(`INSERT INTO usuarios_app(subject, nombre, visto) VALUES (?, ?, datetime('now'))
      ON CONFLICT(subject) DO UPDATE SET nombre = excluded.nombre, visto = excluded.visto`).bind(subject, nombre || subject).run().catch(() => undefined);
}

export async function usuariosApp(env: Bindings): Promise<Persona[]> {
  const r = await env.DB.prepare('SELECT subject, nombre FROM usuarios_app ORDER BY nombre COLLATE NOCASE').all<Persona>().catch(() => ({ results: [] as Persona[] }));
  return r.results ?? [];
}

/** Calcula el responsable de cada OC. Sin tablas (migración pendiente) devuelve un mapa vacío. */
export async function responsables(env: Bindings, ordenes: { id: string; mercado: string }[]): Promise<Map<string, Responsable>> {
  const out = new Map<string, Responsable>();
  try {
    const [usuarios, asignadas, porMercado] = await Promise.all([
      usuariosApp(env),
      env.DB.prepare('SELECT order_id, subject, por, nota FROM oc_asignada').all<{ order_id: string; subject: string; por: string; nota: string | null }>().then((r) => r.results ?? []),
      env.DB.prepare('SELECT actor_subject, mercado FROM usuario_clientes').all<{ actor_subject: string; mercado: string }>().then((r) => r.results ?? []),
    ]);
    const nombre = new Map(usuarios.map((u) => [u.subject, u.nombre]));
    const persona = (s: string): Persona => ({ subject: s, nombre: nombre.get(s) ?? s });
    const mercado = new Map<string, string[]>();
    for (const x of porMercado) mercado.set(x.mercado, [...(mercado.get(x.mercado) ?? []), x.actor_subject]);
    const asig = new Map(asignadas.map((a) => [a.order_id, a]));
    for (const o of ordenes) {
      const a = asig.get(o.id);
      if (a) out.set(o.id, { personas: [persona(a.subject)], asignada: true, nota: a.nota, por: nombre.get(a.por) ?? a.por });
      else out.set(o.id, { personas: (mercado.get(o.mercado) ?? []).map(persona), asignada: false, nota: null, por: null });
    }
  } catch { /* tablas aún no creadas: sin responsables */ }
  return out;
}

export async function asignarOrden(env: Bindings, orderId: string, subject: string, por: string, nota: string | null) {
  await env.DB.prepare(`INSERT INTO oc_asignada(order_id, subject, por, nota, actualizado) VALUES (?, ?, ?, ?, datetime('now'))
      ON CONFLICT(order_id) DO UPDATE SET subject = excluded.subject, por = excluded.por, nota = excluded.nota, actualizado = excluded.actualizado`)
    .bind(orderId, subject, por, nota).run();
}
