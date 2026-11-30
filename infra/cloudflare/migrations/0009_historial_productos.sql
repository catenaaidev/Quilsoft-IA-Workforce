-- EXPO AI Agent: diccionario de productos y clientes aprendido del histórico de pedidos
-- ("allocations"), y resultado de la coincidencia por línea. Migración ADITIVA.

-- Un registro por código Worknet, con el último dato conocido.
CREATE TABLE IF NOT EXISTS historial_productos (
  codigo TEXT PRIMARY KEY,
  sufijo TEXT NOT NULL,          -- últimos dígitos del código = cliente (p. ej. 247 = Gallo)
  base TEXT NOT NULL,            -- primera parte del código (producto)
  cosecha TEXT,
  producto TEXT NOT NULL,        -- descripción corta Worknet
  marca TEXT,
  variedad TEXT,
  cliente TEXT,
  pais TEXT,
  ultimo_precio REAL,
  moneda TEXT,
  ultima_fecha TEXT,
  veces INTEGER NOT NULL DEFAULT 0,
  deposito TEXT,                 -- 77 (Vista Flores) o 15 (Junín), el más frecuente
  fuente TEXT NOT NULL,
  actualizado TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_historial_productos_sufijo ON historial_productos(sufijo, cosecha);

-- Clientes del histórico con su sufijo de código.
CREATE TABLE IF NOT EXISTS historial_clientes (
  cliente TEXT NOT NULL,
  sufijo TEXT NOT NULL,
  pais TEXT,
  veces INTEGER NOT NULL DEFAULT 0,
  ultima_fecha TEXT,
  PRIMARY KEY (cliente, sufijo)
);

-- Resultado de la coincidencia de cada línea de OC con el diccionario (sin IA).
ALTER TABLE order_lines ADD COLUMN client_sku TEXT;          -- texto/código tal como vino en la OC
ALTER TABLE order_lines ADD COLUMN match_code TEXT;          -- código Worknet sugerido
ALTER TABLE order_lines ADD COLUMN match_confidence REAL;    -- 0 a 1
ALTER TABLE order_lines ADD COLUMN match_candidates TEXT;    -- JSON con alternativas cuando es ambiguo
ALTER TABLE order_lines ADD COLUMN price_source TEXT;        -- 'oc' | 'historial'
