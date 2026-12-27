import { Hono } from "hono";
import type { App, C, Cuerpo } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, txt, valores } from "./comun";
import { h, ico, raw, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, campo, cuando, insignia, vacio } from "../ui/componentes";
import type { LineaVista } from "../ui/documentos";
import { docCotizacion, docFactura } from "../ui/impreso";
import type { VentaCompleta } from "../acciones/ventas";
import { exigirModulo, moduloEncendido } from "../nucleo/empresa";
import { hoyPanama, todos, uno } from "../nucleo/db";
import { formatoDinero } from "../nucleo/dinero";
import { celularBonito } from "../nucleo/formatos";
import { impuestoDe } from "../nucleo/dinero";
import { IMPUESTOS, sumarDias, type Impuesto } from "../nucleo/lineas";
import type { FacturaCompleta } from "../acciones/facturacion";
import type { Envio, PorRecordar } from "../acciones/facturar";
import { INTRO_RECORDATORIO } from "../acciones/facturar";
import { ajustesFacturacion, ajustesVentas } from "../acciones/sistema";
import type { Contacto } from "../acciones/contactos";
import { decir, ejemplosDe, sqlDelModo } from "../nucleo/giro";
import type { Modo } from "../nucleo/modulos";

/** Facturar en tres preguntas, repetir las del mes pasado, mandarlas y recordar lo vencido. */
export const facturar = new Hono<App>();

facturar.use("/facturas/*", async (c, next) => {
  // El armador también hace cotizaciones: sus buscadores y su dibujo sirven con solo Ventas encendido.
  const e = c.get("marco").empresa;
  const delArmador = /^\/facturas\/(clientes|articulos|previa)$/.test(c.req.path);
  if (!(delArmador && moduloEncendido(e, "ventas"))) exigirModulo(e, "facturacion");
  await next();
});

const rol = (c: C) => c.get("marco").usuario.rol;
const crea = (c: C) => ["vendedor", "caja", "gerencia", "administrador"].includes(rol(c));
const publica = (c: C) => ["caja", "gerencia", "administrador"].includes(rol(c));

// ── El buscador que se abre al escribir ────────────────────────────────────
/** El campo guarda el texto en `texto` y lo escogido en `id` (oculto). Las opciones las pinta el servidor. */
function buscador(o: { ruta: string; nombre: string; idNombre: string; etiqueta: string; texto?: string | undefined; id?: string | undefined; pista: string; con?: string; clase?: string; n?: string; error?: string | undefined; enfoca?: boolean }): Html {
  const i = `b-${o.nombre}${o.n ?? ""}`;
  return h`<div class="campo combo ${o.clase ?? ""} ${o.error ? "con-error" : ""}" data-combo="${o.ruta}" ${o.con ? raw(`data-con="${o.con}"`) : ""}>
    <label for="${i}">${o.etiqueta}</label>
    <input id="${i}" name="${o.nombre}" value="${o.texto ?? ""}" placeholder="${o.pista}" autocomplete="off" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="${i}-l" ${o.enfoca ? raw("autofocus") : ""}>
    <input type="hidden" name="${o.idNombre}" value="${o.id ?? ""}" data-escogido>
    <div class="combo-lista" id="${i}-l" role="listbox" aria-label="${o.etiqueta}" hidden></div>
    ${o.error ? h`<span class="err">${o.error}</span>` : ""}
  </div>`;
}

facturar.get("/facturas/clientes", async (c) => {
  const q = (c.req.query("q") ?? "").trim().slice(0, 80);
  const db = c.get("db");
  const filas = q
    ? (datosDe<{ filas: Contacto[] }>(await correrAccion(c, "contactos.buscar", { texto: q, por_pagina: 8 }))?.filas ?? []).map((x) => ({ ...x, debe: 0 }))
    : await todos<Contacto & { debe: number }>(
        db,
        `SELECT c.*, SUM(CASE WHEN f.estado = 'publicada' AND f.tipo = 'factura' THEN f.total - f.pagado - f.acreditado ELSE 0 END) AS debe
           FROM contactos c JOIN facturas f ON f.contacto_id = c.id WHERE c.archivado = 0 GROUP BY c.id ORDER BY MAX(f.creada_en) DESC LIMIT 6`,
      );
  return html(
    c,
    h`${!q && filas.length ? h`<span class="combo-titulo">Los últimos que facturó</span>` : ""}
      ${filas.map((x) => h`<button type="button" class="combo-op" role="option" data-id="${x.id}" data-texto="${x.nombre}"><b>${x.nombre}</b><span>${[celularBonito(x.celular), x.ruc].filter(Boolean).join(" · ") || "Sin celular"}${x.debe > 0 ? ` · debe ${formatoDinero(x.debe)}` : ""}</span></button>`)}
      ${q.length >= 2 ? h`<button type="button" class="combo-op combo-nuevo" role="option" data-nuevo data-texto="${q}">${ico("user-plus", 16)} <b>Crear «${q}» como cliente nuevo</b></button>` : ""}
      ${!q && !filas.length ? h`<span class="combo-titulo">Escriba el nombre de su cliente</span>` : ""}`,
  );
});

