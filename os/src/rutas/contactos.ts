import { Hono } from "hono";
import type { App, C, Cuerpo } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, lista, marcado, paginaDe, txt } from "./comun";
import { h, ico, raw, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, cambioVista, campo, casilla, columnaOrden, cuando, hilo, insignia, inteligentes, paginador, selector, vacio, type NotaHilo, masOpciones } from "../ui/componentes";
import type { Contacto, FiltroContactos } from "../acciones/contactos";
import { celularBonito } from "../nucleo/formatos";
import { todos, uno } from "../nucleo/db";
import { exigirModulo, moduloEncendido } from "../nucleo/empresa";
import { formatoDinero } from "../nucleo/dinero";
import { insigniaFactura } from "./facturas";
import { interruptorSinBot } from "../ui/sinbot";

export const contactos = new Hono<App>();

contactos.use("/contactos/*", async (c, next) => {
  exigirModulo(c.get("marco").empresa, "contactos");
  await next();
});
contactos.use("/contactos", async (c, next) => {
  exigirModulo(c.get("marco").empresa, "contactos");
  await next();
});

const FILTROS: [NonNullable<FiltroContactos["filtro"]>, string][] = [
  ["todos", "Todos"],
  ["clientes", "Clientes"],
  ["proveedores", "Proveedores"],
  ["sin_permiso", "Sin permiso de mensajes"],
  ["sin_bot", "Sin bot"],
  ["archivados", "Archivados"],
];

const RECEPTOR: [string, string][] = [
  ["consumidor_final", "Consumidor final"],
  ["contribuyente", "Contribuyente (con RUC)"],
  ["gobierno", "Gobierno"],
  ["extranjero", "Extranjero"],
];

const PERMISO: [string, string][] = [
  ["desconocido", "No sabemos"],
  ["si", "Sí, aceptó mensajes"],
  ["no", "No quiere mensajes"],
];

function filtroDe(c: C): FiltroContactos {
  const f = c.req.query("f");
  const filtro = FILTROS.some(([k]) => k === f) ? (f as FiltroContactos["filtro"]) : "todos";
  return {
    ...(c.req.query("q") ? { texto: c.req.query("q")!.slice(0, 100) } : {}),
    filtro,
    ...(["nombre", "-nombre", "recientes", "debe", "-debe"].includes(c.req.query("orden") ?? "") ? { orden: c.req.query("orden") as FiltroContactos["orden"] } : {}),
    ...(c.req.query("etiqueta") ? { etiqueta: c.req.query("etiqueta")!.slice(0, 40) } : {}),
  };
}

function consulta(f: FiltroContactos, extra: Record<string, string> = {}): string {
  const p = new URLSearchParams();
  if (f.filtro && f.filtro !== "todos") p.set("f", f.filtro);
  if (f.texto) p.set("q", f.texto);
  if (f.etiqueta) p.set("etiqueta", f.etiqueta);
  if (f.orden) p.set("orden", f.orden);
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
}

function chipsEtiquetas(etiquetas: string[]): Html {
  return h`${etiquetas.map((e) => h`<span class="insignia ins-dim">${e}</span> `)}`;
}

async function deudaDe(db: D1Database, ids: string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const filas = await todos<{ id: string; s: number }>(db, `SELECT contacto_id AS id, SUM(total - pagado - acreditado) AS s FROM facturas WHERE estado = 'publicada' AND tipo = 'factura' AND contacto_id IN (${ids.map(() => "?").join(",")}) GROUP BY contacto_id`, ...ids);
  return new Map(filas.map((f) => [f.id, f.s]));
}

