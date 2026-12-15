-- Juancito Ads OS · núcleo (fase 0)
--
-- Cada negocio tiene SU base con este esquema. Nace vacía: ni contactos, ni
-- artículos, ni conocimiento de ninguna otra empresa. Lo único que se siembra
-- es lo que el sistema necesita para arrancar (la fila de la empresa y las
-- series de numeración).
--
-- Convenciones:
--   · fechas y horas en milisegundos desde 1970 (INTEGER), en UTC;
--   · fechas de calendario como texto YYYY-MM-DD (hora de Panamá);
--   · dinero en CENTAVOS (INTEGER) — nunca REAL;
--   · ids de texto generados por la aplicación (prefijo + aleatorio).

-- ── La empresa: una sola fila ─────────────────────────────────────────────
CREATE TABLE empresa (
  id                        INTEGER PRIMARY KEY CHECK (id = 1),
  nombre                    TEXT    NOT NULL DEFAULT '',
  ruc                       TEXT    NOT NULL DEFAULT '',
  dv                        TEXT    NOT NULL DEFAULT '',
  direccion                 TEXT    NOT NULL DEFAULT '',
  telefono                  TEXT    NOT NULL DEFAULT '',
  correo                    TEXT    NOT NULL DEFAULT '',
  logo_archivo              TEXT,
  color_acento              TEXT    NOT NULL DEFAULT '#1E90FF',
  itbms_tasa                INTEGER NOT NULL DEFAULT 700,          -- puntos básicos: 700 = 7 %
  moneda                    TEXT    NOT NULL DEFAULT 'USD',
  zona_horaria              TEXT    NOT NULL DEFAULT 'America/Panama',
  modo                      TEXT    NOT NULL DEFAULT 'ambos' CHECK (modo IN ('productos', 'servicios', 'ambos')),
  modulos                   TEXT    NOT NULL DEFAULT '{}',          -- JSON { idModulo: true|false }
  ajustes                   TEXT    NOT NULL DEFAULT '{}',          -- JSON { idModulo: {…} }
  fecha_bloqueo             TEXT,                                   -- YYYY-MM-DD: lo de esa fecha o antes ya no se toca
  instalada                 INTEGER NOT NULL DEFAULT 0,
  codigo_instalacion_hash   TEXT,
  codigo_instalacion_vence  INTEGER,
  creada_en                 INTEGER NOT NULL,
  actualizada_en            INTEGER NOT NULL
);
INSERT INTO empresa (id, creada_en, actualizada_en)
VALUES (1, CAST(unixepoch('subsec') * 1000 AS INTEGER), CAST(unixepoch('subsec') * 1000 AS INTEGER));

-- ── Personas que entran al sistema ────────────────────────────────────────
-- Un rol por persona. "agente" es la IA: no tiene contraseña, entra solo con
-- llave de MCP y todo lo sensible que pida queda por confirmar.
CREATE TABLE usuarios (
  id                  TEXT    PRIMARY KEY,
  nombre              TEXT    NOT NULL,
  correo              TEXT    NOT NULL COLLATE NOCASE UNIQUE,
  clave_hash          TEXT,
  rol                 TEXT    NOT NULL CHECK (rol IN ('vendedor', 'caja', 'contador', 'gerencia', 'administrador', 'agente')),
  activo              INTEGER NOT NULL DEFAULT 1,
  totp_cifrado        TEXT,
  totp_activo         INTEGER NOT NULL DEFAULT 0,
  intentos_fallidos   INTEGER NOT NULL DEFAULT 0,
  bloqueado_hasta     INTEGER,
  ultimo_acceso       INTEGER,
  telegram_chat_id    TEXT,
  creado_en           INTEGER NOT NULL,
  actualizado_en      INTEGER NOT NULL
);

