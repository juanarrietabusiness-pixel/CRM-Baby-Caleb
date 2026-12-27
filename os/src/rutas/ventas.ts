import { Hono } from "hono";
import type { App, C } from "./comun";
import { avisar, bajarPdf, correrAccion, datosDe, formulario, html, ir, paginaDe, txt } from "./comun";
import { h, ico, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, campo, insignia, paginador, selector, vacio, fechaCorta } from "../ui/componentes";
import { dolares, editorLineas, lineasAForm, lineasDelForm, selectorContacto, tablaLineas, totales, type LineaForm } from "../ui/documentos";
import { exigirModulo, moduloEncendido } from "../nucleo/empresa";
import { hoyPanama, todos, uno } from "../nucleo/db";
import { formatoDinero } from "../nucleo/dinero";
import { NOMBRE_ESTADO_VENTA, nombrePeriodo, type EstadoVenta, type Iguala, type VentaCompleta } from "../acciones/ventas";
import { articulosParaSelector, clientesParaSelector } from "./facturas";
import { erroresDe, leer, pantalla } from "./facturar";
import { ajustesFacturacion } from "../acciones/sistema";
import { NOMBRE_ESTADO_ENTREGA, type EstadoEntrega } from "../acciones/envios";

export const ventas = new Hono<App>();

for (const ruta of ["/ventas", "/ventas/*", "/igualas", "/igualas/*"]) {
  ventas.use(ruta, async (c, next) => {
    const emp = c.get("marco").empresa;
    exigirModulo(emp, "ventas");
    if (ruta.startsWith("/igualas") && emp.modo === "productos") return c.notFound();
    await next();
  });
}

const rol = (c: C) => c.get("marco").usuario.rol;
const vende = (c: C) => ["vendedor", "caja", "gerencia", "administrador"].includes(rol(c));
const mandan = (c: C) => rol(c) === "gerencia" || rol(c) === "administrador";
const facturaHoy = (c: C) => ["caja", "gerencia", "administrador"].includes(rol(c));

const TONO: Record<EstadoVenta, "dim" | "info" | "acento" | "ok" | "bad"> = { cotizacion: "dim", enviada: "info", confirmada: "acento", facturada: "ok", cancelada: "bad" };
const ESTADOS: [string, string][] = [["", "Todas"], ["abiertas", "Abiertas"], ["cotizacion", "Cotizaciones"], ["confirmada", "Confirmadas"], ["facturada", "Facturadas"], ["cancelada", "Canceladas"]];

type FilaVenta = VentaCompleta & { cliente: string };

ventas.get("/ventas", async (c) => {
  const eq = c.req.query("estado") ?? "";
  const estado = ESTADOS.some(([k]) => k === eq) ? eq : "";
  const texto = c.req.query("q")?.slice(0, 100) || undefined;
  const pag = paginaDe(c);
  const d = datosDe<{ total: number; filas: FilaVenta[] }>(await correrAccion(c, "ventas.buscar", { ...(estado ? { estado } : {}), ...(texto ? { texto } : {}), pagina: pag })) ?? { total: 0, filas: [] };
  const base = (e: string) => `/ventas${e ? `?estado=${e}` : ""}${texto ? `${e ? "&" : "?"}q=${encodeURIComponent(texto)}` : ""}`;
  const cuerpo = h`<div class="barra-lista">
      ${vende(c) ? h`<a class="btn btn-primario" href="/ventas/nueva">${ico("plus", 16)} Nueva cotización</a>` : ""}
      <form class="buscar" method="get" action="/ventas" role="search">
        ${estado ? h`<input type="hidden" name="estado" value="${estado}">` : ""}
        <input name="q" value="${texto ?? ""}" placeholder="Número o cliente" aria-label="Buscar ventas">
        <button class="btn btn-icono" aria-label="Buscar">${ico("search", 18)}</button>
      </form>
    </div>
    <div class="chips" role="group" aria-label="Estado">${ESTADOS.map(([k, t]) => h`<a class="chip" href="${base(k)}" aria-current="${estado === k}">${t}</a>`)}</div>
    ${d.filas.length
      ? h`<div class="lista-lado" data-lado><div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Número</th><th>Cliente</th><th class="extra">Fecha</th><th class="num">Total</th><th>Estado</th></tr></thead>
          <tbody>${d.filas.map((v) => h`<tr>
            <td data-label="Número" class="mono"><a class="fila-enlace" href="/ventas/${v.id}">${v.numero}</a></td>
            <td data-label="">${v.cliente}</td><td data-label="Fecha" class="extra">${fechaCorta(v.fecha)}</td>
            <td data-label="Total" class="num tc-der">${formatoDinero(v.total)}</td>
            <td data-label="Estado">${insignia(NOMBRE_ESTADO_VENTA[v.estado], TONO[v.estado])}</td></tr>`)}</tbody></table></div></div>`
      : vacio("handshake", texto || estado ? "Nada con ese filtro" : "Todavía no hay cotizaciones", texto || estado ? undefined : "Arme la primera aquí, por MCP o desde el chat.", vende(c) ? h`<a class="btn btn-primario" href="/ventas/nueva">${ico("plus", 16)} Nueva cotización</a>` : undefined)}
    ${paginador({ total: d.total, pagina: pag, porPagina: 50, base: base(estado) })}`;
  return html(c, pagina(c.get("marco"), { titulo: "Ventas", activo: "ventas", ruta: estado ? `/ventas?estado=${estado}` : "/ventas", migas: [{ etiqueta: "Ventas", ruta: "/ventas" }, { etiqueta: ESTADOS.find(([k]) => k === estado)![1] }], cuerpo }));
});