type Opcion = { id: string | null; nombre: string; precio: number; impuesto: Impuesto };
facturar.get("/facturas/articulos", async (c) => {
  const q = (c.req.query("q") ?? "").trim().slice(0, 80);
  const cid = c.req.query("contacto_id") ?? "";
  const db = c.get("db");
  let titulo = "";
  let filas: Opcion[] = [];
  if (q) {
    filas = datosDe<{ filas: Opcion[] }>(await correrAccion(c, "articulos.buscar", { texto: q, por_pagina: 8 }))?.filas ?? [];
  } else {
    if (cid) {
      filas = await todos<Opcion>(
        db,
        `SELECT l.articulo_id AS id, l.descripcion AS nombre, l.precio, l.impuesto FROM lineas l JOIN facturas f ON f.id = l.documento_id
          WHERE f.contacto_id = ? AND f.estado = 'publicada' AND f.tipo = 'factura' GROUP BY l.descripcion ORDER BY MAX(f.fecha) DESC LIMIT 6`,
        cid,
      );
      if (filas.length) titulo = "Lo último que le vendió";
    }
    if (!filas.length) {
      filas = await todos<Opcion>(db, `SELECT a.id, a.nombre, a.precio, a.impuesto FROM articulos a LEFT JOIN lineas l ON l.articulo_id = a.id WHERE a.activo = 1 AND ${sqlDelModo(c.get("marco").empresa.modo, "a.tipo")} GROUP BY a.id ORDER BY COUNT(l.id) DESC, a.nombre COLLATE NOCASE LIMIT 6`);
      if (filas.length) titulo = "Lo que más vende";
    }
  }
  return html(
    c,
    h`${titulo ? h`<span class="combo-titulo">${titulo}</span>` : ""}${filas.map(
      (x) => h`<button type="button" class="combo-op" role="option" data-id="${x.id ?? ""}" data-texto="${x.nombre}" data-sin="${(x.precio / 100).toFixed(2)}" data-mas="${((x.precio + impuestoDe(x.precio, x.impuesto)) / 100).toFixed(2)}"><b>${x.nombre}</b><span>${formatoDinero(x.precio)}${x.impuesto === "exento" ? "" : " + ITBMS"}</span></button>`,
    )}${q && !filas.length ? h`<span class="combo-titulo">No está en su catálogo: se factura tal como lo escriba.</span>` : ""}`,
  );
});

// ── El formulario ──────────────────────────────────────────────────────────
type ModoItbms = "mas" | "incluido" | "sin";
/** `impuesto`: solo si ese renglón lleva uno propio (al repetir una factura mixta); si no, el de su producto o el general. */
interface LineaRapida { articulo_id?: string | undefined; descripcion: string; cantidad: string; precio: string; impuesto?: string | undefined }
interface Valores {
  contacto_id: string; cliente: string; nuevo: boolean; celular: string; correo: string; ruc: string; dv: string;
  lineas: LineaRapida[]; itbms: ModoItbms; fecha: string; dias: string; descuento: string; nota: string;
}

function filaRapida(l: LineaRapida, n: number | string, modo: Modo): Html {
  return h`<div class="rapida-linea" data-linea><input type="hidden" name="l_impuesto" value="${l.impuesto ?? ""}" data-impuesto>
    ${buscador({ ruta: "/facturas/articulos", con: "contacto_id", nombre: "l_descripcion", idNombre: "l_articulo", etiqueta: decir(modo, "Producto o servicio"), texto: l.descripcion, id: l.articulo_id, pista: ejemplosDe(modo).vendido, n: `-${n}`, clase: "rapida-que" })}
    <div class="campo"><label for="r-cant-${n}">Cantidad</label><input id="r-cant-${n}" name="l_cantidad" value="${l.cantidad}" inputmode="decimal" placeholder="1"></div>
    <div class="campo"><label for="r-pre-${n}">Precio ($)${l.impuesto === "exento" ? h` <small data-exento>sin ITBMS</small>` : ""}</label><input id="r-pre-${n}" name="l_precio" value="${l.precio}" inputmode="decimal" placeholder="0.00" data-monto></div>
    <button type="button" class="btn btn-icono linea-quitar" data-quitar aria-label="Quitar esta línea">${ico("trash-2", 16)}</button>
  </div>`;
}

