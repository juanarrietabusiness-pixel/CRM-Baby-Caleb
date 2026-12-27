import { Hono } from "hono";
import type { App, C } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, marcado, paginaDe, txt } from "./comun";
import { h, ico, raw, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, campo, casilla, insignia, paginador, selector, vacio, fechaCorta } from "../ui/componentes";
import { dolares } from "../ui/documentos";
import { exigirModulo } from "../nucleo/empresa";
import { hoyPanama, todos, uno } from "../nucleo/db";
import { NOMBRE_ESTADO_ENTREGA, type EntregaCompleta, type EstadoEntrega } from "../acciones/envios";

/** Envíos: entregas, la ruta del día para el repartidor, zonas con su tarifa y repartidores. */
export const envios = new Hono<App>();

for (const ruta of ["/envios", "/envios/*"]) {
  envios.use(ruta, async (c, next) => {
    exigirModulo(c.get("marco").empresa, "envios");
    await next();
  });
}

const rol = (c: C) => c.get("marco").usuario.rol;
const opera = (c: C) => ["vendedor", "caja", "gerencia", "administrador"].includes(rol(c));
const despacha = (c: C) => ["caja", "gerencia", "administrador"].includes(rol(c));
const mandan = (c: C) => rol(c) === "gerencia" || rol(c) === "administrador";

const TONO: Record<EstadoEntrega, "warn" | "info" | "ok" | "bad" | "dim"> = { pendiente: "warn", en_ruta: "info", entregada: "ok", fallida: "bad", cancelada: "dim" };
const ESTADOS: [string, string][] = [["abiertas", "Por entregar"], ["pendiente", "Por despachar"], ["en_ruta", "En ruta"], ["entregada", "Entregadas"], ["fallida", "No se pudo"], ["cancelada", "Canceladas"], ["todas", "Todas"]];

interface ZonaVista {
  id: string;
  nombre: string;
  tarifa: number;
  tarifa_texto: string;
  impuesto: string;
  con_itbms_texto: string;
  dias: string;
  activa: number;
  orden: number;
}
interface Repartidor {
  id: string;
  nombre: string;
  celular: string | null;
  celular_texto: string;
  activo: number;
  pendientes?: number;
}

const zonas = async (c: C, todas = false) => datosDe<{ filas: ZonaVista[] }>(await correrAccion(c, "envios.zonas", todas ? { todas: true } : {}))?.filas ?? [];
const repartidores = async (c: C) => datosDe<{ filas: Repartidor[] }>(await correrAccion(c, "envios.repartidores", {}))?.filas ?? [];