async function formVenta(c: C, o: { url: string; v: { contacto_id?: string; nota?: string; lineas: LineaForm[] }; error?: string; nuevo: boolean }): Promise<Html> {
  const db = c.get("db");
  const [clientes, arts] = await Promise.all([clientesParaSelector(db), articulosParaSelector(db, c.get("marco").empresa.modo)]);
  return h`<form method="post" action="${o.url}" class="form tarjeta">
    ${clientes.length ? selectorContacto(clientes, o.v.contacto_id) : h`<div class="ancho">${aviso(h`Primero cree un cliente en <a href="/contactos/nuevo">Contactos</a>.`, "warn")}</div>`}
    ${editorLineas(arts, o.v.lineas, undefined, {}, c.get("marco").empresa.modo)}
    ${campo({ nombre: "nota", etiqueta: "Condiciones y detalle (sale en la cotización)", tipo: "textarea", ancho: true, valor: o.v.nota })}
    ${o.error ? h`<div class="ancho">${aviso(o.error, "bad")}</div>` : ""}
    <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} ${o.nuevo ? "Crear cotización" : "Guardar cambios"}</button><a class="btn" href="/ventas">Cancelar</a></div>
  </form>`;
}

function entradaVenta(b: Awaited<ReturnType<typeof formulario>>) {
  const { entrada, form } = lineasDelForm(b);
  const contacto_id = txt(b, "contacto_id") ?? "";
  return { args: { contacto_id, lineas: entrada, ...(txt(b, "nota") ? { nota: txt(b, "nota") } : {}) }, v: { contacto_id, nota: txt(b, "nota"), lineas: form } };
}

ventas.get("/ventas/nueva", async (c) => {
  if (!vende(c)) return c.redirect("/ventas", 302);
  // El mismo armador de la factura: a quién (con buscador), qué y a cuánto, y el dibujo al lado.
  const cid = c.req.query("contacto") ?? "";
  const cli = cid ? await uno<{ id: string; nombre: string }>(c.get("db"), "SELECT id, nombre FROM contactos WHERE id = ? AND archivado = 0", cid) : null;
  const sinImpuesto = ajustesFacturacion(c.get("marco").empresa).impuesto === "exento";
  return pantalla(c, { contacto_id: cli?.id ?? "", cliente: cli?.nombre ?? "", nuevo: false, celular: "", correo: "", ruc: "", dv: "", lineas: [], itbms: sinImpuesto ? "sin" : "mas", fecha: "", dias: "", descuento: "", nota: "" }, {}, 200, "cotizacion");
});

