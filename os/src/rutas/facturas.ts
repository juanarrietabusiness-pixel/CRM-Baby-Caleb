import { Hono } from "hono";
import type { App, C } from "./comun";
import { avisar, bajarPdf, correrAccion, datosDe, formulario, html, ir, paginaDe, txt, valores } from "./comun";
import { h, ico, raw, type Html } from "../ui/html";
import { pagina, paginaSuelta } from "../ui/layout";
import { aviso, campo, columnaOrden, insignia, paginador, selector, vacio, fechaCorta } from "../ui/componentes";
import { editorLineas, lineasAForm, lineasDelForm, selectorContacto, tablaLineas, totales, type ArticuloOpcion, type LineaForm } from "../ui/documentos";
import { exigirModulo } from "../nucleo/empresa";
import { hoyPanama, todos } from "../nucleo/db";
import { formatoDinero } from "../nucleo/dinero";
import { METODOS, NOMBRE_METODO, VALIDAN, type Cobro, type EstadoPago, type FacturaCompleta } from "../acciones/facturacion";
import { ajustesFacturacion } from "../acciones/sistema";
import { docFactura } from "../ui/impreso";
import { whatsappFactura } from "../acciones/facturar";
import { ajustesFe } from "../fe/pac";
import { jsonSeguro } from "../nucleo/db";
import { sqlDelModo } from "../nucleo/giro";
import type { Modo } from "../nucleo/modulos";

export const facturas = new Hono<App>();

for (const ruta of ["/facturas", "/facturas/*", "/cobros", "/cobros/*"]) {
  facturas.use(ruta, async (c, next) => {
    exigirModulo(c.get("marco").empresa, "facturacion");
    await next();
  });
}

const rol = (c: C) => c.get("marco").usuario.rol;
const creaFacturas = (c: C) => ["vendedor", "caja", "gerencia", "administrador"].includes(rol(c));
const publica = (c: C) => ["caja", "gerencia", "administrador"].includes(rol(c));
const valida = (c: C) => (VALIDAN as readonly string[]).includes(rol(c));

export async function clientesParaSelector(db: D1Database) {
  return todos<{ id: string; nombre: string }>(db, "SELECT id, nombre FROM contactos WHERE archivado = 0 AND es_cliente = 1 ORDER BY nombre COLLATE NOCASE LIMIT 1000");
}
export async function articulosParaSelector(db: D1Database, modo: Modo) {
  return todos<ArticuloOpcion>(db, `SELECT id, nombre, precio, impuesto, descripcion, codigo FROM articulos WHERE activo = 1 AND ${sqlDelModo(modo)} ORDER BY nombre COLLATE NOCASE LIMIT 1000`);
}

const ESTADO_PAGO: Record<EstadoPago, [string, "ok" | "warn" | "bad" | "info" | "dim"]> = {
  pagada: ["Pagada", "ok"],
  parcial: ["Pago parcial", "info"],
  pendiente: ["Por cobrar", "warn"],
  vencida: ["Vencida", "bad"],
  na: ["", "dim"],
};

export function insigniaFactura(f: { estado: string; estado_pago: EstadoPago; tipo: string }): Html {
  if (f.estado === "borrador") return insignia("Borrador", "dim");
  if (f.estado === "anulada") return insignia("Anulada", "bad");
  if (f.estado === "descartada") return insignia("Descartada", "dim");
  if (f.tipo === "nota_credito") return insignia("Nota de crédito", "naranja");
  const [t, tono] = ESTADO_PAGO[f.estado_pago];
  return insignia(t, tono);
}

const VISTAS: [string, string][] = [
  ["todas", "Todas"],
  ["por_cobrar", "Por cobrar"],
  ["vencidas", "Vencidas"],
  ["borradores", "Borradores"],
  ["pagadas", "Pagadas"],
  ["notas_credito", "Notas de crédito"],
  ["anuladas", "Anuladas"],
];

type FilaFactura = FacturaCompleta & { cliente: string };
const ORDENES = ["fecha", "vence", "cliente", "total", "saldo", "numero"].flatMap((k) => [k, `-${k}`]);

