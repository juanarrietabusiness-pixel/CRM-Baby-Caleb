-- Etapa 6 · Alquiler: planes, mensualidad, pausa por falta de pago, soporte
-- que llega a la agencia y alta de negocios desde el panel. Solo agrega.

-- En cada negocio: cómo está su servicio. Lo escribe SOLO quien lo alquila;
-- aquí no hay ninguna acción que el propio negocio pueda usar para cambiarlo.
ALTER TABLE empresa ADD COLUMN servicio        TEXT    NOT NULL DEFAULT 'activo' CHECK (servicio IN ('activo', 'por_pagar', 'suspendido'));
ALTER TABLE empresa ADD COLUMN servicio_texto  TEXT    NOT NULL DEFAULT '';
ALTER TABLE empresa ADD COLUMN servicio_enlace TEXT;
ALTER TABLE empresa ADD COLUMN servicio_ref    TEXT;               -- la factura que lo causó
ALTER TABLE empresa ADD COLUMN servicio_manual INTEGER NOT NULL DEFAULT 0;  -- 1 = lo pausó una persona: solo una persona lo reactiva
ALTER TABLE empresa ADD COLUMN servicio_desde  INTEGER;

-- Los pedidos de ayuda que todavía no le llegaron a la agencia (se reintentan cada hora).
ALTER TABLE soporte_tickets ADD COLUMN enviado INTEGER NOT NULL DEFAULT 1;
UPDATE soporte_tickets SET enviado = 0 WHERE estado = 'abierto';

-- ── Lo que sigue solo se llena en la empresa que alquila el sistema ───────
-- Un plan es un servicio mensual del catálogo: su precio vive allá, no aquí.
CREATE TABLE planes_alquiler (
  articulo_id  TEXT    PRIMARY KEY REFERENCES articulos (id),
  incluye      TEXT    NOT NULL DEFAULT '',
  activo       INTEGER NOT NULL DEFAULT 1,
  creado_en    INTEGER NOT NULL
);

-- Qué iguala paga qué negocio (con su historia: al cambiar de plan queda la vieja).
CREATE TABLE igualas_del_sistema (
  iguala_id  TEXT    PRIMARY KEY REFERENCES igualas (id),
  slug       TEXT    NOT NULL,
  creada_en  INTEGER NOT NULL
);
CREATE INDEX igualas_del_sistema_slug ON igualas_del_sistema (slug);

CREATE TABLE altas_de_negocio (
  slug            TEXT    PRIMARY KEY,
  nombre          TEXT    NOT NULL,
  modo            TEXT    NOT NULL CHECK (modo IN ('productos', 'servicios', 'ambos')),
  contacto_id     TEXT    REFERENCES contactos (id),
  articulo_id     TEXT    REFERENCES articulos (id),
  estado          TEXT    NOT NULL DEFAULT 'creando' CHECK (estado IN ('creando', 'lista', 'fallo')),
  detalle         TEXT    NOT NULL DEFAULT '',
  pedida_por      TEXT,
  creada_en       INTEGER NOT NULL,
  actualizada_en  INTEGER NOT NULL
);

CREATE TABLE soporte_de_clientes (
  id              TEXT    PRIMARY KEY,                -- slug:ticket
  slug            TEXT    NOT NULL,
  negocio         TEXT    NOT NULL,
  ticket_id       TEXT    NOT NULL,
  numero          TEXT    NOT NULL,
  asunto          TEXT    NOT NULL,
  detalle         TEXT    NOT NULL DEFAULT '',
  pantalla        TEXT    NOT NULL DEFAULT '',
  quien           TEXT    NOT NULL DEFAULT '',
  estado          TEXT    NOT NULL DEFAULT 'abierto' CHECK (estado IN ('abierto', 'respondido', 'cerrado')),
  respuesta       TEXT    NOT NULL DEFAULT '',
  creado_en       INTEGER NOT NULL,
  actualizado_en  INTEGER NOT NULL
);
CREATE INDEX soporte_de_clientes_estado ON soporte_de_clientes (estado, creado_en);
