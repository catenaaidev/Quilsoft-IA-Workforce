-- Responsable de cada OC. Sin fila en oc_asignada, el responsable sale de "Mis clientes" (usuario_clientes) por mercado.
-- Una persona puede pasar la OC a otro usuario de la app; queda registrado quién, cuándo y por qué. Migración ADITIVA.
CREATE TABLE IF NOT EXISTS usuarios_app (
  subject TEXT PRIMARY KEY,
  nombre TEXT NOT NULL,
  visto TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS oc_asignada (
  order_id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  por TEXT NOT NULL,
  nota TEXT,
  actualizado TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_oc_asignada_subject ON oc_asignada(subject);