facturas.get("/facturas", async (c) => {
  const marco = c.get("marco");
  const vq = c.req.query("vista") ?? "todas";
  const vista = VISTAS.some(([k]) => k === vq) ? vq : "todas";
  const texto = c.req.query("q")?.slice(0, 100) || undefined;
  const pag = paginaDe(c);
  const orden = ORDENES.includes(c.req.query("orden") ?? "") ? c.req.query("orden")! : "";
  const d = datosDe<{ total: number; saldo_total: number; filas: FilaFactura[] }>(
    await correrAccion(c, "facturas.buscar", { vista, ...(texto ? { texto } : {}), ...(orden ? { orden } : {}), pagina: pag, por_pagina: 50 }),
  ) ?? { total: 0, saldo_total: 0, filas: [] };
  const base = (v: string, o = orden) => `/facturas?vista=${v}${texto ? `&q=${encodeURIComponent(texto)}` : ""}${o ? `&orden=${o}` : ""}`;
  const th = (k: string, t: string, clase = "") => columnaOrden(k, t, orden, (o) => base(vista, o), clase);
  const marcar = creaFacturas(c) && d.filas.length > 0;
  const barra = h`<div class="barra-lista">
    ${creaFacturas(c) ? h`<a class="btn btn-primario" href="/facturas/nueva">${ico("plus", 16)} Nueva factura</a>
      <a class="btn" href="/facturas/repetir">${ico("copy", 16)} Repetir las del mes pasado</a>` : ""}
    <form class="buscar" method="get" action="/facturas" role="search">
      <input type="hidden" name="vista" value="${vista}">
      <input name="q" value="${texto ?? ""}" placeholder="Número de factura o cliente" aria-label="Buscar facturas">
      <button class="btn btn-icono" aria-label="Buscar">${ico("search", 18)}</button>
    </form>
  </div>
  <div class="chips" role="group" aria-label="Vista">${VISTAS.map(([k, t]) => h`<a class="chip" href="${base(k)}" aria-current="${vista === k}">${t}</a>`)}</div>
  ${d.saldo_total > 0 ? h`<p class="ayuda-texto">Por cobrar en esta vista: <b class="mono">${formatoDinero(d.saldo_total)}</b>${vista === "vencidas" && creaFacturas(c) ? h` · <a href="/facturas/recordar">Recordarles a todos</a>` : ""}</p>` : ""}
  ${marcar ? h`<form method="post" action="/facturas/varias" id="varias" class="tarjeta barra-varias barra-aparece" data-marcar>
      <span><b data-marcadas>0</b> marcadas</span>
      <div class="acciones">
        ${publica(c) && (vista === "todas" || vista === "borradores") ? h`<button class="btn" name="hacer" value="publicar" data-confirmar="¿Emitir las {n} marcadas? Cada una recibe su número y ya no se cambia." data-ocupado="Emitiendo…">${ico("check", 16)} Emitir</button>` : ""}
        ${vista !== "borradores" ? h`<button class="btn" name="hacer" value="enviar" data-confirmar="¿Mandarles su factura a los {n} marcados?" data-ocupado="Enviando…">${ico("send", 16)} Enviar</button>
        <button class="btn" name="hacer" value="recordar" data-con-marcadas data-ocupado="Un momento…">${ico("bell", 16)} Recordar pago</button>` : ""}
      </div></form>` : ""}`;
  const lista = d.filas.length
    ? h`<div class="lista-lado" data-lado><div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
        <thead><tr>${marcar ? h`<th class="marca"><input type="checkbox" form="varias" data-marcar-todas aria-label="Marcar todas"></th>` : ""}${th("numero", "Número")}${th("cliente", "Cliente")}${th("fecha", "Fecha", "extra")}${th("vence", "Vence", "extra avz")}${th("total", "Total", "num extra")}${th("saldo", "Saldo", "num avz")}<th>Estado</th></tr></thead>
        <tbody>${d.filas.map(
          (f) => h`<tr>
            ${marcar ? h`<td class="marca" data-label=""><label class="check"><input type="checkbox" name="ids" value="${f.id}" form="varias" aria-label="Marcar ${f.numero ?? "el borrador"} de ${f.cliente}"></label></td>` : ""}
            <td data-label="Número" class="mono"><a class="fila-enlace" href="/facturas/${f.id}">${f.numero ?? "Borrador"}</a></td>
            <td data-label="">${f.cliente}${f.periodo ? h` <span class="apagado" style="font-size:12px">· iguala ${f.periodo}</span>` : ""}</td>
            <td data-label="Fecha" class="extra">${fechaCorta(f.fecha)}</td>
            <td data-label="Vence" class="extra avz">${fechaCorta(f.tipo === "factura" ? f.vence : "—")}</td>
            <td data-label="Total" class="num extra tc-der">${formatoDinero(f.total)}</td>
            <td data-label="Saldo" class="num avz">${f.estado === "publicada" && f.tipo === "factura" ? formatoDinero(f.saldo) : "—"}</td>
            <td data-label="Estado">${insigniaFactura(f)}</td>
          </tr>`,
        )}</tbody></table></div></div>`
    : vacio("receipt-text", texto || vista !== "todas" ? "Nada en esta vista" : "Todavía no hay facturas", texto || vista !== "todas" ? "Pruebe otra vista o quite la búsqueda." : marco.empresa.modo === "productos" ? "Cree una factura o factúrela desde una venta." : "Cree una factura, factúrela desde una venta o genere las igualas del mes.", creaFacturas(c) ? h`<a class="btn btn-primario" href="/facturas/nueva">${ico("plus", 16)} Nueva factura</a>` : undefined);
  const cuerpo = h`${barra}${lista}${paginador({ total: d.total, pagina: pag, porPagina: 50, base: base(vista) })}`;
  return html(c, pagina(marco, { titulo: "Facturas", activo: "facturacion", ruta: vista === "todas" ? "/facturas" : `/facturas?vista=${vista}`, migas: [{ etiqueta: "Facturar", ruta: "/facturas" }, { etiqueta: VISTAS.find(([k]) => k === vista)![1] }], cuerpo }));
});

