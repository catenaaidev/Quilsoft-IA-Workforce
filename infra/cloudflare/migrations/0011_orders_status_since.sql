-- EXPO AI Agent: desde cuándo está cada OC en su estado actual (tablero "en qué paso y hace cuánto").
-- Migración ADITIVA: agrega una columna nullable y dos triggers. No borra ni cambia datos existentes
-- salvo completar la columna nueva.

ALTER TABLE orders ADD COLUMN status_since TEXT;

-- OC existentes: no hay historial confiable del último cambio de estado; se usa la última
-- modificación registrada (o la recepción). Es una aproximación y se documenta como tal.
UPDATE orders SET status_since = COALESCE(updated_at, received_at, CURRENT_TIMESTAMP) WHERE status_since IS NULL;

CREATE INDEX IF NOT EXISTS idx_orders_status_since ON orders(status, status_since);

-- OC nuevas: entran en su primer estado al recibirse.
CREATE TRIGGER IF NOT EXISTS trg_orders_status_since_insert
AFTER INSERT ON orders
WHEN NEW.status_since IS NULL
BEGIN
  UPDATE orders SET status_since = COALESCE(NEW.received_at, CURRENT_TIMESTAMP) WHERE id = NEW.id;
END;

-- Cualquier cambio de estado (venga de la API, la cola o el workflow) reinicia el reloj.
-- Si el estado no cambia (p. ej. una corrección que deja la OC en revisión) el reloj sigue.
CREATE TRIGGER IF NOT EXISTS trg_orders_status_since_update
AFTER UPDATE OF status ON orders
WHEN NEW.status IS NOT OLD.status
BEGIN
  UPDATE orders SET status_since = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;