// ── Lista / tablero ──────────────────────────────────────────────────────
contactos.get("/contactos", async (c) => {
  const marco = c.get("marco");
  const f = filtroDe(c);
  const vista = c.req.query("vista") === "tablero" ? "tablero" : "lista";
  const pag = paginaDe(c);
  const r = await correrAccion(c, "contactos.buscar", { ...f, pagina: pag, por_pagina: 50 });
  const datos = datosDe<{ total: number; filas: Contacto[] }>(r) ?? { total: 0, filas: [] };
  const etiquetas = datosDe<{ nombre: string; n: number }[]>(await correrAccion(c, "etiquetas.listar", {})) ?? [];
  const base = `/contactos${consulta(f, vista === "tablero" ? { vista } : {})}`;
  const titulo = f.filtro === "clientes" ? "Clientes" : f.filtro === "proveedores" ? "Proveedores" : "Contactos";

  const barra = h`<div class="barra-lista">
    <a class="btn btn-primario" href="/contactos/nuevo${f.filtro === "clientes" ? "?cliente=1" : f.filtro === "proveedores" ? "?proveedor=1" : ""}">${ico("plus", 16)} Nuevo</a>
    <form class="buscar" method="get" action="/contactos" role="search">
      ${f.filtro && f.filtro !== "todos" ? h`<input type="hidden" name="f" value="${f.filtro}">` : ""}
      ${f.etiqueta ? h`<input type="hidden" name="etiqueta" value="${f.etiqueta}">` : ""}
      <input name="q" value="${f.texto ?? ""}" placeholder="Nombre, celular, correo o RUC" aria-label="Buscar contactos">
      <button class="btn btn-icono" aria-label="Buscar">${ico("search", 18)}</button>
    </form>
    ${cambioVista(vista, `/contactos${consulta(f)}`)}
    <a class="btn" href="/contactos/descargar${consulta(f)}" hx-boost="false">${ico("download", 16)} Descargar</a>
    ${["gerencia", "administrador"].includes(c.get("marco").usuario.rol) ? h`<a class="btn" href="/traer/clientes">${ico("upload", 16)} Traer lista</a>` : ""}
  </div>
  <div class="chips" role="group" aria-label="Filtro">
    ${FILTROS.map(([k, t]) => h`<a class="chip" href="/contactos${consulta({ ...f, filtro: k })}" aria-current="${(f.filtro ?? "todos") === k}">${t}</a>`)}
    ${etiquetas.slice(0, 12).map((e) => h`<a class="chip" href="/contactos${consulta({ ...f, etiqueta: f.etiqueta === e.nombre ? undefined : e.nombre })}" aria-current="${f.etiqueta === e.nombre}">${ico("tag", 14)} ${e.nombre} <span class="n">${e.n}</span></a>`)}
  </div>`;

  let cuerpoLista: Html;
  if (!datos.filas.length) {
    cuerpoLista = f.texto || f.etiqueta || (f.filtro && f.filtro !== "todos")
      ? vacio("search", "Nada con ese filtro", "Pruebe con otras palabras o quite el filtro.")
      : vacio("users", "Todavía no hay contactos", "Cree el primero, o traiga de una vez la lista que ya tiene en Excel.", h`<a class="btn btn-primario" href="/contactos/nuevo?cliente=1">${ico("user-plus", 16)} Nuevo cliente</a>${["gerencia", "administrador"].includes(c.get("marco").usuario.rol) ? h`<a class="btn" href="/traer/clientes">${ico("upload", 16)} Traer mi lista</a>` : ""}`);
  } else if (vista === "tablero") {
    cuerpoLista = h`<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,260px),1fr));gap:12px">${datos.filas.map(
      (x) => h`<a class="ficha-mini" href="/contactos/${x.id}">
        <b>${x.nombre}</b>
        <span class="ayuda-texto">${celularBonito(x.celular) || x.correo || "Sin celular ni correo"}</span>
        <span>${x.es_cliente ? insignia("Cliente", "acento") : ""} ${x.es_proveedor ? insignia("Proveedor", "naranja") : ""} ${chipsEtiquetas(x.etiquetas ?? [])}</span>
      </a>`,
    )}</div>`;
  } else {
    const debe = await deudaDe(c.get("db"), datos.filas.map((x) => x.id));
    const th = (k: string, t: string, clase = "") => columnaOrden(k, t, f.orden === "nombre" || !f.orden ? "nombre" : f.orden, (o) => `/contactos${consulta({ ...f, orden: o as FiltroContactos["orden"] })}`, clase);
    cuerpoLista = h`<div class="lista-lado" data-lado><div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
      <thead><tr>${th("nombre", "Nombre")}${th("-debe", "Debe", "num")}<th>Celular</th><th class="extra avz">Correo</th><th class="extra">Es</th><th class="extra avz">Etiquetas</th></tr></thead>
      <tbody>${datos.filas.map(
        (x) => h`<tr>
          <td data-label=""><a class="fila-enlace" href="/contactos/${x.id}">${x.nombre}</a>${x.nombre_confirmado ? "" : h` <span class="apagado" title="Nombre sin confirmar">${ico("circle-help", 14)}</span>`}</td>
          <td data-label="Debe" class="num tc-der">${debe.get(x.id) ? formatoDinero(debe.get(x.id)!) : "—"}</td>
          <td data-label="Celular" class="mono">${celularBonito(x.celular) || "—"}</td>
          <td data-label="Correo" class="extra avz">${x.correo ?? "—"}</td>
          <td data-label="Es" class="extra">${x.es_cliente ? insignia("Cliente", "acento") : ""} ${x.es_proveedor ? insignia("Proveedor", "naranja") : ""}${!x.es_cliente && !x.es_proveedor ? h`<span class="apagado">Contacto</span>` : ""}</td>
          <td data-label="Etiquetas" class="extra avz">${chipsEtiquetas(x.etiquetas ?? [])}</td>
        </tr>`,
      )}</tbody></table></div></div>`;
  }

  const guardar = h`<details class="tarjeta">
    <summary style="cursor:pointer;min-height:44px;display:flex;align-items:center;gap:8px">${ico("bookmark", 16)} Guardar este filtro como lista</summary>
    <form method="post" action="/contactos/listas" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
      <input type="hidden" name="f" value="${f.filtro ?? "todos"}"><input type="hidden" name="q" value="${f.texto ?? ""}"><input type="hidden" name="etiqueta" value="${f.etiqueta ?? ""}">
      <input name="nombre" required minlength="2" maxlength="60" placeholder="Nombre de la lista, p. ej. «Clientes VIP»" aria-label="Nombre de la lista" style="flex:1 1 240px">
      <button class="btn btn-primario">${ico("save", 16)} Guardar lista</button>
    </form>
  </details>`;

  const cuerpo = h`${barra}${cuerpoLista}${paginador({ total: datos.total, pagina: pag, porPagina: 50, base })}${datos.filas.length ? guardar : ""}`;
  return html(c, pagina(marco, { titulo, activo: "contactos", ruta: `/contactos${consulta(f)}`, migas: [{ etiqueta: "Contactos", ruta: "/contactos" }, { etiqueta: titulo }], cuerpo }));
});