async function formFactura(c: C, o: { url: string; v: { contacto_id?: string; fecha?: string; dias_credito?: string; nota?: string; lineas: LineaForm[] }; errores?: Record<string, string>; nuevo: boolean }): Promise<Html> {
  const db = c.get("db");
  const [clientes, arts] = await Promise.all([clientesParaSelector(db), articulosParaSelector(db, c.get("marco").empresa.modo)]);
  const e = o.errores ?? {};
  const dias = o.v.dias_credito ?? String(ajustesFacturacion(c.get("marco").empresa).dias_credito);
  return h`<form method="post" action="${o.url}" class="form tarjeta">
    ${clientes.length ? selectorContacto(clientes, o.v.contacto_id, { error: e.contacto_id }) : h`<div class="ancho">${aviso(h`Primero cree un cliente en <a href="/contactos/nuevo">Contactos</a> (marcado como cliente).`, "warn")}</div>`}
    ${campo({ nombre: "fecha", etiqueta: "Fecha", tipo: "date", valor: o.v.fecha ?? hoyPanama(), error: e.fecha })}
    ${campo({ nombre: "dias_credito", etiqueta: "Días para pagar", valor: dias, inputmode: "numeric", error: e.dias_credito })}
    ${editorLineas(arts, o.v.lineas, e.lineas, {}, c.get("marco").empresa.modo)}
    ${campo({ nombre: "nota", etiqueta: "Nota (sale en la factura)", tipo: "textarea", ancho: true, valor: o.v.nota })}
    ${e._ ? h`<div class="ancho">${aviso(e._, "bad")}</div>` : ""}
    <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} ${o.nuevo ? "Guardar borrador" : "Guardar cambios"}</button><a class="btn" href="/facturas">Cancelar</a></div>
    <p class="ancho ayuda-texto">Se guarda como <b>borrador</b>: no tiene número y se puede cambiar. Al emitirla recibe su número y ya no se modifica.</p>
  </form>`;
}

function errDe(r: { ok: false; mensaje: string; campos?: Record<string, string> }): Record<string, string> {
  if (!r.campos) return { _: r.mensaje };
  const c: Record<string, string> = {};
  for (const [k, v] of Object.entries(r.campos)) c[k.startsWith("lineas") ? "lineas" : k] = k.startsWith("lineas") ? `${r.mensaje}` : v;
  return c;
}

function entradaFactura(b: Awaited<ReturnType<typeof formulario>>) {
  const { entrada, form } = lineasDelForm(b);
  const dias = Number(txt(b, "dias_credito"));
  const args = {
    contacto_id: txt(b, "contacto_id") ?? "",
    ...(txt(b, "fecha") ? { fecha: txt(b, "fecha") } : {}),
    ...(Number.isInteger(dias) && txt(b, "dias_credito") !== "" ? { dias_credito: dias } : {}),
    ...(txt(b, "nota") ? { nota: txt(b, "nota") } : {}),
    lineas: entrada,
  };
  return { args, v: { contacto_id: args.contacto_id, fecha: txt(b, "fecha"), dias_credito: txt(b, "dias_credito"), nota: txt(b, "nota"), lineas: form } };
}

