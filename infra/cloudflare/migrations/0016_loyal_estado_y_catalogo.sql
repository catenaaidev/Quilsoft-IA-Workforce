-- Estado de Loyal QMS visible en el tablero de fichas (solo lectura: Loyal sigue siendo la fuente oficial).
ALTER TABLE fichas_seguimiento ADD COLUMN loyal_state TEXT;
ALTER TABLE fichas_seguimiento ADD COLUMN loyal_checked_at TEXT;

-- Catálogo de fichas de producto leído de Loyal QMS (Acciones con código Worknet, p. ej. 5974-25-248).
-- Se recorre de noche en modo lectura. Sirve para reconocer productos de las OC. Migración ADITIVA.
CREATE TABLE IF NOT EXISTS catalogo_loyal (
  codigo TEXT PRIMARY KEY,
  titulo TEXT NOT NULL,
  sufijo_cliente TEXT,
  estado TEXT,
  cumplida INTEGER NOT NULL DEFAULT 0 CHECK (cumplida IN (0, 1)),
  loyal_id TEXT,
  actualizado TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_catalogo_loyal_sufijo ON catalogo_loyal(sufijo_cliente);

-- Registro de cada recorrido del catálogo (para mostrar "actualizado hace…" y diagnosticar).
CREATE TABLE IF NOT EXISTS catalogo_loyal_corridas (
  id TEXT PRIMARY KEY,
  inicio TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  fin TEXT,
  paginas INTEGER NOT NULL DEFAULT 0,
  fichas INTEGER NOT NULL DEFAULT 0,
  error TEXT
);
