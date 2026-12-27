-- Modo fácil o avanzado, por persona. NULL: lo que tenga puesto el negocio.
ALTER TABLE usuarios ADD COLUMN vista TEXT CHECK (vista IN ('facil', 'avanzado'));
