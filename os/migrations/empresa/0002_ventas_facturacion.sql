-- Juancito Ads OS · ventas, facturación, cobros, igualas y gastos (fase 1)
--
-- Las siete reglas de facturas y pagos viven AQUÍ, en la base, y no solo en
-- el código: aunque una acción tuviera un error, la base no deja romperlas.
--   1. Borrador se edita; publicada se congela; se corrige con nota de crédito.
--   2. Número sin huecos, tomado en la misma transacción (al publicar).
--   3. Nada se borra: se anula con motivo.
--   4. Cierre de mes: lo de la fecha de bloqueo o antes ya no cambia.
--   5. Bitácora que solo se agrega (0001).
--   6. Un cobro lo valida una persona (Caja, Gerencia o Administración).
--   7. Roles fijos (0001) y freno de emergencia (ajustes.sistema.freno).

INSERT INTO secuencias (serie, prefijo, relleno) VALUES
  ('venta', 'VEN-', 5),
  ('factura', 'FAC-', 6),
  ('nota_credito', 'NC-', 6),
  ('cobro', 'REC-', 6),
  ('gasto', 'GAS-', 5);

-- ── Ventas: cotización → confirmada → facturada ───────────────────────────
CREATE TABLE ventas (
  id                  TEXT    PRIMARY KEY,
  numero              TEXT    NOT NULL UNIQUE,
  contacto_id         TEXT    NOT NULL REFERENCES contactos (id),
  vendedor_id         TEXT,
  estado              TEXT    NOT NULL DEFAULT 'cotizacion'
                      CHECK (estado IN ('cotizacion', 'enviada', 'confirmada', 'facturada', 'cancelada')),
  fecha               TEXT    NOT NULL,
  valida_hasta        TEXT,
  subtotal            INTEGER NOT NULL DEFAULT 0,
  descuento           INTEGER NOT NULL DEFAULT 0,
  itbms               INTEGER NOT NULL DEFAULT 0,
  total               INTEGER NOT NULL DEFAULT 0,
  nota                TEXT    NOT NULL DEFAULT '',
  origen              TEXT    NOT NULL DEFAULT 'panel',
  factura_id          TEXT,
  motivo_cancelacion  TEXT,
  creada_por          TEXT,
  creada_en           INTEGER NOT NULL,
  actualizada_en      INTEGER NOT NULL
);
CREATE INDEX ventas_estado ON ventas (estado, fecha);
CREATE INDEX ventas_contacto ON ventas (contacto_id);

CREATE TRIGGER venta_no_se_borra BEFORE DELETE ON ventas
BEGIN SELECT RAISE(ABORT, 'las ventas no se borran: se cancelan con motivo'); END;

-- ── Líneas de venta y de factura ──────────────────────────────────────────
-- cantidad en MILÉSIMAS (1000 = 1; 1500 = 1.5 horas); precio en centavos SIN
-- ITBMS; descuento en puntos básicos (1000 = 10 %).
CREATE TABLE lineas (
  id            TEXT    PRIMARY KEY,
  documento_id  TEXT    NOT NULL,
  orden         INTEGER NOT NULL DEFAULT 0,
  articulo_id   TEXT    REFERENCES articulos (id),
  descripcion   TEXT    NOT NULL,
  cantidad      INTEGER NOT NULL CHECK (cantidad > 0),
  precio        INTEGER NOT NULL CHECK (precio >= 0),
  descuento_bp  INTEGER NOT NULL DEFAULT 0 CHECK (descuento_bp BETWEEN 0 AND 10000),
  impuesto      TEXT    NOT NULL CHECK (impuesto IN ('itbms7', 'itbms10', 'itbms15', 'exento')),
  base          INTEGER NOT NULL,
  itbms         INTEGER NOT NULL,
  total         INTEGER NOT NULL
);
CREATE INDEX lineas_documento ON lineas (documento_id, orden);

