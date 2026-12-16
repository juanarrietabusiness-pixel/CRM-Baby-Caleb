-- Fase 4: nómina de Panamá, el agente, marketing, socios con puntos y soporte.
--
-- Como en todo el sistema: una planilla aprobada no se edita (se anula con
-- motivo y se hace otra), los puntos son movimientos que no se borran y lo
-- que el agente pide queda escrito.

INSERT INTO secuencias (serie, prefijo, relleno) VALUES
  ('empleado', 'EMP-', 4),
  ('planilla', 'PL-', 5),
  ('adelanto', 'AD-', 5),
  ('campana', 'CA-', 4),
  ('soporte', 'SOP-', 4);

INSERT INTO cuentas (codigo, nombre, tipo, grupo, orden, descripcion) VALUES
  ('1140', 'Adelantos y préstamos a empleados', 'activo', 'Activo corriente', 160, 'Lo adelantado a un empleado que se descuenta en planilla.'),
  ('2135', 'ISR retenido a empleados por pagar', 'pasivo', 'Pasivo corriente', 345, 'Lo retenido en planilla que se paga a la DGI.'),
  ('2140', 'Sueldos por pagar', 'pasivo', 'Pasivo corriente', 350, 'El neto de una planilla aprobada que aún no se paga.'),
  ('2150', 'Décimo tercer mes por pagar', 'pasivo', 'Pasivo corriente', 360, 'Lo que se acumula en cada planilla y se paga en abril, agosto y diciembre.'),
  ('6201', 'Sueldos y salarios', 'gasto', 'Gastos de personal', 1100, ''),
  ('6202', 'Cuotas patronales', 'gasto', 'Gastos de personal', 1110, 'CSS, seguro educativo y riesgos profesionales que paga la empresa.'),
  ('6203', 'Décimo tercer mes', 'gasto', 'Gastos de personal', 1120, ''),
  ('6204', 'Prestaciones laborales', 'gasto', 'Gastos de personal', 1130, 'Prima de antigüedad, indemnización y otras de una liquidación.');

-- ── Empleados ─────────────────────────────────────────────────────────────
CREATE TABLE empleados (
  id               TEXT    PRIMARY KEY,
  codigo           TEXT    NOT NULL UNIQUE,
  nombre           TEXT    NOT NULL,
  cedula           TEXT    NOT NULL DEFAULT '',
  seguro_social    TEXT    NOT NULL DEFAULT '',
  cargo            TEXT    NOT NULL DEFAULT '',
  correo           TEXT    NOT NULL DEFAULT '',
  celular          TEXT,
  fecha_ingreso    TEXT    NOT NULL,
  fecha_salida     TEXT,
  salario_mensual  INTEGER NOT NULL CHECK (salario_mensual >= 0),
  forma_pago       TEXT    NOT NULL DEFAULT 'transferencia' CHECK (forma_pago IN ('transferencia', 'efectivo', 'cheque')),
  cuenta_banco     TEXT    NOT NULL DEFAULT '',
  usuario_id       TEXT,
  activo           INTEGER NOT NULL DEFAULT 1,
  notas            TEXT    NOT NULL DEFAULT '',
  creado_en        INTEGER NOT NULL,
  actualizado_en   INTEGER NOT NULL
);
CREATE INDEX empleados_activo ON empleados (activo, nombre);
CREATE TRIGGER empleado_no_se_borra BEFORE DELETE ON empleados
BEGIN SELECT RAISE(ABORT, 'los empleados no se borran: se dan de baja'); END;

