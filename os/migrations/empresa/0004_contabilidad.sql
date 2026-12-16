-- Juancito Ads OS · contabilidad oculta, banco y factura electrónica (fase 2)
--
-- Nadie escoge cuentas: cada factura, cobro y gasto se asienta solo en
-- partida doble con el catálogo fijo de Panamá. Lo que la base garantiza,
-- aunque el código tuviera un error:
--   · un asiento cuadra (debe = haber) o no se guarda;
--   · un asiento guardado no cambia ni se borra: se corrige con su reverso;
--   · no entra un asiento con fecha de un periodo cerrado;
--   · el número de asiento no tiene huecos (se toma en la misma transacción).

INSERT INTO secuencias (serie, prefijo, relleno) VALUES ('asiento', 'AS-', 6);

-- ── Catálogo de cuentas (fijo) ────────────────────────────────────────────
CREATE TABLE cuentas (
  codigo       TEXT    PRIMARY KEY,
  nombre       TEXT    NOT NULL,
  tipo         TEXT    NOT NULL CHECK (tipo IN ('activo', 'pasivo', 'patrimonio', 'ingreso', 'costo', 'gasto')),
  grupo        TEXT    NOT NULL,
  orden        INTEGER NOT NULL,
  descripcion  TEXT    NOT NULL DEFAULT ''
);

INSERT INTO cuentas (codigo, nombre, tipo, grupo, orden, descripcion) VALUES
  ('1101', 'Caja (efectivo)',                         'activo',     'Activo corriente',    110, 'El efectivo que entra y sale.'),
  ('1102', 'Banco',                                   'activo',     'Activo corriente',    120, 'Transferencias, Yappy, ACH, tarjeta y cheques.'),
  ('1110', 'Cuentas por cobrar a clientes',           'activo',     'Activo corriente',    130, 'Lo facturado que aún no se cobra.'),
  ('1120', 'ITBMS pagado (crédito fiscal)',           'activo',     'Activo corriente',    140, 'El ITBMS de las compras y gastos.'),
  ('1130', 'Inventario de mercancía',                 'activo',     'Activo corriente',    150, 'Mercancía para la venta (fase 3).'),
  ('1190', 'Otros activos corrientes',                'activo',     'Activo corriente',    190, ''),
  ('1201', 'Mobiliario y equipo',                     'activo',     'Activo no corriente', 210, ''),
  ('2101', 'Cuentas por pagar a proveedores',         'pasivo',     'Pasivo corriente',    310, 'Gastos registrados que aún no se pagan.'),
  ('2110', 'ITBMS por pagar (débito fiscal)',         'pasivo',     'Pasivo corriente',    320, 'El ITBMS de lo facturado.'),
  ('2120', 'Impuesto sobre la renta por pagar',       'pasivo',     'Pasivo corriente',    330, ''),
  ('2130', 'Cuotas y retenciones por pagar',          'pasivo',     'Pasivo corriente',    340, 'CSS, seguro educativo y retenciones (fase 4).'),
  ('2190', 'Otros pasivos corrientes',                'pasivo',     'Pasivo corriente',    390, ''),
  ('2201', 'Préstamos por pagar',                     'pasivo',     'Pasivo no corriente', 410, ''),
  ('3101', 'Capital',                                 'patrimonio', 'Patrimonio',          510, ''),
  ('3102', 'Aportes y retiros del dueño',             'patrimonio', 'Patrimonio',          520, ''),
  ('3201', 'Utilidades retenidas',                    'patrimonio', 'Patrimonio',          530, ''),
  ('4101', 'Ventas de productos',                     'ingreso',    'Ingresos',            610, ''),
  ('4102', 'Ingresos por servicios',                  'ingreso',    'Ingresos',            620, 'Servicios e igualas.'),
  ('4190', 'Devoluciones y descuentos sobre ventas',  'ingreso',    'Ingresos',            690, 'Notas de crédito (resta de los ingresos).'),
  ('4201', 'Otros ingresos',                          'ingreso',    'Otros ingresos',      710, 'Intereses y otros que no son venta.'),
  ('5101', 'Costo de la mercancía vendida',           'costo',      'Costos',              810, ''),
  ('6101', 'Alquiler',                                'gasto',      'Gastos de operación', 910, ''),
  ('6102', 'Luz y agua',                              'gasto',      'Gastos de operación', 920, ''),
  ('6103', 'Internet y teléfono',                     'gasto',      'Gastos de operación', 930, ''),
  ('6104', 'Honorarios profesionales',                'gasto',      'Gastos de operación', 940, ''),
  ('6105', 'Publicidad y pauta',                      'gasto',      'Gastos de operación', 950, ''),
  ('6106', 'Software y suscripciones',                'gasto',      'Gastos de operación', 960, ''),
  ('6107', 'Transporte y combustible',                'gasto',      'Gastos de operación', 970, ''),
  ('6108', 'Comidas y atenciones',                    'gasto',      'Gastos de operación', 980, ''),
  ('6109', 'Materiales y útiles',                     'gasto',      'Gastos de operación', 990, ''),
  ('6110', 'Mantenimiento y reparaciones',            'gasto',      'Gastos de operación', 1000, ''),
  ('6111', 'Impuestos, tasas y avisos de operación',  'gasto',      'Gastos de operación', 1010, ''),
  ('6112', 'Comisiones bancarias',                    'gasto',      'Gastos de operación', 1020, ''),
  ('6113', 'Seguros',                                 'gasto',      'Gastos de operación', 1030, ''),
  ('6199', 'Otros gastos',                            'gasto',      'Gastos de operación', 1090, '');