export type ValoresRapida = Valores;
export function leer(c: C, b: Cuerpo): { v: Valores; args: Record<string, unknown>; lineas: Record<string, unknown>[] } {
  const art = valores(b, "l_articulo"), desc = valores(b, "l_descripcion"), cant = valores(b, "l_cantidad"), pre = valores(b, "l_precio"), imp = valores(b, "l_impuesto");
  const itbms = (["mas", "incluido", "sin"].includes(txt(b, "itbms") ?? "") ? txt(b, "itbms") : "mas") as ModoItbms;
  const descuento = (txt(b, "descuento") ?? "").replace("%", "").trim();
  const v: Valores = {
    contacto_id: txt(b, "contacto_id") ?? "", cliente: txt(b, "cliente") ?? "", nuevo: txt(b, "nuevo") === "1",
    celular: txt(b, "celular") ?? "", correo: txt(b, "correo") ?? "", ruc: txt(b, "ruc") ?? "", dv: txt(b, "dv") ?? "",
    lineas: desc.map((d, i) => ({ articulo_id: art[i] || undefined, descripcion: d, cantidad: cant[i] ?? "", precio: pre[i] ?? "", impuesto: (IMPUESTOS as readonly string[]).includes(imp[i] ?? "") ? imp[i] : undefined })).filter((l) => l.descripcion || l.precio),
    itbms, fecha: txt(b, "fecha") ?? "", dias: txt(b, "dias_credito") ?? "", descuento, nota: txt(b, "nota") ?? "",
  };
  const lineas = v.lineas.map((l) => ({
    ...(l.articulo_id ? { articulo_id: l.articulo_id } : {}),
    ...(l.descripcion ? { descripcion: l.descripcion } : {}),
    ...(l.cantidad ? { cantidad: l.cantidad } : {}),
    ...(l.precio ? { precio: l.precio.replace(/^\$\s*/, "") } : {}),
    ...(descuento && descuento !== "0" ? { descuento } : {}),
    ...(itbms === "sin" ? { impuesto: "exento" } : l.impuesto ? { impuesto: l.impuesto } : {}),
    ...(itbms === "incluido" ? { precio_con_itbms: true } : {}),
  }));
  const dias = Number(v.dias);
  return {
    v,
    lineas,
    args: {
      ...(v.contacto_id ? { contacto_id: v.contacto_id } : v.cliente ? { cliente_nuevo: { nombre: v.cliente, ...(v.celular ? { celular: v.celular } : {}), ...(v.correo ? { correo: v.correo } : {}), ...(v.ruc ? { ruc: v.ruc } : {}), ...(v.dv ? { dv: v.dv } : {}) } } : {}),
      lineas,
      ...(v.fecha ? { fecha: v.fecha } : {}),
      ...(v.dias !== "" && Number.isInteger(dias) ? { dias_credito: dias } : {}),
      ...(v.nota ? { nota: v.nota } : {}),
    },
  };
}

/** El dibujo del documento con lo que va escrito. Las cuentas son las del servidor, las mismas de la factura. */
async function previa(c: C, v: Valores, lineas: Record<string, unknown>[], tipo: Tipo = "factura"): Promise<Html> {
  const e = c.get("marco").empresa;
  const listas = lineas.filter((l) => l.precio || l.articulo_id);
  const d = listas.length ? datosDe<{ subtotal: number; descuento: number; itbms: number; total: number; lineas: LineaVista[] }>(await correrAccion(c, "facturas.calcular", { lineas: listas.map((l) => ({ descripcion: "—", ...l })) })) : null;
  const t = d ?? { subtotal: 0, descuento: 0, itbms: 0, total: 0, lineas: [] };
  const cli = v.contacto_id ? await uno<Contacto>(c.get("db"), "SELECT * FROM contactos WHERE id = ?", v.contacto_id) : null;
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(v.fecha) ? v.fecha : hoyPanama();
  if (tipo === "cotizacion") {
    const vt = { estado: "cotizacion", numero: "Al crearla", fecha: hoyPanama(), valida_hasta: sumarDias(hoyPanama(), ajustesVentas(e).dias_validez), nota: v.nota, contacto: { nombre: cli?.nombre ?? (v.cliente || "Su cliente") }, subtotal: t.subtotal, descuento: t.descuento, itbms: t.itbms, total: t.total, lineas: t.lineas } as unknown as VentaCompleta;
    return h`<div data-total="${formatoDinero(t.total)}">${docCotizacion(e, vt, { conLogo: true, vista: true })}</div>`;
  }
  const dias = v.dias !== "" && Number.isInteger(+v.dias) ? Math.max(0, Math.min(120, +v.dias)) : ajustesFacturacion(e).dias_credito;
  const f = {
    tipo: "factura", estado: "borrador", numero: "Al facturar", fecha, vence: sumarDias(fecha, dias), nota: v.nota, pagado: 0, acreditado: 0, saldo: t.total, cufe: null, motivo: null, fe_estado: "sin_enviar",
    receptor: JSON.stringify({ nombre: cli?.nombre ?? (v.cliente || "Su cliente"), ruc: cli?.ruc ?? (v.ruc || null), dv: cli?.dv ?? (v.dv || null), direccion: cli?.direccion ?? null, correo: cli?.correo ?? (v.correo || null) }),
    subtotal: t.subtotal, descuento: t.descuento, itbms: t.itbms, total: t.total, lineas: t.lineas,
  } as unknown as FacturaCompleta;
  return h`<div data-total="${formatoDinero(t.total)}">${docFactura(e, f, { conLogo: true, vista: true })}</div>`;
}

