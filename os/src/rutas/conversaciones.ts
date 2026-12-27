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
import { hoyPanama } from "../nucleo/db";
import { formatoDinero } from "../nucleo/dinero";
import { moduloEncendido } from "../nucleo/empresa";
import { claseDe, soloEtiqueta } from "../canales/adjuntos";
import { verArchivo } from "../acciones/archivos";
import { METODOS, NOMBRE_METODO } from "../acciones/facturacion";
import { type CuentaCliente, verConversacion } from "../acciones/conversaciones";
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
type Vista = (typeof VISTAS_CONVERSACION)[number];

/** La lista de la izquierda (en el teléfono, la pantalla entera). `activa`: la conversación abierta al lado. */
async function columnaLista(c: C, activa?: string): Promise<{ lista: Html; vista: Vista; parte?: Response }> {
  const q = c.req.query("vista") ?? "abiertas";
  const vista = (VISTAS_CONVERSACION as readonly string[]).includes(q) ? (q as Vista) : "abiertas";
  const texto = c.req.query("q")?.slice(0, 100) || undefined;
  const pag = paginaDe(c);
  const abierta = activa ?? c.req.query("activa")?.slice(0, 40);
  const d = datosDe<{ filas: FilaConversacion[]; hay_mas: boolean }>(await correrAccion(c, "conversaciones.buscar", { vista, ...(texto ? { texto } : {}), pagina: pag })) ?? { filas: [], hay_mas: false };
  // La que se está mirando ya se leyó.
  for (const v of d.filas) if (v.id === abierta) v.no_leidos = 0;
  const base = `/conversaciones?vista=${vista}${texto ? `&q=${encodeURIComponent(texto)}` : ""}`;
  const f = firma(JSON.stringify([d.hay_mas, d.filas.map((v) => [v.id, v.ultimo_en, v.ultimo_texto, v.no_leidos, v.estado, v.atiende, v.asignada_a])]));
  const bandeja = bandejaVivo(d, vista, base, pag, f, abierta);
  if (c.req.query("parte") === "lista") return { lista: bandeja, vista, parte: c.req.query("f") === f ? c.body(null, 204) : html(c, bandeja) };
  const lista = h`<section class="chat3-lista" aria-label="Conversaciones">
    <div class="chat3-filtros">
      <form class="buscar" method="get" action="/conversaciones" role="search">
        <input type="hidden" name="vista" value="${vista}">
        <input name="q" value="${texto ?? ""}" placeholder="Nombre, número o mensaje" aria-label="Buscar conversaciones">
        <button class="btn btn-icono" aria-label="Buscar">${ico("search", 18)}</button>
      </form>
      <div class="chips chips-fila" role="group" aria-label="Vista">
        ${(["abiertas", "mias", "sin_asignar", "bot", "cerradas"] as const).map((v) => h`<a class="chip" href="/conversaciones?vista=${v}" aria-current="${vista === v}">${NOMBRE_VISTA[v]}</a>`)}
      </div>
    </div>
    ${bandeja}
    <div class="chat3-pie"><button type="button" class="btn" data-avisos aria-pressed="false">${ico("bell", 16)} <span>Avisarme aquí</span></button><a class="btn" href="/conversaciones/probar">${ico("sparkles", 16)} Probar el bot</a></div>
  </section>`;
  return { lista, vista };
}

conversaciones.get("/conversaciones", async (c) => {
  const { lista, vista, parte } = await columnaLista(c);
  if (parte) return parte;
  const cuerpo = h`<div class="chat3">${lista}<div class="chat3-centro chat3-nada">${vacio("messages-square", "Escoja una conversación", "Se abre aquí al lado, con los datos y la cuenta del cliente.")}</div></div>`;
  return html(c, pagina(c.get("marco"), { titulo: "Chats", activo: "crm", ruta: vista === "abiertas" ? "/conversaciones" : `/conversaciones?vista=${vista}`, lleno: true, migas: [{ etiqueta: "Chats", ruta: "/conversaciones" }, { etiqueta: NOMBRE_VISTA[vista] }], cuerpo }));
});