-- El id de la sesión es el SHA-256 del token de la cookie: si alguien lee la
-- base, no se lleva sesiones utilizables.
CREATE TABLE sesiones (
  id                TEXT    PRIMARY KEY,
  usuario_id        TEXT    NOT NULL REFERENCES usuarios (id),
  creada_en         INTEGER NOT NULL,
  ultima_actividad  INTEGER NOT NULL,
  vence_en          INTEGER NOT NULL,
  dosfa_pendiente   INTEGER NOT NULL DEFAULT 0,
  ip                TEXT,
  navegador         TEXT,
  revocada          INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX sesiones_usuario ON sesiones (usuario_id);

-- Bitácora de accesos: ingresos, fallos, bloqueos, salidas, uso de llaves.
CREATE TABLE accesos (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id  TEXT,
  correo      TEXT,
  evento      TEXT    NOT NULL,
  ip          TEXT,
  navegador   TEXT,
  en          INTEGER NOT NULL
);
CREATE INDEX accesos_ip_en ON accesos (ip, en);
CREATE INDEX accesos_en ON accesos (en);

-- ── Contactos: clientes, proveedores, socios ──────────────────────────────
-- El celular es la llave: un número, un contacto (aunque esté archivado).
CREATE TABLE contactos (
  id                  TEXT    PRIMARY KEY,
  tipo                TEXT    NOT NULL DEFAULT 'persona' CHECK (tipo IN ('persona', 'empresa')),
  nombre              TEXT    NOT NULL,
  nombre_confirmado   INTEGER NOT NULL DEFAULT 0,
  celular             TEXT,
  correo              TEXT,
  ruc                 TEXT,
  dv                  TEXT,
  tipo_receptor       TEXT    NOT NULL DEFAULT 'consumidor_final'
                      CHECK (tipo_receptor IN ('consumidor_final', 'contribuyente', 'gobierno', 'extranjero')),
  direccion           TEXT,
  es_cliente          INTEGER NOT NULL DEFAULT 0,
  es_proveedor        INTEGER NOT NULL DEFAULT 0,
  permiso_contacto    TEXT    NOT NULL DEFAULT 'desconocido' CHECK (permiso_contacto IN ('si', 'no', 'desconocido')),
  origen              TEXT    NOT NULL DEFAULT 'panel',
  archivado           INTEGER NOT NULL DEFAULT 0,
  creado_por          TEXT,
  creado_en           INTEGER NOT NULL,
  actualizado_en      INTEGER NOT NULL
);
CREATE UNIQUE INDEX contactos_celular ON contactos (celular) WHERE celular IS NOT NULL;
CREATE INDEX contactos_nombre ON contactos (nombre COLLATE NOCASE);

CREATE TABLE etiquetas (
  id      TEXT PRIMARY KEY,
  nombre  TEXT NOT NULL COLLATE NOCASE UNIQUE,
  color   TEXT NOT NULL DEFAULT 'accent'
);

CREATE TABLE contacto_etiquetas (
  contacto_id  TEXT NOT NULL REFERENCES contactos (id),
  etiqueta_id  TEXT NOT NULL REFERENCES etiquetas (id),
  PRIMARY KEY (contacto_id, etiqueta_id)
);

-- Listas guardadas: un filtro con nombre, que se vuelve a abrir y se descarga.
CREATE TABLE listas (
  id          TEXT    PRIMARY KEY,
  nombre      TEXT    NOT NULL,
  entidad     TEXT    NOT NULL,
  filtro      TEXT    NOT NULL DEFAULT '{}',
  creada_por  TEXT,
  creada_en   INTEGER NOT NULL
);

-- ── Artículos: productos, servicios, kits e igualas ───────────────────────
-- El precio va SIN ITBMS y en centavos. El impuesto se guarda por artículo.
CREATE TABLE articulos (
  id                TEXT    PRIMARY KEY,
  codigo            TEXT    UNIQUE,
  nombre            TEXT    NOT NULL,
  tipo              TEXT    NOT NULL CHECK (tipo IN ('producto', 'servicio', 'kit', 'iguala')),
  descripcion       TEXT    NOT NULL DEFAULT '',
  precio            INTEGER NOT NULL DEFAULT 0 CHECK (precio >= 0),
  costo             INTEGER NOT NULL DEFAULT 0 CHECK (costo >= 0),
  impuesto          TEXT    NOT NULL DEFAULT 'itbms7' CHECK (impuesto IN ('itbms7', 'itbms10', 'itbms15', 'exento')),
  lleva_inventario  INTEGER NOT NULL DEFAULT 0,
  unidad            TEXT    NOT NULL DEFAULT 'unidad',
  codigo_barras     TEXT,
  categoria         TEXT    NOT NULL DEFAULT '',
  periodicidad      TEXT    CHECK (periodicidad IS NULL OR periodicidad IN ('mensual', 'trimestral', 'anual')),
  activo            INTEGER NOT NULL DEFAULT 1,
  creado_en         INTEGER NOT NULL,
  actualizado_en    INTEGER NOT NULL
);
CREATE INDEX articulos_nombre ON articulos (nombre COLLATE NOCASE);
CREATE UNIQUE INDEX articulos_barras ON articulos (codigo_barras) WHERE codigo_barras IS NOT NULL;

-- ── Numeración sin huecos ─────────────────────────────────────────────────
-- Cada serie toma su número DENTRO de la misma transacción que crea el
-- documento (src/nucleo/secuencias.ts): si el documento no se guarda, el
-- número tampoco se gasta.
CREATE TABLE secuencias (
  serie      TEXT    PRIMARY KEY,
  prefijo    TEXT    NOT NULL,
  siguiente  INTEGER NOT NULL DEFAULT 1 CHECK (siguiente >= 1),
  relleno    INTEGER NOT NULL DEFAULT 5
);
INSERT INTO secuencias (serie, prefijo, relleno) VALUES ('articulo', 'ART-', 4);

-- ── Bitácora: solo se agrega ──────────────────────────────────────────────
CREATE TABLE bitacora (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  en          INTEGER NOT NULL,
  usuario_id  TEXT,
  quien       TEXT    NOT NULL,
  canal       TEXT    NOT NULL CHECK (canal IN ('panel', 'mcp', 'agente', 'sistema', 'api', 'telegram')),
  entidad     TEXT    NOT NULL,
  entidad_id  TEXT,
  accion      TEXT    NOT NULL,
  antes       TEXT,
  despues     TEXT,
  motivo      TEXT
);
CREATE INDEX bitacora_entidad ON bitacora (entidad, entidad_id, id);
CREATE INDEX bitacora_en ON bitacora (en);

CREATE TRIGGER bitacora_no_se_edita BEFORE UPDATE ON bitacora
BEGIN SELECT RAISE(ABORT, 'la bitácora no se edita'); END;
CREATE TRIGGER bitacora_no_se_borra BEFORE DELETE ON bitacora
BEGIN SELECT RAISE(ABORT, 'la bitácora no se borra'); END;

-- ── Notas y actividades de cualquier ficha ────────────────────────────────
CREATE TABLE notas_actividades (
  id          TEXT    PRIMARY KEY,
  entidad     TEXT    NOT NULL,
  entidad_id  TEXT    NOT NULL,
  tipo        TEXT    NOT NULL DEFAULT 'nota' CHECK (tipo IN ('nota', 'llamada', 'reunion', 'tarea', 'correo', 'whatsapp')),
  texto       TEXT    NOT NULL,
  vence       TEXT,
  hecha       INTEGER NOT NULL DEFAULT 0,
  usuario_id  TEXT,
  quien       TEXT    NOT NULL,
  creada_en   INTEGER NOT NULL
);
CREATE INDEX notas_entidad ON notas_actividades (entidad, entidad_id, creada_en);

-- ── Archivos (el contenido vive en el R2 de la empresa) ───────────────────
CREATE TABLE archivos (
  id          TEXT    PRIMARY KEY,
  entidad     TEXT,
  entidad_id  TEXT,
  nombre      TEXT    NOT NULL,
  tipo_mime   TEXT    NOT NULL,
  tamano      INTEGER NOT NULL,
  clave_r2    TEXT    NOT NULL UNIQUE,
  subido_por  TEXT,
  creado_en   INTEGER NOT NULL
);

-- ── Llaves de MCP / API: una por persona o por agente ─────────────────────
-- Se guarda el SHA-256 de la llave; la llave completa se ve UNA vez.
CREATE TABLE claves_api (
  id           TEXT    PRIMARY KEY,
  usuario_id   TEXT    NOT NULL REFERENCES usuarios (id),
  nombre       TEXT    NOT NULL,
  prefijo      TEXT    NOT NULL,
  hash         TEXT    NOT NULL UNIQUE,
  creada_en    INTEGER NOT NULL,
  ultimo_uso   INTEGER,
  revocada_en  INTEGER
);

-- ── Secretos de integraciones, cifrados (Meta, PAC, Yappy, IA…) ───────────
-- AES-GCM con la llave maestra del Worker. Nunca se devuelven completos: el
-- panel solo enseña la pista (los últimos 4 caracteres).
CREATE TABLE secretos (
  nombre          TEXT    PRIMARY KEY,
  cifrado         TEXT    NOT NULL,
  pista           TEXT    NOT NULL,
  actualizado_en  INTEGER NOT NULL,
  actualizado_por TEXT
);

-- ── Lo sensible que pidió una IA (o MCP) y espera a una persona ───────────
CREATE TABLE acciones_por_confirmar (
  id            TEXT    PRIMARY KEY,
  accion        TEXT    NOT NULL,
  argumentos    TEXT    NOT NULL,
  resumen       TEXT    NOT NULL,
  pedida_por    TEXT,
  quien         TEXT    NOT NULL,
  canal         TEXT    NOT NULL,
  estado        TEXT    NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'aprobada', 'rechazada', 'vencida', 'fallida')),
  decidida_por  TEXT,
  decidida_en   INTEGER,
  resultado     TEXT,
  creada_en     INTEGER NOT NULL,
  vence_en      INTEGER NOT NULL
);
CREATE INDEX acciones_estado ON acciones_por_confirmar (estado, creada_en);

-- ── Respaldos: qué se guardó y si se pudo leer de vuelta ──────────────────
CREATE TABLE respaldos (
  id          TEXT    PRIMARY KEY,
  clave_r2    TEXT    NOT NULL,
  tablas      INTEGER NOT NULL,
  filas       INTEGER NOT NULL,
  bytes       INTEGER NOT NULL,
  verificado  INTEGER NOT NULL DEFAULT 0,
  detalle     TEXT,
  creado_en   INTEGER NOT NULL
);