type Tipo = "factura" | "cotizacion";
export async function pantalla(c: C, v: Valores, errores: Record<string, string> = {}, status = 200, tipo: Tipo = "factura") {
  const cot = tipo === "cotizacion";
  const modo = c.get("marco").empresa.modo;
  const con = !!v.contacto_id || v.nuevo;
  const lineas = v.lineas.length ? v.lineas : [{ descripcion: "", cantidad: "", precio: "" }];
  const { lineas: ls } = leer(c, { l_descripcion: v.lineas.map((l) => l.descripcion), l_articulo: v.lineas.map((l) => l.articulo_id ?? ""), l_cantidad: v.lineas.map((l) => l.cantidad), l_precio: v.lineas.map((l) => l.precio), l_impuesto: v.lineas.map((l) => l.impuesto ?? ""), itbms: v.itbms, descuento: v.descuento });
  const doc = await previa(c, v, ls, tipo);
  const total = /data-total="([^"]*)"/.exec(doc.s)?.[1] ?? "$0.00";
  const mas = !!(errores.fecha || errores.dias_credito || v.nota || v.descuento);
  const modos: [ModoItbms, string, string][] = [["mas", "Más ITBMS", "Se suma al precio"], ["incluido", "Ya incluido", "El precio lo trae"], ["sin", "Sin ITBMS", "Exento"]];
  const cuerpo = h`<div class="facturar">
    <form method="post" action="${cot ? "/ventas/nueva" : "/facturas/nueva"}" id="facturar" class="facturar-form" data-previa="/facturas/previa${cot ? "?tipo=cotizacion" : ""}">
      ${errores._ ? aviso(errores._, "bad") : ""}
      <section class="tarjeta paso">
        <h2><span class="paso-n">1</span> ¿A quién?</h2>
        ${buscador({ ruta: "/facturas/clientes", nombre: "cliente", idNombre: "contacto_id", etiqueta: "Cliente", texto: v.cliente, id: v.contacto_id, pista: "Nombre, celular o RUC", error: errores.contacto_id, enfoca: !con })}
        <input type="hidden" name="nuevo" value="${v.nuevo ? "1" : ""}" data-es-nuevo>
        <div class="form cliente-nuevo" data-nuevo-campos ${v.nuevo ? "" : raw("hidden")}>
          <p class="ancho ayuda-texto">Cliente nuevo: se guarda solo al ${cot ? "crear la cotización" : "facturar"}. El celular sirve para mandársela.</p>
          ${campo({ nombre: "celular", etiqueta: "Celular", valor: v.celular, tipo: "tel", inputmode: "tel", placeholder: "6123-4567", error: errores.celular })}
          ${campo({ nombre: "correo", etiqueta: "Correo (opcional)", valor: v.correo, tipo: "email", error: errores.correo })}
          ${campo({ nombre: "ruc", etiqueta: "RUC o cédula (opcional)", valor: v.ruc })}
          ${campo({ nombre: "dv", etiqueta: "DV", valor: v.dv, inputmode: "numeric" })}
        </div>
      </section>
      <section class="tarjeta paso">
        <h2><span class="paso-n">2</span> ${cot ? "¿Qué le cotiza y a cuánto?" : "¿Qué le vendió y a cuánto?"}</h2>
        <div data-lineas>
          <div data-filas class="rapida-filas">${lineas.map((l, i) => filaRapida(l, i, modo))}</div>
          <template data-plantilla>${filaRapida({ descripcion: "", cantidad: "", precio: "" }, 999, modo)}</template>
          <button type="button" class="btn" data-agregar style="margin-top:10px">${ico("plus", 16)} Otra cosa</button>
        </div>
        ${errores.lineas ? h`<span class="err">${errores.lineas}</span>` : ""}
      </section>
      <section class="tarjeta paso">
        <h2><span class="paso-n">3</span> ¿Con ITBMS?</h2>
        <div class="segmentos" role="radiogroup" aria-label="ITBMS">${modos.map(([k, t, p]) => h`<label><input type="radio" name="itbms" value="${k}" ${v.itbms === k ? raw("checked") : ""}><span><b>${t}</b><small>${p}</small></span></label>`)}</div>
      </section>
      <details class="tarjeta" ${mas ? raw("open") : ""}><summary>${ico("settings", 16)} Más opciones <span class="ayuda-texto">${cot ? "descuento, condiciones" : "fecha, días para pagar, descuento, nota"}</span></summary>
        <div class="form" style="margin-top:12px">
          ${cot ? "" : campo({ nombre: "fecha", etiqueta: "Fecha", tipo: "date", valor: v.fecha || hoyPanama(), error: errores.fecha })}
          ${cot ? "" : campo({ nombre: "dias_credito", etiqueta: "Días para pagar", valor: v.dias, inputmode: "numeric", error: errores.dias_credito })}
          ${campo({ nombre: "descuento", etiqueta: "Descuento %", valor: v.descuento, inputmode: "decimal", placeholder: "0" })}
          ${campo({ nombre: "nota", etiqueta: cot ? "Condiciones y detalle (sale en la cotización)" : "Nota (sale en la factura)", tipo: "textarea", ancho: true, valor: v.nota })}
        </div>
      </details>
      <div class="facturar-pie">
        <div class="facturar-total"><span>Total</span><b data-total-rapido>${raw(total)}</b></div>
        <div class="acciones">
          ${cot
            ? h`<button class="btn btn-primario" data-ocupado="Creando…">${ico("save", 16)} Crear cotización</button><a class="btn" href="/ventas">Cancelar</a>`
            : publica(c)
            ? h`<button class="btn btn-primario" name="hacer" value="enviar" data-ocupado="Facturando…">${ico("send", 16)} Facturar y enviar</button>`
            : h`<button class="btn btn-primario" name="hacer" value="borrador">${ico("save", 16)} Guardar para que la publiquen</button>`}
        </div>
      </div>
      ${publica(c) && !cot ? h`<div class="acciones facturar-otros"><button class="btn" name="hacer" value="facturar" data-ocupado="Facturando…">Facturar sin enviar</button><button class="btn" name="hacer" value="borrador">Guardar borrador</button></div>` : ""}
    </form>
    <section class="facturar-doc" aria-label="${cot ? "Así se ve la cotización" : "Así se ve la factura"}"><div class="etiqueta">Así la recibe su cliente</div><div data-previa-doc>${doc}</div></section>
  </div>`;
  return html(c, pagina(c.get("marco"), cot
    ? { titulo: "Nueva cotización", activo: "ventas", ruta: "/ventas/nueva", migas: [{ etiqueta: "Ventas", ruta: "/ventas" }, { etiqueta: "Nueva" }], cuerpo }
    : { titulo: "Nueva factura", activo: "facturacion", ruta: "/facturas/nueva", migas: [{ etiqueta: "Facturar", ruta: "/facturas" }, { etiqueta: "Nueva" }], cuerpo }), status);
}

