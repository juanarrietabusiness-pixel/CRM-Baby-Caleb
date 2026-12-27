import { Hono } from "hono";
import type { App, C } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, marcado, textoError, txt } from "./comun";
import { h, ico, raw, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, campo, casilla, cuando, insignia, selector, vacio } from "../ui/componentes";
import { ErrorUsuario } from "../nucleo/errores";
import type { ClienteSistema, EstadoCanal } from "../acciones/plataforma";
import type { PedidoCliente, Plan } from "../acciones/alquiler";
import type { AjustesAlquiler, Alta } from "../plataforma/alquiler";
import type { Novedad, Plantilla, UsoNegocio } from "../plataforma/agencia";

/** «Mis clientes del sistema»: solo en la empresa que lo alquila, y solo el estado de cada negocio. */
export const plataforma = new Hono<App>();

for (const ruta of ["/mis-clientes", "/mis-clientes/*"]) {
  plataforma.use(ruta, async (c, next) => {
    const m = c.get("marco");
    if (!m.plataforma) return c.notFound();
    if (m.usuario.rol !== "administrador") throw new ErrorUsuario("Su rol no permite ver esta pantalla.", "prohibido");
    await next();
  });
}

type Cobro = AjustesAlquiler & { github_conectado: boolean; ia_conectada: boolean };
type ModuloPlan = { id: string; nombre: string };
const plantillasYModulos = async (c: C) => datosDe<{ plantillas: Plantilla[]; modulos: ModuloPlan[] }>(await correrAccion(c, "plataforma.plantillas", {})) ?? { plantillas: [], modulos: [] };
/** Las casillas de los módulos: las marcadas son las que trae. */
const casillasModulos = (modulos: ModuloPlan[], marcados: string[] | null, pre: string): Html =>
  h`<fieldset class="ancho" style="border:0;padding:0"><legend class="ayuda-texto">Módulos que trae</legend><div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,180px),1fr));gap:2px 12px">${modulos.map((m) =>
    h`<label class="check" for="${pre}-${m.id}"><input type="checkbox" id="${pre}-${m.id}" name="modulos" value="${m.id}"${!marcados || marcados.includes(m.id) ? raw(" checked") : ""}> <span>${m.nombre}</span></label>`)}</div></fieldset>`;
const todosLos = (b: Record<string, unknown>, nombre: string): string[] => { const v = b[nombre]; return (Array.isArray(v) ? v : v ? [v] : []).map(String); };
type Persona = { id: string; nombre: string };
const contactosDe = async (c: C) => datosDe<{ filas: Persona[] }>(await correrAccion(c, "contactos.buscar", { filtro: "clientes", por_pagina: 100 }))?.filas ?? [];
const planesYCobro = async (c: C) => datosDe<{ planes: Plan[]; cobro: Cobro }>(await correrAccion(c, "plataforma.planes", {}))!;
const marcoDe = (c: C, titulo: string, ruta: string, cuerpo: Html) =>
  html(c, pagina(c.get("marco"), { titulo, activo: "plataforma", ruta, migas: ruta === "/mis-clientes" ? [{ etiqueta: "Inicio", ruta: "/" }, { etiqueta: titulo }] : [{ etiqueta: "Mis clientes del sistema", ruta: "/mis-clientes" }, { etiqueta: titulo }], cuerpo }));
const opciones = (nada: string, xs: { id: string; nombre: string }[]): [string, string][] => [["", nada], ...xs.map((x) => [x.id, x.nombre] as [string, string])];
const comoOpcion = (p: Plan) => ({ id: p.articulo_id, nombre: `${p.nombre} · ${p.precio_texto}` });

const WHATSAPP: Record<EstadoCanal, [string, "ok" | "bad" | "warn" | "dim"]> = {
  conectado: ["Conectado", "ok"],
  caido: ["Se cayó", "bad"],
  apagado: ["Apagado", "warn"],
  sin_conectar: ["Sin conectar", "dim"],
};

const entro = (x: ClienteSistema) => (x.dias_sin_entrar === null ? "Nunca" : x.dias_sin_entrar === 0 ? "Hoy" : x.dias_sin_entrar === 1 ? "Ayer" : `Hace ${x.dias_sin_entrar} días`);

