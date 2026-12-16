import { Hono } from "hono";
import type { App, C } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, marcado, paginaDe, rutaSegura, textoError, txt } from "./comun";
import { h, ico, raw, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, campo, cuando, insignia, selector, vacio } from "../ui/componentes";
import { dolares } from "../ui/documentos";
import { interruptorSinBot } from "../ui/sinbot";
import type { Exencion } from "../bot/exentos";
import { exigirModulo } from "../nucleo/empresa";
import { todos } from "../nucleo/db";
import { formatoDinero } from "../nucleo/dinero";
import type { TipoCanal } from "../canales/conectores";
import { NOMBRE_ETAPA, VISTAS_CONVERSACION, type Etapa, type FilaConversacion, type Oportunidad } from "../acciones/conversaciones";

export const conversaciones = new Hono<App>();

for (const ruta of ["/conversaciones", "/conversaciones/*", "/oportunidades", "/oportunidades/*"]) {
  conversaciones.use(ruta, async (c, next) => {
    exigirModulo(c.get("marco").empresa, "crm");
    await next();
  });
}

const rol = (c: C) => c.get("marco").usuario.rol;
const manda = (c: C) => ["gerencia", "administrador"].includes(rol(c));

const ICONO_CANAL: Record<TipoCanal, string> = { whatsapp_qr: "smartphone", whatsapp_api: "message-circle", instagram: "image", facebook: "messages-square", telegram: "send", prueba: "sparkles" };

const NOMBRE_VISTA: Record<(typeof VISTAS_CONVERSACION)[number], string> = {
  abiertas: "Abiertas",
  mias: "Mías",
  sin_asignar: "Sin asignar",
  bot: "Las atiende el bot",
  persona: "Las atiende una persona",
  cerradas: "Cerradas",
  todas: "Todas",
};

const iniciales = (n: string) =>
  n
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("") || "?";

/**
 * En vivo: la bandeja y la conversación abierta se preguntan solas cada pocos
 * segundos (htmx). Cada pedazo lleva la «firma» de lo que ya muestra; si nada
 * cambió, el servidor contesta 204 y htmx no toca la pantalla (ni el borrador
 * ni el lugar donde iba leyendo). La cabecera X-Vivo hace que esas preguntas no
 * cuenten como actividad: una pestaña olvidada sigue cerrando sesión sola.
 */
function firma(s: string): string {
  let x = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) x = Math.imul(x ^ s.charCodeAt(i), 0x01000193);
  return (x >>> 0).toString(36);
}
const VIVO = raw(`hx-trigger="every 4s [!document.hidden], vivo" hx-swap="outerHTML" hx-headers='{"X-Vivo":"1"}' data-vivo`);

// ── Bandeja ────────────────────────────────────────────────────────────────
conversaciones.get("/conversaciones", async (c) => {
  const q = c.req.query("vista") ?? "abiertas";
  const vista = (VISTAS_CONVERSACION as readonly string[]).includes(q) ? (q as (typeof VISTAS_CONVERSACION)[number]) : "abiertas";
  const texto = c.req.query("q")?.slice(0, 100) || undefined;
  const pag = paginaDe(c);
  const d = datosDe<{ filas: FilaConversacion[]; hay_mas: boolean }>(await correrAccion(c, "conversaciones.buscar", { vista, ...(texto ? { texto } : {}), pagina: pag })) ?? { filas: [], hay_mas: false };
  const base = `/conversaciones?vista=${vista}${texto ? `&q=${encodeURIComponent(texto)}` : ""}`;
  const f = firma(JSON.stringify([d.hay_mas, d.filas.map((v) => [v.id, v.ultimo_en, v.ultimo_texto, v.no_leidos, v.estado, v.atiende, v.asignada_a])]));
  if (c.req.query("parte") === "lista") return c.req.query("f") === f ? c.body(null, 204) : html(c, bandejaVivo(d, vista, base, pag, f));
  const bandeja = bandejaVivo(d, vista, base, pag, f);
  const cuerpo = h`<div class="barra-lista">
      <a class="btn" href="/conversaciones/probar">${ico("sparkles", 16)} Probar el bot</a>
      <form class="buscar" method="get" action="/conversaciones" role="search">
        <input type="hidden" name="vista" value="${vista}">
        <input name="q" value="${texto ?? ""}" placeholder="Nombre, número o mensaje" aria-label="Buscar conversaciones">
        <button class="btn btn-icono" aria-label="Buscar">${ico("search", 18)}</button>
      </form>
    </div>
    <div class="chips" role="group" aria-label="Vista">
      ${(["abiertas", "mias", "sin_asignar", "bot", "cerradas"] as const).map((v) => h`<a class="chip" href="/conversaciones?vista=${v}" aria-current="${vista === v}">${NOMBRE_VISTA[v]}</a>`)}
    </div>
    ${bandeja}`;
  return html(c, pagina(c.get("marco"), { titulo: "Conversaciones", activo: "crm", ruta: vista === "abiertas" ? "/conversaciones" : `/conversaciones?vista=${vista}`, migas: [{ etiqueta: "Conversaciones", ruta: "/conversaciones" }, { etiqueta: NOMBRE_VISTA[vista] }], cuerpo }));
});

