import { Hono } from "hono";
import type { App, C } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, marcado, textoError, txt } from "./comun";
import { h, ico, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, campo, interruptor, selector, masOpciones } from "../ui/componentes";
import { uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { type AjustesVenta, type Franja, OBJETIVOS, SEGUIMIENTO_POR_DEFECTO } from "../bot/venta";
import { ajustesBot } from "../bot/motor";
import { moduloEncendido } from "../nucleo/empresa";

/** Mi bot: qué ha logrado, cómo habla, qué puede hacer solo y qué no. */
export const bot = new Hono<App>();

bot.use("/bot", mandan);
bot.use("/bot/*", mandan);
async function mandan(c: C, next: () => Promise<void>): Promise<void> {
  if (!["gerencia", "administrador"].includes(c.get("marco").usuario.rol)) throw new ErrorUsuario("Su rol no permite ver esta pantalla.", "prohibido");
  await next();
}

type Vista = AjustesVenta & { falta: string[] };
interface Resultados { dias: number; atendidas: number; resueltas_solo: number; pasadas_a_persona: number; cotizaciones: number; cotizado_texto: string; aceptadas: number; facturado_texto: string; cobrado_texto: string; costo_ia_usd: number }

const contador = (icono: string, que: string, n: string | number, pie = ""): Html =>
  h`<div class="contador"><span class="que">${ico(icono, 16)} ${que}</span><span class="num">${n}</span>${pie ? h`<span class="ayuda-texto">${pie}</span>` : ""}</div>`;

function dia(nombre: string, etiqueta: string, f: Franja | null): Html {
  return h`<div class="campo"><label for="f-${nombre}_desde">${etiqueta}</label>
    <div style="display:flex;gap:8px;align-items:center"><input id="f-${nombre}_desde" name="${nombre}_desde" type="time" value="${f?.desde ?? ""}"><span>a</span><input name="${nombre}_hasta" type="time" value="${f?.hasta ?? ""}" aria-label="${etiqueta}: hora de cierre"></div></div>`;
}

async function pantalla(c: C): Promise<Response> {
  const marco = c.get("marco");
  const e = marco.empresa;
  const dias = [7, 30, 90].includes(Number(c.req.query("dias"))) ? Number(c.req.query("dias")) : 30;
  const [ra, rr] = await Promise.all([correrAccion(c, "bot.venta_ver", {}), correrAccion(c, "bot.resultados", { dias })]);
  const a = datosDe<Vista>(ra);
  const r = datosDe<Resultados>(rr);
  if (!a || !r) throw new ErrorUsuario(textoError(a ? rr : ra) || "No se pudo abrir.", "invalido");
  const ab = ajustesBot(e);
  const trato = ab.trato;
  const n = (await uno<Record<string, number>>(c.get("db"), `SELECT (SELECT COUNT(*) FROM fichas WHERE estado = 'publicada') AS fichas, (SELECT COUNT(*) FROM fichas WHERE estado = 'borrador') AS borradores,
    (SELECT COUNT(*) FROM preguntas_sin_respuesta WHERE estado = 'pendiente') AS preguntas, (SELECT COUNT(*) FROM canales WHERE activo = 1 AND modo = 'real') AS canales`))!;
  const cuantos = (x: number, uno_: string, varios: string) => `${x} ${x === 1 ? uno_ : varios}`;
  // ruta, icono, título, estado y si pide atención. Todo lo del bot sale desde aquí.
  const enlaces: [string, string, string, string, boolean, boolean?][] = [
    ...(moduloEncendido(e, "conocimiento") ? [
      ["/conocimiento", "book-open", "Lo que sabe", n.fichas ? cuantos(n.fichas, "ficha publicada", "fichas publicadas") : "Todavía no sabe nada de su negocio", !n.fichas],
      ...(n.borradores ? [["/bot/ensenar/revisar", "file-text", "Por revisar", cuantos(n.borradores, "ficha en borrador", "fichas en borrador"), true]] : []),
      ["/conocimiento/preguntas", "circle-help", "Lo que no supo contestar", n.preguntas ? cuantos(n.preguntas, "pregunta espera", "preguntas esperan") : "Nada pendiente", n.preguntas! > 0],
      ["/conocimiento/reglas", "shield-check", "Lo que nunca debe decir", "Sus reglas", false, true],
      ["/conocimiento/banco", "list-checks", "Pruebas guardadas", "Preguntas con la respuesta que espera", false, true],
      ["/conocimiento/revision", "history", "Revisión de chats", "Dónde contestó mal y por qué", false, true],
    ] as [string, string, string, string, boolean, boolean?][] : []),
    ["/ajustes/conexiones", "smartphone", "Dónde contesta", n.canales ? cuantos(n.canales, "canal conectado", "canales conectados") : "Ningún canal conectado", !n.canales],
    ["/ajustes/conexiones#cerebro", "key-round", "Su inteligencia", ab.proveedor === "anthropic" ? "IA encendida" : "Sin IA: solo respuestas de ejemplo", ab.proveedor !== "anthropic"],
  ];
  const conDinero = moduloEncendido(e, "facturacion");
  const conVentas = moduloEncendido(e, "ventas");
  const permisos: [string, boolean, string, string][] = [
    ...(conVentas ? [["cotizar", a.cotizar, "Armar y mandar cotizaciones", "Con los precios del catálogo. El bot nunca escribe un precio por su cuenta."] as [string, boolean, string, string]] : []),
    ...(conDinero || conVentas ? [["documentos", a.documentos, "Mandarle al cliente su cotización o su factura", "Solo los documentos de ese mismo cliente."] as [string, boolean, string, string]] : []),
    ...(conDinero ? [["datos_pago", a.datos_pago, "Decir cómo pagar", "Lo que usted escribió en Ajustes › Facturación, tal cual. El pago siempre lo confirma una persona."] as [string, boolean, string, string]] : []),
    ["guardar_datos", a.guardar_datos, "Guardar los datos del cliente", "Nombre, correo, dirección y qué necesita. Solo llena lo que está vacío."],
    ["entender_audios", a.entender_audios, "Entender notas de voz", "Las escribe en el chat y contesta. Si no se oye bien, pasa a una persona."],
    ["entender_fotos", a.entender_fotos, "Entender fotos y PDF", conDinero ? "Si es un comprobante, deja el cobro listo para que una persona lo confirme." : "Hace falta la IA encendida."],
  ];
  const cuerpo = h`<div class="pila-pag" data-avz-zona>
    ${a.falta.map((t) => aviso(t, "warn"))}
    <section class="tarjeta" aria-labelledby="t-res"><div class="tarjeta-titulo" id="t-res">${ico("chart-column", 18)} Lo que ha hecho
        <span style="margin-left:auto;display:flex;gap:6px;flex-wrap:wrap">${[7, 30, 90].map((d) => h`<a class="btn ${d === dias ? "btn-primario" : ""}" href="/bot?dias=${d}" ${d === dias ? h`aria-current="true"` : ""}>${d} días</a>`)}</span></div>
      <div class="contadores">
        ${contador("messages-square", "Chats que atendió", r.atendidas, `${r.resueltas_solo} sin ayuda de nadie`)}
        ${conVentas ? contador("file-text", "Cotizaciones", r.cotizaciones, `${r.cotizado_texto} · ${r.aceptadas} aceptadas`) : ""}
        ${conDinero ? contador("receipt-text", "Vendido", r.facturado_texto, `${r.cobrado_texto} ya cobrado`) : ""}
        ${contador("sparkles", "Costo de la IA", `$${r.costo_ia_usd.toFixed(2)}`, `en ${r.dias} días`)}
      </div>
      <div class="acciones" style="margin-top:12px"><a class="btn btn-primario" href="/conversaciones/probar">${ico("bot", 16)} Probar el bot</a><a class="btn" href="/bot/ensenar">${ico("sparkles", 16)} Enseñarle</a></div>
    </section>
    <section class="tarjeta" aria-labelledby="t-todo"><div class="tarjeta-titulo" id="t-todo">${ico("layout-grid", 18)} Todo lo del bot</div>
      <nav class="enlaces-bot" aria-label="Todo lo del bot">${enlaces.map(([ruta, icono, t, d, ojo, avz]) => h`<a class="ficha-mini ${avz ? "avz" : ""}" href="${ruta}" style="flex-direction:row;align-items:center;gap:12px;text-decoration:none;color:inherit;min-height:44px">${ico(icono, 20)}<span><b>${t}</b><br><span class="ayuda-texto" style="font-size:12px;${ojo ? "color:var(--warn)" : ""}">${d}</span></span></a>`)}</nav></section>
    <section class="tarjeta" aria-labelledby="t-habla"><div class="tarjeta-titulo" id="t-habla">${ico("messages-square", 18)} Cómo habla y qué busca</div>
      <form method="post" action="/bot/habla" class="form">
        ${selector({ nombre: "objetivo", etiqueta: "Su meta en cada chat", opciones: OBJETIVOS.map(([v, t]) => [v, t] as [string, string]), valor: a.objetivo, ancho: true })}
        ${selector({ nombre: "trato", etiqueta: "Le habla al cliente de", opciones: [["usted", "Usted"], ["tu", "Tú"]], valor: trato })}
        ${campo({ avz: true, nombre: "nombre", etiqueta: "Su nombre", valor: a.nombre, placeholder: "p. ej. Sofía", ayuda: "Opcional. Si le preguntan si es una persona, siempre dice que es el asistente virtual." })}
        ${campo({ avz: true, nombre: "personalidad", etiqueta: "Su forma de ser", tipo: "textarea", valor: a.personalidad, ancho: true, placeholder: "p. ej. Cercano y paciente. Explica sin palabras técnicas. No usa emojis.", ayuda: "En sus palabras. Sin precios." })}
        ${campo({ nombre: "descripcion", etiqueta: "Su negocio en una o dos frases", tipo: "textarea", valor: ab.descripcion, ancho: true, placeholder: "Qué hace y para quién. Sin precios." })}
        ${campo({ avz: true, nombre: "saludo", etiqueta: "Cómo saluda a un cliente nuevo", valor: ab.saludo, ancho: true, placeholder: "Vacío: se presenta y pregunta en qué puede ayudar." })}
        ${campo({ avz: true, nombre: "preguntas", etiqueta: "Qué debe averiguar antes de recomendar", tipo: "textarea", valor: a.preguntas.join("\n"), ancho: true, placeholder: "¿Para qué lo necesita?\n¿Para cuándo?", ayuda: "Una pregunta por línea, hasta seis. Las hace de a una, y la respuesta queda en la ficha del cliente." })}
        <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button>${masOpciones("Más opciones", "nombre, forma de ser, saludo y preguntas")}</div>
      </form>
    </section>
    <section class="tarjeta" aria-labelledby="t-puede"><div class="tarjeta-titulo" id="t-puede">${ico("list-checks", 18)} Qué puede hacer solo</div>
      <form method="post" action="/bot/permisos" class="form">
        ${permisos.map(([n, v, t, d]) => h`<div class="ancho">${interruptor({ nombre: n, marcado: v, etiqueta: t })}<p class="ayuda-texto">${d}</p></div>`)}
        <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
      </form>
    </section>
    <div class="solo-facil">${masOpciones("Ver todo lo del bot", "rebajas, horario y seguimiento")}</div>
    <section class="tarjeta avz" id="rebajas" aria-labelledby="t-reb"><div class="tarjeta-titulo" id="t-reb">${ico("percent", 18)} Rebajas</div>
      <p class="ayuda-texto">Apagado, el bot da el precio del catálogo y no ofrece ni insinúa ninguna rebaja, aunque se la pidan. Solo usted decide encenderlo.</p>
      <form method="post" action="/bot/negociacion" class="form">
        <div class="ancho">${interruptor({ nombre: "activa", marcado: a.negociacion.activa, etiqueta: "Dejar que el bot dé rebajas" })}</div>
        ${campo({ nombre: "tope", etiqueta: "Hasta cuánto (%)", tipo: "number", valor: a.negociacion.tope || "", inputmode: "decimal", extra: 'min="0" max="90" step="0.5"' })}
        ${campo({ nombre: "condiciones", etiqueta: "En qué casos", tipo: "textarea", valor: a.negociacion.condiciones, ancho: true, placeholder: "p. ej. Solo si compra tres o más, o si paga de contado." })}
        <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
      </form>
    </section>
    <section class="tarjeta avz" aria-labelledby="t-hora"><div class="tarjeta-titulo" id="t-hora">${ico("clock", 18)} Horario de su equipo</div>
      <p class="ayuda-texto">El bot contesta a toda hora. Con esto, cuando pasa a alguien a una persona fuera de horario, le dice cuándo le escriben en vez de «en breve».</p>
      <form method="post" action="/bot/horario" class="form">
        <div class="ancho">${interruptor({ nombre: "activo", marcado: a.horario.activo, etiqueta: "Usar este horario" })}</div>
        ${dia("semana", "Lunes a viernes", a.horario.semana)}${dia("sabado", "Sábado (vacío: cerrado)", a.horario.sabado)}${dia("domingo", "Domingo (vacío: cerrado)", a.horario.domingo)}
        ${campo({ nombre: "mensaje", etiqueta: "Algo más que decir fuera de horario", valor: a.horario.mensaje, ancho: true, placeholder: "Opcional" })}
        <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
      </form>
    </section>
    <section class="tarjeta avz" id="seguimiento" aria-labelledby="t-seg"><div class="tarjeta-titulo" id="t-seg">${ico("history", 18)} Escribirle a quien no respondió</div>
      <p class="ayuda-texto">Solo a quien mostró interés, de 8 a. m. a 6 p. m. Nunca a quien ya compró ni a quien atiende una persona. En la API oficial, Instagram y Facebook, solo dentro de las 24 horas que permite Meta.</p>
      <form method="post" action="/bot/seguimiento" class="form">
        <div class="ancho">${interruptor({ nombre: "activo", marcado: a.seguimiento.activo, etiqueta: "Dar seguimiento" })}</div>
        ${campo({ nombre: "primero_horas", etiqueta: "A las cuántas horas", tipo: "number", valor: a.seguimiento.primero_horas, inputmode: "numeric", extra: 'min="2" max="168"' })}
        ${campo({ nombre: "segundo_horas", etiqueta: "Un segundo mensaje, horas después", tipo: "number", valor: a.seguimiento.segundo_horas, inputmode: "numeric", extra: 'min="0" max="336"', ayuda: "0: un solo mensaje." })}
        ${campo({ nombre: "mensaje", etiqueta: "Qué le dice", tipo: "textarea", valor: a.seguimiento.mensaje, ancho: true, placeholder: SEGUIMIENTO_POR_DEFECTO[trato], ayuda: "{nombre} se cambia por el nombre del cliente. Vacío: el texto de siempre." })}
        <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
      </form>
    </section></div>`;
  return html(c, pagina(marco, { titulo: "Mi bot", activo: "crm", ruta: "/bot", migas: [{ etiqueta: "Chats", ruta: "/conversaciones" }, { etiqueta: "Mi bot" }], cuerpo }));
}

bot.get("/bot", (c) => pantalla(c));

async function guardar(c: C, accion: string, args: Record<string, unknown>, ancla = ""): Promise<Response> {
  const r = await correrAccion(c, accion, args);
  avisar(c, r.ok ? "Guardado." : textoError(r), r.ok ? "ok" : "bad");
  return ir(c, `/bot${ancla}`);
}

bot.post("/bot/habla", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "bot.presentar", { trato: txt(b, "trato"), descripcion: txt(b, "descripcion") ?? "", saludo: txt(b, "saludo") ?? "" });
  if (!r.ok) { avisar(c, textoError(r), "bad"); return ir(c, "/bot"); }
  return guardar(c, "bot.venta_ajustar", { objetivo: txt(b, "objetivo"), nombre: txt(b, "nombre") ?? "", personalidad: txt(b, "personalidad") ?? "", preguntas: (txt(b, "preguntas") ?? "").split("\n").map((x) => x.trim()).filter(Boolean) });
});

