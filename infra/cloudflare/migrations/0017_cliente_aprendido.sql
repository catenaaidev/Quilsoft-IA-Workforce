-- "¿De qué cliente es esta OC?": cuando la app no identifica al cliente, una persona lo elige y queda aprendido.
-- clave = nombre del cliente tal como viene en la OC (normalizado) o "correo:<remitente>" si la OC no trae nombre.
-- Migración ADITIVA.
CREATE TABLE IF NOT EXISTS cliente_aprendido (
  clave TEXT PRIMARY KEY,
  sufijo TEXT NOT NULL CHECK (length(sufijo) = 3),
  cliente TEXT NOT NULL,
  actor TEXT NOT NULL,
  veces INTEGER NOT NULL DEFAULT 1,
  actualizado TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