async function fichaFactura(c: C, f: FacturaCompleta, errores?: Record<string, string>): Promise<Html> {
  const marco = c.get("marco");
  const esNC = f.tipo === "nota_credito";
  const titulo = f.numero ? `${esNC ? "Nota de crédito" : "Factura"} ${f.numero}` : "Factura (borrador)";
  const cabeza = h`<div class="ficha-cabeza">
    <div class="acciones">${insigniaFactura(f)} ${f.es_comprobante && f.estado === "publicada" ? insignia("Comprobante · sin CUFE", "dim") : ""} ${f.cufe ? (f.fe_estado === "simulada" ? insignia("CUFE simulado · sin validez fiscal", "warn") : insignia(`CUFE ${f.cufe.slice(0, 12)}…`, "ok")) : ""}</div>
    <div class="acciones">
      ${f.estado === "publicada" && !f.cufe && ajustesFe(marco.empresa.ajustes.fe).proveedor !== "ninguno" && ["caja", "gerencia", "administrador"].includes(rol(c)) ? h`<form method="post" action="/facturas/${f.id}/fe"><button class="btn">${ico("send", 16)} Enviar a la DGI</button></form>` : ""}
      ${f.estado !== "borrador" ? h`<a class="btn" href="/facturas/${f.id}/imprimir" target="_blank" rel="noopener" data-hx-boost="false">${ico("printer", 16)} Imprimir</a><a class="btn" href="/facturas/${f.id}/pdf" data-hx-boost="false" download>${ico("download", 16)} PDF</a>` : ""}
      ${f.estado === "publicada" && !esNC && creaFacturas(c) ? h`<a class="btn" href="/facturas/nueva?repetir=${f.id}">${ico("copy", 16)} Repetir</a>
        ${f.saldo > 0 && f.vence < hoyPanama() ? h`<a class="btn" href="/facturas/recordar?ids=${f.id}">${ico("bell", 16)} Recordar pago</a>` : ""}
        <form method="post" action="/facturas/${f.id}/enviar"><button class="btn btn-primario" data-ocupado="Enviando…">${ico("send", 16)} Enviar al cliente</button></form>` : ""}
      ${f.estado === "borrador" && publica(c) ? h`<form method="post" action="/facturas/${f.id}/publicar"><button class="btn btn-primario">${ico("send", 16)} Emitir</button></form>` : ""}
    </div>
  </div>`;
  const listo = c.req.method === "GET" && f.estado === "publicada" && !esNC ? c.req.query("listo") : undefined;
  const wa = listo && f.contacto ? await whatsappFactura(c.get("ctx"), f, f.contacto) : null;
  const banda = listo
    ? h`<section class="tarjeta listo"><div>${ico("circle-check", 28)}<div><b>${f.numero} por ${formatoDinero(f.total)}</b><span class="ayuda-texto">${listo === "enviada" ? `Ya le llegó a ${f.contacto?.nombre ?? "su cliente"}.` : wa ? "Falta mandársela: toque el botón y envíe el mensaje." : "Su cliente no tiene celular guardado: póngaselo en su ficha o imprímala."}</span></div></div>
        <div class="acciones">${wa && listo !== "enviada" ? h`<a class="btn btn-primario" href="${wa}" target="_blank" rel="noopener">${ico("message-circle", 16)} Enviar por WhatsApp</a>` : ""}
          <a class="btn" href="/facturas/nueva">${ico("plus", 16)} Hacer otra</a></div></section>`
    : "";
  const datos = h`<section class="tarjeta"><dl class="datos">
    <div><dt>Cliente</dt><dd>${f.contacto ? h`<a href="/contactos/${f.contacto.id}">${f.contacto.nombre}</a>` : "—"}</dd></div>
    <div><dt>Fecha</dt><dd>${f.fecha}</dd></div>
    ${!esNC ? h`<div><dt>Vence</dt><dd>${f.vence}</dd></div>` : ""}
    ${f.periodo ? h`<div><dt>Iguala</dt><dd>${f.periodo}</dd></div>` : ""}
    ${f.factura_origen_id ? h`<div><dt>Corrige</dt><dd><a href="/facturas/${f.factura_origen_id}">la factura original</a></dd></div>` : ""}
    ${f.cufe ? h`<div class="ancho"><dt>CUFE</dt><dd class="mono" style="overflow-wrap:anywhere">${f.cufe}</dd></div>` : ""}
    ${!f.cufe && f.fe_detalle && f.estado === "publicada" ? h`<div class="ancho"><dt>Factura electrónica</dt><dd>${jsonSeguro<{ mensaje?: string }>(f.fe_detalle, {}).mensaje ?? "No salió todavía."}</dd></div>` : ""}
    ${f.motivo ? h`<div class="ancho"><dt>Motivo</dt><dd>${f.motivo}</dd></div>` : ""}
    ${f.nota ? h`<div class="ancho"><dt>Nota</dt><dd>${f.nota}</dd></div>` : ""}
  </dl></section>`;
  const resumen = h`${tablaLineas(f.lineas)}${totales(f, !esNC && f.estado === "publicada" ? [["Cobrado", f.pagado], ...(f.acreditado ? ([["Notas de crédito", f.acreditado]] as [string, number][]) : []), ["Saldo", f.saldo, true]] : [])}`;
  // Borrador: el formulario para editar, y descartar.
  if (f.estado === "borrador") {
    const form = creaFacturas(c)
      ? await formFactura(c, {
          url: `/facturas/${f.id}`,
          v: { contacto_id: f.contacto_id, fecha: f.fecha, dias_credito: String(Math.round((Date.parse(f.vence) - Date.parse(f.fecha)) / 86_400_000)), nota: f.nota, lineas: lineasAForm(f.lineas) },
          ...(errores ? { errores } : {}),
          nuevo: false,
        })
      : resumen;
    const descartar = creaFacturas(c)
      ? h`<details class="tarjeta"><summary>${ico("trash-2", 16)} Descartar este borrador</summary>
          <form method="post" action="/facturas/${f.id}/descartar" class="form" style="margin-top:12px">
            ${campo({ nombre: "motivo", etiqueta: "¿Por qué se descarta?", requerido: true, ancho: true })}
            <div class="ancho acciones"><button class="btn btn-peligro">Descartar</button></div>
          </form></details>`
      : "";
    return pagina(marco, { titulo, activo: "facturacion", ruta: `/facturas/${f.id}`, migas: [{ etiqueta: "Facturas", ruta: "/facturas" }, { etiqueta: titulo }], cuerpo: h`${cabeza}${totales(f)}${form}${descartar}` });
  }
  const debe = f.estado === "publicada" && !esNC && f.saldo > 0;
  const formCobro = debe
    ? h`<section class="tarjeta" id="cobrar"><div class="tarjeta-titulo">${ico("banknote", 18)} Registrar un cobro</div>
        <form method="post" action="/facturas/${f.id}/cobro" class="form">
          ${campo({ nombre: "monto", etiqueta: "Monto ($)", valor: (f.saldo / 100).toFixed(2), inputmode: "decimal", requerido: true, error: errores?.monto })}
          ${selector({ nombre: "metodo", etiqueta: "Cómo pagó", opciones: METODOS.map((m) => [m, NOMBRE_METODO[m]]), valor: "transferencia" })}
          ${campo({ nombre: "referencia", etiqueta: "Referencia", placeholder: "Número de transferencia o Yappy" })}
          ${campo({ nombre: "fecha", etiqueta: "Fecha del pago", tipo: "date", valor: hoyPanama() })}
          ${errores?._cobro ? h`<div class="ancho">${aviso(errores._cobro, "bad")}</div>` : ""}
          <div class="ancho acciones"><button class="btn btn-primario">${ico("check", 16)} ${valida(c) ? "Registrar y confirmar" : "Registrar (lo confirma Caja)"}</button></div>
        </form></section>`
    : "";
  const cobros = f.cobros.length
    ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("banknote", 18)} Cobros</div>${listaCobros(c, f.cobros.map((k) => ({ ...k, cliente: f.contacto?.nombre ?? "", factura_numero: f.numero })), false)}</section>`
    : "";
  const ncs = f.notas_credito.length
    ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("receipt-text", 18)} Notas de crédito</div><ul class="lista-simple">${f.notas_credito.map((n) => h`<li><a href="/facturas/${n.id}" class="mono">${n.numero}</a> · ${n.fecha} · ${formatoDinero(n.total)} — ${n.motivo ?? ""}</li>`)}</ul></section>`
    : "";
  const correcciones =
    f.estado === "publicada" && !esNC && publica(c)
      ? h`<details class="tarjeta"><summary>${ico("undo-2", 16)} Corregir: nota de crédito o anular</summary>
          <p class="ayuda-texto">Una factura emitida no se cambia. Si el monto estaba mal o hay que devolver algo, emita una <b>nota de crédito</b>. Solo se anula si no tiene cobros ni notas y su mes sigue abierto.</p>
          <form method="post" action="/facturas/${f.id}/nota-credito" class="form">
            ${campo({ nombre: "motivo", etiqueta: "Motivo", requerido: true, ancho: true })}
            ${campo({ nombre: "monto", etiqueta: "Monto a acreditar, sin impuesto ($) — vacío: la factura entera", inputmode: "decimal" })}
            <div class="ancho acciones"><button class="btn">${ico("receipt-text", 16)} Emitir nota de crédito</button></div>
          </form>
          ${f.pagado === 0 && f.acreditado === 0 ? h`<form method="post" action="/facturas/${f.id}/anular" class="form" style="margin-top:14px">
            ${campo({ nombre: "motivo", etiqueta: "Motivo para anular", requerido: true, ancho: true })}
            <div class="ancho acciones"><button class="btn btn-peligro">${ico("ban", 16)} Anular la factura</button></div>
          </form>` : ""}
          ${errores?._ ? aviso(errores._, "bad") : ""}
        </details>`
      : "";
  return pagina(marco, { titulo, activo: "facturacion", ruta: `/facturas/${f.id}`, migas: [{ etiqueta: "Facturas", ruta: "/facturas" }, { etiqueta: titulo }], cuerpo: h`${banda}${cabeza}${datos}${resumen}${formCobro}${cobros}${ncs}${correcciones}` });
}

