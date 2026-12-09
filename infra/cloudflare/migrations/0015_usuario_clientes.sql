-- "Mis clientes": cada usuario elige los mercados/clientes que atiende y la bandeja le muestra primero lo suyo.
-- Es una preferencia de vista, NO un permiso: cualquiera puede ver "Todas". Migración ADITIVA.
CREATE TABLE IF NOT EXISTS usuario_clientes (
  actor_subject TEXT NOT NULL,
  mercado TEXT NOT NULL,
  creado TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (actor_subject, mercado)
);
CREATE INDEX IF NOT EXISTS idx_usuario_clientes_mercado ON usuario_clientes(mercado);
