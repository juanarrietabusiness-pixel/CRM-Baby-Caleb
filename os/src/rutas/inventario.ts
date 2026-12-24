import { Hono } from "hono";
import type { App, C } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, marcado, paginaDe, txt } from "./comun";
import { h, ico, raw, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, campo, insignia, interruptor, paginador, selector, vacio } from "../ui/componentes";
import { exigirModulo, moduloEncendido } from "../nucleo/empresa";
import { todos } from "../nucleo/db";
import type { Resultado } from "../acciones/ejecutar";
import { NOMBRE_OPERACION } from "../inventario/existencias";

/** Inventario: existencias, kardex, conteos, mermas, bodegas y qué reponer. Todo pasa por las mismas acciones que el MCP. */
export const inventario = new Hono<App>();

for (const ruta of ["/inventario", "/inventario/*"]) {
  inventario.use(ruta, async (c, next) => {
    exigirModulo(c.get("marco").empresa, "inventario");
    await next();
  });
}

const rol = (c: C) => c.get("marco").usuario.rol;
const mandan = (c: C) => rol(c) === "gerencia" || rol(c) === "administrador";
const mueve = (c: C) => ["caja", "gerencia", "administrador"].includes(rol(c));
const veCosto = (c: C) => rol(c) !== "vendedor";

interface FilaStock {
  id: string;
  codigo: string | null;
  nombre: string;
  categoria: string;
  unidad: string;
  existencia: number;
  existencia_texto: string;
  minimo: number;
  minimo_texto: string;
  bajo_minimo: boolean;
  agotado: boolean;
  costo_texto?: string;
  valor_texto?: string;
}

interface Bodega {
  id: string;
  nombre: string;
  principal: number;
  activa: number;
  productos: number;
}

function estadoStock(f: Pick<FilaStock, "agotado" | "bajo_minimo">): Html {
  return f.agotado ? insignia("Agotado", "bad") : f.bajo_minimo ? insignia("Reponer", "warn") : insignia("Hay", "ok");
}

/** El aviso de una acción sensible: desde el panel corre directo; si quedó por confirmar, se dice. */
function mensaje(r: Resultado, ok: string): [string, "ok" | "bad"] {
  if (!r.ok) return [r.mensaje, "bad"];
  if ("porConfirmar" in r) return [`Quedó por confirmar: ${r.porConfirmar.resumen}`, "ok"];
  return [ok, "ok"];
}

async function bodegas(c: C): Promise<Bodega[]> {
  return datosDe<{ filas: Bodega[] }>(await correrAccion(c, "inventario.bodegas", {}))?.filas ?? [];
}