function bandejaVivo(d: { filas: FilaConversacion[]; hay_mas: boolean }, vista: (typeof VISTAS_CONVERSACION)[number], base: string, pag: number, f: string): Html {
  return h`<div id="bandeja" hx-get="${base}&p=${pag}&parte=lista&f=${f}" ${VIVO}>${
      d.filas.length
        ? h`<div class="convs">${d.filas.map((v) => {
            const nombre = v.contacto ?? v.nombre ?? "Sin nombre";
            return h`<a class="conv" href="/conversaciones/${v.id}">
              <span class="avatar" aria-hidden="true">${iniciales(nombre)}</span>
              <span class="conv-cuerpo">
                <span class="conv-linea"><span class="conv-nombre">${nombre}</span><span class="conv-meta">${cuando(v.ultimo_en)}</span></span>
                <span class="conv-linea"><span class="conv-texto">${v.ultimo_texto ?? ""}</span>${v.no_leidos ? h`<span class="burbuja-n" aria-label="${v.no_leidos} sin leer">${v.no_leidos}</span>` : ""}</span>
                <span class="conv-meta">${ico(ICONO_CANAL[v.canal_tipo], 14)} ${v.canal_nombre}
                  ${v.estado === "cerrada" ? insignia("Cerrada", "dim") : v.atiende === "bot" ? insignia("Bot", "info") : insignia(v.asignada ? `Atiende ${v.asignada}` : "Sin asignar", v.asignada ? "naranja" : "warn")}</span>
              </span>
            </a>`;
          })}</div>
          ${pag > 1 || d.hay_mas ? h`<nav class="paginador" aria-label="Páginas">${pag > 1 ? h`<a class="btn" href="${base}&p=${pag - 1}">${ico("chevron-left", 16)} Anteriores</a>` : ""}${d.hay_mas ? h`<a class="btn" href="${base}&p=${pag + 1}">Siguientes ${ico("chevron-right", 16)}</a>` : ""}</nav>` : ""}`
        : vacio(
            "messages-square",
            vista === "mias" ? "No tiene conversaciones a su cargo" : "No hay conversaciones aquí",
            "Cuando un cliente escriba por WhatsApp, Instagram o Facebook, aparece aquí. Conecte sus canales en Ajustes › Conexiones, o pruebe el bot con un mensaje simulado.",
            h`<a class="btn btn-primario" href="/conversaciones/probar">${ico("sparkles", 16)} Probar el bot</a>`,
          )
    }</div>`;
}

// ── Probar el bot (sin mandar nada a nadie) ───────────────────────────────
interface Prueba { respuesta: string; pasaria_a_persona: boolean; motivo: string | null; sabia: boolean; guardia: string[]; fichas: { id: string; titulo: string }[] }