facturar.get("/facturas/nueva", async (c) => {
  if (!crea(c)) return c.redirect("/facturas", 302);
  const db = c.get("db");
  const v: Valores = { contacto_id: "", cliente: "", nuevo: false, celular: "", correo: "", ruc: "", dv: "", lineas: [], itbms: "mas", fecha: "", dias: String(ajustesFacturacion(c.get("marco").empresa).dias_credito), descuento: "", nota: "" };
  const repetir = c.req.query("repetir");
  const f = repetir ? datosDe<FacturaCompleta>(await correrAccion(c, "facturas.ver", { id: repetir })) : null;
  const cid = f?.contacto_id ?? c.req.query("contacto") ?? "";
  const [cli, ultima] = await Promise.all([
    cid ? uno<{ id: string; nombre: string }>(db, "SELECT id, nombre FROM contactos WHERE id = ? AND archivado = 0", cid) : null,
    // Lo que se escogió la última vez: si no cobra ITBMS, no hay que decirlo en cada factura.
    uno<{ itbms: number }>(db, "SELECT itbms FROM facturas WHERE estado = 'publicada' AND tipo = 'factura' ORDER BY publicada_en DESC LIMIT 1"),
  ]);
  if (cli) { v.contacto_id = cli.id; v.cliente = cli.nombre; }
  if (ultima ? ultima.itbms === 0 : ajustesFacturacion(c.get("marco").empresa).impuesto === "exento") v.itbms = "sin";
  if (f) {
    v.itbms = f.itbms === 0 ? "sin" : "mas";
    v.nota = f.nota;
    v.lineas = f.lineas.map((l) => ({ articulo_id: l.articulo_id ?? undefined, descripcion: l.descripcion, cantidad: l.cantidad_texto, precio: (l.precio / 100).toFixed(2), impuesto: f.itbms === 0 ? undefined : l.impuesto }));
    const dto = new Set(f.lineas.map((l) => l.descuento_bp));
    if (dto.size === 1 && f.lineas[0]?.descuento_bp) v.descuento = String(f.lineas[0].descuento_bp / 100);
  }
  return pantalla(c, v);
});

facturar.post("/facturas/previa", async (c) => {
  const { v, lineas } = leer(c, await formulario(c));
  return html(c, await previa(c, v, lineas, c.req.query("tipo") === "cotizacion" ? "cotizacion" : "factura"));
});

export function erroresDe(r: { mensaje: string; campos?: Record<string, string> }): Record<string, string> {
  if (!r.campos) return { _: r.mensaje };
  const e: Record<string, string> = {};
  for (const [k, m] of Object.entries(r.campos)) {
    if (k.startsWith("lineas")) e.lineas = m;
    else if (k.startsWith("cliente_nuevo.")) e[k.slice(14) === "nombre" ? "contacto_id" : k.slice(14)] = m;
    else e[["contacto_id", "fecha", "dias_credito"].includes(k) ? k : "_"] = m;
  }
  return e;
}

facturar.post("/facturas/nueva", async (c) => {
  const b = await formulario(c);
  const { v, args, lineas } = leer(c, b);
  const hacer = publica(c) ? txt(b, "hacer") ?? "borrador" : "borrador";
  const errores: Record<string, string> = {};
  // Escribió el nombre y no lo escogió: si hay uno solo que se llama así, es ese; si no, que lo diga.
  if (!v.contacto_id && v.cliente && !v.nuevo) {
    const iguales = await todos<{ id: string }>(c.get("db"), "SELECT id FROM contactos WHERE archivado = 0 AND nombre = ? COLLATE NOCASE LIMIT 2", v.cliente);
    if (iguales.length === 1) v.contacto_id = iguales[0]!.id;
    else if (iguales.length > 1) errores.contacto_id = "Hay más de un cliente con ese nombre: escójalo de la lista.";
    else {
      v.nuevo = true;
      errores.contacto_id = "Ese cliente es nuevo. Ponga su celular (o déjelo vacío) y toque el botón otra vez para crearlo y facturar.";
    }
    if (v.contacto_id) { delete args.cliente_nuevo; args.contacto_id = v.contacto_id; }
  }
  if (!v.contacto_id && !v.cliente) errores.contacto_id = "¿A quién le factura? Escoja o escriba el cliente.";
  if (!lineas.length) errores.lineas = "Escriba qué le vendió y el precio.";
  else if (v.lineas.some((l) => !l.descripcion)) errores.lineas = "A una línea le falta qué fue lo que vendió.";
  else if (v.lineas.some((l) => !l.precio && !l.articulo_id)) errores.lineas = "A una línea le falta el precio.";
  if (Object.keys(errores).length) return pantalla(c, v, errores, 422);

  if (hacer === "borrador") {
    let cid = v.contacto_id;
    if (!cid) {
      const r = await correrAccion(c, "contactos.crear", { ...(args.cliente_nuevo as object), es_cliente: true, nombre_confirmado: true });
      const d = datosDe<Contacto>(r);
      if (!d) return pantalla(c, v, erroresDe(r as { mensaje: string }), 422);
      cid = v.contacto_id = d.id;
    }
    const { cliente_nuevo: _n, ...resto } = args;
    const r = await correrAccion(c, "facturas.crear_borrador", { ...resto, contacto_id: cid });
    const d = datosDe<{ id: string }>(r);
    if (!d) return pantalla(c, v, erroresDe(r as { mensaje: string }), 422);
    avisar(c, "Borrador guardado. Todavía no tiene número.");
    return ir(c, `/facturas/${d.id}`);
  }
  const r = await correrAccion(c, "facturas.rapida", { ...args, enviar: hacer === "enviar" });
  const d = datosDe<FacturaCompleta & { envio: Envio | null }>(r);
  if (!d) return pantalla(c, v, erroresDe(r as { mensaje: string }), r.ok ? 200 : r.codigo === "prohibido" ? 403 : 422);
  avisar(c, `${d.numero} por ${formatoDinero(d.total)} lista${d.envio ? `. ${textoEnvio(d.envio)}` : "."}`, d.envio && !d.envio.via ? "bad" : "ok");
  return ir(c, `/facturas/${d.id}?listo=${d.envio?.enviada && !d.envio.simulado ? "enviada" : "1"}`);
});