function tarjeta(x: ClienteSistema, contactos: Persona[], planes: Plan[]): Html {
  const [wa, tono] = WHATSAPP[x.whatsapp];
  const dato = (t: string, v: Html | string) => h`<div><dt>${t}</dt><dd>${v}</dd></div>`;
  const pausado = x.servicio === "suspendido";
  return h`<article class="tarjeta negocio ${x.avisos.length ? "atender" : ""}">
    <div class="negocio-cabeza"><h2>${x.nombre}</h2>${!x.contesta ? insignia("No contesta", "bad") : pausado ? insignia("En pausa", "bad") : x.propia ? insignia("De prueba", "dim") : !x.instalada ? insignia("Sin cuenta", "warn") : x.avisos.length ? insignia("Atender", "warn") : insignia("Todo bien", "ok")}</div>
    ${x.avisos.length ? h`<ul class="negocio-avisos">${x.avisos.map((a) => h`<li>${ico("triangle-alert", 14)} ${a}</li>`)}</ul>` : ""}
    <dl class="datos">
      ${dato("Plan", x.plan ? h`${x.plan.nombre} <span class="apagado">${x.plan.precio_texto}</span>` : "—")}
      ${dato("Le debe", x.cobro ? (x.cobro.debe ? h`<b class="${x.cobro.vencido ? "rojo" : ""}">${x.cobro.debe_texto}</b>` : "Nada") : "—")}
      ${dato("Entró", entro(x))}
      ${dato("WhatsApp", insignia(wa, tono))}
      ${dato("Respaldo", x.respaldo_en ? h`${cuando(x.respaldo_en)}${x.respaldo_bien ? "" : h` ${insignia("Falló", "bad")}`}` : "—")}
    </dl>
    <div class="acciones">
      ${!x.instalada && x.contesta ? h`<form method="post" action="/mis-clientes/${x.slug}/enlace"><button class="btn btn-primario">${ico("send", 16)} Enlace para su cuenta</button></form>` : ""}
      ${pausado ? h`<form method="post" action="/mis-clientes/${x.slug}/reactivar"><button class="btn btn-primario">${ico("circle-check", 16)} Reactivar</button></form>` : ""}
      ${x.cobro ? h`<a class="btn" href="/facturas/nueva?contacto=${x.cobro.contacto_id}">${ico("plus", 16)} Facturarle</a><a class="btn" href="/contactos/${x.cobro.contacto_id}">Ver ${x.cobro.cliente}</a>` : ""}
      ${x.contesta ? h`<a class="btn" href="/mis-clientes/negocio/${x.slug}">${ico("chart-column", 16)} Uso, fallas y entrar</a>` : ""}
      ${x.direccion ? h`<a class="btn" href="${x.direccion}" target="_blank" rel="noopener" hx-boost="false">${ico("external-link", 16)} Su página de entrada</a>` : ""}
    </div>
    <details><summary class="ayuda-texto" style="cursor:pointer;min-height:44px;display:flex;align-items:center;gap:6px">Plan, quién paga y pausa ${ico("chevron-down", 14)}</summary>
      <form method="post" action="/mis-clientes/${x.slug}/cobro" class="form">
        ${selector({ nombre: "contacto_id", etiqueta: "Quién paga", opciones: opciones("Nadie todavía", contactos), valor: x.cobro?.contacto_id ?? "" })}
        ${planes.length ? selector({ nombre: "articulo_id", etiqueta: "Plan", opciones: [["", x.plan ? `Dejar ${x.plan.nombre}` : "Sin plan"], ...(x.plan ? [["quitar", "Quitarle el plan"] as [string, string]] : []), ...planes.map(comoOpcion).map((p) => [p.id, p.nombre] as [string, string])], valor: "" }) : ""}
        <div class="ancho acciones"><button class="btn btn-primario">Guardar</button>${planes.length ? "" : h`<a class="btn" href="/mis-clientes/planes">Crear un plan</a>`}</div>
      </form>
      ${pausado || !x.instalada ? "" : h`<form method="post" action="/mis-clientes/${x.slug}/pausa" class="form">
        ${campo({ nombre: "motivo", id: `motivo-${x.slug}`, etiqueta: "Mensaje que verá", ancho: true, placeholder: "Opcional" })}
        <div class="ancho acciones"><button data-confirmar="¿Poner en pausa a ${x.nombre}? Podrá ver sus datos, pero no cambiar nada, y su bot deja de contestar." class="btn btn-peligro">Poner en pausa</button></div></form>`}</details>
  </article>`;
}

function bloqueAltas(altas: Alta[]): Html {
  const creando = altas.some((a) => a.estado === "creando");
  return h`<div id="altas"${creando ? raw(` hx-get="/mis-clientes/altas" hx-trigger="every 20s [!document.hidden]" hx-swap="outerHTML" hx-headers='{"X-Vivo":"1"}'`) : ""}>${altas.map((a) =>
    a.estado === "creando"
      ? aviso(h`<b>Creando ${a.nombre}.</b> Tarda unos diez minutos; le avisamos al terminar. Puede salir de esta pantalla.`, "info")
      : aviso(h`<b>${a.nombre}:</b> ${a.detalle} ${a.estado === "fallo" ? h`<a href="/mis-clientes/nuevo?de=${a.slug}">Volver a intentar</a>` : ""}`, a.estado === "fallo" ? "bad" : "warn"))}</div>`;
}
const altasDe = async (c: C) => datosDe<{ altas: Alta[] }>(await correrAccion(c, "plataforma.altas", {}))?.altas ?? [];

plataforma.get("/mis-clientes/altas", async (c) => {
  const altas = await altasDe(c);
  // Ya terminó: se recarga la pantalla para que salga el negocio nuevo.
  if (!altas.some((a) => a.estado === "creando")) c.header("HX-Refresh", "true");
  return html(c, bloqueAltas(altas));
});