envios.get("/envios", async (c) => {
  const eq = c.req.query("estado") ?? "abiertas";
  const estado = ESTADOS.some(([k]) => k === eq) ? eq : "abiertas";
  const texto = c.req.query("q")?.slice(0, 100) || undefined;
  const pag = paginaDe(c);
  const d = datosDe<{ total: number; filas: (EntregaCompleta & { cliente: string; zona: string | null; repartidor: string | null })[] }>(
    await correrAccion(c, "envios.buscar", { ...(estado !== "todas" ? { estado } : {}), ...(texto ? { texto } : {}), pagina: pag }),
  ) ?? { total: 0, filas: [] };
  const base = (e: string) => `/envios?estado=${e}${texto ? `&q=${encodeURIComponent(texto)}` : ""}`;
  const nueva = opera(c) ? h`<a class="btn btn-primario" href="/envios/nueva">${ico("plus", 16)} Nueva entrega</a>` : undefined;
  const cuerpo = h`<div class="barra-lista">
      ${nueva ?? ""}
      <a class="btn" href="/envios/ruta">${ico("route", 16)} Ruta de hoy</a>
      <form class="buscar" method="get" action="/envios" role="search">
        <input type="hidden" name="estado" value="${estado}">
        <input name="q" value="${texto ?? ""}" placeholder="Número, cliente o dirección" aria-label="Buscar entregas">
        <button class="btn btn-icono" aria-label="Buscar">${ico("search", 18)}</button>
      </form>
    </div>
    <div class="chips" role="group" aria-label="Estado">${ESTADOS.map(([k, t]) => h`<a class="chip" href="${base(k)}" aria-current="${estado === k}">${t}</a>`)}</div>
    ${d.filas.length
      ? h`<div class="lista-lado" data-lado><div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Número</th><th>Cliente</th><th class="extra">Fecha</th><th class="extra">Zona</th><th class="extra">Repartidor</th><th class="num">Cobrar</th><th>Estado</th></tr></thead>
          <tbody>${d.filas.map((e) => h`<tr>
            <td data-label="Número" class="mono"><a class="fila-enlace" href="/envios/${e.id}">${e.numero}</a></td>
            <td data-label="">${e.cliente} <span class="apagado" style="font-size:12px">· ${e.direccion}</span></td>
            <td data-label="Fecha" class="extra">${fechaCorta(e.fecha)}</td>
            <td data-label="Zona" class="extra">${e.zona ?? "—"}</td>
            <td data-label="Repartidor" class="extra">${e.repartidor ?? h`<span class="apagado">Sin asignar</span>`}</td>
            <td data-label="Cobrar" class="num">${e.cobrar ? e.cobrar_texto : "—"}</td>
            <td data-label="Estado">${insignia(NOMBRE_ESTADO_ENTREGA[e.estado], TONO[e.estado])}</td></tr>`)}</tbody></table></div></div>`
      : vacio("truck", texto ? "Nada con ese filtro" : "No hay entregas aquí", texto ? undefined : "Una entrega nace de una venta (botón «Crear entrega» en la venta) o sola, cuando un pedido de la tienda web trae dirección.", nueva)}
    ${paginador({ total: d.total, pagina: pag, porPagina: 50, base: base(estado) })}`;
  return html(c, pagina(c.get("marco"), { titulo: "Envíos", activo: "envios", ruta: "/envios", migas: [{ etiqueta: "Envíos", ruta: "/envios" }, { etiqueta: ESTADOS.find(([k]) => k === estado)![1] }], cuerpo }));
});

// ── Nueva entrega (de una venta o suelta) ─────────────────────────────────
interface ValoresEntrega {
  venta_id?: string;
  contacto_id?: string;
  zona_id?: string;
  direccion?: string;
  referencia?: string;
  celular?: string;
  fecha?: string;
  cobrar?: string;
  nota?: string;
}

async function formEntrega(c: C, v: ValoresEntrega, error?: string): Promise<Html> {
  const db = c.get("db");
  const zs = await zonas(c);
  const venta = v.venta_id ? await uno<{ id: string; numero: string; total: number; contacto_id: string; cliente: string }>(db, "SELECT v.id, v.numero, v.total, v.contacto_id, c.nombre AS cliente FROM ventas v JOIN contactos c ON c.id = v.contacto_id WHERE v.id = ?", v.venta_id) : null;
  const clientes = venta ? [] : await todos<{ id: string; nombre: string }>(db, "SELECT id, nombre FROM contactos WHERE archivado = 0 AND es_cliente = 1 ORDER BY nombre COLLATE NOCASE LIMIT 1000");
  return h`<form method="post" action="/envios/nueva" class="form tarjeta">
    ${venta
      ? h`<input type="hidden" name="venta_id" value="${venta.id}"><div class="campo ancho"><span class="apagado">Para la venta</span><b><a href="/ventas/${venta.id}">${venta.numero}</a> · ${venta.cliente}</b></div>`
      : h`<div class="campo"><label for="f-contacto_id">Cliente</label><select id="f-contacto_id" name="contacto_id" required><option value="">— Escoja —</option>${clientes.map((x) => h`<option value="${x.id}" ${x.id === v.contacto_id ? raw("selected") : ""}>${x.nombre}</option>`)}</select></div>`}
    ${zs.length ? selector({ nombre: "zona_id", etiqueta: "Zona", opciones: [["", "— Sin zona —"], ...zs.map((z): [string, string] => [z.id, `${z.nombre} · ${z.con_itbms_texto}`])], valor: v.zona_id ?? "" }) : ""}
    ${campo({ nombre: "direccion", etiqueta: "Dirección", requerido: true, ancho: true, valor: v.direccion, placeholder: "Barrio, calle, casa o edificio" })}
    ${campo({ nombre: "referencia", etiqueta: "Referencia", ancho: true, valor: v.referencia, placeholder: "p. ej. frente a la farmacia" })}
    ${campo({ nombre: "celular", etiqueta: "Celular de quien recibe", tipo: "tel", valor: v.celular, inputmode: "tel" })}
    ${campo({ nombre: "fecha", etiqueta: "Fecha", tipo: "date", valor: v.fecha ?? hoyPanama() })}
    ${campo({ nombre: "cobrar", etiqueta: "Cobrar al entregar ($)", inputmode: "decimal", valor: v.cobrar ?? (venta ? dolares(venta.total) : ""), ayuda: "Lo que cobra el repartidor. Vacío o 0 si ya está pagado." })}
    ${campo({ nombre: "nota", etiqueta: "Nota para el repartidor", ancho: true, valor: v.nota })}
    ${error ? h`<div class="ancho">${aviso(error, "bad")}</div>` : ""}
    <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Crear entrega</button><a class="btn" href="${venta ? `/ventas/${venta.id}` : "/envios"}">Cancelar</a></div>
  </form>`;
}

