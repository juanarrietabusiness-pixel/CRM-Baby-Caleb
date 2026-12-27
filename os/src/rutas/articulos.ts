import { Hono } from "hono";
import type { App, C, Cuerpo } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, marcado, paginaDe, txt } from "./comun";
import { h, ico, raw, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, campo, casilla, hilo, insignia, inteligentes, paginador, selector, vacio, type NotaHilo, masOpciones } from "../ui/componentes";
import { NOMBRE_TIPO, TIPOS, tiposDelModo, type Articulo, type TipoArticulo } from "../acciones/articulos";
import { formatoDinero, impuestoDe } from "../nucleo/dinero";
import { todos, uno } from "../nucleo/db";
import { exigirModulo, moduloEncendido } from "../nucleo/empresa";
import { ajustesFacturacion } from "../acciones/sistema";
import { decir, ejemplosDe } from "../nucleo/giro";

export const articulos = new Hono<App>();

for (const ruta of ["/articulos", "/articulos/*"]) {
  articulos.use(ruta, async (c, next) => {
    exigirModulo(c.get("marco").empresa, "articulos");
    await next();
  });
}

type ArticuloVisto = Omit<Articulo, "costo"> & { costo?: number; precio_texto: string };

const IMPUESTOS: [string, string][] = [
  ["itbms7", "Con impuesto: ITBMS 7 %"],
  ["itbms10", "Con impuesto: ITBMS 10 % (bebidas alcohólicas, hospedaje)"],
  ["itbms15", "Con impuesto: ITBMS 15 % (tabaco)"],
  ["exento", "Sin impuesto (exento)"],
];

const PERIODOS: [string, string][] = [
  ["mensual", "Mensual"],
  ["trimestral", "Trimestral"],
  ["anual", "Anual"],
];

function mandan(c: C): boolean {
  const r = c.get("marco").usuario.rol;
  return r === "gerencia" || r === "administrador";
}

function veCosto(c: C): boolean {
  return mandan(c) || c.get("marco").usuario.rol === "contador";
}

function dolares(cent: number | undefined | null): string {
  return cent === undefined || cent === null ? "" : (cent / 100).toFixed(2);
}

