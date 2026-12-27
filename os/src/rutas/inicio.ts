import { Hono } from "hono";
import type { App, C } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, marcado, rutaSegura, txt } from "./comun";
import { h, ico, raw, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, campo, cuando, insignia, selector, vacio } from "../ui/componentes";
import { buscarEnGuia, sinTildes, tareasVisibles } from "../ui/guia";
import type { BotonExplicado } from "../ui/mapa";
import { tieneCerebro, ultimoDelHilo } from "../agente/motor";
import type { GrupoEncontrado } from "../acciones/ayudante";
import { leerEmpresa, moduloEncendido } from "../nucleo/empresa";
import { todos, uno } from "../nucleo/db";
import { formatoDinero } from "../nucleo/dinero";
import { celularBonito } from "../nucleo/formatos";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { ajustesFacturacion } from "../acciones/sistema";
import { avisosPara } from "../nucleo/avisos";
import type { Paso, Pendiente } from "../acciones/inicio";
import { verArchivo } from "../acciones/archivos";
import { paletaGuardada } from "../acciones/marca";
import { ErrorUsuario } from "../nucleo/errores";
import { guardarLogo, puedeVerArchivo } from "../acciones/documentos";
import { paletaDeArchivo, paletaDePixeles, pixelesDeBase64 } from "../nucleo/paleta";
import { apoyoLogo, coloresDelLogo } from "../ui/marca";
import { decir } from "../nucleo/giro";

export const inicio = new Hono<App>();

// ── Inicio ───────────────────────────────────────────────────────────────
interface Pasos { hechos: number; total: number; terminados: boolean; visible: boolean; sigue: Paso | null; pasos: Paso[] }

const paso = (x: Paso, sigue: boolean): Html => h`<li class="${x.hecho ? "hecho" : sigue ? "sigue" : ""}">${x.hecho ? ico("circle-check", 20) : ico("circle", 20)}
  <span><b>${x.titulo}</b>${x.hecho ? h`<span class="sr-only"> (hecho)</span>` : h`<small>${x.detalle}</small>`}</span>
  ${x.hecho ? "" : h`<a class="btn ${sigue ? "btn-primario" : ""}" href="${x.ruta}">${x.boton}</a>`}</li>`;

/** Los primeros pasos: el que sigue, grande; los demás, en una lista que se va tachando. */
function tarjetaPasos(p: Pasos): Html {
  const pct = Math.round((p.hechos / p.total) * 100);
  return h`<section class="tarjeta primeros" aria-labelledby="t-pasos">
    <div class="primeros-cabeza"><h2 id="t-pasos">Deje su negocio listo</h2><span class="ayuda-texto">${p.hechos} de ${p.total}</span>
      <form method="post" action="/primeros-pasos/ocultar"><button class="btn btn-icono" aria-label="Ocultar los primeros pasos" title="Ocultar">${ico("x", 16)}</button></form></div>
    <div class="barra-avance" role="progressbar" aria-valuemin="0" aria-valuemax="${p.total}" aria-valuenow="${p.hechos}" aria-label="Primeros pasos"><span style="width:${pct}%"></span></div>
    ${p.sigue ? h`<ol>${paso(p.sigue, true)}</ol>` : ""}
    <details><summary>Ver los ${p.total} pasos ${ico("chevron-down", 14, "chev")}</summary><ol>${p.pasos.map((x) => paso(x, false))}</ol></details>
  </section>`;
}

