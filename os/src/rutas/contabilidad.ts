import { Hono } from "hono";
import type { App, C, Cuerpo } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, paginaDe, txt, txtOpc, valores } from "./comun";
import { h, ico, raw, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, campo, insignia, paginador, selector, vacio } from "../ui/componentes";
import { exigirModulo } from "../nucleo/empresa";
import { ErrorUsuario } from "../nucleo/errores";
import { hoyPanama, todos } from "../nucleo/db";
import { formatoDinero } from "../nucleo/dinero";
import type { Rol } from "../nucleo/roles";
import { CATEGORIAS_GASTO } from "../acciones/gastos";
import { ajustesContabilidad, enlaceOrigen, type FilaAsiento } from "../acciones/contabilidad";
import type { BalanceGeneral, Cuadre, EstadoResultados, ItbmsMes, Renta, SaldoCuenta } from "../contabilidad/reportes";
import type { Cuenta } from "../contabilidad/plan";

/**
 * Contabilidad: se lleva sola. Estas pantallas solo la muestran y dejan
 * hacer lo poco que es de una persona: cargar el extracto, conciliar lo que
 * no se concilió solo, un asiento a mano y el pago del ITBMS. Cada pantalla
 * es una acción que también está por MCP (contabilidad_*, banco_*, impuestos_*).
 */
export const contabilidad = new Hono<App>();

for (const ruta of ["/contabilidad", "/contabilidad/*"]) {
  contabilidad.use(ruta, async (c, next) => {
    exigirModulo(c.get("marco").empresa, "contabilidad");
    await next();
  });
}

const LIBROS: readonly Rol[] = ["contador", "gerencia", "administrador"];
const BANCO: readonly Rol[] = ["caja", "contador", "gerencia", "administrador"];
const rol = (c: C) => c.get("marco").usuario.rol;
function exigirRol(c: C, roles: readonly Rol[]): void {
  if (!roles.includes(rol(c))) throw new ErrorUsuario("Su rol no permite ver la contabilidad.", "prohibido");
}

const dinero = formatoDinero;
const MES_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const mesDeQuery = (c: C) => (MES_RE.test(c.req.query("mes") ?? "") ? c.req.query("mes")! : hoyPanama().slice(0, 7));
const NOMBRE_MES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const mesLargo = (mes: string) => `${NOMBRE_MES[Number(mes.slice(5, 7)) - 1]} ${mes.slice(0, 4)}`;
const MIGA = { etiqueta: "Contabilidad", ruta: "/contabilidad" };

function pag(c: C, titulo: string, ruta: string, cuerpo: Html, migas: { etiqueta: string; ruta?: string }[] = [{ etiqueta: titulo }]) {
  return html(c, pagina(c.get("marco"), { titulo, activo: "contabilidad", ruta, migas: [MIGA, ...migas], cuerpo }));
}

function selectorMes(accion: string, mes: string, extra: Html | string = ""): Html {
  return h`<form class="buscar" method="get" action="${accion}" role="search">
    <label class="sr-only" for="f-mes">Mes</label><input id="f-mes" type="month" name="mes" value="${mes}" style="flex:0 1 auto">
    ${extra}
    <button class="btn btn-icono" aria-label="Ver">${ico("search", 18)}</button>
  </form>`;
}

/** Una tabla de dos columnas (concepto · monto) con su total. */
function tablaSaldos(filas: { etiqueta: string | Html; monto: number; enlace?: string }[], total?: { etiqueta: string; monto: number }): Html {
  return h`<div class="tabla"><table style="width:100%;border-collapse:collapse"><tbody>
    ${filas.map((f) => h`<tr><td>${f.enlace ? h`<a href="${f.enlace}">${f.etiqueta}</a>` : f.etiqueta}</td><td class="num">${dinero(f.monto)}</td></tr>`)}
    ${total ? h`<tr><td><b>${total.etiqueta}</b></td><td class="num"><b>${dinero(total.monto)}</b></td></tr>` : ""}
  </tbody></table></div>`;
}

const conMovimiento = (xs: SaldoCuenta[]) => xs.filter((x) => x.debe || x.haber);
const filasCuenta = (xs: SaldoCuenta[]) => conMovimiento(xs).map((x) => ({ etiqueta: h`<span class="avz">${x.codigo} · </span>${x.nombre}`, monto: x.saldo, enlace: `/contabilidad/cuentas/${x.codigo}` }));

function resultado(r: Resultado0): string {
  return r.ok ? "" : r.mensaje;
}
type Resultado0 = Awaited<ReturnType<typeof correrAccion>>;

/** Después de un POST: aviso y de vuelta. Lo sensible desde el panel corre directo; si quedara por confirmar, se dice. */
function despues(c: C, r: Resultado0, ok: string, vuelta: string): Response {
  if (r.ok && "porConfirmar" in r) avisar(c, `Quedó por confirmar: ${r.porConfirmar.resumen}`);
  else avisar(c, r.ok ? ok : resultado(r), r.ok ? "ok" : "bad");
  return ir(c, vuelta);
}

