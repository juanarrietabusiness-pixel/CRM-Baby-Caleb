-- Fase 3: inventario por movimientos, compras, envíos y la tienda web.
--
-- La existencia de un producto NO es un número que alguien escribe: es la suma
-- de sus movimientos. Cada movimiento nace de una operación (una venta, una
-- compra recibida, un conteo, una merma) y ninguno se edita ni se borra: si
-- algo estuvo mal, se corrige con otra operación que queda en el kardex.

INSERT INTO secuencias (serie, prefijo, relleno) VALUES
  ('inventario', 'INV-', 6),
  ('compra', 'OC-', 5),
  ('entrega', 'EN-', 5);

-- Lo que se pierde, se daña o sobra/falta al contar no es costo de venta.
INSERT INTO cuentas (codigo, nombre, tipo, grupo, orden, descripcion) VALUES
  ('5102', 'Mermas y ajustes de inventario', 'costo', 'Costos', 820, 'Mercancía dañada, perdida o diferencias al contar.');

-- El mínimo (en milésimas, como toda cantidad) para el aviso de «qué reponer».
ALTER TABLE articulos ADD COLUMN stock_minimo INTEGER NOT NULL DEFAULT 0 CHECK (stock_minimo >= 0);

-- ── Bodegas ────────────────────────────────────────────────────────────────
CREATE TABLE bodegas (
  id         TEXT    PRIMARY KEY,
  nombre     TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  principal  INTEGER NOT NULL DEFAULT 0,
  activa     INTEGER NOT NULL DEFAULT 1,
  creada_en  INTEGER NOT NULL
);
CREATE UNIQUE INDEX bodegas_una_principal ON bodegas (principal) WHERE principal = 1;
INSERT INTO bodegas (id, nombre, principal, activa, creada_en)
VALUES ('bod_principal', 'Principal', 1, 1, CAST(unixepoch('subsec') * 1000 AS INTEGER));

CREATE TRIGGER bodega_no_se_borra BEFORE DELETE ON bodegas
BEGIN SELECT RAISE(ABORT, 'las bodegas no se borran: se desactivan'); END;
CREATE TRIGGER bodega_principal_activa BEFORE UPDATE OF activa ON bodegas
WHEN NEW.principal = 1 AND NEW.activa = 0
BEGIN SELECT RAISE(ABORT, 'la bodega principal no se desactiva'); END;

-- ── Operaciones y movimientos (el kardex) ─────────────────────────────────
CREATE TABLE inventario_operaciones (
  id           TEXT    PRIMARY KEY,
  numero       TEXT    NOT NULL UNIQUE,
  fecha        TEXT    NOT NULL,
  tipo         TEXT    NOT NULL CHECK (tipo IN ('inicial', 'entrada_compra', 'salida_venta', 'devolucion_venta', 'ajuste', 'merma', 'traslado')),
  origen_tipo  TEXT,
  origen_id    TEXT,
  motivo       TEXT    NOT NULL DEFAULT '',
  creado_por   TEXT,
  quien        TEXT    NOT NULL DEFAULT '',
  creado_en    INTEGER NOT NULL
);
-- Una venta (o una factura directa, o una compra) mueve el inventario UNA vez por tipo:
-- dos personas confirmando a la vez no sacan dos veces la mercancía.
CREATE UNIQUE INDEX inventario_op_origen ON inventario_operaciones (tipo, origen_tipo, origen_id) WHERE origen_id IS NOT NULL;
CREATE INDEX inventario_op_creado ON inventario_operaciones (creado_en);
CREATE INDEX inventario_op_fecha ON inventario_operaciones (fecha);

CREATE TRIGGER inventario_op_no_se_edita BEFORE UPDATE ON inventario_operaciones
BEGIN SELECT RAISE(ABORT, 'el kardex no se edita: se corrige con otra operación'); END;
CREATE TRIGGER inventario_op_no_se_borra BEFORE DELETE ON inventario_operaciones
BEGIN SELECT RAISE(ABORT, 'el kardex no se borra'); END;
CREATE TRIGGER inventario_op_periodo_cerrado BEFORE INSERT ON inventario_operaciones
WHEN (SELECT fecha_bloqueo FROM empresa WHERE id = 1) IS NOT NULL
 AND NEW.fecha <= (SELECT fecha_bloqueo FROM empresa WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'periodo cerrado: no se mueve inventario con esa fecha'); END;