ventas.post("/ventas/nueva", async (c) => {
  if (!vende(c)) return c.redirect("/ventas", 302);
  const { v, args, lineas } = leer(c, await formulario(c));
  const errores: Record<string, string> = {};
  // Escribió el nombre y no lo escogió: si hay uno solo que se llama así, es ese; si no, que lo diga.
  if (!v.contacto_id && v.cliente && !v.nuevo) {
    const iguales = await todos<{ id: string }>(c.get("db"), "SELECT id FROM contactos WHERE archivado = 0 AND nombre = ? COLLATE NOCASE LIMIT 2", v.cliente);
    if (iguales.length === 1) v.contacto_id = iguales[0]!.id;
    else if (iguales.length > 1) errores.contacto_id = "Hay más de un cliente con ese nombre: escójalo de la lista.";
    else {
      v.nuevo = true;
      errores.contacto_id = "Ese cliente es nuevo. Ponga su celular (o déjelo vacío) y toque el botón otra vez para crearlo con su cotización.";
    }
  }
  if (!v.contacto_id && !v.cliente) errores.contacto_id = "¿A quién le cotiza? Escoja o escriba el cliente.";
  if (!lineas.length) errores.lineas = "Escriba qué le cotiza y el precio.";
  else if (v.lineas.some((l) => !l.descripcion)) errores.lineas = "A una línea le falta qué es lo que cotiza.";
  else if (v.lineas.some((l) => !l.precio && !l.articulo_id)) errores.lineas = "A una línea le falta el precio.";
  if (Object.keys(errores).length) return pantalla(c, v, errores, 422, "cotizacion");
  if (!v.contacto_id) {
    const r = await correrAccion(c, "contactos.crear", { ...(args.cliente_nuevo as object), es_cliente: true, nombre_confirmado: true });
    const d = datosDe<{ id: string }>(r);
    if (!d) return pantalla(c, v, erroresDe(r as { mensaje: string }), 422, "cotizacion");
    v.contacto_id = d.id;
  }
  const r = await correrAccion(c, "ventas.crear", { contacto_id: v.contacto_id, lineas, ...(v.nota ? { nota: v.nota } : {}) });
  const d = datosDe<{ id: string; numero: string }>(r);
  if (d) {
    avisar(c, `Cotización ${d.numero} creada.`);
    return ir(c, `/ventas/${d.id}`);
  }
  return pantalla(c, v, erroresDe(r as { mensaje: string }), 422, "cotizacion");
});