bot.post("/bot/permisos", async (c) => {
  const b = await formulario(c);
  const e = c.get("marco").empresa;
  const [v, f] = [moduloEncendido(e, "ventas"), moduloEncendido(e, "facturacion")];
  // Solo lo que la pantalla enseña: un permiso escondido no se apaga sin querer.
  const cuales = [...(v ? ["cotizar"] : []), ...(v || f ? ["documentos"] : []), ...(f ? ["datos_pago"] : []), "guardar_datos", "entender_audios", "entender_fotos"];
  return guardar(c, "bot.venta_ajustar", Object.fromEntries(cuales.map((k) => [k, marcado(b, k)])));
});

bot.post("/bot/negociacion", async (c) => {
  const b = await formulario(c);
  return guardar(c, "bot.negociacion", { activa: marcado(b, "activa"), tope: Number(txt(b, "tope") ?? 0) || 0, condiciones: txt(b, "condiciones") ?? "" }, "#rebajas");
});

bot.post("/bot/horario", async (c) => {
  const b = await formulario(c);
  const f = (d: string) => (txt(b, `${d}_desde`) && txt(b, `${d}_hasta`) ? { desde: txt(b, `${d}_desde`), hasta: txt(b, `${d}_hasta`) } : null);
  return guardar(c, "bot.venta_ajustar", { horario: { activo: marcado(b, "activo"), semana: f("semana"), sabado: f("sabado"), domingo: f("domingo"), mensaje: txt(b, "mensaje") ?? "" } });
});

bot.post("/bot/seguimiento", async (c) => {
  const b = await formulario(c);
  return guardar(c, "bot.venta_ajustar", { seguimiento: { activo: marcado(b, "activo"), primero_horas: Number(txt(b, "primero_horas") ?? 20), segundo_horas: Number(txt(b, "segundo_horas") ?? 0), mensaje: txt(b, "mensaje") ?? "" } }, "#seguimiento");
});
