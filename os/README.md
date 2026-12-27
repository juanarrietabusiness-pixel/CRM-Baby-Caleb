# Juancito Ads OS

El sistema de gestión liviano de Juancito Ads: ventas, facturas, gastos, CRM con
chatbot, inventario, envíos, contabilidad y nómina para negocios que venden
productos, servicios o los dos. Tiene la misma forma de trabajar que un ERP grande
(apps en la barra lateral, fichas con hilo de notas, ajustes por app), pero es
**código nuevo**, más liviano y barato: corre en Cloudflare, con **una base de
datos por negocio**.

- **Cada módulo se enciende o se apaga** en Ajustes. Un módulo apagado desaparece del menú, del Inicio, de MCP y del agente, y sus datos quedan guardados.
- **Todo se puede hacer también por MCP.** Cada pantalla llama a una *acción*, y cada acción es también una herramienta de MCP con los mismos permisos. Una pantalla nueva sin su herramienta no existe.
- **Ninguna empresa trae datos de otra.** Una empresa nueva arranca vacía: sin contactos, sin productos y sin conocimiento.

> Este directorio es independiente del bot (`../src`): es otro Worker
> (`juancitoads-os`), con otras bases y su propio workflow (`.github/workflows/os.yml`).

## Estado por fases

| Fase | Qué trae | Estado |
|---|---|---|
| 0 | Núcleo: empresa, módulos y modo, usuarios y roles, contactos y listas, productos y servicios, secuencias, bitácora, notas, archivos, MCP por persona, 2FA, bloqueo, accesos, respaldos | ✅ |
| 1 | ✅ Ventas (cotización → factura), igualas mensuales, facturación con las 7 reglas (borrador → publicada, numeración sin huecos, nota de crédito, anular con motivo, cierre de mes, bitácora, cobros validados por Caja), gastos con recibo, avisos y freno de emergencia · ✅ Chatbot CRM: conversaciones de WhatsApp (QR y API), Instagram y Facebook por webhook, bot con guardia (no confirma pagos, no inventa montos, no promete fechas), traspaso a la vendedora con menos carga, oportunidades, cotizaciones y facturas por chat con enlace firmado, conocimiento en fichas con versiones, reglas duras, preguntas sin respuesta, banco de pruebas y revisión diaria, avisos por Telegram | listo |
| 2 | ✅ Contabilidad oculta: partida doble con el catálogo fijo de Panamá, asientos solos con cada factura, cobro y gasto (inmutables: se corrigen con su reverso), estado de resultados y balance, extracto del banco en CSV con conciliación automática y el cuadre utilidad ↔ banco, ITBMS mes a mes y su pago, estimado de renta (CF arts. 699 y 700) · ✅ Factura electrónica por conector de PAC intercambiable (simulado hoy; Factura Fácil y The Factory HKA listos para sus credenciales) · ✅ Estadísticas del año | listo |
| 3 | ✅ Inventario por movimientos (kardex inmutable, bodegas, conteos, mermas, mínimos y «qué reponer», costo promedio, cuadre con la cuenta 1130; no se vende lo que no hay) · ✅ Compras a proveedores (el flete se reparte en el costo; al recibir entra al inventario y nace el gasto, en una sola transacción) · ✅ Envíos (zonas con tarifa, envío en la cotización, entregas, repartidores y la ruta del día por WhatsApp) · ✅ Tienda web por API con llave (precios de la base, idempotente, baja el inventario y crea la entrega) · ✅ Eventos de compra a Meta por la API de Conversiones (simulado hoy; real con el píxel y el token) | listo |
| 4 | ✅ Nómina de Panamá (planilla quincenal con CSS, seguro educativo e ISR por tramos; décimo en sus tres partidas; vacaciones; liquidaciones; adelantos que se descuentan solos; bono por meta con motivo; aprobar en un paso con su asiento; comprobante por correo; las tasas citadas y confirmadas por una persona, el riesgo profesional lo escribe la empresa) · ✅ Agente: un solo asistente que usa los módulos encendidos con el rol de quien le habla, lo sensible queda por confirmar y Gerencia lo aprueba con un botón en Telegram; freno de emergencia, registro y consumo de IA · ✅ Marketing: tablero (lo que se mueve, fotos que faltan, permisos, Meta), campañas por WhatsApp o correo a una lista con permiso, de a poco cada hora, con enlace corto que cuenta clics · ✅ Socios con puntos y programa de vendedores que refieren (los números los decide la dueña) · ✅ Soporte y Guía | listo |

## Cómo está hecho