// ── Resumen ────────────────────────────────────────────────────────────────
contabilidad.get("/contabilidad", async (c) => {
  exigirRol(c, LIBROS);
  const mes = mesDeQuery(c);
  const [erR, cuR] = await Promise.all([correrAccion(c, "contabilidad.estado_resultados", { mes }), correrAccion(c, "banco.cuadre", { mes })]);
  const er = datosDe<EstadoResultados>(erR);
  const bal = datosDe<BalanceGeneral & { comprobacion: { debe: number; haber: number; cuadra: boolean } }>(await correrAccion(c, "contabilidad.balance", { hasta: er?.hasta }));
  const cu = datosDe<Cuadre>(cuR);
  if (!er || !bal) throw new ErrorUsuario("No se pudo leer la contabilidad.");
  const contadores = h`<div class="contadores">
    <div class="contador"><span class="etiqueta">Ventas netas</span><b class="num">${dinero(er.ventas_netas)}</b></div>
    <div class="contador"><span class="etiqueta">Costos y gastos</span><b class="num">${dinero(er.total_costos + er.total_gastos)}</b></div>
    <div class="contador"><span class="etiqueta">Utilidad del mes</span><b class="num" style="color:${er.utilidad < 0 ? "var(--bad)" : "inherit"}">${dinero(er.utilidad)}</b></div>
    ${cu ? h`<div class="contador"><span class="etiqueta">Banco al cierre</span><b class="num">${dinero(cu.banco.fin)}</b></div>` : ""}
  </div>`;
  const estado = h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("chart-column", 18)} Estado de resultados · ${mesLargo(mes)}</div>
    ${tablaSaldos(filasCuenta(er.ingresos), { etiqueta: "Ventas netas", monto: er.ventas_netas })}
    ${conMovimiento(er.costos).length ? tablaSaldos(filasCuenta(er.costos), { etiqueta: "Utilidad bruta", monto: er.utilidad_bruta }) : ""}
    ${conMovimiento(er.otros_ingresos).length ? tablaSaldos(filasCuenta(er.otros_ingresos)) : ""}
    ${tablaSaldos(filasCuenta(er.gastos), { etiqueta: "Total de gastos", monto: er.total_gastos })}
    ${tablaSaldos([], { etiqueta: "Utilidad (antes de impuesto sobre la renta)", monto: er.utilidad })}
  </section>`;
  const balance = h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("landmark", 18)} Balance general al ${bal.hasta}</div>
    <p class="etiqueta-sec">Lo que tiene</p>
    ${tablaSaldos(filasCuenta(bal.activos), { etiqueta: "Total de activos", monto: bal.total_activos })}
    <p class="etiqueta-sec">Lo que debe</p>
    ${tablaSaldos(filasCuenta(bal.pasivos), { etiqueta: "Total de pasivos", monto: bal.total_pasivos })}
    <p class="etiqueta-sec">Lo del dueño</p>
    ${tablaSaldos(
      [...filasCuenta(bal.patrimonio), { etiqueta: "Resultado de años anteriores", monto: bal.resultado_anios_anteriores }, { etiqueta: "Resultado del año", monto: bal.resultado_del_anio }],
      { etiqueta: "Total de patrimonio", monto: bal.total_patrimonio },
    )}
    ${bal.diferencia === 0 && bal.comprobacion.cuadra
      ? h`<p class="ayuda-texto">${ico("circle-check", 14)} Cuadra: activos = pasivos + patrimonio, y el debe es igual al haber (${dinero(bal.comprobacion.debe)}).</p>`
      : aviso(`El balance no cuadra por ${dinero(bal.diferencia)}. Avise a soporte: esto no debería pasar.`, "bad")}
  </section>`;
  const banco = cu
    ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("banknote", 18)} ¿La utilidad cuadra con el banco?</div>
        ${cu.cuadra ? aviso("Sí: todo lo del banco de este mes está identificado y no queda nada de los libros sin aparecer en el banco.", "ok") : aviso(h`${cu.motivos.map((m) => h`<div>${m}</div>`)}`, "warn")}
        <div class="acciones"><a class="btn" href="/contabilidad/cuadre?mes=${mes}">${ico("scale", 16)} Ver el cuadre</a><a class="btn" href="/contabilidad/banco?mes=${mes}">${ico("upload", 16)} Banco</a></div>
      </section>`
    : "";
  const cuerpo = h`<div class="barra-lista">${selectorMes("/contabilidad", mes)}
      <form method="post" action="/contabilidad/poner-al-dia"><button class="btn">${ico("refresh-cw", 16)} Poner al día</button></form></div>
    <p class="ayuda-texto">Los asientos los hace el sistema solo con cada factura, cobro y gasto. Aquí no hay que escoger cuentas.</p>
    ${contadores}${banco}${estado}${balance}`;
  return pag(c, "Contabilidad", "/contabilidad", cuerpo, [{ etiqueta: mesLargo(mes) }]);
});

contabilidad.post("/contabilidad/poner-al-dia", async (c) => {
  exigirRol(c, LIBROS);
  const r = await correrAccion(c, "contabilidad.poner_al_dia", {});
  const d = datosDe<{ revisados: number; asentados: number; errores: string[]; conciliados: number }>(r);
  if (d) avisar(c, d.errores.length ? `Quedaron ${d.errores.length} documento(s) sin asentar: ${d.errores[0]}` : `Al día: revisé ${d.revisados} documento(s) y asenté ${d.asentados}.`, d.errores.length ? "bad" : "ok");
  else avisar(c, resultado(r), "bad");
  return ir(c, "/contabilidad");
});

// ── Banco: el extracto y la conciliación ───────────────────────────────────
interface MovimientoVista {
  id: string;
  fecha: string;
  descripcion: string;
  referencia: string;
  monto: number;
  monto_texto: string;
  estado: "pendiente" | "conciliado" | "ignorado";
  quien: string | null;
  motivo: string | null;
  asiento: { id: string; numero: string; concepto: string; enlace: string | null } | null;
}
interface Candidato { linea_id: string; fecha: string; monto: number; asiento_id: string; numero: string; concepto: string; origen_tipo: string; origen_id: string; referencia: string }

const ESTADO_MOV: Record<MovimientoVista["estado"], [string, "warn" | "ok" | "dim"]> = { pendiente: ["Pendiente", "warn"], conciliado: ["Identificado", "ok"], ignorado: ["Ignorado", "dim"] };

contabilidad.get("/contabilidad/banco", async (c) => {
  exigirRol(c, BANCO);
  const id = c.req.query("id");
  if (id && /^[\w-]{3,60}$/.test(id)) return c.redirect(`/contabilidad/banco/${id}`, 302);
  const mes = mesDeQuery(c);
  const estado = ["pendiente", "conciliado", "ignorado"].includes(c.req.query("estado") ?? "") ? (c.req.query("estado") as MovimientoVista["estado"]) : undefined;
  const d = datosDe<{ total: number; pagina: number; por_pagina: number; filas: MovimientoVista[] }>(
    await correrAccion(c, "banco.movimientos", { mes, ...(estado ? { estado } : {}), pagina: paginaDe(c) }),
  ) ?? { total: 0, pagina: 1, por_pagina: 100, filas: [] };
  const base = `/contabilidad/banco?mes=${mes}${estado ? `&estado=${estado}` : ""}`;
  const cargar = h`<details class="tarjeta" ${d.total === 0 ? raw("open") : ""}><summary>${ico("upload", 16)} Cargar los movimientos del banco</summary>
    <form method="post" action="/contabilidad/banco/importar" class="form" enctype="multipart/form-data" data-hx-boost="false" style="margin-top:12px">
      <div class="campo ancho"><label for="f-archivo">Archivo CSV de la banca en línea</label><input id="f-archivo" name="archivo" type="file" accept=".csv,text/csv,text/plain"></div>
      ${campo({ nombre: "csv", etiqueta: "…o pegue aquí el texto que da el banco", tipo: "textarea", ancho: true, placeholder: "Fecha,Descripción,Referencia,Monto" })}
      <p class="ayuda-texto ancho">Sirve con columnas de fecha, descripción, referencia y monto (o débito y crédito). Lo que ya estaba cargado no se repite, y cada movimiento con una sola pareja en los libros se une solo.</p>
      <div class="ancho acciones"><button class="btn btn-primario">${ico("upload", 16)} Cargar</button></div>
    </form></details>`;
  const lista = d.filas.length
    ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
        <thead><tr><th>Fecha</th><th>Descripción</th><th class="num">Monto</th><th>Estado</th><th>En los libros</th></tr></thead>
        <tbody>${d.filas.map((m) => h`<tr>
          <td data-label="Fecha"><a class="fila-enlace" href="/contabilidad/banco/${m.id}">${m.fecha}</a></td>
          <td data-label="">${m.descripcion}${m.referencia ? h` <span class="apagado mono" style="font-size:12px">· ${m.referencia}</span>` : ""}</td>
          <td data-label="Monto" class="num" style="color:${m.monto < 0 ? "var(--bad)" : "inherit"}">${m.monto_texto}</td>
          <td data-label="Estado">${insignia(ESTADO_MOV[m.estado][0], ESTADO_MOV[m.estado][1])}</td>
          <td data-label="En los libros">${m.asiento ? h`<span class="mono">${m.asiento.numero}</span> ${m.asiento.concepto}` : m.estado === "pendiente" ? h`<a href="/contabilidad/banco/${m.id}">Decir qué es</a>` : (m.motivo ?? "—")}</td>
        </tr>`)}</tbody></table></div>
      ${paginador({ total: d.total, pagina: d.pagina, porPagina: d.por_pagina, base })}`
    : vacio("banknote", estado ? "Nada en este estado" : "No hay movimientos de este mes", "Cargue los movimientos del banco: el sistema los compara con los cobros y los gastos y une solo lo que puede.");
  const cuerpo = h`<div class="barra-lista">${selectorMes("/contabilidad/banco", mes, estado ? h`<input type="hidden" name="estado" value="${estado}">` : "")}
      <a class="btn" href="/contabilidad/cuadre?mes=${mes}">${ico("scale", 16)} Cuadre del mes</a></div>
    <div class="chips" role="group" aria-label="Estado">
      <a class="chip" href="/contabilidad/banco?mes=${mes}" aria-current="${!estado}">Todos</a>
      <a class="chip" href="/contabilidad/banco?mes=${mes}&estado=pendiente" aria-current="${estado === "pendiente"}">Pendientes</a>
      <a class="chip" href="/contabilidad/banco?mes=${mes}&estado=conciliado" aria-current="${estado === "conciliado"}">Identificados</a>
      <a class="chip" href="/contabilidad/banco?mes=${mes}&estado=ignorado" aria-current="${estado === "ignorado"}">Ignorados</a>
    </div>
    ${cargar}${lista}`;
  return pag(c, "Banco", base, cuerpo, [{ etiqueta: "Banco", ruta: "/contabilidad/banco" }, { etiqueta: mesLargo(mes) }]);
});