// ── Descargar (CSV para Excel) ───────────────────────────────────────────
contactos.get("/contactos/descargar", async (c) => {
  const f = filtroDe(c);
  const r = await correrAccion(c, "contactos.exportar", f);
  const d = datosDe<{ csv: string; nombreArchivo: string }>(r);
  if (!d) {
    avisar(c, r.ok ? "No se pudo descargar." : r.mensaje, "bad");
    return c.redirect("/contactos", 303);
  }
  return new Response(d.csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${d.nombreArchivo}"`,
      "cache-control": "no-store",
    },
  });
});

// ── Listas guardadas ─────────────────────────────────────────────────────
contactos.post("/contactos/listas", async (c) => {
  const b = await formulario(c);
  const f = txt(b, "f");
  const filtro: FiltroContactos = {
    ...(FILTROS.some(([k]) => k === f) ? { filtro: f as FiltroContactos["filtro"] } : {}),
    ...(txt(b, "q") ? { texto: txt(b, "q") } : {}),
    ...(txt(b, "etiqueta") ? { etiqueta: txt(b, "etiqueta") } : {}),
  };
  const r = await correrAccion(c, "listas.guardar", { nombre: txt(b, "nombre"), filtro });
  avisar(c, r.ok ? "Lista guardada." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, r.ok ? "/contactos/listas" : `/contactos${consulta(filtro)}`);
});