articulos.get("/articulos", async (c) => {
  const marco = c.get("marco");
  const e = marco.empresa;
  const permitidos = tiposDelModo(e.modo);
  const tq = c.req.query("tipo");
  const tipo = permitidos.includes(tq as TipoArticulo) ? (tq as TipoArticulo) : undefined;
  const texto = c.req.query("q")?.slice(0, 100) || undefined;
  const inactivos = c.req.query("inactivos") === "1";
  const pag = paginaDe(c);
  const r = await correrAccion(c, "articulos.buscar", { ...(texto ? { texto } : {}), ...(tipo ? { tipo } : {}), inactivos, pagina: pag, por_pagina: 50 });
  const d = datosDe<{ total: number; filas: ArticuloVisto[] }>(r) ?? { total: 0, filas: [] };
  const q = (extra: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const t = "tipo" in extra ? extra.tipo : tipo;
    if (t) p.set("tipo", t);
    if (texto) p.set("q", texto);
    if ("inactivos" in extra ? extra.inactivos : inactivos ? "1" : undefined) p.set("inactivos", "1");
    const s = p.toString();
    return s ? `?${s}` : "";
  };
  const conCosto = veCosto(c);
  const barra = h`<div class="barra-lista">
    ${mandan(c) ? h`<a class="btn btn-primario" href="/articulos/nuevo${tipo ? `?tipo=${tipo}` : ""}">${ico("plus", 16)} Nuevo</a>` : ""}
    <form class="buscar" method="get" action="/articulos" role="search">
      ${tipo ? h`<input type="hidden" name="tipo" value="${tipo}">` : ""}
      <input name="q" value="${texto ?? ""}" placeholder="${decir(e.modo, "Nombre, código, código de barras o categoría")}" aria-label="${decir(e.modo, "Buscar productos y servicios")}">
      <button class="btn btn-icono" aria-label="Buscar">${ico("search", 18)}</button>
    </form>
    ${mandan(c) ? h`<a class="btn" href="/traer/articulos">${ico("upload", 16)} Traer lista</a>` : ""}
  </div>
  <div class="chips" role="group" aria-label="Tipo">
    <a class="chip" href="/articulos${q({ tipo: undefined })}" aria-current="${!tipo}">Todos</a>
    ${permitidos.map((t) => h`<a class="chip" href="/articulos${q({ tipo: t })}" aria-current="${tipo === t}">${NOMBRE_TIPO[t]}</a>`)}
    <a class="chip" href="/articulos${q({ inactivos: inactivos ? undefined : "1" })}" aria-current="${inactivos}">${ico("archive", 14)} Archivados</a>
  </div>`;
  const lista = d.filas.length
    ? h`<div class="lista-lado" data-lado><div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
        <thead><tr><th class="extra avz">Código</th><th>Nombre</th><th class="extra">Tipo</th><th class="num">Precio (sin impuesto)</th><th class="extra avz">Impuesto</th>${conCosto ? h`<th class="num extra avz">Costo</th>` : ""}</tr></thead>
        <tbody>${d.filas.map(
          (a) => h`<tr>
            <td data-label="Código" class="mono extra avz">${a.codigo ?? "—"}</td>
            <td data-label=""><a class="fila-enlace" href="/articulos/${a.id}">${a.nombre}</a>${a.categoria ? h` <span class="apagado" style="font-size:12px">· ${a.categoria}</span>` : ""}</td>
            <td data-label="Tipo" class="extra">${insignia(NOMBRE_TIPO[a.tipo], a.tipo === "iguala" ? "naranja" : a.tipo === "servicio" ? "info" : "acento")}</td>
            <td data-label="Precio" class="num tc-der">${a.precio_texto}${a.tipo === "iguala" && a.periodicidad ? h` <span class="apagado">/${a.periodicidad === "mensual" ? "mes" : a.periodicidad === "anual" ? "año" : "trim."}</span>` : ""}</td>
            <td data-label="Impuesto" class="extra avz">${IMPUESTOS.find(([k]) => k === a.impuesto)?.[1].split(" (")[0] ?? a.impuesto}</td>
            ${conCosto ? h`<td data-label="Costo" class="num extra avz">${formatoDinero(a.costo ?? 0)}</td>` : ""}
          </tr>`,
        )}</tbody></table></div></div>`
    : texto || tipo || inactivos
      ? vacio("search", "Nada con ese filtro", "Pruebe con otras palabras o quite el filtro.")
      : vacio("package", e.modo === "ambos" ? "Todavía no hay productos ni servicios" : `Todavía no hay ${e.modo}`, "Cree el primero, o traiga de una vez la lista que ya tiene en Excel.", mandan(c) ? h`<a class="btn btn-primario" href="/articulos/nuevo">${ico("plus", 16)} Nuevo</a><a class="btn" href="/traer/articulos">${ico("upload", 16)} Traer mi lista</a>` : undefined);
  const titulo = tipo ? (tipo === "iguala" ? "Igualas" : `${NOMBRE_TIPO[tipo]}s`) : decir(e.modo, "Productos y servicios");
  const cuerpo = h`${barra}${lista}${paginador({ total: d.total, pagina: pag, porPagina: 50, base: `/articulos${q({})}` })}`;
  return html(c, pagina(marco, { titulo, activo: "articulos", ruta: `/articulos${tipo ? `?tipo=${tipo}` : ""}`, migas: [{ etiqueta: decir(marco.empresa.modo, "Productos y servicios"), ruta: "/articulos" }, { etiqueta: titulo }], cuerpo }));
});