export function textoEnvio(e: Envio): string {
  if (e.enviada && e.simulado) return "Ojo: ese WhatsApp está en modo de prueba, así que no le llegó de verdad. Mándela con el botón de WhatsApp.";
  if (e.enviada) return e.via === "correo" ? "Se la mandamos por correo." : "Se la mandamos por el chat.";
  if (e.via === "enlace") return "Toque «Enviar por WhatsApp» para mandársela.";
  return e.motivo ?? "No hay por dónde mandársela.";
}

// ── Mandar una factura ─────────────────────────────────────────────────────
type ResEnvio = Envio & { id: string; numero: string | null; cliente: string; whatsapp?: string };
facturar.post("/facturas/:id/enviar", async (c) => {
  const fid = c.req.param("id");
  const r = await correrAccion(c, "facturas.enviar", { ids: [fid] });
  const d = datosDe<{ enviadas: ResEnvio[]; por_enviar: ResEnvio[] }>(r);
  const e = d ? d.enviadas[0] ?? d.por_enviar[0] : null;
  if (e) avisar(c, textoEnvio(e), e.via ? "ok" : "bad");
  else avisar(c, r.ok ? "Quedó por confirmar." : r.mensaje, "bad");
  return ir(c, `/facturas/${fid}?listo=${e?.enviada && !e.simulado ? "enviada" : "1"}`);
});

// ── Repetir las del mes pasado ─────────────────────────────────────────────
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
export const mesBonito = (p: string) => `${MESES[+p.slice(5, 7) - 1]} de ${p.slice(0, 4)}`;

facturar.get("/facturas/repetir", async (c) => {
  if (!crea(c)) return c.redirect("/facturas", 302);
  const mq = c.req.query("mes") ?? "";
  const d = datosDe<{ periodo: string; filas: { id: string; numero: string; cliente: string; fecha: string; total: number; que: string; ya_este_mes: boolean }[] }>(await correrAccion(c, "facturas.para_repetir", /^\d{4}-\d{2}$/.test(mq) ? { periodo: mq } : {})) ?? { periodo: "", filas: [] };
  const libres = d.filas.filter((f) => !f.ya_este_mes).length;
  const cuerpo = h`<form method="get" action="/facturas/repetir" class="barra-lista"><label class="campo" style="flex-direction:row;align-items:center"><span>Repetir lo de</span> <input type="month" name="mes" value="${d.periodo}" onchange="this.form.requestSubmit()" style="width:auto"></label></form>
    ${d.filas.length
      ? h`<form method="post" action="/facturas/repetir" id="varias" class="tarjeta barra-varias" data-marcar>
          <label class="check"><input type="checkbox" data-marcar-todas> <span>Todas</span></label>
          <span class="ayuda-texto">Se crean como borradores con la fecha de hoy. Usted los revisa y los publica.</span>
          <div class="acciones"><button class="btn btn-primario" data-con-marcadas data-ocupado="Creando…">${ico("copy", 16)} Repetir <span data-marcadas>${libres}</span></button></div>
        </form>
        <div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th></th><th>Cliente</th><th>Qué</th><th>Factura</th><th class="num">Total</th></tr></thead>
          <tbody>${d.filas.map((f) => h`<tr>
            <td data-label=""><label class="check"><input type="checkbox" name="ids" value="${f.id}" form="varias" ${f.ya_este_mes ? "" : raw("checked")} aria-label="Repetir la de ${f.cliente}"></label></td>
            <td data-label=""><b>${f.cliente}</b>${f.ya_este_mes ? h` ${insignia("Ya le facturó eso este mes", "warn")}` : ""}</td>
            <td data-label="Qué">${f.que}</td>
            <td data-label="Factura" class="mono"><a href="/facturas/${f.id}">${f.numero}</a> · ${f.fecha}</td>
            <td data-label="Total" class="num">${formatoDinero(f.total)}</td></tr>`)}</tbody></table></div>`
      : vacio("copy", `No hay facturas de ${d.periodo ? mesBonito(d.periodo) : "ese mes"} para repetir`, c.get("marco").empresa.modo === "productos" ? "Escoja otro mes arriba." : "Escoja otro mes arriba. Las igualas no salen aquí: esas se facturan solas en Ventas › Igualas.")}`;
  return html(c, pagina(c.get("marco"), { titulo: "Repetir facturas", activo: "facturacion", ruta: "/facturas/repetir", migas: [{ etiqueta: "Facturar", ruta: "/facturas" }, { etiqueta: "Repetir" }], cuerpo }));
});

