-- El doble toque: la misma orden, con los mismos datos y de la misma persona,
-- no se hace dos veces seguidas (ni desde el panel, ni por MCP, ni por el agente).
--
-- `huella` = sha256(persona | acción | datos). Una fila por orden; si la misma
-- vuelve dentro de la ventana de la acción, el INSERT no cambia nada y la
-- segunda no se ejecuta. Es un candado de base de datos: sirve también cuando
-- los dos toques llegan a la vez.
CREATE TABLE ordenes_recientes (
  huella  TEXT    PRIMARY KEY,
  accion  TEXT    NOT NULL,
  en      INTEGER NOT NULL
);
CREATE INDEX ordenes_recientes_en ON ordenes_recientes (en);
