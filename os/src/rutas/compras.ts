import { Hono } from "hono";
import type { App, C, Cuerpo } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, paginaDe, txt } from "./comun";
import { h, ico, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, campo, insignia, paginador, selector, vacio, fechaCorta } from "../ui/componentes";
import { editorLineas, lineasAForm, lineasDelForm, selectorContacto, tablaLineas, totales, type ArticuloOpcion, type LineaForm } from "../ui/documentos";
import { exigirModulo, moduloEncendido } from "../nucleo/empresa";
import { hoyPanama, todos } from "../nucleo/db";
import { formatoDinero } from "../nucleo/dinero";
import { NOMBRE_ESTADO_COMPRA, textoParaProveedor, type CompraCompleta, type EstadoCompra } from "../acciones/compras";
import { NOMBRE_METODO_GASTO } from "../acciones/gastos";

/** Compras a proveedores. Al recibir, la mercancía entra al inventario y nace el gasto del proveedor, en la misma transacción. */
export const compras = new Hono<App>();

for (const ruta of ["/compras", "/compras/*"]) {
  compras.use(ruta, async (c, next) => {
    exigirModulo(c.get("marco").empresa, "compras");
    await next();
  });
}

const rol = (c: C) => c.get("marco").usuario.rol;
const compra = (c: C) => ["caja", "gerencia", "administrador"].includes(rol(c));

const TONO: Record<EstadoCompra, "dim" | "info" | "ok" | "bad"> = { borrador: "dim", enviada: "info", recibida: "ok", cancelada: "bad" };
const ESTADOS: [string, string][] = [["", "Todas"], ["abiertas", "Abiertas"], ["borrador", "Borradores"], ["enviada", "Pedidas"], ["recibida", "Recibidas"], ["cancelada", "Canceladas"]];
const METODOS = ["por_pagar", "transferencia", "efectivo", "yappy", "tarjeta", "ach", "cheque", "otro"] as const;

interface FilaCompra {
  id: string;
  numero: string;
  estado: EstadoCompra;
  fecha: string;
  esperada: string | null;
  total_texto: string;
  proveedor: string;
}

compras.get("/compras", async (c) => {
  const eq = c.req.query("estado") ?? "";
  const estado = ESTADOS.some(([k]) => k === eq) ? eq : "";
  const texto = c.req.query("q")?.slice(0, 100) || undefined;
  const pag = paginaDe(c);
  const d = datosDe<{ total: number; filas: FilaCompra[] }>(
    await correrAccion(c, "compras.buscar", { ...(estado ? { estado } : {}), ...(texto ? { texto } : {}), pagina: pag }),
  ) ?? { total: 0, filas: [] };
  const base = (e: string) => `/compras${e ? `?estado=${e}` : ""}${texto ? `${e ? "&" : "?"}q=${encodeURIComponent(texto)}` : ""}`;
  const nueva = compra(c) ? h`<a class="btn btn-primario" href="/compras/nueva">${ico("plus", 16)} Nueva orden</a>` : undefined;
  const cuerpo = h`<div class="barra-lista">
      ${nueva ?? ""}
      <form class="buscar" method="get" action="/compras" role="search">
        ${estado ? h`<input type="hidden" name="estado" value="${estado}">` : ""}
        <input name="q" value="${texto ?? ""}" placeholder="Número, proveedor o factura" aria-label="Buscar compras">
        <button class="btn btn-icono" aria-label="Buscar">${ico("search", 18)}</button>
      </form>
    </div>
    <div class="chips" role="group" aria-label="Estado">${ESTADOS.map(([k, t]) => h`<a class="chip" href="${base(k)}" aria-current="${estado === k}">${t}</a>`)}</div>
    ${d.filas.length
      ? h`<div class="lista-lado" data-lado><div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Número</th><th>Proveedor</th><th class="extra">Fecha</th><th class="num">Total</th><th>Estado</th></tr></thead>
          <tbody>${d.filas.map((k) => h`<tr>
            <td data-label="Número" class="mono"><a class="fila-enlace" href="/compras/${k.id}">${k.numero}</a></td>
            <td data-label="">${k.proveedor}</td>
            <td data-label="Fecha" class="extra">${fechaCorta(k.fecha)}${k.esperada && (k.estado === "borrador" || k.estado === "enviada") ? h` <span class="apagado" style="font-size:12px">· llega ${k.esperada}</span>` : ""}</td>
            <td data-label="Total" class="num">${k.total_texto}</td>
            <td data-label="Estado">${insignia(NOMBRE_ESTADO_COMPRA[k.estado], TONO[k.estado])}</td></tr>`)}</tbody></table></div></div>`
      : vacio("shopping-cart", texto || estado ? "Nada con ese filtro" : "Todavía no hay compras", texto || estado ? undefined : "Una orden de compra se arma aquí; al recibirla, la mercancía entra al inventario con su costo y queda el gasto del proveedor.", nueva)}
    ${paginador({ total: d.total, pagina: pag, porPagina: 50, base: base(estado) })}`;
  return html(c, pagina(c.get("marco"), { titulo: "Compras", activo: "compras", ruta: estado ? `/compras?estado=${estado}` : "/compras", migas: [{ etiqueta: "Compras", ruta: "/compras" }, { etiqueta: ESTADOS.find(([k]) => k === estado)![1] }], cuerpo }));
});

