import { Hono } from "hono";
import type { App, C } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, paginaDe, txt } from "./comun";
import { b64 } from "../seguridad/cripto";
import { h, ico, raw, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, campo, casilla, insignia, selector, vacio, masOpciones, fechaCorta } from "../ui/componentes";
import { dolares } from "../ui/documentos";
import { exigirModulo } from "../nucleo/empresa";
import { hoyPanama, todos } from "../nucleo/db";
import { formatoDinero } from "../nucleo/dinero";
import { CATEGORIAS_GASTO, categoriasDe, METODOS_GASTO, NOMBRE_METODO_GASTO, type Gasto } from "../acciones/gastos";
import { guardarArchivo } from "../acciones/archivos";
import { ErrorUsuario } from "../nucleo/errores";

export const gastos = new Hono<App>();

for (const ruta of ["/gastos", "/gastos/*"]) {
  gastos.use(ruta, async (c, next) => {
    exigirModulo(c.get("marco").empresa, "gastos");
    await next();
  });
}

const rol = (c: C) => c.get("marco").usuario.rol;
const registra = (c: C) => ["caja", "contador", "gerencia", "administrador"].includes(rol(c));

type FilaGasto = Gasto & { proveedor: string | null; total_texto: string; categoria_texto: string; metodo_texto: string };

const ESTADO: Record<Gasto["estado"], [string, "ok" | "warn" | "dim"]> = { pagado: ["Pagado", "ok"], por_pagar: ["Por pagar", "warn"], anulado: ["Anulado", "dim"] };

gastos.get("/gastos", async (c) => {
  const hoy = hoyPanama();
  const periodo = /^\d{4}-\d{2}$/.test(c.req.query("mes") ?? "") ? c.req.query("mes")! : hoy.slice(0, 7);
  const estado = ["por_pagar", "pagado", "anulado"].includes(c.req.query("estado") ?? "") ? c.req.query("estado") : undefined;
  const texto = c.req.query("q")?.slice(0, 100) || undefined;
  const d = datosDe<{ total: number; suma_texto: string; itbms: number; filas: FilaGasto[] }>(
    await correrAccion(c, "gastos.buscar", { ...(estado ? {} : { periodo }), ...(estado ? { estado } : {}), ...(texto ? { texto } : {}), pagina: paginaDe(c) }),
  ) ?? { total: 0, suma_texto: "$0.00", itbms: 0, filas: [] };
  const cuerpo = h`<div class="barra-lista">
      ${registra(c) ? h`<a class="btn btn-primario" href="/gastos/nuevo">${ico("plus", 16)} Nuevo gasto</a>` : ""}
      <form class="buscar" method="get" action="/gastos" role="search">
        ${!estado ? h`<label class="sr-only" for="f-mes">Mes</label><input id="f-mes" type="month" name="mes" value="${periodo}" style="flex:0 1 auto">` : h`<input type="hidden" name="estado" value="${estado}">`}
        <input name="q" value="${texto ?? ""}" placeholder="Descripción, proveedor o número" aria-label="Buscar gastos">
        <button class="btn btn-icono" aria-label="Buscar">${ico("search", 18)}</button>
      </form>
    </div>
    <div class="chips" role="group" aria-label="Estado">
      <a class="chip" href="/gastos" aria-current="${!estado}">Del mes</a>
      <a class="chip" href="/gastos?estado=por_pagar" aria-current="${estado === "por_pagar"}">Por pagar</a>
      <a class="chip" href="/gastos?estado=anulado" aria-current="${estado === "anulado"}">Anulados</a>
    </div>
    <p class="ayuda-texto">${d.total} gasto${d.total === 1 ? "" : "s"} · total <b class="mono">${d.suma_texto}</b> · ITBMS pagado <b class="mono">${formatoDinero(d.itbms)}</b></p>
    ${d.filas.length
      ? h`<div class="lista-lado" data-lado><div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Número</th><th class="extra">Fecha</th><th>Descripción</th><th class="extra avz">Categoría</th><th class="num">Total</th><th>Estado</th></tr></thead>
          <tbody>${d.filas.map((g) => h`<tr>
            <td data-label="Número" class="mono"><a class="fila-enlace" href="/gastos/${g.id}">${g.numero}</a></td>
            <td data-label="Fecha" class="extra">${fechaCorta(g.fecha)}</td>
            <td data-label="">${g.descripcion}${g.proveedor ? h` <span class="apagado" style="font-size:12px">· ${g.proveedor}</span>` : ""}${g.archivo_id ? h` ${ico("paperclip", 14)}` : ""}</td>
            <td data-label="Categoría" class="extra avz">${g.categoria_texto}</td>
            <td data-label="Total" class="num tc-der">${g.total_texto}</td>
            <td data-label="Estado">${insignia(ESTADO[g.estado][0], ESTADO[g.estado][1])}</td></tr>`)}</tbody></table></div></div>`
      : vacio("wallet", "No hay gastos aquí", "Registre cada gasto con la foto del recibo: así el ITBMS y la renta salen solos.", registra(c) ? h`<a class="btn btn-primario" href="/gastos/nuevo">${ico("plus", 16)} Nuevo gasto</a>` : undefined)}`;
  return html(c, pagina(c.get("marco"), { titulo: "Gastos", activo: "gastos", ruta: estado ? `/gastos?estado=${estado}` : "/gastos", migas: [{ etiqueta: "Gastos", ruta: "/gastos" }, { etiqueta: estado ? ESTADO[estado as Gasto["estado"]][0] : periodo }], cuerpo }));
});