-- ── Facturas y notas de crédito ───────────────────────────────────────────
-- Sin CUFE es un COMPROBANTE; con CUFE del PAC es factura electrónica.
CREATE TABLE facturas (
  id                 TEXT    PRIMARY KEY,
  tipo               TEXT    NOT NULL DEFAULT 'factura' CHECK (tipo IN ('factura', 'nota_credito')),
  numero             TEXT    UNIQUE,                    -- NULL mientras es borrador
  estado             TEXT    NOT NULL DEFAULT 'borrador'
                     CHECK (estado IN ('borrador', 'publicada', 'anulada', 'descartada')),
  contacto_id        TEXT    NOT NULL REFERENCES contactos (id),
  fecha              TEXT    NOT NULL,
  vence              TEXT    NOT NULL,
  subtotal           INTEGER NOT NULL DEFAULT 0,
  descuento          INTEGER NOT NULL DEFAULT 0,
  itbms              INTEGER NOT NULL DEFAULT 0,
  total              INTEGER NOT NULL DEFAULT 0,
  pagado             INTEGER NOT NULL DEFAULT 0,        -- suma de cobros VALIDADOS
  acreditado         INTEGER NOT NULL DEFAULT 0,        -- suma de notas de crédito publicadas
  origen_tipo        TEXT,                              -- 'venta' | 'iguala'
  origen_id          TEXT,
  periodo            TEXT,                              -- YYYY-MM de la iguala
  factura_origen_id  TEXT    REFERENCES facturas (id),  -- la factura que corrige una nota de crédito
  nota               TEXT    NOT NULL DEFAULT '',
  receptor           TEXT,                              -- foto del cliente al publicar (JSON)
  fe_estado          TEXT    NOT NULL DEFAULT 'sin_enviar'
                     CHECK (fe_estado IN ('sin_enviar', 'enviada', 'autorizada', 'rechazada', 'simulada')),
  cufe               TEXT,
  fe_detalle         TEXT,
  motivo             TEXT,
  creada_por         TEXT,
  publicada_por      TEXT,
  publicada_en       INTEGER,
  anulada_por        TEXT,
  anulada_en         INTEGER,
  creada_en          INTEGER NOT NULL,
  actualizada_en     INTEGER NOT NULL
);
CREATE INDEX facturas_estado ON facturas (estado, fecha);
CREATE INDEX facturas_contacto ON facturas (contacto_id);
-- Una iguala se factura UNA vez por periodo (lo descartado o anulado no cuenta:
-- si se anuló por un error, el mes se vuelve a facturar bien).
CREATE UNIQUE INDEX facturas_iguala_periodo ON facturas (origen_id, periodo)
  WHERE origen_tipo = 'iguala' AND estado IN ('borrador', 'publicada');

-- Regla 1: publicada, congelada. Solo cambian el cobro, el crédito, la FE y
-- el paso a anulada.
CREATE TRIGGER factura_publicada_congelada BEFORE UPDATE ON facturas
WHEN OLD.estado <> 'borrador' AND (
     NEW.numero IS NOT OLD.numero OR NEW.tipo IS NOT OLD.tipo
  OR NEW.contacto_id IS NOT OLD.contacto_id OR NEW.fecha IS NOT OLD.fecha OR NEW.vence IS NOT OLD.vence
  OR NEW.subtotal IS NOT OLD.subtotal OR NEW.descuento IS NOT OLD.descuento
  OR NEW.itbms IS NOT OLD.itbms OR NEW.total IS NOT OLD.total
  OR NEW.receptor IS NOT OLD.receptor OR NEW.factura_origen_id IS NOT OLD.factura_origen_id
  OR NEW.nota IS NOT OLD.nota
  OR (OLD.estado IN ('anulada', 'descartada') AND NEW.estado IS NOT OLD.estado)
  OR (OLD.estado = 'publicada' AND NEW.estado NOT IN ('publicada', 'anulada'))
)
BEGIN SELECT RAISE(ABORT, 'una factura publicada no se modifica: se corrige con nota de crédito'); END;