inicio.get("/", async (c) => {
  const marco = c.get("marco");
  const e = marco.empresa;
  const rol = marco.usuario.rol;
  const manda = rol === "gerencia" || rol === "administrador";
  const enc = (id: string) => moduloEncendido(e, id);
  const conDinero = enc("contabilidad") && rol !== "vendedor";
  // Todo a la vez: cada lectura es un viaje a la base y ninguna espera a otra.
  const [hoy, pasos, tareas, avisos, plata] = await Promise.all([
    correrAccion(c, "inicio.para_hoy", {}).then((r) => datosDe<{ pendientes: Pendiente[] }>(r)?.pendientes ?? []),
    manda && !e.ajustes.primeros_pasos?.ocultos ? correrAccion(c, "inicio.primeros_pasos", {}).then((r) => datosDe<Pasos>(r)) : null,
    todos<{ id: string; texto: string; vence: string | null; ficha: string | null; entidad: string; entidad_id: string }>(
      c.get("db"),
      `SELECT n.id, n.texto, n.vence, n.entidad, n.entidad_id,
              CASE n.entidad WHEN 'contacto' THEN (SELECT nombre FROM contactos WHERE id = n.entidad_id) WHEN 'articulo' THEN (SELECT nombre FROM articulos WHERE id = n.entidad_id) END AS ficha
         FROM notas_actividades n WHERE n.tipo = 'tarea' AND n.hecha = 0 ORDER BY n.vence IS NULL, n.vence LIMIT 6`,
    ),
    avisosPara(c.get("db"), rol, 20),
    conDinero ? correrAccion(c, "dinero.resumen", {}).then((r) => datosDe<{ banco_texto: string; le_deben: { facturas: number; monto_texto: string; vencido: number; vencido_texto: string }; por_pagar: { gastos: number; monto_texto: string } }>(r)) : null,
  ]);
  // Los pagos y lo que espera su sí ya salen en «Para hoy»: no se repiten como aviso.
  const otros = avisos.filter((a) => a.entidad !== "cobro" && a.entidad !== "por_confirmar").slice(0, 6);

  const rapidos: Html[] = [];
  const rapido = (si: boolean, ruta: string, icono: string, texto: string, principal = false) => { if (si) rapidos.push(h`<a class="btn ${principal ? "btn-primario" : ""}" href="${ruta}">${ico(icono, 16)} ${texto}</a>`); };
  rapido(enc("facturacion") && rol !== "contador", "/facturas/nueva", "plus", "Nueva factura", true);
  rapido(enc("contactos"), "/contactos/nuevo?cliente=1", "user-plus", "Nuevo cliente");
  rapido(enc("ventas") && rol !== "contador", "/ventas/nueva", "file-text", "Nueva cotización");
  rapido(enc("gastos") && rol !== "vendedor", "/gastos/nuevo", "wallet", "Anotar un gasto");

  const mandaAqui = rol === "gerencia" || rol === "administrador";
  const ej = mandaAqui ? datosDe<{ hay: boolean; contactos: number; articulos: number }>(await correrAccion(c, "ejemplo.ver", {})) : null;
  const ejemplo = !ej ? "" : ej.hay
    ? h`<div class="aviso warn" role="status">${ico("flask-conical", 18)}<span>Hay <b>datos de ejemplo</b> (${ej.contactos} clientes y ${ej.articulos} para vender). Cuando ya no los necesite, quítelos: lo suyo no se toca.</span>
        <form method="post" action="/ejemplo/borrar"><button class="btn" data-confirmar="¿Quitar los datos de ejemplo? Lo que usted creó no se toca.">${ico("trash-2", 16)} Quitar los de ejemplo</button></form></div>`
    : pasos && !pasos.terminados && pasos.visible
      ? h`<form method="post" action="/ejemplo/cargar" class="acciones"><span class="ayuda-texto">¿Quiere ver el sistema con algo adentro antes de poner lo suyo?</span><button class="btn" data-ocupado="Cargando…">${ico("flask-conical", 16)} Cargar datos de ejemplo</button></form>`
      : "";
  const cuerpo = h`
    <div class="saludo"><h2>Buenas, ${marco.usuario.nombre.split(" ")[0]}.</h2><div class="acciones">${rapidos}</div></div>
    ${pasos && !pasos.terminados && pasos.visible ? tarjetaPasos(pasos) : ""}
    ${ejemplo}
    <section aria-labelledby="t-hoy">
      <h2 id="t-hoy" class="seccion">Para hoy ${hoy.length ? h`<span class="n">${hoy.length}</span>` : ""}</h2>
      ${hoy.length
        ? h`<div class="para-hoy">${hoy.map((p) => h`<article class="${p.urgente ? "urgente" : ""}">${ico(p.icono, 20)}<span><b>${p.texto}</b>${p.detalle ? h`<small>${p.detalle}</small>` : ""}</span><a class="btn ${p.urgente ? "btn-primario" : ""}" href="${p.ruta}" aria-label="${p.boton}: ${p.texto}">${p.boton}</a></article>`)}</div>`
        : vacio("party-popper", "Está al día", "No hay nada esperando por usted.")}
    </section>
    ${plata ? h`<div class="contadores tres">
      <a class="contador" href="/dinero"><span class="que">${ico("landmark", 16)} En el banco</span><span class="num">${plata.banco_texto}</span></a>
      <a class="contador" href="/facturas/por-cobrar"><span class="que">${ico("hand-coins", 16)} Le deben</span><span class="num">${plata.le_deben.monto_texto}</span>${plata.le_deben.vencido ? h`<span class="ayuda-texto rojo">${plata.le_deben.vencido_texto} vencido</span>` : ""}</a>
      <a class="contador" href="/gastos?estado=por_pagar"><span class="que">${ico("wallet", 16)} Por pagar</span><span class="num">${plata.por_pagar.monto_texto}</span></a>
    </div>` : ""}
    ${tareas.length || otros.length ? h`<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:18px">
      ${tareas.length ? h`<section class="tarjeta" aria-labelledby="t-tareas"><div class="tarjeta-titulo" id="t-tareas">${ico("list-checks", 18)} Sus tareas</div>
        <div class="pila">${tareas.map((t) => h`<div class="ficha-mini" style="flex-direction:row;align-items:center;gap:10px">
          <a href="/${t.entidad === "contacto" ? "contactos" : "articulos"}/${t.entidad_id}" style="flex:1;color:inherit">${t.texto.slice(0, 90)}<br><span class="ayuda-texto" style="font-size:12px">${t.ficha ?? ""} ${t.vence ? h`· ${insignia(`para el ${t.vence}`, "warn")}` : ""}</span></a>
          <form method="post" action="/notas/${t.id}/hecha"><input type="hidden" name="volver" value="/"><button class="btn btn-icono" aria-label="Marcar como hecha: ${t.texto.slice(0, 60)}">${ico("check", 16)}</button></form></div>`)}</div></section>` : ""}
      ${otros.length ? h`<section class="tarjeta" aria-labelledby="t-avisos"><div class="tarjeta-titulo" id="t-avisos">${ico("bell", 18)} Avisos para usted</div>
        <div class="pila">${otros.map((a) => h`<div class="ficha-mini" style="flex-direction:row;align-items:center;gap:10px">
          <a href="${a.enlace ?? "/"}" style="flex:1;color:inherit">${a.texto}<br><span class="ayuda-texto" style="font-size:12px">${cuando(a.creado_en)}</span></a>
          <form method="post" action="/avisos/${a.id}/visto"><button class="btn btn-icono" aria-label="Dar por visto">${ico("check", 16)}</button></form></div>`)}</div></section>` : ""}
    </div>` : ""}
    <button type="button" class="tarjeta preguntar" data-abrir-ayudante aria-haspopup="dialog" style="text-align:left;cursor:pointer;font:inherit;color:inherit">
      <span>${ico("circle-help", 18)} ¿No sabe dónde se hace algo? <b>Pregunte en Ayuda</b></span><span class="ayuda-texto">Escríbalo con sus palabras y le dice dónde está.</span>
    </button>`;
  return html(c, pagina(marco, { titulo: "Inicio", activo: "inicio", ruta: "/", cuerpo }));
});