async function fichaVenta(c: C, v: VentaCompleta, error?: string): Promise<Html> {
  const editable = (v.estado === "cotizacion" || v.estado === "enviada") && vende(c);
  const fact = moduloEncendido(c.get("marco").empresa, "facturacion");
  const cabeza = h`<div class="ficha-cabeza">
    <div class="acciones">${insignia(NOMBRE_ESTADO_VENTA[v.estado], TONO[v.estado])} <span class="apagado">Vale hasta ${v.valida_hasta ?? "—"}</span></div>
    <div class="acciones">
      <a class="btn" href="/ventas/${v.id}/pdf" data-hx-boost="false" download>${ico("download", 16)} PDF</a>
      ${v.factura_id ? h`<a class="btn" href="/facturas/${v.factura_id}">${ico("receipt-text", 16)} Ver factura</a>` : ""}
      ${v.estado === "cotizacion" && vende(c) ? h`<form method="post" action="/ventas/${v.id}/estado"><input type="hidden" name="estado" value="enviada"><button class="btn">${ico("send", 16)} Marcar enviada</button></form>` : ""}
      ${(v.estado === "cotizacion" || v.estado === "enviada") && vende(c) ? h`<form method="post" action="/ventas/${v.id}/estado"><input type="hidden" name="estado" value="confirmada"><button class="btn">${ico("check", 16)} El cliente confirmó</button></form>` : ""}
      ${fact && !v.factura_id && v.estado !== "cancelada" && vende(c) ? h`<form method="post" action="/ventas/${v.id}/facturar"><button class="btn btn-primario">${ico("receipt-text", 16)} Facturar</button></form>` : ""}
    </div>
  </div>`;
  const datos = h`<section class="tarjeta"><dl class="datos">
    <div><dt>Cliente</dt><dd>${v.contacto ? h`<a href="/contactos/${v.contacto.id}">${v.contacto.nombre}</a>` : "—"}</dd></div>
    <div><dt>Fecha</dt><dd>${v.fecha}</dd></div>
    ${v.motivo_cancelacion ? h`<div class="ancho"><dt>Motivo de cancelación</dt><dd>${v.motivo_cancelacion}</dd></div>` : ""}
  </dl></section>`;
  const envios = moduloEncendido(c.get("marco").empresa, "envios");
  let entrega: Html | "" = "";
  if (envios && v.estado !== "cancelada") {
    const db = c.get("db");
    const ya = await uno<{ id: string; numero: string; estado: string; fecha: string }>(db, "SELECT id, numero, estado, fecha FROM entregas WHERE venta_id = ? AND estado <> 'cancelada'", v.id);
    const zs = editable ? await todos<{ id: string; nombre: string; tarifa: number }>(db, "SELECT id, nombre, tarifa FROM zonas_envio WHERE activa = 1 ORDER BY orden, nombre COLLATE NOCASE") : [];
    entrega = h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("truck", 18)} Envío</div>
      ${ya
        ? h`<p>Entrega <a class="mono" href="/envios/${ya.id}">${ya.numero}</a> · ${NOMBRE_ESTADO_ENTREGA[ya.estado as EstadoEntrega] ?? ya.estado} · ${ya.fecha}</p>`
        : vende(c) ? h`<div class="acciones"><a class="btn" href="/envios/nueva?venta=${v.id}">${ico("plus", 16)} Crear entrega</a></div>` : h`<p class="ayuda-texto">Sin entrega.</p>`}
      ${zs.length
        ? h`<form method="post" action="/ventas/${v.id}/envio" class="form">
            ${selector({ nombre: "zona_id", etiqueta: "Cobrar el envío a", opciones: zs.map((z): [string, string] => [z.id, `${z.nombre} · ${formatoDinero(z.tarifa)} + ITBMS`]), valor: zs[0]!.id })}
            <div class="campo" style="align-self:end"><button class="btn">${ico("plus", 16)} Poner el envío</button></div>
          </form><p class="ayuda-texto">Agrega la línea «Envío · zona» con la tarifa de la zona. Si ya había un envío, lo cambia.</p>`
        : ""}
    </section>`;
  }
  const cuerpoDoc = editable
    ? h`${totales(v)}${await formVenta(c, { url: `/ventas/${v.id}`, v: { contacto_id: v.contacto_id, nota: v.nota, lineas: lineasAForm(v.lineas) }, ...(error ? { error } : {}), nuevo: false })}`
    : h`${tablaLineas(v.lineas)}${totales(v)}${v.nota ? h`<section class="tarjeta"><p>${v.nota}</p></section>` : ""}${error ? aviso(error, "bad") : ""}`;
  const cancelar = ["cotizacion", "enviada", "confirmada"].includes(v.estado) && vende(c)
    ? h`<details class="tarjeta"><summary>${ico("ban", 16)} Cancelar esta venta</summary>
        <form method="post" action="/ventas/${v.id}/estado" class="form" style="margin-top:12px"><input type="hidden" name="estado" value="cancelada">
          ${campo({ nombre: "motivo", etiqueta: "¿Por qué se cancela?", requerido: true, ancho: true })}
          <div class="ancho acciones"><button class="btn btn-peligro">Cancelar la venta</button></div></form></details>`
    : "";
  return pagina(c.get("marco"), { titulo: `${v.estado === "cotizacion" || v.estado === "enviada" ? "Cotización" : "Venta"} ${v.numero}`, activo: "ventas", ruta: `/ventas/${v.id}`, migas: [{ etiqueta: "Ventas", ruta: "/ventas" }, { etiqueta: v.numero }], cuerpo: h`${cabeza}${datos}${cuerpoDoc}${entrega}${cancelar}` });
}

const verVenta = async (c: C, vid: string) => datosDe<VentaCompleta>(await correrAccion(c, "ventas.ver", { id: vid }));

ventas.get("/ventas/:id/pdf", async (c) => bajarPdf(await correrAccion(c, "ventas.pdf", { id: c.req.param("id") })) ?? c.notFound());

ventas.get("/ventas/:id", async (c) => {
  const v = await verVenta(c, c.req.param("id"));
  if (!v) return c.notFound();
  return html(c, await fichaVenta(c, v));
});

ventas.post("/ventas/:id", async (c) => {
  const vid = c.req.param("id");
  const { args } = entradaVenta(await formulario(c));
  const r = await correrAccion(c, "ventas.actualizar", { id: vid, ...args });
  if (r.ok) {
    avisar(c, "Cotización guardada.");
    return ir(c, `/ventas/${vid}`);
  }
  const v = await verVenta(c, vid);
  if (!v) return c.notFound();
  return html(c, await fichaVenta(c, v, r.mensaje), 422);
});

ventas.post("/ventas/:id/estado", async (c) => {
  const vid = c.req.param("id");
  const b = await formulario(c);
  const r = await correrAccion(c, "ventas.cambiar_estado", { id: vid, estado: txt(b, "estado"), ...(txt(b, "motivo") ? { motivo: txt(b, "motivo") } : {}) });
  avisar(c, r.ok ? "Listo." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/ventas/${vid}`);
});

