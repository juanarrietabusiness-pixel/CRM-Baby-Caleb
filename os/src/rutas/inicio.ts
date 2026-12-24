import { Hono } from "hono";
import type { App, C } from "./comun";
import { avisar, correrAccion, formulario, html, ir, marcado, rutaSegura, txt } from "./comun";
import { h, ico, raw, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, campo, cuando, insignia, selector, vacio } from "../ui/componentes";
import { buscarEnGuia, sinTildes, tareasVisibles } from "../ui/guia";
import { leerEmpresa, moduloEncendido } from "../nucleo/empresa";
import { todos, uno } from "../nucleo/db";
import { MODULOS } from "../nucleo/modulos";
import { formatoDinero } from "../nucleo/dinero";
import { celularBonito } from "../nucleo/formatos";
import { REQUISITOS } from "../plataforma/requisitos";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { avisosPara } from "../nucleo/avisos";
import { contarPendientesFinanzas } from "../acciones/sistema";
import { verArchivo } from "../acciones/archivos";
import { paletaGuardada, sentenciaPaleta } from "../acciones/marca";
import { paletaDeArchivo, paletaDePixeles, pixelesDeBase64 } from "../nucleo/paleta";
import { apoyoLogo, coloresDelLogo } from "../ui/marca";

export const inicio = new Hono<App>();