envios.get("/envios/nueva", async (c) => {
  if (!opera(c)) return c.redirect("/envios", 302);
  const vid = c.req.query("venta") ?? "";
  const cuerpo = await formEntrega(c, vid ? { venta_id: vid } : {});
  return html(c, pagina(c.get("marco"), { titulo: "Nueva entrega", activo: "envios", ruta: "/envios/nueva", migas: [{ etiqueta: "Envíos", ruta: "/envios" }, { etiqueta: "Nueva" }], cuerpo }));
});

envios.post("/envios/nueva", async (c) => {
  const b = await formulario(c);
  const v: ValoresEntrega = {
    ...(txt(b, "venta_id") ? { venta_id: txt(b, "venta_id")! } : {}),
    ...(txt(b, "contacto_id") ? { contacto_id: txt(b, "contacto_id")! } : {}),
    zona_id: txt(b, "zona_id") ?? "",
    direccion: txt(b, "direccion") ?? "",
    referencia: txt(b, "referencia") ?? "",
    celular: txt(b, "celular") ?? "",
    fecha: txt(b, "fecha") ?? "",
    cobrar: txt(b, "cobrar") ?? "",
    nota: txt(b, "nota") ?? "",
  };
  const r = await correrAccion(c, "envios.crear", {
    ...(v.venta_id ? { venta_id: v.venta_id } : {}),
    ...(v.contacto_id ? { contacto_id: v.contacto_id } : {}),
    zona_id: v.zona_id || null,
    direccion: v.direccion,
    ...(v.referencia ? { referencia: v.referencia } : {}),
    ...(v.celular ? { celular: v.celular } : {}),
    ...(v.fecha ? { fecha: v.fecha } : {}),
    ...(v.cobrar ? { cobrar: v.cobrar } : {}),
    ...(v.nota ? { nota: v.nota } : {}),
  });
  const d = datosDe<{ id: string; numero: string }>(r);
  if (d) {
    avisar(c, `Entrega ${d.numero} creada.`);
    return ir(c, `/envios/${d.id}`);
  }
  const cuerpo = await formEntrega(c, v, r.ok ? "" : r.mensaje);
  return html(c, pagina(c.get("marco"), { titulo: "Nueva entrega", activo: "envios", ruta: "/envios/nueva", migas: [{ etiqueta: "Envíos", ruta: "/envios" }, { etiqueta: "Nueva" }], cuerpo }), 422);
});