plataforma.get("/mis-clientes", async (c: C) => {
  const r = await correrAccion(c, "plataforma.clientes", {});
  const d = datosDe<{ total: number; por_atender: number; clientes: ClienteSistema[] }>(r);
  const [contactos, { planes }, altas, ayudas] = await Promise.all([contactosDe(c), planesYCobro(c), altasDe(c), correrAccion(c, "plataforma.soporte", { estado: "abierto" })]);
  const piden = datosDe<{ pedidos: PedidoCliente[] }>(ayudas)?.pedidos.length ?? 0;
  const cuerpo = d
    ? h`<div class="acciones"><a class="btn btn-primario" href="/mis-clientes/nuevo">${ico("plus", 16)} Nuevo negocio</a>
        <a class="btn" href="/mis-clientes/planes">${ico("hand-coins", 16)} Planes y cobro</a>
        <a class="btn" href="/mis-clientes/soporte">${ico("life-buoy", 16)} Piden ayuda${piden ? h` ${insignia(String(piden), "warn")}` : ""}</a>
        <a class="btn" href="/mis-clientes/novedades">${ico("megaphone", 16)} Novedades</a>
        <a class="btn" href="/mis-clientes/plantillas">${ico("layout-template", 16)} Plantillas</a></div>
      ${bloqueAltas(altas)}
      <div class="contadores tres">
        <div class="contador"><span class="que">${ico("building-2", 16)} Negocios</span><span class="num">${d.total}</span></div>
        <div class="contador"><span class="que">${ico("circle-check", 16)} Entraron esta semana</span><span class="num">${d.clientes.filter((x) => !x.propia && x.dias_sin_entrar !== null && x.dias_sin_entrar < 7).length}</span></div>
        <div class="contador"><span class="que">${ico("triangle-alert", 16)} Por atender</span><span class="num">${d.por_atender}</span></div>
      </div>
      ${d.clientes.length ? h`<div class="negocios">${d.clientes.map((x) => tarjeta(x, contactos, planes))}</div>` : vacio("building-2", "Todavía no hay negocios", "Cuando agregue el primero, sale aquí.")}
      <p class="ayuda-texto">${ico("lock", 14)} Aquí solo se ve el estado. Los clientes, los mensajes y el dinero de cada negocio son de cada negocio.</p>`
    : aviso(r.ok ? "" : r.mensaje, "bad");
  return marcoDe(c, "Mis clientes del sistema", "/mis-clientes", cuerpo);
});

/** Después de un botón: el aviso y de vuelta. */
async function vuelve(c: C, r: Awaited<ReturnType<typeof correrAccion>>, bien: string, ruta = "/mis-clientes"): Promise<Response> {
  avisar(c, r.ok ? bien : textoError(r), r.ok ? "ok" : "bad");
  return ir(c, ruta);
}

plataforma.post("/mis-clientes/:slug/cobro", async (c) => {
  const b = await formulario(c);
  const slug = c.req.param("slug"), contacto = txt(b, "contacto_id"), plan = txt(b, "articulo_id");
  if (plan === "quitar") return vuelve(c, await correrAccion(c, "plataforma.poner_plan", { slug }), "Se le quitó el plan.");
  if (plan) return vuelve(c, await correrAccion(c, "plataforma.poner_plan", { slug, articulo_id: plan, ...(contacto ? { contacto_id: contacto } : {}) }), "Plan puesto. Su mensualidad ya queda en Igualas.");
  return vuelve(c, await correrAccion(c, "plataforma.a_quien_cobrar", { slug, ...(contacto ? { contacto_id: contacto } : {}) }), "Guardado.");
});

plataforma.post("/mis-clientes/:slug/pausa", async (c) => {
  const motivo = txt(await formulario(c), "motivo");
  return vuelve(c, await correrAccion(c, "plataforma.pausar", { slug: c.req.param("slug"), ...(motivo ? { motivo } : {}) }), "Quedó en pausa. Ya se le avisó en su panel.");
});

plataforma.post("/mis-clientes/:slug/reactivar", async (c) => vuelve(c, await correrAccion(c, "plataforma.reactivar", { slug: c.req.param("slug") }), "Servicio activo otra vez."));

plataforma.post("/mis-clientes/:slug/enlace", async (c) => {
  const r = await correrAccion(c, "plataforma.enlace_de_cuenta", { slug: c.req.param("slug") });
  const d = datosDe<{ nombre: string; enlace: string }>(r);
  if (!d) return vuelve(c, r, "");
  const mensaje = `Hola. Este es el enlace para crear la cuenta de ${d.nombre} en el sistema. Sirve una sola vez y vence en 72 horas: ${d.enlace}`;
  return marcoDe(c, "Enlace para su cuenta", "/mis-clientes/enlace", h`<section class="tarjeta">
    <div class="tarjeta-titulo">${ico("send", 18)} ${d.nombre}</div>
    <p class="ayuda-texto">Mándeselo solo a quien va a administrar el negocio. Sirve una vez, vence en 72 horas y no se vuelve a mostrar.</p>
    <p class="mono" id="enlace-cuenta" style="overflow-wrap:anywhere">${d.enlace}</p>
    <div class="acciones"><a class="btn btn-primario" href="https://wa.me/?text=${encodeURIComponent(mensaje)}" target="_blank" rel="noopener" hx-boost="false">${ico("messages-square", 16)} Mandar por WhatsApp</a>
      <button type="button" class="btn" data-copiar="#enlace-cuenta">${ico("copy", 16)} Copiar</button><a class="btn" href="/mis-clientes">Listo</a></div></section>`);
});