-- Regla 2 (parte de la base): un borrador no tiene número; una publicada sí.
CREATE TRIGGER factura_numero_al_publicar BEFORE UPDATE ON facturas
WHEN NEW.estado = 'publicada' AND NEW.numero IS NULL
BEGIN SELECT RAISE(ABORT, 'una factura publicada necesita número'); END;

-- Regla 3: nada se borra.
CREATE TRIGGER factura_no_se_borra BEFORE DELETE ON facturas
BEGIN SELECT RAISE(ABORT, 'las facturas no se borran: se anulan con motivo'); END;

-- Regla 4: el periodo cerrado no se toca (ni se publica, ni se anula en él).
CREATE TRIGGER factura_periodo_cerrado_nueva BEFORE INSERT ON facturas
WHEN (SELECT fecha_bloqueo FROM empresa WHERE id = 1) IS NOT NULL
 AND NEW.fecha <= (SELECT fecha_bloqueo FROM empresa WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'periodo cerrado: no se crean documentos con esa fecha'); END;

CREATE TRIGGER factura_periodo_cerrado_cambio BEFORE UPDATE ON facturas
WHEN (SELECT fecha_bloqueo FROM empresa WHERE id = 1) IS NOT NULL
 AND (OLD.fecha <= (SELECT fecha_bloqueo FROM empresa WHERE id = 1) OR NEW.fecha <= (SELECT fecha_bloqueo FROM empresa WHERE id = 1))
 AND (NEW.estado IS NOT OLD.estado OR NEW.fecha IS NOT OLD.fecha)
BEGIN SELECT RAISE(ABORT, 'periodo cerrado: no se publica ni se anula con esa fecha'); END;

-- Las líneas de una factura que ya no es borrador tampoco se tocan.
CREATE TRIGGER linea_factura_nueva BEFORE INSERT ON lineas
WHEN EXISTS (SELECT 1 FROM facturas WHERE id = NEW.documento_id AND estado <> 'borrador')
BEGIN SELECT RAISE(ABORT, 'una factura publicada no se modifica: se corrige con nota de crédito'); END;
CREATE TRIGGER linea_factura_cambio BEFORE UPDATE ON lineas
WHEN EXISTS (SELECT 1 FROM facturas WHERE id = OLD.documento_id AND estado <> 'borrador')
BEGIN SELECT RAISE(ABORT, 'una factura publicada no se modifica: se corrige con nota de crédito'); END;
CREATE TRIGGER linea_factura_borrada BEFORE DELETE ON lineas
WHEN EXISTS (SELECT 1 FROM facturas WHERE id = OLD.documento_id AND estado <> 'borrador')
BEGIN SELECT RAISE(ABORT, 'una factura publicada no se modifica: se corrige con nota de crédito'); END;

-- ── Cobros: el bot o el vendedor proponen; una persona valida ────────────
CREATE TABLE cobros (
  id             TEXT    PRIMARY KEY,
  numero         TEXT    UNIQUE,                        -- REC-… al validarse
  factura_id     TEXT    NOT NULL REFERENCES facturas (id),
  contacto_id    TEXT    NOT NULL REFERENCES contactos (id),
  monto          INTEGER NOT NULL CHECK (monto > 0),
  metodo         TEXT    NOT NULL CHECK (metodo IN ('efectivo', 'transferencia', 'yappy', 'tarjeta', 'ach', 'cheque', 'otro')),
  referencia     TEXT    NOT NULL DEFAULT '',
  fecha          TEXT    NOT NULL,
  archivo_id     TEXT,
  estado         TEXT    NOT NULL DEFAULT 'propuesto' CHECK (estado IN ('propuesto', 'validado', 'rechazado', 'anulado')),
  propuesto_por  TEXT,
  quien_propuso  TEXT    NOT NULL,
  canal          TEXT    NOT NULL,
  validado_por   TEXT,
  quien_valido   TEXT,
  validado_en    INTEGER,
  motivo         TEXT,
  creado_en      INTEGER NOT NULL,
  actualizado_en INTEGER NOT NULL
);
CREATE INDEX cobros_estado ON cobros (estado, creado_en);
CREATE INDEX cobros_factura ON cobros (factura_id);
-- La misma transferencia no se usa dos veces.
CREATE UNIQUE INDEX cobros_referencia ON cobros (metodo, referencia)
  WHERE referencia <> '' AND estado IN ('propuesto', 'validado');

