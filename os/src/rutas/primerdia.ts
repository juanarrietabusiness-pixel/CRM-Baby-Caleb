import { Hono } from "hono";
import type { App, C, Cuerpo } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, marcado, textoError, txt, valores } from "./comun";
import { h, ico, raw, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, casilla, insignia, selector } from "../ui/componentes";
import { ErrorUsuario } from "../nucleo/errores";
import { b64 } from "../seguridad/cripto";
import { decir, tiposDelModo } from "../nucleo/giro";
import { ajustesBot } from "../bot/motor";
import { NOMBRE_TIPO_FICHA, type TipoFicha } from "../bot/conocimiento";
import { esRubro, preguntasDe, rubrosDe, type Rubro } from "../bot/entrevista";

/** El primer día: traer las listas que ya existen y enseñarle al bot. */
export const primerdia = new Hono<App>();

const zona = (acepta: string, texto: string, pie: string) => h`<label class="zona" data-zona><input type="file" name="archivo" accept="${acepta}" aria-label="${texto}">
  ${ico("file-text", 28)}<b data-zona-nombre>${texto}</b><span class="ayuda-texto">${pie}</span></label>`;
const plegado = (titulo: string, dentro: Html, abierto = false) => h`<details ${abierto ? raw("open") : ""}><summary class="ayuda-texto" style="cursor:pointer;min-height:44px;display:flex;align-items:center">${titulo}</summary>${dentro}</details>`;
const archivoDe = (b: Cuerpo) => (b.archivo instanceof File && b.archivo.size > 0 ? b.archivo : null);

// ── Traer una lista ──────────────────────────────────────────────────────
type Que = "clientes" | "articulos";
const LISTAS: Record<Que, { titulo: string; modulo: string; de: string; donde: string; columnas: string; accion: string }> = {
  clientes: { titulo: "Traer sus clientes", modulo: "contactos", de: "Clientes", donde: "/contactos", columnas: "nombre, celular, correo, RUC, DV y dirección", accion: "contactos.importar" },
  articulos: { titulo: "Traer su lista de productos y servicios", modulo: "articulos", de: "Productos y servicios", donde: "/articulos", columnas: "nombre, precio, costo, código, categoría e ITBMS", accion: "articulos.importar" },
};
interface Leida { columnas: Record<string, string>; total: number; entran: number; filas: (Record<string, unknown> & { nombre: string; entra: boolean; repetido: boolean; problema: string | null })[] }
const EJEMPLO: Record<Que, string> = { clientes: "Nombre\tCelular\tCorreo", articulos: "Nombre\tPrecio\tCategoría" };

function pagLista(c: C, que: Que, cuerpo: Html, status = 200): Response {
  const l = LISTAS[que];
  const modo = c.get("marco").empresa.modo;
  return html(c, pagina(c.get("marco"), { titulo: decir(modo, l.titulo), activo: l.modulo, ruta: `/traer/${que}`, migas: [{ etiqueta: decir(modo, l.de), ruta: l.donde }, { etiqueta: "Traer una lista" }], cuerpo }), status);
}

function formLista(c: C, que: Que, texto = "", error = ""): Html {
  const l = LISTAS[que];
  const modo = c.get("marco").empresa.modo;
  return h`${error ? aviso(error, "bad") : ""}<section class="tarjeta" style="max-width:760px">
    <p class="ayuda-texto">Suba el Excel que ya tiene, o cópielo de la hoja y péguelo. El sistema reconoce solo ${l.columnas}. Antes de guardar, se lo enseña.</p>
    <form method="post" action="/traer/${que}" class="subir" enctype="multipart/form-data">
      ${zona(".xlsx,.csv,.txt", "Toque para escoger, o arrastre el archivo aquí", "Excel (.xlsx) o CSV")}
      ${plegado("O pegue la lista", h`<div class="campo"><label class="sr-only" for="f-texto-lista">La lista</label><textarea id="f-texto-lista" name="texto" rows="8" placeholder="${EJEMPLO[que]}">${texto}</textarea></div>`, !!texto)}
      ${que === "articulos" ? h`${casilla({ nombre: "con_itbms", etiqueta: "Los precios de la lista ya traen el ITBMS adentro" })}
        ${modo === "ambos" ? selector({ nombre: "tipo", etiqueta: "Lo que trae la lista son", opciones: [["producto", "Productos"], ["servicio", "Servicios"]] }) : ""}` : ""}
      <div class="acciones"><button class="btn btn-primario" data-ocupado="Leyendo…">${ico("upload", 16)} Leer la lista</button><a class="btn" href="${l.donde}">Cancelar</a></div>
    </form></section>`;
}