async function productosConCosto(db: D1Database): Promise<ArticuloOpcion[]> {
  // En la compra, el «precio» del selector es el último costo, no el precio de venta.
  return todos<ArticuloOpcion>(db, "SELECT id, nombre, costo AS precio, impuesto, descripcion, codigo FROM articulos WHERE activo = 1 AND tipo = 'producto' AND lleva_inventario = 1 ORDER BY nombre COLLATE NOCASE LIMIT 1000");
}

async function proveedores(db: D1Database) {
  return todos<{ id: string; nombre: string }>(db, "SELECT id, nombre FROM contactos WHERE archivado = 0 AND es_proveedor = 1 ORDER BY nombre COLLATE NOCASE LIMIT 1000");
}

interface ValoresCompra {
  proveedor_id?: string;
  esperada?: string | null;
  nota?: string;
  bodega_id?: string;
  lineas: LineaForm[];
}

async function formCompra(c: C, o: { url: string; v: ValoresCompra; error?: string; nuevo: boolean }): Promise<Html> {
  const db = c.get("db");
  const [provs, arts, bods] = await Promise.all([proveedores(db), productosConCosto(db), todos<{ id: string; nombre: string; principal: number }>(db, "SELECT id, nombre, principal FROM bodegas WHERE activa = 1 ORDER BY principal DESC, nombre")]);
  return h`<form method="post" action="${o.url}" class="form tarjeta">
    ${provs.length ? selectorContacto(provs, o.v.proveedor_id, { nombre: "proveedor_id", etiqueta: "Proveedor" }) : h`<div class="ancho">${aviso(h`Primero cree el proveedor en <a href="/contactos/nuevo">Contactos</a> (márquelo «proveedor»).`, "warn")}</div>`}
    ${campo({ nombre: "esperada", etiqueta: "Debería llegar el", tipo: "date", valor: o.v.esperada ?? "" })}
    ${bods.length > 1 ? selector({ nombre: "bodega_id", etiqueta: "Llega a la bodega", opciones: bods.map((b) => [b.id, b.nombre]), valor: o.v.bodega_id ?? bods[0]!.id }) : ""}
    ${arts.length
      ? editorLineas(arts, o.v.lineas, undefined, {
          articulo: "Producto (o vacío para flete)",
          precio: "Costo unitario sin ITBMS",
          ayuda: h`Cada línea: el producto, cuántos y lo que cobra el proveedor por cada uno <b>sin ITBMS</b> (vacío: el último costo). Una línea <b>sin producto</b> (flete, aduana) se reparte en el costo de lo que llega.`,
        })
      : h`<div class="ancho">${aviso(h`No hay productos que lleven inventario. En <a href="/articulos">Productos</a>, marque «lleva inventario».`, "warn")}</div>`}
    ${campo({ nombre: "nota", etiqueta: "Nota", tipo: "textarea", ancho: true, valor: o.v.nota })}
    ${o.error ? h`<div class="ancho">${aviso(o.error, "bad")}</div>` : ""}
    <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} ${o.nuevo ? "Crear orden" : "Guardar cambios"}</button><a class="btn" href="/compras">Cancelar</a></div>
  </form>`;
}

function entradaCompra(b: Cuerpo) {
  const { entrada, form } = lineasDelForm(b);
  // En la compra, el campo «precio» del editor es el costo.
  const lineas = entrada.map(({ precio, ...l }) => ({ ...l, ...(precio !== undefined ? { costo: precio } : {}) }));
  const proveedor_id = txt(b, "proveedor_id") ?? "";
  const esperada = txt(b, "esperada") || null;
  const v: ValoresCompra = { proveedor_id, esperada, nota: txt(b, "nota") ?? "", lineas: form, ...(txt(b, "bodega_id") ? { bodega_id: txt(b, "bodega_id")! } : {}) };
  return { args: { proveedor_id, lineas, esperada, ...(txt(b, "nota") ? { nota: txt(b, "nota") } : {}), ...(txt(b, "bodega_id") ? { bodega_id: txt(b, "bodega_id") } : {}) }, v };
}

