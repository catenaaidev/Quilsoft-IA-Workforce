-- Estado de la ficha tal como figura en Loyal QMS (por ejemplo "Cumplida" o "Verificada Efectiva"),
-- guardado en cada consulta para que el equipo vea en qué etapa está. Solo informativo:
-- la aprobación sigue dependiendo de technical_status (únicamente "Cumplida" aprueba).
ALTER TABLE order_lines ADD COLUMN loyal_state TEXT;
