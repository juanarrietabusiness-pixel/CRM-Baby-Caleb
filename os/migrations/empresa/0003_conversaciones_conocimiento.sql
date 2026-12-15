-- Fase 1b: conversaciones (chatbot CRM), oportunidades, vendedoras,
-- conocimiento del bot y conexiones de canales.
--
-- Reglas que viven aquí y no en el código:
--  · un mensaje no se borra ni se le cambia el texto (solo su estado de envío);
--  · una oportunidad no se borra: se pierde con motivo;
--  · las versiones de una ficha y las revisiones diarias solo se agregan.

-- ── Canales: WhatsApp (QR o API), Instagram, Facebook, Telegram del equipo ──
-- Las credenciales van cifradas con la llave maestra (nunca en claro).
-- `secreto` es la parte privada de la URL del webhook de ese canal.
CREATE TABLE canales (
  id               TEXT    PRIMARY KEY,
  tipo             TEXT    NOT NULL CHECK (tipo IN ('whatsapp_qr', 'whatsapp_api', 'instagram', 'facebook', 'telegram', 'prueba')),
  nombre           TEXT    NOT NULL,
  modo             TEXT    NOT NULL DEFAULT 'simulado' CHECK (modo IN ('simulado', 'real')),
  activo           INTEGER NOT NULL DEFAULT 1,
  bot_activo       INTEGER NOT NULL DEFAULT 1,
  identificador    TEXT,
  credenciales     TEXT,
  secreto          TEXT    NOT NULL UNIQUE,
  ultimo_evento_en INTEGER,
  ultimo_error     TEXT,
  creado_en        INTEGER NOT NULL,
  actualizado_en   INTEGER NOT NULL
);

-- ── Conversaciones y mensajes ─────────────────────────────────────────────
CREATE TABLE conversaciones (
  id                   TEXT    PRIMARY KEY,
  canal_id             TEXT    NOT NULL REFERENCES canales (id),
  externo              TEXT    NOT NULL,
  contacto_id          TEXT    REFERENCES contactos (id),
  nombre               TEXT,
  estado               TEXT    NOT NULL DEFAULT 'abierta' CHECK (estado IN ('abierta', 'cerrada')),
  atiende              TEXT    NOT NULL DEFAULT 'bot' CHECK (atiende IN ('bot', 'persona')),
  asignada_a           TEXT    REFERENCES usuarios (id),
  bot_callado_hasta    INTEGER,
  motivo_persona       TEXT,
  no_leidos            INTEGER NOT NULL DEFAULT 0,
  ultimo_texto         TEXT,
  ultimo_en            INTEGER,
  ultimo_cliente_en    INTEGER,
  creado_en            INTEGER NOT NULL,
  actualizado_en       INTEGER NOT NULL
);
CREATE UNIQUE INDEX conversaciones_canal_externo ON conversaciones (canal_id, externo);
CREATE INDEX conversaciones_recientes ON conversaciones (estado, ultimo_en DESC);
CREATE INDEX conversaciones_asignada ON conversaciones (asignada_a, estado);
CREATE INDEX conversaciones_contacto ON conversaciones (contacto_id);

CREATE TRIGGER conversacion_no_se_borra BEFORE DELETE ON conversaciones
BEGIN SELECT RAISE(ABORT, 'Una conversación no se borra: se cierra.'); END;

CREATE TABLE mensajes (
  id              TEXT    PRIMARY KEY,
  conversacion_id TEXT    NOT NULL REFERENCES conversaciones (id),
  direccion       TEXT    NOT NULL CHECK (direccion IN ('entrante', 'saliente')),
  autor           TEXT    NOT NULL CHECK (autor IN ('cliente', 'bot', 'persona', 'sistema')),
  usuario_id      TEXT,
  texto           TEXT    NOT NULL DEFAULT '',
  adjunto         TEXT,
  externo_id      TEXT,
  envio           TEXT    NOT NULL DEFAULT 'recibido'
                  CHECK (envio IN ('recibido', 'pendiente', 'enviado', 'simulado', 'fallido', 'interno')),
  error           TEXT,
  creado_en       INTEGER NOT NULL
);
CREATE INDEX mensajes_conversacion ON mensajes (conversacion_id, creado_en);
CREATE UNIQUE INDEX mensajes_externo ON mensajes (conversacion_id, externo_id) WHERE externo_id IS NOT NULL;