CREATE TRIGGER cobro_decidido_congelado BEFORE UPDATE ON cobros
WHEN OLD.estado <> 'propuesto' AND (
     NEW.monto IS NOT OLD.monto OR NEW.factura_id IS NOT OLD.factura_id OR NEW.fecha IS NOT OLD.fecha
  OR NEW.metodo IS NOT OLD.metodo OR NEW.referencia IS NOT OLD.referencia OR NEW.numero IS NOT OLD.numero
  OR (OLD.estado = 'validado' AND NEW.estado NOT IN ('validado', 'anulado'))
  OR (OLD.estado IN ('rechazado', 'anulado') AND NEW.estado IS NOT OLD.estado)
)
BEGIN SELECT RAISE(ABORT, 'un cobro ya decidido no se modifica'); END;

CREATE TRIGGER cobro_validado_por_persona BEFORE UPDATE ON cobros
WHEN NEW.estado = 'validado' AND OLD.estado = 'propuesto'
 AND (NEW.validado_por IS NULL OR NEW.numero IS NULL
      OR NOT EXISTS (SELECT 1 FROM usuarios WHERE id = NEW.validado_por AND rol IN ('caja', 'gerencia', 'administrador') AND activo = 1))
BEGIN SELECT RAISE(ABORT, 'un cobro lo valida una persona de Caja, Gerencia o Administración'); END;

CREATE TRIGGER cobro_no_nace_validado BEFORE INSERT ON cobros
WHEN NEW.estado <> 'propuesto'
BEGIN SELECT RAISE(ABORT, 'un cobro nace propuesto y lo valida una persona'); END;

CREATE TRIGGER cobro_no_se_borra BEFORE DELETE ON cobros
BEGIN SELECT RAISE(ABORT, 'los cobros no se borran: se anulan con motivo'); END;

CREATE TRIGGER cobro_periodo_cerrado BEFORE UPDATE ON cobros
WHEN (SELECT fecha_bloqueo FROM empresa WHERE id = 1) IS NOT NULL
 AND OLD.fecha <= (SELECT fecha_bloqueo FROM empresa WHERE id = 1)
 AND NEW.estado IS NOT OLD.estado
BEGIN SELECT RAISE(ABORT, 'periodo cerrado: ese cobro ya no cambia'); END;

-- ── Igualas: el servicio que se cobra cada mes al mismo cliente ───────────
CREATE TABLE igualas (
  id             TEXT    PRIMARY KEY,
  contacto_id    TEXT    NOT NULL REFERENCES contactos (id),
  articulo_id    TEXT    NOT NULL REFERENCES articulos (id),
  descripcion    TEXT    NOT NULL DEFAULT '',
  precio         INTEGER NOT NULL CHECK (precio >= 0),          -- sin ITBMS; puede no ser el de lista
  cantidad       INTEGER NOT NULL DEFAULT 1000 CHECK (cantidad > 0),
  periodicidad   TEXT    NOT NULL DEFAULT 'mensual' CHECK (periodicidad IN ('mensual', 'trimestral', 'anual')),
  dias_credito   INTEGER NOT NULL DEFAULT 15 CHECK (dias_credito BETWEEN 0 AND 120),
  inicio         TEXT    NOT NULL,                              -- YYYY-MM
  fin            TEXT,                                          -- YYYY-MM (inclusive)
  estado         TEXT    NOT NULL DEFAULT 'activa' CHECK (estado IN ('activa', 'pausada', 'terminada')),
  creada_por     TEXT,
  creada_en      INTEGER NOT NULL,
  actualizada_en INTEGER NOT NULL
);
CREATE INDEX igualas_contacto ON igualas (contacto_id);

