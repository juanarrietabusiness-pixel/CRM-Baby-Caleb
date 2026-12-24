-- Etapa 4 · Listo para alquilar.
-- Solo agrega: dos tablas y el valor del menú en los ajustes de la empresa.

-- «Recordar este equipo 30 días»: en estos no se vuelve a pedir el código de
-- 6 dígitos (la contraseña sí). El id es el SHA-256 del token de la cookie:
-- quien lea la base no se lleva un equipo utilizable.
CREATE TABLE equipos_recordados (
  id          TEXT    PRIMARY KEY,
  usuario_id  TEXT    NOT NULL REFERENCES usuarios (id),
  nombre      TEXT    NOT NULL DEFAULT '',
  creado_en   INTEGER NOT NULL,
  usado_en    INTEGER NOT NULL,
  vence_en    INTEGER NOT NULL,
  olvidado    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX equipos_recordados_usuario ON equipos_recordados (usuario_id, olvidado);

-- «Mis clientes»: a qué contacto de la agencia le toca pagar cada negocio que
-- usa el sistema. Solo se llena en la empresa que lo alquila.
CREATE TABLE clientes_del_sistema (
  slug         TEXT    PRIMARY KEY,
  contacto_id  TEXT    NOT NULL REFERENCES contactos (id),
  puesto_por   TEXT,
  puesto_en    INTEGER NOT NULL
);

-- Un negocio nuevo nace con el menú sencillo. El que ya estaba instalado sigue
-- viendo todo hasta que escoja otra cosa.
UPDATE empresa SET ajustes = json_set(CASE WHEN json_valid(ajustes) THEN ajustes ELSE '{}' END, '$.menu', json('{"estilo":"completo"}')) WHERE instalada = 1;