// ── Nuevo negocio ─────────────────────────────────────────────────────────
plataforma.get("/mis-clientes/nuevo", async (c) => {
  const [contactos, { planes, cobro }, altas, { plantillas }] = await Promise.all([contactosDe(c), planesYCobro(c), altasDe(c), plantillasYModulos(c)]);
  const de = altas.find((a) => a.slug === c.req.query("de"));
  const cuerpo = !cobro.github_conectado
    ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("lock", 18)} Falta un paso, una sola vez</div>
        <p>Para crear negocios desde aquí, el sistema necesita una llave de GitHub.</p>
        <div class="acciones"><a class="btn btn-primario" href="/mis-clientes/planes#github">Poner la llave</a></div></section>`
    : h`<form method="post" action="/mis-clientes/nuevo" class="form tarjeta">
        ${campo({ nombre: "nombre", etiqueta: "Nombre del negocio", requerido: true, valor: de?.nombre })}
        ${campo({ nombre: "slug", etiqueta: "Su dirección", requerido: true, valor: de?.slug, placeholder: "feria-del-lente", ayuda: "En minúsculas, sin espacios ni tildes. Queda como feria-del-lentecrm.juancitoads.com y no se cambia después." })}
        ${selector({ nombre: "plantilla_id", etiqueta: "Con qué nace", opciones: [["", "Sin plantilla (escojo qué vende)"], ...plantillas.map((p) => [p.id, `${p.nombre} · ${p.descripcion}`] as [string, string])], valor: de?.plantilla_id ?? "", ayuda: "La plantilla dice qué vende y qué módulos trae encendidos. Se puede cambiar después." })}
        ${selector({ nombre: "modo", etiqueta: "Qué vende (si no usa plantilla)", opciones: [["ambos", "Productos y servicios"], ["productos", "Solo productos"], ["servicios", "Solo servicios"]], valor: de?.modo ?? "ambos" })}
        ${selector({ nombre: "contacto_id", etiqueta: "Quién paga", opciones: opciones("Lo digo después", contactos), valor: de?.contacto_id ?? "" })}
        ${planes.length ? selector({ nombre: "articulo_id", etiqueta: "Plan", opciones: opciones("Lo pongo después", planes.map(comoOpcion)), valor: de?.articulo_id ?? "" }) : ""}
        <div class="ancho acciones"><button class="btn btn-primario">${ico("plus", 16)} Crear negocio</button><a class="btn" href="/mis-clientes">Cancelar</a></div>
        <p class="ayuda-texto ancho">Nace vacío, con su propia base: no comparte nada con ningún otro. Tarda unos diez minutos.</p></form>`;
  return marcoDe(c, "Nuevo negocio", "/mis-clientes/nuevo", cuerpo);
});

plataforma.post("/mis-clientes/nuevo", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "plataforma.crear_negocio", { nombre: txt(b, "nombre") ?? "", slug: txt(b, "slug") ?? "", modo: txt(b, "modo") ?? "ambos", ...(txt(b, "plantilla_id") ? { plantilla_id: txt(b, "plantilla_id") } : {}), ...(txt(b, "contacto_id") ? { contacto_id: txt(b, "contacto_id") } : {}), ...(txt(b, "articulo_id") ? { articulo_id: txt(b, "articulo_id") } : {}) });
  return vuelve(c, r, "Ya se está creando.", r.ok ? "/mis-clientes" : "/mis-clientes/nuevo");
});

// ── Planes y cobro ────────────────────────────────────────────────────────
const formPlan = (modulos: ModuloPlan[], p?: Plan): Html => h`<form method="post" action="/mis-clientes/planes" class="form">
    ${p ? h`<input type="hidden" name="articulo_id" value="${p.articulo_id}">` : ""}
    ${campo({ nombre: "nombre", id: `n-${p?.articulo_id ?? "nuevo"}`, etiqueta: "Nombre", requerido: true, valor: p?.nombre })}
    ${campo({ nombre: "precio", id: `p-${p?.articulo_id ?? "nuevo"}`, etiqueta: "Precio sin ITBMS ($)", requerido: true, inputmode: "decimal", valor: p ? (p.precio / 100).toFixed(2) : "" })}
    ${selector({ nombre: "periodicidad", id: `c-${p?.articulo_id ?? "nuevo"}`, etiqueta: "Se cobra", opciones: [["mensual", "Cada mes"], ["trimestral", "Cada tres meses"], ["anual", "Cada año"]], valor: p?.periodicidad ?? "mensual" })}
    ${campo({ nombre: "incluye", id: `i-${p?.articulo_id ?? "nuevo"}`, etiqueta: "Qué incluye", tipo: "textarea", ancho: true, valor: p?.incluye })}
    ${casillasModulos(modulos, p?.modulos ?? null, `m-${p?.articulo_id ?? "nuevo"}`)}
    ${campo({ nombre: "usuarios", id: `u-${p?.articulo_id ?? "nuevo"}`, etiqueta: "Personas que pueden entrar", tipo: "number", inputmode: "numeric", valor: p?.usuarios ?? "", ayuda: "Vacío: sin tope." })}
    ${campo({ nombre: "ia_tope", id: `t-${p?.articulo_id ?? "nuevo"}`, etiqueta: "Tope de IA por negocio al mes ($)", inputmode: "decimal", valor: p?.ia_tope ? (p.ia_tope / 100).toFixed(2) : "", ayuda: "Solo cuenta si marca la IA incluida. Al llegar al tope, su bot sigue sin IA hasta el otro mes." })}
    <div class="ancho">${casilla({ nombre: "ia_incluida", etiqueta: "Trae la IA incluida (con la llave de la agencia)", marcada: !!p?.ia_incluida, ayuda: "El negocio no tiene que poner su llave. Si pone la suya, usa la suya." })}</div>
    <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} ${p ? "Guardar plan" : "Crear plan"}</button></div></form>`;

plataforma.get("/mis-clientes/planes", async (c) => {
  const [{ planes, cobro }, { modulos }] = await Promise.all([planesYCobro(c), plantillasYModulos(c)]);
  const cuerpo = h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("hand-coins", 18)} Planes</div>
      ${planes.length
        ? planes.map((p) => h`<details><summary style="cursor:pointer;min-height:44px;display:flex;align-items:center;gap:10px"><b>${p.nombre}</b> <span>${p.precio_texto}</span> <span class="apagado">${p.negocios === 1 ? "1 negocio" : `${p.negocios} negocios`}</span>${ico("chevron-down", 14)}</summary>
            ${formPlan(modulos, p)}<form method="post" action="/mis-clientes/planes/quitar"><input type="hidden" name="articulo_id" value="${p.articulo_id}"><button data-confirmar="¿Dejar de ofrecer ${p.nombre}? Quien ya lo tiene lo sigue pagando." class="btn">Dejar de ofrecerlo</button></form></details>`)
        : h`<p class="ayuda-texto">Todavía no hay planes. Ponga el nombre y el precio que usted decida; se pueden cambiar cuando quiera.</p>`}
      <details ${planes.length ? "" : raw("open")}><summary style="cursor:pointer;min-height:44px;display:flex;align-items:center;gap:8px">${ico("plus", 16)} Plan nuevo</summary>${formPlan(modulos)}</details></section>
    <form method="post" action="/mis-clientes/planes/reglas" class="tarjeta form"><div class="tarjeta-titulo ancho">${ico("calendar", 18)} Cómo se cobra</div>
      <div class="ancho">${casilla({ nombre: "facturar", etiqueta: "Preparar solas las mensualidades de cada mes", marcada: cobro.facturar, ayuda: "Quedan en borrador: usted las revisa y las publica." })}</div>
      <div class="ancho">${casilla({ nombre: "avisar", etiqueta: "Que el negocio vea en su panel que tiene una mensualidad vencida", marcada: cobro.avisar })}</div>
      <div class="ancho">${casilla({ nombre: "suspender", etiqueta: "Poner en pausa a quien no pague", marcada: cobro.suspender, ayuda: "En pausa ve y descarga todo, pero no cambia nada y su bot no contesta. Al registrar el pago vuelve solo." })}</div>
      ${campo({ nombre: "dias_gracia", etiqueta: "Días de espera después de vencida", tipo: "number", inputmode: "numeric", valor: cobro.dias_gracia, ayuda: "Solo hace falta si enciende la pausa." })}
      <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar cobro</button></div></form>
    <form method="post" action="/mis-clientes/planes/ia" class="tarjeta form" id="ia" autocomplete="off"><div class="tarjeta-titulo ancho">${ico("bot", 18)} La IA incluida en los planes ${cobro.ia_conectada ? insignia("Conectada", "ok") : insignia("Falta la llave", "warn")}</div>
      <p class="ancho ayuda-texto">La llave de Anthropic de la agencia. La usan solo los negocios cuyo plan trae la IA incluida y que no pusieron la suya, cada uno hasta el tope de su plan. Se guarda cifrada y no se vuelve a mostrar.</p>
      ${campo({ nombre: "llave", id: "llave-ia", etiqueta: "Llave de Anthropic", tipo: "password", ancho: true, autocomplete: "off", placeholder: cobro.ia_conectada ? "Ya hay una guardada" : "sk-ant-…" })}
      <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar llave</button>${cobro.ia_conectada ? h`<button class="btn" name="quitar" value="1" data-confirmar="¿Quitar la llave? Los negocios con IA incluida se quedan sin IA hasta que ponga otra.">Quitarla</button>` : ""}</div></form>
    <form method="post" action="/mis-clientes/planes/github" class="tarjeta form" id="github"><div class="tarjeta-titulo ancho">${ico("plug", 18)} Crear negocios desde aquí ${cobro.github_conectado ? insignia("Listo", "ok") : insignia("Falta la llave", "warn")}</div>
      <ol class="ancho ayuda-texto" style="padding-left:20px;list-style:decimal"><li>Abra <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener" hx-boost="false">GitHub › llave nueva</a>.</li><li>En «Repository access» escoja solo <b>CRM-Baby-Caleb</b>.</li><li>En «Permissions» busque <b>Actions</b> y ponga <b>Read and write</b>.</li><li>Créela, cópiela y péguela aquí. Se guarda cifrada.</li></ol>
      ${campo({ nombre: "llave", etiqueta: "Llave de GitHub", tipo: "password", ancho: true, autocomplete: "off", placeholder: cobro.github_conectado ? "Ya hay una guardada" : "github_pat_…" })}
      <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar llave</button></div></form>`;
  return marcoDe(c, "Planes y cobro", "/mis-clientes/planes", cuerpo);
});