compras.get("/compras/nueva", async (c) => {
  if (!compra(c)) return c.redirect("/compras", 302);
  const art = c.req.query("articulo");
  const cuerpo = await formCompra(c, { url: "/compras/nueva", v: { proveedor_id: c.req.query("proveedor") ?? "", lineas: art ? [{ articulo_id: art }] : [] }, nuevo: true });
  return html(c, pagina(c.get("marco"), { titulo: "Nueva orden de compra", activo: "compras", ruta: "/compras/nueva", migas: [{ etiqueta: "Compras", ruta: "/compras" }, { etiqueta: "Nueva" }], cuerpo }));
});

compras.post("/compras/nueva", async (c) => {
  const { args, v } = entradaCompra(await formulario(c));
  const r = await correrAccion(c, "compras.crear", args);
  const d = datosDe<{ id: string; numero: string }>(r);
  if (d) {
    avisar(c, `Orden ${d.numero} creada.`);
    return ir(c, `/compras/${d.id}`);
  }
  const cuerpo = await formCompra(c, { url: "/compras/nueva", v, error: r.ok ? "" : r.mensaje, nuevo: true });
  return html(c, pagina(c.get("marco"), { titulo: "Nueva orden de compra", activo: "compras", ruta: "/compras/nueva", migas: [{ etiqueta: "Compras", ruta: "/compras" }, { etiqueta: "Nueva" }], cuerpo }), 422);
});