CREATE TRIGGER iguala_no_se_borra BEFORE DELETE ON igualas
BEGIN SELECT RAISE(ABORT, 'las igualas no se borran: se terminan'); END;

-- ── Gastos ────────────────────────────────────────────────────────────────
CREATE TABLE gastos (
  id                 TEXT    PRIMARY KEY,
  numero             TEXT    NOT NULL UNIQUE,
  proveedor_id       TEXT    REFERENCES contactos (id),
  fecha              TEXT    NOT NULL,
  categoria          TEXT    NOT NULL,
  descripcion        TEXT    NOT NULL,
  factura_proveedor  TEXT    NOT NULL DEFAULT '',
  subtotal           INTEGER NOT NULL CHECK (subtotal >= 0),
  itbms              INTEGER NOT NULL DEFAULT 0 CHECK (itbms >= 0),
  total              INTEGER NOT NULL CHECK (total >= 0),
  metodo             TEXT    NOT NULL CHECK (metodo IN ('efectivo', 'transferencia', 'yappy', 'tarjeta', 'ach', 'cheque', 'otro', 'por_pagar')),
  pagado_en          TEXT,
  estado             TEXT    NOT NULL DEFAULT 'pagado' CHECK (estado IN ('por_pagar', 'pagado', 'anulado')),
  archivo_id         TEXT,
  motivo             TEXT,
  registrado_por     TEXT,
  creado_en          INTEGER NOT NULL,
  actualizado_en     INTEGER NOT NULL
);
CREATE INDEX gastos_fecha ON gastos (fecha);
-- La misma factura de un proveedor no se registra dos veces.
CREATE UNIQUE INDEX gastos_factura_proveedor ON gastos (proveedor_id, factura_proveedor)
  WHERE factura_proveedor <> '' AND estado <> 'anulado';

CREATE TRIGGER gasto_anulado_congelado BEFORE UPDATE ON gastos
WHEN OLD.estado = 'anulado'
BEGIN SELECT RAISE(ABORT, 'un gasto anulado no cambia'); END;

CREATE TRIGGER gasto_periodo_cerrado BEFORE UPDATE ON gastos
WHEN (SELECT fecha_bloqueo FROM empresa WHERE id = 1) IS NOT NULL
 AND (OLD.fecha <= (SELECT fecha_bloqueo FROM empresa WHERE id = 1) OR NEW.fecha <= (SELECT fecha_bloqueo FROM empresa WHERE id = 1))
BEGIN SELECT RAISE(ABORT, 'periodo cerrado: ese gasto ya no cambia'); END;

CREATE TRIGGER gasto_periodo_cerrado_nuevo BEFORE INSERT ON gastos
WHEN (SELECT fecha_bloqueo FROM empresa WHERE id = 1) IS NOT NULL
 AND NEW.fecha <= (SELECT fecha_bloqueo FROM empresa WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'periodo cerrado: no se registran gastos con esa fecha'); END;

CREATE TRIGGER gasto_no_se_borra BEFORE DELETE ON gastos
BEGIN SELECT RAISE(ABORT, 'los gastos no se borran: se anulan con motivo'); END;

-- ── Avisos: lo que una persona tiene que ver (y, si hay Telegram, le llega) ─
CREATE TABLE avisos (
  id           TEXT    PRIMARY KEY,
  para_roles   TEXT    NOT NULL DEFAULT '',     -- "caja,gerencia,administrador"
  tipo         TEXT    NOT NULL,
  texto        TEXT    NOT NULL,
  enlace       TEXT,
  entidad      TEXT,
  entidad_id   TEXT,
  atendido     INTEGER NOT NULL DEFAULT 0,
  telegram     TEXT    NOT NULL DEFAULT 'pendiente'
               CHECK (telegram IN ('pendiente', 'enviado', 'sin_configurar', 'fallido', 'no_aplica')),
  creado_en    INTEGER NOT NULL
);
CREATE INDEX avisos_abiertos ON avisos (atendido, creado_en);