// ── Inicio ───────────────────────────────────────────────────────────────
inicio.get("/", async (c) => {
  const marco = c.get("marco");
  const e = marco.empresa;
  const asistente = (e.ajustes.asistente as { terminado?: boolean } | undefined)?.terminado;
  const r = await correrAccion(c, "sistema.resumen", {});
  const n = (r.ok && "datos" in r ? r.datos : {}) as Record<string, number>;
  const tareas = await todos<{ id: string; texto: string; vence: string | null; ficha: string | null; entidad: string; entidad_id: string }>(
    c.get("db"),
    `SELECT n.id, n.texto, n.vence, n.entidad, n.entidad_id,
            CASE n.entidad WHEN 'contacto' THEN (SELECT nombre FROM contactos WHERE id = n.entidad_id) WHEN 'articulo' THEN (SELECT nombre FROM articulos WHERE id = n.entidad_id) END AS ficha
       FROM notas_actividades n WHERE n.tipo = 'tarea' AND n.hecha = 0 ORDER BY n.vence IS NULL, n.vence LIMIT 6`,
  );
  const enc = (id: string) => moduloEncendido(e, id);
  const avisos = await avisosPara(c.get("db"), marco.usuario.rol, 8);
  const rol = marco.usuario.rol;
  const manda = rol === "gerencia" || rol === "administrador";

  const rapidos: Html[] = [];
  if (enc("contactos")) rapidos.push(h`<a class="rapido" href="/contactos/nuevo?cliente=1">${ico("user-plus", 20)} Nuevo cliente</a>`);
  if (enc("articulos") && manda) rapidos.push(h`<a class="rapido" href="/articulos/nuevo">${ico("package", 20)} Nuevo producto o servicio</a>`);
  if (enc("ventas")) rapidos.push(h`<a class="rapido" href="/ventas/nueva">${ico("file-text", 20)} Nueva cotización</a>`);
  if (enc("facturacion") && rol !== "contador") rapidos.push(h`<a class="rapido" href="/facturas?vista=por_cobrar">${ico("banknote", 20)} Registrar cobro</a>`);
  if (enc("gastos") && ["caja", "contador", "gerencia", "administrador"].includes(rol)) rapidos.push(h`<a class="rapido" href="/gastos/nuevo">${ico("wallet", 20)} Nuevo gasto</a>`);
  rapidos.push(h`<a class="rapido" href="/guia">${ico("compass", 20)} ¿Dónde se hace…?</a>`);

  const tarjetas: Html[] = [];
  if (enc("contactos")) {
    tarjetas.push(h`<a class="contador" href="/contactos?f=clientes"><span class="num">${n.clientes ?? 0}</span><span class="que">${ico("users", 14)} Clientes</span></a>`);
    tarjetas.push(h`<a class="contador" href="/contactos"><span class="num">${n.contactos ?? 0}</span><span class="que">${ico("book-open", 14)} Contactos</span></a>`);
  }
  if (enc("articulos")) tarjetas.push(h`<a class="contador" href="/articulos"><span class="num">${n.articulos ?? 0}</span><span class="que">${ico("package", 14)} ${e.modo === "servicios" ? "Servicios" : e.modo === "productos" ? "Productos" : "Productos y servicios"}</span></a>`);
  tarjetas.push(h`<div class="contador"><span class="num">${n.tareas_abiertas ?? 0}</span><span class="que">${ico("list-checks", 14)} Tareas abiertas</span></div>`);
  if (enc("facturacion")) {
    const f = await contarPendientesFinanzas(c.get("db"));
    if (["caja", "gerencia", "administrador"].includes(rol)) tarjetas.push(h`<a class="contador" href="/cobros?estado=propuesto" style="${f.por_validar.n > 0 ? "border-color:var(--warn)" : ""}"><span class="num">${f.por_validar.n}</span><span class="que">${ico("banknote", 14)} Cobros por validar</span></a>`);
    tarjetas.push(h`<a class="contador" href="/facturas/por-cobrar"><span class="num" style="font-size:22px">${formatoDinero(f.por_cobrar.s)}</span><span class="que">${ico("receipt-text", 14)} Por cobrar (${f.por_cobrar.n})</span></a>`);
    if (f.borradores.n) tarjetas.push(h`<a class="contador" href="/facturas?vista=borradores"><span class="num">${f.borradores.n}</span><span class="que">${ico("file-text", 14)} Facturas en borrador</span></a>`);
  }
  if (enc("crm") && ["vendedor", "gerencia", "administrador"].includes(rol)) {
    const veTodo = rol !== "vendedor";
    const cv = await c.get("db")
      .prepare(
        `SELECT COUNT(*) FILTER (WHERE no_leidos > 0) AS sin_leer, COUNT(*) FILTER (WHERE atiende = 'persona' AND asignada_a IS NULL) AS esperan
           FROM conversaciones WHERE estado = 'abierta' ${veTodo ? "" : "AND (asignada_a IS NULL OR asignada_a = ?)"}`,
      )
      .bind(...(veTodo ? [] : [marco.usuario.id]))
      .first<{ sin_leer: number; esperan: number }>();
    tarjetas.push(h`<a class="contador" href="/conversaciones"><span class="num">${cv?.sin_leer ?? 0}</span><span class="que">${ico("messages-square", 14)} Conversaciones sin leer</span></a>`);
    if (cv?.esperan) tarjetas.push(h`<a class="contador" href="/conversaciones?vista=sin_asignar" style="border-color:var(--warn)"><span class="num">${cv.esperan}</span><span class="que">${ico("users", 14)} Esperan a una persona</span></a>`);
  }
  if (manda) tarjetas.push(h`<a class="contador" href="/ajustes/por-confirmar" style="${(n.por_confirmar ?? 0) > 0 ? "border-color:var(--warn)" : ""}"><span class="num">${n.por_confirmar ?? 0}</span><span class="que">${ico("shield-check", 14)} Por confirmar</span></a>`);

  const proximos = MODULOS.filter((m) => !m.disponible).slice(0, 4);
  const cuerpo = h`
    ${!asistente && rol === "administrador" ? aviso(h`Falta terminar la configuración inicial. <a href="/asistente" style="color:var(--accent);font-weight:600">Seguir con el asistente →</a>`, "warn") : ""}
    <section aria-labelledby="t-hacer">
      <h2 id="t-hacer" class="tarjeta-titulo">Buenas, ${marco.usuario.nombre.split(" ")[0]}. ¿Qué necesita hacer?</h2>
      <form action="/guia" method="get" style="display:flex;gap:8px;margin-bottom:12px" role="search">
        <input name="q" placeholder="Escríbalo con sus palabras: «crear un cliente», «cambiar un precio»…" aria-label="¿Qué necesita hacer?">
        <button class="btn btn-primario" aria-label="Buscar en la Guía">${ico("search", 16)}</button>
      </form>
      <div class="rapidos">${rapidos}</div>
    </section>
    <section class="contadores" aria-label="Contadores">${tarjetas}</section>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:18px">
      <section class="tarjeta" aria-labelledby="t-tareas">
        <div class="tarjeta-titulo" id="t-tareas">${ico("list-checks", 18)} Tareas pendientes</div>
        ${
          tareas.length
            ? h`<div style="display:flex;flex-direction:column;gap:8px">${tareas.map(
                (t) => h`<a class="ficha-mini" href="/${t.entidad === "contacto" ? "contactos" : "articulos"}/${t.entidad_id}">
                  <span>${t.texto.slice(0, 90)}</span><span class="ayuda-texto" style="font-size:12px">${t.ficha ?? ""} ${t.vence ? h`· ${insignia(`para el ${t.vence}`, "warn")}` : ""}</span></a>`,
              )}</div>`
            : vacio("list-checks", "Nada pendiente", "Las tareas que anote en el hilo de una ficha aparecen aquí.")
        }
      </section>
      ${avisos.length ? h`<section class="tarjeta" aria-labelledby="t-avisos">
        <div class="tarjeta-titulo" id="t-avisos">${ico("bell", 18)} Avisos para usted</div>
        <div style="display:flex;flex-direction:column;gap:8px">${avisos.map((a) => h`<div class="ficha-mini" style="flex-direction:row;align-items:center;gap:10px">
          <a href="${a.enlace ?? "/"}" style="flex:1;color:inherit">${a.texto}<br><span class="ayuda-texto" style="font-size:12px">${cuando(a.creado_en)}</span></a>
          <form method="post" action="/avisos/${a.id}/visto"><button class="btn btn-icono" aria-label="Dar por visto">${ico("check", 16)}</button></form></div>`)}</div>
      </section>` : ""}
      <section class="tarjeta" aria-labelledby="t-viene">
        <div class="tarjeta-titulo" id="t-viene">${ico("sparkles", 18)} Lo que viene</div>
        <p class="ayuda-texto" style="margin-bottom:10px">El sistema crece por fases. Cada módulo se enciende en Ajustes cuando llega.</p>
        <div style="display:flex;flex-direction:column;gap:8px">${proximos.map((m) => h`<div class="ficha-mini" style="flex-direction:row;align-items:center;gap:10px">${ico(m.icono, 18)}<span style="flex:1">${m.nombre}<br><span class="ayuda-texto" style="font-size:12px">${m.descripcion}</span></span>${insignia(`Fase ${m.fase}`, "dim")}</div>`)}</div>
      </section>
    </div>`;
  return html(c, pagina(marco, { titulo: "Inicio", activo: "inicio", ruta: "/", cuerpo }));
});

