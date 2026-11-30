-- EXPO AI Agent: seguimiento interno de fichas técnicas, supuestos de ahorro.
-- Migración ADITIVA: solo crea tablas nuevas. No modifica datos existentes.

-- Seguimiento interno del circuito de una ficha técnica (producto + cliente).
-- No reemplaza a Loyal: cuando la API oficial esté disponible, Loyal es la fuente de verdad
-- del estado de la ficha. Este tablero registra quién la está moviendo y desde cuándo.
CREATE TABLE IF NOT EXISTS fichas_seguimiento (
  id TEXT PRIMARY KEY,
  sku TEXT NOT NULL,
  client_code TEXT,
  product_name TEXT,
  stage TEXT NOT NULL DEFAULT 'back_office' CHECK (stage IN ('back_office','diseno','legales','insumos','aprobacion','completa')),
  owner TEXT,
  stage_since TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  notes TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (sku)
);
CREATE INDEX IF NOT EXISTS idx_fichas_stage ON fichas_seguimiento(stage, stage_since);

-- Historial de cada ficha (cambios de etapa, pedidos a Diseño, notas). Solo se agrega.
CREATE TABLE IF NOT EXISTS fichas_eventos (
  id TEXT PRIMARY KEY,
  ficha_id TEXT NOT NULL REFERENCES fichas_seguimiento(id),
  kind TEXT NOT NULL CHECK (kind IN ('creada','etapa','pedido_diseno','nota')),
  from_stage TEXT,
  to_stage TEXT,
  detail TEXT,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_fichas_eventos_ficha ON fichas_eventos(ficha_id, created_at);

-- Parámetros que carga un administrador (p. ej. supuestos de ahorro). Sin valores por defecto
-- inventados: si no están cargados, la pantalla lo dice.
CREATE TABLE IF NOT EXISTS expo_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