async function verFicha(c: C, fid: string): Promise<FacturaCompleta | null> {
  return datosDe<FacturaCompleta>(await correrAccion(c, "facturas.ver", { id: fid }));
}

facturas.get("/facturas/por-cobrar", async (c) => {
  const d = datosDe<{ total: number; vencido: number; clientes: { contacto_id: string; cliente: string; facturas: number; saldo: number; vencido: number; mas_vieja: string }[] }>(await correrAccion(c, "facturas.por_cobrar", {}));
  const cuerpo = d && d.clientes.length
    ? h`<div class="contadores">
        <div class="contador"><span class="etiqueta">Por cobrar</span><b>${formatoDinero(d.total)}</b></div>
        <div class="contador"><span class="etiqueta">Vencido</span><b style="color:${d.vencido ? "var(--bad)" : "inherit"}">${formatoDinero(d.vencido)}</b></div>
      </div>
      ${d.vencido && creaFacturas(c) ? h`<div class="acciones"><a class="btn btn-primario" href="/facturas/recordar">${ico("bell", 16)} Recordarles a los atrasados</a></div>` : ""}
      <div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
        <thead><tr><th>Cliente</th><th class="num avz">Facturas</th><th class="num">Debe</th><th class="num">Vencido</th><th class="avz">Desde</th><th></th></tr></thead>
        <tbody>${d.clientes.map((x) => h`<tr>
          <td data-label=""><a class="fila-enlace" href="/contactos/${x.contacto_id}">${x.cliente}</a></td>
          <td data-label="Facturas" class="num avz">${x.facturas}</td>
          <td data-label="Debe" class="num tc-der">${formatoDinero(x.saldo)}</td>
          <td data-label="Vencido" class="num">${x.vencido ? formatoDinero(x.vencido) : "—"}</td>
          <td data-label="Desde" class="avz">${fechaCorta(x.mas_vieja)}</td>
          <td data-label="">${x.vencido && creaFacturas(c) ? h`<a class="btn" href="/facturas/recordar?contacto=${x.contacto_id}">${ico("bell", 16)} Recordar</a>` : ""}</td></tr>`)}</tbody></table></div>`
    : vacio("party-popper", "Nadie le debe", "Cuando publique facturas sin cobrar, aquí sale quién debe y cuánto.");
  return html(c, pagina(c.get("marco"), { titulo: "Quién debe", activo: "facturacion", ruta: "/facturas/por-cobrar", migas: [{ etiqueta: "Facturar", ruta: "/facturas" }, { etiqueta: "Quién debe" }], cuerpo }));
});

