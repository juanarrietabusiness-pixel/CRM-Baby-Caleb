import { Hono } from "hono";
import type { App, C } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, marcado, rutaSegura, txt } from "./comun";
import { h, ico, raw, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, campo, cuando, insignia, selector, vacio } from "../ui/componentes";
import { buscarEnGuia, sinTildes, tareasVisibles } from "../ui/guia";
import { leerEmpresa, moduloEncendido } from "../nucleo/empresa";
import { todos, uno } from "../nucleo/db";
import { MODULOS, modulosDe } from "../nucleo/modulos";
import { formatoDinero } from "../nucleo/dinero";
import { celularBonito } from "../nucleo/formatos";
import { REQUISITOS } from "../plataforma/requisitos";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { avisosPara } from "../nucleo/avisos";
import type { Paso, Pendiente } from "../acciones/inicio";
import { verArchivo } from "../acciones/archivos";
import { paletaGuardada, sentenciaPaleta } from "../acciones/marca";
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

  const cuerpo = h`
    <div class="saludo"><h2>Buenas, ${marco.usuario.nombre.split(" ")[0]}.</h2><div class="acciones">${rapidos}</div></div>
    ${pasos && !pasos.terminados && pasos.visible ? tarjetaPasos(pasos) : ""}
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
    <form action="/guia" method="get" class="tarjeta preguntar" role="search">
      <label for="f-guia">${ico("compass", 18)} ¿No sabe dónde se hace algo?</label>
      <input id="f-guia" name="q" placeholder="Escríbalo con sus palabras: «cambiar un precio»…">
      <button class="btn" aria-label="Buscar en la Guía">${ico("search", 16)}</button>
    </form>`;
  return html(c, pagina(marco, { titulo: "Inicio", activo: "inicio", ruta: "/", cuerpo }));
});