inventario.get("/inventario", async (c) => {
  const fq = c.req.query("filtro") ?? "";
  const filtro = fq === "bajo_minimo" || fq === "agotados" ? fq : "todos";
  const texto = c.req.query("q")?.slice(0, 100) || undefined;
  const bodega = c.req.query("bodega") || undefined;
  const pag = paginaDe(c);
  const [d, bods, valor] = await Promise.all([
    correrAccion(c, "inventario.existencias", { filtro, ...(texto ? { texto } : {}), ...(bodega ? { bodega_id: bodega } : {}), pagina: pag }).then((r) => datosDe<{ total: number; filas: FilaStock[] }>(r)),
    bodegas(c),
    ["contador", "gerencia", "administrador"].includes(rol(c)) ? correrAccion(c, "inventario.valor", {}).then((r) => datosDe<{ total_texto: string; libros_texto: string; cuadra: boolean; nota: string }>(r)) : Promise.resolve(null),
  ]);
  const filas = d?.filas ?? [];
  const q = (f: string) => {
    const p = new URLSearchParams();
    if (f !== "todos") p.set("filtro", f);
    if (texto) p.set("q", texto);
    if (bodega) p.set("bodega", bodega);
    const s = p.toString();
    return `/inventario${s ? `?${s}` : ""}`;
  };
  const cuerpo = h`${valor
      ? h`<div class="contadores">
          <div class="contador"><span class="apagado">Vale el inventario</span><b class="mono">${valor.total_texto}</b></div>
          <div class="contador"><span class="apagado">En la contabilidad</span><b class="mono">${valor.libros_texto}</b></div>
          <div class="contador"><span class="apagado">Cuadre</span><b>${valor.cuadra ? insignia("Cuadra", "ok") : insignia("No cuadra", "warn")}</b></div>
        </div>${valor.cuadra ? "" : aviso(valor.nota, "warn")}`
      : ""}
    <div class="barra-lista">
      ${moduloEncendido(c.get("marco").empresa, "compras") && mueve(c) ? h`<a class="btn btn-primario" href="/compras/nueva">${ico("plus", 16)} Comprar mercancía</a>` : ""}
      <form class="buscar" method="get" action="/inventario" role="search">
        ${filtro !== "todos" ? h`<input type="hidden" name="filtro" value="${filtro}">` : ""}
        ${bods.length > 1
          ? h`<label class="sr-only" for="f-bodega">Bodega</label><select id="f-bodega" name="bodega" style="flex:0 1 auto"><option value="">Todas las bodegas</option>${bods.map((b) => h`<option value="${b.id}" ${b.id === bodega ? raw("selected") : ""}>${b.nombre}</option>`)}</select>`
          : ""}
        <input name="q" value="${texto ?? ""}" placeholder="Nombre, código o categoría" aria-label="Buscar productos">
        <button class="btn btn-icono" aria-label="Buscar">${ico("search", 18)}</button>
      </form>
    </div>
    <div class="chips" role="group" aria-label="Filtro">
      <a class="chip" href="${q("todos")}" aria-current="${filtro === "todos"}">Todo</a>
      <a class="chip" href="${q("bajo_minimo")}" aria-current="${filtro === "bajo_minimo"}">Llegaron al mínimo</a>
      <a class="chip" href="${q("agotados")}" aria-current="${filtro === "agotados"}">Agotados</a>
    </div>
    ${filas.length
      ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Producto</th><th>Categoría</th><th class="num">Hay</th><th class="num">Mínimo</th>${veCosto(c) ? h`<th class="num">Costo</th><th class="num">Vale</th>` : ""}<th>Estado</th></tr></thead>
          <tbody>${filas.map((f) => h`<tr>
            <td data-label=""><a class="fila-enlace" href="/inventario/${f.id}">${f.nombre}</a>${f.codigo ? h` <span class="apagado mono" style="font-size:12px">${f.codigo}</span>` : ""}</td>
            <td data-label="Categoría">${f.categoria || "—"}</td>
            <td data-label="Hay" class="num">${f.existencia_texto} <span class="apagado">${f.unidad}</span></td>
            <td data-label="Mínimo" class="num">${f.minimo ? f.minimo_texto : "—"}</td>
            ${veCosto(c) ? h`<td data-label="Costo" class="num">${f.costo_texto ?? ""}</td><td data-label="Vale" class="num">${f.valor_texto ?? ""}</td>` : ""}
            <td data-label="Estado">${estadoStock(f)}</td></tr>`)}</tbody></table></div>`
      : vacio("warehouse", texto || filtro !== "todos" ? "Nada con ese filtro" : "Todavía no hay productos con inventario", texto || filtro !== "todos" ? undefined : "En Productos, marque «lleva inventario» y cargue lo que ya tiene con «Inventario inicial» en la ficha del producto.", h`<a class="btn" href="/articulos">${ico("package", 16)} Ir a Productos</a>`)}
    ${paginador({ total: d?.total ?? 0, pagina: pag, porPagina: 50, base: q(filtro) })}`;
  const etiqueta = filtro === "bajo_minimo" ? "Llegaron al mínimo" : filtro === "agotados" ? "Agotados" : "Existencias";
  return html(c, pagina(c.get("marco"), { titulo: "Inventario", activo: "inventario", ruta: filtro === "todos" ? "/inventario" : `/inventario?filtro=${filtro}`, migas: [{ etiqueta: "Inventario", ruta: "/inventario" }, { etiqueta }], cuerpo }));
});

inventario.get("/inventario/reponer", async (c) => {
  const d = datosDe<{ filas: (FilaStock & { falta_texto: string; vendido_90_texto: string; proveedor: string | null; proveedor_id: string | null })[] }>(await correrAccion(c, "inventario.reponer", {}));
  const filas = d?.filas ?? [];
  const compras = moduloEncendido(c.get("marco").empresa, "compras") && mueve(c);
  const cuerpo = h`<p class="ayuda-texto">Los productos que llegaron a su mínimo o se agotaron. «Falta» es lo que hay que traer para volver al mínimo; «vendido» es lo de los últimos 90 días, para decidir cuánto pedir.</p>
    ${filas.length
      ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Producto</th><th class="num">Hay</th><th class="num">Mínimo</th><th class="num">Falta</th><th class="num">Vendido 90 días</th><th>Último proveedor</th></tr></thead>
          <tbody>${filas.map((f) => h`<tr>
            <td data-label=""><a class="fila-enlace" href="/inventario/${f.id}">${f.nombre}</a> ${estadoStock(f)}</td>
            <td data-label="Hay" class="num">${f.existencia_texto}</td>
            <td data-label="Mínimo" class="num">${f.minimo ? f.minimo_texto : "—"}</td>
            <td data-label="Falta" class="num"><b>${f.falta_texto}</b></td>
            <td data-label="Vendido 90 días" class="num">${f.vendido_90_texto}</td>
            <td data-label="Proveedor">${f.proveedor ? (compras ? h`<a href="/compras/nueva?proveedor=${f.proveedor_id}&articulo=${f.id}">${f.proveedor}</a>` : f.proveedor) : h`<span class="apagado">—</span>`}</td></tr>`)}</tbody></table></div>`
      : vacio("circle-check", "Nada por reponer", "Cuando un producto llegue a su mínimo, aparece aquí. El mínimo se pone en la ficha de cada producto.")}`;
  return html(c, pagina(c.get("marco"), { titulo: "Qué reponer", activo: "inventario", ruta: "/inventario/reponer", migas: [{ etiqueta: "Inventario", ruta: "/inventario" }, { etiqueta: "Qué reponer" }], cuerpo }));
});