const esLista = (x: string): x is Que => x === "clientes" || x === "articulos";
function exigirLista(c: C): Que {
  const q = c.req.param("que") ?? "";
  if (!esLista(q)) throw new ErrorUsuario("Esa lista no existe.", "no_encontrado");
  if (!["gerencia", "administrador"].includes(c.get("marco").usuario.rol)) throw new ErrorUsuario("Traer una lista entera lo hace Gerencia o Administración.", "prohibido");
  return q;
}

primerdia.get("/traer/:que", (c) => pagLista(c, exigirLista(c), formLista(c, exigirLista(c))));

primerdia.post("/traer/:que", async (c) => {
  const que = exigirLista(c);
  const b = await formulario(c);
  const a = archivoDe(b), texto = txt(b, "texto") ?? "";
  if (!a && !texto) return pagLista(c, que, formLista(c, que, "", "Escoja el archivo o pegue la lista."), 422);
  if (a && a.size > 5_000_000) return pagLista(c, que, formLista(c, que, "", "Ese archivo pesa más de 5 MB. Déjele solo la hoja de la lista."), 422);
  const r = await correrAccion(c, "importar.leer", { que, ...(a ? { archivo_base64: b64(new Uint8Array(await a.arrayBuffer())) } : { texto }), ...(marcado(b, "con_itbms") ? { precio_con_itbms: true } : {}) });
  const d = datosDe<Leida>(r);
  if (!d) return pagLista(c, que, formLista(c, que, a ? "" : texto, textoError(r)), 422);
  const entran = d.filas.filter((f) => f.entra);
  const cols: [string, string][] = que === "clientes" ? [["nombre", "Nombre"], ["celular", "Celular"], ["correo", "Correo"], ["ruc", "RUC"]] : [["nombre", "Nombre"], ["precio_texto", "Precio sin ITBMS"], ["categoria", "Categoría"], ["codigo", "Código"]];
  // Primero lo que necesita ojos: lo que no entra y lo que entra sin un dato.
  const orden = [...d.filas].sort((x, y) => Number(!!y.problema) - Number(!!x.problema) || Number(y.repetido) - Number(x.repetido));
  const cuerpo = h`<section class="tarjeta">
      <p><b>${d.entran}</b> de ${d.total} ${d.entran === 1 ? "entra" : "entran"}${d.filas.some((f) => f.repetido) ? ` · ${d.filas.filter((f) => f.repetido).length} ya ${d.filas.filter((f) => f.repetido).length === 1 ? "estaba" : "estaban"}` : ""}.</p>
      <p class="ayuda-texto">Leí: ${Object.entries(d.columnas).map(([k, v]) => `${k.replace("_", " ")} ← «${v}»`).join(" · ")}. ¿Algo quedó en la columna que no es? Cambie los títulos en su hoja y vuelva a subirla.</p>
      <form method="post" action="/traer/${que}/guardar" class="acciones">
        <input type="hidden" name="filas" value="${JSON.stringify(entran.map(({ entra: _e, repetido: _r, problema: _p, precio_texto: _t, ...f }) => f))}">
        ${txt(b, "tipo") ? h`<input type="hidden" name="tipo" value="${txt(b, "tipo")}">` : ""}
        ${d.entran ? h`<button class="btn btn-primario">${ico("check", 16)} Guardar ${d.entran}</button>` : ""}<a class="btn" href="/traer/${que}">Escoger otra lista</a></form></section>
    <div class="tabla"><table class="tablecards"><thead><tr>${cols.map(([, t]) => h`<th>${t}</th>`)}<th></th></tr></thead><tbody>
      ${orden.slice(0, 60).map((f) => h`<tr>${cols.map(([k, t]) => h`<td data-label="${k === "nombre" ? "" : t}">${String(f[k] ?? "") || "—"}</td>`)}<td data-label="">${f.repetido ? insignia("Ya está", "dim") : f.problema ? h`${insignia(f.entra ? "Revisar" : "No entra", f.entra ? "warn" : "bad")} <span class="ayuda-texto">${f.problema}</span>` : insignia("Entra", "ok")}</td></tr>`)}</tbody></table></div>
    ${d.total > 60 ? h`<p class="ayuda-texto">Se muestran 60 de ${d.total}.</p>` : ""}`;
  return pagLista(c, que, cuerpo);
});

primerdia.post("/traer/:que/guardar", async (c) => {
  const que = exigirLista(c);
  const b = await formulario(c);
  let filas: unknown;
  try {
    filas = JSON.parse(txt(b, "filas") ?? "[]");
  } catch {
    filas = [];
  }
  const tipo = tiposDelModo(c.get("marco").empresa.modo).find((t) => t === txt(b, "tipo"));
  const r = await correrAccion(c, LISTAS[que].accion, { filas, ...(que === "articulos" && tipo ? { tipo } : {}) });
  const d = datosDe<{ nuevos: number; ya_estaban: number }>(r);
  avisar(c, d ? `Listo: ${d.nuevos} guardados${d.ya_estaban ? `; ${d.ya_estaban} ya estaban y no se tocaron` : ""}.` : textoError(r), d ? "ok" : "bad");
  return ir(c, d ? LISTAS[que].donde : `/traer/${que}`);
});

