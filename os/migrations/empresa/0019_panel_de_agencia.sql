-- Panel de agencia: lo que el plan permite, la entrada de soporte con permiso,
-- las novedades, los errores a la vista y las plantillas. Solo agrega.

-- En cada negocio: lo que su plan incluye (módulos, personas, IA). Lo escribe
-- SOLO quien lo alquila; el negocio no tiene ninguna acción que lo cambie.
ALTER TABLE empresa ADD COLUMN plan TEXT NOT NULL DEFAULT '';

-- Cada vez que Soporte pide entrar: quién lo pidió, quién lo permitió, hasta
-- cuándo, y cuántas veces entró. No se borra.
CREATE TABLE soporte_entradas (
  id                 TEXT    PRIMARY KEY,
  motivo             TEXT    NOT NULL DEFAULT '',
  pedida_por         TEXT    NOT NULL DEFAULT '',
  estado             TEXT    NOT NULL DEFAULT 'pedida' CHECK (estado IN ('pedida', 'permitida', 'negada', 'terminada')),
  pedida_en          INTEGER NOT NULL,
  resuelta_por       TEXT,
  resuelta_en        INTEGER,
  vence_en           INTEGER,
  pase_hash          TEXT,
  pase_vence         INTEGER,
  veces              INTEGER NOT NULL DEFAULT 0,
  ultima_entrada_en  INTEGER,
  terminada_en       INTEGER
);
CREATE INDEX soporte_entradas_estado ON soporte_entradas (estado, pedida_en);
CREATE TRIGGER soporte_entrada_no_se_borra BEFORE DELETE ON soporte_entradas
BEGIN SELECT RAISE(ABORT, 'las entradas de soporte no se borran'); END;

-- Lo nuevo del sistema, contado por quien lo alquila.
CREATE TABLE novedades (
  id            TEXT    PRIMARY KEY,
  titulo        TEXT    NOT NULL,
  texto         TEXT    NOT NULL DEFAULT '',
  enlace        TEXT,
  publicada_en  INTEGER NOT NULL,
  por           TEXT    NOT NULL DEFAULT '',
  negocios      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX novedades_en ON novedades (publicada_en);

-- Las fallas del sistema (no las del usuario): dónde y qué, sin datos del negocio.
CREATE TABLE errores_del_sistema (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  en       INTEGER NOT NULL,
  metodo   TEXT    NOT NULL DEFAULT '',
  ruta     TEXT    NOT NULL DEFAULT '',
  mensaje  TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX errores_del_sistema_en ON errores_del_sistema (en);

-- ── Lo que sigue solo se llena en la empresa que alquila el sistema ───────
-- Lo que cada plan incluye. modulos NULL = todos; usuarios NULL = sin tope.
ALTER TABLE planes_alquiler ADD COLUMN modulos     TEXT;
ALTER TABLE planes_alquiler ADD COLUMN usuarios    INTEGER;
ALTER TABLE planes_alquiler ADD COLUMN ia_incluida INTEGER NOT NULL DEFAULT 0;
ALTER TABLE planes_alquiler ADD COLUMN ia_tope     INTEGER;   -- centavos al mes

CREATE TABLE plantillas_de_negocio (
  id           TEXT    PRIMARY KEY,
  nombre       TEXT    NOT NULL,
  descripcion  TEXT    NOT NULL DEFAULT '',
  modo         TEXT    NOT NULL CHECK (modo IN ('productos', 'servicios', 'ambos')),
  modulos      TEXT    NOT NULL DEFAULT '[]',
  activa       INTEGER NOT NULL DEFAULT 1,
  creada_en    INTEGER NOT NULL
);
ALTER TABLE altas_de_negocio ADD COLUMN plantilla_id TEXT;