| Pieza | Dónde |
|---|---|
| Worker (Hono) | `src/index.ts`: empresa por subdominio o por `/e/<slug>`, sesión, MCP y respaldo nocturno |
| Acciones (lo único que cambia datos) | `src/acciones/` — el catálogo está en `catalogo.ts` |
| Puerta única | `src/acciones/ejecutar.ts`: rol, módulo encendido, validación, bitácora y «por confirmar» |
| Servidor MCP | `src/mcp/servidor.ts` (`POST /mcp`, llave `Bearer jos_<empresa>_…`) y `src/rutas/oauth.ts` (OAuth 2.1 + PKCE para el conector de claude.ai: se entra con la pantalla del sistema) |
| Pantallas | `src/rutas/` (htmx) y `src/ui/` (componentes, estilos y Guía) |
| Base de cada empresa | `migrations/empresa/` |
| Empresas | `empresas.json` → `pnpm config` genera `wrangler.toml` y `src/plataforma/empresas.gen.ts` |
| Seguridad | `src/seguridad/`: PBKDF2, AES-GCM, TOTP, sesiones y bloqueo |
| Contabilidad | `src/contabilidad/`: catálogo fijo (`plan.ts`), motor de asientos (`motor.ts`), reportes, cuadre e impuestos (`reportes.ts`), lector del extracto (`extracto.ts`) |
| Factura electrónica | `src/fe/pac.ts`: el conector del PAC (simulado, Factura Fácil, The Factory HKA) |
| WhatsApp por código QR | `puente-wa/`: un Worker aparte (`juancitoads-os-wa`) con un contenedor que sostiene la sesión (Baileys). Una línea por canal; el OS le habla por service binding (`src/canales/puente.ts`) y él entra por `POST /interno/wa`. Se despliega con su propio workflow, **OS · puente de WhatsApp (QR)**. Cómo se mantiene vivo: `puente-wa/README.md` |
| Inventario | `src/inventario/existencias.ts`: salidas y devoluciones de venta, costo promedio y reparto del flete. El kardex (`inventario_operaciones` + `inventario_movimientos`) no se edita ni se borra: un trigger impide quedar en negativo |
| Compras y envíos | `src/acciones/compras.ts` y `src/acciones/envios.ts` |
| Tienda web | `src/rutas/api-web.ts` (`/api/web/catalogo`, `/zonas`, `/pedidos` con llave `Bearer jweb_…`) y `src/acciones/web.ts` |
| Meta | `src/web/meta.ts`: el evento Purchase con los datos de la persona cifrados (SHA-256) y el envío a la API de Conversiones; lo que falla se reintenta cada noche |
| Nómina | `src/nomina/calculo.ts` (el cálculo, puro y con sus fuentes) y `src/acciones/nomina.ts` (planillas, empleados, adelantos y el cuadre). Una planilla aprobada no se cambia: se anula con motivo |
| Agente | `src/agente/motor.ts`: dos herramientas (buscar y usar) sobre las mismas acciones del panel; cerebro simulado o Claude con la llave de la empresa; cada mensaje queda en `agente_mensajes` y cada llamada en `ia_consumo` |
| Telegram del equipo | `src/acciones/conexiones.ts`: avisos con botones Aprobar / Rechazar y el agente por chat para las personas vinculadas |
| Marketing y correo | `src/acciones/marketing.ts` (campañas y la tanda de cada hora, cron `41 13-23 * * *`) y `src/canales/correo.ts` (Resend o simulado). Los enlaces cortos viven en `/l/<código>` |
| Socios y soporte | `src/acciones/socios.ts`: puntos (no se editan ni se borran; una vez por factura cobrada) y los pedidos de ayuda |

Reglas que no se rompen:

1. **Dinero en centavos enteros** y precios sin ITBMS.
2. **Nada se borra**: se archiva o se anula. La bitácora no se edita ni se borra (la base lo impide con triggers).
3. **Numeración sin huecos**: el número se toma en la misma transacción que guarda el documento.
4. **Lo sensible pedido por MCP o por el agente queda «por confirmar»** hasta que una persona lo apruebe en el panel.
5. **Los asientos no se editan ni se borran**: la base exige que cuadren, bloquea los meses cerrados y una corrección es su reverso.
6. **Los secretos nunca van en archivos ni en el chat**: `wrangler secret put`, o cifrados en la base con la clave maestra.
7. **El inventario es la suma de sus movimientos**: no hay un número de existencia que se edite. Se corrige con un conteo, que deja su movimiento y su asiento.
8. **La tienda y el bot ven precio y «hay / no hay»**, nunca el costo ni cuántas unidades quedan. El precio de un pedido web sale de la base, no del navegador.
9. **Ninguna tasa a ojo**: las de la nómina llevan su fuente y una persona las confirma antes de la primera planilla; lo que la ley deja a cada empresa (riesgos profesionales) y lo que decide la dueña (el valor de un punto) queda PENDIENTE hasta que lo escriban.
10. **Las difusiones solo van a quien dio permiso** y salen de a poco (unas 40 al día por WhatsApp), para no arriesgar el número.

## Desarrollo

```bash
pnpm install
```

```bash
pnpm test
```

```bash
pnpm dev
```

Con `pnpm dev`, se entra por `http://localhost:8787/e/agencia`. Antes de commitear cambios
en `src/ui/estilos.css`, corra `pnpm css:build`. Si usa un icono nuevo, corra
`node scripts/iconos.mjs`.

Para desplegar, haga merge a `main`: el workflow **OS · probar y desplegar** prueba,
migra (primero la empresa `prueba`, la canaria), despliega y comprueba que responda.