facturas.get("/facturas/:id", async (c) => {
  const f = await verFicha(c, c.req.param("id"));
  if (!f) return c.notFound();
  return html(c, await fichaFactura(c, f));
});

facturas.post("/facturas/:id", async (c) => {
  const fid = c.req.param("id");
  const { args, v } = entradaFactura(await formulario(c));
  const r = await correrAccion(c, "facturas.actualizar_borrador", { id: fid, ...args });
  if (r.ok) {
    avisar(c, "Borrador guardado.");
    return ir(c, `/facturas/${fid}`);
  }
  if (!(await verFicha(c, fid))) return c.notFound();
  const errores = errDe(r);
  // Se vuelve a enseñar lo que la persona escribió.
  const cuerpo = await formFactura(c, { url: `/facturas/${fid}`, v, errores, nuevo: false });
  return html(c, pagina(c.get("marco"), { titulo: "Factura (borrador)", activo: "facturacion", ruta: `/facturas/${fid}`, migas: [{ etiqueta: "Facturas", ruta: "/facturas" }, { etiqueta: "Borrador" }], cuerpo }), 422);
});

/** Corre una acción sobre una factura y vuelve a su ficha con el resultado. */
async function accionFicha(c: C, fid: string, accion: string, args: Record<string, unknown>, okTexto: (d: Record<string, unknown>) => string, campoError = "_") {
  const r = await correrAccion(c, accion, args);
  if (r.ok && "porConfirmar" in r) {
    avisar(c, `Quedó por confirmar: ${r.porConfirmar.resumen}`);
    return ir(c, `/facturas/${fid}`);
  }
  if (r.ok) {
    avisar(c, okTexto(r.datos as Record<string, unknown>));
    const nueva = (r.datos as { id?: string; tipo?: string }).tipo === "nota_credito" ? (r.datos as { id: string }).id : fid;
    return ir(c, `/facturas/${nueva}`);
  }
  const f = await verFicha(c, fid);
  if (!f) return c.notFound();
  return html(c, await fichaFactura(c, f, { [campoError]: r.mensaje }), r.codigo === "prohibido" ? 403 : 422);
}

facturas.post("/facturas/:id/fe", async (c) => {
  const fid = c.req.param("id");
  const r = await correrAccion(c, "facturas.emitir_fe", { id: fid });
  const d = datosDe<{ ok: boolean; mensaje: string }>(r);
  if (d) avisar(c, d.ok ? `Enviada: ${d.mensaje}` : `No salió: ${d.mensaje} Sigue siendo comprobante.`, d.ok ? "ok" : "bad");
  else avisar(c, r.ok ? "Quedó por confirmar." : r.mensaje, "bad");
  return ir(c, `/facturas/${fid}`);
});

facturas.post("/facturas/:id/publicar", async (c) => {
  const fid = c.req.param("id");
  return accionFicha(c, fid, "facturas.publicar", { id: fid }, (d) => `Factura emitida con el número ${String(d.numero)}.`);
});

facturas.post("/facturas/:id/descartar", async (c) => {
  const fid = c.req.param("id");
  const b = await formulario(c);
  const r = await correrAccion(c, "facturas.descartar_borrador", { id: fid, motivo: txt(b, "motivo") ?? "" });
  avisar(c, r.ok ? "Borrador descartado. No se borró: queda en Anuladas." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, r.ok ? "/facturas?vista=borradores" : `/facturas/${fid}`);
});

facturas.post("/facturas/:id/anular", async (c) => {
  const fid = c.req.param("id");
  const b = await formulario(c);
  return accionFicha(c, fid, "facturas.anular", { id: fid, motivo: txt(b, "motivo") ?? "" }, () => "Factura anulada. Conserva su número y el motivo.");
});