plataforma.post("/mis-clientes/planes", async (c) => {
  const b = await formulario(c);
  const aid = txt(b, "articulo_id");
  return vuelve(c, await correrAccion(c, "plataforma.guardar_plan", { ...(aid ? { articulo_id: aid } : {}), nombre: txt(b, "nombre") ?? "", precio: txt(b, "precio") ?? "", periodicidad: txt(b, "periodicidad") ?? "mensual", incluye: txt(b, "incluye") ?? "", modulos: todosLos(b, "modulos"), usuarios: txt(b, "usuarios") ? Number(txt(b, "usuarios")) : null, ia_incluida: marcado(b, "ia_incluida"), ia_tope: txt(b, "ia_tope") ?? null }), "Plan guardado.", "/mis-clientes/planes");
});
plataforma.post("/mis-clientes/planes/quitar", async (c) => vuelve(c, await correrAccion(c, "plataforma.quitar_plan", { articulo_id: txt(await formulario(c), "articulo_id") ?? "" }), "Ya no se ofrece.", "/mis-clientes/planes"));
plataforma.post("/mis-clientes/planes/reglas", async (c) => {
  const b = await formulario(c);
  const dias = txt(b, "dias_gracia");
  return vuelve(c, await correrAccion(c, "plataforma.reglas_de_cobro", { facturar: marcado(b, "facturar"), avisar: marcado(b, "avisar"), suspender: marcado(b, "suspender"), dias_gracia: dias ? Number(dias) : null }), "Guardado.", "/mis-clientes/planes");
});
plataforma.post("/mis-clientes/planes/ia", async (c) => {
  const b = await formulario(c);
  const llave = txt(b, "quitar") ? "" : txt(b, "llave");
  if (llave === undefined) return vuelve(c, { ok: false, codigo: "invalido", mensaje: "Pegue la llave." }, "", "/mis-clientes/planes#ia");
  return vuelve(c, await correrAccion(c, "plataforma.conectar_ia", { llave }), llave ? "Llave guardada: los planes con IA incluida ya la usan." : "Llave quitada.", "/mis-clientes/planes#ia");
});
plataforma.post("/mis-clientes/planes/github", async (c) => {
  const llave = txt(await formulario(c), "llave");
  if (!llave) return vuelve(c, { ok: false, codigo: "invalido", mensaje: "Pegue la llave." }, "", "/mis-clientes/planes");
  return vuelve(c, await correrAccion(c, "plataforma.conectar_github", { llave }), "Llave guardada: ya puede crear negocios desde aquí.", "/mis-clientes/planes");
});