// ── Ruta del día ──────────────────────────────────────────────────────────
envios.get("/envios/ruta", async (c) => {
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(c.req.query("fecha") ?? "") ? c.req.query("fecha")! : hoyPanama();
  const rep = c.req.query("repartidor") || undefined;
  const [d, reps] = await Promise.all([
    correrAccion(c, "envios.ruta", { fecha, ...(rep ? { repartidor_id: rep } : {}) }).then((r) => datosDe<{ filas: EntregaCompleta[]; cobrar_texto: string; texto: string; whatsapp: string; repartidor: string | null }>(r)),
    repartidores(c),
  ]);
  const filas = d?.filas ?? [];
  const cuerpo = h`<form class="barra-lista" method="get" action="/envios/ruta">
      <div class="campo"><label for="f-fecha">Fecha</label><input id="f-fecha" type="date" name="fecha" value="${fecha}"></div>
      ${reps.length ? h`<div class="campo"><label for="f-rep">Repartidor</label><select id="f-rep" name="repartidor"><option value="">Todos</option>${reps.filter((r) => r.activo).map((r) => h`<option value="${r.id}" ${r.id === rep ? raw("selected") : ""}>${r.nombre}</option>`)}</select></div>` : ""}
      <div class="campo" style="align-self:end"><button class="btn">${ico("search", 16)} Ver</button></div>
    </form>
    ${filas.length
      ? h`<p class="ayuda-texto">${filas.length} entrega${filas.length === 1 ? "" : "s"} · a cobrar <b class="mono">${d!.cobrar_texto}</b></p>
        <ol class="lista-simple">${filas.map((e) => h`<li>
          <a class="mono" href="/envios/${e.id}">${e.numero}</a> · <b>${e.contacto?.nombre ?? ""}</b> ${insignia(NOMBRE_ESTADO_ENTREGA[e.estado], TONO[e.estado])}<br>
          <span>${e.direccion}${e.referencia ? ` (${e.referencia})` : ""}</span>
          ${e.celular_texto ? h`<br><span class="apagado">Tel: ${e.celular_texto}</span>` : ""}
          ${e.cobrar ? h`<br><span>Cobrar: <b class="mono">${e.cobrar_texto}</b></span>` : ""}
          ${!rep && e.repartidor ? h`<br><span class="apagado">${e.repartidor.nombre}</span>` : ""}
        </li>`)}</ol>
        <div class="acciones">${rep ? h`<a class="btn btn-primario" href="${d!.whatsapp}" target="_blank" rel="noopener" data-hx-boost="false">${ico("message-circle", 16)} Mandar la ruta por WhatsApp</a>` : h`<span class="ayuda-texto">Escoja un repartidor para mandarle su ruta por WhatsApp.</span>`}</div>
        <details class="tarjeta"><summary>${ico("copy", 16)} Texto de la ruta</summary><pre class="mono" style="white-space:pre-wrap;margin-top:12px">${d!.texto}</pre></details>`
      : vacio("route", "No hay entregas para ese día", "Las entregas por despachar o en ruta de esa fecha aparecen aquí, en orden.")}`;
  return html(c, pagina(c.get("marco"), { titulo: "Ruta del día", activo: "envios", ruta: "/envios/ruta", migas: [{ etiqueta: "Envíos", ruta: "/envios" }, { etiqueta: "Ruta del día" }], cuerpo }));
});

// ── Zonas y tarifas ───────────────────────────────────────────────────────
envios.get("/envios/zonas", async (c) => {
  const zs = await zonas(c, true);
  const calc = c.req.query("zona") ? zs.find((z) => z.id === c.req.query("zona")) : undefined;
  const cuerpo = h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("calculator", 18)} Calculadora de envío</div>
      ${zs.some((z) => z.activa)
        ? h`<form method="get" action="/envios/zonas" class="form">
            ${selector({ nombre: "zona", etiqueta: "¿A dónde?", opciones: zs.filter((z) => z.activa).map((z): [string, string] => [z.id, z.nombre]), valor: calc?.id ?? "" })}
            <div class="campo" style="align-self:end"><button class="btn">Calcular</button></div>
          </form>
          ${calc ? h`<p>Envío a <b>${calc.nombre}</b>: <b class="mono">${calc.con_itbms_texto}</b> con ITBMS (${calc.tarifa_texto} sin ITBMS)${calc.dias ? h` · llega en ${calc.dias}` : ""}.</p>` : ""}`
        : h`<p class="ayuda-texto">Cree la primera zona abajo.</p>`}
    </section>
    ${zs.length
      ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Zona</th><th class="num">Tarifa sin ITBMS</th><th class="num">Con ITBMS</th><th>Tiempo</th><th>Estado</th></tr></thead>
          <tbody>${zs.map((z) => h`<tr>
            <td data-label="">${mandan(c) ? h`<a class="fila-enlace" href="/envios/zonas?editar=${z.id}#editar">${z.nombre}</a>` : z.nombre}</td>
            <td data-label="Tarifa" class="num">${z.tarifa_texto}</td>
            <td data-label="Con ITBMS" class="num">${z.con_itbms_texto}</td>
            <td data-label="Tiempo">${z.dias || "—"}</td>
            <td data-label="Estado">${z.activa ? insignia("Activa", "ok") : insignia("Apagada", "dim")}</td></tr>`)}</tbody></table></div>`
      : ""}
    ${mandan(c) ? formZona(zs.find((z) => z.id === c.req.query("editar"))) : ""}
    <p class="ayuda-texto">La tarifa es dato de usted: el bot y la tienda web la leen de aquí y nunca la inventan.</p>`;
  return html(c, pagina(c.get("marco"), { titulo: "Zonas y tarifas", activo: "envios", ruta: "/envios/zonas", migas: [{ etiqueta: "Envíos", ruta: "/envios" }, { etiqueta: "Zonas y tarifas" }], cuerpo }));
});