async function formGasto(c: C, o: { url: string; v: Partial<Gasto> & { subtotal_txt?: string; itbms_txt?: string }; error?: string; nuevo: boolean; archivo_id?: string | undefined; leido?: string[] | undefined }): Promise<Html> {
  const proveedores = await todos<{ id: string; nombre: string }>(c.get("db"), "SELECT id, nombre FROM contactos WHERE archivado = 0 AND es_proveedor = 1 ORDER BY nombre COLLATE NOCASE LIMIT 1000");
  const v = o.v;
  return h`<form method="post" action="${o.url}" class="form tarjeta" enctype="multipart/form-data" data-hx-boost="false">
    ${o.error ? h`<div class="ancho" role="alert">${aviso(o.error, "bad")}</div>` : ""}
    ${o.nuevo ? h`<div class="campo ancho recibo-primero">
      <label for="f-recibo">${o.archivo_id ? "Recibo guardado. ¿Otra foto?" : "Empiece por la foto del recibo"}</label>
      <input id="f-recibo" type="file" name="recibo" accept="image/*,application/pdf" capture="environment">
      <div class="acciones" style="margin-top:8px"><button class="btn" formaction="/gastos/leer" formnovalidate data-ocupado="Leyendo el recibo…">${ico("sparkles", 16)} Leer el recibo y llenar el gasto</button><span class="ayuda-texto">Hasta 5 MB. La IA propone y usted revisa. También puede llenarlo a mano.</span></div>
      ${o.leido ? aviso(h`Lo leyó la IA: <b>revise los montos</b> antes de guardar. ${o.leido.join(" ")}`, "warn") : ""}
    </div>` : h`<div class="campo ancho"><label for="f-recibo">Foto o PDF del recibo</label><input id="f-recibo" type="file" name="recibo" accept="image/*,application/pdf" capture="environment"><span class="ayuda-texto">Hasta 5 MB. Desde el teléfono abre la cámara.</span></div>`}
    ${campo({ nombre: "fecha", etiqueta: "Fecha del recibo", tipo: "date", valor: v.fecha ?? hoyPanama(), requerido: true })}
    ${selector({ nombre: "categoria", etiqueta: "Categoría", opciones: categoriasDe(v.categoria === "mercancia" ? "ambos" : c.get("marco").empresa.modo), valor: v.categoria ?? "otros", ayuda: "Cada categoría cae sola en su cuenta contable. No hay que escoger cuentas." })}
    ${campo({ nombre: "descripcion", etiqueta: "Descripción", valor: v.descripcion, requerido: true, ancho: true, placeholder: "p. ej. Pauta en Meta de enero" })}
    <div class="campo ${o.leido ? "" : "avz"}"><label for="f-proveedor_id">Proveedor</label>
      <select id="f-proveedor_id" name="proveedor_id"><option value="">— Sin proveedor —</option>${proveedores.map((p) => h`<option value="${p.id}" ${p.id === v.proveedor_id ? raw("selected") : ""}>${p.nombre}</option>`)}</select></div>
    ${campo({ avz: !o.leido, nombre: "factura_proveedor", etiqueta: "Número de su factura", valor: v.factura_proveedor, ayuda: "Si lo escribe, el sistema no deja registrar dos veces la misma factura." })}
    ${campo({ nombre: "subtotal", etiqueta: "Monto sin ITBMS ($)", valor: v.subtotal_txt ?? dolares(v.subtotal), inputmode: "decimal", requerido: true })}
    ${campo({ avz: !o.leido, nombre: "itbms", etiqueta: "ITBMS del recibo ($)", valor: v.itbms_txt ?? dolares(v.itbms), inputmode: "decimal", ayuda: "Vacío y marcado «lleva ITBMS»: se calcula el 7 %." })}
    ${o.nuevo ? h`<div class="campo" style="align-self:end">${casilla({ nombre: "con_itbms", etiqueta: "Lleva ITBMS (7 %)" })}</div>` : ""}
    ${o.nuevo ? selector({ nombre: "metodo", etiqueta: "Cómo se pagó", opciones: METODOS_GASTO.map((m) => [m, NOMBRE_METODO_GASTO[m]!]), valor: v.metodo ?? "transferencia" }) : ""}
${o.archivo_id ? h`<input type="hidden" name="archivo_id" value="${o.archivo_id}">` : ""}
    <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} ${o.nuevo ? "Registrar gasto" : "Guardar cambios"}</button><a class="btn" href="/gastos">Cancelar</a>${masOpciones("Más opciones", "proveedor, número de factura, ITBMS exacto")}</div>
  </form>`;
}