function pantallaProbar(c: C, o: { pregunta?: string; prueba?: Prueba; error?: string; simulada?: string }): Response {
  const p = o.prueba;
  const cuerpo = h`<section class="tarjeta">
      <div class="tarjeta-titulo">${ico("sparkles", 18)} Pregúntele algo al bot</div>
      <p class="ayuda-texto">Contesta con lo que hay en Conocimiento y con los precios del catálogo. Aquí no le llega nada a ningún cliente.</p>
      <form method="post" action="/conversaciones/probar" class="form">
        ${campo({ nombre: "pregunta", etiqueta: "Lo que escribiría un cliente", tipo: "textarea", ancho: true, requerido: true, valor: o.pregunta ?? "", placeholder: "p. ej. ¿Cuánto cuesta el plan mensual?" })}
        <div class="ancho acciones"><button class="btn btn-primario" name="modo" value="probar">${ico("bot", 16)} Ver qué contesta</button>
          <button class="btn" name="modo" value="simular">${ico("messages-square", 16)} Simular una conversación completa</button></div>
      </form>
      ${o.error ? aviso(o.error, "bad") : ""}
      ${o.simulada ? aviso(h`Quedó una conversación de prueba. <a href="/conversaciones/${o.simulada}">Ábrala</a> para ver lo que contestó el bot y si pasó a una persona.`, "ok") : ""}
    </section>
    ${
      p
        ? h`<section class="tarjeta">
            <div class="tarjeta-titulo">${ico("bot", 18)} Contestaría</div>
            <div class="chat"><div class="msj msj-cliente"><p>${o.pregunta ?? ""}</p></div><div class="msj msj-bot"><p>${p.respuesta}</p></div></div>
            <dl class="datos" style="margin-top:12px">
              <div><dt>¿Sabía?</dt><dd>${p.sabia ? insignia("Sí, de su conocimiento", "ok") : insignia("No: quedó en Preguntas sin respuesta", "warn")}</dd></div>
              <div><dt>¿Pasa a una persona?</dt><dd>${p.pasaria_a_persona ? insignia(p.motivo ?? "Sí", "naranja") : insignia("No", "dim")}</dd></div>
              ${p.guardia.length ? h`<div class="ancho"><dt>La guardia lo frenó</dt><dd>${p.guardia.join(" · ")}</dd></div>` : ""}
              <div class="ancho"><dt>Fichas que usó</dt><dd>${p.fichas.length ? p.fichas.map((f, i) => h`${i ? ", " : ""}<a href="/conocimiento/${f.id}">${f.titulo}</a>`) : "Ninguna"}</dd></div>
            </dl>
          </section>`
        : ""
    }`;
  return html(c, pagina(c.get("marco"), { titulo: "Probar el bot", activo: "crm", ruta: "/conversaciones/probar", migas: [{ etiqueta: "Conversaciones", ruta: "/conversaciones" }, { etiqueta: "Probar el bot" }], cuerpo }), o.error ? 422 : 200);
}

conversaciones.get("/conversaciones/probar", (c) => pantallaProbar(c, {}));

conversaciones.post("/conversaciones/probar", async (c) => {
  const b = await formulario(c);
  const pregunta = txt(b, "pregunta") ?? "";
  if (txt(b, "modo") === "simular") {
    const r = await correrAccion(c, "canales.simular_mensaje", { de: "50760000000", nombre: "Cliente de prueba", texto: pregunta });
    const d = datosDe<{ conversacion_id: string }>(r);
    return pantallaProbar(c, { pregunta, ...(d ? { simulada: d.conversacion_id } : { error: textoError(r) || "No se pudo simular." }) });
  }
  const r = await correrAccion(c, "bot.probar", { pregunta });
  const d = datosDe<Prueba>(r);
  return pantallaProbar(c, { pregunta, ...(d ? { prueba: d } : { error: textoError(r) || "No se pudo probar." }) });
});

// ── Una conversación ───────────────────────────────────────────────────────
interface Mensaje { id: string; direccion: string; autor: string; quien: string | null; texto: string; adjunto: string | null; envio: string; error: string | null; creado_en: number }
interface VistaConversacion {
  id: string;
  nombre: string | null;
  externo: string;
  estado: string;
  atiende: string;
  asignada_a: string | null;
  asignada: string | null;
  motivo_persona: string | null;
  canal_tipo: TipoCanal;
  canal_nombre: string;
  canal_texto: string;
  contacto_id: string | null;
  contacto: { id: string; nombre: string; celular: string | null; correo: string | null; es_cliente: number } | null;
  oportunidades: Oportunidad[];
  mensajes: Mensaje[];
  bot_callado: boolean;
  exencion: Exencion;
}

const ENVIO: Record<string, string> = { pendiente: "enviando…", enviado: "enviado", simulado: "simulado (no salió)", fallido: "no salió" };

function burbuja(m: Mensaje): Html {
  if (m.autor === "sistema") return h`<div class="msj msj-sistema"><p>${m.texto}</p><div class="meta" style="justify-content:center">${cuando(m.creado_en)}</div></div>`;
  const quien = m.autor === "cliente" ? "" : m.autor === "bot" ? "Bot" : m.quien ?? "Equipo";
  return h`<div class="msj msj-${m.autor} ${m.envio === "fallido" ? "msj-fallido" : ""}">
    ${m.texto ? h`<p>${m.texto}</p>` : ""}${m.adjunto ? h`<p class="apagado">${ico("paperclip", 14)} Mandó ${m.adjunto === "image" ? "una foto" : m.adjunto === "audio" ? "una nota de voz" : "un archivo"}</p>` : ""}
    <div class="meta">${quien ? h`<b>${quien}</b>` : ""}<span>${cuando(m.creado_en)}</span>${m.direccion === "saliente" && ENVIO[m.envio] ? h`<span>${ENVIO[m.envio]}</span>` : ""}${m.error ? h`<span style="color:var(--bad)">${m.error}</span>` : ""}</div>
  </div>`;
}