// ── Enseñe a su bot ──────────────────────────────────────────────────────
primerdia.use("/bot/ensenar/*", soloMandan);
primerdia.use("/bot/ensenar", soloMandan);
async function soloMandan(c: C, next: () => Promise<void>): Promise<void> {
  if (!["gerencia", "administrador"].includes(c.get("marco").usuario.rol)) throw new ErrorUsuario("Al bot le enseña Gerencia o Administración.", "prohibido");
  await next();
}

const pagBot = (c: C, titulo: string, cuerpo: Html, status = 200) =>
  html(c, pagina(c.get("marco"), { titulo, activo: "crm", ruta: "/bot/ensenar", migas: [{ etiqueta: "Mi bot", ruta: "/bot" }, { etiqueta: titulo }], cuerpo }), status);

function pantallaEnsenar(c: C, rubro: Rubro | null, o: { v?: Record<string, string>; corregir?: Record<string, string>; error?: string } = {}): Html {
  const e = c.get("marco").empresa;
  const conIa = ajustesBot(e).proveedor === "anthropic";
  return h`${o.error ? aviso(o.error, "bad") : ""}
    <section class="tarjeta" style="max-width:820px" aria-labelledby="t-ent"><div class="tarjeta-titulo" id="t-ent">${ico("messages-square", 18)} Cuéntele de su negocio</div>
      <p class="ayuda-texto">Conteste como se lo diría a alguien nuevo en su equipo. Salte lo que no aplique. Los precios no van aquí: el bot los lee de su catálogo.</p>
      <div class="chips" style="margin-top:12px" role="group" aria-label="¿Qué tipo de negocio es?">${rubrosDe(e.modo).map(([r, t]) => h`<a class="chip" href="/bot/ensenar?rubro=${r}" aria-current="${r === rubro}">${t}</a>`)}</div>
      ${rubro ? h`<form method="post" action="/bot/ensenar" style="display:flex;flex-direction:column;gap:16px;margin-top:14px"><input type="hidden" name="rubro" value="${rubro}">
        ${preguntasDe(rubro).map((p, i) => h`<div class="campo ${o.corregir?.[p.id] ? "con-error" : ""}"><label for="f-r_${p.id}"><b>${i + 1}. ${p.pregunta}</b></label>
          <textarea id="f-r_${p.id}" name="r_${p.id}" rows="3" placeholder="${p.ejemplo}">${o.v?.[p.id] ?? ""}</textarea>${o.corregir?.[p.id] ? h`<span class="err">${o.corregir[p.id]}</span>` : ""}</div>`)}
        <div class="acciones"><button class="btn btn-primario" data-ocupado="Armando…">${ico("check", 16)} Seguir y revisar</button></div></form>` : h`<p class="ayuda-texto" style="margin-top:10px">Escoja el que más se parezca y salen las preguntas.</p>`}
    </section>
    <section class="tarjeta" style="max-width:820px" aria-labelledby="t-mat"><div class="tarjeta-titulo" id="t-mat">${ico("sparkles", 18)} O que lo lea la IA</div>
      ${conIa ? h`<p class="ayuda-texto">De su página web, un PDF o un texto saca las fichas solas. Quedan en borrador para que usted las revise.</p>
      <form method="post" action="/bot/ensenar/material" class="subir" enctype="multipart/form-data">
        <div class="campo"><label for="f-web">Su página web</label><input id="f-web" name="web" inputmode="url" placeholder="www.sunegocio.com"></div>
        ${plegado("Un PDF", zona("application/pdf", "Toque para escoger, o arrastre el PDF aquí", "Hasta 7 MB"))}
        ${plegado("Un texto", h`<div class="campo"><label class="sr-only" for="f-material">El texto</label><textarea id="f-material" name="texto" rows="6" placeholder="Pegue aquí lo que ya tenga escrito"></textarea></div>`)}
        <div class="acciones"><button class="btn" data-ocupado="Leyendo… puede tardar un minuto">${ico("sparkles", 16)} Leer y armar fichas</button></div></form>` : h`<p class="ayuda-texto">Hace falta la llave de la IA. Las preguntas de arriba funcionan sin ella.</p><a class="btn" href="/ajustes/conexiones#cerebro">${ico("key-round", 16)} Poner la llave</a>`}
    </section>`;
}