async function reciboDe(c: C, b: Awaited<ReturnType<typeof formulario>>): Promise<string | undefined> {
  const f = b.recibo;
  const archivo = Array.isArray(f) ? f[0] : f;
  if (!(archivo instanceof File) || archivo.size === 0) return undefined;
  return guardarArchivo(c.get("ctx"), { nombre: archivo.name, tipo: archivo.type, datos: await archivo.arrayBuffer(), carpeta: "respaldos" });
}

gastos.get("/gastos/nuevo", async (c) => {
  if (!registra(c)) return c.redirect("/gastos", 302);
  const cuerpo = await formGasto(c, { url: "/gastos/nuevo", v: {}, nuevo: true });
  return html(c, pagina(c.get("marco"), { titulo: "Nuevo gasto", activo: "gastos", ruta: "/gastos/nuevo", migas: [{ etiqueta: "Gastos", ruta: "/gastos" }, { etiqueta: "Nuevo" }], cuerpo }));
});

/** La foto primero: se guarda, la IA propone el gasto y la persona lo revisa antes de registrarlo. */
gastos.post("/gastos/leer", async (c) => {
  if (!registra(c)) return c.redirect("/gastos", 302);
  const b = await formulario(c);
  const f = Array.isArray(b.recibo) ? b.recibo[0] : b.recibo;
  const v: Partial<Gasto> & { subtotal_txt?: string; itbms_txt?: string } = { fecha: txt(b, "fecha") ?? "", categoria: (txt(b, "categoria") ?? "otros") as Gasto["categoria"], descripcion: txt(b, "descripcion") ?? "", factura_proveedor: txt(b, "factura_proveedor") ?? "", subtotal_txt: txt(b, "subtotal") ?? "", itbms_txt: txt(b, "itbms") ?? "", proveedor_id: txt(b, "proveedor_id") ?? null };
  let archivo = txt(b, "archivo_id");
  let error = "";
  let leido: string[] | undefined;
  if (!(f instanceof File) || f.size === 0) error = "Escoja primero la foto o el PDF del recibo.";
  else {
    try {
      const datos = await f.arrayBuffer();
      archivo = await guardarArchivo(c.get("ctx"), { nombre: f.name, tipo: f.type, datos, carpeta: "respaldos" });
      const r = await correrAccion(c, "gastos.leer_recibo", { archivo_base64: b64(new Uint8Array(datos)) });
      const d = datosDe<{ fecha: string | null; descripcion: string; categoria: string | null; numero: string; proveedor: string; proveedor_id: string | null; subtotal_texto: string | null; itbms_texto: string | null; dudas: string[] }>(r);
      if (!d) error = r.ok ? "" : r.mensaje;
      else {
        if (d.fecha) v.fecha = d.fecha;
        if (d.categoria) v.categoria = d.categoria as Gasto["categoria"];
        if (d.descripcion) v.descripcion = d.descripcion;
        if (d.numero) v.factura_proveedor = d.numero;
        if (d.proveedor_id) v.proveedor_id = d.proveedor_id;
        if (d.subtotal_texto) v.subtotal_txt = d.subtotal_texto;
        if (d.itbms_texto) v.itbms_txt = d.itbms_texto;
        leido = [...(d.proveedor && !d.proveedor_id ? [`El comercio «${d.proveedor}» no está entre sus proveedores.`] : []), ...d.dudas];
      }
    } catch (e) {
      if (!(e instanceof ErrorUsuario)) throw e;
      error = e.message;
    }
  }
  const cuerpo = await formGasto(c, { url: "/gastos/nuevo", v, error, nuevo: true, archivo_id: archivo, leido });
  return html(c, pagina(c.get("marco"), { titulo: "Nuevo gasto", activo: "gastos", ruta: "/gastos/nuevo", migas: [{ etiqueta: "Gastos", ruta: "/gastos" }, { etiqueta: "Nuevo" }], cuerpo }), error ? 422 : 200);
});

