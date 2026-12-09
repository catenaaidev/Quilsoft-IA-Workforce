-- Depósito que indica la propia OC para cada línea: 77 (Vista Flores) o 15 (Junín).
-- Tiene prioridad sobre el historial al armar el CSV Worknet. Migración ADITIVA.
ALTER TABLE order_lines ADD COLUMN deposit TEXT CHECK (deposit IS NULL OR deposit IN ('77', '15'));