function formZona(z?: ZonaVista): Html {
  return h`<section class="tarjeta" id="editar"><div class="tarjeta-titulo">${ico(z ? "pencil" : "plus", 18)} ${z ? `Cambiar ${z.nombre}` : "Nueva zona"}</div>
    <form method="post" action="/envios/zonas" class="form">
      ${z ? h`<input type="hidden" name="id" value="${z.id}">` : ""}
      ${campo({ nombre: "nombre", etiqueta: "Nombre", requerido: true, valor: z?.nombre, placeholder: "p. ej. San Miguelito" })}
      ${campo({ nombre: "tarifa", etiqueta: "Tarifa sin ITBMS ($)", inputmode: "decimal", requerido: true, valor: z ? dolares(z.tarifa) : "" })}
      ${selector({ nombre: "impuesto", etiqueta: "ITBMS", opciones: [["itbms7", "7 %"], ["exento", "Exento"]], valor: z?.impuesto ?? "itbms7" })}
      ${campo({ nombre: "dias", etiqueta: "Tiempo de entrega", valor: z?.dias, placeholder: "p. ej. 24 a 48 horas" })}
      ${z ? h`<div class="campo" style="align-self:end">${casilla({ nombre: "activa", etiqueta: "Activa", marcada: !!z.activa })}</div>` : ""}
      <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button>${z ? h`<a class="btn" href="/envios/zonas">Cancelar</a>` : ""}</div>
    </form></section>`;
}

envios.post("/envios/zonas", async (c) => {
  const b = await formulario(c);
  const id = txt(b, "id");
  const r = await correrAccion(c, "envios.guardar_zona", {
    ...(id ? { id, activa: marcado(b, "activa") } : {}),
    nombre: txt(b, "nombre") ?? "",
    tarifa: txt(b, "tarifa") ?? "",
    impuesto: txt(b, "impuesto") ?? "itbms7",
    dias: txt(b, "dias") ?? "",
  });
  avisar(c, r.ok ? "Zona guardada." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/envios/zonas");
});

// ── Repartidores ──────────────────────────────────────────────────────────
envios.get("/envios/repartidores", async (c) => {
  const reps = await repartidores(c);
  const cuerpo = h`${reps.length
      ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Repartidor</th><th>Celular</th><th>Estado</th>${mandan(c) ? h`<th>Cambiar</th>` : ""}</tr></thead>
          <tbody>${reps.map((r) => h`<tr>
            <td data-label=""><b>${r.nombre}</b></td>
            <td data-label="Celular">${r.celular_texto || "—"}</td>
            <td data-label="Estado">${r.activo ? insignia("Activo", "ok") : insignia("Inactivo", "dim")}</td>
            ${mandan(c) ? h`<td data-label="Cambiar"><form method="post" action="/envios/repartidores"><input type="hidden" name="id" value="${r.id}"><input type="hidden" name="activo" value="${r.activo ? "0" : "1"}"><button class="btn">${r.activo ? "Desactivar" : "Activar"}</button></form></td>` : ""}</tr>`)}</tbody></table></div>`
      : vacio("bike", "Todavía no hay repartidores", "Agréguelos para asignarles entregas y mandarles su ruta por WhatsApp.")}
    ${mandan(c)
      ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("plus", 18)} Nuevo repartidor</div>
          <form method="post" action="/envios/repartidores" class="form">
            ${campo({ nombre: "nombre", etiqueta: "Nombre", requerido: true })}
            ${campo({ nombre: "celular", etiqueta: "Celular", tipo: "tel", inputmode: "tel" })}
            <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Agregar</button></div>
          </form></section>`
      : ""}`;
  return html(c, pagina(c.get("marco"), { titulo: "Repartidores", activo: "envios", ruta: "/envios/repartidores", migas: [{ etiqueta: "Envíos", ruta: "/envios" }, { etiqueta: "Repartidores" }], cuerpo }));
});