inicio.post("/primeros-pasos/:que{ocultar|mostrar}", async (c) => {
  const visible = c.req.param("que") === "mostrar";
  const r = await correrAccion(c, "inicio.mostrar_pasos", { visible });
  avisar(c, r.ok ? (visible ? "Los primeros pasos están otra vez en el Inicio." : "Listo. Si los quiere de vuelta: Ajustes › Menú y primeros pasos.") : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/");
});

// ── Ctrl K: buscar en todo ────────────────────────────────────────────────
inicio.get("/buscar", async (c) => {
  const marco = c.get("marco");
  const e = marco.empresa;
  const q = (c.req.query("q") ?? "").trim();
  const grupos: Html[] = [];
  const guia = buscarEnGuia(q, { rol: marco.usuario.rol, empresa: e, plataforma: marco.plataforma });
  if (q.length >= 2) {
    if (moduloEncendido(e, "contactos")) {
      const r = await correrAccion(c, "contactos.buscar", { texto: q, por_pagina: 6 });
      const filas = r.ok && "datos" in r ? (r.datos as { filas: { id: string; nombre: string; celular: string | null; es_cliente: number }[] }).filas : [];
      if (filas.length)
        grupos.push(h`<div class="grupo">Contactos</div>${filas.map((f) => h`<a href="/contactos/${f.id}" role="option">${ico("user", 16)}<span>${f.nombre}</span><small>${celularBonito(f.celular)}${f.es_cliente ? " · cliente" : ""}</small></a>`)}`);
    }
    if (moduloEncendido(e, "articulos")) {
      const r = await correrAccion(c, "articulos.buscar", { texto: q, por_pagina: 6 });
      const filas = r.ok && "datos" in r ? (r.datos as { filas: { id: string; nombre: string; codigo: string; precio: number }[] }).filas : [];
      if (filas.length)
        grupos.push(h`<div class="grupo">${decir(e.modo, "Productos y servicios")}</div>${filas.map((f) => h`<a href="/articulos/${f.id}" role="option">${ico("package", 16)}<span>${f.nombre}</span><small>${f.codigo} · ${formatoDinero(f.precio)}</small></a>`)}`);
    }
    const apps = e.encendidos.filter((m) => sinTildes(m.nombre).includes(sinTildes(q)));
    if (apps.length) grupos.push(h`<div class="grupo">Ir a</div>${apps.map((m) => h`<a href="${m.menu[0]?.ruta ?? "/"}" role="option">${ico(m.icono, 16)}<span>${m.nombre}</span></a>`)}`);
  }
  const tareas = q ? guia.resultados.slice(0, 5) : guia.frecuentes.length ? guia.frecuentes : guia.resultados.slice(0, 5);
  if (tareas.length) grupos.push(h`<div class="grupo">${q ? "Cómo se hace" : "Lo más usado en su puesto"}</div>${tareas.map((t) => h`<a href="${t.ruta}" role="option">${ico("compass", 16)}<span>${t.titulo}</span><small>${t.como}</small></a>`)}`);
  if (!grupos.length) return c.html(vacio("search", "Sin resultados", `No encontré nada con «${q}».`).s);
  return c.html(h`${grupos}`.s);
});

// ── La Guía ───────────────────────────────────────────────────────────────
inicio.get("/guia", async (c) => {
  const marco = c.get("marco");
  const q = c.req.query("q") ?? "";
  const g = buscarEnGuia(q, { rol: marco.usuario.rol, empresa: marco.empresa, plataforma: marco.plataforma });
  const fila = (t: { titulo: string; como: string; ruta: string; herramienta_mcp?: string }) => h`<div class="ficha-mini" style="flex-direction:row;align-items:center;gap:12px;flex-wrap:wrap">
    <div style="flex:1 1 240px"><b>${t.titulo}</b><div class="ayuda-texto">${t.como}</div>${t.herramienta_mcp ? h`<div class="mono apagado" style="font-size:12px">MCP: ${t.herramienta_mcp}</div>` : ""}</div>
    <a class="btn" href="${t.ruta}">Llévame ahí ${ico("chevron-right", 16)}</a></div>`;
  const cuerpo = h`
    <form method="get" action="/guia" class="tarjeta" style="display:flex;gap:8px" role="search">
      <input name="q" value="${q}" placeholder="¿Qué quiere hacer? Escríbalo con sus palabras" aria-label="Buscar en la Guía" autofocus>
      <button class="btn btn-primario">${ico("search", 16)} Buscar</button>
    </form>
    ${!q && g.frecuentes.length ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("star", 18)} En su puesto lo que más se usa</div><div style="display:flex;flex-direction:column;gap:8px">${g.frecuentes.map(fila)}</div></section>` : ""}
    <section class="tarjeta"><div class="tarjeta-titulo">${ico("compass", 18)} ${q ? `Resultados para «${q}»` : "Todo lo que se puede hacer"}</div>
      ${g.resultados.length ? h`<div style="display:flex;flex-direction:column;gap:8px">${g.resultados.map(fila)}</div>` : vacio("search", "No encontré esa tarea", decir(marco.empresa.modo, "Pruebe con otras palabras, o con Ctrl K para buscar contactos y productos."))}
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
  const rol = c.get("marco").usuario.rol;
  if (rol === "vendedor") return c.notFound();
  const a = await verArchivo(c.get("db"), c.req.param("id"));
  if (!a) return c.notFound();
  // Lo que mandó un cliente por chat solo lo ve quien atiende el chat, o quien valida el cobro al que se unió.
  if (a.entidad === "mensaje" && !["gerencia", "administrador"].includes(rol) && !(await uno(c.get("db"), "SELECT 1 AS si FROM cobros WHERE archivo_id = ?", a.id))) return c.notFound();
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
const PASOS = ["Negocio", "Marca", "Qué vende", "Menú", "Listo"] as const;

inicio.get("/asistente", async (c) => {
  const marco = c.get("marco");
  if (marco.usuario.rol !== "administrador") return c.redirect("/", 302);
  const e = await leerEmpresa(c.get("db"));
  const paso = Math.min(Math.max(Number(c.req.query("paso") ?? "1") || 1, 1), PASOS.length);
  const barra = h`<div class="pasos" aria-label="Paso ${paso} de ${PASOS.length}">${PASOS.map((_, i) => h`<span class="${i < paso ? "hecho" : ""}"></span>`)}</div>
    <p class="etiqueta-sec">Paso ${paso} de ${PASOS.length} · ${PASOS[paso - 1]}</p>`;
  let contenido: Html;
  if (paso === 1) {
    contenido = h`<form method="post" action="/asistente/1" class="form">
      ${campo({ nombre: "nombre", etiqueta: "Nombre del negocio", valor: e.nombre, requerido: true, ancho: true })}
      ${campo({ nombre: "ruc", etiqueta: "RUC", valor: e.ruc, ayuda: "El RUC de la empresa o persona natural, como aparece en la DGI." })}
      ${campo({ nombre: "dv", etiqueta: "DV", valor: e.dv, ayuda: "Dígito verificador del RUC." })}
      ${campo({ nombre: "telefono", etiqueta: "Teléfono", valor: e.telefono, tipo: "tel" })}
      ${campo({ nombre: "correo", etiqueta: "Correo del negocio", valor: e.correo, tipo: "email", ayuda: "De aquí saldrán facturas y avisos." })}
      ${campo({ nombre: "direccion", etiqueta: "Dirección", valor: e.direccion, ancho: true })}
      <div class="ancho acciones"><button class="btn btn-primario">Guardar y seguir ${ico("chevron-right", 16)}</button></div></form>`;
  } else if (paso === 2) {
    contenido = h`<form method="post" action="/asistente/2" class="form" enctype="multipart/form-data" hx-boost="false">
      <div class="campo"><label for="f-logo">Logo (PNG, JPG o SVG, hasta 1 MB)</label><input id="f-logo" type="file" name="logo" accept="image/png,image/jpeg,image/svg+xml,image/webp" data-colores-logo></div>
      ${campo({ nombre: "color_acento", etiqueta: "Color principal", valor: e.color_acento, tipo: "color", ayuda: "Se usa en botones y resaltados. El texto encima se ajusta solo para que se lea. Al escoger el logo, le proponemos el color sacado de él." })}
      ${apoyoLogo()}
      <div class="ancho acciones"><a class="btn" href="/asistente?paso=1">Atrás</a><button class="btn btn-primario">Guardar y seguir ${ico("chevron-right", 16)}</button></div></form>
      ${coloresDelLogo(paletaGuardada(e), e.color_acento, "/asistente?paso=2")}`;
  } else if (paso === 3) {
    const op = (v: string, t: string, d: string) =>
      h`<label class="opcion"><input type="radio" name="modo" value="${v}" ${e.modo === v ? raw("checked") : ""}><span><b>${t}</b><br><span class="ayuda-texto">${d}</span></span></label>`;
    contenido = h`<form method="post" action="/asistente/3" style="display:flex;flex-direction:column;gap:10px">
      ${op("servicios", "Vendo servicios", "Agencias, consultorías, talleres. Con igualas mensuales; sin existencias, bodega ni envíos.")}
      ${op("productos", "Vendo productos", "Tiendas y distribuidoras. Existencias, kits, códigos de barras y envíos; sin igualas.")}
      ${op("ambos", "Vendo los dos", "Todo disponible.")}
      <div class="acciones"><a class="btn" href="/asistente?paso=2">Atrás</a><button class="btn btn-primario">Guardar y seguir ${ico("chevron-right", 16)}</button></div></form>`;
  } else if (paso === 4) {
    const sencillo = e.ajustes.menu?.estilo !== "completo";
    const op = (v: string, si: boolean, t: string, d: string) => h`<label class="opcion"><input type="radio" name="menu" value="${v}" ${si ? raw("checked") : ""}><span><b>${t}</b><br><span class="ayuda-texto">${d}</span></span></label>`;
    contenido = h`<form method="post" action="/asistente/4" style="display:flex;flex-direction:column;gap:10px">
      ${op("sencillo", sencillo, "Sencillo (recomendado)", "Cinco botones: Inicio, Chats, Facturar, Clientes y Mi dinero. Lo demás queda guardado en «Ver todo».")}
      ${op("completo", !sencillo, "Completo", "Todo a la vista, con sus submenús. Para quien ya usó un sistema así.")}
      <details><summary class="ayuda-texto" style="cursor:pointer;min-height:44px;display:flex;align-items:center">Escoger función por función (se puede cambiar después)</summary>
      <div style="display:flex;flex-direction:column;gap:6px">${modulosDe(e.modo).filter((m) => !m.fijo).map((m) => {
        const posible = m.disponible && !(m.requiereProductos && e.modo === "servicios");
        const on = posible && (e.modulos[m.id] ?? m.porDefecto);
        return h`<label class="opcion" style="${posible ? "" : "opacity:.6;cursor:default"}"><input type="checkbox" name="mod_${m.id}" value="1" ${on ? raw("checked") : ""} ${posible ? "" : raw("disabled")}>
          <span style="flex:1"><b>${ico(m.icono, 16)} ${m.nombre}</b><br><span class="ayuda-texto">${m.descripcion}</span></span></label>`;
      })}</div></details>
      <div class="acciones" style="margin-top:8px"><a class="btn" href="/asistente?paso=3">Atrás</a><button class="btn btn-primario">Guardar y seguir ${ico("chevron-right", 16)}</button></div></form>`;
  } else {
    contenido = h`<div style="display:flex;flex-direction:column;gap:14px">
      ${aviso(decir(e.modo, "¡Listo! El sistema ya funciona. En el Inicio le espera una lista corta: su primer producto o servicio, su primer cliente, su primera factura y su WhatsApp."), "ok")}
      <details><summary class="ayuda-texto" style="cursor:pointer;min-height:44px;display:flex;align-items:center">Lo que hace falta para conectar cada cosa</summary><ul class="requisitos">${REQUISITOS.map((r) => h`<li>${ico(r.icono, 18)}<div><b>${r.n}. ${decir(e.modo, r.titulo)}</b> <span class="apagado">· ${r.quien}${r.costo ? ` · ${r.costo}` : ""}</span><div class="ayuda-texto">${r.detalle}</div></div></li>`)}</ul></details>
      <form method="post" action="/asistente/5"><button class="btn btn-primario">${ico("check", 16)} Terminar e ir al Inicio</button></form></div>`;
  }
  const cuerpo = h`<section class="tarjeta" style="max-width:760px;display:flex;flex-direction:column;gap:14px">${barra}${contenido}</section>`;
  return html(c, pagina(marco, { titulo: "Configuración inicial", activo: "ajustes", ruta: "/asistente", migas: [{ etiqueta: "Inicio", ruta: "/" }, { etiqueta: "Configuración inicial" }], cuerpo }));
});

inicio.post("/asistente/:paso", async (c) => {
  const marco = c.get("marco");
  if (marco.usuario.rol !== "administrador") return c.redirect("/", 303);
  const paso = Number(c.req.param("paso"));
  const b = await formulario(c);
  const falla = (m: string) => { avisar(c, m, "bad"); return ir(c, `/asistente?paso=${paso}`); };
  if (paso === 1) {
    const r = await correrAccion(c, "empresa.actualizar", {
      nombre: txt(b, "nombre"), ruc: txt(b, "ruc") ?? "", dv: txt(b, "dv") ?? "", telefono: txt(b, "telefono") ?? "",
      direccion: txt(b, "direccion") ?? "", ...(txt(b, "correo") ? { correo: txt(b, "correo") } : {}),
    });
    if (!r.ok) return falla(r.mensaje);
  } else if (paso === 2) {
    const r = await correrAccion(c, "empresa.actualizar", { color_acento: txt(b, "color_acento") });
    if (!r.ok) return falla(r.mensaje);
    const logo = b.logo;
    if (logo instanceof File && logo.size > 0) {
      const m = await guardarLogo(c, logo, txt(b, "pixeles_logo"));
      if (m) return falla(m);
    }
  } else if (paso === 3) {
    const r = await correrAccion(c, "empresa.cambiar_modo", { modo: txt(b, "modo") });
    if (!r.ok) return falla(r.mensaje);
  } else if (paso === 4) {
    const menu = txt(b, "menu");
    if (menu) {
      const r = await correrAccion(c, "empresa.menu", { menu });
      if (!r.ok) return falla(r.mensaje);
    }
    const e = await leerEmpresa(c.get("db"));
    for (const m of MODULOS) {
      if (m.fijo || !m.disponible || (m.requiereProductos && e.modo === "servicios")) continue;
      const quiere = marcado(b, `mod_${m.id}`);
      if (quiere !== moduloEncendido(e, m.id)) {
        const r = await correrAccion(c, "modulos.cambiar", { modulo: m.id, encendido: quiere });
        if (!r.ok) return falla(r.mensaje);
      }
    }
  } else if (paso === 5) {
    const e = await leerEmpresa(c.get("db"));
    const ajustes = { ...e.ajustes, asistente: { terminado: true } };
    const ctx = c.get("ctx");
    await ctx.db.batch([
      ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify(ajustes), ctx.ahora),
      sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "asistente terminado" }),
    ]);
    avisar(c, "Configuración inicial terminada.");
    return ir(c, "/");
  }
  return ir(c, `/asistente?paso=${paso + 1}`);
});