// ── Un negocio: uso, fallas y entrar a ayudarle ───────────────────────────
plataforma.get("/mis-clientes/negocio/:slug", async (c) => {
  const slug = c.req.param("slug");
  const r = await correrAccion(c, "plataforma.uso", { slug });
  const u = datosDe<UsoNegocio>(r);
  if (!u) return marcoDe(c, "Negocio", "/mis-clientes/negocio", aviso(textoError(r), "bad"));
  const { plantillas } = await plantillasYModulos(c);
  const vigente = u.entradas.find((x) => x.vigente), pedida = u.entradas.find((x) => x.estado === "pedida");
  const dato = (t: string, v: Html | string | number) => h`<div><dt>${t}</dt><dd>${v}</dd></div>`;
  const cuerpo = h`<section class="tarjeta" aria-labelledby="t-uso"><div class="tarjeta-titulo" id="t-uso">${ico("chart-column", 18)} Cuánto lo usa este mes</div>
      <dl class="datos">
        ${dato("Plan", u.plan?.nombre || "Sin plan")}
        ${dato("Personas", `${u.personas}${u.plan?.usuarios ? ` de ${u.plan.usuarios}` : ""}`)}
        ${dato("Facturas", u.facturas_mes)}
        ${dato("Conversaciones", u.conversaciones_mes)}
        ${dato("Respuestas del bot", u.respuestas_del_bot_mes)}
        ${dato("IA", h`${u.ia_mes_texto}${u.plan?.ia_incluida && !u.ia_propia ? ` de $${((u.plan.ia_tope ?? 0) / 100).toFixed(2)} incluidos` : u.ia_propia ? " (con su llave)" : ""}`)}
      </dl>
      <p class="ayuda-texto">${ico("lock", 14)} Solo cuentas. Sus clientes, sus montos y sus mensajes no salen de su base.</p></section>
    <section class="tarjeta" aria-labelledby="t-entrar"><div class="tarjeta-titulo" id="t-entrar">${ico("life-buoy", 18)} Entrar a ayudarle</div>
      ${vigente
        ? h`<p>Dio permiso hasta <b>${cuando(vigente.vence_en)}</b>.${vigente.veces ? ` Se ha entrado ${vigente.veces === 1 ? "una vez" : `${vigente.veces} veces`}.` : ""}</p>
          <form method="post" action="/mis-clientes/${slug}/entrar" hx-boost="false" class="acciones"><button class="btn btn-primario">${ico("external-link", 16)} Entrar como Soporte</button></form>
          <p class="ayuda-texto">Entra a nombre de «Soporte»: allá queda anotado todo lo que haga. No puede tocar sus usuarios ni sus llaves, y lo delicado lo confirma el negocio.</p>`
        : pedida
          ? aviso(h`Ya se le pidió permiso (${cuando(pedida.pedida_en)}). Falta que el negocio responda en su Ajustes › Soporte.`, "info")
          : h`<form method="post" action="/mis-clientes/${slug}/pedir-entrada" class="form">
              ${campo({ nombre: "motivo", etiqueta: "Para qué quiere entrar", requerido: true, ancho: true, placeholder: "Revisar por qué no le llegan los mensajes de WhatsApp", ayuda: "Lo lee el negocio antes de decidir. Sin su permiso nadie entra." })}
              <div class="ancho acciones"><button class="btn btn-primario">${ico("send", 16)} Pedirle permiso</button></div></form>`}
    </section>
    <section class="tarjeta" aria-labelledby="t-fallas"><div class="tarjeta-titulo" id="t-fallas">${ico("triangle-alert", 18)} Fallas del sistema ${u.errores_7_dias ? insignia(`${u.errores_7_dias} esta semana`, "bad") : insignia("Ninguna esta semana", "ok")}</div>
      ${u.errores.length
        ? h`<div class="tabla-scroll"><table class="tabla tablecards"><thead><tr><th>Cuándo</th><th>Dónde</th><th>Qué</th></tr></thead><tbody>${u.errores.map((x) => h`<tr><td data-label="Cuándo">${cuando(x.en)}</td><td data-label="" class="mono">${x.metodo} ${x.ruta}</td><td data-label="Qué">${x.mensaje}</td></tr>`)}</tbody></table></div>`
        : h`<p class="ayuda-texto">No se le ha caído ninguna pantalla.</p>`}</section>
    <section class="tarjeta" aria-labelledby="t-pla"><div class="tarjeta-titulo" id="t-pla">${ico("layout-template", 18)} Ponerle una plantilla</div>
      <form method="post" action="/mis-clientes/${slug}/plantilla" class="form">
        ${selector({ nombre: "plantilla_id", etiqueta: "Plantilla", opciones: plantillas.map((p) => [p.id, `${p.nombre} · ${p.descripcion}`] as [string, string]) })}
        <div class="ancho acciones"><button class="btn" data-confirmar="¿Dejar a ${u.nombre} con los módulos de esa plantilla? Se encienden los suyos y se apagan los demás. No se borra ningún dato.">Poner plantilla</button></div></form></section>`;
  return html(c, pagina(c.get("marco"), { titulo: u.nombre, activo: "plataforma", ruta: "/mis-clientes/negocio", migas: [{ etiqueta: "Mis clientes del sistema", ruta: "/mis-clientes" }, { etiqueta: u.nombre }], cuerpo }));
});
plataforma.post("/mis-clientes/:slug/pedir-entrada", async (c) => {
  const slug = c.req.param("slug");
  return vuelve(c, await correrAccion(c, "plataforma.pedir_entrada", { slug, motivo: txt(await formulario(c), "motivo") ?? "" }), "Pedido enviado: el negocio lo ve en su panel y decide.", `/mis-clientes/negocio/${slug}`);
});
plataforma.post("/mis-clientes/:slug/entrar", async (c) => {
  const slug = c.req.param("slug");
  const r = await correrAccion(c, "plataforma.entrar", { slug });
  const d = datosDe<{ url: string }>(r);
  if (!d) return vuelve(c, r, "", `/mis-clientes/negocio/${slug}`);
  return c.redirect(d.url, 303);
});
plataforma.post("/mis-clientes/:slug/plantilla", async (c) => {
  const slug = c.req.param("slug");
  return vuelve(c, await correrAccion(c, "plataforma.aplicar_plantilla", { slug, plantilla_id: txt(await formulario(c), "plantilla_id") ?? "" }), "Plantilla puesta.", `/mis-clientes/negocio/${slug}`);
});