inicio.post("/primeros-pasos/:que{ocultar|mostrar}", async (c) => {
  const visible = c.req.param("que") === "mostrar";
  const r = await correrAccion(c, "inicio.mostrar_pasos", { visible });
  avisar(c, r.ok ? (visible ? "Los primeros pasos están otra vez en el Inicio." : "Listo. Si los quiere de vuelta: Ajustes › Menú y primeros pasos.") : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/");
});

const ICONO_GRUPO: Record<GrupoEncontrado["tipo"], string> = { contactos: "user", articulos: "package", facturas: "receipt-text", ventas: "handshake", chats: "messages-square", gastos: "wallet" };

// ── El ayudante: sabe en qué pantalla está y qué hace cada botón ──────────
const enlaceAyuda = (x: { ruta: string; texto: string; como?: string }): Html =>
  x.como
    ? h`<div class="ayuda-paso"><b>${x.texto}</b><span>${x.como}</span><a class="btn" href="${x.ruta}">Llévame ahí ${ico("chevron-right", 16)}</a></div>`
    : h`<a class="btn" href="${x.ruta}">${x.texto} ${ico("chevron-right", 16)}</a>`;
const burbujaAyuda = (autor: "persona" | "agente", texto: string, extra: Html | string = ""): Html => h`<div class="ayuda-msj ${autor}"><p>${texto}</p>${extra}</div>`;

inicio.get("/ayudante", async (c) => {
  const marco = c.get("marco");
  const ruta = (c.req.query("ruta") ?? "/").slice(0, 300);
  const p = datosDe<{ nombre: string | null; para: string; botones: BotonExplicado[] }>(await correrAccion(c, "guia.pantalla", { ruta }));
  const hilo = c.req.query("hilo");
  const antes = hilo ? await ultimoDelHilo(c.get("ctx"), hilo) : [];
  const conIa = tieneCerebro(marco.empresa);
  const cuerpo = h`
    ${p?.nombre
      ? h`<section class="ayuda-aqui"><h3>${p.nombre}</h3><p>${p.para}</p>
          ${p.botones.length ? h`<details><summary>Qué hace cada botón (${p.botones.length}) ${ico("chevron-down", 14, "chev")}</summary><dl>${p.botones.map((b) => h`<dt>${b.letrero ?? b.titulo}</dt><dd>${b.letrero && b.letrero !== b.titulo ? `${b.titulo}. ` : ""}${b.que}</dd>`)}</dl></details>` : ""}</section>`
      : ""}
    <div id="ayuda-hilo" aria-live="polite">${antes.map((m) => burbujaAyuda(m.autor, m.texto))}</div>
    <form hx-post="/ayudante" hx-target="#ayuda-hilo" hx-swap="beforeend" class="ayuda-form" data-ayuda-form>
      <input type="hidden" name="ruta" value="${ruta}"><input type="hidden" name="hilo_id" value="${hilo && antes.length ? hilo : ""}" data-ayuda-id>
      <label class="sr-only" for="ayuda-texto">Su pregunta</label>
      <input id="ayuda-texto" name="texto" required maxlength="2000" autocomplete="off" placeholder="${conIa ? "Pregunte o pida: «factúrale a Ana»" : "¿Qué quiere hacer?"}">
      <button class="btn btn-primario btn-icono" aria-label="Enviar">${ico("send", 18)}</button>
    </form>
    <p class="ayuda-espera ayuda-texto" role="status">Pensando…</p>
    <p class="ayuda-texto">${conIa
      ? "Lo que toca dinero o a un cliente queda por confirmar."
      : ["gerencia", "administrador"].includes(marco.usuario.rol)
        ? h`Le digo dónde se hace todo. Para que además lo haga por usted, <a href="/ajustes/conexiones#cerebro">ponga la llave de IA</a>.`
        : "Le digo dónde se hace todo."} <a href="/guia">Ver la Guía completa</a></p>`;
  return html(c, cuerpo);
});

inicio.post("/ayudante", async (c) => {
  const b = await formulario(c);
  const texto = txt(b, "texto") ?? "";
  const r = await correrAccion(c, "ayudante.preguntar", { texto, ruta: txt(b, "ruta") || undefined, hilo_id: txt(b, "hilo_id") || undefined });
  const d = datosDe<{ texto: string; enlaces: { ruta: string; texto: string; como?: string }[]; hilo_id: string | null; por_confirmar: number }>(r);
  if (!d) return html(c, h`${burbujaAyuda("persona", texto)}${burbujaAyuda("agente", r.ok ? "Listo." : r.mensaje)}`);
  if (d.hilo_id) c.header("X-Ayuda-Hilo", d.hilo_id);
  const extra = h`${d.enlaces.map(enlaceAyuda)}${d.por_confirmar && ["gerencia", "administrador"].includes(c.get("marco").usuario.rol) ? h`<a class="btn" href="/ajustes/por-confirmar">Ver lo que falta confirmar ${ico("chevron-right", 16)}</a>` : ""}`;
  return html(c, h`${burbujaAyuda("persona", texto)}${burbujaAyuda("agente", d.texto, extra)}`);
});

// ── Ctrl K: buscar en todo ────────────────────────────────────────────────
inicio.get("/buscar", async (c) => {
  const marco = c.get("marco");
  const e = marco.empresa;
  const q = (c.req.query("q") ?? "").trim();
  const grupos: Html[] = [];
  const guia = buscarEnGuia(q, { rol: marco.usuario.rol, empresa: e, plataforma: marco.plataforma });
  if (q.length >= 2) {
    for (const g of datosDe<GrupoEncontrado[]>(await correrAccion(c, "buscar.todo", { texto: q })) ?? [])
      grupos.push(h`<div class="grupo">${g.nombre}</div>${g.filas.map((f) => h`<a href="${f.ruta}" role="option">${ico(ICONO_GRUPO[g.tipo], 16)}<span>${f.titulo}</span><small>${f.detalle}</small></a>`)}`);
    const apps = e.encendidos.filter((m) => sinTildes(m.nombre).includes(sinTildes(q)));
    if (apps.length) grupos.push(h`<div class="grupo">Ir a</div>${apps.map((m) => h`<a href="${m.menu[0]?.ruta ?? "/"}" role="option">${ico(m.icono, 16)}<span>${m.nombre}</span></a>`)}`);
  }
  const tareas = q ? guia.resultados.slice(0, 5) : guia.frecuentes.length ? guia.frecuentes : guia.resultados.slice(0, 5);
  if (tareas.length) grupos.push(h`<div class="grupo">${q ? "Cómo se hace" : "Lo más usado en su puesto"}</div>${tareas.map((t) => h`<a href="${t.ruta}" role="option">${ico("compass", 16)}<span>${t.titulo}</span><small>${t.como}</small></a>`)}`);
  if (!grupos.length) return c.html(vacio("search", "Sin resultados", `No encontré nada con «${q}».`).s);
  return c.html(h`${grupos}`.s);
});

// ── La Guía ───────────────────────────────────────────────────────────────
inicio.post("/ejemplo/cargar", async (c) => {
  const r = await correrAccion(c, "ejemplo.cargar", {});
  avisar(c, r.ok ? "Listo: hay unos clientes y algo que vender, de ejemplo. Practique con ellos; se quitan desde el Inicio." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/");
});

inicio.post("/ejemplo/borrar", async (c) => {
  const r = await correrAccion(c, "ejemplo.borrar", {});
  const d = datosDe<{ mensaje: string }>(r);
  avisar(c, d?.mensaje ?? (r.ok ? "Hecho." : r.mensaje), r.ok ? "ok" : "bad");
  return ir(c, "/");
});

inicio.get("/novedades", async (c) => {
  const ns = datosDe<{ novedades: { id: string; titulo: string; texto: string; enlace: string | null; publicada_en: number }[] }>(await correrAccion(c, "novedades.listar", {}))?.novedades ?? [];
  const cuerpo = ns.length
    ? h`${ns.map((n) => h`<article class="tarjeta"><div class="acciones"><h2 style="font-size:16px;font-weight:700">${n.titulo}</h2><span class="apagado" style="font-size:12px">${cuando(n.publicada_en)}</span></div>
        <p style="white-space:pre-wrap">${n.texto}</p>${n.enlace ? h`<div class="acciones"><a class="btn" href="${n.enlace}">${ico("arrow-right", 16)} Verlo</a></div>` : ""}</article>`)}`
    : vacio("megaphone", "Todavía no hay novedades", "Cuando el sistema traiga algo nuevo, se lo contamos aquí.");
  return html(c, pagina(c.get("marco"), { titulo: "Novedades", activo: "inicio", ruta: "/novedades", migas: [{ etiqueta: "Inicio", ruta: "/" }, { etiqueta: "Novedades" }], cuerpo }));
});

inicio.get("/guia", async (c) => {
  const marco = c.get("marco");
  const q = c.req.query("q") ?? "";
  const g = buscarEnGuia(q, { rol: marco.usuario.rol, empresa: marco.empresa, plataforma: marco.plataforma });
  const fila = (t: { titulo: string; como: string; ruta: string; herramienta_mcp?: string }) => h`<div class="ficha-mini" style="flex-direction:row;align-items:center;gap:12px;flex-wrap:wrap">
    <div style="flex:1 1 240px"><b>${t.titulo}</b><div class="ayuda-texto">${t.como}</div>${t.herramienta_mcp ? h`<div class="mono apagado avz" style="font-size:12px">MCP: ${t.herramienta_mcp}</div>` : ""}</div>
    <a class="btn" href="${t.ruta}">Llévame ahí ${ico("chevron-right", 16)}</a></div>`;
  const cuerpo = h`
    <form method="get" action="/guia" class="tarjeta" style="display:flex;gap:8px" role="search">
      <input name="q" value="${q}" placeholder="¿Qué quiere hacer? Escríbalo con sus palabras" aria-label="Buscar en la Guía" autofocus>
      <button class="btn btn-primario">${ico("search", 16)} Buscar</button>
    </form>
    ${!q && g.frecuentes.length ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("star", 18)} En su puesto lo que más se usa</div><div style="display:flex;flex-direction:column;gap:8px">${g.frecuentes.map(fila)}</div></section>` : ""}
    <section class="tarjeta"><div class="tarjeta-titulo">${ico("compass", 18)} ${q ? `Resultados para «${q}»` : "Todo lo que se puede hacer"}</div>
      ${!g.resultados.length
        ? vacio("search", "No encontré esa tarea", decir(marco.empresa.modo, "Pruebe con otras palabras, o con Ctrl K para buscar contactos y productos."))
        : q
          ? h`<div style="display:flex;flex-direction:column;gap:8px">${g.resultados.map(fila)}</div>`
          : marco.empresa.encendidos.map((m) => {
              const suyas = g.resultados.filter((t) => t.modulo === m.id);
              return suyas.length ? h`<details class="guia-grupo"><summary>${ico(m.icono, 18)}<span>${m.nombre}</span><small>${suyas.length}</small>${ico("chevron-down", 14, "chev")}</summary><div>${suyas.map(fila)}</div></details>` : "";
            })}
    </section>
    <p class="ayuda-texto">Con el teclado: <span class="tecla">N</span> crear lo de esta pantalla · <span class="tecla">/</span> buscar · <span class="tecla">↑</span> <span class="tecla">↓</span> recorrer la lista · <span class="tecla">Enter</span> abrir · <span class="tecla">Esc</span> cerrar · <span class="tecla">Ctrl K</span> buscar en todo · <span class="tecla">Ctrl J</span> esta Guía.</p>`;
  return html(c, pagina(marco, { titulo: "Guía", activo: "guia", ruta: "/guia", migas: [{ etiqueta: "Inicio", ruta: "/" }, { etiqueta: "Guía" }], cuerpo }));
});

// ── Notas (el hilo de cualquier ficha) ────────────────────────────────────
inicio.post("/notas", async (c) => {
  const b = await formulario(c);
  const volver = rutaSegura(txt(b, "volver"));
  const r = await correrAccion(c, "notas.agregar", {
    entidad: txt(b, "entidad"),
    entidad_id: txt(b, "entidad_id"),
    texto: txt(b, "texto"),
    tipo: txt(b, "tipo_nota") || txt(b, "tipo") || undefined,
    vence: txt(b, "vence") || undefined,
  });
  avisar(c, r.ok ? "Agregado al hilo." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, volver);
});

inicio.post("/notas/:id/hecha", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "notas.completar", { id: c.req.param("id"), hecha: true });
  avisar(c, r.ok ? "Tarea hecha." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, rutaSegura(txt(b, "volver")));
});

// ── Logo de la empresa (R2 propio) ────────────────────────────────────────
inicio.post("/avisos/:id/visto", async (c) => {
  await correrAccion(c, "avisos.atender", { id: c.req.param("id") });
  return ir(c, "/");
});

/** Cabeceras para servir un archivo subido sin que pueda ejecutar nada (un SVG o un PDF raro). */
const CABECERAS_ARCHIVO = { "cache-control": "private, max-age=300", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox" };

/** Un respaldo (recibo, comprobante). Lo ven quienes ven el gasto o el cobro. */
inicio.get("/archivos/:id{arc_[a-z0-9]+}", async (c) => {
  const a = await verArchivo(c.get("db"), c.req.param("id"));
  if (!a || !(await puedeVerArchivo(c.get("ctx"), a))) return c.notFound();
  const obj = await c.get("r2").get(a.clave_r2);
  if (!obj) return c.notFound();
  const nombre = a.nombre.replace(/[^\w.\- ]+/g, "_");
  return new Response(obj.body, { headers: { ...CABECERAS_ARCHIVO, "content-type": a.tipo_mime, "content-disposition": `inline; filename="${nombre}"` } });
});

inicio.get("/archivos/logo", async (c) => {
  const e = c.get("marco").empresa;
  if (!e.logo_archivo) return c.notFound();
  const a = await uno<{ clave_r2: string; tipo_mime: string }>(c.get("db"), "SELECT clave_r2, tipo_mime FROM archivos WHERE id = ?", e.logo_archivo);
  if (!a) return c.notFound();
  const obj = await c.get("r2").get(a.clave_r2);
  if (!obj) return c.notFound();
  return new Response(obj.body, { headers: { ...CABECERAS_ARCHIVO, "content-type": a.tipo_mime } });
});

// ── Asistente de configuración (primera vez) ──────────────────────────────
/** Una sola pantalla: cuenta → verificación → su negocio. Lo demás se cambia después en Ajustes. */
async function pantallaAsistente(c: C, o: { v?: Record<string, string | undefined>; error?: string } = {}): Promise<Html> {
  const e = await leerEmpresa(c.get("db"));
  const f = ajustesFacturacion(e);
  const v = (k: string, d: string | null | undefined) => o.v?.[k] ?? d ?? "";
  const num = datosDe<{ series: { serie: string; proximo: string; siguiente: number }[] }>(await correrAccion(c, "facturacion.numeracion", {}))?.series.find((x) => x.serie === "factura");
  const emitio = !!(await uno(c.get("db"), "SELECT 1 FROM facturas WHERE tipo = 'factura' AND numero IS NOT NULL LIMIT 1"));
  const modo = v("modo", e.modo);
  const op = (x: string, t: string, d: string) => h`<label class="opcion"><input type="radio" name="modo" value="${x}" ${modo === x ? raw("checked") : ""}><span><b>${t}</b><br><span class="ayuda-texto">${d}</span></span></label>`;
  return h`<div class="pasos" aria-hidden="true"><span class="hecho"></span><span class="hecho"></span><span class="hecho"></span></div>
    <p class="ayuda-texto">Último paso. Solo el nombre es obligatorio; todo se cambia después en Ajustes.</p>
    ${o.error ? aviso(o.error, "bad") : ""}
    <form method="post" action="/asistente" enctype="multipart/form-data" style="display:flex;flex-direction:column;gap:16px">
      <section class="tarjeta"><div class="tarjeta-titulo">${ico("layout-grid", 18)} Su negocio</div><div class="form">
        ${campo({ nombre: "nombre", etiqueta: "Nombre del negocio", valor: v("nombre", e.nombre), requerido: true, ancho: true })}
        <fieldset class="ancho" style="border:0;display:flex;flex-direction:column;gap:8px"><legend class="ayuda-texto" style="margin-bottom:6px">¿Qué vende?</legend>
          ${op("servicios", "Servicios", "Sin existencias, bodega ni envíos. Con mensualidades.")}${op("productos", "Productos", "Con existencias, combos y envíos.")}${op("ambos", "Los dos", "")}</fieldset>
        ${campo({ nombre: "ruc", etiqueta: "RUC", valor: v("ruc", e.ruc), ayuda: "El RUC de la empresa o persona natural, como aparece en la DGI." })}
        ${campo({ nombre: "dv", etiqueta: "DV", valor: v("dv", e.dv), ayuda: "Dígito verificador del RUC." })}
        ${campo({ nombre: "telefono", etiqueta: "Teléfono", valor: v("telefono", e.telefono), tipo: "tel" })}
        <div class="campo"><label for="f-logo">Logo (PNG, JPG o SVG, hasta 1 MB)</label><input id="f-logo" type="file" name="logo" accept="image/png,image/jpeg,image/svg+xml,image/webp" data-colores-logo></div>
        ${apoyoLogo()}
      </div></section>
      <section class="tarjeta"><div class="tarjeta-titulo">${ico("receipt-text", 18)} Sus facturas</div><div class="form">
        ${campo({ nombre: "datos_pago", etiqueta: "¿Cómo le pagan?", valor: v("datos_pago", f.datos_pago), tipo: "textarea", ancho: true, placeholder: "Banco, tipo y número de cuenta, a nombre de…, Yappy…", ayuda: "Sale en cada factura, tal cual lo escriba." })}
        ${selector({ nombre: "impuesto", etiqueta: "¿Lo que vende lleva ITBMS?", opciones: [["itbms7", "Sí, 7 %"], ["exento", "No cobro ITBMS"], ["itbms10", "Sí, 10 %"], ["itbms15", "Sí, 15 %"]], valor: v("impuesto", f.impuesto) })}
        ${selector({ nombre: "moneda", etiqueta: "El dinero se escribe", opciones: [["USD", "$ (dólares)"], ["PAB", "B/. (balboas)"]], valor: v("moneda", e.moneda) })}
        ${num && !emitio ? campo({ nombre: "siguiente", etiqueta: "¿En qué número sigue su facturación?", valor: v("siguiente", String(num.siguiente)), inputmode: "numeric", ayuda: "Si empieza de cero, déjelo en 1. Después de la primera factura ya no se cambia." }) : ""}
      </div></section>
      <div class="acciones"><button class="btn btn-primario">${ico("check", 16)} Listo, empezar</button></div></form>
    ${coloresDelLogo(paletaGuardada(e), e.color_acento, "/asistente")}`;
}

const pagAsistente = (c: C, cuerpo: Html, status = 200) =>
  html(c, pagina(c.get("marco"), { titulo: "Configuración inicial", activo: "ajustes", ruta: "/asistente", migas: [{ etiqueta: "Inicio", ruta: "/" }, { etiqueta: "Configuración inicial" }], cuerpo: h`<div style="max-width:820px;display:flex;flex-direction:column;gap:14px">${cuerpo}</div>` }), status);

inicio.get("/asistente", async (c) => {
  if (c.get("marco").usuario.rol !== "administrador") return c.redirect("/", 302);
  return pagAsistente(c, await pantallaAsistente(c));
});

inicio.post("/asistente", async (c) => {
  if (c.get("marco").usuario.rol !== "administrador") return c.redirect("/", 303);
  const b = await formulario(c);
  const v = Object.fromEntries(["nombre", "modo", "ruc", "dv", "telefono", "datos_pago", "impuesto", "moneda", "siguiente"].map((k) => [k, txt(b, k)]));
  const falla = async (m: string) => pagAsistente(c, await pantallaAsistente(c, { v, error: m }), 422);
  const siguiente = Number(v.siguiente);
  const numero = datosDe<{ series: { serie: string; siguiente: number }[] }>(await correrAccion(c, "facturacion.numeracion", {}))?.series.find((x) => x.serie === "factura")?.siguiente;
  if (v.siguiente && !(Number.isInteger(siguiente) && siguiente >= 1)) return falla("El número de factura es un número entero, por ejemplo 1200.");
  const antes = await leerEmpresa(c.get("db"));
  const pasos: [string, Record<string, unknown>][] = [
    ["empresa.actualizar", { nombre: v.nombre, ruc: v.ruc ?? "", dv: v.dv ?? "", telefono: v.telefono ?? "", moneda: v.moneda }],
    ["facturacion.ajustes", { datos_pago: v.datos_pago ?? "", impuesto: v.impuesto }],
    ...(v.modo && v.modo !== antes.modo ? [["empresa.cambiar_modo", { modo: v.modo }] as [string, Record<string, unknown>]] : []),
    ...(v.siguiente && siguiente !== numero ? [["facturacion.numeracion", { serie: "factura", siguiente }] as [string, Record<string, unknown>]] : []),
  ];
  for (const [accion, args] of pasos) {
    // Cada acción lee los ajustes que dejó la anterior: van de una en una.
    const r = await correrAccion(c, accion, args);
    if (!r.ok) return falla(r.mensaje);
  }
  if (b.logo instanceof File && b.logo.size > 0) {
    const m = await logoDelFormulario(c, b.logo, txt(b, "pixeles_logo"));
    if (m) return falla(m);
  }
  const ctx = c.get("ctx");
  await ctx.db.batch([
    ctx.db.prepare("UPDATE empresa SET ajustes = json_set(ajustes, '$.asistente', json('{\"terminado\":true}')), actualizada_en = ? WHERE id = 1").bind(ctx.ahora),
    sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "asistente terminado" }),
  ]);
  avisar(c, "¡Listo! Ya puede trabajar. Aquí abajo está lo que sigue.");
  return ir(c, "/");
});

/** El logo que llega de un formulario. Devuelve el error para mostrarlo, o null. */
export async function logoDelFormulario(c: C, logo: File, pixeles?: string | null): Promise<string | null> {
  try {
    const ctx = c.get("ctx");
    await guardarLogo(ctx, await leerEmpresa(ctx.db), { nombre: logo.name, tipo: logo.type, bytes: new Uint8Array(await logo.arrayBuffer()), pixeles: pixelesDeBase64(pixeles) });
    return null;
  } catch (e) {
    if (e instanceof ErrorUsuario) return e.message;
    throw e;
  }
}

export { cuando, selector };