contabilidad.post("/contabilidad/banco/importar", async (c) => {
  exigirRol(c, BANCO);
  const b = await formulario(c);
  const archivo = Array.isArray(b.archivo) ? b.archivo[0] : b.archivo;
  let csv = txt(b, "csv") ?? "";
  let nombre = "Texto pegado";
  if (archivo instanceof File && archivo.size > 0) {
    if (archivo.size > 600_000) {
      avisar(c, "El archivo pesa más de 600 KB. Descargue un solo mes.", "bad");
      return ir(c, "/contabilidad/banco");
    }
    csv = await archivo.text();
    nombre = archivo.name.slice(0, 120) || "Extracto";
  }
  if (csv.trim().length < 10) {
    avisar(c, "Escoja el archivo del banco o pegue su texto.", "bad");
    return ir(c, "/contabilidad/banco");
  }
  const r = await correrAccion(c, "banco.importar", { nombre, csv });
  const d = datosDe<{ nuevas: number; repetidas: number; conciliados_solos: number; desde: string | null; avisos: string[] }>(r);
  if (!d) {
    avisar(c, resultado(r), "bad");
    return ir(c, "/contabilidad/banco");
  }
  avisar(c, `Cargué ${d.nuevas} movimiento(s) nuevos${d.repetidas ? ` (${d.repetidas} ya estaban)` : ""}; ${d.conciliados_solos} se unieron solos.${d.avisos.length ? ` ${d.avisos.length} línea(s) no se pudieron leer.` : ""}`);
  return ir(c, `/contabilidad/banco${d.desde ? `?mes=${d.desde.slice(0, 7)}` : ""}`);
});