CREATE TABLE inventario_movimientos (
  id                TEXT    PRIMARY KEY,
  operacion_id      TEXT    NOT NULL REFERENCES inventario_operaciones (id),
  articulo_id       TEXT    NOT NULL REFERENCES articulos (id),
  bodega_id         TEXT    NOT NULL REFERENCES bodegas (id),
  cantidad          INTEGER NOT NULL CHECK (cantidad <> 0),           -- milésimas, con signo
  costo_unitario    INTEGER NOT NULL DEFAULT 0 CHECK (costo_unitario >= 0),  -- centavos por unidad
  valor             INTEGER NOT NULL,                                 -- centavos, con el signo de la cantidad
  permite_negativo  INTEGER NOT NULL DEFAULT 0,
  creado_en         INTEGER NOT NULL
);
CREATE INDEX inventario_mov_articulo ON inventario_movimientos (articulo_id, bodega_id);
CREATE INDEX inventario_mov_operacion ON inventario_movimientos (operacion_id);

CREATE TRIGGER inventario_mov_no_se_edita BEFORE UPDATE ON inventario_movimientos
BEGIN SELECT RAISE(ABORT, 'el kardex no se edita: se corrige con otra operación'); END;
CREATE TRIGGER inventario_mov_no_se_borra BEFORE DELETE ON inventario_movimientos
BEGIN SELECT RAISE(ABORT, 'el kardex no se borra'); END;
-- La última defensa: no sale lo que no hay (salvo que la empresa lo permita).
-- Como es parte de la misma transacción, la venta entera se cae si falta algo.
CREATE TRIGGER inventario_sin_negativo BEFORE INSERT ON inventario_movimientos
WHEN NEW.cantidad < 0 AND NEW.permite_negativo = 0
 AND (SELECT COALESCE(SUM(cantidad), 0) FROM inventario_movimientos WHERE articulo_id = NEW.articulo_id AND bodega_id = NEW.bodega_id) + NEW.cantidad < 0
BEGIN SELECT RAISE(ABORT, 'SIN_EXISTENCIA'); END;

-- ── Compras ────────────────────────────────────────────────────────────────
-- Las líneas van en `lineas` (documento_id = la compra); el precio es el costo
-- unitario SIN ITBMS. Las líneas sin artículo (flete, aduana) se reparten en el
-- costo de lo que llega.
CREATE TABLE compras (
  id                 TEXT    PRIMARY KEY,
  numero             TEXT    NOT NULL UNIQUE,
  proveedor_id       TEXT    NOT NULL REFERENCES contactos (id),
  estado             TEXT    NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador', 'enviada', 'recibida', 'cancelada')),
  fecha              TEXT    NOT NULL,
  esperada           TEXT,
  bodega_id          TEXT    NOT NULL DEFAULT 'bod_principal' REFERENCES bodegas (id),
  subtotal           INTEGER NOT NULL DEFAULT 0,
  descuento          INTEGER NOT NULL DEFAULT 0,
  itbms              INTEGER NOT NULL DEFAULT 0,
  total              INTEGER NOT NULL DEFAULT 0,
  nota               TEXT    NOT NULL DEFAULT '',
  factura_proveedor  TEXT    NOT NULL DEFAULT '',
  gasto_id           TEXT,
  operacion_id       TEXT,
  recibida_en        TEXT,
  motivo             TEXT,
  creada_por         TEXT,
  creada_en          INTEGER NOT NULL,
  actualizada_en     INTEGER NOT NULL
);
CREATE INDEX compras_estado ON compras (estado, fecha);
CREATE INDEX compras_proveedor ON compras (proveedor_id);

CREATE TRIGGER compra_no_se_borra BEFORE DELETE ON compras
BEGIN SELECT RAISE(ABORT, 'las compras no se borran: se cancelan con motivo'); END;
CREATE TRIGGER compra_cerrada_congelada BEFORE UPDATE ON compras
WHEN OLD.estado IN ('recibida', 'cancelada')
BEGIN SELECT RAISE(ABORT, 'una compra recibida o cancelada ya no cambia'); END;