/** Cabecera (quién la atiende y los botones) y el porqué de pasar a una persona. */
function cabezaConv(c: C, v: VistaConversacion, oob = false): Html {
  const yo = c.get("marco").usuario;
  const nombre = v.contacto?.nombre ?? v.nombre ?? v.externo;
  const atiendeYo = v.asignada_a === yo.id;
  const estado =
    v.estado === "cerrada" ? insignia("Cerrada", "dim")
    : v.atiende === "bot" ? (v.exencion?.exento ? insignia("Sin bot: lo atiende una persona", "dim") : insignia(v.bot_callado ? "Bot callado por un rato" : "La atiende el bot", "info"))
    : insignia(v.asignada ? `La atiende ${v.asignada}` : "Esperando a una persona", v.asignada ? "naranja" : "warn");
  const cabeza = h`<div class="ficha-cabeza" id="conv-cabeza"${oob ? raw(' hx-swap-oob="true"') : ""}>
    <div class="acciones"><span class="avatar" aria-hidden="true">${iniciales(nombre)}</span><div><b>${nombre}</b><div class="conv-meta">${ico(ICONO_CANAL[v.canal_tipo], 14)} ${v.canal_texto}${v.canal_nombre !== v.canal_texto ? ` · ${v.canal_nombre}` : ""}</div></div> ${estado}</div>
    <div class="acciones">
      ${v.atiende === "bot" || !atiendeYo ? h`<form method="post" action="/conversaciones/${v.id}/tomar"><button class="btn">${ico("user", 16)} Tomarla yo</button></form>` : ""}
      ${v.atiende === "persona" ? h`<form method="post" action="/conversaciones/${v.id}/devolver"><button class="btn">${ico("bot", 16)} Devolver al bot</button></form>` : ""}
      ${v.estado === "abierta" ? h`<form method="post" action="/conversaciones/${v.id}/cerrar"><button class="btn">${ico("check", 16)} Cerrar</button></form>` : ""}
    </div>
  </div>`;
  const motivo = h`<div id="conv-motivo" style="display:contents"${oob ? raw(' hx-swap-oob="true"') : ""}>${v.atiende === "persona" && v.motivo_persona ? aviso(h`<b>Por qué pasó a una persona:</b> ${v.motivo_persona}`, "warn") : ""}</div>`;
  return h`${cabeza}${motivo}`;
}

const firmaChat = (v: VistaConversacion) =>
  firma(JSON.stringify([v.estado, v.atiende, v.asignada_a, v.bot_callado, v.exencion?.exento, v.motivo_persona, v.mensajes.map((m) => [m.id, m.envio, m.error])]));

function chatVivo(v: VistaConversacion): Html {
  return h`<section aria-label="Mensajes" class="chat" id="chat" hx-get="/conversaciones/${v.id}/vivo?f=${firmaChat(v)}" ${VIVO}>${v.mensajes.length ? v.mensajes.map(burbuja) : h`<p class="ayuda-texto">Aún no hay mensajes.</p>`}</section>`;
}

