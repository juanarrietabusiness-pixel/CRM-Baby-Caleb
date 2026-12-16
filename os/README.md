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
| 3 | Inventario por movimientos, compras, envíos, pedidos de la web y eventos para Meta | pendiente |
| 4 | Marketing, agente con freno de emergencia, nómina de Panamá, socios y puntos | pendiente |

## Cómo está hecho

| Pieza | Dónde |
|---|---|
| Worker (Hono) | `src/index.ts`: empresa por subdominio o por `/e/<slug>`, sesión, MCP y respaldo nocturno |
| Acciones (lo único que cambia datos) | `src/acciones/` — el catálogo está en `catalogo.ts` |
| Puerta única | `src/acciones/ejecutar.ts`: rol, módulo encendido, validación, bitácora y «por confirmar» |
| Servidor MCP | `src/mcp/servidor.ts` (`POST /mcp`, llave `Bearer jos_<empresa>_…`) |
| Pantallas | `src/rutas/` (htmx) y `src/ui/` (componentes, estilos y Guía) |
| Base de cada empresa | `migrations/empresa/` |
| Empresas | `empresas.json` → `pnpm config` genera `wrangler.toml` y `src/plataforma/empresas.gen.ts` |
| Seguridad | `src/seguridad/`: PBKDF2, AES-GCM, TOTP, sesiones y bloqueo |
| Contabilidad | `src/contabilidad/`: catálogo fijo (`plan.ts`), motor de asientos (`motor.ts`), reportes, cuadre e impuestos (`reportes.ts`), lector del extracto (`extracto.ts`) |
| Factura electrónica | `src/fe/pac.ts`: el conector del PAC (simulado, Factura Fácil, The Factory HKA) |

Reglas que no se rompen:

1. **Dinero en centavos enteros** y precios sin ITBMS.
2. **Nada se borra**: se archiva o se anula. La bitácora no se edita ni se borra (la base lo impide con triggers).
3. **Numeración sin huecos**: el número se toma en la misma transacción que guarda el documento.
4. **Lo sensible pedido por MCP o por el agente queda «por confirmar»** hasta que una persona lo apruebe en el panel.
5. **Los asientos no se editan ni se borran**: la base exige que cuadren, bloquea los meses cerrados y una corrección es su reverso.
6. **Los secretos nunca van en archivos ni en el chat**: `wrangler secret put`, o cifrados en la base con la clave maestra.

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

Desde GitHub: **Actions › OS · Nueva empresa › Run workflow**, con el identificador
(por ejemplo `feria-del-lente`). El workflow:

1. crea la base D1 y el bucket R2 de esa empresa, vacíos;
2. la agrega a `empresas.json` y despliega;
3. deja en el resumen del job un **código de instalación** (sirve una vez y vence en 72 horas).

El dueño abre `https://<empresa>.juancitoads.com/instalar?codigo=…`, crea su cuenta de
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
| 9 | WhatsApp (QR o API oficial), Instagram y Facebook (fase 1) | El dueño inicia sesión | API oficial: por conversación |
| 10 | Contrato con un PAC de factura electrónica, p. ej. Factura Fácil (fase 2) | El dueño firma | según el PAC |
| 11 | Llave de IA propia para el chatbot y el agente | El dueño | ≈ $1–10/mes |
| 12 | Telegram para los avisos de cobros y aprobaciones | Gerencia | gratis |
| 13 | Extracto del banco en CSV (se descarga de la banca en línea) cada mes | Caja o el contador | — |
| 14 | Tipo de contribuyente (sociedad o persona natural) para el estimado de renta | El contador | — |

**Antes de venderlo a otra empresa** faltan el cobro de la suscripción y el
procedimiento de borrado al terminar el contrato. Están en el plan, no en este código todavía.

## Licencia

Código propio de Juancito Ads. Los iconos son de [Lucide](https://lucide.dev) (ISC) y
htmx es BSD-2.
