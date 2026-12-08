-- EXPO AI Agent: equivalencias aprendidas entre el código (o texto) que usa el cliente en su OC
-- y el código Worknet. Se cargan cuando una persona elige o escribe el código en el panel de la OC
-- y se aplican solas en los pedidos siguientes de ese cliente. Migración ADITIVA.
CREATE TABLE IF NOT EXISTS equivalencias_producto (
  cliente TEXT NOT NULL,            -- código de cliente Worknet de la OC (p. ej. 987248EXP); '' si no se identificó
  codigo_cliente TEXT NOT NULL,     -- código o texto del producto tal como vino en la OC, normalizado
  codigo_worknet TEXT NOT NULL,
  descripcion TEXT,                 -- texto del producto en la OC (referencia)
  actor TEXT NOT NULL,
  veces INTEGER NOT NULL DEFAULT 1,
  actualizado TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (cliente, codigo_cliente)
);
CREATE INDEX IF NOT EXISTS idx_equivalencias_codigo_cliente ON equivalencias_producto(codigo_cliente);