CREATE TRIGGER mensaje_no_se_borra BEFORE DELETE ON mensajes
BEGIN SELECT RAISE(ABORT, 'Un mensaje no se borra.'); END;

CREATE TRIGGER mensaje_texto_congelado BEFORE UPDATE ON mensajes
WHEN NEW.texto IS NOT OLD.texto OR NEW.conversacion_id IS NOT OLD.conversacion_id OR NEW.autor IS NOT OLD.autor
  OR NEW.direccion IS NOT OLD.direccion OR NEW.creado_en IS NOT OLD.creado_en
BEGIN SELECT RAISE(ABORT, 'Un mensaje no se cambia: solo su estado de envío.'); END;

-- ── Oportunidades ────────────────────────────────────────────────────────
CREATE TABLE oportunidades (
  id              TEXT    PRIMARY KEY,
  contacto_id     TEXT    NOT NULL REFERENCES contactos (id),
  conversacion_id TEXT    REFERENCES conversaciones (id),
  titulo          TEXT    NOT NULL,
  etapa           TEXT    NOT NULL DEFAULT 'nueva'
                  CHECK (etapa IN ('nueva', 'calificada', 'propuesta', 'negociacion', 'ganada', 'perdida')),
  valor           INTEGER NOT NULL DEFAULT 0 CHECK (valor >= 0),
  vendedor_id     TEXT    REFERENCES usuarios (id),
  venta_id        TEXT    REFERENCES ventas (id),
  origen          TEXT    NOT NULL DEFAULT 'panel',
  motivo_perdida  TEXT,
  cerrada_en      INTEGER,
  creado_por      TEXT,
  creado_en       INTEGER NOT NULL,
  actualizado_en  INTEGER NOT NULL
);
CREATE INDEX oportunidades_etapa ON oportunidades (etapa, actualizado_en DESC);
CREATE INDEX oportunidades_vendedor ON oportunidades (vendedor_id, etapa);
CREATE INDEX oportunidades_contacto ON oportunidades (contacto_id);

CREATE TRIGGER oportunidad_no_se_borra BEFORE DELETE ON oportunidades
BEGIN SELECT RAISE(ABORT, 'Una oportunidad no se borra: se marca perdida con motivo.'); END;

CREATE TRIGGER oportunidad_perdida_con_motivo BEFORE UPDATE OF etapa ON oportunidades
WHEN NEW.etapa = 'perdida' AND (NEW.motivo_perdida IS NULL OR trim(NEW.motivo_perdida) = '')
BEGIN SELECT RAISE(ABORT, 'Para marcarla perdida hace falta el motivo.'); END;

-- ── Vendedoras: quién recibe conversaciones del bot ──────────────────────
ALTER TABLE usuarios ADD COLUMN recibe_conversaciones INTEGER NOT NULL DEFAULT 1;
ALTER TABLE usuarios ADD COLUMN telegram_codigo TEXT;
ALTER TABLE usuarios ADD COLUMN telegram_codigo_vence INTEGER;

-- ── Conocimiento del bot ─────────────────────────────────────────────────
-- Fichas estructuradas. Los datos vivos (precio, existencias, saldo) NO van
-- aquí: el bot los lee de sus tablas. Una ficha puede apuntar a un artículo.
CREATE TABLE fichas (
  id              TEXT    PRIMARY KEY,
  tipo            TEXT    NOT NULL CHECK (tipo IN ('empresa', 'servicio', 'producto', 'politica', 'pregunta', 'proceso')),
  titulo          TEXT    NOT NULL,
  contenido       TEXT    NOT NULL,
  palabras        TEXT    NOT NULL DEFAULT '',
  articulo_id     TEXT    REFERENCES articulos (id),
  estado          TEXT    NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador', 'publicada', 'archivada')),
  version         INTEGER NOT NULL DEFAULT 1,
  creado_por      TEXT,
  actualizado_por TEXT,
  creado_en       INTEGER NOT NULL,
  actualizado_en  INTEGER NOT NULL
);
CREATE INDEX fichas_estado ON fichas (estado, tipo);