// ── Novedades ─────────────────────────────────────────────────────────────
plataforma.get("/mis-clientes/novedades", async (c) => {
  const ns = datosDe<{ novedades: Novedad[] }>(await correrAccion(c, "plataforma.novedades", {}))?.novedades ?? [];
  const cuerpo = h`<form method="post" action="/mis-clientes/novedades" class="tarjeta form"><div class="tarjeta-titulo ancho">${ico("megaphone", 18)} Contarles algo nuevo</div>
      ${campo({ nombre: "titulo", etiqueta: "Título", requerido: true, ancho: true, placeholder: "Ya puede anotar gastos con la foto del recibo" })}
      ${campo({ nombre: "texto", etiqueta: "Qué es y cómo se usa", tipo: "textarea", requerido: true, ancho: true })}
      ${campo({ nombre: "enlace", etiqueta: "Pantalla a donde lleva", placeholder: "/gastos/nuevo", ayuda: "Opcional: una ruta del sistema." })}
      <div class="ancho acciones"><button class="btn btn-primario" data-confirmar="¿Publicarla en el panel de todos los negocios?">${ico("send", 16)} Publicar a todos</button></div></form>
    ${ns.length
      ? ns.map((n) => h`<article class="tarjeta"><div class="acciones"><b>${n.titulo}</b> <span class="apagado" style="font-size:12px">${cuando(n.publicada_en)} · ${n.por} · llegó a ${n.negocios === 1 ? "1 negocio" : `${n.negocios} negocios`}</span></div><p style="white-space:pre-wrap">${n.texto}</p></article>`)
      : vacio("megaphone", "Todavía no ha publicado novedades", "Lo que publique sale en el panel de cada negocio y le avisa.")}`;
  return marcoDe(c, "Novedades", "/mis-clientes/novedades", cuerpo);
});
plataforma.post("/mis-clientes/novedades", async (c) => {
  const b = await formulario(c);
  return vuelve(c, await correrAccion(c, "plataforma.publicar_novedad", { titulo: txt(b, "titulo") ?? "", texto: txt(b, "texto") ?? "", ...(txt(b, "enlace") ? { enlace: txt(b, "enlace") } : {}) }), "Publicada: ya está en el panel de cada negocio.", "/mis-clientes/novedades");
});