inventario.get("/inventario/movimientos", async (c) => {
  const pag = paginaDe(c);
  const db = c.get("db");
  const total = (await todos<{ n: number }>(db, "SELECT COUNT(*) AS n FROM inventario_operaciones"))[0]?.n ?? 0;
  const filas = await todos<{ id: string; numero: string; fecha: string; tipo: string; motivo: string; quien: string; n: number }>(
    db,
    `SELECT o.id, o.numero, o.fecha, o.tipo, o.motivo, o.quien, (SELECT COUNT(*) FROM inventario_movimientos m WHERE m.operacion_id = o.id) AS n
     FROM inventario_operaciones o ORDER BY o.creado_en DESC LIMIT 50 OFFSET ?`,
    (pag - 1) * 50,
  );
  const cuerpo = h`<p class="ayuda-texto">Cada entrada y salida del inventario, en el orden en que pasó. Nada de esto se edita ni se borra: un error se corrige con otro movimiento (un conteo).</p>
    ${filas.length
      ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Número</th><th>Fecha</th><th>Qué fue</th><th>Detalle</th><th class="num">Productos</th></tr></thead>
          <tbody>${filas.map((o) => h`<tr>
            <td data-label="Número" class="mono"><a class="fila-enlace" href="/inventario/operaciones/${o.id}">${o.numero}</a></td>
            <td data-label="Fecha">${o.fecha}</td>
            <td data-label="Qué fue">${NOMBRE_OPERACION[o.tipo as keyof typeof NOMBRE_OPERACION] ?? o.tipo}</td>
            <td data-label="">${o.motivo} <span class="apagado" style="font-size:12px">· ${o.quien}</span></td>
            <td data-label="Productos" class="num">${o.n}</td></tr>`)}</tbody></table></div>`
      : vacio("history", "Todavía no hay movimientos", "Aparecen al cargar el inventario inicial, recibir una compra o confirmar una venta.")}
    ${paginador({ total, pagina: pag, porPagina: 50, base: "/inventario/movimientos" })}`;
  return html(c, pagina(c.get("marco"), { titulo: "Movimientos del inventario", activo: "inventario", ruta: "/inventario/movimientos", migas: [{ etiqueta: "Inventario", ruta: "/inventario" }, { etiqueta: "Movimientos" }], cuerpo }));
});

inventario.get("/inventario/operaciones/:id", async (c) => {
  const o = datosDe<{
    numero: string;
    fecha: string;
    tipo_texto: string;
    motivo: string;
    quien: string;
    enlace_origen: string | null;
    asiento: { id: string; numero: string } | null;
    movimientos: { articulo_id: string; nombre: string; codigo: string | null; bodega: string; cantidad_texto: string; valor_texto?: string }[];
  }>(await correrAccion(c, "inventario.operacion", { id: c.req.param("id") }));
  if (!o) return c.notFound();
  const cuerpo = h`<section class="tarjeta"><dl class="datos">
      <div><dt>Qué fue</dt><dd>${o.tipo_texto}</dd></div>
      <div><dt>Fecha</dt><dd>${o.fecha}</dd></div>
      <div class="ancho"><dt>Detalle</dt><dd>${o.motivo}</dd></div>
      <div><dt>Quién</dt><dd>${o.quien}</dd></div>
      ${o.enlace_origen ? h`<div><dt>Viene de</dt><dd><a href="${o.enlace_origen}">Ver el documento</a></dd></div>` : ""}
      ${o.asiento ? h`<div><dt>Asiento</dt><dd><a class="mono" href="/contabilidad/asientos/${o.asiento.id}">${o.asiento.numero}</a></dd></div>` : ""}
    </dl></section>
    <div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
      <thead><tr><th>Producto</th><th>Bodega</th><th class="num">Cantidad</th>${veCosto(c) ? h`<th class="num">Valor</th>` : ""}</tr></thead>
      <tbody>${o.movimientos.map((m) => h`<tr>
        <td data-label=""><a class="fila-enlace" href="/inventario/${m.articulo_id}">${m.nombre}</a></td>
        <td data-label="Bodega">${m.bodega}</td>
        <td data-label="Cantidad" class="num">${m.cantidad_texto}</td>
        ${veCosto(c) ? h`<td data-label="Valor" class="num">${m.valor_texto ?? ""}</td>` : ""}</tr>`)}</tbody></table></div>`;
  return html(c, pagina(c.get("marco"), { titulo: `Movimiento ${o.numero}`, activo: "inventario", ruta: "/inventario/movimientos", migas: [{ etiqueta: "Inventario", ruta: "/inventario/movimientos" }, { etiqueta: o.numero }], cuerpo }));
});

inventario.get("/inventario/bodegas", async (c) => {
  const d = datosDe<{ filas: Bodega[]; ajustes: { permitir_negativo: boolean } }>(await correrAccion(c, "inventario.bodegas", {}));
  const filas = d?.filas ?? [];
  const cuerpo = h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
      <thead><tr><th>Bodega</th><th class="num">Productos con existencia</th><th>Estado</th>${mandan(c) ? h`<th>Cambiar</th>` : ""}</tr></thead>
      <tbody>${filas.map((b) => h`<tr>
        <td data-label=""><b>${b.nombre}</b> ${b.principal ? insignia("Principal", "acento") : ""}</td>
        <td data-label="Productos" class="num">${b.productos}</td>
        <td data-label="Estado">${b.activa ? insignia("Activa", "ok") : insignia("Desactivada", "dim")}</td>
        ${mandan(c)
          ? h`<td data-label="Cambiar"><div class="acciones">
              ${!b.principal && b.activa ? h`<form method="post" action="/inventario/bodegas/${b.id}"><input type="hidden" name="principal" value="1"><button class="btn">Hacer principal</button></form>` : ""}
              ${!b.principal ? h`<form method="post" action="/inventario/bodegas/${b.id}"><input type="hidden" name="activa" value="${b.activa ? "0" : "1"}"><button class="btn">${b.activa ? "Desactivar" : "Activar"}</button></form>` : ""}
            </div></td>`
          : ""}</tr>`)}</tbody></table></div>
    <p class="ayuda-texto">Las ventas salen de la bodega principal. Para mover mercancía de una a otra, use «Trasladar» en la ficha del producto.</p>
    ${mandan(c)
      ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("plus", 18)} Nueva bodega</div>
          <form method="post" action="/inventario/bodegas" class="form">
            ${campo({ nombre: "nombre", etiqueta: "Nombre", requerido: true, placeholder: "p. ej. Depósito de Chorrera" })}
            <div class="campo" style="align-self:end"><button class="btn btn-primario">${ico("save", 16)} Crear</button></div>
          </form></section>
        <section class="tarjeta"><div class="tarjeta-titulo">${ico("settings", 18)} Ajustes del inventario</div>
          <form method="post" action="/inventario/ajustes" class="form">
            <div class="ancho">${interruptor({ nombre: "permitir_negativo", marcado: !!d?.ajustes.permitir_negativo, etiqueta: "Vender aunque el sistema diga que no hay" })}</div>
            <p class="ayuda-texto ancho">Apagado (lo recomendado): no se confirma una venta de lo que no hay. Encendido: la existencia queda en negativo hasta que llegue la compra, y el bot sigue diciendo «agotado».</p>
            <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
          </form></section>`
      : ""}`;
  return html(c, pagina(c.get("marco"), { titulo: "Bodegas", activo: "inventario", ruta: "/inventario/bodegas", migas: [{ etiqueta: "Inventario", ruta: "/inventario" }, { etiqueta: "Bodegas y ajustes" }], cuerpo }));
});

inventario.post("/inventario/bodegas", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "inventario.guardar_bodega", { nombre: txt(b, "nombre") ?? "" });
  avisar(c, ...mensaje(r, "Bodega creada."));
  return ir(c, "/inventario/bodegas");
});

inventario.post("/inventario/bodegas/:id", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "inventario.guardar_bodega", {
    id: c.req.param("id"),
    ...(txt(b, "principal") ? { principal: true } : {}),
    ...(txt(b, "activa") !== undefined ? { activa: txt(b, "activa") === "1" } : {}),
  });
  avisar(c, ...mensaje(r, "Bodega actualizada."));
  return ir(c, "/inventario/bodegas");
});

inventario.post("/inventario/ajustes", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "inventario.ajustes", { permitir_negativo: marcado(b, "permitir_negativo") });
  avisar(c, ...mensaje(r, "Ajustes guardados."));
  return ir(c, "/inventario/bodegas");
});

interface Kardex {
  articulo: FilaStock & { costo_texto?: string };
  total: number;
  movimientos: { operacion_id: string; numero: string; fecha: string; tipo_texto: string; motivo: string; quien: string; bodega: string; cantidad_texto: string; saldo_texto: string }[];
}

inventario.get("/inventario/:id", async (c) => {
  const aid = c.req.param("id");
  const r = await correrAccion(c, "inventario.kardex", { articulo_id: aid });
  const k = datosDe<Kardex>(r);
  if (!k) {
    if (!r.ok && r.codigo === "no_encontrado") return c.notFound();
    avisar(c, r.ok ? "No se pudo abrir." : r.mensaje, "bad");
    return ir(c, "/inventario");
  }
  const a = k.articulo;
  const bods = (await bodegas(c)).filter((b) => b.activa);
  const opcionesBodega: [string, string][] = bods.map((b) => [b.id, b.nombre + (b.principal ? " (principal)" : "")]);
  const selBodega = (nombre = "bodega_id", etiqueta = "Bodega") => (bods.length > 1 ? selector({ nombre, etiqueta, opciones: opcionesBodega, valor: bods.find((b) => b.principal)?.id ?? "" }) : "");
  const formularios: Html[] = [];
  if (mandan(c)) {
    if (!k.total)
      formularios.push(h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("package-plus", 18)} Inventario inicial</div>
        <form method="post" action="/inventario/${a.id}/inicial" class="form">
          ${campo({ nombre: "cantidad", etiqueta: "Cuántos hay hoy", inputmode: "decimal", requerido: true })}
          ${campo({ nombre: "costo", etiqueta: "Costo unitario sin ITBMS ($)", inputmode: "decimal", ...(a.costo_texto ? { placeholder: a.costo_texto } : {}), ayuda: "Lo que le costó cada uno. Vacío: el costo que ya tiene el producto." })}
          ${selBodega()}
          <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Cargar</button></div>
        </form><p class="ayuda-texto">Solo una vez, para lo que ya tenía antes de usar el sistema. Después, lo que llega entra por Compras.</p></section>`);
    formularios.push(h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("clipboard-check", 18)} Conteo</div>
      <form method="post" action="/inventario/${a.id}/contar" class="form">
        ${campo({ nombre: "contado", etiqueta: "Cuántos contó", inputmode: "decimal", requerido: true, ayuda: "Lo que HAY, no la diferencia. El sistema calcula el ajuste." })}
        ${selBodega()}
        ${campo({ nombre: "motivo", etiqueta: "Nota (opcional)", ancho: true })}
        <div class="ancho acciones"><button class="btn btn-primario">${ico("check", 16)} Ajustar</button></div>
      </form></section>`);
    formularios.push(h`<details class="tarjeta"><summary>${ico("trash-2", 16)} Merma (dañado, vencido o perdido)</summary>
      <form method="post" action="/inventario/${a.id}/merma" class="form" style="margin-top:12px">
        ${campo({ nombre: "cantidad", etiqueta: "Cuántos", inputmode: "decimal", requerido: true })}
        ${selBodega()}
        ${campo({ nombre: "motivo", etiqueta: "¿Qué pasó?", requerido: true, ancho: true })}
        <div class="ancho acciones"><button class="btn btn-peligro">Sacar del inventario</button></div>
      </form></details>`);
  }
  if (mueve(c)) {
    if (bods.length > 1)
      formularios.push(h`<details class="tarjeta"><summary>${ico("arrow-left-right", 16)} Trasladar a otra bodega</summary>
        <form method="post" action="/inventario/${a.id}/trasladar" class="form" style="margin-top:12px">
          ${campo({ nombre: "cantidad", etiqueta: "Cuántos", inputmode: "decimal", requerido: true })}
          ${selector({ nombre: "de", etiqueta: "De", opciones: opcionesBodega, valor: bods.find((b) => b.principal)?.id ?? "" })}
          ${selector({ nombre: "a", etiqueta: "A", opciones: opcionesBodega, valor: bods.find((b) => !b.principal)?.id ?? "" })}
          <div class="ancho acciones"><button class="btn btn-primario">Trasladar</button></div>
        </form></details>`);
    formularios.push(h`<details class="tarjeta"><summary>${ico("bell", 16)} Mínimo para reponer</summary>
      <form method="post" action="/inventario/${a.id}/minimo" class="form" style="margin-top:12px">
        ${campo({ nombre: "minimo", etiqueta: "Avisar cuando queden", inputmode: "decimal", valor: a.minimo ? a.minimo_texto : "", ayuda: "0 o vacío: sin mínimo." })}
        <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
      </form></details>`);
  }
  const cuerpo = h`<div class="ficha-cabeza"><div class="acciones">${estadoStock(a)} <b class="mono">${a.existencia_texto} ${a.unidad}</b>${a.minimo ? h` <span class="apagado">· mínimo ${a.minimo_texto}</span>` : ""}${a.costo_texto ? h` <span class="apagado">· costo ${a.costo_texto}</span>` : ""}</div>
      <div class="acciones"><a class="btn" href="/articulos/${a.id}">${ico("package", 16)} Ficha del producto</a></div></div>
    ${formularios}
    <section class="tarjeta"><div class="tarjeta-titulo">${ico("history", 18)} Todo lo que entró y salió</div>
      ${k.movimientos.length
        ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
            <thead><tr><th>Fecha</th><th>Qué fue</th><th>Detalle</th><th class="num">Movió</th><th class="num">Quedó</th></tr></thead>
            <tbody>${k.movimientos.map((m) => h`<tr>
              <td data-label="Fecha"><a class="mono" href="/inventario/operaciones/${m.operacion_id}">${m.fecha}</a></td>
              <td data-label="Qué fue">${m.tipo_texto}${bods.length > 1 ? h` <span class="apagado">· ${m.bodega}</span>` : ""}</td>
              <td data-label="">${m.motivo} <span class="apagado" style="font-size:12px">· ${m.quien}</span></td>
              <td data-label="Movió" class="num">${m.cantidad_texto}</td>
              <td data-label="Quedó" class="num"><b>${m.saldo_texto}</b></td></tr>`)}</tbody></table></div>
          ${k.total > k.movimientos.length ? h`<p class="ayuda-texto">Se muestran los últimos ${k.movimientos.length} de ${k.total}.</p>` : ""}`
        : h`<p class="ayuda-texto">Todavía no se ha movido. Cargue el inventario inicial o reciba una compra.</p>`}
    </section>`;
  return html(c, pagina(c.get("marco"), { titulo: a.nombre, activo: "inventario", ruta: "/inventario", migas: [{ etiqueta: "Inventario", ruta: "/inventario" }, { etiqueta: a.nombre }], cuerpo }));
});