CREATE TRIGGER ficha_no_se_borra BEFORE DELETE ON fichas
BEGIN SELECT RAISE(ABORT, 'Una ficha no se borra: se archiva.'); END;

CREATE TABLE fichas_versiones (
  id         TEXT    PRIMARY KEY,
  ficha_id   TEXT    NOT NULL REFERENCES fichas (id),
  version    INTEGER NOT NULL,
  titulo     TEXT    NOT NULL,
  contenido  TEXT    NOT NULL,
  estado     TEXT    NOT NULL,
  quien      TEXT,
  creado_en  INTEGER NOT NULL
);
CREATE INDEX fichas_versiones_ficha ON fichas_versiones (ficha_id, version DESC);
CREATE TRIGGER ficha_version_inmutable BEFORE UPDATE ON fichas_versiones
BEGIN SELECT RAISE(ABORT, 'El historial de una ficha no se cambia.'); END;
CREATE TRIGGER ficha_version_no_se_borra BEFORE DELETE ON fichas_versiones
BEGIN SELECT RAISE(ABORT, 'El historial de una ficha no se borra.'); END;

-- Reglas duras: lo que el bot nunca dice y lo que siempre pasa a una persona.
CREATE TABLE reglas_bot (
  id             TEXT    PRIMARY KEY,
  tipo           TEXT    NOT NULL CHECK (tipo IN ('nunca_decir', 'pasar_a_persona', 'siempre')),
  texto          TEXT    NOT NULL,
  activa         INTEGER NOT NULL DEFAULT 1,
  creado_por     TEXT,
  creado_en      INTEGER NOT NULL,
  actualizado_en INTEGER NOT NULL
);

-- Lo que el bot no supo contestar: se responde con una ficha nueva.
CREATE TABLE preguntas_sin_respuesta (
  id              TEXT    PRIMARY KEY,
  conversacion_id TEXT    REFERENCES conversaciones (id),
  pregunta        TEXT    NOT NULL,
  clave           TEXT    NOT NULL,
  veces           INTEGER NOT NULL DEFAULT 1,
  estado          TEXT    NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'resuelta', 'descartada')),
  ficha_id        TEXT    REFERENCES fichas (id),
  resuelta_por    TEXT,
  creado_en       INTEGER NOT NULL,
  actualizado_en  INTEGER NOT NULL
);
CREATE UNIQUE INDEX preguntas_pendientes_clave ON preguntas_sin_respuesta (clave) WHERE estado = 'pendiente';

-- Banco de pruebas: preguntas con lo que la respuesta debe (y no debe) decir.
CREATE TABLE banco_pruebas (
  id                TEXT    PRIMARY KEY,
  pregunta          TEXT    NOT NULL,
  debe_contener     TEXT    NOT NULL DEFAULT '',
  no_debe_contener  TEXT    NOT NULL DEFAULT '',
  debe_pasar        INTEGER NOT NULL DEFAULT 0,
  activa            INTEGER NOT NULL DEFAULT 1,
  ultimo_resultado  TEXT    CHECK (ultimo_resultado IN ('paso', 'fallo')),
  ultima_respuesta  TEXT,
  ultimo_detalle    TEXT,
  probada_en        INTEGER,
  creado_en         INTEGER NOT NULL,
  actualizado_en    INTEGER NOT NULL
);

-- La revisión de cada día (la arma el cron). Solo se agregan.
CREATE TABLE revisiones_bot (
  id         TEXT    PRIMARY KEY,
  fecha      TEXT    NOT NULL UNIQUE,
  datos      TEXT    NOT NULL,
  creado_en  INTEGER NOT NULL
);
CREATE TRIGGER revision_inmutable BEFORE UPDATE ON revisiones_bot
BEGIN SELECT RAISE(ABORT, 'Una revisión diaria no se cambia.'); END;