ventas.post("/ventas/:id/envio", async (c) => {
  const vid = c.req.param("id");
  const b = await formulario(c);
  const r = await correrAccion(c, "envios.cargar_en_venta", { venta_id: vid, zona_id: txt(b, "zona_id") ?? "" });
  avisar(c, r.ok ? "Envío puesto en la cotización." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/ventas/${vid}`);
});

ventas.post("/ventas/:id/facturar", async (c) => {
  const vid = c.req.param("id");
  const r = await correrAccion(c, "ventas.facturar", { id: vid });
  const d = datosDe<{ id: string }>(r);
  if (d) {
    avisar(c, facturaHoy(c) ? "Borrador de factura listo. Revíselo y emítalo." : "Borrador de factura listo. Caja o Gerencia lo emite.");
    return ir(c, `/facturas/${d.id}`);
  }
  avisar(c, r.ok ? "Listo." : r.mensaje, "bad");
  return ir(c, `/ventas/${vid}`);
});

// ── Igualas ────────────────────────────────────────────────────────────────
type FilaIguala = Iguala & { cliente: string; servicio: string; precio_texto: string; cantidad_texto: string };

const ESTADO_IGUALA: Record<Iguala["estado"], [string, "ok" | "warn" | "dim"]> = { activa: ["Activa", "ok"], pausada: ["Pausada", "warn"], terminada: ["Terminada", "dim"] };

function siguientePeriodo(hoy: string): string {
  const y = Number(hoy.slice(0, 4));
  const m = Number(hoy.slice(5, 7));
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

ventas.get("/igualas", async (c) => {
  const db = c.get("db");
  const d = datosDe<{ filas: FilaIguala[]; mensual_texto: string }>(await correrAccion(c, "igualas.buscar", {})) ?? { filas: [], mensual_texto: "$0.00" };
  const hoy = hoyPanama();
  const esteMes = hoy.slice(0, 7);
  const ultimos = await todos<{ periodo: string; n: number; borradores: number }>(
    db,
    "SELECT periodo, COUNT(*) AS n, SUM(CASE WHEN estado = 'borrador' THEN 1 ELSE 0 END) AS borradores FROM facturas WHERE origen_tipo = 'iguala' AND estado IN ('borrador', 'publicada') GROUP BY periodo ORDER BY periodo DESC LIMIT 6",
  );
  const facturar = facturaHoy(c) && moduloEncendido(c.get("marco").empresa, "facturacion")
    ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("calendar", 18)} Facturar un mes</div>
        <form method="post" action="/igualas/facturar" class="form">
          ${selector({ nombre: "periodo", etiqueta: "Mes que se cobra", opciones: [[esteMes, nombrePeriodo(esteMes)], [siguientePeriodo(hoy), nombrePeriodo(siguientePeriodo(hoy))]], valor: esteMes })}
          <div class="campo" style="align-self:end"><button class="btn btn-primario">${ico("receipt-text", 16)} Crear los borradores</button></div>
        </form>
        <p class="ayuda-texto">Crea una factura en borrador por cada iguala activa a la que le toca ese mes. Nunca dos veces el mismo mes. Después las revisa y las publica todas juntas.</p>
        ${ultimos.length ? h`<ul class="lista-simple">${ultimos.map((u) => h`<li><b>${nombrePeriodo(u.periodo)}</b>: ${u.n} factura${u.n === 1 ? "" : "s"}${u.borradores ? h` · <a href="/igualas/mes/${u.periodo}">${u.borradores} por publicar</a>` : " · publicadas"}</li>`)}</ul>` : ""}
      </section>`
    : "";
  const lista = d.filas.length
    ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
        <thead><tr><th>Cliente</th><th>Servicio</th><th class="num">Precio (sin impuesto)</th><th>Desde</th><th>Estado</th></tr></thead>
        <tbody>${d.filas.map((i) => h`<tr>
          <td data-label=""><a class="fila-enlace" href="/igualas/${i.id}">${i.cliente}</a></td>
          <td data-label="Servicio">${i.descripcion || i.servicio}</td>
          <td data-label="Precio" class="num">${i.precio_texto}${i.periodicidad !== "mensual" ? h` <span class="apagado">/${i.periodicidad}</span>` : ""}</td>
          <td data-label="Desde">${fechaCorta(i.inicio)}${i.fin ? ` → ${i.fin}` : ""}</td>
          <td data-label="Estado">${insignia(ESTADO_IGUALA[i.estado][0], ESTADO_IGUALA[i.estado][1])}</td></tr>`)}</tbody></table></div>
      <p class="ayuda-texto">Igualas mensuales activas: <b class="mono">${d.mensual_texto}</b> al mes, sin impuesto.</p>`
    : vacio("calendar", "Todavía no hay igualas", "Una iguala es un servicio que se le cobra cada mes al mismo cliente.", mandan(c) ? h`<a class="btn btn-primario" href="/igualas/nueva">${ico("plus", 16)} Nueva iguala</a>` : undefined);
  const cuerpo = h`${mandan(c) && d.filas.length ? h`<div class="barra-lista"><a class="btn btn-primario" href="/igualas/nueva">${ico("plus", 16)} Nueva iguala</a></div>` : ""}${facturar}${lista}`;
  return html(c, pagina(c.get("marco"), { titulo: "Igualas", activo: "ventas", ruta: "/igualas", migas: [{ etiqueta: "Ventas", ruta: "/ventas" }, { etiqueta: "Igualas" }], cuerpo }));
});

ventas.post("/igualas/facturar", async (c) => {
  const b = await formulario(c);
  const periodo = txt(b, "periodo") ?? "";
  const r = await correrAccion(c, "igualas.facturar_mes", { periodo });
  const d = datosDe<{ creadas: unknown[]; omitidas: unknown[]; total_texto: string }>(r);
  if (d) {
    avisar(c, d.creadas.length ? `${d.creadas.length} borrador${d.creadas.length === 1 ? "" : "es"} creado${d.creadas.length === 1 ? "" : "s"} por ${d.total_texto}. Revíselos y emítalos.` : "No había igualas por facturar ese mes (o ya estaban facturadas).");
    return ir(c, d.creadas.length ? `/igualas/mes/${periodo}` : "/igualas");
  }
  avisar(c, r.ok ? "Listo." : r.mensaje, "bad");
  return ir(c, "/igualas");
});

ventas.get("/igualas/mes/:periodo", async (c) => {
  const periodo = c.req.param("periodo");
  if (!/^\d{4}-\d{2}$/.test(periodo)) return c.notFound();
  const { filas, total } = datosDe<{ filas: { id: string; numero: string | null; estado: string; total: number; cliente: string }[]; total: number }>(await correrAccion(c, "igualas.facturas", { periodo })) ?? { filas: [], total: 0 };
  const borradores = filas.filter((f) => f.estado === "borrador");
  const cuerpo = h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
      <thead><tr><th>Cliente</th><th>Factura</th><th class="num">Total (con impuesto)</th></tr></thead>
      <tbody>${filas.map((f) => h`<tr><td data-label=""><a class="fila-enlace" href="/facturas/${f.id}">${f.cliente}</a></td><td data-label="Factura" class="mono">${f.numero ?? insignia("Borrador", "dim")}</td><td data-label="Total" class="num">${formatoDinero(f.total)}</td></tr>`)}</tbody>
    </table></div>
    <p class="ayuda-texto">Total de ${nombrePeriodo(periodo)}: <b class="mono">${formatoDinero(total)}</b></p>
    ${borradores.length && facturaHoy(c)
      ? h`<form method="post" action="/igualas/mes/${periodo}/publicar" class="acciones">${borradores.map((f) => h`<input type="hidden" name="ids" value="${f.id}">`)}
          <button class="btn btn-primario">${ico("send", 16)} Emitir ${borradores.length} factura${borradores.length === 1 ? "" : "s"}</button></form>
          <p class="ayuda-texto">Al emitirlas reciben su número en orden y ya no se cambian. Si una está mal, ábrala y corríjala antes.</p>`
      : ""}`;
  return html(c, pagina(c.get("marco"), { titulo: `Igualas de ${nombrePeriodo(periodo)}`, activo: "ventas", ruta: "/igualas", migas: [{ etiqueta: "Igualas", ruta: "/igualas" }, { etiqueta: nombrePeriodo(periodo) }], cuerpo }));
});

ventas.post("/igualas/mes/:periodo/publicar", async (c) => {
  const periodo = c.req.param("periodo");
  const b = await formulario(c);
  const v = b.ids;
  const ids = (Array.isArray(v) ? v : v ? [v] : []).filter((x): x is string => typeof x === "string");
  const r = await correrAccion(c, "facturas.publicar_lote", { ids });
  const d = datosDe<{ publicadas: { numero: string }[]; fallidas: { motivo: string }[] }>(r);
  if (r.ok && "porConfirmar" in r) avisar(c, `Quedó por confirmar: ${r.porConfirmar.resumen}`);
  else if (d) avisar(c, `${d.publicadas.length} emitida${d.publicadas.length === 1 ? "" : "s"}${d.publicadas.length ? ` (${d.publicadas[0]!.numero} a ${d.publicadas.at(-1)!.numero})` : ""}.${d.fallidas.length ? ` ${d.fallidas.length} no: ${d.fallidas[0]!.motivo}` : ""}`, d.fallidas.length ? "bad" : "ok");
  else avisar(c, r.ok ? "Listo." : r.mensaje, "bad");
  return ir(c, `/igualas/mes/${periodo}`);
});

async function formIguala(c: C, o: { url: string; v: Partial<Iguala> & { precio_txt?: string }; error?: string; nueva: boolean }): Promise<Html> {
  const db = c.get("db");
  const [clientes, servicios] = await Promise.all([
    clientesParaSelector(db),
    todos<{ id: string; nombre: string; precio: number }>(db, "SELECT id, nombre, precio FROM articulos WHERE activo = 1 AND tipo IN ('iguala', 'servicio') ORDER BY nombre COLLATE NOCASE"),
  ]);
  const hoy = hoyPanama();
  return h`<form method="post" action="${o.url}" class="form tarjeta">
    ${o.nueva
      ? h`${selectorContacto(clientes, o.v.contacto_id)}
          ${servicios.length
            ? selector({ nombre: "articulo_id", etiqueta: "Servicio", opciones: servicios.map((s) => [s.id, `${s.nombre} — ${formatoDinero(s.precio)}`]), valor: o.v.articulo_id ?? null })
            : h`<div class="campo">${aviso(h`Cree primero el servicio en <a href="/articulos/nuevo?tipo=iguala">Productos y servicios</a>.`, "warn")}</div>`}
          ${campo({ nombre: "inicio", etiqueta: "Primer mes que se cobra", tipo: "month", valor: o.v.inicio ?? siguientePeriodo(hoy), requerido: true })}`
      : ""}
    ${campo({ nombre: "precio", etiqueta: "Precio al mes, sin impuesto ($)", valor: o.v.precio_txt ?? dolares(o.v.precio), inputmode: "decimal", ayuda: "Vacío: el precio del servicio. Puede ser distinto para cada cliente." })}
    ${campo({ nombre: "descripcion", etiqueta: "Cómo sale en la factura", valor: o.v.descripcion, placeholder: "Vacío: el nombre del servicio" })}
    ${campo({ nombre: "dias_credito", etiqueta: "Días para pagar", valor: String(o.v.dias_credito ?? 15), inputmode: "numeric" })}
    ${campo({ nombre: "fin", etiqueta: "Último mes (opcional)", tipo: "month", valor: o.v.fin ?? "" })}
    ${!o.nueva ? selector({ nombre: "estado", etiqueta: "Estado", opciones: [["activa", "Activa"], ["pausada", "Pausada (no se factura)"], ["terminada", "Terminada"]], valor: o.v.estado ?? "activa" }) : ""}
    ${o.error ? h`<div class="ancho">${aviso(o.error, "bad")}</div>` : ""}
    ${mandan(c) ? h`<div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} ${o.nueva ? "Crear iguala" : "Guardar cambios"}</button><a class="btn" href="/igualas">Cancelar</a></div>` : h`<p class="ancho ayuda-texto">Solo Gerencia y Administración cambian igualas.</p>`}
  </form>`;
}

