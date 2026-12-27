-- Primer día: códigos de respaldo para entrar sin el teléfono, y la clave
-- temporal que se cambia al entrar.
ALTER TABLE usuarios ADD COLUMN debe_cambiar_clave INTEGER NOT NULL DEFAULT 0;

CREATE TABLE codigos_respaldo (
  hash        TEXT    PRIMARY KEY,
  usuario_id  TEXT    NOT NULL REFERENCES usuarios(id),
  usado_en    INTEGER,
  creado_en   INTEGER NOT NULL
);
CREATE INDEX idx_codigos_respaldo_usuario ON codigos_respaldo (usuario_id, usado_en);