contabilidad.get("/contabilidad/banco/:id", async (c) => {
  exigirRol(c, BANCO);
  const r = await correrAccion(c, "banco.movimiento", { id: c.req.param("id") });
  const m = datosDe<MovimientoVista & { candidatos: Candidato[] }>(r);
  if (!m) return c.notFound();
  const mes = m.fecha.slice(0, 7);
  const libros = LIBROS.includes(rol(c));
  const proveedores = m.estado === "pendiente" && m.monto < 0
    ? await todos<{ id: string; nombre: string }>(c.get("db"), "SELECT id, nombre FROM contactos WHERE archivado = 0 AND es_proveedor = 1 ORDER BY nombre COLLATE NOCASE LIMIT 500")
    : [];
  const cuentas = m.estado === "pendiente" && libros
    ? await todos<Cuenta>(c.get("db"), "SELECT * FROM cuentas WHERE codigo NOT IN ('1102', '1110', '2101', '1120', '2110') ORDER BY orden")
    : [];
  const datos = h`<section class="tarjeta"><dl class="datos">
    <div><dt>Fecha</dt><dd>${m.fecha}</dd></div>
    <div><dt>Monto</dt><dd class="mono" style="color:${m.monto < 0 ? "var(--bad)" : "inherit"}">${m.monto_texto}</dd></div>
    <div><dt>Estado</dt><dd>${insignia(ESTADO_MOV[m.estado][0], ESTADO_MOV[m.estado][1])}</dd></div>
    ${m.referencia ? h`<div><dt>Referencia</dt><dd class="mono">${m.referencia}</dd></div>` : ""}
    <div class="ancho"><dt>Descripción</dt><dd>${m.descripcion}</dd></div>
    ${m.asiento ? h`<div class="ancho"><dt>En los libros</dt><dd><a href="/contabilidad/asientos/${m.asiento.id}" class="mono">${m.asiento.numero}</a> · ${m.asiento.concepto}${m.asiento.enlace ? h` · <a href="${m.asiento.enlace}">ver el documento</a>` : ""}</dd></div>` : ""}
    ${m.quien ? h`<div><dt>Lo hizo</dt><dd>${m.quien}</dd></div>` : ""}
    ${m.motivo ? h`<div class="ancho"><dt>Motivo</dt><dd>${m.motivo}</dd></div>` : ""}
  </dl></section>`;
  let acciones: Html = h``;
  if (m.estado === "pendiente") {
    const candidatos = h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("link", 18)} ¿Es alguno de estos?</div>
      ${m.candidatos.length
        ? h`<ul class="lista-simple">${m.candidatos.map((k) => h`<li class="acciones" style="justify-content:space-between">
            <span><span class="mono">${k.numero}</span> · ${k.fecha} · ${k.concepto}${k.referencia ? h` <span class="apagado mono">(${k.referencia})</span>` : ""}</span>
            <form method="post" action="/contabilidad/banco/${m.id}/conciliar"><input type="hidden" name="linea_id" value="${k.linea_id}"><button class="btn btn-primario">${ico("check", 16)} Es este</button></form>
          </li>`)}</ul>`
        : h`<p class="ayuda-texto">No hay en los libros nada del banco por ${m.monto_texto.replace("-", "")} un mes antes o después. Si es un cobro o un gasto que no se registró, regístrelo en su pantalla y vuelva; o use una de las opciones de abajo.</p>`}
    </section>`;
    const gasto = m.monto < 0
      ? h`<details class="tarjeta"><summary>${ico("wallet", 16)} Es un gasto que no estaba registrado</summary>
          <form method="post" action="/contabilidad/banco/${m.id}/gasto" class="form" style="margin-top:12px">
            ${selector({ nombre: "categoria", etiqueta: "Categoría", opciones: CATEGORIAS_GASTO.map(([k, t]) => [k, t]), valor: /comisi|cargo|banc/i.test(m.descripcion) ? "bancarios" : "otros" })}
            ${campo({ nombre: "descripcion", etiqueta: "Descripción", valor: m.descripcion, ancho: true })}
            <div class="campo"><label for="f-proveedor_id">Proveedor</label><select id="f-proveedor_id" name="proveedor_id"><option value="">— Sin proveedor —</option>${proveedores.map((p) => h`<option value="${p.id}">${p.nombre}</option>`)}</select></div>
            <label class="check" style="align-self:end"><input type="checkbox" name="con_itbms" value="1"> <span>El monto ya trae ITBMS (7 %)</span></label>
            <div class="ancho acciones"><button class="btn btn-primario">${ico("check", 16)} Registrar el gasto</button></div>
          </form></details>`
      : "";
    const otra = libros
      ? h`<details class="tarjeta"><summary>${ico("arrow-left-right", 16)} No es venta, cobro ni gasto (aporte, retiro, préstamo…)</summary>
          <form method="post" action="/contabilidad/banco/${m.id}/otra-cuenta" class="form" style="margin-top:12px">
            ${selector({ nombre: "cuenta", etiqueta: "Contra qué cuenta", opciones: cuentas.map((k) => [k.codigo, `${k.codigo} · ${k.nombre}`]), valor: m.monto > 0 ? "3102" : "3102" })}
            ${campo({ nombre: "concepto", etiqueta: "Concepto", valor: m.descripcion, ancho: true })}
            <div class="ancho acciones"><button class="btn">${ico("check", 16)} Registrar</button></div>
          </form></details>`
      : "";
    const ignorar = h`<details class="tarjeta"><summary>${ico("eye-off", 16)} Ignorar este movimiento</summary>
      <form method="post" action="/contabilidad/banco/${m.id}/ignorar" class="form" style="margin-top:12px">
        ${campo({ nombre: "motivo", etiqueta: "¿Por qué se ignora?", requerido: true, ancho: true, placeholder: "p. ej. línea repetida del banco" })}
        <div class="ancho acciones"><button class="btn btn-peligro">Ignorar</button></div>
      </form></details>`;
    acciones = h`${candidatos}${gasto}${otra}${ignorar}`;
  } else if (libros) {
    acciones = h`<details class="tarjeta"><summary>${ico("undo-2", 16)} Deshacer</summary>
      <form method="post" action="/contabilidad/banco/${m.id}/desconciliar" class="form" style="margin-top:12px">
        ${campo({ nombre: "motivo", etiqueta: "¿Por qué se deshace?", requerido: true, ancho: true })}
        <p class="ayuda-texto ancho">El movimiento vuelve a quedar pendiente. Si se registró «contra otra cuenta», ese asiento se revierte (nada se borra).</p>
        <div class="ancho acciones"><button class="btn btn-peligro">Deshacer</button></div>
      </form></details>`;
  }
  return pag(c, `Movimiento del ${m.fecha}`, `/contabilidad/banco/${m.id}`, h`${datos}${acciones}`, [{ etiqueta: "Banco", ruta: `/contabilidad/banco?mes=${mes}` }, { etiqueta: m.fecha }]);
});

const mov = (c: C) => c.req.param("id") ?? "";
contabilidad.post("/contabilidad/banco/:id/conciliar", async (c) => {
  exigirRol(c, BANCO);
  const b = await formulario(c);
  return despues(c, await correrAccion(c, "banco.conciliar", { id: mov(c), linea_id: txt(b, "linea_id") ?? "" }), "Listo: quedó identificado.", `/contabilidad/banco/${mov(c)}`);
});
contabilidad.post("/contabilidad/banco/:id/gasto", async (c) => {
  exigirRol(c, BANCO);
  const b = await formulario(c);
  const r = await correrAccion(c, "banco.registrar_gasto", { id: mov(c), categoria: txt(b, "categoria") ?? "otros", descripcion: txtOpc(b, "descripcion"), proveedor_id: txtOpc(b, "proveedor_id") ?? null, con_itbms: txt(b, "con_itbms") === "1" });
  return despues(c, r, "Gasto registrado y unido al movimiento.", `/contabilidad/banco/${mov(c)}`);
});
contabilidad.post("/contabilidad/banco/:id/otra-cuenta", async (c) => {
  exigirRol(c, LIBROS);
  const b = await formulario(c);
  return despues(c, await correrAccion(c, "banco.otra_cuenta", { id: mov(c), cuenta: txt(b, "cuenta") ?? "", concepto: txtOpc(b, "concepto") }), "Registrado y unido al movimiento.", `/contabilidad/banco/${mov(c)}`);
});
contabilidad.post("/contabilidad/banco/:id/ignorar", async (c) => {
  exigirRol(c, BANCO);
  const b = await formulario(c);
  return despues(c, await correrAccion(c, "banco.ignorar", { id: mov(c), motivo: txt(b, "motivo") ?? "" }), "Movimiento ignorado.", `/contabilidad/banco/${mov(c)}`);
});
contabilidad.post("/contabilidad/banco/:id/desconciliar", async (c) => {
  exigirRol(c, LIBROS);
  const b = await formulario(c);
  return despues(c, await correrAccion(c, "banco.desconciliar", { id: mov(c), motivo: txt(b, "motivo") ?? "" }), "Listo: el movimiento quedó pendiente otra vez.", `/contabilidad/banco/${mov(c)}`);
});

// ── El cuadre del mes ──────────────────────────────────────────────────────
contabilidad.get("/contabilidad/cuadre", async (c) => {
  exigirRol(c, BANCO);
  const mes = mesDeQuery(c);
  const saldo = (c.req.query("saldo") ?? "").trim().slice(0, 20);
  const r = await correrAccion(c, "banco.cuadre", { mes, ...(saldo ? { saldo_extracto: saldo } : {}) });
  const q = datosDe<Cuadre>(r);
  if (!q) return pag(c, "Cuadre con el banco", "/contabilidad/cuadre", aviso(resultado(r), "bad"));
  const p = q.puente;
  const cuerpo = h`<div class="barra-lista">${selectorMes("/contabilidad/cuadre", mes, h`<label class="sr-only" for="f-saldo">Saldo final que dice el banco</label><input id="f-saldo" name="saldo" value="${saldo}" inputmode="decimal" placeholder="Saldo del banco ($)" style="flex:1 1 9rem">`)}</div>
    ${q.cuadra ? aviso(`Cuadra: la utilidad de ${mesLargo(mes)} se explica completa con el banco.`, "ok") : aviso(h`<b>Todavía no cuadra:</b>${q.motivos.map((m) => h`<div>${m}</div>`)}`, "warn")}
    <section class="tarjeta"><div class="tarjeta-titulo">${ico("scale", 18)} De la utilidad al banco</div>
      <p class="ayuda-texto">La utilidad casi nunca es igual a lo que entró al banco: lo que se facturó y no se ha cobrado, lo que se debe a proveedores y el ITBMS mueven el dinero sin ser ganancia. Esto lo explica línea por línea.</p>
      ${tablaSaldos([
        { etiqueta: "Utilidad del mes", monto: p.utilidad },
        { etiqueta: "ITBMS cobrado menos el pagado (es de la DGI, no suyo)", monto: p.itbms },
        { etiqueta: "Lo facturado que falta por cobrar (−) o cobros de meses anteriores (+)", monto: p.por_cobrar },
        { etiqueta: "Lo que se quedó debiendo a proveedores (+) o se les pagó de antes (−)", monto: p.por_pagar },
        { etiqueta: "Otros (aportes, retiros, préstamos, saldo inicial…)", monto: p.otros },
      ], { etiqueta: "Cambio en caja y banco", monto: p.cambio_dinero })}
    </section>
    <section class="tarjeta"><div class="tarjeta-titulo">${ico("banknote", 18)} Banco</div>
      <dl class="datos">
        <div><dt>Al empezar el mes</dt><dd class="mono">${dinero(q.banco.inicio)}</dd></div>
        <div><dt>Entradas</dt><dd class="mono">${dinero(q.banco.entradas)}</dd></div>
        <div><dt>Salidas</dt><dd class="mono">${dinero(q.banco.salidas)}</dd></div>
        <div><dt>Al cierre (libros)</dt><dd class="mono"><b>${dinero(q.banco.fin)}</b></dd></div>
        <div><dt>Banco · movimientos</dt><dd>${q.extracto.movimientos} (${q.extracto.conciliados} identificados, ${q.extracto.pendientes} pendientes)</dd></div>
        <div><dt>Banco · neto del mes</dt><dd class="mono">${dinero(q.extracto.neto)}</dd></div>
        ${q.saldo_extracto !== null ? h`<div><dt>Saldo que dice el banco</dt><dd class="mono">${dinero(q.saldo_extracto)}</dd></div><div><dt>Diferencia</dt><dd class="mono" style="color:${q.diferencia_extracto ? "var(--bad)" : "inherit"}">${dinero(q.diferencia_extracto ?? 0)}</dd></div>` : ""}
        <div><dt>Caja al cierre</dt><dd class="mono">${dinero(q.caja.fin)}</dd></div>
      </dl>
    </section>
    ${q.pendientes.length
      ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("triangle-alert", 18)} En el banco y no en los libros</div>
          <ul class="lista-simple">${q.pendientes.map((m) => h`<li><a href="/contabilidad/banco/${m.id}">${m.fecha}</a> · ${m.descripcion} · <span class="mono">${dinero(m.monto)}</span></li>`)}</ul></section>`
      : ""}
    ${q.en_transito.length
      ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("clock", 18)} En los libros y no en el banco</div>
          <p class="ayuda-texto">Cobros o pagos registrados como transferencia que el banco no trae. Pueden estar en tránsito, o se registraron con el método equivocado.</p>
          <ul class="lista-simple">${q.en_transito.map((l) => h`<li><span class="mono">${l.numero}</span> · ${l.fecha} · ${l.concepto} · <span class="mono">${dinero(l.monto)}</span></li>`)}</ul></section>`
      : ""}`;
  return pag(c, "Cuadre con el banco", `/contabilidad/cuadre`, cuerpo, [{ etiqueta: "Cuadre con el banco", ruta: "/contabilidad/cuadre" }, { etiqueta: mesLargo(mes) }]);
});

// ── Impuestos: ITBMS y renta ───────────────────────────────────────────────
contabilidad.get("/contabilidad/impuestos", async (c) => {
  exigirRol(c, LIBROS);
  const qmes = c.req.query("mes");
  const anio = /^\d{4}$/.test(c.req.query("anio") ?? "") ? c.req.query("anio")! : MES_RE.test(qmes ?? "") ? qmes!.slice(0, 4) : hoyPanama().slice(0, 4);
  const it = datosDe<{ anio: string; meses: ItbmsMes[] }>(await correrAccion(c, "impuestos.itbms_anio", { anio }));
  const renta = datosDe<Renta>(await correrAccion(c, "impuestos.renta", { anio }));
  const contrib = ajustesContabilidad(c.get("marco").empresa).contribuyente;
  const hoy = hoyPanama();
  const conMov = (it?.meses ?? []).filter((m) => m.debito || m.credito || m.ventas_gravadas || m.ventas_exentas || m.pagado);
  const itbms = it && !conMov.length
    ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("receipt-text", 18)} ITBMS de ${anio}</div>${vacio("receipt-text", `Sin ITBMS en ${anio}`, "Aparece en cuanto publique facturas o registre gastos con ITBMS.")}</section>`
    : it
    ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("receipt-text", 18)} ITBMS de ${anio}</div>
        <p class="ayuda-texto">Débito: el ITBMS que cobró en sus facturas. Crédito: el que pagó en sus compras. Se declara y se paga a la DGI la diferencia de cada mes. Solo salen los meses con movimiento.</p>
        <div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Mes</th><th class="num">Ventas gravadas</th><th class="num">Débito</th><th class="num">Crédito</th><th class="num">A pagar</th><th>Pago</th></tr></thead>
          <tbody>${conMov.map((m) => {
            const vacioMes = false;
            return h`<tr ${m.periodo === qmes ? raw('aria-current="true"') : ""}>
              <td data-label="Mes">${mesLargo(m.periodo)}</td>
              <td data-label="Ventas gravadas" class="num">${dinero(m.ventas_gravadas)}</td>
              <td data-label="Débito" class="num">${dinero(m.debito)}</td>
              <td data-label="Crédito" class="num">${dinero(m.credito)}</td>
              <td data-label="A pagar" class="num"><b>${dinero(m.a_pagar)}</b></td>
              <td data-label="Pago">${m.pagado
                ? h`${insignia("Pagado", "ok")} <a class="mono" href="/contabilidad/asientos/${m.pagado.asiento_id}">${m.pagado.numero}</a>`
                : vacioMes ? h`<span class="apagado">—</span>`
                : m.a_pagar > 0 && m.periodo < hoy.slice(0, 7)
                  ? h`<details><summary class="btn">${ico("landmark", 16)} Registrar pago</summary>
                      <form method="post" action="/contabilidad/impuestos/pagar" class="form" style="margin-top:8px">
                        <input type="hidden" name="mes" value="${m.periodo}">
                        ${campo({ nombre: "fecha", etiqueta: "Fecha del pago", tipo: "date", valor: hoy })}
                        ${selector({ nombre: "metodo", etiqueta: "Desde", opciones: [["transferencia", "Banco (transferencia)"], ["ach", "Banco (ACH)"], ["tarjeta", "Tarjeta"], ["cheque", "Cheque"], ["efectivo", "Caja (efectivo)"]], valor: "transferencia" })}
                        <div class="ancho acciones"><button class="btn btn-primario">Registrar ${dinero(m.a_pagar)}</button></div>
                      </form></details>`
                  : m.a_pagar > 0 ? insignia("Mes en curso", "dim") : insignia("Saldo a favor", "info")}</td>
            </tr>`;
          })}</tbody></table></div>
      </section>`
    : "";
  const formRenta = h`<form method="post" action="/contabilidad/ajustes" class="acciones">
    <label class="sr-only" for="f-contribuyente">Tipo de contribuyente</label>
    <select id="f-contribuyente" name="contribuyente"><option value="juridica" ${contrib === "juridica" ? raw("selected") : ""}>Persona jurídica (sociedad)</option><option value="natural" ${contrib === "natural" ? raw("selected") : ""}>Persona natural</option></select>
    <button class="btn">${ico("save", 16)} Guardar</button></form>`;
  const rentaH = renta
    ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("landmark", 18)} Estimado de renta ${anio}</div>
        ${formRenta}
        ${tablaSaldos([
          { etiqueta: "Ingresos", monto: renta.ingresos },
          { etiqueta: "Costos y gastos", monto: renta.costos_gastos },
          { etiqueta: "Renta neta gravable", monto: renta.renta_neta },
        ], { etiqueta: `Impuesto estimado (${renta.metodo})`, monto: renta.impuesto })}
        ${renta.detalle.map((d) => h`<p class="ayuda-texto">${d}</p>`)}
        <p class="ayuda-texto">Con lo asentado hasta el ${renta.hasta}. Fuente: ${renta.fuente}. Es un estimado: no incluye deducciones personales, pérdidas de años anteriores ni gastos no deducibles. La declaración la revisa y la presenta su contador.</p>
      </section>`
    : "";
  const anios = [Number(anio) - 1, Number(anio), Number(anio) + 1].map(String);
  const cuerpo = h`<div class="chips" role="group" aria-label="Año">${anios.map((a) => h`<a class="chip" href="/contabilidad/impuestos?anio=${a}" aria-current="${a === anio}">${a}</a>`)}</div>${itbms}${rentaH}`;
  return pag(c, "Impuestos", "/contabilidad/impuestos", cuerpo, [{ etiqueta: "Impuestos", ruta: "/contabilidad/impuestos" }, { etiqueta: anio }]);
});

