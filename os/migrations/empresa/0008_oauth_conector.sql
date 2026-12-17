-- OAuth para el MCP: conectar Claude (claude.ai › Conectores) entrando con la
-- pantalla del sistema —contraseña y código de 2 pasos— en vez de pegar una llave.
--
-- Lo que Claude recibe al final es una fila más de claves_api: así el freno,
-- los permisos del rol, la bitácora y el botón «Anular» de Mi cuenta funcionan
-- igual que con una llave hecha a mano. Solo que esta vence cada hora y se
-- renueva con un token de refresco (que también cambia en cada uso).

-- Los programas que se registran solos (registro dinámico, RFC 7591).
-- Solo se aceptan las direcciones de regreso de Claude (claude.ai, claude.com
-- y el localhost de Claude Code): un sitio cualquiera no puede pedir permiso.
CREATE TABLE oauth_clientes (
  id             TEXT    PRIMARY KEY,
  nombre         TEXT    NOT NULL,
  redirect_uris  TEXT    NOT NULL,           -- JSON: lista exacta
  creado_en      INTEGER NOT NULL
);

-- El código de un solo uso que sale de «Permitir». Vive 10 minutos y se
-- canjea una vez, con PKCE (S256). Si alguien intenta canjearlo dos veces,
-- se anula la llave que salió de él.
CREATE TABLE oauth_codigos (
  hash          TEXT    PRIMARY KEY,
  cliente_id    TEXT    NOT NULL REFERENCES oauth_clientes (id),
  usuario_id    TEXT    NOT NULL REFERENCES usuarios (id),
  redirect_uri  TEXT    NOT NULL,
  challenge     TEXT    NOT NULL,
  vence_en      INTEGER NOT NULL,
  usado_en      INTEGER,
  llave_id      TEXT
);

ALTER TABLE claves_api ADD COLUMN vence_en INTEGER;        -- NULL: llave hecha a mano, no vence
ALTER TABLE claves_api ADD COLUMN refresco_hash TEXT;
ALTER TABLE claves_api ADD COLUMN refresco_vence INTEGER;
ALTER TABLE claves_api ADD COLUMN cliente_oauth TEXT;      -- NULL: llave hecha a mano

CREATE UNIQUE INDEX claves_api_refresco ON claves_api (refresco_hash) WHERE refresco_hash IS NOT NULL;