-- ── Envíos ─────────────────────────────────────────────────────────────────
-- La tarifa la pone la dueña: el sistema no trae precios de envío.
CREATE TABLE zonas_envio (
  id              TEXT    PRIMARY KEY,
  nombre          TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  tarifa          INTEGER NOT NULL CHECK (tarifa >= 0),
  impuesto        TEXT    NOT NULL DEFAULT 'itbms7' CHECK (impuesto IN ('itbms7', 'itbms10', 'itbms15', 'exento')),
  dias            TEXT    NOT NULL DEFAULT '',
  activa          INTEGER NOT NULL DEFAULT 1,
  orden           INTEGER NOT NULL DEFAULT 0,
  creada_en       INTEGER NOT NULL,
  actualizada_en  INTEGER NOT NULL
);

CREATE TABLE repartidores (
  id              TEXT    PRIMARY KEY,
  nombre          TEXT    NOT NULL,
  celular         TEXT,
  activo          INTEGER NOT NULL DEFAULT 1,
  creado_en       INTEGER NOT NULL,
  actualizado_en  INTEGER NOT NULL
);

CREATE TABLE entregas (
  id              TEXT    PRIMARY KEY,
  numero          TEXT    NOT NULL UNIQUE,
  venta_id        TEXT    REFERENCES ventas (id),
  contacto_id     TEXT    NOT NULL REFERENCES contactos (id),
  zona_id         TEXT    REFERENCES zonas_envio (id),
  repartidor_id   TEXT    REFERENCES repartidores (id),
  direccion       TEXT    NOT NULL DEFAULT '',
  referencia      TEXT    NOT NULL DEFAULT '',
  celular         TEXT,
  fecha           TEXT    NOT NULL,
  estado          TEXT    NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'en_ruta', 'entregada', 'fallida', 'cancelada')),
  orden_ruta      INTEGER NOT NULL DEFAULT 0,
  cobrar          INTEGER NOT NULL DEFAULT 0 CHECK (cobrar >= 0),     -- centavos que cobra el repartidor al entregar
  nota            TEXT    NOT NULL DEFAULT '',
  motivo          TEXT,
  entregada_en    INTEGER,
  creada_por      TEXT,
  creada_en       INTEGER NOT NULL,
  actualizada_en  INTEGER NOT NULL
);
CREATE INDEX entregas_fecha ON entregas (fecha, estado);
CREATE UNIQUE INDEX entregas_una_por_venta ON entregas (venta_id) WHERE venta_id IS NOT NULL AND estado <> 'cancelada';

CREATE TRIGGER entrega_no_se_borra BEFORE DELETE ON entregas
BEGIN SELECT RAISE(ABORT, 'las entregas no se borran: se cancelan con motivo'); END;
CREATE TRIGGER entrega_cerrada_congelada BEFORE UPDATE ON entregas
WHEN OLD.estado IN ('entregada', 'cancelada')
BEGIN SELECT RAISE(ABORT, 'una entrega entregada o cancelada ya no cambia'); END;

-- ── Tienda web ─────────────────────────────────────────────────────────────
CREATE TABLE pedidos_web (
  id               TEXT    PRIMARY KEY,
  externo_id       TEXT    NOT NULL UNIQUE,
  venta_id         TEXT    NOT NULL REFERENCES ventas (id),
  entrega_id       TEXT,
  contacto_id      TEXT    NOT NULL REFERENCES contactos (id),
  total            INTEGER NOT NULL,
  pago_metodo      TEXT    NOT NULL DEFAULT '',
  pago_referencia  TEXT    NOT NULL DEFAULT '',
  meta_event_id    TEXT,
  creado_en        INTEGER NOT NULL
);
CREATE INDEX pedidos_web_creado ON pedidos_web (creado_en);

-- Lo que va a Meta (API de Conversiones). Los datos de la persona salen YA
-- cifrados con SHA-256: aquí nunca se guarda su correo ni su celular en claro.
CREATE TABLE eventos_meta (
  id              TEXT    PRIMARY KEY,
  event_id        TEXT    NOT NULL UNIQUE,
  evento          TEXT    NOT NULL,
  origen_tipo     TEXT    NOT NULL,
  origen_id       TEXT    NOT NULL,
  payload         TEXT    NOT NULL,
  estado          TEXT    NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'enviado', 'simulado', 'error', 'descartado')),
  intentos        INTEGER NOT NULL DEFAULT 0,
  respuesta       TEXT,
  creado_en       INTEGER NOT NULL,
  enviado_en      INTEGER,
  actualizado_en  INTEGER NOT NULL
);
CREATE INDEX eventos_meta_estado ON eventos_meta (estado, creado_en);