gastos.post("/gastos/nuevo", async (c) => {
  const b = await formulario(c);
  let archivo: string | undefined;
  let error = "";
  try {
    archivo = await reciboDe(c, b);
  } catch (e) {
    if (!(e instanceof ErrorUsuario)) throw e;
    error = e.message;
  }
  const args = {
    fecha: txt(b, "fecha"),
    categoria: txt(b, "categoria"),
    descripcion: txt(b, "descripcion") ?? "",
    ...(txt(b, "proveedor_id") ? { proveedor_id: txt(b, "proveedor_id") } : {}),
    ...(txt(b, "factura_proveedor") ? { factura_proveedor: txt(b, "factura_proveedor") } : {}),
    subtotal: txt(b, "subtotal") ?? "",
    ...(txt(b, "itbms") ? { itbms: txt(b, "itbms") } : {}),
    con_itbms: txt(b, "con_itbms") === "1",
    metodo: txt(b, "metodo"),
    ...(archivo ?? txt(b, "archivo_id") ? { archivo_id: archivo ?? txt(b, "archivo_id") } : {}),
  };
  const r = error ? null : await correrAccion(c, "gastos.registrar", args);
  const d = r ? datosDe<{ id: string; numero: string }>(r) : null;
  if (d) {
    avisar(c, `Gasto ${d.numero} registrado.`);
    return ir(c, "/gastos");
  }
  const v = { fecha: args.fecha ?? "", categoria: args.categoria as Gasto["categoria"], descripcion: args.descripcion, factura_proveedor: txt(b, "factura_proveedor") ?? "", subtotal_txt: txt(b, "subtotal") ?? "", itbms_txt: txt(b, "itbms") ?? "", metodo: args.metodo as Gasto["metodo"] };
  const cuerpo = await formGasto(c, { url: "/gastos/nuevo", v, error: error || (r && !r.ok ? r.mensaje : ""), nuevo: true, archivo_id: args.archivo_id });
  return html(c, pagina(c.get("marco"), { titulo: "Nuevo gasto", activo: "gastos", ruta: "/gastos/nuevo", migas: [{ etiqueta: "Gastos", ruta: "/gastos" }, { etiqueta: "Nuevo" }], cuerpo }), 422);
});