contabilidad.post("/contabilidad/impuestos/pagar", async (c) => {
  exigirRol(c, LIBROS);
  const b = await formulario(c);
  const mes = txt(b, "mes") ?? "";
  const r = await correrAccion(c, "impuestos.pagar_itbms", { mes, fecha: txtOpc(b, "fecha"), metodo: txtOpc(b, "metodo") });
  return despues(c, r, `Pago del ITBMS de ${mes} registrado.`, `/contabilidad/impuestos?anio=${mes.slice(0, 4)}`);
});

contabilidad.post("/contabilidad/ajustes", async (c) => {
  exigirRol(c, LIBROS);
  const b = await formulario(c);
  const r = await correrAccion(c, "contabilidad.ajustes", { contribuyente: txt(b, "contribuyente") });
  return despues(c, r, "Tipo de contribuyente guardado.", "/contabilidad/impuestos");
});

// ── Libro diario ───────────────────────────────────────────────────────────
type FilaLibro = FilaAsiento & { origen_texto: string; total_texto: string };
const ORIGENES: [string, string][] = [["", "Todos"], ["factura", "Facturas"], ["cobro", "Cobros"], ["gasto", "Gastos"], ["banco", "Banco"], ["itbms", "ITBMS"], ["inventario", "Inventario"], ["manual", "Manuales"]];