-- ── Planillas ─────────────────────────────────────────────────────────────
-- El número se toma al APROBAR (sin huecos). `tasas` guarda las tasas con que
-- se calculó: si mañana cambian, la planilla vieja sigue diciendo lo mismo.
CREATE TABLE planillas (
  id                TEXT    PRIMARY KEY,
  numero            TEXT    UNIQUE,
  tipo              TEXT    NOT NULL CHECK (tipo IN ('quincenal', 'decimo', 'liquidacion')),
  desde             TEXT    NOT NULL,
  hasta             TEXT    NOT NULL,
  fecha_pago        TEXT    NOT NULL,
  estado            TEXT    NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador', 'aprobada', 'pagada', 'anulada')),
  tasas             TEXT    NOT NULL DEFAULT '{}',
  notas             TEXT    NOT NULL DEFAULT '',
  bruto             INTEGER NOT NULL DEFAULT 0,
  deducciones       INTEGER NOT NULL DEFAULT 0,
  neto              INTEGER NOT NULL DEFAULT 0,
  patronal          INTEGER NOT NULL DEFAULT 0,
  provision_decimo  INTEGER NOT NULL DEFAULT 0,
  metodo_pago       TEXT,
  creada_por        TEXT,
  aprobada_por      TEXT,
  aprobada_en       INTEGER,
  pagada_en         INTEGER,
  fecha_pagada      TEXT,
  anulada_motivo    TEXT,
  creada_en         INTEGER NOT NULL,
  actualizada_en    INTEGER NOT NULL
);
CREATE INDEX planillas_estado ON planillas (estado, hasta);
CREATE TRIGGER planilla_no_se_borra BEFORE DELETE ON planillas
WHEN OLD.estado <> 'borrador'
BEGIN SELECT RAISE(ABORT, 'una planilla aprobada no se borra: se anula con motivo'); END;
CREATE TRIGGER planilla_congelada BEFORE UPDATE ON planillas
WHEN OLD.estado <> 'borrador' AND (
     NEW.numero IS NOT OLD.numero OR NEW.tipo IS NOT OLD.tipo OR NEW.desde IS NOT OLD.desde OR NEW.hasta IS NOT OLD.hasta
  OR NEW.tasas IS NOT OLD.tasas OR NEW.bruto IS NOT OLD.bruto OR NEW.deducciones IS NOT OLD.deducciones
  OR NEW.neto IS NOT OLD.neto OR NEW.patronal IS NOT OLD.patronal OR NEW.provision_decimo IS NOT OLD.provision_decimo
  OR (OLD.estado = 'anulada' AND NEW.estado IS NOT OLD.estado)
  OR (OLD.estado = 'aprobada' AND NEW.estado NOT IN ('aprobada', 'pagada', 'anulada'))
  OR (OLD.estado = 'pagada' AND NEW.estado NOT IN ('pagada', 'anulada'))
)
BEGIN SELECT RAISE(ABORT, 'la planilla está aprobada: no se cambia (se anula con motivo)'); END;
CREATE TRIGGER planilla_aprobada_con_numero BEFORE UPDATE OF estado ON planillas
WHEN NEW.estado <> 'borrador' AND NEW.numero IS NULL
BEGIN SELECT RAISE(ABORT, 'una planilla aprobada lleva número'); END;