function formArticulo(c: C, o: { url: string; v: Partial<ArticuloVisto>; errores?: Record<string, string>; nuevo: boolean; existencia?: string; costo_inicial?: string }): Html {
  const e = c.get("marco").empresa;
  const v = o.v;
  const err = o.errores ?? {};
  const permitidos = tiposDelModo(e.modo);
  // Un artículo de antes de cambiar de giro conserva su tipo: guardarlo no lo convierte en otra cosa.
  const ajeno = !!v.tipo && !o.nuevo && !permitidos.includes(v.tipo);
  const tipos = ajeno ? [v.tipo!, ...permitidos] : permitidos;
  const ej = ejemplosDe(e.modo);
  const soloLectura = !mandan(c);
  const conCosto = veCosto(c);
  const tipoAhora = v.tipo ?? tipos[0]!;
  const esProducto = tipoAhora === "producto";
  // Lo que ya había se carga al crear el producto: lo pueden quienes mandan, con Inventario encendido.
  const cargaInicial = moduloEncendido(e, "inventario") && ["gerencia", "administrador"].includes(c.get("marco").usuario.rol);
  const precio = v.precio ?? 0;
  const imp = impuestoDe(precio, v.impuesto ?? ajustesFacturacion(e).impuesto);
  return h`${ajeno ? aviso(`Es de tipo «${NOMBRE_TIPO[v.tipo!]}» y su negocio ahora vende solo ${e.modo}: no sale en las listas, en las facturas nuevas ni en el bot. Sus facturas de antes siguen igual.`, "warn") : ""}<form method="post" action="${o.url}" class="form tarjeta">
    ${Object.keys(err).length ? h`<div class="ancho" role="alert">${aviso(err._ ?? "Revise lo marcado en rojo: falta algo o no quedó bien escrito.", "bad")}</div>` : ""}
    <fieldset ${soloLectura ? raw("disabled") : ""} style="display:contents;border:0">
    ${selector({ nombre: "tipo", etiqueta: "Tipo", opciones: tipos.map((t) => [t, NOMBRE_TIPO[t]]), valor: v.tipo ?? tipos[0]!, ...(tipos.includes("iguala") ? { ayuda: "Iguala mensual: un servicio que se cobra cada mes al mismo cliente." } : {}) })}
    ${campo({ nombre: "nombre", etiqueta: "Nombre", valor: v.nombre, requerido: true, error: err.nombre })}
    ${campo({ nombre: "precio", etiqueta: "Precio sin impuesto ($)", valor: dolares(v.precio) || "", requerido: true, inputmode: "decimal", error: err.precio, ayuda: "Lo que cobra antes del impuesto. El ITBMS se suma solo en la cotización y la factura." })}
    ${selector({ nombre: "impuesto", etiqueta: "Impuesto", opciones: IMPUESTOS, valor: v.impuesto ?? ajustesFacturacion(e).impuesto })}
    ${conCosto ? campo({ avz: true, nombre: "costo", etiqueta: "Costo ($)", valor: dolares(v.costo) || "", inputmode: "decimal", error: err.costo, ayuda: "Lo que le cuesta. Solo lo ven Contador, Gerencia y Administrador; nunca el cliente ni el bot." }) : ""}
    ${campo({ avz: true, nombre: "categoria", etiqueta: "Categoría", valor: v.categoria, placeholder: ej.categoria })}
    ${campo({ avz: true, nombre: "unidad", etiqueta: "Unidad", valor: v.unidad, placeholder: ej.unidad })}
    ${e.modo !== "servicios" ? h`<div class="solo-tipo" data-solo-tipo="producto" ${esProducto ? "" : raw("hidden")}>${campo({ avz: true, nombre: "codigo_barras", etiqueta: "Código de barras", valor: v.codigo_barras, inputmode: "numeric" })}</div>` : ""}
    ${tipos.includes("iguala") ? h`<div class="solo-tipo" data-solo-tipo="iguala" ${tipoAhora === "iguala" ? "" : raw("hidden")}>${selector({ nombre: "periodicidad", etiqueta: "Se cobra cada", opciones: PERIODOS, valor: v.periodicidad ?? "mensual" })}</div>` : ""}
    ${campo({ avz: true, nombre: "descripcion", etiqueta: "Descripción", valor: v.descripcion, tipo: "textarea", ancho: true, ayuda: "Sale en la cotización. Escriba lo que incluye." })}
    ${e.modo !== "servicios" ? h`<div class="ancho solo-tipo" data-solo-tipo="producto" ${esProducto ? "" : raw("hidden")}><div class="form">${casilla({ nombre: "lleva_inventario", etiqueta: "Lleva existencias (inventario)", marcada: v.lleva_inventario === undefined ? true : v.lleva_inventario === 1, ...(e.modo === "ambos" ? { ayuda: "Los servicios e igualas nunca llevan." } : {}) })}${o.nuevo && cargaInicial ? h`${campo({ nombre: "existencia", etiqueta: "¿Cuántos tiene ahora?", valor: o.existencia ?? "", inputmode: "decimal", placeholder: "0", error: err.existencia, ayuda: "Si ya tiene mercancía, escriba cuántos hay y cuánto le costó cada uno. Vacío: empieza en cero." })}${campo({ nombre: "costo_inicial", etiqueta: "Costo de cada uno ($)", valor: o.costo_inicial ?? "", inputmode: "decimal", error: err.costo_inicial, ayuda: "Sin ITBMS. Hace falta para que el inventario valga lo correcto en sus libros." })}` : ""}</div></div>` : ""}
    </fieldset>
    ${!o.nuevo && precio ? h`<p class="ancho ayuda-texto">Con impuesto: <b class="mono">${formatoDinero(precio + imp)}</b> (${formatoDinero(precio)} + ${formatoDinero(imp)}).</p>` : ""}
    ${soloLectura ? h`<p class="ancho ayuda-texto">${decir(e.modo, "Solo Gerencia y Administración cambian precios y productos.")}</p>` : h`<div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} ${o.nuevo ? "Crear" : "Guardar cambios"}</button><a class="btn" href="${o.nuevo ? "/articulos" : `/articulos/${v.id}`}">Cancelar</a>${masOpciones("Más opciones", "costo, categoría, unidad, descripción")}</div>`}
  </form>`;
}

