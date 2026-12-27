-- Datos de ejemplo: lo que el sistema creó para que un negocio nuevo vea cómo
-- se ve con algo adentro. Se anotan aquí para poder quitarlos con un botón sin
-- tocar nada de lo que la persona haya creado.
CREATE TABLE ejemplos (
  entidad    TEXT NOT NULL CHECK (entidad IN ('contacto', 'articulo', 'venta')),
  entidad_id TEXT NOT NULL,
  creado_en  INTEGER NOT NULL,
  PRIMARY KEY (entidad, entidad_id)
);