CREATE TABLE planillas_lineas (
  id                    TEXT    PRIMARY KEY,
  planilla_id           TEXT    NOT NULL REFERENCES planillas (id),
  empleado_id           TEXT    NOT NULL REFERENCES empleados (id),
  salario               INTEGER NOT NULL DEFAULT 0,
  dias                  INTEGER NOT NULL DEFAULT 15,
  horas_extra           INTEGER NOT NULL DEFAULT 0,
  bono                  INTEGER NOT NULL DEFAULT 0,
  bono_motivo           TEXT    NOT NULL DEFAULT '',
  vacaciones_dias       INTEGER NOT NULL DEFAULT 0,
  vacaciones            INTEGER NOT NULL DEFAULT 0,
  otros_ingresos        INTEGER NOT NULL DEFAULT 0,
  sin_cuotas            INTEGER NOT NULL DEFAULT 0,
  sin_cuotas_motivo     TEXT    NOT NULL DEFAULT '',
  decimo                INTEGER NOT NULL DEFAULT 0,
  bruto                 INTEGER NOT NULL DEFAULT 0,
  css_empleado          INTEGER NOT NULL DEFAULT 0,
  se_empleado           INTEGER NOT NULL DEFAULT 0,
  isr                   INTEGER NOT NULL DEFAULT 0,
  adelantos             INTEGER NOT NULL DEFAULT 0,
  otras_deducciones     INTEGER NOT NULL DEFAULT 0,
  otras_motivo          TEXT    NOT NULL DEFAULT '',
  neto                  INTEGER NOT NULL DEFAULT 0,
  css_patrono           INTEGER NOT NULL DEFAULT 0,
  se_patrono            INTEGER NOT NULL DEFAULT 0,
  riesgo                INTEGER NOT NULL DEFAULT 0,
  provision_decimo      INTEGER NOT NULL DEFAULT 0,
  comprobante_enviado   INTEGER NOT NULL DEFAULT 0,
  UNIQUE (planilla_id, empleado_id)
);
CREATE INDEX planillas_lineas_empleado ON planillas_lineas (empleado_id);
CREATE TRIGGER planilla_linea_congelada BEFORE UPDATE ON planillas_lineas
WHEN (SELECT estado FROM planillas WHERE id = OLD.planilla_id) <> 'borrador'
 AND (NEW.bruto IS NOT OLD.bruto OR NEW.neto IS NOT OLD.neto OR NEW.isr IS NOT OLD.isr OR NEW.css_empleado IS NOT OLD.css_empleado
   OR NEW.se_empleado IS NOT OLD.se_empleado OR NEW.adelantos IS NOT OLD.adelantos OR NEW.otras_deducciones IS NOT OLD.otras_deducciones
   OR NEW.css_patrono IS NOT OLD.css_patrono OR NEW.se_patrono IS NOT OLD.se_patrono OR NEW.riesgo IS NOT OLD.riesgo
   OR NEW.provision_decimo IS NOT OLD.provision_decimo OR NEW.salario IS NOT OLD.salario OR NEW.decimo IS NOT OLD.decimo)
BEGIN SELECT RAISE(ABORT, 'la planilla está aprobada: sus líneas no se cambian'); END;
CREATE TRIGGER planilla_linea_no_se_borra BEFORE DELETE ON planillas_lineas
WHEN (SELECT estado FROM planillas WHERE id = OLD.planilla_id) <> 'borrador'
BEGIN SELECT RAISE(ABORT, 'la planilla está aprobada: sus líneas no se borran'); END;

-- ── Adelantos y préstamos ─────────────────────────────────────────────────
CREATE TABLE adelantos (
  id              TEXT    PRIMARY KEY,
  numero          TEXT    NOT NULL UNIQUE,
  empleado_id     TEXT    NOT NULL REFERENCES empleados (id),
  fecha           TEXT    NOT NULL,
  monto           INTEGER NOT NULL CHECK (monto > 0),
  cuota           INTEGER NOT NULL CHECK (cuota > 0),
  metodo          TEXT    NOT NULL DEFAULT 'transferencia',
  motivo          TEXT    NOT NULL DEFAULT '',
  estado          TEXT    NOT NULL DEFAULT 'activo' CHECK (estado IN ('activo', 'anulado')),
  anulado_motivo  TEXT,
  creado_por      TEXT,
  creado_en       INTEGER NOT NULL,
  actualizado_en  INTEGER NOT NULL
);
CREATE INDEX adelantos_empleado ON adelantos (empleado_id, estado);
CREATE TRIGGER adelanto_no_se_borra BEFORE DELETE ON adelantos
BEGIN SELECT RAISE(ABORT, 'un adelanto no se borra: se anula con motivo'); END;

-- Lo que cada planilla descuenta de cada adelanto (cuenta solo si la planilla está aprobada o pagada).
CREATE TABLE adelantos_abonos (
  id           TEXT    PRIMARY KEY,
  adelanto_id  TEXT    NOT NULL REFERENCES adelantos (id),
  planilla_id  TEXT    NOT NULL REFERENCES planillas (id),
  monto        INTEGER NOT NULL CHECK (monto > 0),
  UNIQUE (adelanto_id, planilla_id)
);