envios.post("/envios/repartidores", async (c) => {
  const b = await formulario(c);
  const id = txt(b, "id");
  const r = await correrAccion(c, "envios.guardar_repartidor", id ? { id, activo: txt(b, "activo") === "1" } : { nombre: txt(b, "nombre") ?? "", ...(txt(b, "celular") ? { celular: txt(b, "celular") } : {}) });
  avisar(c, r.ok ? "Listo." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/envios/repartidores");
});

// ── Ficha de una entrega ──────────────────────────────────────────────────
envios.get("/envios/:id", async (c) => {
  const e = datosDe<EntregaCompleta>(await correrAccion(c, "envios.ver", { id: c.req.param("id") }));
  if (!e) return c.notFound();
  const abierta = e.estado !== "entregada" && e.estado !== "cancelada";
  const reps = abierta && despacha(c) ? (await repartidores(c)).filter((r) => r.activo) : [];
  const boton = (estado: EstadoEntrega, texto: string, icono: string, primario = false) =>
    h`<form method="post" action="/envios/${e.id}/estado"><input type="hidden" name="estado" value="${estado}"><button class="btn ${primario ? "btn-primario" : ""}">${ico(icono, 16)} ${texto}</button></form>`;
  const cabeza = h`<div class="ficha-cabeza">
    <div class="acciones"><span class="mono apagado">${e.numero}</span> ${insignia(NOMBRE_ESTADO_ENTREGA[e.estado], TONO[e.estado])}${e.cobrar ? h` <span>Cobrar <b class="mono">${e.cobrar_texto}</b></span>` : ""}</div>
    <div class="acciones">
      ${opera(c) && (e.estado === "pendiente" || e.estado === "fallida") ? boton("en_ruta", "Salió", "truck") : ""}
      ${opera(c) && (e.estado === "pendiente" || e.estado === "en_ruta") ? boton("entregada", "Entregada", "check", true) : ""}
      ${opera(c) && e.estado === "en_ruta" ? boton("pendiente", "Volvió sin salir", "undo-2") : ""}
    </div></div>`;
  const datos = h`<section class="tarjeta"><dl class="datos">
    <div><dt>Cliente</dt><dd>${e.contacto ? h`<a href="/contactos/${e.contacto.id}">${e.contacto.nombre}</a>` : "—"}</dd></div>
    ${e.venta ? h`<div><dt>Venta</dt><dd><a class="mono" href="/ventas/${e.venta.id}">${e.venta.numero}</a> · ${e.venta.total_texto}</dd></div>` : ""}
    <div class="ancho"><dt>Dirección</dt><dd>${e.direccion}${e.referencia ? h` <span class="apagado">(${e.referencia})</span>` : ""}</dd></div>
    ${e.celular_texto ? h`<div><dt>Celular</dt><dd><a href="tel:+${e.celular ?? e.contacto?.celular ?? ""}">${e.celular_texto}</a></dd></div>` : ""}
    <div><dt>Fecha</dt><dd>${e.fecha}</dd></div>
    <div><dt>Zona</dt><dd>${e.zona ? `${e.zona.nombre} · ${e.zona.con_itbms_texto}` : "—"}</dd></div>
    <div><dt>Repartidor</dt><dd>${e.repartidor?.nombre ?? "Sin asignar"}</dd></div>
    ${e.nota ? h`<div class="ancho"><dt>Nota</dt><dd>${e.nota}</dd></div>` : ""}
    ${e.motivo ? h`<div class="ancho"><dt>Qué pasó</dt><dd>${e.motivo}</dd></div>` : ""}
  </dl></section>`;
  const asignar = abierta && despacha(c)
    ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("bike", 18)} Asignar</div>
        ${reps.length
          ? h`<form method="post" action="/envios/${e.id}/asignar" class="form">
              ${selector({ nombre: "repartidor_id", etiqueta: "Repartidor", opciones: [["", "— Sin asignar —"], ...reps.map((r): [string, string] => [r.id, r.nombre])], valor: e.repartidor_id ?? "" })}
              ${campo({ nombre: "fecha", etiqueta: "Fecha", tipo: "date", valor: e.fecha })}
              ${campo({ nombre: "orden", etiqueta: "Lugar en la ruta", inputmode: "numeric", valor: e.orden_ruta ? String(e.orden_ruta) : "", placeholder: "1 = la primera" })}
              <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
            </form>`
          : h`<p class="ayuda-texto">Agregue repartidores en <a href="/envios/repartidores">Repartidores</a>.</p>`}
      </section>`
    : "";
  const problemas = abierta && opera(c)
    ? h`${e.estado !== "fallida"
        ? h`<details class="tarjeta"><summary>${ico("triangle-alert", 16)} No se pudo entregar</summary>
            <form method="post" action="/envios/${e.id}/estado" class="form" style="margin-top:12px"><input type="hidden" name="estado" value="fallida">
              ${campo({ nombre: "motivo", etiqueta: "¿Qué pasó?", requerido: true, ancho: true })}
              <div class="ancho acciones"><button class="btn">Marcar</button></div></form></details>`
        : h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("calendar", 18)} Reprogramar</div>
            <form method="post" action="/envios/${e.id}/estado" class="form"><input type="hidden" name="estado" value="pendiente">
              ${campo({ nombre: "fecha", etiqueta: "Nueva fecha", tipo: "date", valor: hoyPanama() })}
              <div class="campo" style="align-self:end"><button class="btn btn-primario">Reprogramar</button></div></form></section>`}
      <details class="tarjeta"><summary>${ico("ban", 16)} Cancelar la entrega</summary>
        <form method="post" action="/envios/${e.id}/estado" class="form" style="margin-top:12px"><input type="hidden" name="estado" value="cancelada">
          ${campo({ nombre: "motivo", etiqueta: "¿Por qué se cancela?", requerido: true, ancho: true })}
          <div class="ancho acciones"><button class="btn btn-peligro">Cancelar</button></div></form></details>`
    : "";
  return html(c, pagina(c.get("marco"), { titulo: `Entrega ${e.numero}`, activo: "envios", ruta: `/envios/${e.id}`, migas: [{ etiqueta: "Envíos", ruta: "/envios" }, { etiqueta: e.numero }], cuerpo: h`${cabeza}${datos}${asignar}${problemas}` }));
});

envios.post("/envios/:id/estado", async (c) => {
  const eid = c.req.param("id");
  const b = await formulario(c);
  const r = await correrAccion(c, "envios.cambiar_estado", { id: eid, estado: txt(b, "estado"), ...(txt(b, "motivo") ? { motivo: txt(b, "motivo") } : {}), ...(txt(b, "fecha") ? { fecha: txt(b, "fecha") } : {}) });
  avisar(c, r.ok ? "Listo." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/envios/${eid}`);
});

envios.post("/envios/:id/asignar", async (c) => {
  const eid = c.req.param("id");
  const b = await formulario(c);
  const orden = Number(txt(b, "orden") || "0");
  const r = await correrAccion(c, "envios.asignar", { id: eid, repartidor_id: txt(b, "repartidor_id") || null, ...(txt(b, "fecha") ? { fecha: txt(b, "fecha") } : {}), ...(Number.isInteger(orden) && orden >= 0 ? { orden } : {}) });
  avisar(c, r.ok ? "Asignada." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/envios/${eid}`);
});