async function fichaConversacion(c: C, v: VistaConversacion, o: { error?: string; borrador?: string } = {}): Promise<Html> {
  const db = c.get("db");
  const [personas, docs] = await Promise.all([
    manda(c) ? todos<{ id: string; nombre: string }>(db, "SELECT id, nombre FROM usuarios WHERE activo = 1 AND rol IN ('vendedor', 'gerencia', 'administrador') ORDER BY nombre COLLATE NOCASE") : Promise.resolve([]),
    v.contacto_id
      ? todos<{ tipo: string; id: string; numero: string; total: number }>(
          db,
          `SELECT 'ven' AS tipo, id, numero, total FROM ventas WHERE contacto_id = ? AND estado IN ('cotizacion', 'enviada', 'confirmada')
           UNION ALL SELECT 'fac', id, numero, total FROM facturas WHERE contacto_id = ? AND estado = 'publicada' AND tipo = 'factura'
           ORDER BY numero DESC LIMIT 20`,
          v.contacto_id,
          v.contacto_id,
        )
      : Promise.resolve([]),
  ]);
  const chat = h`${chatVivo(v)}
    <form method="post" action="/conversaciones/${v.id}/responder" class="tarjeta" style="display:flex;flex-direction:column;gap:8px">
      <label for="f-texto" class="sr-only">Respuesta</label>
      <div class="redactor"><textarea id="f-texto" name="texto" required maxlength="4000" placeholder="Escriba su respuesta…">${o.borrador ?? ""}</textarea>
        <button class="btn btn-primario" aria-label="Enviar">${ico("send", 18)}</button></div>
      <span class="ayuda-texto">Si usted responde, el bot se calla en esta conversación.</span>
      ${o.error ? aviso(o.error, "bad") : ""}
    </form>
    <script>document.getElementById('chat')?.scrollTo(0, 1e9)</script>`;
  const lado = h`<div style="display:flex;flex-direction:column;gap:16px">
    <section class="tarjeta"><div class="tarjeta-titulo">${ico("user", 18)} Cliente</div>
      ${v.contacto ? h`<dl class="datos"><div class="ancho"><dt>Nombre</dt><dd><a href="/contactos/${v.contacto.id}">${v.contacto.nombre}</a></dd></div>
        ${v.contacto.celular ? h`<div><dt>Celular</dt><dd class="mono">${v.contacto.celular}</dd></div>` : ""}${v.contacto.correo ? h`<div><dt>Correo</dt><dd>${v.contacto.correo}</dd></div>` : ""}</dl>
        ${interruptorSinBot(`/conversaciones/${v.id}/sin-bot`, v.exencion)}` : h`<p class="ayuda-texto">${v.externo}</p>`}
    </section>
    ${
      manda(c) && personas.length
        ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("users", 18)} Asignar</div>
          <form method="post" action="/conversaciones/${v.id}/asignar" class="form">${selector({ nombre: "usuario_id", etiqueta: "Vendedora", opciones: personas.map((p) => [p.id, p.nombre] as [string, string]), valor: v.asignada_a, ancho: true })}
          <div class="ancho"><button class="btn">${ico("check", 16)} Asignar</button></div></form></section>`
        : ""
    }
    ${
      v.contacto_id
        ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("send", 18)} Mandar un documento</div>
          ${docs.length
            ? h`<form method="post" action="/conversaciones/${v.id}/documento" class="form">
                <div class="campo ancho"><label for="f-doc">Cotización o factura</label><select id="f-doc" name="doc">${docs.map((d) => h`<option value="${d.tipo}:${d.id}">${d.tipo === "ven" ? "Cotización" : "Factura"} ${d.numero} · ${formatoDinero(d.total)}</option>`)}</select></div>
                ${campo({ nombre: "mensaje", etiqueta: "Mensaje (opcional)", ancho: true })}
                <div class="ancho"><button class="btn">${ico("send", 16)} Mandar por el chat</button></div></form>`
            : h`<p class="ayuda-texto">Este cliente no tiene cotizaciones abiertas ni facturas publicadas.</p>`}
          <a class="btn" href="/ventas/nueva?contacto=${v.contacto_id}">${ico("plus", 16)} Nueva cotización</a></section>`
        : ""
    }
    <section class="tarjeta"><div class="tarjeta-titulo">${ico("handshake", 18)} Oportunidades</div>
      ${v.oportunidades.length ? h`<ul class="lista-simple">${v.oportunidades.map((p) => h`<li><a href="/oportunidades/${p.id}">${p.titulo}</a> · ${NOMBRE_ETAPA[p.etapa]}${p.valor ? ` · ${formatoDinero(p.valor)}` : ""}</li>`)}</ul>` : h`<p class="ayuda-texto">Ninguna abierta.</p>`}
      ${v.contacto_id ? h`<form method="post" action="/oportunidades/nueva" class="form" style="margin-top:12px"><input type="hidden" name="contacto_id" value="${v.contacto_id}"><input type="hidden" name="conversacion_id" value="${v.id}"><input type="hidden" name="volver" value="/conversaciones/${v.id}">
        ${campo({ nombre: "titulo", etiqueta: "Nueva oportunidad", placeholder: "p. ej. Plan mensual de redes", ancho: true, requerido: true })}${campo({ nombre: "valor", etiqueta: "Valor estimado ($)", inputmode: "decimal" })}
        <div class="ancho"><button class="btn">${ico("plus", 16)} Abrir oportunidad</button></div></form>` : ""}
    </section>
  </div>`;
  return h`${cabezaConv(c, v)}<div class="rejilla-conv"><div style="display:flex;flex-direction:column;gap:12px;min-width:0">${chat}</div>${lado}</div>`;
}

async function verConv(c: C, cid: string): Promise<VistaConversacion | null> {
  return datosDe<VistaConversacion>(await correrAccion(c, "conversaciones.ver", { id: cid }));
}

function paginaConv(c: C, v: VistaConversacion, cuerpo: Html, status = 200): Response {
  const nombre = v.contacto?.nombre ?? v.nombre ?? v.externo;
  return html(c, pagina(c.get("marco"), { titulo: nombre, activo: "crm", ruta: "/conversaciones", migas: [{ etiqueta: "Conversaciones", ruta: "/conversaciones" }, { etiqueta: nombre }], cuerpo }), status);
}