async function fichaCompra(c: C, k: CompraCompleta, error?: string): Promise<Html> {
  const abierta = k.estado === "borrador" || k.estado === "enviada";
  const puede = abierta && compra(c);
  const texto = textoParaProveedor(c.get("marco").empresa, k);
  const wa = k.proveedor?.celular ? `https://wa.me/${k.proveedor.celular}?text=${encodeURIComponent(texto)}` : null;
  const cabeza = h`<div class="ficha-cabeza">
    <div class="acciones"><span class="mono apagado">${k.numero}</span> ${insignia(NOMBRE_ESTADO_COMPRA[k.estado], TONO[k.estado])} <b class="mono">${k.total_texto}</b></div>
    <div class="acciones">
      ${k.gasto ? h`<a class="btn" href="/gastos/${k.gasto.id}">${ico("wallet", 16)} Gasto ${k.gasto.numero}</a>` : ""}
      ${k.operacion ? h`<a class="btn" href="/inventario/operaciones/${k.operacion.id}">${ico("warehouse", 16)} Entrada ${k.operacion.numero}</a>` : ""}
      ${puede && wa ? h`<a class="btn" href="${wa}" target="_blank" rel="noopener" data-hx-boost="false">${ico("message-circle", 16)} Mandar por WhatsApp</a>` : ""}
      ${k.estado === "borrador" && compra(c) ? h`<form method="post" action="/compras/${k.id}/enviada"><button class="btn">${ico("send", 16)} Ya se la pedí</button></form>` : ""}
    </div>
  </div>`;
  const datos = h`<section class="tarjeta"><dl class="datos">
    <div><dt>Proveedor</dt><dd>${k.proveedor ? h`<a href="/contactos/${k.proveedor.id}">${k.proveedor.nombre}</a>` : "—"}</dd></div>
    <div><dt>Fecha</dt><dd>${k.fecha}</dd></div>
    ${k.esperada ? h`<div><dt>Debería llegar</dt><dd>${k.esperada}</dd></div>` : ""}
    ${k.recibida_en ? h`<div><dt>Llegó</dt><dd>${k.recibida_en}</dd></div>` : ""}
    <div><dt>Bodega</dt><dd>${k.bodega}</dd></div>
    ${k.factura_proveedor ? h`<div><dt>Factura del proveedor</dt><dd class="mono">${k.factura_proveedor}</dd></div>` : ""}
    ${k.motivo ? h`<div class="ancho"><dt>Motivo</dt><dd>${k.motivo}</dd></div>` : ""}
  </dl></section>`;
  const recibir = puede && moduloEncendido(c.get("marco").empresa, "inventario")
    ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("package-check", 18)} Llegó la mercancía</div>
        <form method="post" action="/compras/${k.id}/recibir" class="form">
          ${campo({ nombre: "fecha", etiqueta: "Fecha en que llegó", tipo: "date", valor: hoyPanama() })}
          ${campo({ nombre: "factura_proveedor", etiqueta: "Número de la factura del proveedor", valor: k.factura_proveedor })}
          ${selector({ nombre: "metodo", etiqueta: "Cómo se paga", opciones: METODOS.map((m) => [m, NOMBRE_METODO_GASTO[m] ?? m]), valor: "por_pagar" })}
          <div class="ancho acciones"><button class="btn btn-primario">${ico("check", 16)} Recibir y entrar al inventario</button></div>
        </form>
        <p class="ayuda-texto">Al recibir: cada producto entra a la bodega con el flete repartido en su costo, el costo promedio se pone al día y queda el gasto del proveedor (por pagar o pagado). Después la orden ya no cambia.</p></section>`
    : "";
  const cuerpoDoc = puede
    ? h`${totales(k)}${await formCompra(c, { url: `/compras/${k.id}`, v: { proveedor_id: k.proveedor_id, esperada: k.esperada, nota: k.nota, bodega_id: k.bodega_id, lineas: lineasAForm(k.lineas) }, ...(error ? { error } : {}), nuevo: false })}`
    : h`${tablaLineas(k.lineas)}${totales(k)}${k.nota ? h`<section class="tarjeta"><p>${k.nota}</p></section>` : ""}${error ? aviso(error, "bad") : ""}`;
  const mensaje = abierta ? h`<details class="tarjeta"><summary>${ico("copy", 16)} Texto para el proveedor</summary><pre class="mono" style="white-space:pre-wrap;margin-top:12px">${texto}</pre></details>` : "";
  const cancelar = puede
    ? h`<details class="tarjeta"><summary>${ico("ban", 16)} Cancelar esta orden</summary>
        <form method="post" action="/compras/${k.id}/cancelar" class="form" style="margin-top:12px">
          ${campo({ nombre: "motivo", etiqueta: "¿Por qué se cancela?", requerido: true, ancho: true })}
          <div class="ancho acciones"><button class="btn btn-peligro">Cancelar la orden</button></div></form></details>`
    : "";
  return pagina(c.get("marco"), { titulo: `Compra ${k.numero}`, activo: "compras", ruta: `/compras/${k.id}`, migas: [{ etiqueta: "Compras", ruta: "/compras" }, { etiqueta: k.numero }], cuerpo: h`${cabeza}${datos}${recibir}${cuerpoDoc}${mensaje}${cancelar}` });
}

const verCompra = async (c: C, id: string) => datosDe<CompraCompleta>(await correrAccion(c, "compras.ver", { id }));

compras.get("/compras/:id", async (c) => {
  const k = await verCompra(c, c.req.param("id"));
  if (!k) return c.notFound();
  return html(c, await fichaCompra(c, k));
});

compras.post("/compras/:id", async (c) => {
  const kid = c.req.param("id");
  const { args } = entradaCompra(await formulario(c));
  const r = await correrAccion(c, "compras.actualizar", { id: kid, ...args });
  if (r.ok) {
    avisar(c, "Orden guardada.");
    return ir(c, `/compras/${kid}`);
  }
  const k = await verCompra(c, kid);
  if (!k) return c.notFound();
  return html(c, await fichaCompra(c, k, r.mensaje), 422);
});

compras.post("/compras/:id/enviada", async (c) => {
  const kid = c.req.param("id");
  const r = await correrAccion(c, "compras.marcar_enviada", { id: kid });
  avisar(c, r.ok ? "Marcada como pedida." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/compras/${kid}`);
});

compras.post("/compras/:id/recibir", async (c) => {
  const kid = c.req.param("id");
  const b = await formulario(c);
  const r = await correrAccion(c, "compras.recibir", { id: kid, ...(txt(b, "fecha") ? { fecha: txt(b, "fecha") } : {}), ...(txt(b, "factura_proveedor") ? { factura_proveedor: txt(b, "factura_proveedor") } : {}), metodo: txt(b, "metodo") ?? "por_pagar" });
  const d = datosDe<CompraCompleta>(r);
  avisar(c, d ? `Recibida: entró al inventario y quedó el gasto ${d.gasto?.numero ?? ""} por ${formatoDinero(d.total)}.` : r.ok ? "Listo." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/compras/${kid}`);
});

compras.post("/compras/:id/cancelar", async (c) => {
  const kid = c.req.param("id");
  const b = await formulario(c);
  const r = await correrAccion(c, "compras.cancelar", { id: kid, motivo: txt(b, "motivo") ?? "" });
  avisar(c, r.ok ? "Orden cancelada. No se borró." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/compras/${kid}`);
});