contabilidad.get("/contabilidad/asientos", async (c) => {
  exigirRol(c, LIBROS);
  const mes = MES_RE.test(c.req.query("mes") ?? "") ? c.req.query("mes") : undefined;
  const origen = ORIGENES.some(([k]) => k && k === c.req.query("origen")) ? c.req.query("origen") : undefined;
  const texto = c.req.query("q")?.slice(0, 100) || undefined;
  const d = datosDe<{ total: number; pagina: number; por_pagina: number; filas: FilaLibro[] }>(
    await correrAccion(c, "contabilidad.asientos", { ...(mes ? { mes } : {}), ...(origen ? { origen } : {}), ...(texto ? { texto } : {}), pagina: paginaDe(c) }),
  ) ?? { total: 0, pagina: 1, por_pagina: 50, filas: [] };
  const qs = (o: Record<string, string | undefined>) => {
    const u = new URLSearchParams(Object.entries({ mes, origen, q: texto, ...o }).filter(([, v]) => v) as [string, string][]).toString();
    return `/contabilidad/asientos${u ? `?${u}` : ""}`;
  };
  const cuerpo = h`<div class="barra-lista">
      <a class="btn btn-primario" href="/contabilidad/asientos/nuevo">${ico("plus", 16)} Asiento manual</a>
      <form class="buscar" method="get" action="/contabilidad/asientos" role="search">
        <label class="sr-only" for="f-mes">Mes</label><input id="f-mes" type="month" name="mes" value="${mes ?? ""}" style="flex:0 1 auto">
        ${origen ? h`<input type="hidden" name="origen" value="${origen}">` : ""}
        <input name="q" value="${texto ?? ""}" placeholder="Número o concepto" aria-label="Buscar asientos">
        <button class="btn btn-icono" aria-label="Buscar">${ico("search", 18)}</button>
      </form>
    </div>
    <div class="chips" role="group" aria-label="Origen">${ORIGENES.filter(([k]) => !(k === "inventario" && c.get("marco").empresa.modo === "servicios")).map(([k, t]) => h`<a class="chip" href="${qs({ origen: k || undefined })}" aria-current="${(origen ?? "") === k}">${t}</a>`)}</div>
    ${d.filas.length
      ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Número</th><th>Fecha</th><th>Concepto</th><th>Origen</th><th class="num">Total</th><th>Estado</th></tr></thead>
          <tbody>${d.filas.map((a) => h`<tr>
            <td data-label="Número" class="mono"><a class="fila-enlace" href="/contabilidad/asientos/${a.id}">${a.numero}</a></td>
            <td data-label="Fecha">${a.fecha}</td>
            <td data-label="">${a.concepto}</td>
            <td data-label="Origen">${a.origen_texto}</td>
            <td data-label="Total" class="num">${a.total_texto}</td>
            <td data-label="Estado">${a.tipo === "reverso" ? insignia("Reverso", "info") : a.revertido ? insignia("Revertido", "dim") : insignia("Vigente", "ok")}</td>
          </tr>`)}</tbody></table></div>
        ${paginador({ total: d.total, pagina: d.pagina, porPagina: d.por_pagina, base: qs({}) })}`
      : vacio("book-open", "No hay asientos aquí", "Se hacen solos al emitir una factura, confirmar un pago o registrar un gasto.")}`;
  return pag(c, "Libro diario", qs({}), cuerpo, [{ etiqueta: "Libro diario", ruta: "/contabilidad/asientos" }, ...(mes ? [{ etiqueta: mesLargo(mes) }] : [])]);
});

const FILAS_MANUAL = 6;

async function formManual(c: C, v: { fecha?: string; concepto?: string; cuentas?: string[]; debe?: string[]; haber?: string[]; detalle?: string[] }, error?: string): Promise<Html> {
  const cuentas = await todos<Cuenta>(c.get("db"), "SELECT * FROM cuentas ORDER BY orden");
  const opciones = (sel: string | undefined) => h`<option value="">— Cuenta —</option>${cuentas.map((k) => h`<option value="${k.codigo}" ${k.codigo === sel ? raw("selected") : ""}>${k.codigo} · ${k.nombre}</option>`)}`;
  const n = Math.max(FILAS_MANUAL, v.cuentas?.length ?? 0);
  return h`<form method="post" action="/contabilidad/asientos" class="form tarjeta">
    ${error ? h`<div class="ancho">${aviso(error, "bad")}</div>` : ""}
    ${campo({ nombre: "fecha", etiqueta: "Fecha", tipo: "date", valor: v.fecha ?? hoyPanama(), requerido: true })}
    ${campo({ nombre: "concepto", etiqueta: "Concepto", valor: v.concepto, requerido: true, ancho: true, placeholder: "p. ej. Saldo inicial del banco" })}
    <p class="ayuda-texto ancho">Cada línea lleva debe <b>o</b> haber. La suma del debe tiene que ser igual a la del haber. Las facturas, cobros y gastos no se asientan aquí: se asientan solos.</p>
    <div class="ancho tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
      <thead><tr><th>Cuenta</th><th class="num">Debe ($)</th><th class="num">Haber ($)</th><th>Detalle</th></tr></thead>
      <tbody>${Array.from({ length: n }, (_, i) => h`<tr>
        <td data-label="Cuenta"><label class="sr-only" for="f-cuenta-${i}">Cuenta de la línea ${i + 1}</label><select id="f-cuenta-${i}" name="cuenta">${opciones(v.cuentas?.[i])}</select></td>
        <td data-label="Debe"><input name="debe" inputmode="decimal" value="${v.debe?.[i] ?? ""}" aria-label="Debe de la línea ${i + 1}"></td>
        <td data-label="Haber"><input name="haber" inputmode="decimal" value="${v.haber?.[i] ?? ""}" aria-label="Haber de la línea ${i + 1}"></td>
        <td data-label="Detalle"><input name="detalle" value="${v.detalle?.[i] ?? ""}" aria-label="Detalle de la línea ${i + 1}"></td>
      </tr>`)}</tbody></table></div>
    <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar el asiento</button><a class="btn" href="/contabilidad/asientos">Cancelar</a></div>
  </form>`;
}

contabilidad.get("/contabilidad/asientos/nuevo", async (c) => {
  exigirRol(c, LIBROS);
  return pag(c, "Asiento manual", "/contabilidad/asientos", await formManual(c, {}), [{ etiqueta: "Libro diario", ruta: "/contabilidad/asientos" }, { etiqueta: "Asiento manual" }]);
});

function partidasDel(b: Cuerpo) {
  const cuentas = valores(b, "cuenta");
  const debe = valores(b, "debe");
  const haber = valores(b, "haber");
  const detalle = valores(b, "detalle");
  const partidas = cuentas
    .map((cuenta, i) => ({ cuenta, debe: debe[i] ?? "", haber: haber[i] ?? "", detalle: detalle[i] ?? "" }))
    .filter((p) => p.cuenta || p.debe || p.haber)
    .map((p) => ({ cuenta: p.cuenta, ...(p.debe ? { debe: p.debe } : {}), ...(p.haber ? { haber: p.haber } : {}), ...(p.detalle ? { detalle: p.detalle } : {}) }));
  return { partidas, form: { cuentas, debe, haber, detalle } };
}

contabilidad.post("/contabilidad/asientos", async (c) => {
  exigirRol(c, LIBROS);
  const b = await formulario(c);
  const { partidas, form } = partidasDel(b);
  const v = { fecha: txt(b, "fecha"), concepto: txt(b, "concepto"), ...form };
  const r = await correrAccion(c, "contabilidad.asiento_manual", { fecha: txtOpc(b, "fecha"), concepto: txt(b, "concepto") ?? "", partidas });
  if (r.ok && "porConfirmar" in r) {
    avisar(c, `Quedó por confirmar: ${r.porConfirmar.resumen}`);
    return ir(c, "/contabilidad/asientos");
  }
  const a = datosDe<{ id: string; numero: string }>(r);
  if (!a) return html(c, pagina(c.get("marco"), { titulo: "Asiento manual", activo: "contabilidad", ruta: "/contabilidad/asientos", migas: [MIGA, { etiqueta: "Libro diario", ruta: "/contabilidad/asientos" }, { etiqueta: "Asiento manual" }], cuerpo: await formManual(c, v, resultado(r)) }), 422);
  avisar(c, `Asiento ${a.numero} guardado.`);
  return ir(c, `/contabilidad/asientos/${a.id}`);
});

interface AsientoVista extends FilaAsiento {
  origen_texto: string;
  enlace_origen: string | null;
  total_texto: string;
  lineas: { id: string; cuenta: string; nombre: string; debe: number; haber: number; contacto: string | null; detalle: string; conciliado: string | null }[];
  relacionados: { id: string; numero: string; fecha: string; tipo: string; version: number; revertido: number; evento: string }[];
}

contabilidad.get("/contabilidad/asientos/:id", async (c) => {
  exigirRol(c, LIBROS);
  const a = datosDe<AsientoVista>(await correrAccion(c, "contabilidad.asiento_ver", { id: c.req.param("id") }));
  if (!a) return c.notFound();
  const revertible = ["manual", "banco", "itbms"].includes(a.origen_tipo) && a.tipo === "asiento" && !a.revertido;
  const enlace = a.enlace_origen ?? enlaceOrigen(a);
  const cuerpo = h`<div class="ficha-cabeza"><div class="acciones">${a.tipo === "reverso" ? insignia("Reverso", "info") : a.revertido ? insignia("Revertido", "dim") : insignia("Vigente", "ok")} ${insignia(a.origen_texto, "dim")}</div></div>
    <section class="tarjeta"><dl class="datos">
      <div><dt>Fecha</dt><dd>${a.fecha}</dd></div>
      <div><dt>Total</dt><dd class="mono">${a.total_texto}</dd></div>
      <div><dt>Lo hizo</dt><dd>${a.quien}</dd></div>
      ${enlace && a.origen_tipo !== "manual" ? h`<div><dt>Documento</dt><dd><a href="${enlace}">Ver el origen</a></dd></div>` : ""}
      <div class="ancho"><dt>Concepto</dt><dd>${a.concepto}</dd></div>
    </dl></section>
    <div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
      <thead><tr><th>Cuenta</th><th>Detalle</th><th class="num">Debe</th><th class="num">Haber</th></tr></thead>
      <tbody>${a.lineas.map((l) => h`<tr>
        <td data-label="Cuenta"><a href="/contabilidad/cuentas/${l.cuenta}">${l.cuenta} · ${l.nombre}</a></td>
        <td data-label="Detalle">${[l.contacto, l.detalle].filter(Boolean).join(" · ") || "—"}${l.conciliado ? h` ${insignia("En el banco", "ok")}` : ""}</td>
        <td data-label="Debe" class="num">${l.debe ? dinero(l.debe) : ""}</td>
        <td data-label="Haber" class="num">${l.haber ? dinero(l.haber) : ""}</td>
      </tr>`)}</tbody></table></div>
    ${a.relacionados.length
      ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("history", 18)} Versiones del mismo documento</div>
          <ul class="lista-simple">${a.relacionados.map((x) => h`<li><a class="mono" href="/contabilidad/asientos/${x.id}">${x.numero}</a> · ${x.fecha} · ${x.tipo === "reverso" ? "reverso" : `versión ${x.version}`}${x.revertido ? " (revertido)" : ""}</li>`)}</ul></section>`
      : ""}
    ${revertible
      ? h`<details class="tarjeta"><summary>${ico("undo-2", 16)} Revertir este asiento</summary>
          <form method="post" action="/contabilidad/asientos/${a.id}/revertir" class="form" style="margin-top:12px">
            ${campo({ nombre: "motivo", etiqueta: "¿Por qué se revierte?", requerido: true, ancho: true })}
            <p class="ayuda-texto ancho">Nada se borra: se hace el asiento contrario con la misma fecha.</p>
            <div class="ancho acciones"><button class="btn btn-peligro">Revertir</button></div>
          </form></details>`
      : a.tipo === "asiento" && !a.revertido && a.origen_tipo !== "manual"
        ? h`<p class="ayuda-texto">Este asiento se corrige en su documento (anular, nota de crédito, corregir el gasto): el sistema lo revierte solo.</p>`
        : ""}`;
  return pag(c, `Asiento ${a.numero}`, `/contabilidad/asientos/${a.id}`, cuerpo, [{ etiqueta: "Libro diario", ruta: "/contabilidad/asientos" }, { etiqueta: a.numero }]);
});