ventas.get("/igualas/nueva", async (c) => {
  if (!mandan(c)) return c.redirect("/igualas", 302);
  const cuerpo = await formIguala(c, { url: "/igualas/nueva", v: { contacto_id: c.req.query("contacto") ?? "" }, nueva: true });
  return html(c, pagina(c.get("marco"), { titulo: "Nueva iguala", activo: "ventas", ruta: "/igualas", migas: [{ etiqueta: "Igualas", ruta: "/igualas" }, { etiqueta: "Nueva" }], cuerpo }));
});

ventas.post("/igualas/nueva", async (c) => {
  const b = await formulario(c);
  const args = {
    contacto_id: txt(b, "contacto_id") ?? "",
    articulo_id: txt(b, "articulo_id") ?? "",
    inicio: txt(b, "inicio") ?? "",
    ...(txt(b, "precio") ? { precio: txt(b, "precio") } : {}),
    ...(txt(b, "descripcion") ? { descripcion: txt(b, "descripcion") } : {}),
    ...(txt(b, "dias_credito") ? { dias_credito: Number(txt(b, "dias_credito")) } : {}),
    ...(txt(b, "fin") ? { fin: txt(b, "fin") } : {}),
  };
  const r = await correrAccion(c, "igualas.crear", args);
  const d = datosDe<{ id: string }>(r);
  if (d) {
    avisar(c, "Iguala creada.");
    return ir(c, "/igualas");
  }
  const cuerpo = await formIguala(c, { url: "/igualas/nueva", v: { contacto_id: args.contacto_id, articulo_id: args.articulo_id, inicio: args.inicio, precio_txt: txt(b, "precio") ?? "", descripcion: txt(b, "descripcion") ?? "" }, error: r.ok ? "" : r.mensaje, nueva: true });
  return html(c, pagina(c.get("marco"), { titulo: "Nueva iguala", activo: "ventas", ruta: "/igualas", migas: [{ etiqueta: "Igualas", ruta: "/igualas" }, { etiqueta: "Nueva" }], cuerpo }), 422);
});