// En vivo: solo el chat (y la cabecera, fuera de banda) cuando algo cambió.
conversaciones.get("/conversaciones/:id/vivo", async (c) => {
  const v = await verConv(c, c.req.param("id"));
  if (!v) return c.notFound();
  if (c.req.query("f") === firmaChat(v)) return c.body(null, 204);
  return html(c, h`${chatVivo(v)}${cabezaConv(c, v, true)}`);
});

conversaciones.get("/conversaciones/:id", async (c) => {
  const v = await verConv(c, c.req.param("id"));
  if (!v) return c.notFound();
  return paginaConv(c, v, await fichaConversacion(c, v));
});

conversaciones.post("/conversaciones/:id/responder", async (c) => {
  const cid = c.req.param("id");
  const b = await formulario(c);
  const texto = txt(b, "texto") ?? "";
  const r = await correrAccion(c, "conversaciones.responder", { id: cid, texto });
  if (r.ok) return ir(c, `/conversaciones/${cid}`);
  const v = await verConv(c, cid);
  if (!v) return c.notFound();
  return paginaConv(c, v, await fichaConversacion(c, v, { error: r.mensaje, ...(r.codigo === "conflicto" ? {} : { borrador: texto }) }), 422);
});

const sencillas: [string, string, string][] = [
  ["tomar", "conversaciones.tomar", "Ahora la atiende usted. El bot no contesta aquí."],
  ["devolver", "conversaciones.devolver_al_bot", "La conversación vuelve al bot."],
  ["cerrar", "conversaciones.cerrar", "Conversación cerrada."],
];
for (const [ruta, accionId, ok] of sencillas) {
  conversaciones.post(`/conversaciones/:id/${ruta}`, async (c) => {
    const cid = c.req.param("id");
    const r = await correrAccion(c, accionId, { id: cid });
    avisar(c, r.ok ? ok : r.mensaje, r.ok ? "ok" : "bad");
    return ir(c, ruta === "cerrar" && r.ok ? "/conversaciones" : `/conversaciones/${cid}`);
  });
}

conversaciones.post("/conversaciones/:id/sin-bot", async (c) => {
  const cid = c.req.param("id");
  const b = await formulario(c);
  const v = datosDe<{ contacto_id: string | null }>(await correrAccion(c, "conversaciones.ver", { id: cid, mensajes: 1 }));
  if (!v?.contacto_id) return c.notFound();
  const sinBot = marcado(b, "sin_bot");
  const r = await correrAccion(c, "contactos.sin_bot", { id: v.contacto_id, sin_bot: sinBot });
  avisar(c, r.ok ? (sinBot ? "Listo: el bot ya no le contesta a este contacto." : "Listo: el bot vuelve a contestarle.") : textoError(r), r.ok ? "ok" : "bad");
  return ir(c, `/conversaciones/${cid}`);
});

conversaciones.post("/conversaciones/:id/asignar", async (c) => {
  const cid = c.req.param("id");
  const b = await formulario(c);
  const r = await correrAccion(c, "conversaciones.asignar", { id: cid, usuario_id: txt(b, "usuario_id") ?? "" });
  const d = datosDe<{ asignada: string }>(r);
  avisar(c, d ? `Asignada a ${d.asignada}.` : textoError(r), d ? "ok" : "bad");
  return ir(c, `/conversaciones/${cid}`);
});

conversaciones.post("/conversaciones/:id/documento", async (c) => {
  const cid = c.req.param("id");
  const b = await formulario(c);
  const [tipo, did] = (txt(b, "doc") ?? "").split(":");
  const r = await correrAccion(c, "conversaciones.enviar_documento", { id: cid, ...(tipo === "fac" ? { factura_id: did } : { venta_id: did }), ...(txt(b, "mensaje") ? { mensaje: txt(b, "mensaje") } : {}) });
  const d = datosDe<{ envio: string }>(r);
  avisar(c, d ? (d.envio === "simulado" ? "Quedó en la conversación (el canal está en modo simulado: no salió a internet)." : "Documento enviado.") : textoError(r), d ? "ok" : "bad");
  return ir(c, `/conversaciones/${cid}`);
});

// ── Oportunidades ──────────────────────────────────────────────────────────
type FilaOpo = Oportunidad & { cliente: string; vendedora: string | null; valor_texto: string; etapa_texto: string };
const ETAPAS_ABIERTAS: Etapa[] = ["nueva", "calificada", "propuesta", "negociacion"];
const TONO_ETAPA: Record<Etapa, "info" | "acento" | "naranja" | "warn" | "ok" | "dim"> = { nueva: "info", calificada: "acento", propuesta: "naranja", negociacion: "warn", ganada: "ok", perdida: "dim" };