contactos.get("/contactos/listas", async (c) => {
  const marco = c.get("marco");
  const ls = datosDe<{ id: string; nombre: string; filtro: FiltroContactos; contactos: number }[]>(await correrAccion(c, "listas.listar", {})) ?? [];
  const describir = (f: FiltroContactos) =>
    [FILTROS.find(([k]) => k === (f.filtro ?? "todos"))?.[1], f.etiqueta ? `etiqueta «${f.etiqueta}»` : "", f.texto ? `con «${f.texto}»` : ""].filter(Boolean).join(", ");
  const cuerpo = ls.length
    ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
        <thead><tr><th>Lista</th><th>Filtro</th><th class="num">Contactos</th><th></th></tr></thead>
        <tbody>${ls.map(
          (l) => h`<tr>
            <td data-label=""><a class="fila-enlace" href="/contactos${consulta(l.filtro)}">${l.nombre}</a></td>
            <td data-label="Filtro">${describir(l.filtro)}</td>
            <td data-label="Contactos" class="num">${l.contactos}</td>
            <td data-label=""><div class="acciones" style="justify-content:flex-end">
              <a class="btn" href="/contactos/descargar${consulta(l.filtro)}" hx-boost="false">${ico("download", 16)} Descargar</a>
              <form method="post" action="/contactos/listas/${l.id}/quitar" onsubmit="return confirm('¿Quitar la lista? Los contactos no se tocan.')"><button class="btn btn-icono" aria-label="Quitar lista ${l.nombre}">${ico("trash-2", 16)}</button></form>
            </div></td>
          </tr>`,
        )}</tbody></table></div>`
    : vacio("bookmark", "Aún no hay listas", "Filtre los contactos (por ejemplo, clientes con la etiqueta VIP) y toque «Guardar este filtro como lista».", h`<a class="btn" href="/contactos">Ir a Contactos</a>`);
  return html(c, pagina(marco, { titulo: "Listas guardadas", activo: "contactos", ruta: "/contactos/listas", migas: [{ etiqueta: "Contactos", ruta: "/contactos" }, { etiqueta: "Listas guardadas" }], cuerpo }));
});

contactos.post("/contactos/listas/:id/quitar", async (c) => {
  const r = await correrAccion(c, "listas.borrar", { id: c.req.param("id") });
  avisar(c, r.ok ? "Lista quitada." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/contactos/listas");
});

// ── Formulario (nuevo y editar) ──────────────────────────────────────────
function formContacto(o: { accionUrl: string; v: Partial<Contacto>; errores?: Record<string, string>; nuevo: boolean }): Html {
  const v = o.v;
  const err = o.errores ?? {};
  return h`<form method="post" action="${o.accionUrl}" class="form tarjeta">
    ${Object.keys(err).length ? h`<div class="ancho" role="alert">${aviso(err._ ?? "Revise lo marcado en rojo: falta algo o no quedó bien escrito.", "bad")}</div>` : ""}
    ${selector({ avz: true, nombre: "tipo", etiqueta: "Es", opciones: [["persona", "Una persona"], ["empresa", "Una empresa"]], valor: v.tipo ?? "persona" })}
    ${campo({ nombre: "nombre", etiqueta: "Nombre", valor: v.nombre, requerido: true, error: err.nombre, ayuda: "El nombre real: es el que va en cotizaciones y facturas.", autocomplete: "off" })}
    ${campo({ nombre: "celular", etiqueta: "Celular", valor: celularBonito(v.celular ?? null), tipo: "tel", inputmode: "tel", error: err.celular, ayuda: "Con o sin +507. Es la llave: no puede haber dos contactos con el mismo celular." })}
    ${campo({ nombre: "correo", etiqueta: "Correo", valor: v.correo, tipo: "email", error: err.correo })}
    ${campo({ avz: true, nombre: "ruc", etiqueta: "RUC o cédula", valor: v.ruc, error: err.ruc })}
    ${campo({ avz: true, nombre: "dv", etiqueta: "DV", valor: v.dv, error: err.dv, ayuda: "Dígito verificador, si tiene RUC." })}
    ${selector({ avz: true, nombre: "tipo_receptor", etiqueta: "Tipo de receptor (factura)", opciones: RECEPTOR, valor: v.tipo_receptor ?? "consumidor_final", ayuda: "Lo pide la factura electrónica de Panamá." })}
    ${selector({ avz: true, nombre: "permiso_contacto", etiqueta: "¿Aceptó recibir mensajes?", opciones: PERMISO, valor: v.permiso_contacto ?? "desconocido", ayuda: "Para difusiones y marketing: solo se le escribe a quien aceptó." })}
    ${campo({ avz: true, nombre: "direccion", etiqueta: "Dirección", valor: v.direccion, tipo: "textarea", ancho: true })}
    ${campo({ avz: true, nombre: "etiquetas", etiqueta: "Etiquetas", valor: (v.etiquetas ?? []).join(", "), ancho: true, placeholder: "VIP, mayorista, referido…", ayuda: "Sepárelas con comas. Sirven para filtrar y guardar listas." })}
    <div class="ancho" style="display:flex;flex-wrap:wrap;gap:8px 18px">
      ${casilla({ nombre: "es_cliente", etiqueta: "Es cliente", marcada: v.es_cliente === 1 })}
      ${casilla({ nombre: "es_proveedor", etiqueta: "Es proveedor", marcada: v.es_proveedor === 1 })}
      ${casilla({ nombre: "nombre_confirmado", etiqueta: "Es su nombre real", marcada: o.nuevo || v.nombre_confirmado === 1, ayuda: "Para marcarlo como cliente hace falta confirmar el nombre (no un apodo de WhatsApp)." })}
    </div>
    <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} ${o.nuevo ? "Crear" : "Guardar cambios"}</button><a class="btn" href="${o.nuevo ? "/contactos" : `/contactos/${v.id}`}">Cancelar</a>${masOpciones("Más opciones", "RUC, dirección, etiquetas")}</div>
  </form>`;
}

function entradaDe(b: Cuerpo) {
  return {
    tipo: txt(b, "tipo") || undefined,
    nombre: txt(b, "nombre") ?? "",
    celular: txt(b, "celular") ?? "",
    correo: txt(b, "correo") ?? "",
    ruc: txt(b, "ruc") ?? "",
    dv: txt(b, "dv") ?? "",
    tipo_receptor: txt(b, "tipo_receptor") || undefined,
    permiso_contacto: txt(b, "permiso_contacto") || undefined,
    direccion: txt(b, "direccion") ?? "",
    etiquetas: lista(b, "etiquetas"),
    es_cliente: marcado(b, "es_cliente"),
    es_proveedor: marcado(b, "es_proveedor"),
    nombre_confirmado: marcado(b, "nombre_confirmado"),
  };
}

function comoContacto(e: ReturnType<typeof entradaDe>, id?: string): Partial<Contacto> {
  return {
    ...(id ? { id } : {}),
    tipo: (e.tipo as Contacto["tipo"]) ?? "persona",
    nombre: e.nombre,
    celular: e.celular,
    correo: e.correo,
    ruc: e.ruc,
    dv: e.dv,
    tipo_receptor: e.tipo_receptor as Contacto["tipo_receptor"],
    permiso_contacto: e.permiso_contacto as Contacto["permiso_contacto"],
    direccion: e.direccion,
    etiquetas: e.etiquetas,
    es_cliente: e.es_cliente ? 1 : 0,
    es_proveedor: e.es_proveedor ? 1 : 0,
    nombre_confirmado: e.nombre_confirmado ? 1 : 0,
  };
}

contactos.get("/contactos/nuevo", (c) => {
  const marco = c.get("marco");
  const v: Partial<Contacto> = { es_cliente: c.req.query("cliente") ? 1 : 0, es_proveedor: c.req.query("proveedor") ? 1 : 0 };
  const cuerpo = formContacto({ accionUrl: "/contactos/nuevo", v, nuevo: true });
  return html(c, pagina(marco, { titulo: "Nuevo contacto", activo: "contactos", ruta: "/contactos/nuevo", migas: [{ etiqueta: "Contactos", ruta: "/contactos" }, { etiqueta: "Nuevo" }], cuerpo }));
});

contactos.post("/contactos/nuevo", async (c) => {
  const marco = c.get("marco");
  const e = entradaDe(await formulario(c));
  const r = await correrAccion(c, "contactos.crear", e);
  const d = datosDe<Contacto>(r);
  if (d) {
    avisar(c, `${d.nombre} quedó creado.`);
    return ir(c, `/contactos/${d.id}`);
  }
  const errores = r.ok ? {} : { ...(r.campos ?? {}), ...(r.campos ? {} : { _: r.mensaje }) };
  const cuerpo = formContacto({ accionUrl: "/contactos/nuevo", v: comoContacto(e), errores, nuevo: true });
  return html(c, pagina(marco, { titulo: "Nuevo contacto", activo: "contactos", ruta: "/contactos/nuevo", migas: [{ etiqueta: "Contactos", ruta: "/contactos" }, { etiqueta: "Nuevo" }], cuerpo }), 422);
});

interface Resumen {
  debe: number; debe_texto: string; vencido: number; vencido_texto: string; facturado_texto: string; total_facturas: number; ultima_factura: string | null;
  facturas: { id: string; numero: string | null; estado: string; tipo: string; fecha: string; vence: string; total: number; saldo: number; estado_pago: "pagada" | "parcial" | "pendiente" | "vencida" | "na" }[];
  ultimo_recordatorio: number | null; conversacion: { id: string } | null; igualas_activas: number;
}

// ── Ficha ────────────────────────────────────────────────────────────────
async function vecinos(db: D1Database, x: Contacto): Promise<{ anterior?: string; siguiente?: string; pos: number; total: number }> {
  const ant = await uno<{ id: string }>(db, "SELECT id FROM contactos WHERE archivado = ? AND (nombre COLLATE NOCASE < ? COLLATE NOCASE OR (nombre COLLATE NOCASE = ? COLLATE NOCASE AND id < ?)) ORDER BY nombre COLLATE NOCASE DESC, id DESC LIMIT 1", x.archivado, x.nombre, x.nombre, x.id);
  const sig = await uno<{ id: string }>(db, "SELECT id FROM contactos WHERE archivado = ? AND (nombre COLLATE NOCASE > ? COLLATE NOCASE OR (nombre COLLATE NOCASE = ? COLLATE NOCASE AND id > ?)) ORDER BY nombre COLLATE NOCASE, id LIMIT 1", x.archivado, x.nombre, x.nombre, x.id);
  const pos = (await uno<{ n: number }>(db, "SELECT COUNT(*) AS n FROM contactos WHERE archivado = ? AND (nombre COLLATE NOCASE < ? COLLATE NOCASE OR (nombre COLLATE NOCASE = ? COLLATE NOCASE AND id < ?))", x.archivado, x.nombre, x.nombre, x.id))?.n ?? 0;
  const total = (await uno<{ n: number }>(db, "SELECT COUNT(*) AS n FROM contactos WHERE archivado = ?", x.archivado))?.n ?? 0;
  return { ...(ant ? { anterior: ant.id } : {}), ...(sig ? { siguiente: sig.id } : {}), pos: pos + 1, total };
}

async function ficha(c: C, x: Contacto, errores?: Record<string, string>, valores?: Partial<Contacto>): Promise<Html> {
  const marco = c.get("marco");
  const db = c.get("db");
  const notas = await todos<NotaHilo>(db, "SELECT id, tipo, texto, vence, hecha, quien, creada_en FROM notas_actividades WHERE entidad = 'contacto' AND entidad_id = ? ORDER BY creada_en DESC LIMIT 100", x.id);
  const nCambios = (await uno<{ n: number }>(db, "SELECT COUNT(*) AS n FROM bitacora WHERE entidad = 'contacto' AND entidad_id = ?", x.id))?.n ?? 0;
  const tareas = notas.filter((n) => n.tipo === "tarea" && !n.hecha).length;
  const v = await vecinos(db, x);
  const puedeBitacora = ["contador", "gerencia", "administrador"].includes(marco.usuario.rol);
  const conFacturas = moduloEncendido(marco.empresa, "facturacion");
  const r = conFacturas ? datosDe<Resumen>(await correrAccion(c, "contactos.resumen", { id: x.id })) : null;
  const factura = ["vendedor", "caja", "gerencia", "administrador"].includes(marco.usuario.rol) && conFacturas && !x.archivado;
  const deben = r?.facturas.filter((f) => f.estado === "publicada" && f.tipo === "factura" && f.saldo > 0) ?? [];
  const cabeza = h`<div class="ficha-cabeza">
    <div class="acciones">
      ${factura ? h`<a class="btn btn-primario" href="/facturas/nueva?contacto=${x.id}">${ico("receipt-text", 16)} Facturar</a>` : ""}
      ${factura && deben.length ? h`<a class="btn" href="${deben.length === 1 ? `/facturas/${deben[0]!.id}#cobrar` : `/facturas?vista=por_cobrar&q=${encodeURIComponent(x.nombre)}`}">${ico("banknote", 16)} Cobrar</a>` : ""}
      ${factura && r?.vencido ? h`<a class="btn" href="/facturas/recordar?contacto=${x.id}">${ico("bell", 16)} Recordar pago</a>` : ""}
      ${r?.conversacion && moduloEncendido(marco.empresa, "crm") ? h`<a class="btn" href="/conversaciones/${r.conversacion.id}">${ico("messages-square", 16)} Ver el chat</a>` : ""}
      ${x.celular ? h`<a class="btn" href="https://wa.me/${x.celular}" target="_blank" rel="noopener">${ico("message-circle", 16)} WhatsApp</a>` : ""}
      ${x.correo ? h`<a class="btn" href="mailto:${x.correo}">${ico("mail", 16)} Correo</a>` : ""}
      <form method="post" action="/contactos/${x.id}/archivar"><input type="hidden" name="archivar" value="${x.archivado ? "0" : "1"}"><button class="btn">${ico(x.archivado ? "archive-restore" : "archive", 16)} ${x.archivado ? "Recuperar" : "Archivar"}</button></form>
      ${x.archivado ? insignia("Archivado", "dim") : ""}
      ${x.es_cliente ? insignia("Cliente", "acento") : ""}${x.es_proveedor ? insignia("Proveedor", "naranja") : ""}
    </div>
    <div class="paginar" aria-label="Contacto ${v.pos} de ${v.total}">
      <span>${v.pos} / ${v.total}</span>
      ${v.anterior ? h`<a class="btn btn-icono" href="/contactos/${v.anterior}" aria-label="Contacto anterior">${ico("chevron-left", 18)}</a>` : ""}
      ${v.siguiente ? h`<a class="btn btn-icono" href="/contactos/${v.siguiente}" aria-label="Contacto siguiente">${ico("chevron-right", 18)}</a>` : ""}
    </div>
  </div>`;
  const botones = inteligentes([
    { icono: "list-checks", etiqueta: "Tareas abiertas", n: tareas, ruta: "#hilo-t" },
    { icono: "sticky-note", etiqueta: "Notas", n: notas.length, ruta: "#hilo-t" },
    ...(puedeBitacora ? [{ icono: "history", etiqueta: "Cambios", n: nCambios, ruta: `/ajustes/bitacora?entidad=contacto&entidad_id=${x.id}` }] : []),
  ]);
  const sinBot = h`<section class="tarjeta" aria-labelledby="t-sin-bot"><div class="tarjeta-titulo" id="t-sin-bot">${ico("bot-off", 18)} Bot</div>
    ${interruptorSinBot(`/contactos/${x.id}/sin-bot`, { sin_bot: x.sin_bot === 1, etiquetas: x.etiquetas_sin_bot ?? [] })}
  </section>`;
  const deUnVistazo = r && (x.es_cliente || r.total_facturas)
    ? h`<div class="contadores tres">
        <div class="contador"><span class="que">Debe</span><span class="num">${r.debe_texto}</span><span class="ayuda-texto">${r.vencido ? h`<b class="rojo">${r.vencido_texto} vencido</b>${r.ultimo_recordatorio ? ` · se le recordó ${cuando(r.ultimo_recordatorio)}` : ""}` : r.debe ? "Todavía no vence" : "Está al día"}</span></div>
        <div class="contador"><span class="que">Facturado este año</span><span class="num">${r.facturado_texto}</span><span class="ayuda-texto">${r.total_facturas} factura${r.total_facturas === 1 ? "" : "s"} en total${r.igualas_activas ? ` · ${r.igualas_activas} iguala${r.igualas_activas === 1 ? "" : "s"} al mes` : ""}</span></div>
        <div class="contador"><span class="que">Última factura</span><span class="num">${r.ultima_factura ? r.ultima_factura.slice(8, 10) + "/" + r.ultima_factura.slice(5, 7) : "—"}</span><span class="ayuda-texto">${r.ultima_factura ?? "Todavía ninguna"}</span></div>
      </div>
      ${r.facturas.length ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("receipt-text", 18)} Facturas <a class="ver-todas" href="/facturas?q=${encodeURIComponent(x.nombre)}">Ver todas</a></div>
        <ul class="lista-facturas">${r.facturas.map((f) => h`<li><a href="/facturas/${f.id}"><span class="mono">${f.numero ?? "Borrador"}</span> <span class="apagado">${f.fecha}</span></a>${insigniaFactura(f)}<b class="mono">${formatoDinero(f.estado === "publicada" && f.saldo > 0 && f.tipo === "factura" ? f.saldo : f.total)}</b></li>`)}</ul></section>` : ""}`
    : "";
  const datos = [["Celular", celularBonito(x.celular)], ["Correo", x.correo], ["RUC o cédula", x.ruc ? `${x.ruc}${x.dv ? ` DV ${x.dv}` : ""}` : ""], ["Dirección", x.direccion], ["Etiquetas", (x.etiquetas ?? []).join(", ")]].filter(([, v]) => v);
  const cuerpo = h`${cabeza}${deUnVistazo}
    <details class="tarjeta" id="editar" ${errores ? raw("open") : ""}><summary>${ico("pencil", 16)} Editar sus datos</summary>
      ${datos.length ? h`<dl class="datos resumen-datos">${datos.map(([k, v]) => h`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>` : ""}
      ${formContacto({ accionUrl: `/contactos/${x.id}`, v: { ...x, ...(valores ?? {}) }, ...(errores ? { errores } : {}), nuevo: false })}</details>
    ${sinBot}${botones}
    ${hilo("contacto", x.id, notas, `/contactos/${x.id}`)}`;
  return pagina(marco, { titulo: x.nombre, activo: "contactos", ruta: `/contactos/${x.id}`, migas: [{ etiqueta: "Contactos", ruta: "/contactos" }, { etiqueta: x.nombre }], cuerpo });
}

contactos.get("/contactos/:id", async (c) => {
  const x = datosDe<Contacto>(await correrAccion(c, "contactos.ver", { id: c.req.param("id") }));
  if (!x) return c.notFound();
  return html(c, await ficha(c, x));
});

contactos.post("/contactos/:id", async (c) => {
  const cid = c.req.param("id");
  const e = entradaDe(await formulario(c));
  const r = await correrAccion(c, "contactos.actualizar", { id: cid, ...e });
  if (r.ok) {
    avisar(c, "Cambios guardados.");
    return ir(c, `/contactos/${cid}`);
  }
  const x = datosDe<Contacto>(await correrAccion(c, "contactos.ver", { id: cid }));
  if (!x) return c.notFound();
  const errores = { ...(r.campos ?? {}), ...(r.campos ? {} : { _: r.mensaje }) };
  return html(c, await ficha(c, x, errores, comoContacto(e, cid)), 422);
});

contactos.post("/contactos/:id/sin-bot", async (c) => {
  const cid = c.req.param("id");
  const b = await formulario(c);
  const sinBot = marcado(b, "sin_bot");
  const r = await correrAccion(c, "contactos.sin_bot", { id: cid, sin_bot: sinBot });
  avisar(c, r.ok ? (sinBot ? "Listo: el bot ya no le contesta a este contacto." : "Listo: el bot vuelve a contestarle.") : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/contactos/${cid}`);
});

contactos.post("/contactos/:id/archivar", async (c) => {
  const cid = c.req.param("id");
  const b = await formulario(c);
  const archivar = txt(b, "archivar") === "1";
  const r = await correrAccion(c, "contactos.archivar", { id: cid, archivar });
  avisar(c, r.ok ? (archivar ? "Contacto archivado. Nada se borró." : "Contacto recuperado.") : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/contactos/${cid}`);
});