ventas.get("/igualas/:id", async (c) => {
  const d = datosDe<{ filas: FilaIguala[] }>(await correrAccion(c, "igualas.buscar", {}));
  const i = d?.filas.find((x) => x.id === c.req.param("id"));
  if (!i) return c.notFound();
  const facturas = await todos<{ id: string; numero: string | null; periodo: string; estado: string; total: number }>(
    c.get("db"),
    "SELECT id, numero, periodo, estado, total FROM facturas WHERE origen_tipo = 'iguala' AND origen_id = ? ORDER BY periodo DESC LIMIT 24",
    i.id,
  );
  const cuerpo = h`<div class="ficha-cabeza"><div class="acciones">${insignia(ESTADO_IGUALA[i.estado][0], ESTADO_IGUALA[i.estado][1])} <span>${i.servicio}</span></div></div>
    ${await formIguala(c, { url: `/igualas/${i.id}`, v: i, nueva: false })}
    <section class="tarjeta"><div class="tarjeta-titulo">${ico("receipt-text", 18)} Facturas de esta iguala</div>
      ${facturas.length ? h`<ul class="lista-simple">${facturas.map((f) => h`<li><a href="/facturas/${f.id}">${nombrePeriodo(f.periodo)}</a> · <span class="mono">${f.numero ?? "borrador"}</span> · ${formatoDinero(f.total)} ${f.estado !== "publicada" && f.estado !== "borrador" ? insignia(f.estado, "dim") : ""}</li>`)}</ul>` : h`<p class="ayuda-texto">Aún no se ha facturado.</p>`}
    </section>`;
  return html(c, pagina(c.get("marco"), { titulo: `Iguala de ${i.cliente}`, activo: "ventas", ruta: "/igualas", migas: [{ etiqueta: "Igualas", ruta: "/igualas" }, { etiqueta: i.cliente }], cuerpo }));
});

ventas.post("/igualas/:id", async (c) => {
  const iid = c.req.param("id");
  const b = await formulario(c);
  const r = await correrAccion(c, "igualas.actualizar", {
    id: iid,
    ...(txt(b, "precio") ? { precio: txt(b, "precio") } : {}),
    descripcion: txt(b, "descripcion") ?? "",
    ...(txt(b, "dias_credito") ? { dias_credito: Number(txt(b, "dias_credito")) } : {}),
    fin: txt(b, "fin") || null,
    ...(txt(b, "estado") ? { estado: txt(b, "estado") } : {}),
  });
  avisar(c, r.ok ? "Iguala guardada. Lo ya facturado no cambia." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/igualas/${iid}`);
});
