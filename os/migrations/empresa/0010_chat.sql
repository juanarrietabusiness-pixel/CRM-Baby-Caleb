-- Etapa 2: el chat.
-- La foto, la nota de voz o el PDF que mandó el cliente, guardado en el R2 de la empresa.
ALTER TABLE mensajes ADD COLUMN archivo_id TEXT;

-- Textos listos para contestar con un toque.
CREATE TABLE respuestas_rapidas (
  id             TEXT    PRIMARY KEY,
  titulo         TEXT    NOT NULL,
  texto          TEXT    NOT NULL,
  creado_por     TEXT    NOT NULL,
  creado_en      INTEGER NOT NULL,
  actualizado_en INTEGER NOT NULL
);
CREATE UNIQUE INDEX respuestas_rapidas_titulo ON respuestas_rapidas (titulo COLLATE NOCASE);