-- ── El agente ─────────────────────────────────────────────────────────────
CREATE TABLE agente_hilos (
  id              TEXT    PRIMARY KEY,
  usuario_id      TEXT    NOT NULL,
  canal           TEXT    NOT NULL DEFAULT 'panel' CHECK (canal IN ('panel', 'telegram')),
  titulo          TEXT    NOT NULL DEFAULT '',
  creado_en       INTEGER NOT NULL,
  actualizado_en  INTEGER NOT NULL
);
CREATE INDEX agente_hilos_usuario ON agente_hilos (usuario_id, actualizado_en);

CREATE TABLE agente_mensajes (
  id           TEXT    PRIMARY KEY,
  hilo_id      TEXT    NOT NULL REFERENCES agente_hilos (id),
  autor        TEXT    NOT NULL CHECK (autor IN ('persona', 'agente', 'herramienta')),
  texto        TEXT    NOT NULL DEFAULT '',
  herramienta  TEXT,
  argumentos   TEXT,
  resultado    TEXT,
  creado_en    INTEGER NOT NULL
);
CREATE INDEX agente_mensajes_hilo ON agente_mensajes (hilo_id, creado_en);
CREATE TRIGGER agente_mensaje_no_se_cambia BEFORE UPDATE ON agente_mensajes
BEGIN SELECT RAISE(ABORT, 'el registro del agente no se cambia'); END;
CREATE TRIGGER agente_mensaje_no_se_borra BEFORE DELETE ON agente_mensajes
BEGIN SELECT RAISE(ABORT, 'el registro del agente no se borra'); END;

-- Cada llamada a la IA (agente o bot) con sus tokens y su costo en millonésimas de dólar.
CREATE TABLE ia_consumo (
  id              TEXT    PRIMARY KEY,
  uso             TEXT    NOT NULL CHECK (uso IN ('agente', 'bot')),
  modelo          TEXT    NOT NULL,
  tokens_entrada  INTEGER NOT NULL DEFAULT 0,
  tokens_salida   INTEGER NOT NULL DEFAULT 0,
  costo_micro     INTEGER NOT NULL DEFAULT 0,
  usuario_id      TEXT,
  creado_en       INTEGER NOT NULL
);
CREATE INDEX ia_consumo_fecha ON ia_consumo (creado_en);

-- ── Marketing ─────────────────────────────────────────────────────────────
CREATE TABLE campanas (
  id               TEXT    PRIMARY KEY,
  numero           TEXT    NOT NULL UNIQUE,
  nombre           TEXT    NOT NULL,
  canal            TEXT    NOT NULL CHECK (canal IN ('whatsapp', 'correo')),
  lista_id         TEXT,
  asunto           TEXT    NOT NULL DEFAULT '',
  mensaje          TEXT    NOT NULL,
  enlace_destino   TEXT    NOT NULL DEFAULT '',
  enlace_codigo    TEXT,
  enlace_corto     TEXT    NOT NULL DEFAULT '',
  canal_id         TEXT,
  estado           TEXT    NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador', 'enviando', 'terminada', 'cancelada')),
  por_dia          INTEGER NOT NULL DEFAULT 40 CHECK (por_dia BETWEEN 1 AND 1000),
  total            INTEGER NOT NULL DEFAULT 0,
  enviados         INTEGER NOT NULL DEFAULT 0,
  fallidos         INTEGER NOT NULL DEFAULT 0,
  creada_por       TEXT,
  lanzada_por      TEXT,
  lanzada_en       INTEGER,
  creada_en        INTEGER NOT NULL,
  actualizada_en   INTEGER NOT NULL
);
CREATE INDEX campanas_estado ON campanas (estado, creada_en);
CREATE TRIGGER campana_no_se_borra BEFORE DELETE ON campanas
WHEN OLD.estado <> 'borrador'
BEGIN SELECT RAISE(ABORT, 'una campaña lanzada no se borra: se cancela'); END;

