-- EXPO AI Agent: correcciones que una persona hace sobre el borrador CSV Worknet.
-- Migración ADITIVA. fila = -1 aplica a toda la OC; columna = índice interno (0..21).
CREATE TABLE IF NOT EXISTS borrador_ajustes (
  order_id TEXT NOT NULL REFERENCES orders(id),
  fila INTEGER NOT NULL,
  columna INTEGER NOT NULL CHECK (columna BETWEEN 0 AND 21),
  valor TEXT NOT NULL,
  actor TEXT NOT NULL,
  actualizado TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (order_id, fila, columna)
);