const OPERACIONES: Record<string, { accion: string; ok: string; args: (b: Awaited<ReturnType<typeof formulario>>) => Record<string, unknown> }> = {
  inicial: { accion: "inventario.inicial", ok: "Inventario inicial cargado.", args: (b) => ({ cantidad: txt(b, "cantidad") ?? "", ...(txt(b, "costo") ? { costo: txt(b, "costo") } : {}), ...(txt(b, "bodega_id") ? { bodega_id: txt(b, "bodega_id") } : {}) }) },
  contar: { accion: "inventario.contar", ok: "Conteo registrado.", args: (b) => ({ contado: txt(b, "contado") ?? "", ...(txt(b, "bodega_id") ? { bodega_id: txt(b, "bodega_id") } : {}), ...(txt(b, "motivo") ? { motivo: txt(b, "motivo") } : {}) }) },
  merma: { accion: "inventario.merma", ok: "Merma registrada.", args: (b) => ({ cantidad: txt(b, "cantidad") ?? "", motivo: txt(b, "motivo") ?? "", ...(txt(b, "bodega_id") ? { bodega_id: txt(b, "bodega_id") } : {}) }) },
  trasladar: { accion: "inventario.trasladar", ok: "Traslado hecho.", args: (b) => ({ cantidad: txt(b, "cantidad") ?? "", de: txt(b, "de") ?? "", a: txt(b, "a") ?? "" }) },
  minimo: { accion: "inventario.minimo", ok: "Mínimo guardado.", args: (b) => ({ minimo: txt(b, "minimo") || "0" }) },
};

inventario.post("/inventario/:id/:op", async (c) => {
  const aid = c.req.param("id");
  const op = OPERACIONES[c.req.param("op")];
  if (!op) return c.notFound();
  const r = await correrAccion(c, op.accion, { articulo_id: aid, ...op.args(await formulario(c)) });
  const [t, tono] = mensaje(r, op.ok);
  const d = datosDe<{ mensaje?: string }>(r);
  avisar(c, d?.mensaje ?? t, tono);
  return ir(c, `/inventario/${aid}`);
});
