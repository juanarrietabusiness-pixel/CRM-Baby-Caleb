-- Contactos a los que el bot nunca les contesta (clientes que ya se atienden a
-- mano). Se marca el contacto, o una etiqueta: todo contacto con una etiqueta
-- «sin bot» queda exento, también los que la reciban después. Sus mensajes
-- siguen entrando a Conversaciones y avisan a quien atiende.
ALTER TABLE contactos ADD COLUMN sin_bot INTEGER NOT NULL DEFAULT 0;
ALTER TABLE etiquetas ADD COLUMN sin_bot INTEGER NOT NULL DEFAULT 0;
