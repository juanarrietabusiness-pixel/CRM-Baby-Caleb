-- Apariencia: cada persona escoge claro, oscuro o como su equipo.
ALTER TABLE usuarios ADD COLUMN tema TEXT NOT NULL DEFAULT 'oscuro' CHECK (tema IN ('oscuro', 'claro', 'equipo'));

-- Avisos en el teléfono (web push). Las llaves con que este negocio firma sus
-- avisos: la privada va cifrada con la llave maestra del Worker.
CREATE TABLE push_llaves (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  publica         TEXT    NOT NULL,
  privada_cifrada TEXT    NOT NULL,
  creada_en       INTEGER NOT NULL
);

-- Un renglón por navegador donde alguien encendió los avisos.
CREATE TABLE push_equipos (
  id          TEXT    PRIMARY KEY,
  usuario_id  TEXT    NOT NULL REFERENCES usuarios(id),
  endpoint    TEXT    NOT NULL UNIQUE,
  p256dh      TEXT    NOT NULL,
  auth        TEXT    NOT NULL,
  nombre      TEXT    NOT NULL DEFAULT '',
  creado_en   INTEGER NOT NULL,
  ultimo_en   INTEGER
);
CREATE INDEX idx_push_equipos_usuario ON push_equipos (usuario_id);

-- Cada aviso sale una vez al teléfono. Los de antes no: ya se vieron.
ALTER TABLE avisos ADD COLUMN push TEXT NOT NULL DEFAULT 'pendiente';
UPDATE avisos SET push = 'no_aplica';
CREATE INDEX idx_avisos_push ON avisos (creado_en) WHERE push = 'pendiente';