CREATE TRIGGER cuenta_fija_cambio BEFORE UPDATE ON cuentas
BEGIN SELECT RAISE(ABORT, 'el catálogo de cuentas es fijo'); END;
CREATE TRIGGER cuenta_fija_borrada BEFORE DELETE ON cuentas
BEGIN SELECT RAISE(ABORT, 'el catálogo de cuentas es fijo'); END;

-- ── Asientos ──────────────────────────────────────────────────────────────
-- Cada documento (factura, cobro, gasto…) tiene sus EVENTOS (emisión, cobro,
-- provisión, pago). Cada vez que un evento cambia se guarda una VERSIÓN
-- nueva: primero el reverso de la anterior y luego el asiento nuevo. La
-- llave única (origen, evento, versión) impide que dos procesos a la vez
-- asienten lo mismo dos veces.
CREATE TABLE asientos (
  id           TEXT    PRIMARY KEY,
  numero       TEXT    NOT NULL UNIQUE,
  fecha        TEXT    NOT NULL,
  concepto     TEXT    NOT NULL,
  origen_tipo  TEXT    NOT NULL,          -- factura | cobro | gasto | manual | banco | itbms
  origen_id    TEXT    NOT NULL,
  evento       TEXT    NOT NULL,
  version      INTEGER NOT NULL CHECK (version >= 1),
  tipo         TEXT    NOT NULL CHECK (tipo IN ('asiento', 'reverso')),
  huella       TEXT    NOT NULL,
  revertido    INTEGER NOT NULL DEFAULT 0 CHECK (revertido IN (0, 1)),
  total        INTEGER NOT NULL CHECK (total > 0),
  creado_por   TEXT,
  quien        TEXT    NOT NULL DEFAULT 'Contabilidad automática',
  creado_en    INTEGER NOT NULL,
  UNIQUE (origen_tipo, origen_id, evento, version)
);
CREATE INDEX asientos_fecha ON asientos (fecha);
CREATE INDEX asientos_origen ON asientos (origen_tipo, origen_id);

CREATE TABLE asiento_lineas (
  id           TEXT    PRIMARY KEY,
  asiento_id   TEXT    NOT NULL,
  orden        INTEGER NOT NULL,
  fecha        TEXT    NOT NULL,          -- copia de la del asiento, para los reportes
  cuenta       TEXT    NOT NULL REFERENCES cuentas (codigo),
  debe         INTEGER NOT NULL DEFAULT 0 CHECK (debe >= 0),
  haber        INTEGER NOT NULL DEFAULT 0 CHECK (haber >= 0),
  contacto_id  TEXT,
  detalle      TEXT    NOT NULL DEFAULT '',
  CHECK ((debe > 0 AND haber = 0) OR (haber > 0 AND debe = 0))
);
CREATE INDEX asiento_lineas_asiento ON asiento_lineas (asiento_id, orden);
CREATE INDEX asiento_lineas_cuenta ON asiento_lineas (cuenta, fecha);

-- Las líneas van ANTES que la cabecera; cuando la cabecera existe, ya no se
-- agregan, cambian ni borran.
CREATE TRIGGER asiento_linea_cerrada BEFORE INSERT ON asiento_lineas
WHEN EXISTS (SELECT 1 FROM asientos WHERE id = NEW.asiento_id)
BEGIN SELECT RAISE(ABORT, 'un asiento guardado no cambia: se corrige con su reverso'); END;
CREATE TRIGGER asiento_linea_cambio BEFORE UPDATE ON asiento_lineas
BEGIN SELECT RAISE(ABORT, 'un asiento guardado no cambia: se corrige con su reverso'); END;
CREATE TRIGGER asiento_linea_borrada BEFORE DELETE ON asiento_lineas
BEGIN SELECT RAISE(ABORT, 'los asientos no se borran: se revierten'); END;

-- Partida doble: la cabecera solo entra si sus líneas cuadran.
CREATE TRIGGER asiento_cuadra BEFORE INSERT ON asientos
WHEN (SELECT COUNT(*) FROM asiento_lineas WHERE asiento_id = NEW.id) < 2
  OR (SELECT SUM(debe) FROM asiento_lineas WHERE asiento_id = NEW.id) IS NOT (SELECT SUM(haber) FROM asiento_lineas WHERE asiento_id = NEW.id)
  OR (SELECT SUM(debe) FROM asiento_lineas WHERE asiento_id = NEW.id) IS NOT NEW.total
  OR EXISTS (SELECT 1 FROM asiento_lineas WHERE asiento_id = NEW.id AND fecha IS NOT NEW.fecha)