CREATE TABLE campanas_envios (
  id           TEXT    PRIMARY KEY,
  campana_id   TEXT    NOT NULL REFERENCES campanas (id),
  contacto_id  TEXT    NOT NULL REFERENCES contactos (id),
  destino      TEXT    NOT NULL,
  estado       TEXT    NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'enviado', 'simulado', 'fallido', 'omitido')),
  error        TEXT,
  enviado_en   INTEGER,
  UNIQUE (campana_id, contacto_id)
);
CREATE INDEX campanas_envios_pendientes ON campanas_envios (estado, campana_id);

-- Enlaces cortos que cuentan clics: /l/<código>.
CREATE TABLE enlaces (
  codigo      TEXT    PRIMARY KEY,
  destino     TEXT    NOT NULL,
  campana_id  TEXT,
  clics       INTEGER NOT NULL DEFAULT 0,
  creado_en   INTEGER NOT NULL
);

-- Cada correo que sale (comprobantes de pago, campañas).
CREATE TABLE correos (
  id          TEXT    PRIMARY KEY,
  para        TEXT    NOT NULL,
  asunto      TEXT    NOT NULL,
  entidad     TEXT,
  entidad_id  TEXT,
  estado      TEXT    NOT NULL CHECK (estado IN ('simulado', 'enviado', 'fallido')),
  error       TEXT,
  creado_en   INTEGER NOT NULL
);
CREATE INDEX correos_fecha ON correos (creado_en);

-- ── Socios con puntos ─────────────────────────────────────────────────────
-- El saldo de un contacto es la suma de sus movimientos; ninguno se edita.
CREATE TABLE puntos_movimientos (
  id           TEXT    PRIMARY KEY,
  contacto_id  TEXT    NOT NULL REFERENCES contactos (id),
  puntos       INTEGER NOT NULL CHECK (puntos <> 0),
  tipo         TEXT    NOT NULL CHECK (tipo IN ('compra', 'referido', 'canje', 'ajuste')),
  factura_id   TEXT,
  motivo       TEXT    NOT NULL DEFAULT '',
  creado_por   TEXT,
  creado_en    INTEGER NOT NULL
);
CREATE INDEX puntos_contacto ON puntos_movimientos (contacto_id, creado_en);
CREATE UNIQUE INDEX puntos_una_vez_por_factura ON puntos_movimientos (factura_id, tipo, contacto_id) WHERE factura_id IS NOT NULL;
CREATE TRIGGER puntos_no_se_cambian BEFORE UPDATE ON puntos_movimientos
BEGIN SELECT RAISE(ABORT, 'los movimientos de puntos no se cambian: se hace un ajuste'); END;
CREATE TRIGGER puntos_no_se_borran BEFORE DELETE ON puntos_movimientos
BEGIN SELECT RAISE(ABORT, 'los movimientos de puntos no se borran: se hace un ajuste'); END;

-- Quien refirió la venta (programa de vendedores externos): gana puntos cuando se cobra.
ALTER TABLE ventas ADD COLUMN referido_por TEXT REFERENCES contactos (id);

-- ── Soporte ───────────────────────────────────────────────────────────────
CREATE TABLE soporte_tickets (
  id              TEXT    PRIMARY KEY,
  numero          TEXT    NOT NULL UNIQUE,
  asunto          TEXT    NOT NULL,
  detalle         TEXT    NOT NULL DEFAULT '',
  pantalla        TEXT    NOT NULL DEFAULT '',
  estado          TEXT    NOT NULL DEFAULT 'abierto' CHECK (estado IN ('abierto', 'respondido', 'cerrado')),
  respuesta       TEXT    NOT NULL DEFAULT '',
  creado_por      TEXT,
  quien           TEXT    NOT NULL DEFAULT '',
  creado_en       INTEGER NOT NULL,
  actualizado_en  INTEGER NOT NULL
);