/**
 * Guarda el logo y, junto con él, sus colores (la propuesta para el panel).
 * Los colores salen de los píxeles que redujo el navegador; sin ellos, el
 * servidor lee el PNG o el SVG. No cambia el color del panel: eso lo decide
 * la persona.
 */
export async function guardarLogo(c: C, logo: File, pixeles?: string | null): Promise<string | null> {
  const permitidos = ["image/png", "image/jpeg", "image/svg+xml", "image/webp"];
  if (!permitidos.includes(logo.type)) return "El logo debe ser PNG, JPG, SVG o WEBP.";
  if (logo.size > 1_000_000) return "El logo pesa más de 1 MB.";
  const ctx = c.get("ctx");
  const aid = `arc_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const clave = `marca/${aid}`;
  const bytes = new Uint8Array(await logo.arrayBuffer());
  await ctx.r2.put(clave, bytes, { httpMetadata: { contentType: logo.type } });
  const px = pixelesDeBase64(pixeles);
  const paleta = px ? paletaDePixeles(px) : await paletaDeArchivo(bytes, logo.type).catch(() => null);
  const emp = await leerEmpresa(ctx.db);
  await ctx.db.batch([
    ...(paleta ? [sentenciaPaleta(ctx, emp, aid, paleta)] : []),
    ctx.db.prepare("INSERT INTO archivos (id, entidad, entidad_id, nombre, tipo_mime, tamano, clave_r2, subido_por, creado_en) VALUES (?, 'empresa', '1', ?, ?, ?, ?, ?, ?)").bind(aid, logo.name.slice(0, 120), logo.type, logo.size, clave, ctx.usuario.id, ctx.ahora),
    ctx.db.prepare("UPDATE empresa SET logo_archivo = ?, actualizada_en = ? WHERE id = 1").bind(aid, ctx.ahora),
    sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "logo", despues: { archivo: aid } }),
  ]);
  return null;
}

export { cuando, selector };