contabilidad.post("/contabilidad/asientos/:id/revertir", async (c) => {
  exigirRol(c, LIBROS);
  const b = await formulario(c);
  const aid = c.req.param("id");
  return despues(c, await correrAccion(c, "contabilidad.asiento_revertir", { id: aid, motivo: txt(b, "motivo") ?? "" }), "Asiento revertido.", `/contabilidad/asientos/${aid}`);
});

// ── Cuentas y mayor ────────────────────────────────────────────────────────
const TIPOS: [Cuenta["tipo"], string][] = [["activo", "Activos"], ["pasivo", "Pasivos"], ["patrimonio", "Patrimonio"], ["ingreso", "Ingresos"], ["costo", "Costos"], ["gasto", "Gastos"]];

contabilidad.get("/contabilidad/cuentas", async (c) => {
  exigirRol(c, LIBROS);
  const d = datosDe<{ hasta: string; cuentas: SaldoCuenta[] }>(await correrAccion(c, "contabilidad.cuentas", {}));
  const cuentas = d?.cuentas ?? [];
  const cuerpo = h`<p class="ayuda-texto">El catálogo es fijo (plan de cuentas de Panamá, ITBMS 7 %). Saldos al ${d?.hasta ?? hoyPanama()}.</p>
    ${TIPOS.map(([t, nombre]) => h`<section class="tarjeta"><div class="tarjeta-titulo">${nombre}</div>
      <div class="tabla"><table style="width:100%;border-collapse:collapse"><tbody>
        ${cuentas.filter((k) => k.tipo === t).map((k) => h`<tr><td><a href="/contabilidad/cuentas/${k.codigo}"><span class="mono">${k.codigo}</span> · ${k.nombre}</a>${k.descripcion ? h`<div class="ayuda-texto">${k.descripcion}</div>` : ""}</td><td class="num">${k.debe || k.haber ? dinero(k.saldo) : "—"}</td></tr>`)}
      </tbody></table></div></section>`)}`;
  return pag(c, "Cuentas", "/contabilidad/cuentas", cuerpo, [{ etiqueta: "Cuentas" }]);
});