facturas.post("/facturas/:id/nota-credito", async (c) => {
  const fid = c.req.param("id");
  const b = await formulario(c);
  const monto = txt(b, "monto");
  const args = { factura_id: fid, motivo: txt(b, "motivo") ?? "", ...(monto ? { lineas: [{ descripcion: `Crédito: ${txt(b, "motivo") ?? ""}`.slice(0, 200), precio: monto }] } : {}) };
  return accionFicha(c, fid, "facturas.nota_credito", args, (d) => `Nota de crédito ${String(d.numero)} emitida.`);
});

facturas.post("/facturas/:id/cobro", async (c) => {
  const fid = c.req.param("id");
  const b = await formulario(c);
  const args = { factura_id: fid, monto: txt(b, "monto") ?? "", metodo: txt(b, "metodo") ?? "", ...(txt(b, "referencia") ? { referencia: txt(b, "referencia") } : {}), ...(txt(b, "fecha") ? { fecha: txt(b, "fecha") } : {}) };
  return accionFicha(c, fid, "cobros.registrar", args, (d) => String(d.mensaje ?? "Cobro registrado."), "_cobro");
});

// ── Impresión: la factura como documento (también sirve para guardar en PDF) ─
facturas.get("/facturas/:id/imprimir", async (c) => {
  const f = await verFicha(c, c.req.param("id"));
  if (!f || f.estado === "borrador") return c.notFound();
  const e = c.get("marco").empresa;
  return html(c, paginaSuelta(`${f.tipo === "nota_credito" ? "Nota de crédito" : "Factura"} ${f.numero}`, docFactura(e, f, { conLogo: true, volver: `/facturas/${f.id}`, pdf: `/facturas/${f.id}/pdf` }), e.color_acento));
});

facturas.get("/facturas/:id/pdf", async (c) => bajarPdf(await correrAccion(c, "facturas.pdf", { id: c.req.param("id") })) ?? c.notFound());

// ── Cobros ─────────────────────────────────────────────────────────────────
type FilaCobro = Cobro & { cliente: string; factura_numero: string | null };

const ESTADO_COBRO: Record<Cobro["estado"], [string, "warn" | "ok" | "bad" | "dim"]> = {
  propuesto: ["Por confirmar", "warn"],
  validado: ["Confirmado", "ok"],
  rechazado: ["Rechazado", "bad"],
  anulado: ["Anulado", "dim"],
};