function entradaDe(b: Cuerpo, conCosto: boolean, modo: string) {
  const tipo = txt(b, "tipo") as TipoArticulo | undefined;
  return {
    tipo,
    nombre: txt(b, "nombre") ?? "",
    precio: txt(b, "precio") ?? "",
    impuesto: txt(b, "impuesto") || undefined,
    ...(conCosto && txt(b, "costo") ? { costo: txt(b, "costo") } : {}),
    categoria: txt(b, "categoria") ?? "",
    ...(txt(b, "unidad") ? { unidad: txt(b, "unidad") } : {}),
    ...(modo !== "servicios" ? { codigo_barras: txt(b, "codigo_barras") ?? "", lleva_inventario: marcado(b, "lleva_inventario") } : {}),
    ...(tipo === "iguala" ? { periodicidad: txt(b, "periodicidad") || "mensual" } : {}),
    descripcion: txt(b, "descripcion") ?? "",
  };
}

function errores(r: { ok: false; mensaje: string; campos?: Record<string, string> }) {
  return r.campos ? r.campos : { _: r.mensaje };
}

articulos.get("/articulos/nuevo", (c) => {
  const marco = c.get("marco");
  if (!mandan(c)) return c.redirect("/articulos", 302);
  const t = c.req.query("tipo");
  const v: Partial<ArticuloVisto> = TIPOS.includes(t as TipoArticulo) ? { tipo: t as TipoArticulo } : {};
  const cuerpo = formArticulo(c, { url: "/articulos/nuevo", v, nuevo: true });
  return html(c, pagina(marco, { titulo: decir(marco.empresa.modo, "Nuevo producto o servicio"), activo: "articulos", ruta: "/articulos/nuevo", migas: [{ etiqueta: decir(marco.empresa.modo, "Productos y servicios"), ruta: "/articulos" }, { etiqueta: "Nuevo" }], cuerpo }));
});

articulos.post("/articulos/nuevo", async (c) => {
  const marco = c.get("marco");
  const b = await formulario(c);
  const e = entradaDe(b, veCosto(c), marco.empresa.modo);
  const existencia = (txt(b, "existencia") ?? "").replace(",", ".").trim();
  const costoInicial = (txt(b, "costo_inicial") ?? "").trim();
  const carga = e.tipo === "producto" && "lleva_inventario" in e && e.lleva_inventario && Number(existencia) > 0;
  // Antes de crear nada: sin el costo, lo que ya hay valdría cero en los libros.
  const previos: Record<string, string> = {};
  if (existencia && !(Number(existencia) >= 0)) previos.existencia = "Escriba cuántos hay, en números.";
  else if (carga && !costoInicial) previos.costo_inicial = "Escriba cuánto le costó cada uno (sin ITBMS) para cargar lo que ya tiene.";
  const r = Object.keys(previos).length ? null : await correrAccion(c, "articulos.crear", e);
  const d = r ? datosDe<ArticuloVisto>(r) : null;
  if (d) {
    let extra = "";
    if (carga) {
      const ri = await correrAccion(c, "inventario.inicial", { articulo_id: d.id, cantidad: existencia, costo: costoInicial });
      extra = ri.ok ? ` Entraron ${existencia} al inventario.` : ` No se pudo cargar lo que ya tiene: ${ri.mensaje} Cárguelo en Inventario.`;
    }
    avisar(c, `${d.nombre} quedó creado con el código ${d.codigo}.${extra}`);
    return ir(c, `/articulos/${d.id}`);
  }
  const cuerpo = formArticulo(c, { url: "/articulos/nuevo", v: { ...e, precio: undefined, costo: undefined } as Partial<ArticuloVisto>, errores: r ? (r.ok ? {} : errores(r)) : previos, nuevo: true, existencia, costo_inicial: costoInicial });
  return html(c, pagina(marco, { titulo: decir(marco.empresa.modo, "Nuevo producto o servicio"), activo: "articulos", ruta: "/articulos/nuevo", migas: [{ etiqueta: decir(marco.empresa.modo, "Productos y servicios"), ruta: "/articulos" }, { etiqueta: "Nuevo" }], cuerpo }), 422);
});