contabilidad.get("/contabilidad/cuentas/:codigo", async (c) => {
  exigirRol(c, LIBROS);
  const codigo = c.req.param("codigo");
  if (!/^\d{4}$/.test(codigo)) return c.notFound();
  const fecha = (k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(c.req.query(k) ?? "") ? c.req.query(k) : undefined);
  const desde = fecha("desde");
  const hasta = fecha("hasta");
  const r = await correrAccion(c, "contabilidad.mayor", { cuenta: codigo, ...(desde ? { desde } : {}), ...(hasta ? { hasta } : {}), pagina: paginaDe(c) });
  const d = datosDe<{ cuenta: Cuenta; desde: string; hasta: string; saldo_inicial: number; saldo_final: number; total: number; pagina: number; por_pagina: number; lineas: { asiento_id: string; numero: string; fecha: string; concepto: string; debe: number; haber: number; contacto: string | null; saldo: number }[] }>(r);
  if (!d) return c.notFound();
  const base = `/contabilidad/cuentas/${codigo}?desde=${d.desde}&hasta=${d.hasta}`;
  const cuerpo = h`<form class="buscar" method="get" action="/contabilidad/cuentas/${codigo}" role="search">
      <label class="sr-only" for="f-desde">Desde</label><input id="f-desde" type="date" name="desde" value="${d.desde}" style="flex:1 1 9rem">
      <label class="sr-only" for="f-hasta">Hasta</label><input id="f-hasta" type="date" name="hasta" value="${d.hasta}" style="flex:1 1 9rem">
      <button class="btn btn-icono" aria-label="Ver">${ico("search", 18)}</button>
    </form>
    <div class="contadores">
      <div class="contador"><span class="etiqueta">Saldo al ${d.desde}</span><b class="num">${dinero(d.saldo_inicial)}</b></div>
      <div class="contador"><span class="etiqueta">Saldo al ${d.hasta}</span><b class="num">${dinero(d.saldo_final)}</b></div>
    </div>
    ${d.cuenta.descripcion ? h`<p class="ayuda-texto">${d.cuenta.descripcion}</p>` : ""}
    ${d.lineas.length
      ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Fecha</th><th>Asiento</th><th>Concepto</th><th class="num">Debe</th><th class="num">Haber</th><th class="num">Saldo</th></tr></thead>
          <tbody>${d.lineas.map((l) => h`<tr>
            <td data-label="Fecha">${l.fecha}</td>
            <td data-label="Asiento" class="mono"><a class="fila-enlace" href="/contabilidad/asientos/${l.asiento_id}">${l.numero}</a></td>
            <td data-label="">${l.concepto}${l.contacto ? h` <span class="apagado" style="font-size:12px">· ${l.contacto}</span>` : ""}</td>
            <td data-label="Debe" class="num">${l.debe ? dinero(l.debe) : ""}</td>
            <td data-label="Haber" class="num">${l.haber ? dinero(l.haber) : ""}</td>
            <td data-label="Saldo" class="num">${dinero(l.saldo)}</td>
          </tr>`)}</tbody></table></div>
        ${paginador({ total: d.total, pagina: d.pagina, porPagina: d.por_pagina, base })}`
      : vacio("book-open", "Sin movimientos en esas fechas")}`;
  return pag(c, `${d.cuenta.codigo} · ${d.cuenta.nombre}`, "/contabilidad/cuentas", cuerpo, [{ etiqueta: "Cuentas", ruta: "/contabilidad/cuentas" }, { etiqueta: d.cuenta.codigo }]);
});