conversaciones.get("/oportunidades", async (c) => {
  const q = c.req.query("etapa");
  const cerradas = q === "ganada" || q === "perdida" ? q : undefined;
  const d = datosDe<{ filas: FilaOpo[] }>(await correrAccion(c, "oportunidades.buscar", { etapa: cerradas ?? "abiertas" })) ?? { filas: [] };
  const total = d.filas.reduce((s, o) => s + o.valor, 0);
  const chips = h`<div class="chips" role="group" aria-label="Etapa">
    <a class="chip" href="/oportunidades" aria-current="${!cerradas}">Abiertas</a>
    <a class="chip" href="/oportunidades?etapa=ganada" aria-current="${cerradas === "ganada"}">Ganadas</a>
    <a class="chip" href="/oportunidades?etapa=perdida" aria-current="${cerradas === "perdida"}">Perdidas</a></div>`;
  const tarjeta = (o: FilaOpo) => h`<a class="ficha-mini" href="/oportunidades/${o.id}"><b>${o.titulo}</b><span class="apagado" style="font-size:13px">${o.cliente}</span>
    <span class="conv-meta"><span class="mono">${o.valor_texto}</span>${o.vendedora ? h` · ${o.vendedora}` : h` · sin vendedora`}</span></a>`;
  const cuerpo = h`${chips}
    <p class="ayuda-texto">${d.filas.length} oportunidad${d.filas.length === 1 ? "" : "es"} · valor <b class="mono">${formatoDinero(total)}</b></p>
    ${
      !d.filas.length
        ? vacio("handshake", "No hay oportunidades aquí", "Se abren solas cuando el bot pasa a una persona un cliente interesado, o a mano desde una conversación o un contacto.")
        : cerradas
          ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse"><thead><tr><th>Oportunidad</th><th>Cliente</th><th class="num">Valor</th><th>Cerrada</th></tr></thead>
              <tbody>${d.filas.map((o) => h`<tr><td data-label=""><a class="fila-enlace" href="/oportunidades/${o.id}">${o.titulo}</a>${o.motivo_perdida ? h` <span class="apagado" style="font-size:12px">· ${o.motivo_perdida}</span>` : ""}</td><td data-label="Cliente">${o.cliente}</td><td data-label="Valor" class="num">${o.valor_texto}</td><td data-label="Cerrada">${cuando(o.cerrada_en)}</td></tr>`)}</tbody></table></div>`
          : h`<div class="tablero">${ETAPAS_ABIERTAS.map((et) => {
              const col = d.filas.filter((o) => o.etapa === et);
              return h`<section class="columna" aria-label="${NOMBRE_ETAPA[et]}"><h3>${NOMBRE_ETAPA[et]} <span class="mono">${col.length}</span></h3>${col.map(tarjeta)}</section>`;
            })}</div>`
    }`;
  return html(c, pagina(c.get("marco"), { titulo: "Oportunidades", activo: "crm", ruta: "/oportunidades", migas: [{ etiqueta: "Oportunidades", ruta: "/oportunidades" }, { etiqueta: cerradas === "ganada" ? "Ganadas" : cerradas === "perdida" ? "Perdidas" : "Abiertas" }], cuerpo }));
});

conversaciones.post("/oportunidades/nueva", async (c) => {
  const b = await formulario(c);
  const volver = rutaSegura(txt(b, "volver"), "/oportunidades");
  const r = await correrAccion(c, "oportunidades.crear", {
    contacto_id: txt(b, "contacto_id") ?? "",
    titulo: txt(b, "titulo") ?? "",
    ...(txt(b, "valor") ? { valor: txt(b, "valor") } : {}),
    ...(txt(b, "conversacion_id") ? { conversacion_id: txt(b, "conversacion_id") } : {}),
  });
  const d = datosDe<{ id: string }>(r);
  avisar(c, d ? "Oportunidad abierta." : textoError(r), d ? "ok" : "bad");
  return ir(c, d && volver === "/oportunidades" ? `/oportunidades/${d.id}` : volver);
});

conversaciones.get("/oportunidades/:id", async (c) => {
  const oid = c.req.param("id");
  const db = c.get("db");
  const o = datosDe<FilaOpo>(await correrAccion(c, "oportunidades.ver", { id: oid }));
  if (!o) return c.notFound();
  const abierta = o.etapa !== "ganada" && o.etapa !== "perdida";
  const [personas, cotizaciones] = await Promise.all([
    manda(c) ? todos<{ id: string; nombre: string }>(db, "SELECT id, nombre FROM usuarios WHERE activo = 1 AND rol IN ('vendedor', 'gerencia', 'administrador') ORDER BY nombre COLLATE NOCASE") : Promise.resolve([]),
    todos<{ id: string; numero: string; total: number; estado: string }>(db, "SELECT id, numero, total, estado FROM ventas WHERE contacto_id = ? AND estado != 'cancelada' ORDER BY creado_en DESC LIMIT 20", o.contacto_id),
  ]);
  const cuerpo = h`<div class="ficha-cabeza"><div class="acciones"><b>${o.titulo}</b> ${insignia(o.etapa_texto, TONO_ETAPA[o.etapa])} <b class="mono">${o.valor_texto}</b></div>
      <div class="acciones">${o.conversacion_id ? h`<a class="btn" href="/conversaciones/${o.conversacion_id}">${ico("messages-square", 16)} Conversación</a>` : ""}<a class="btn" href="/contactos/${o.contacto_id}">${ico("user", 16)} ${o.cliente}</a></div></div>
    ${abierta ? h`<div class="etapas" role="list" aria-label="Etapa">${ETAPAS_ABIERTAS.map((et) => h`<span role="listitem" ${et === o.etapa ? raw('aria-current="step"') : ""}>${NOMBRE_ETAPA[et]}</span>`)}</div>` : ""}
    ${o.motivo_perdida ? aviso(h`<b>Motivo:</b> ${o.motivo_perdida}`, "info") : ""}
    ${
      abierta
        ? h`<form method="post" action="/oportunidades/${o.id}" class="form tarjeta">
            ${selector({ nombre: "etapa", etiqueta: "Etapa", opciones: ETAPAS_ABIERTAS.map((et) => [et, NOMBRE_ETAPA[et]] as [string, string]), valor: o.etapa })}
            ${campo({ nombre: "titulo", etiqueta: "Título", valor: o.titulo, requerido: true })}
            ${campo({ nombre: "valor", etiqueta: "Valor estimado sin ITBMS ($)", valor: dolares(o.valor), inputmode: "decimal" })}
            ${manda(c) ? selector({ nombre: "vendedor_id", etiqueta: "Vendedora", opciones: [["", "— Sin vendedora —"], ...personas.map((p) => [p.id, p.nombre] as [string, string])], valor: o.vendedor_id ?? "" }) : ""}
            ${selector({ nombre: "venta_id", etiqueta: "Cotización ligada", opciones: [["", "— Ninguna —"], ...cotizaciones.map((v) => [v.id, `${v.numero} · ${formatoDinero(v.total)}`] as [string, string])], valor: o.venta_id ?? "" })}
            <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
          </form>
          <section class="tarjeta"><div class="tarjeta-titulo">${ico("check", 18)} Cerrar la oportunidad</div>
            <div class="acciones"><form method="post" action="/oportunidades/${o.id}/ganar"><button class="btn btn-primario">${ico("award", 16)} Ganada</button></form></div>
            <form method="post" action="/oportunidades/${o.id}/perder" class="form" style="margin-top:12px">${campo({ nombre: "motivo", etiqueta: "¿Por qué se perdió?", requerido: true, ancho: true, placeholder: "Precio, no contestó, compró en otro lado…" })}
              <div class="ancho"><button class="btn">${ico("x", 16)} Perdida</button></div></form></section>`
        : ""
    }`;
  return html(c, pagina(c.get("marco"), { titulo: o.titulo, activo: "crm", ruta: "/oportunidades", migas: [{ etiqueta: "Oportunidades", ruta: "/oportunidades" }, { etiqueta: o.titulo }], cuerpo }));
});

conversaciones.post("/oportunidades/:id", async (c) => {
  const oid = c.req.param("id");
  const b = await formulario(c);
  const r = await correrAccion(c, "oportunidades.actualizar", {
    id: oid,
    etapa: txt(b, "etapa"),
    titulo: txt(b, "titulo"),
    valor: txt(b, "valor") ?? "",
    ...(manda(c) ? { vendedor_id: txt(b, "vendedor_id") || null } : {}),
    venta_id: txt(b, "venta_id") || null,
  });
  avisar(c, r.ok ? "Guardado." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/oportunidades/${oid}`);
});

conversaciones.post("/oportunidades/:id/ganar", async (c) => {
  const oid = c.req.param("id");
  const r = await correrAccion(c, "oportunidades.ganar", { id: oid });
  avisar(c, r.ok ? "¡Ganada!" : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/oportunidades/${oid}`);
});

conversaciones.post("/oportunidades/:id/perder", async (c) => {
  const oid = c.req.param("id");
  const b = await formulario(c);
  const r = await correrAccion(c, "oportunidades.perder", { id: oid, motivo: txt(b, "motivo") ?? "" });
  avisar(c, r.ok ? "Marcada como perdida." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/oportunidades/${oid}`);
});