function bandejaVivo(d: { filas: FilaConversacion[]; hay_mas: boolean }, vista: Vista, base: string, pag: number, f: string, activa?: string): Html {
  return h`<div id="bandeja" hx-get="${base}&p=${pag}&parte=lista${activa ? `&activa=${encodeURIComponent(activa)}` : ""}&f=${f}" ${VIVO}>${
      d.filas.length
        ? h`<div class="convs">${d.filas.map((v) => {
            const nombre = v.contacto ?? v.nombre ?? "Sin nombre";
            return h`<a class="conv" href="/conversaciones/${v.id}${vista === "abiertas" ? "" : `?vista=${vista}`}" ${v.id === activa ? raw('aria-current="page"') : ""}>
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
            "Cuando un cliente escriba por WhatsApp, Instagram o Facebook, aparece aquí. Conecte sus canales en Ajustes › Conexiones.",
          )
    }</div>`;
}

// Lo que pregunta el navegador para el número de la pestaña, el sonido y los avisos.
conversaciones.get("/conversaciones/novedades", async (c) => {
  const d = datosDe<{ sin_leer: number }>(await correrAccion(c, "conversaciones.novedades", {}));
  return c.json(d ?? { sin_leer: 0, ultima: null });
});

// ── Respuestas rápidas ─────────────────────────────────────────────────────
interface Rapida { id: string; titulo: string; texto: string }
const rapidasDe = async (c: C) => datosDe<{ filas: Rapida[] }>(await correrAccion(c, "respuestas.listar", {}))?.filas ?? [];

async function pantallaRapidas(c: C, o: { v?: Partial<Rapida>; error?: string } = {}): Promise<Response> {
  const filas = await rapidasDe(c);
  const editando = o.v ?? filas.find((r) => r.id === c.req.query("id")) ?? {};
  const cuerpo = h`<form method="post" action="/conversaciones/respuestas" class="form tarjeta">
      ${editando.id ? h`<input type="hidden" name="id" value="${editando.id}">` : ""}
      ${campo({ nombre: "titulo", etiqueta: "Nombre corto (es el botón)", valor: editando.titulo ?? "", requerido: true, placeholder: "p. ej. Horario" })}
      ${campo({ nombre: "texto", etiqueta: "Lo que se manda", tipo: "textarea", ancho: true, requerido: true, valor: editando.texto ?? "", ayuda: "Escriba {nombre} donde va el nombre del cliente. Al tocar el botón se pone en el mensaje; usted lo revisa y lo envía." })}
      ${o.error ? h`<div class="ancho">${aviso(o.error, "bad")}</div>` : ""}
      <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} ${editando.id ? "Guardar cambios" : "Agregar"}</button>${editando.id ? h`<a class="btn" href="/conversaciones/respuestas">Cancelar</a>` : ""}</div>
    </form>
    ${filas.length ? h`<div class="pila">${filas.map((r) => h`<section class="tarjeta"><div class="tarjeta-titulo">${r.titulo}</div><p style="white-space:pre-wrap">${r.texto}</p>
      <div class="acciones" style="margin-top:12px"><a class="btn" href="/conversaciones/respuestas?id=${r.id}">${ico("pencil", 16)} Cambiar</a><form method="post" action="/conversaciones/respuestas/${r.id}/borrar"><button class="btn btn-peligro">${ico("trash-2", 16)} Borrar</button></form></div></section>`)}</div>` : vacio("message-circle", "Todavía no hay respuestas rápidas", "Guarde lo que contesta todos los días: horario, dirección, formas de pago.")}`;
  return html(c, pagina(c.get("marco"), { titulo: "Respuestas rápidas", activo: "crm", ruta: "/conversaciones/respuestas", migas: [{ etiqueta: "Chats", ruta: "/conversaciones" }, { etiqueta: "Respuestas rápidas" }], cuerpo }), o.error ? 422 : 200);
}
conversaciones.get("/conversaciones/respuestas", (c) => pantallaRapidas(c));
conversaciones.post("/conversaciones/respuestas", async (c) => {
  const b = await formulario(c);
  const v = { ...(txt(b, "id") ? { id: txt(b, "id")! } : {}), titulo: txt(b, "titulo") ?? "", texto: txt(b, "texto") ?? "" };
  const r = await correrAccion(c, "respuestas.guardar", v);
  if (!r.ok) return pantallaRapidas(c, { v, error: r.mensaje });
  avisar(c, "Respuesta rápida guardada.");
  return ir(c, "/conversaciones/respuestas");
});
conversaciones.post("/conversaciones/respuestas/:id/borrar", async (c) => {
  const r = await correrAccion(c, "respuestas.borrar", { id: c.req.param("id") });
  avisar(c, r.ok ? "Borrada." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/conversaciones/respuestas");
});

// ── Probar el bot (sin mandar nada a nadie) ───────────────────────────────
interface Prueba { respuesta: string; pasaria_a_persona: boolean; motivo: string | null; sabia: boolean; guardia: string[]; haria: string[]; fichas: { id: string; titulo: string }[] }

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
              ${p.haria.length ? h`<div class="ancho"><dt>Qué haría de verdad</dt><dd>${p.haria.join(" ")}</dd></div>` : ""}
              <div class="ancho"><dt>Fichas que usó</dt><dd>${p.fichas.length ? p.fichas.map((f, i) => h`${i ? ", " : ""}<a href="/conocimiento/${f.id}">${f.titulo}</a>`) : "Ninguna"}</dd></div>
            </dl>
          </section>`
        : ""
    }`;
  return html(c, pagina(c.get("marco"), { titulo: "Probar el bot", activo: "crm", ruta: "/conversaciones/probar", migas: [{ etiqueta: "Chats", ruta: "/conversaciones" }, { etiqueta: "Probar el bot" }], cuerpo }), o.error ? 422 : 200);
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
interface Mensaje { id: string; direccion: string; autor: string; quien: string | null; texto: string; transcripcion?: string | null; adjunto: string | null; archivo_id: string | null; archivo_mime: string | null; archivo_nombre: string | null; envio: string; error: string | null; creado_en: number }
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
  cuenta: CuentaCliente;
  sin_respuesta: { id: string; pregunta: string }[];
}

const ENVIO: Record<string, string> = { pendiente: "enviando…", enviado: "enviado", simulado: "simulado (no salió)", fallido: "no salió" };

const cobra = (c: C) => moduloEncendido(c.get("marco").empresa, "facturacion");

/** La foto, el audio o el documento, para verlo u oírlo ahí mismo. */
function adjuntoDe(cid: string, m: Mensaje, conPago: boolean): Html {
  const clase = claseDe(m.adjunto);
  if (!m.archivo_id) return h`<p class="apagado">${ico("paperclip", 14)} ${clase === "imagen" ? "Una foto" : clase === "audio" ? "Una nota de voz" : "Un archivo"} que no se pudo traer. Véala en el teléfono.</p>`;
  const url = `/conversaciones/${cid}/archivo/${m.archivo_id}`;
  const mime = m.archivo_mime ?? "";
  const ver = mime.startsWith("image/")
    ? h`<a href="${url}" target="_blank" rel="noopener" hx-boost="false"><img class="msj-foto" src="${url}" alt="Foto que mandó ${m.autor === "cliente" ? "el cliente" : "el equipo"}" loading="lazy"></a>`
    : mime.startsWith("audio/")
      ? h`<audio class="msj-audio" controls preload="none" src="${url}"></audio>`
      : mime.startsWith("video/")
        ? h`<video class="msj-foto" controls preload="metadata" src="${url}"></video>`
        : h`<a class="msj-doc" href="${url}" hx-boost="false" download>${ico("paperclip", 16)} ${m.archivo_nombre ?? "Archivo"}</a>`;
  const pago = conPago && m.autor === "cliente" && (mime.startsWith("image/") || mime === "application/pdf");
  return h`${ver}${pago ? h`<a class="btn msj-pago" href="/conversaciones/${cid}?pago=${m.archivo_id}">${ico("banknote", 16)} Registrar este pago</a>` : ""}`;
}

function burbuja(cid: string, m: Mensaje, conPago: boolean): Html {
  if (m.autor === "sistema") return h`<div class="msj msj-sistema" data-msj="${m.id}"><p>${m.texto}</p><div class="meta" style="justify-content:center">${cuando(m.creado_en)}</div></div>`;
  const quien = m.autor === "cliente" ? "" : m.autor === "bot" ? "Bot" : m.quien ?? "Equipo";
  return h`<div class="msj msj-${m.autor} ${m.envio === "fallido" ? "msj-fallido" : ""}" data-msj="${m.id}">
    ${m.adjunto ? adjuntoDe(cid, m, conPago) : ""}${m.texto && !(m.adjunto && soloEtiqueta(m.texto)) ? h`<p>${m.texto}</p>` : ""}
    ${m.transcripcion ? h`<p class="apagado">«${m.transcripcion}»</p>` : ""}
    <div class="meta">${quien ? h`<b>${quien}</b>` : ""}<span>${cuando(m.creado_en)}</span>${m.direccion === "saliente" && ENVIO[m.envio] ? h`<span>${ENVIO[m.envio]}</span>` : ""}${m.error ? h`<span style="color:var(--bad)">${m.error}</span>` : ""}</div>
  </div>`;
}

/** Lo que pide la pantalla del chat sin recargar la página: vuelve solo el chat y su cabecera. */
const SOLO_CHAT = raw(`hx-target="#chat" hx-swap="outerHTML" hx-sync="#chat:replace" hx-headers='{"X-Chat":"1"}'`);
const pideSoloChat = (c: C) => c.req.header("x-chat") === "1";

/** Cabecera (quién contesta y los botones) y el porqué de pasar a una persona. */
function cabezaConv(c: C, v: VistaConversacion, oob = false): Html {
  const yo = c.get("marco").usuario;
  const nombre = v.contacto?.nombre ?? v.nombre ?? v.externo;
  const cerrada = v.estado === "cerrada";
  const bot = !cerrada && v.atiende === "bot" && !v.exencion?.exento;
  const mia = v.atiende === "persona" && v.asignada_a === yo.id;
  const deOtra = v.atiende === "persona" && !!v.asignada_a && !mia;
  const estado = cerrada ? insignia("Cerrada", "dim")
    : v.exencion?.exento ? insignia("Sin bot: lo atiende una persona", "dim")
    : bot && v.bot_callado ? insignia("Bot callado por un rato", "info")
    : v.atiende === "persona" && !v.asignada_a ? insignia("Esperando a una persona", "warn") : "";
  const cabeza = h`<div class="chat3-cabeza" id="conv-cabeza"${oob ? raw(' hx-swap-oob="true"') : ""}>
    <a class="btn btn-icono solo-tel" href="/conversaciones" aria-label="Volver a la lista">${ico("chevron-left", 20)}</a>
    <span class="avatar" aria-hidden="true">${iniciales(nombre)}</span>
    <div class="chat3-quien"><b>${nombre}</b><div class="conv-meta">${ico(ICONO_CANAL[v.canal_tipo], 14)} ${v.canal_texto}${v.canal_nombre !== v.canal_texto ? ` · ${v.canal_nombre}` : ""} ${estado}</div></div>
    <div class="quien-contesta" role="group" aria-label="¿Quién contesta?">
      <form method="post" action="/conversaciones/${v.id}/devolver" hx-post="/conversaciones/${v.id}/devolver" ${SOLO_CHAT}><button data-ocupado="…" aria-pressed="${bot}" ${bot || v.exencion?.exento ? raw("disabled") : ""}>${ico("bot", 16)} Contesta el bot</button></form>
      <form method="post" action="/conversaciones/${v.id}/tomar" hx-post="/conversaciones/${v.id}/tomar" ${SOLO_CHAT}><button data-ocupado="…" aria-pressed="${mia || deOtra}" ${mia ? raw("disabled") : ""} ${deOtra ? raw(`title="Toque para atenderla usted"`) : ""}>${ico("user", 16)} ${deOtra ? `Contesta ${v.asignada ?? "otra persona"}` : "Contesto yo"}</button></form>
    </div>
    <button type="button" class="btn btn-icono solo-tel" data-abrir-ayudante aria-label="Ayuda">${ico("circle-help", 18)}</button>
    <button type="button" class="btn btn-icono solo-angosto" data-ver-cliente aria-label="Ver los datos y la cuenta del cliente">${ico("user-round-search", 18)}</button>
    ${cerrada ? "" : h`<form method="post" action="/conversaciones/${v.id}/cerrar"><button class="btn" data-ocupado="…" title="Cerrar: dar por terminada la conversación" aria-label="Cerrar la conversación">${ico("check", 16)} <span class="d-only">Cerrar</span></button></form>`}
  </div>`;
  const motivo = h`<div id="conv-motivo" class="chat3-motivo"${oob ? raw(' hx-swap-oob="true"') : ""}>${v.atiende === "persona" && v.motivo_persona && !mia ? aviso(h`<b>Por qué pasó a una persona:</b> ${v.motivo_persona}`, "warn") : ""}</div>`;
  return h`${cabeza}${motivo}`;
}

const firmaChat = (v: VistaConversacion) =>
  firma(JSON.stringify([v.estado, v.atiende, v.asignada_a, v.bot_callado, v.exencion?.exento, v.motivo_persona, v.sin_respuesta.map((q) => q.id), v.mensajes.map((m) => [m.id, m.envio, m.error, m.archivo_id])]));

const preguntasDe = (v: VistaConversacion) => v.sin_respuesta.map((q) => q.id).join(".");

function chatVivo(c: C, v: VistaConversacion): Html {
  const conPago = cobra(c);
  return h`<section aria-label="Mensajes" class="chat" id="chat" hx-get="/conversaciones/${v.id}/vivo?f=${firmaChat(v)}&q=${preguntasDe(v)}" tabindex="0" data-conv="${v.id}" ${VIVO}>${v.mensajes.length ? v.mensajes.map((m) => burbuja(v.id, m, conPago)) : h`<p class="ayuda-texto">Aún no hay mensajes.</p>`}</section>`;
}

/** Cuando el bot no supo: se le enseña ahí mismo, sin salir del chat. */
function cajaEnsenar(c: C, v: VistaConversacion, o: { oob?: boolean; respuesta?: string; error?: string } = {}): Html {
  const q = v.sin_respuesta[0];
  const puede = manda(c) && moduloEncendido(c.get("marco").empresa, "conocimiento");
  return h`<div id="conv-ensenar"${o.oob ? raw(' hx-swap-oob="true"') : ""}>${
    q && puede
      ? h`<details class="ensenar" ${o.error ? raw("open") : ""}><summary>${ico("lightbulb", 16)} <span>El bot no supo: «${q.pregunta.slice(0, 90)}»</span> <b>Enseñarle la respuesta</b></summary>
          <form method="post" action="/conversaciones/${v.id}/ensenar" class="form">
            <input type="hidden" name="pregunta_id" value="${q.id}">
            ${campo({ nombre: "respuesta", etiqueta: "¿Qué debe contestar cuando le pregunten esto?", tipo: "textarea", ancho: true, requerido: true, valor: o.respuesta ?? "", ayuda: "Sin precios: el bot los lee de su catálogo." })}
            <label class="casilla ancho"><input type="checkbox" name="mandar" value="1" checked> Mandársela también a este cliente ahora</label>
            ${o.error ? h`<div class="ancho">${aviso(o.error, "bad")}</div>` : ""}
            <div class="ancho acciones"><button class="btn btn-primario">${ico("check", 16)} Enseñarle</button></div>
          </form></details>`
      : ""
  }</div>`;
}

/** «Registrar este pago»: el comprobante al lado de lo que hay que escribir. Queda por validar. */
function formPago(c: C, v: VistaConversacion, o: { archivo?: string; valores?: Record<string, string>; error?: string }): Html {
  const x = o.valores ?? {};
  const m = v.mensajes.find((k) => k.archivo_id && k.archivo_id === o.archivo);
  if (!v.cuenta.facturas.length) {
    return h`<section class="tarjeta" id="pago"><div class="tarjeta-titulo">${ico("banknote", 18)} Registrar un pago</div>
      <p class="ayuda-texto">Este cliente no tiene facturas por cobrar. Haga primero la factura y vuelva a tocar «Registrar este pago».</p>
      ${v.contacto_id ? h`<a class="btn btn-primario" href="/facturas/nueva?contacto=${v.contacto_id}">${ico("plus", 16)} Nueva factura</a>` : ""}</section>`;
  }
  return h`<section class="tarjeta" id="pago"><div class="tarjeta-titulo">${ico("banknote", 18)} Registrar un pago</div>
    ${m && m.archivo_mime?.startsWith("image/") ? h`<a href="/conversaciones/${v.id}/archivo/${m.archivo_id}" target="_blank" rel="noopener" hx-boost="false"><img class="msj-foto" src="/conversaciones/${v.id}/archivo/${m.archivo_id}" alt="Comprobante"></a>` : ""}
    <form method="post" action="/conversaciones/${v.id}/pago" class="form una">
      ${m ? h`<input type="hidden" name="archivo_id" value="${m.archivo_id}">` : ""}
      ${selector({ nombre: "factura_id", etiqueta: "¿Qué factura pagó?", ancho: true, opciones: v.cuenta.facturas.map((f) => [f.id, `${f.numero} · debe ${f.saldo_texto}`] as [string, string]), valor: x.factura_id ?? v.cuenta.facturas[0]!.id })}
      ${campo({ nombre: "monto", etiqueta: "¿Cuánto pagó? ($)", inputmode: "decimal", requerido: true, valor: x.monto ?? "", ancho: true, ...(m ? { ayuda: "Lo que dice el comprobante." } : {}) })}
      ${selector({ nombre: "metodo", etiqueta: "¿Cómo pagó?", ancho: true, opciones: METODOS.map((k) => [k, NOMBRE_METODO[k]] as [string, string]), valor: x.metodo ?? "yappy" })}
      ${campo({ nombre: "referencia", etiqueta: "Número de referencia", valor: x.referencia ?? "", ancho: true })}
      ${campo({ nombre: "fecha", etiqueta: "Fecha", tipo: "date", valor: x.fecha ?? hoyPanama(), ancho: true })}
      ${o.error ? h`<div class="ancho">${aviso(o.error, "bad")}</div>` : ""}
      <div class="ancho acciones"><button class="btn btn-primario">${ico("check", 16)} Dejar por confirmar</button><a class="btn" href="/conversaciones/${v.id}">Cancelar</a></div>
      <p class="ancho ayuda-texto">La foto no confirma el pago: baja la deuda cuando alguien vea el dinero en el banco y lo confirme.</p>
    </form></section>`;
}

interface OpcionesFicha { error?: string; borrador?: string; ensenar?: { respuesta: string; error: string }; pago?: { archivo?: string; valores?: Record<string, string>; error?: string } }

async function fichaConversacion(c: C, v: VistaConversacion, o: OpcionesFicha = {}): Promise<Html> {
  const db = c.get("db");
  const [{ lista }, rapidas, personas, docs] = await Promise.all([
    columnaLista(c, v.id),
    rapidasDe(c),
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
  const primer = (v.contacto?.nombre ?? v.nombre ?? "").split(/\s+/)[0] ?? "";
  // Lo de un toque, a mano en el teléfono (en la computadora está al lado, en «Su cuenta»).
  const fac = docs.find((d) => d.tipo === "fac"), cot = docs.find((d) => d.tipo === "ven");
  const mandar = (d: { tipo: string; id: string; numero: string }) => h`<form method="post" action="/conversaciones/${v.id}/documento" onsubmit="return confirm('¿Mandarle ${d.numero} a este cliente?')"><input type="hidden" name="doc" value="${d.tipo}:${d.id}"><button class="chip" data-ocupado="Enviando…">${ico("send", 14)} Enviar ${d.numero}</button></form>`;
  const deUnToque = v.contacto_id
    ? h`<div class="chips-fila de-un-toque" role="group" aria-label="Acciones rápidas">
        ${moduloEncendido(c.get("marco").empresa, "ventas") ? h`<a class="chip" href="/ventas/nueva?contacto=${v.contacto_id}">${ico("file-text", 14)} Cotizar</a>` : ""}
        ${cobra(c) && v.cuenta.saldo > 0 ? h`<a class="chip" href="/conversaciones/${v.id}?pago=1">${ico("banknote", 14)} Cobrar ${v.cuenta.saldo_texto}</a>` : ""}
        ${cobra(c) ? h`<a class="chip" href="/facturas/nueva?contacto=${v.contacto_id}">${ico("receipt-text", 14)} Facturar</a>` : ""}
        ${fac ? mandar(fac) : ""}${cot ? mandar(cot) : ""}
      </div>`
    : "";
  const centro = h`<div class="chat3-centro">
    ${cabezaConv(c, v)}
    <div class="chat-caja">${chatVivo(c, v)}<button type="button" class="chat-nuevo" id="chat-nuevo" hidden>Mensaje nuevo ${ico("arrow-down", 16)}</button></div>
    ${cajaEnsenar(c, v, o.ensenar ?? {})}
    ${deUnToque}
    <form id="f-chat" class="redactor-chat" method="post" action="/conversaciones/${v.id}/responder" hx-post="/conversaciones/${v.id}/responder" ${SOLO_CHAT} data-chat-form>
      <div class="chips-fila rapidas">${rapidas.map((r) => h`<button type="button" class="chip" data-rapida="${r.texto.replace(/\{nombre\}/gi, primer)}">${r.titulo}</button>`)}<a class="chip" href="/conversaciones/respuestas">${ico(rapidas.length ? "pencil" : "plus", 14)} ${rapidas.length ? "Cambiar" : "Respuestas rápidas"}</a></div>
      <div class="redactor"><label for="f-texto" class="sr-only">Respuesta</label><textarea id="f-texto" name="texto" rows="1" required maxlength="4000" placeholder="Escriba su respuesta…" enterkeyhint="send">${o.borrador ?? ""}</textarea>
        <button class="btn btn-primario" aria-label="Enviar">${ico("send", 18)}</button></div>
      <span class="ayuda-texto d-only">Enter envía · Mayús + Enter baja de línea. Si usted responde, el bot se calla en esta conversación.</span>
      ${o.error ? aviso(o.error, "bad") : ""}
    </form>
  </div>`;
  const seccion = (icono: string, titulo: string, dentro: Html) => h`<details class="tarjeta plegable"><summary class="tarjeta-titulo">${ico(icono, 18)} ${titulo}${ico("chevron-down", 14, "chev")}</summary>${dentro}</details>`;
  const cuenta = v.contacto_id && cobra(c)
    ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("receipt-text", 18)} Su cuenta</div>
        ${v.cuenta.saldo > 0
          ? h`<p class="debe">Debe <b class="mono">${v.cuenta.saldo_texto}</b></p><ul class="lista-simple">${v.cuenta.facturas.slice(0, 5).map((f) => h`<li><a href="/facturas/${f.id}">${f.numero}</a> · debe <span class="mono">${f.saldo_texto}</span></li>`)}</ul>`
          : h`<p class="ayuda-texto">No debe nada.</p>`}
        <div class="acciones" style="margin-top:12px">${v.cuenta.saldo > 0 ? h`<a class="btn btn-primario" href="/conversaciones/${v.id}?pago=1">${ico("banknote", 16)} Registrar un pago</a>` : ""}<a class="btn" href="/facturas/nueva?contacto=${v.contacto_id}">${ico("plus", 16)} Nueva factura</a></div></section>`
    : "";
  const lado = h`<aside class="chat3-cliente" aria-label="El cliente">
    <button type="button" class="btn solo-angosto" data-ver-cliente>${ico("chevron-left", 16)} Volver al chat</button>
    ${o.pago ? formPago(c, v, o.pago) : ""}
    <section class="tarjeta"><div class="tarjeta-titulo">${ico("user", 18)} ${v.contacto?.nombre ?? v.nombre ?? "Cliente"}</div>
      ${v.contacto ? h`<dl class="datos una">
        ${v.contacto.celular ? h`<div><dt>Celular</dt><dd class="mono">${v.contacto.celular}</dd></div>` : ""}${v.contacto.correo ? h`<div><dt>Correo</dt><dd>${v.contacto.correo}</dd></div>` : ""}</dl>
        <div class="acciones" style="margin:10px 0"><a class="btn" href="/contactos/${v.contacto.id}">${ico("user", 16)} Ver ficha</a></div>
        ${interruptorSinBot(`/conversaciones/${v.id}/sin-bot`, v.exencion)}` : h`<p class="ayuda-texto">${v.externo}</p>`}
    </section>
    ${cuenta}
    ${v.contacto_id
      ? seccion("send", "Mandar un documento", h`${docs.length
            ? h`<form method="post" action="/conversaciones/${v.id}/documento" class="form una">
                <div class="campo ancho"><label for="f-doc">Cotización o factura</label><select id="f-doc" name="doc">${docs.map((d) => h`<option value="${d.tipo}:${d.id}">${d.tipo === "ven" ? "Cotización" : "Factura"} ${d.numero} · ${formatoDinero(d.total)}</option>`)}</select></div>
                ${campo({ nombre: "mensaje", etiqueta: "Mensaje (opcional)", ancho: true })}
                <div class="ancho"><button class="btn">${ico("send", 16)} Mandar por el chat</button></div></form>`
            : h`<p class="ayuda-texto">Este cliente no tiene cotizaciones abiertas ni facturas emitidas.</p>`}
          <a class="btn" style="margin-top:12px" href="/ventas/nueva?contacto=${v.contacto_id}">${ico("plus", 16)} Nueva cotización</a>`)
      : ""}
    ${manda(c) && personas.length
      ? seccion("users", "Asignar", h`<form method="post" action="/conversaciones/${v.id}/asignar" class="form una">${selector({ nombre: "usuario_id", etiqueta: "¿Quién la atiende?", opciones: personas.map((p) => [p.id, p.nombre] as [string, string]), valor: v.asignada_a, ancho: true })}
          <div class="ancho"><button class="btn">${ico("check", 16)} Asignar</button></div></form>`)
      : ""}
    ${seccion("handshake", `Oportunidades${v.oportunidades.length ? ` (${v.oportunidades.length})` : ""}`, h`${v.oportunidades.length ? h`<ul class="lista-simple">${v.oportunidades.map((p) => h`<li><a href="/oportunidades/${p.id}">${p.titulo}</a> · ${NOMBRE_ETAPA[p.etapa]}${p.valor ? ` · ${formatoDinero(p.valor)}` : ""}</li>`)}</ul>` : h`<p class="ayuda-texto">Ninguna abierta.</p>`}
      ${v.contacto_id ? h`<form method="post" action="/oportunidades/nueva" class="form una" style="margin-top:12px"><input type="hidden" name="contacto_id" value="${v.contacto_id}"><input type="hidden" name="conversacion_id" value="${v.id}"><input type="hidden" name="volver" value="/conversaciones/${v.id}">
        ${campo({ nombre: "titulo", etiqueta: "Nueva oportunidad", placeholder: "p. ej. Plan mensual de redes", ancho: true, requerido: true })}${campo({ nombre: "valor", etiqueta: "Valor estimado ($)", inputmode: "decimal", ancho: true })}
        <div class="ancho"><button class="btn">${ico("plus", 16)} Abrir oportunidad</button></div></form>` : ""}`)}
  </aside>`;
  return h`<div class="chat3 abierta ${o.pago ? "con-cliente" : ""}">${lista}${centro}${lado}</div>`;
}

async function verConv(c: C, cid: string): Promise<VistaConversacion | null> {
  return datosDe<VistaConversacion>(await correrAccion(c, "conversaciones.ver", { id: cid }));
}

function paginaConv(c: C, v: VistaConversacion, cuerpo: Html, status = 200): Response {
  const nombre = v.contacto?.nombre ?? v.nombre ?? v.externo;
  return html(c, pagina(c.get("marco"), { titulo: nombre, activo: "crm", ruta: "/conversaciones", lleno: true, migas: [{ etiqueta: "Chats", ruta: "/conversaciones" }, { etiqueta: nombre }], cuerpo }), status);
}

/** Solo el chat y lo que lo rodea, sin recargar la página (ni perder el borrador). */
async function soloChat(c: C, cid: string, mensaje?: { texto: string; tono: "ok" | "bad" }): Promise<Response> {
  const v = await verConv(c, cid);
  if (!v) return c.notFound();
  if (mensaje) c.header("X-Aviso", encodeURIComponent(`${mensaje.tono}|${mensaje.texto}`));
  return html(c, h`${chatVivo(c, v)}${cabezaConv(c, v, true)}`);
}

// En vivo: solo el chat (y la cabecera, fuera de banda) cuando algo cambió.
conversaciones.get("/conversaciones/:id/vivo", async (c) => {
  const v = await verConv(c, c.req.param("id"));
  if (!v) return c.notFound();
  if (c.req.query("f") === firmaChat(v)) return c.body(null, 204);
  return html(c, h`${chatVivo(c, v)}${cabezaConv(c, v, true)}${(c.req.query("q") ?? "") === preguntasDe(v) ? "" : cajaEnsenar(c, v, { oob: true })}`);
});

/** Lo que mandó el cliente: solo para quien puede ver ESA conversación. Con trozos (Range), que es lo que pide el iPhone para sonar un audio. */
conversaciones.get("/conversaciones/:id/archivo/:aid{arc_[a-z0-9]+}", async (c) => {
  const cid = c.req.param("id");
  if (!["vendedor", "gerencia", "administrador"].includes(rol(c))) return c.notFound();
  await verConversacion(c.get("ctx"), cid);
  const db = c.get("db");
  const [m, a] = await Promise.all([todos(db, "SELECT 1 FROM mensajes WHERE conversacion_id = ? AND archivo_id = ? LIMIT 1", cid, c.req.param("aid")), verArchivo(db, c.req.param("aid"))]);
  if (!m.length || !a) return c.notFound();
  const pedido = /^bytes=(\d+)-(\d*)$/.exec(c.req.header("range") ?? "");
  const desde = pedido ? Number(pedido[1]) : 0;
  const hasta = pedido ? Math.min(pedido[2] ? Number(pedido[2]) : a.tamano - 1, a.tamano - 1) : a.tamano - 1;
  if (pedido && (desde >= a.tamano || hasta < desde)) return new Response(null, { status: 416, headers: { "content-range": `bytes */${a.tamano}` } });
  const obj = await c.get("r2").get(a.clave_r2, pedido ? { range: { offset: desde, length: hasta - desde + 1 } } : {});
  if (!obj) return c.notFound();
  const enPantalla = /^(image|audio|video)\//.test(a.tipo_mime);
  return new Response(obj.body, {
    status: pedido ? 206 : 200,
    headers: {
      "content-type": a.tipo_mime,
      "content-length": String(hasta - desde + 1),
      "accept-ranges": "bytes",
      ...(pedido ? { "content-range": `bytes ${desde}-${hasta}/${a.tamano}` } : {}),
      "content-disposition": `${enPantalla ? "inline" : "attachment"}; filename="${a.nombre.replace(/[^\w.\- ]+/g, "_")}"`,
      "cache-control": "private, max-age=86400",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
    },
  });
});

conversaciones.get("/conversaciones/:id", async (c) => {
  const v = await verConv(c, c.req.param("id"));
  if (!v) return c.notFound();
  const pago = c.req.query("pago");
  // Lo que se escribió en la notificación y no salió (public/sw.js): vuelve al redactor.
  const borrador = c.req.query("borrador")?.slice(0, 1000);
  return paginaConv(c, v, await fichaConversacion(c, v, { ...(pago && cobra(c) ? { pago: { archivo: pago } } : {}), ...(borrador ? { borrador } : {}) }));
});

conversaciones.post("/conversaciones/:id/responder", async (c) => {
  const cid = c.req.param("id");
  const b = await formulario(c);
  const texto = txt(b, "texto") ?? "";
  const r = await correrAccion(c, "conversaciones.responder", { id: cid, texto });
  if (pideSoloChat(c)) {
    // «conflicto»: quedó en la conversación marcado «no salió» (o ya se había mandado); se ve en el chat.
    if (r.ok || r.codigo === "conflicto") return soloChat(c, cid, r.ok ? undefined : { texto: r.mensaje, tono: "bad" });
    return c.text(r.mensaje, 422);
  }
  if (r.ok) return ir(c, `/conversaciones/${cid}`);
  const v = await verConv(c, cid);
  if (!v) return c.notFound();
  return paginaConv(c, v, await fichaConversacion(c, v, { error: r.mensaje, ...(r.codigo === "conflicto" ? {} : { borrador: texto }) }), 422);
});

const sencillas: [string, string, string][] = [
  ["tomar", "conversaciones.tomar", "Ahora contesta usted. El bot no escribe aquí."],
  ["devolver", "conversaciones.devolver_al_bot", "La conversación vuelve al bot."],
  ["cerrar", "conversaciones.cerrar", "Conversación cerrada."],
];
for (const [ruta, accionId, ok] of sencillas) {
  conversaciones.post(`/conversaciones/:id/${ruta}`, async (c) => {
    const cid = c.req.param("id")!;
    const r = await correrAccion(c, accionId, { id: cid });
    if (pideSoloChat(c)) return soloChat(c, cid, { texto: r.ok ? ok : r.mensaje, tono: r.ok ? "ok" : "bad" });
    avisar(c, r.ok ? ok : r.mensaje, r.ok ? "ok" : "bad");
    return ir(c, ruta === "cerrar" && r.ok ? "/conversaciones" : `/conversaciones/${cid}`);
  });
}

conversaciones.post("/conversaciones/:id/pago", async (c) => {
  const cid = c.req.param("id");
  exigirModulo(c.get("marco").empresa, "facturacion");
  const b = await formulario(c);
  const v = await verConv(c, cid);
  if (!v) return c.notFound();
  const valores = Object.fromEntries(["factura_id", "monto", "metodo", "referencia", "fecha"].map((k) => [k, txt(b, k) ?? ""]));
  // El comprobante solo puede ser uno de ESTA conversación, y la factura, de ESTE cliente.
  const archivo = v.mensajes.find((m) => m.archivo_id && m.archivo_id === txt(b, "archivo_id"))?.archivo_id ?? undefined;
  const otra = async (error: string) => paginaConv(c, v, await fichaConversacion(c, v, { pago: { ...(archivo ? { archivo } : {}), valores, error } }), 422);
  if (!v.cuenta.facturas.some((f) => f.id === valores.factura_id)) return otra("Escoja una factura de este cliente.");
  const r = await correrAccion(c, "cobros.registrar", { factura_id: valores.factura_id, monto: valores.monto, metodo: valores.metodo, ...(valores.referencia ? { referencia: valores.referencia } : {}), ...(valores.fecha ? { fecha: valores.fecha } : {}), ...(archivo ? { archivo_id: archivo } : {}), solo_proponer: true });
  if (!r.ok) return otra(r.mensaje);
  avisar(c, "Pago anotado. Queda por confirmar en Pagos recibidos: baja la deuda cuando alguien vea el dinero.");
  return ir(c, `/conversaciones/${cid}`);
});

conversaciones.post("/conversaciones/:id/ensenar", async (c) => {
  const cid = c.req.param("id");
  const b = await formulario(c);
  const respuesta = txt(b, "respuesta") ?? "";
  const r = await correrAccion(c, "preguntas.ensenar", { id: txt(b, "pregunta_id") ?? "", respuesta });
  if (!r.ok) {
    const v = await verConv(c, cid);
    if (!v) return c.notFound();
    return paginaConv(c, v, await fichaConversacion(c, v, { ensenar: { respuesta, error: r.mensaje } }), 422);
  }
  const m = marcado(b, "mandar") ? await correrAccion(c, "conversaciones.responder", { id: cid, texto: respuesta }) : null;
  avisar(c, m && !m.ok ? `El bot ya lo sabe, pero al cliente no le llegó: ${m.mensaje}` : m ? "El bot ya lo sabe, y al cliente se le mandó." : "El bot ya lo sabe.", m && !m.ok ? "bad" : "ok");
  return ir(c, `/conversaciones/${cid}`);
});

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