function listaCobros(c: C, filas: FilaCobro[], conFactura = true): Html {
  const puede = valida(c);
  return h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
    <thead><tr><th>Recibo</th>${conFactura ? h`<th>Factura</th><th>Cliente</th>` : ""}<th>Fecha</th><th>Método</th><th class="num">Monto</th><th>Estado</th><th>Quién</th><th></th></tr></thead>
    <tbody>${filas.map(
      (k) => h`<tr>
        <td data-label="Recibo" class="mono">${k.estado === "propuesto" && puede && conFactura ? h`<label class="check"><input type="checkbox" name="ids" value="${k.id}" form="varias" aria-label="Marcar el cobro de ${k.cliente}"> ${k.numero ?? ""}</label>` : k.numero ?? "—"}</td>
        ${conFactura ? h`<td data-label="Factura" class="mono"><a class="fila-enlace" href="/facturas/${k.factura_id}">${k.factura_numero ?? ""}</a></td><td data-label="">${k.cliente}</td>` : ""}
        <td data-label="Fecha">${fechaCorta(k.fecha)}</td>
        <td data-label="Método">${NOMBRE_METODO[k.metodo]}${k.referencia ? h` <span class="apagado mono">${k.referencia}</span>` : ""}${k.archivo_id && rol(c) !== "vendedor" ? h` <a href="/archivos/${k.archivo_id}" target="_blank" rel="noopener" hx-boost="false">Ver comprobante</a>` : ""}</td>
        <td data-label="Monto" class="num">${formatoDinero(k.monto)}</td>
        <td data-label="Estado">${insignia(ESTADO_COBRO[k.estado][0], ESTADO_COBRO[k.estado][1])}${k.motivo ? h` <span class="apagado" style="font-size:12px">${k.motivo}</span>` : ""}</td>
        <td data-label="Quién"><span style="font-size:13px">${k.quien_propuso}${k.quien_valido ? h` → ${k.quien_valido}` : ""}</span></td>
        <td data-label="">${
          k.estado === "propuesto" && puede
            ? h`<div class="acciones">
                <form method="post" action="/cobros/${k.id}/validar"><button class="btn btn-primario">${ico("check", 16)} Confirmar</button></form>
                <details><summary class="btn">${ico("x", 16)} Rechazar</summary><form method="post" action="/cobros/${k.id}/rechazar" class="acciones" style="margin-top:8px">
                  <label class="sr-only" for="m-${k.id}">Motivo</label><input id="m-${k.id}" name="motivo" required placeholder="¿Por qué?"><button class="btn btn-peligro">Rechazar</button></form></details>
              </div>`
            : k.estado === "validado" && (rol(c) === "gerencia" || rol(c) === "administrador")
              ? h`<details><summary class="btn">${ico("undo-2", 16)} Anular</summary><form method="post" action="/cobros/${k.id}/anular" class="acciones" style="margin-top:8px">
                  <label class="sr-only" for="a-${k.id}">Motivo</label><input id="a-${k.id}" name="motivo" required placeholder="p. ej. el cheque rebotó"><button class="btn btn-peligro">Anular</button></form></details>`
              : ""
        }</td>
      </tr>`,
    )}</tbody></table></div>`;
}

const ESTADOS_COBRO: [string, string][] = [["propuesto", "Por confirmar"], ["validado", "Confirmados"], ["rechazado", "Rechazados"], ["anulado", "Anulados"], ["", "Todos"]];

facturas.get("/cobros", async (c) => {
  const eq = c.req.query("estado") ?? "propuesto";
  const estado = ESTADOS_COBRO.some(([k]) => k === eq) ? eq : "propuesto";
  const d = datosDe<{ filas: FilaCobro[] }>(await correrAccion(c, "cobros.buscar", { ...(estado ? { estado } : {}), pagina: paginaDe(c) })) ?? { filas: [] };
  const cuerpo = h`<div class="chips" role="group" aria-label="Estado">${ESTADOS_COBRO.map(([k, t]) => h`<a class="chip" href="/cobros${k ? `?estado=${k}` : "?estado="}" aria-current="${estado === k}">${t}</a>`)}</div>
    ${estado === "propuesto" ? h`<p class="ayuda-texto">Lo que registran el vendedor, el bot o el agente espera aquí. Confirme solo cuando el dinero ya esté en la cuenta${valida(c) ? "" : " (lo hace Caja, Gerencia o Administración)"}.</p>` : ""}
    ${estado === "propuesto" && valida(c) && d.filas.length > 1 ? h`<form method="post" action="/cobros/validar" id="varias" class="tarjeta barra-varias" data-marcar>
      <label class="check"><input type="checkbox" data-marcar-todas> <span>Todos</span></label>
      <div class="acciones"><button class="btn btn-primario" data-confirmar="¿Ya vio en la cuenta el dinero de los {n} marcados?" data-ocupado="Confirmando…">${ico("check", 16)} Confirmar <span data-marcadas>0</span></button></div></form>` : ""}
    ${d.filas.length ? listaCobros(c, d.filas) : vacio("banknote", estado === "propuesto" ? "No hay pagos por confirmar" : "Nada en esta vista", estado === "propuesto" ? "Cuando alguien registre un pago, le aparece aquí." : undefined)}`;
  return html(c, pagina(c.get("marco"), { titulo: "Pagos recibidos", activo: "facturacion", ruta: "/cobros", migas: [{ etiqueta: "Facturar", ruta: "/facturas" }, { etiqueta: "Pagos recibidos" }], cuerpo }));
});

async function accionCobro(c: C, accion: string, conMotivo: boolean, ok: string) {
  const kid = c.req.param("id");
  const b = conMotivo ? await formulario(c) : {};
  const r = await correrAccion(c, accion, { id: kid, ...(conMotivo ? { motivo: txt(b, "motivo") ?? "" } : {}) });
  if (r.ok && "porConfirmar" in r) avisar(c, `Quedó por confirmar: ${r.porConfirmar.resumen}`);
  else avisar(c, r.ok ? ok : r.mensaje, r.ok ? "ok" : "bad");
  const vuelta = c.req.header("referer");
  return ir(c, vuelta && new URL(vuelta).host === new URL(c.req.url).host ? new URL(vuelta).pathname + new URL(vuelta).search : "/cobros");
}

facturas.post("/cobros/validar", async (c) => {
  const ids = valores(await formulario(c), "ids").filter(Boolean);
  const r = await correrAccion(c, "cobros.validar_lote", { ids });
  const d = datosDe<{ validados: unknown[]; fallidos: { motivo: string }[] }>(r);
  if (d) avisar(c, `${d.validados.length} pago${d.validados.length === 1 ? "" : "s"} confirmado${d.validados.length === 1 ? "" : "s"}.${d.fallidos.length ? ` ${d.fallidos.length} no: ${d.fallidos[0]!.motivo}` : ""}`, d.fallidos.length ? "bad" : "ok");
  else avisar(c, r.ok ? "Quedó por confirmar." : r.mensaje, "bad");
  return ir(c, "/cobros");
});
facturas.post("/cobros/:id/validar", (c) => accionCobro(c, "cobros.validar", false, "Pago confirmado. Ya bajó el saldo de la factura."));
facturas.post("/cobros/:id/rechazar", (c) => accionCobro(c, "cobros.rechazar", true, "Cobro rechazado. La factura sigue debiendo."));
facturas.post("/cobros/:id/anular", (c) => accionCobro(c, "cobros.anular", true, "Cobro anulado. La factura vuelve a deber."));