// ── Plantillas ────────────────────────────────────────────────────────────
plataforma.get("/mis-clientes/plantillas", async (c) => {
  const { plantillas, modulos } = await plantillasYModulos(c);
  const MODO: Record<string, string> = { productos: "Solo productos", servicios: "Solo servicios", ambos: "Productos y servicios" };
  const form = (p?: Plantilla): Html => h`<form method="post" action="/mis-clientes/plantillas" class="form">
      ${p && !p.de_fabrica ? h`<input type="hidden" name="id" value="${p.id}">` : ""}
      ${campo({ nombre: "nombre", id: `pn-${p?.id ?? "nueva"}`, etiqueta: "Nombre", requerido: true, valor: p ? (p.de_fabrica ? `${p.nombre} (mía)` : p.nombre) : "" })}
      ${selector({ nombre: "modo", id: `pm-${p?.id ?? "nueva"}`, etiqueta: "Qué vende", opciones: Object.entries(MODO) as [string, string][], valor: p?.modo ?? "ambos" })}
      ${campo({ nombre: "descripcion", id: `pd-${p?.id ?? "nueva"}`, etiqueta: "Para qué negocio es", ancho: true, valor: p?.descripcion })}
      ${casillasModulos(modulos, p?.modulos ?? [], `pl-${p?.id ?? "nueva"}`)}
      <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} ${p && !p.de_fabrica ? "Guardar" : p ? "Guardar como mía" : "Crear plantilla"}</button></div></form>`;
  const cuerpo = h`<p class="ayuda-texto">Una plantilla es con qué nace un negocio: qué vende y qué módulos trae encendidos. Se escoge al crear el negocio o se le pone después.</p>
    ${plantillas.map((p) => h`<details class="tarjeta"><summary style="cursor:pointer;min-height:44px;display:flex;align-items:center;gap:10px;flex-wrap:wrap"><b>${p.nombre}</b> ${p.de_fabrica ? insignia("De fábrica", "dim") : insignia("Mía", "info")} <span class="apagado">${MODO[p.modo]} · ${p.modulos.length} módulos</span></summary>
      ${p.descripcion ? h`<p class="ayuda-texto">${p.descripcion}</p>` : ""}${form(p)}
      ${p.de_fabrica ? "" : h`<form method="post" action="/mis-clientes/plantillas/quitar"><input type="hidden" name="id" value="${p.id}"><button class="btn" data-confirmar="¿Quitar la plantilla ${p.nombre}? Los negocios que nacieron con ella no cambian.">Quitar</button></form>`}</details>`)}
    <details class="tarjeta"><summary style="cursor:pointer;min-height:44px;display:flex;align-items:center;gap:8px">${ico("plus", 16)} Plantilla nueva</summary>${form()}</details>`;
  return marcoDe(c, "Plantillas", "/mis-clientes/plantillas", cuerpo);
});
plataforma.post("/mis-clientes/plantillas", async (c) => {
  const b = await formulario(c);
  return vuelve(c, await correrAccion(c, "plataforma.guardar_plantilla", { ...(txt(b, "id") ? { id: txt(b, "id") } : {}), nombre: txt(b, "nombre") ?? "", descripcion: txt(b, "descripcion") ?? "", modo: txt(b, "modo") ?? "ambos", modulos: todosLos(b, "modulos") }), "Plantilla guardada.", "/mis-clientes/plantillas");
});
plataforma.post("/mis-clientes/plantillas/quitar", async (c) => vuelve(c, await correrAccion(c, "plataforma.quitar_plantilla", { id: txt(await formulario(c), "id") ?? "" }), "Plantilla quitada.", "/mis-clientes/plantillas"));

// ── Soporte ───────────────────────────────────────────────────────────────
plataforma.get("/mis-clientes/soporte", async (c) => {
  const pedidos = datosDe<{ pedidos: PedidoCliente[] }>(await correrAccion(c, "plataforma.soporte", {}))?.pedidos ?? [];
  const cuerpo = pedidos.length
    ? h`${pedidos.map((p) => h`<article class="tarjeta">
        <div class="acciones"><b>${p.negocio}</b> ${insignia(p.estado, p.estado === "abierto" ? "warn" : p.estado === "respondido" ? "info" : "dim")} <span class="apagado" style="font-size:12px">${p.numero} · ${p.quien} · ${cuando(p.creado_en)}</span></div>
        <h2 style="font-size:16px;font-weight:700">${p.asunto}</h2>
        ${p.detalle ? h`<p style="white-space:pre-wrap">${p.detalle}</p>` : ""}${p.pantalla ? h`<p class="ayuda-texto">Pantalla: ${p.pantalla}</p>` : ""}
        ${p.respuesta ? h`<p style="white-space:pre-wrap"><b>Respuesta:</b> ${p.respuesta}</p>` : ""}
        ${p.estado === "cerrado" ? "" : h`<form method="post" action="/mis-clientes/soporte" class="form"><input type="hidden" name="id" value="${p.id}">
          ${campo({ nombre: "respuesta", id: `r-${p.ticket_id}`, etiqueta: "Su respuesta", tipo: "textarea", ancho: true, requerido: true })}
          <div class="ancho">${casilla({ nombre: "cerrar", etiqueta: "Ya quedó resuelto" })}</div>
          <div class="ancho acciones"><button class="btn btn-primario">${ico("send", 16)} Responder</button></div></form>`}</article>`)}`
    : vacio("life-buoy", "Nadie ha pedido ayuda", "Lo que un negocio escriba en su Soporte llega aquí y le avisa.");
  return marcoDe(c, "Piden ayuda", "/mis-clientes/soporte", cuerpo);
});
plataforma.post("/mis-clientes/soporte", async (c) => {
  const b = await formulario(c);
  return vuelve(c, await correrAccion(c, "plataforma.responder_soporte", { id: txt(b, "id") ?? "", respuesta: txt(b, "respuesta") ?? "", cerrar: marcado(b, "cerrar") }), "Respuesta enviada.", "/mis-clientes/soporte");
});