BEGIN SELECT RAISE(ABORT, 'el asiento no cuadra: el debe tiene que ser igual al haber'); END;

CREATE TRIGGER asiento_periodo_cerrado BEFORE INSERT ON asientos
WHEN (SELECT fecha_bloqueo FROM empresa WHERE id = 1) IS NOT NULL
 AND NEW.fecha <= (SELECT fecha_bloqueo FROM empresa WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'periodo cerrado: no entran asientos con esa fecha'); END;

-- Lo único que cambia de un asiento es la marca «revertido» (de 0 a 1).
CREATE TRIGGER asiento_congelado BEFORE UPDATE ON asientos
WHEN NOT (OLD.revertido = 0 AND NEW.revertido = 1
  AND NEW.id IS OLD.id AND NEW.numero IS OLD.numero AND NEW.fecha IS OLD.fecha AND NEW.concepto IS OLD.concepto
  AND NEW.origen_tipo IS OLD.origen_tipo AND NEW.origen_id IS OLD.origen_id AND NEW.evento IS OLD.evento
  AND NEW.version IS OLD.version AND NEW.tipo IS OLD.tipo AND NEW.huella IS OLD.huella AND NEW.total IS OLD.total
  AND NEW.creado_por IS OLD.creado_por AND NEW.quien IS OLD.quien AND NEW.creado_en IS OLD.creado_en)
BEGIN SELECT RAISE(ABORT, 'un asiento guardado no cambia: se corrige con su reverso'); END;

CREATE TRIGGER asiento_no_se_borra BEFORE DELETE ON asientos
BEGIN SELECT RAISE(ABORT, 'los asientos no se borran: se revierten'); END;

-- Hasta dónde llegó la contabilidad automática (marca de agua por tabla).
CREATE TABLE contabilidad_marcas (
  tabla   TEXT    PRIMARY KEY,
  hasta   INTEGER NOT NULL
);

-- ── Banco: el extracto y su conciliación ─────────────────────────────────
CREATE TABLE banco_importaciones (
  id          TEXT    PRIMARY KEY,
  nombre      TEXT    NOT NULL,
  filas       INTEGER NOT NULL,
  nuevas      INTEGER NOT NULL,
  repetidas   INTEGER NOT NULL,
  creada_por  TEXT,
  quien       TEXT    NOT NULL,
  creada_en   INTEGER NOT NULL
);

-- monto en centavos con signo: + entra al banco, − sale.
CREATE TABLE banco_movimientos (
  id              TEXT    PRIMARY KEY,
  fecha           TEXT    NOT NULL,
  descripcion     TEXT    NOT NULL,
  referencia      TEXT    NOT NULL DEFAULT '',
  monto           INTEGER NOT NULL CHECK (monto <> 0),
  huella          TEXT    NOT NULL UNIQUE,
  importacion_id  TEXT    NOT NULL,
  estado          TEXT    NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'conciliado', 'ignorado')),
  linea_id        TEXT    UNIQUE REFERENCES asiento_lineas (id),
  conciliado_por  TEXT,
  quien           TEXT,
  conciliado_en   INTEGER,
  motivo          TEXT,
  creado_en       INTEGER NOT NULL,
  CHECK ((estado = 'conciliado') = (linea_id IS NOT NULL)),
  CHECK (estado <> 'ignorado' OR motivo IS NOT NULL)
);
CREATE INDEX banco_movimientos_fecha ON banco_movimientos (fecha);
CREATE INDEX banco_movimientos_estado ON banco_movimientos (estado, fecha);

CREATE TRIGGER banco_movimiento_no_se_borra BEFORE DELETE ON banco_movimientos
BEGIN SELECT RAISE(ABORT, 'los movimientos del banco no se borran: se ignoran con motivo'); END;
CREATE TRIGGER banco_movimiento_datos_fijos BEFORE UPDATE ON banco_movimientos
WHEN NEW.fecha IS NOT OLD.fecha OR NEW.monto IS NOT OLD.monto OR NEW.descripcion IS NOT OLD.descripcion
  OR NEW.referencia IS NOT OLD.referencia OR NEW.huella IS NOT OLD.huella
BEGIN SELECT RAISE(ABORT, 'lo que dice el banco no se edita'); END;
-- Solo se concilia contra una línea de la cuenta Banco de un asiento vigente.
CREATE TRIGGER banco_concilia_con_banco BEFORE UPDATE ON banco_movimientos
WHEN NEW.linea_id IS NOT NULL AND NEW.linea_id IS NOT OLD.linea_id
 AND NOT EXISTS (
   SELECT 1 FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
   WHERE l.id = NEW.linea_id AND l.cuenta = '1102' AND a.tipo = 'asiento' AND a.revertido = 0
     AND ((NEW.monto > 0 AND l.debe = NEW.monto) OR (NEW.monto < 0 AND l.haber = -NEW.monto)))
BEGIN SELECT RAISE(ABORT, 'ese movimiento no corresponde a esa partida del banco (monto o cuenta distintos)'); END;