## Una empresa nueva (paquete de copia)

Desde el panel de la agencia: **Mis clientes del sistema › Nuevo negocio** (la primera vez pide
una llave de GitHub con permiso «Actions: Read and write» en este repositorio). Por debajo corre
el workflow **OS · Nueva empresa**, que también se puede disparar a mano desde Actions:

1. crea la base D1 y el bucket R2 de esa empresa, vacíos;
2. la agrega a `empresas.json` y despliega;
3. al terminar, el panel ofrece **Enlace para su cuenta** (sirve una vez y vence en 72 horas). El código
   no se escribe en GitHub: su registro es público.

Cada empresa vive en su propio dominio, **`<empresa>crm.juancitoads.com`** (por ejemplo
`agenciacrm.juancitoads.com`). Sale de `hosts` en `empresas.json`, y el despliegue lo pone
solo como *Custom Domain* del Worker: Cloudflare crea el registro DNS y el certificado. Si
el token de Cloudflare no tiene permiso sobre la zona, `scripts/desplegar.sh` publica igual
sin dominios y lo avisa; la entrada por `workers.dev/e/<empresa>` funciona siempre.

El dueño abre `https://<empresa>crm.juancitoads.com/instalar?codigo=…`, crea su cuenta de
administrador, activa la verificación en dos pasos y sigue el asistente (datos, marca,
qué vende, módulos y la lista de requisitos).

Con terminal: `node scripts/nueva-empresa.mjs <slug>` (y `codigo <slug>` para un código nuevo).

### Requisitos para cada cliente nuevo

| # | Qué | Quién lo consigue | Costo aproximado |
|---|---|---|---|
| 1 | Datos fiscales: nombre legal, RUC y DV, dirección, teléfono | El dueño | — |
| 2 | Logo (PNG o SVG, fondo transparente) y color de la marca | El dueño | — |
| 3 | Lista de usuarios: nombre, correo y puesto | El dueño | — |
| 4 | App de verificación en el teléfono (Google o Microsoft Authenticator) para Gerencia y Administración | Cada persona | gratis |
| 5 | Lista de productos o servicios con precio sin ITBMS | El dueño | — |
| 6 | Clientes existentes en Excel (opcional) | El dueño | — |
| 7 | Cuenta de Cloudflare (Workers, D1, R2) | La agencia | ≈ $0–5/mes |
| 8 | Subdominio apuntado al Worker | La agencia | — |
| 9 | WhatsApp (QR o API oficial), Instagram y Facebook (fase 1). El QR no pide nada que copiar: Ajustes › Conexiones › «WhatsApp (código QR)» › Escanear el QR, y se escanea desde el teléfono del negocio | El dueño escanea o inicia sesión | API oficial: por conversación · QR: el contenedor se cobra por tiempo encendido (tarifa de Cloudflare Containers, plan pagado de Workers) |
| 10 | Contrato con un PAC de factura electrónica, p. ej. Factura Fácil (fase 2) | El dueño firma | según el PAC |
| 11 | Llave de IA propia para el chatbot y el agente | El dueño | ≈ $1–10/mes |
| 12 | Telegram para los avisos de cobros y aprobaciones | Gerencia | gratis |
| 13 | Extracto del banco en CSV (se descarga de la banca en línea) cada mes | Caja o el contador | — |
| 14 | Tipo de contribuyente (sociedad o persona natural) para el estimado de renta | El contador | — |
| 15 | Inventario inicial: cuántos hay de cada producto y lo que costó cada uno sin ITBMS (fase 3) | El dueño | — |
| 16 | Zonas de envío con su tarifa y los repartidores con su celular (fase 3) | El dueño | — |
| 17 | Tienda web que pueda llamar a una API (la llave se crea en el panel y va en el servidor de la tienda) (fase 3) | Quien programa la tienda | — |
| 18 | Meta: ID del píxel (conjunto de datos) y token de la API de Conversiones, escritos en el panel (Tienda web › Llave y ajustes) (fase 3) | El dueño, desde su Administrador de eventos | gratis |
| 19 | Nómina: la tasa de riesgos profesionales de su planilla de la CSS y que el contador confirme las demás tasas; cédula, seguro social, ingreso y salario de cada empleado (fase 4) | El dueño y su contador | — |
| 20 | Correo que sale: cuenta de Resend con el dominio verificado, su llave y el remitente, escritos en el panel (Marketing › Correo) (fase 4) | El dueño | gratis hasta 3 000 correos al mes |
| 21 | Programa de puntos: cuántos puntos da cada dólar, cuánto vale un punto y cuántos gana quien refiere (fase 4) | El dueño | — |
| 22 | Que Gerencia vincule su Telegram (Ajustes › Mi cuenta) para aprobar con un botón lo que pide el agente (fase 4) | Gerencia | gratis |

**Antes de venderlo a otra empresa** faltan el cobro de la suscripción y el
procedimiento de borrado al terminar el contrato. Están en el plan, no en este código todavía.

## Licencia

Código propio de Juancito Ads. Los iconos son de [Lucide](https://lucide.dev) (ISC) y
htmx es BSD-2.