async function ficha(c: C, a: ArticuloVisto, errs?: Record<string, string>): Promise<Html> {
  const marco = c.get("marco");
  const db = c.get("db");
  const notas = await todos<NotaHilo>(db, "SELECT id, tipo, texto, vence, hecha, quien, creada_en FROM notas_actividades WHERE entidad = 'articulo' AND entidad_id = ? ORDER BY creada_en DESC LIMIT 100", a.id);
  const nCambios = (await uno<{ n: number }>(db, "SELECT COUNT(*) AS n FROM bitacora WHERE entidad = 'articulo' AND entidad_id = ?", a.id))?.n ?? 0;
  const puedeBitacora = ["contador", "gerencia", "administrador"].includes(marco.usuario.rol);
  const cabeza = h`<div class="ficha-cabeza"><div class="acciones">
    <span class="mono apagado">${a.codigo ?? ""}</span> ${insignia(NOMBRE_TIPO[a.tipo], "acento")} ${a.activo ? "" : insignia("Archivado", "dim")}
    ${mandan(c) ? h`<form method="post" action="/articulos/${a.id}/archivar"><input type="hidden" name="activo" value="${a.activo ? "0" : "1"}"><button class="btn">${ico(a.activo ? "archive" : "archive-restore", 16)} ${a.activo ? "Archivar" : "Reactivar"}</button></form>` : ""}
  </div></div>`;
  const botones = inteligentes([
    { icono: "sticky-note", etiqueta: "Notas", n: notas.length, ruta: "#hilo-t" },
    ...(puedeBitacora ? [{ icono: "history", etiqueta: "Cambios", n: nCambios, ruta: `/ajustes/bitacora?entidad=articulo&entidad_id=${a.id}` }] : []),
  ]);
  const cuerpo = h`${cabeza}${botones}${formArticulo(c, { url: `/articulos/${a.id}`, v: a, ...(errs ? { errores: errs } : {}), nuevo: false })}${hilo("articulo", a.id, notas, `/articulos/${a.id}`)}`;
  return pagina(marco, { titulo: a.nombre, activo: "articulos", ruta: `/articulos/${a.id}`, migas: [{ etiqueta: decir(marco.empresa.modo, "Productos y servicios"), ruta: "/articulos" }, { etiqueta: a.nombre }], cuerpo });
}

articulos.get("/articulos/:id", async (c) => {
  const a = datosDe<ArticuloVisto>(await correrAccion(c, "articulos.ver", { id: c.req.param("id") }));
  if (!a) return c.notFound();
  return html(c, await ficha(c, a));
});

articulos.post("/articulos/:id", async (c) => {
  const aid = c.req.param("id");
  const e = entradaDe(await formulario(c), veCosto(c), c.get("marco").empresa.modo);
  const r = await correrAccion(c, "articulos.actualizar", { id: aid, ...e });
  if (r.ok) {
    avisar(c, "Cambios guardados.");
    return ir(c, `/articulos/${aid}`);
  }
  const a = datosDe<ArticuloVisto>(await correrAccion(c, "articulos.ver", { id: aid }));
  if (!a) return c.notFound();
  return html(c, await ficha(c, a, errores(r)), 422);
});

articulos.post("/articulos/:id/archivar", async (c) => {
  const aid = c.req.param("id");
  const activo = txt(await formulario(c), "activo") === "1";
  const r = await correrAccion(c, "articulos.archivar", { id: aid, activo });
  avisar(c, r.ok ? (activo ? "Reactivado." : "Archivado. Nada se borró.") : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/articulos/${aid}`);
});
