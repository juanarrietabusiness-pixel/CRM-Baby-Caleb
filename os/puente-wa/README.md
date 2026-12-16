# Puente de WhatsApp por código QR — Juancito Ads OS

`juancitoads-os-wa` es un Worker **aparte** del OS. Sostiene la sesión de WhatsApp Web
(Baileys) dentro de un contenedor de Cloudflare, una **línea** por cada canal
«WhatsApp (código QR)» del OS (`<empresa>.<canal>`).

Para quien usa el panel no hay nada que copiar: **Ajustes › Conexiones › «WhatsApp
(código QR)» › Escanear el QR › Encender**, y en el teléfono del negocio **WhatsApp ›
Dispositivos vinculados › Vincular un dispositivo**. Lo mismo por MCP:
`canales_qr_estado`, `canales_qr_encender`, `canales_qr_reiniciar` y
`canales_qr_desvincular` (este último queda por confirmar).

Es un canal **alterno**: no es la API oficial y WhatsApp puede bloquear el número si se
usa para mandar mucho de golpe (por eso las difusiones salen de a poco).

## Por qué va aparte del OS

Un despliegue del OS no reinicia el WebSocket de WhatsApp, y si la imagen del contenedor
no construye, el que no sale es el puente: el OS se sigue publicando. Tiene su propio
`package.json`, sus pruebas y su workflow (**OS · puente de WhatsApp (QR)**).

## Cómo se mantiene vivo (lo que costó, y no se toca)

La lección viene del puente del bot viejo (`puente-wa/` en la raíz del repo y
`docs/bitacora-whatsapp-qr.md`). Son cuatro capas:

1. **El Durable Object no se duerme.** `PuenteWa` extiende `Container` de
   `@cloudflare/containers`, cuyo `alarm()` deja siempre una alarma en vuelo: eso mantiene
   el DO residente, y el contenedor vive mientras su DO vive. **Nunca se sobrescribe
   `alarm()`** (hay una prueba que lo vigila).
2. **La vigilancia cada 30 s** (`schedule(30, "vigilar")`). En cada vuelta arranca el
   contenedor si no corre, renueva su plazo (`renewActivityTimeout`, `sleepAfter = 6h`) y
   lee su salud:
   - *sano* → nada;
   - *esperando a una persona* (falta escanear, o la sesión se cerró desde el teléfono) →
     **nunca** se reinicia: reiniciar no lo arregla y quema el QR;
   - *caído* → primero `/reconectar`; a las 5 vueltas seguidas, se destruye y se levanta
     de nuevo. Las credenciales viven en D1, así que **vuelve sin pedir QR**.
3. **El desfibrilador.** Un cron cada minuto, fuera del DO, llama a `despertar()` en cada
   línea encendida; solo actúa si el último latido tiene más de 3 minutos. Si la cadena
   de la vigilancia se rompiera, el cron la levanta.
4. **El contenedor se cuida solo.** Un vigilante interno cada 30 s, una cadena de
   reconexión que nunca se corta, y el QR que caduca a los 45 s.

Las credenciales de Baileys (unas 800 prekeys) se cargan en lote (`/puente/kv-lote`)
porque deben entrar en la ventana de 30 s del arranque.

## Lo que se mejoró respecto del puente viejo

- **Una sola cadena de vigilancia, por construcción.** Antes de programar la siguiente
  vuelta se borra cualquier otra (`deleteSchedules("vigilar")`). En el viejo eso dependía
  de que nadie más llamara a `schedule`.
- **La imagen nueva se toma sola.** Un contenedor sano no toma la imagen nueva; en el
  viejo había que reiniciarlo a mano o con un paso del workflow que a veces fallaba. Aquí
  el workflow despliega con `IMAGEN=<huella de contenedor/>` y la vigilancia reinicia el
  contenedor **una vez** cuando la huella cambia (sin QR: las credenciales están en D1).
- **Varias líneas.** Un DO, un contenedor y sus filas en D1 por línea, con una llave del
  contenedor propia (`HMAC(PUENTE_WA_CLAVE, "contenedor:" + linea)`): una línea no puede
  leer ni borrar las credenciales de otra.
- **Desvincular borra toda la sesión** de esa línea (no solo `creds`), así un QR nuevo
  empieza limpio.
- **Al OS solo viaja lo necesario** (número o LID, nombre, texto, id y el tipo de
  adjunto); el mensaje crudo de WhatsApp ya no sale del contenedor.
- **Sin claves que pegar.** El workflow genera `PUENTE_WA_CLAVE` una sola vez y la pone
  en los dos Workers; nadie la ve. Del OS al puente y del puente al OS se habla por
  **service binding** (de Worker a Worker por la URL pública, Cloudflare responde 1042).

## Piezas

| Pieza | Dónde |
|---|---|
| Worker y Durable Object | `src/worker.ts` |
| Reglas puras (salud, líneas, llaves, LID) | `src/comun.ts` |
| El contenedor (Baileys) | `contenedor/servidor.mjs`, `contenedor/propios.mjs`, `contenedor/Dockerfile` |
| Credenciales y líneas | D1 `juancitoads-os-wa-auth`, `esquema.sql` |
| Despliegue | `.github/workflows/os-puente-wa.yml` |

`wrangler` está fijo en 4.132.0: la 4.133 rompió el despliegue de contenedores.

## Si algo no anda

En el panel, la pantalla «Escanear el QR» tiene **Reiniciar el servicio** (vuelve sin QR
en menos de un minuto) y un **Diagnóstico** con el último latido y los reinicios
automáticos. El número solo puede estar vinculado a **un** puente a la vez.
