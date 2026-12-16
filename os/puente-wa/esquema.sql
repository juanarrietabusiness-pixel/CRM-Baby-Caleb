-- La sesión de WhatsApp de cada línea, fuera del disco del contenedor.
--
-- Reemplaza a `useMultiFileAuthState` de Baileys: el disco del contenedor es
-- descartable (Cloudflare puede moverlo o reemplazarlo cuando quiera) y con las
-- credenciales aquí eso es invisible: vuelve sin pedir QR. Medido en el puente
-- del bot viejo. La fila que decide todo es `creds`: mientras exista, no hay QR.
--
-- La diferencia con el puente viejo es `linea`: aquí viven varias sesiones
-- (una por canal de cada empresa del OS) y ninguna ve las filas de otra.
CREATE TABLE IF NOT EXISTS wa_auth (
  linea          TEXT NOT NULL,
  clave          TEXT NOT NULL,
  valor          TEXT NOT NULL,
  actualizado_en INTEGER NOT NULL,
  PRIMARY KEY (linea, clave)
);

-- La poda de pre-keys ordena por fecha dentro de una línea.
CREATE INDEX IF NOT EXISTS idx_wa_auth_linea_fecha ON wa_auth (linea, actualizado_en);

-- Las líneas que el cron tiene que mantener vivas.
CREATE TABLE IF NOT EXISTS lineas (
  linea          TEXT PRIMARY KEY,
  encendida      INTEGER NOT NULL DEFAULT 1,
  creada_en      INTEGER NOT NULL,
  actualizada_en INTEGER NOT NULL
);
