-- Etapa 3: facturar y dinero.

-- Cada recordatorio de pago que salió (o que quedó listo para mandar por WhatsApp a mano).
CREATE TABLE recordatorios (
  id           TEXT    PRIMARY KEY,
  factura_id   TEXT    NOT NULL REFERENCES facturas (id),
  contacto_id  TEXT    NOT NULL REFERENCES contactos (id),
  via          TEXT    NOT NULL CHECK (via IN ('chat', 'correo', 'enlace')),
  saldo        INTEGER NOT NULL,
  quien        TEXT    NOT NULL,
  creado_en    INTEGER NOT NULL
);
CREATE INDEX recordatorios_factura ON recordatorios (factura_id, creado_en);
CREATE INDEX recordatorios_contacto ON recordatorios (contacto_id, creado_en);

-- De dónde salió cada carga: un archivo del banco, o una foto/PDF/texto que leyó la IA.
ALTER TABLE banco_importaciones ADD COLUMN origen TEXT NOT NULL DEFAULT 'archivo';

-- Un solo depósito puede pagar varias facturas: las partidas del banco que suma.
CREATE TABLE banco_lineas (
  movimiento_id  TEXT NOT NULL REFERENCES banco_movimientos (id),
  linea_id       TEXT NOT NULL UNIQUE REFERENCES asiento_lineas (id),
  PRIMARY KEY (movimiento_id, linea_id)
);

-- La misma regla de siempre (la partida es del banco, está vigente y el monto es exacto),
-- ahora también cuando son varias partidas que suman el depósito.
DROP TRIGGER banco_concilia_con_banco;
CREATE TRIGGER banco_concilia_con_banco BEFORE UPDATE ON banco_movimientos
WHEN NEW.linea_id IS NOT NULL AND NEW.linea_id IS NOT OLD.linea_id
 AND NOT EXISTS (
   SELECT 1 FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
   WHERE l.id = NEW.linea_id AND l.cuenta = '1102' AND a.tipo = 'asiento' AND a.revertido = 0
     AND ((NEW.monto > 0 AND l.debe = NEW.monto) OR (NEW.monto < 0 AND l.haber = -NEW.monto)))
 AND NOT (
   EXISTS (SELECT 1 FROM banco_lineas b WHERE b.movimiento_id = NEW.id AND b.linea_id = NEW.linea_id)
   AND NOT EXISTS (
     SELECT 1 FROM banco_lineas b JOIN asiento_lineas l ON l.id = b.linea_id JOIN asientos a ON a.id = l.asiento_id
     WHERE b.movimiento_id = NEW.id AND (l.cuenta <> '1102' OR a.tipo <> 'asiento' OR a.revertido <> 0))
   AND (SELECT COALESCE(SUM(l.debe - l.haber), 0) FROM banco_lineas b JOIN asiento_lineas l ON l.id = b.linea_id WHERE b.movimiento_id = NEW.id) = NEW.monto)
BEGIN SELECT RAISE(ABORT, 'ese movimiento no corresponde a esa partida del banco (monto o cuenta distintos)'); END;