gastos.get("/gastos/:id", async (c) => {
  const g = datosDe<FilaGasto>(await correrAccion(c, "gastos.ver", { id: c.req.param("id") }));
  if (!g) return c.notFound();
  const editable = g.estado !== "anulado" && registra(c) && g.categoria !== "inventario";
  const cabeza = h`<div class="ficha-cabeza"><div class="acciones"><span class="mono apagado">${g.numero}</span> ${insignia(ESTADO[g.estado][0], ESTADO[g.estado][1])} <b class="mono">${g.total_texto}</b></div>
    <div class="acciones">${g.archivo_id ? h`<a class="btn" href="/archivos/${g.archivo_id}" target="_blank" rel="noopener" data-hx-boost="false">${ico("paperclip", 16)} Ver recibo</a>` : ""}</div></div>`;
  const pagar = g.estado === "por_pagar" && ["caja", "gerencia", "administrador"].includes(rol(c))
    ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("banknote", 18)} Ya se pagó</div>
        <form method="post" action="/gastos/${g.id}/pagar" class="form">
          ${campo({ nombre: "fecha", etiqueta: "Fecha del pago", tipo: "date", valor: hoyPanama() })}
          ${selector({ nombre: "metodo", etiqueta: "Cómo", opciones: METODOS_GASTO.filter((m) => m !== "por_pagar").map((m) => [m, NOMBRE_METODO_GASTO[m]!]), valor: "transferencia" })}
          <div class="ancho acciones"><button class="btn btn-primario">${ico("check", 16)} Marcar pagado</button></div></form></section>`
    : "";
  const anular = g.estado !== "anulado" && g.categoria !== "inventario" && ["contador", "gerencia", "administrador"].includes(rol(c))
    ? h`<details class="tarjeta"><summary>${ico("ban", 16)} Anular este gasto</summary>
        <form method="post" action="/gastos/${g.id}/anular" class="form" style="margin-top:12px">
          ${campo({ nombre: "motivo", etiqueta: "¿Por qué se anula?", requerido: true, ancho: true })}
          <div class="ancho acciones"><button class="btn btn-peligro">Anular</button></div></form></details>`
    : "";
  const cuerpo = h`${cabeza}${editable ? await formGasto(c, { url: `/gastos/${g.id}`, v: g, nuevo: false }) : h`<section class="tarjeta"><dl class="datos">
      <div><dt>Fecha</dt><dd>${g.fecha}</dd></div><div><dt>Categoría</dt><dd>${g.categoria_texto}</dd></div>
      <div class="ancho"><dt>Descripción</dt><dd>${g.descripcion}</dd></div>${g.motivo ? h`<div class="ancho"><dt>Motivo</dt><dd>${g.motivo}</dd></div>` : ""}</dl></section>`}${pagar}${anular}`;
  return html(c, pagina(c.get("marco"), { titulo: `Gasto ${g.numero}`, activo: "gastos", ruta: `/gastos/${g.id}`, migas: [{ etiqueta: "Gastos", ruta: "/gastos" }, { etiqueta: g.numero }], cuerpo }));
});

gastos.post("/gastos/:id", async (c) => {
  const gid = c.req.param("id");
  const b = await formulario(c);
  let archivo: string | undefined;
  try {
    archivo = await reciboDe(c, b);
  } catch (e) {
    if (!(e instanceof ErrorUsuario)) throw e;
    avisar(c, e.message, "bad");
    return ir(c, `/gastos/${gid}`);
  }
  const r = await correrAccion(c, "gastos.actualizar", {
    id: gid,
    ...(txt(b, "fecha") ? { fecha: txt(b, "fecha") } : {}),
    ...(txt(b, "categoria") ? { categoria: txt(b, "categoria") } : {}),
    ...(txt(b, "descripcion") ? { descripcion: txt(b, "descripcion") } : {}),
    proveedor_id: txt(b, "proveedor_id") || null,
    factura_proveedor: txt(b, "factura_proveedor") ?? "",
    ...(txt(b, "subtotal") ? { subtotal: txt(b, "subtotal") } : {}),
    ...(txt(b, "itbms") ? { itbms: txt(b, "itbms") } : {}),
    ...(archivo ? { archivo_id: archivo } : {}),
  });
  avisar(c, r.ok ? "Gasto corregido. El cambio quedó en la bitácora." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/gastos/${gid}`);
});

gastos.post("/gastos/:id/pagar", async (c) => {
  const gid = c.req.param("id");
  const b = await formulario(c);
  const r = await correrAccion(c, "gastos.pagar", { id: gid, metodo: txt(b, "metodo"), ...(txt(b, "fecha") ? { fecha: txt(b, "fecha") } : {}) });
  avisar(c, r.ok ? "Gasto marcado como pagado." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/gastos/${gid}`);
});

gastos.post("/gastos/:id/anular", async (c) => {
  const gid = c.req.param("id");
  const b = await formulario(c);
  const r = await correrAccion(c, "gastos.anular", { id: gid, motivo: txt(b, "motivo") ?? "" });
  avisar(c, r.ok ? "Gasto anulado. No se borró." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/gastos/${gid}`);
});