// ── Ctrl K: buscar en todo ────────────────────────────────────────────────
inicio.get("/buscar", async (c) => {
  const marco = c.get("marco");
  const e = marco.empresa;
  const q = (c.req.query("q") ?? "").trim();
  const grupos: Html[] = [];
  const guia = buscarEnGuia(q, { rol: marco.usuario.rol, empresa: e });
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
        grupos.push(h`<div class="grupo">Productos y servicios</div>${filas.map((f) => h`<a href="/articulos/${f.id}" role="option">${ico("package", 16)}<span>${f.nombre}</span><small>${f.codigo} · ${formatoDinero(f.precio)}</small></a>`)}`);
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
  const g = buscarEnGuia(q, { rol: marco.usuario.rol, empresa: marco.empresa });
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
      ${g.resultados.length ? h`<div style="display:flex;flex-direction:column;gap:8px">${g.resultados.map(fila)}</div>` : vacio("search", "No encontré esa tarea", "Pruebe con otras palabras, o con Ctrl K para buscar contactos y productos.")}
    </section>
    <p class="ayuda-texto">Atajos: <span class="tecla">Ctrl K</span> buscar en todo · <span class="tecla">Ctrl J</span> abrir esta Guía.</p>`;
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
const PASOS = ["Negocio", "Marca", "Modo", "Módulos", "Listo"] as const;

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
      ${op("servicios", "Vendo servicios", "Agencias, consultorías, talleres. Se esconden existencias, bodega y envíos; aparecen igualas mensuales.")}
      ${op("productos", "Vendo productos", "Tiendas y distribuidoras. Existencias, kits, códigos de barras y envíos.")}
      ${op("ambos", "Vendo los dos", "Todo disponible.")}
      <div class="acciones"><a class="btn" href="/asistente?paso=2">Atrás</a><button class="btn btn-primario">Guardar y seguir ${ico("chevron-right", 16)}</button></div></form>`;
  } else if (paso === 4) {
    contenido = h`<form method="post" action="/asistente/4" style="display:flex;flex-direction:column;gap:6px">
      <p class="ayuda-texto">Encienda lo que va a usar. Todo se puede cambiar después en Ajustes.</p>
      ${MODULOS.filter((m) => !m.fijo).map((m) => {
        const posible = m.disponible && !(m.requiereProductos && e.modo === "servicios");
        const on = posible && (e.modulos[m.id] ?? m.porDefecto);
        return h`<label class="opcion" style="${posible ? "" : "opacity:.6;cursor:default"}"><input type="checkbox" name="mod_${m.id}" value="1" ${on ? raw("checked") : ""} ${posible ? "" : raw("disabled")}>
          <span style="flex:1"><b>${ico(m.icono, 16)} ${m.nombre}</b><br><span class="ayuda-texto">${m.descripcion}</span></span>${m.disponible ? "" : insignia(`Fase ${m.fase}`, "dim")}</label>`;
      })}
      <div class="acciones" style="margin-top:8px"><a class="btn" href="/asistente?paso=3">Atrás</a><button class="btn btn-primario">Guardar y seguir ${ico("chevron-right", 16)}</button></div></form>`;
  } else {
    contenido = h`<div style="display:flex;flex-direction:column;gap:14px">
      ${aviso("¡Listo! El sistema ya funciona. Esta es la lista de lo que se necesita para conectar todo; lo marcado como fase posterior se activa cuando llegue.", "ok")}
      <ul class="requisitos">${REQUISITOS.map((r) => h`<li>${ico(r.icono, 18)}<div><b>${r.n}. ${r.titulo}</b> <span class="apagado">· ${r.quien}${r.costo ? ` · ${r.costo}` : ""}</span><div class="ayuda-texto">${r.detalle}</div></div></li>`)}</ul>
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