primerdia.get("/bot/ensenar", (c) => {
  const r = c.req.query("rubro");
  return pagBot(c, "Enseñe a su bot", pantallaEnsenar(c, esRubro(r) ? r : null));
});

primerdia.post("/bot/ensenar", async (c) => {
  const b = await formulario(c);
  const rubro = txt(b, "rubro");
  if (!esRubro(rubro)) return ir(c, "/bot/ensenar");
  const v = Object.fromEntries(preguntasDe(rubro).map((p) => [p.id, txt(b, `r_${p.id}`) ?? ""]));
  const r = await correrAccion(c, "conocimiento.entrevista", { rubro, respuestas: Object.entries(v).filter(([, t]) => t).map(([id, texto]) => ({ id, texto })) });
  const d = datosDe<{ hechas: { id: string }[]; corregir: Record<string, string> }>(r);
  if (!d || Object.keys(d.corregir).length) return pagBot(c, "Enseñe a su bot", pantallaEnsenar(c, rubro, { v, corregir: d?.corregir, error: d ? "Hay algo por corregir abajo. No se guardó nada todavía." : textoError(r) }), 422);
  avisar(c, `Listas ${d.hechas.length} fichas. Léalas y publíquelas.`);
  return ir(c, "/bot/ensenar/revisar");
});

primerdia.post("/bot/ensenar/material", async (c) => {
  const b = await formulario(c);
  const a = archivoDe(b), web = txt(b, "web"), texto = txt(b, "texto");
  if (a && a.size > 7_000_000) return pagBot(c, "Enseñe a su bot", pantallaEnsenar(c, null, { error: "Ese PDF pesa más de 7 MB. Pruebe con uno más corto." }), 422);
  const r = await correrAccion(c, "conocimiento.leer_material", a ? { pdf_base64: b64(new Uint8Array(await a.arrayBuffer())) } : web ? { web } : { texto: texto ?? "" });
  const d = datosDe<{ hechas: unknown[] }>(r);
  if (!d) return pagBot(c, "Enseñe a su bot", pantallaEnsenar(c, null, { error: textoError(r) }), 422);
  avisar(c, `Salieron ${d.hechas.length} fichas. Léalas: usted conoce el negocio, la IA no.`);
  return ir(c, "/bot/ensenar/revisar");
});

interface FichaVista { id: string; tipo: TipoFicha; titulo: string; contenido: string }
primerdia.get("/bot/ensenar/revisar", async (c) => {
  const d = datosDe<{ filas: FichaVista[] }>(await correrAccion(c, "conocimiento.buscar", { estado: "borrador" }));
  const fs = d?.filas ?? [];
  return pagBot(c, "Revisar lo que aprendió", fs.length
    ? h`<p class="ayuda-texto">El bot todavía no usa nada de esto. Quítele la marca a lo que no esté bien.</p>
      <form method="post" action="/bot/ensenar/publicar" style="display:flex;flex-direction:column;gap:12px;max-width:820px">
        ${fs.map((f) => h`<section class="tarjeta"><label class="check"><input type="checkbox" name="id" value="${f.id}" checked> <b>${f.titulo}</b></label>
          <p style="white-space:pre-line;margin-top:6px">${f.contenido}</p><p class="ayuda-texto">${NOMBRE_TIPO_FICHA[f.tipo]} · <a href="/conocimiento/${f.id}">Corregirla</a></p></section>`)}
        <div class="acciones"><button class="btn btn-primario">${ico("check", 16)} Publicar lo marcado</button><a class="btn" href="/bot">Dejarlo para después</a></div></form>`
    : h`<section class="tarjeta" style="max-width:820px">${aviso("No queda nada por revisar.", "ok")}<div class="acciones" style="margin-top:12px"><a class="btn btn-primario" href="/conversaciones/probar">${ico("bot", 16)} Probar el bot</a><a class="btn" href="/bot/ensenar">Enseñarle más</a></div></section>`);
});

primerdia.post("/bot/ensenar/publicar", async (c) => {
  const ids = valores(await formulario(c), "id").filter(Boolean).slice(0, 60);
  if (!ids.length) { avisar(c, "Marque al menos una.", "bad"); return ir(c, "/bot/ensenar/revisar"); }
  let n = 0, falla = "";
  for (const id of ids) {
    const r = await correrAccion(c, "conocimiento.publicar", { id });
    if (r.ok) n++;
    else falla = textoError(r);
  }
  avisar(c, falla ? `Publicadas ${n}. Una no se pudo: ${falla}` : `Publicadas ${n}. Pregúntele algo como si fuera un cliente.`, falla ? "bad" : "ok");
  return ir(c, falla ? "/bot/ensenar/revisar" : "/conversaciones/probar");
});