facturar.post("/facturas/repetir", async (c) => {
  const ids = valores(await formulario(c), "ids").filter(Boolean);
  const r = await correrAccion(c, "facturas.repetir", { ids });
  const d = datosDe<{ creadas: { id: string }[]; fallidas: { motivo: string }[] }>(r);
  if (d) avisar(c, `${d.creadas.length} borrador${d.creadas.length === 1 ? "" : "es"} listo${d.creadas.length === 1 ? "" : "s"}. Revíselos y emítalos.${d.fallidas.length ? ` ${d.fallidas.length} no se pudo: ${d.fallidas[0]!.motivo}` : ""}`, d.fallidas.length ? "bad" : "ok");
  else avisar(c, r.ok ? "Quedó por confirmar." : r.mensaje, "bad");
  return ir(c, d ? "/facturas?vista=borradores" : "/facturas/repetir");
});

// ── Recordar lo vencido ────────────────────────────────────────────────────
const VIA: Record<string, [string, "ok" | "info" | "warn" | "bad"]> = { chat: ["Por el chat", "ok"], correo: ["Por correo", "info"], enlace: ["Usted toca enviar en WhatsApp", "warn"], nada: ["Sin celular ni correo", "bad"] };
type Recordable = PorRecordar & { texto: string };

facturar.get("/facturas/recordar", async (c) => {
  if (!crea(c)) return c.redirect("/facturas", 302);
  const ids = (c.req.query("ids") ?? "").split(",").filter(Boolean).slice(0, 100);
  const contactos = (c.req.query("contacto") ?? "").split(",").filter(Boolean).slice(0, 100);
  const d = datosDe<{ clientes: Recordable[] }>(await correrAccion(c, "facturas.por_recordar", { ...(ids.length ? { ids } : {}), ...(contactos.length ? { contactos } : {}) })) ?? { clientes: [] };
  const reciente = (x: Recordable) => (x.ultimo_recordatorio ?? 0) > Date.now() - 3 * 86_400_000;
  const cuerpo = d.clientes.length
    ? h`<form method="post" action="/facturas/recordar" id="varias" data-marcar class="pila">
        <section class="tarjeta">
          ${campo({ nombre: "mensaje", etiqueta: "Cómo empieza el mensaje", tipo: "textarea", ancho: true, valor: INTRO_RECORDATORIO })}
          <p class="ayuda-texto">{nombre} se cambia por el nombre de cada cliente. Después van sus facturas, el enlace de cada una y cómo pagar (Ajustes › Facturación). Nada sale hasta que toque el botón.</p>
          ${ids.map((i) => h`<input type="hidden" name="facturas" value="${i}">`)}
        </section>
        <div class="tarjeta barra-varias" style="top:68px">
          <label class="check"><input type="checkbox" data-marcar-todas> <span>Todos</span></label>
          <div class="acciones"><button class="btn btn-primario" data-con-marcadas data-ocupado="Mandando…">${ico("send", 16)} Recordar a <span data-marcadas>${d.clientes.length}</span></button></div>
        </div>
        ${d.clientes.map((x) => h`<article class="tarjeta solicitud">
          <label class="check"><input type="checkbox" name="contactos" value="${x.contacto_id}" ${x.via && !reciente(x) ? raw("checked") : ""} ${x.via ? "" : raw("disabled")} aria-label="Recordar a ${x.cliente}"></label>
          <div class="solicitud-cuerpo">
            <div class="acciones"><b><a href="/contactos/${x.contacto_id}">${x.cliente}</a></b> <span class="mono">${x.saldo_texto}</span> ${insignia(...VIA[x.via ?? "nada"]!)}</div>
            <div class="ayuda-texto">${x.facturas.map((f) => `${f.numero}: ${f.dias > 0 ? `vencida hace ${f.dias} día${f.dias === 1 ? "" : "s"}` : "todavía no vence"}`).join(" · ")}${x.ultimo_recordatorio ? ` · último recordatorio ${cuando(x.ultimo_recordatorio)}` : ""}</div>
            <details><summary class="ayuda-texto" style="cursor:pointer;min-height:44px;display:flex;align-items:center">Ver el mensaje completo</summary><p class="mensaje-vista">${x.texto}</p></details>
          </div></article>`)}
      </form>`
    : vacio("party-popper", "Nadie está atrasado", "Cuando una factura se venza, aquí le puede recordar a su cliente con un toque.");
  return html(c, pagina(c.get("marco"), { titulo: "Recordar pagos", activo: "facturacion", ruta: "/facturas/recordar", migas: [{ etiqueta: "Facturar", ruta: "/facturas" }, { etiqueta: "Recordar pagos" }], cuerpo }));
});

