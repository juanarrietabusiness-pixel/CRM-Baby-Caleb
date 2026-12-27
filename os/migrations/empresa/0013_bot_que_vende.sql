-- El bot que vende.
-- Lo que dijo el cliente en una nota de voz, escrito. El texto del mensaje no
-- se toca (está congelado): la transcripción va aparte.
ALTER TABLE mensajes ADD COLUMN transcripcion TEXT;

-- Seguimiento a quien no respondió: cuántos se le han mandado desde la última
-- vez que escribió, y cuándo fue el último.
ALTER TABLE conversaciones ADD COLUMN seguimientos INTEGER NOT NULL DEFAULT 0;
ALTER TABLE conversaciones ADD COLUMN seguimiento_en INTEGER;