facturar.post("/facturas/recordar", async (c) => {
  const b = await formulario(c);
  const contactos = valores(b, "contactos").filter(Boolean);
  const facturas = valores(b, "facturas").filter(Boolean);
  let ids: string[] = [];
  if (facturas.length) {
    // Vino de marcar facturas: se manda solo lo marcado, de los clientes que quedaron marcados.
    const filas = await todos<{ id: string; contacto_id: string }>(c.get("db"), `SELECT id, contacto_id FROM facturas WHERE id IN (${facturas.map(() => "?").join(",")})`, ...facturas);
    ids = filas.filter((f) => contactos.includes(f.contacto_id)).map((f) => f.id);
  }
  const r = await correrAccion(c, "facturas.recordar", { ...(facturas.length ? { ids } : { contactos }), ...(txt(b, "mensaje") ? { mensaje: txt(b, "mensaje") } : {}) });
  const d = datosDe<{ enviados: (Envio & { cliente: string })[]; por_enviar: (Envio & { cliente: string; saldo_texto: string })[] }>(r);
  if (!d) {
    avisar(c, r.ok ? "Quedó por confirmar." : r.mensaje, "bad");
    return ir(c, "/facturas/recordar");
  }
  const falta = [...d.por_enviar, ...(d.enviados.filter((x) => x.simulado) as typeof d.por_enviar)];
  if (!falta.length) {
    avisar(c, `Listo: ${d.enviados.length} recordatorio${d.enviados.length === 1 ? "" : "s"} enviado${d.enviados.length === 1 ? "" : "s"}.`);
    return ir(c, "/facturas?vista=vencidas");
  }
  return html(c, porWhatsapp(c, "Recordar pagos", d.enviados.length - d.enviados.filter((x) => x.simulado).length, falta));
});

/** Lo que no salió solo: un botón de WhatsApp por cliente, con el mensaje ya escrito. */
function porWhatsapp(c: C, titulo: string, enviados: number, falta: { cliente: string; whatsapp?: string; motivo?: string; numero?: string | null }[]): Html {
  const cuerpo = h`${enviados ? aviso(`${enviados} ya salieron.`, "ok") : ""}
    ${aviso("Estos los manda usted: toque cada botón, se abre WhatsApp con el mensaje escrito y solo falta enviarlo.", "info")}
    <div class="pila">${falta.map((x) => h`<article class="tarjeta solicitud"><div class="solicitud-cuerpo"><b>${x.cliente}</b>${x.numero ? h` <span class="mono apagado">${x.numero}</span>` : ""}${x.whatsapp ? "" : h`<div class="ayuda-texto">${x.motivo ?? ""}</div>`}</div>
      ${x.whatsapp ? h`<a class="btn btn-primario" href="${x.whatsapp}" target="_blank" rel="noopener">${ico("message-circle", 16)} Enviar por WhatsApp</a>` : ""}</article>`)}</div>
    <div class="acciones"><a class="btn" href="/facturas">Volver a facturas</a></div>`;
  return pagina(c.get("marco"), { titulo, activo: "facturacion", ruta: "/facturas", migas: [{ etiqueta: "Facturar", ruta: "/facturas" }, { etiqueta: titulo }], cuerpo });
}

// ── Varias a la vez, desde la lista ────────────────────────────────────────
facturar.post("/facturas/varias", async (c) => {
  const b = await formulario(c);
  const ids = valores(b, "ids").filter(Boolean).slice(0, 100);
  const vuelta = c.req.header("hx-current-url") ?? c.req.header("referer");
  const u = vuelta && URL.canParse(vuelta) ? new URL(vuelta) : null;
  const atras = u && u.host === new URL(c.req.url).host && u.pathname === "/facturas" ? u.pathname + u.search : "/facturas";
  if (!ids.length) {
    avisar(c, "Marque al menos una factura.", "bad");
    return ir(c, atras);
  }
  const hacer = txt(b, "hacer");
  if (hacer === "recordar") return ir(c, `/facturas/recordar?ids=${ids.join(",")}`);
  if (hacer === "publicar") {
    const r = await correrAccion(c, "facturas.publicar_lote", { ids });
    const d = datosDe<{ publicadas: unknown[]; fallidas: { motivo: string }[] }>(r);
    if (d) avisar(c, `${d.publicadas.length} emitida${d.publicadas.length === 1 ? "" : "s"}.${d.fallidas.length ? ` ${d.fallidas.length} no: ${d.fallidas[0]!.motivo}` : ""}`, d.fallidas.length ? "bad" : "ok");
    else avisar(c, r.ok ? "Quedó por confirmar." : r.mensaje, "bad");
    return ir(c, atras);
  }
  const r = await correrAccion(c, "facturas.enviar", { ids: ids.slice(0, 50) });
  const d = datosDe<{ enviadas: ResEnvio[]; por_enviar: ResEnvio[] }>(r);
  if (!d) {
    avisar(c, r.ok ? "Quedó por confirmar." : r.mensaje, "bad");
    return ir(c, atras);
  }
  const falta = [...d.por_enviar, ...d.enviadas.filter((x) => x.simulado)];
  if (falta.length) return html(c, porWhatsapp(c, "Enviar facturas", d.enviadas.filter((x) => !x.simulado).length, falta));
  avisar(c, `${d.enviadas.length} factura${d.enviadas.length === 1 ? "" : "s"} enviada${d.enviadas.length === 1 ? "" : "s"}.`);
  return ir(c, atras);
});
