import { Hono } from "hono";
import type { App, C } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, marcado, txt } from "./comun";
import { h, ico, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, campo, insignia, selector, vacio } from "../ui/componentes";
import { dolares } from "../ui/documentos";
import { exigirModulo } from "../nucleo/empresa";
import { formatoDinero } from "../nucleo/dinero";
import { hoyPanama } from "../nucleo/db";
import { NOMBRE_ESTADO_PLANILLA, NOMBRE_PLANILLA, type AjustesNomina, type Empleado, type LineaPlanilla, type Planilla } from "../acciones/nomina";

/** Nómina: planillas quincenales, décimo y liquidaciones; empleados, adelantos y las tasas. */
export const nomina = new Hono<App>();

for (const ruta of ["/nomina", "/nomina/*"]) {
  nomina.use(ruta, async (c, next) => {
    exigirModulo(c.get("marco").empresa, "nomina");
    await next();
  });
}

const rol = (c: C) => c.get("marco").usuario.rol;
const personas = (c: C) => ["contador", "gerencia", "administrador"].includes(rol(c));
const $ = (n: number) => formatoDinero(n);
const TONO: Record<Planilla["estado"], "warn" | "info" | "ok" | "dim"> = { borrador: "warn", aprobada: "info", pagada: "ok", anulada: "dim" };
const migasNomina = (extra: { etiqueta: string; ruta?: string }[]) => [{ etiqueta: "Nómina", ruta: "/nomina" }, ...extra];
const res = async (c: C, r: Awaited<ReturnType<typeof correrAccion>>, ok: string, volver: string) => {
  if (r.ok && "porConfirmar" in r) avisar(c, "Quedó por confirmar: Gerencia lo aprueba en el panel o por Telegram.");
  else avisar(c, r.ok ? ok : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, volver);
};

// ── Planillas ─────────────────────────────────────────────────────────────
nomina.get("/nomina", async (c) => {
  const filas = datosDe<(Planilla & { empleados: number })[]>(await correrAccion(c, "planillas.buscar", {})) ?? [];
  const aj = datosDe<AjustesNomina & { pendientes: string[] }>(await correrAccion(c, "nomina.ajustes", {}));
  const nueva = personas(c)
    ? h`<details class="tarjeta"><summary>${ico("plus", 16)} Nueva planilla</summary>
        <form method="post" action="/nomina/planillas" class="form" style="margin-top:12px">
          ${selector({ nombre: "tipo", etiqueta: "Tipo", opciones: [["quincenal", "Quincena"], ["decimo", "Décimo tercer mes"], ["liquidacion", "Liquidación (un empleado)"]], valor: "quincenal" })}
          ${campo({ nombre: "fecha", etiqueta: "Un día de la quincena", tipo: "date", valor: hoyPanama(), ayuda: "Para la quincena: cualquier día de ella. Para el décimo: el día de pago (15 de abril, agosto o diciembre). Para la liquidación: el día de salida." })}
          ${campo({ nombre: "empleado_id", etiqueta: "Empleado (solo liquidación)", placeholder: "EMP-0001" })}
          <div class="ancho acciones"><button class="btn btn-primario">${ico("calculator", 16)} Calcular</button></div>
        </form></details>`
    : "";
  const cuerpo = h`
    ${aj && aj.pendientes.length ? aviso(h`Antes de aprobar: ${aj.pendientes.join(" ")} <a href="/nomina/ajustes">Ir a las tasas</a>`, "warn") : ""}
    ${nueva}
    ${filas.length
      ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Número</th><th>Tipo</th><th>Período</th><th>Pago</th><th class="num">Empleados</th><th class="num">Neto</th><th>Estado</th></tr></thead>
          <tbody>${filas.map((p) => h`<tr>
            <td data-label="Número" class="mono"><a class="fila-enlace" href="/nomina/planillas/${p.id}">${p.numero ?? "Borrador"}</a></td>
            <td data-label="Tipo">${NOMBRE_PLANILLA[p.tipo]}</td>
            <td data-label="Período">${p.desde} → ${p.hasta}</td>
            <td data-label="Pago">${p.fecha_pago}</td>
            <td data-label="Empleados" class="num">${p.empleados}</td>
            <td data-label="Neto" class="num">${$(p.neto)}</td>
            <td data-label="Estado">${insignia(NOMBRE_ESTADO_PLANILLA[p.estado], TONO[p.estado])}</td></tr>`)}</tbody></table></div>`
      : vacio("id-card", "Aún no hay planillas", "Agregue a sus empleados y calcule la primera quincena.", h`<a class="btn btn-primario" href="/nomina/empleados">${ico("users", 16)} Empleados</a>`)}`;
  return html(c, pagina(c.get("marco"), { titulo: "Planillas", activo: "nomina", ruta: "/nomina", migas: migasNomina([{ etiqueta: "Planillas" }]), cuerpo }));
});

nomina.post("/nomina/planillas", async (c) => {
  const b = await formulario(c);
  const tipo = txt(b, "tipo") ?? "quincenal";
  const fecha = txt(b, "fecha") || undefined;
  const r = await correrAccion(c, "planillas.crear", { tipo, ...(tipo === "decimo" ? { fecha_pago: fecha } : { fecha }), ...(txt(b, "empleado_id") ? { empleado_id: txt(b, "empleado_id") } : {}) });
  const d = datosDe<Planilla>(r);
  if (d) {
    avisar(c, "Planilla calculada. Revísela y apruébela.");
    return ir(c, `/nomina/planillas/${d.id}`);
  }
  avisar(c, r.ok ? "Listo." : r.mensaje, "bad");
  return ir(c, "/nomina");
});

function filaLinea(p: Planilla, l: LineaPlanilla, editable: boolean): Html {
  const desc = l.css_empleado + l.se_empleado + l.isr + l.adelantos + l.otras_deducciones;
  return h`<tr>
    <td data-label="">${l.nombre} <span class="apagado mono" style="font-size:12px">${l.codigo}</span></td>
    <td data-label="Días" class="num">${p.tipo === "decimo" ? "—" : l.dias}</td>
    <td data-label="Bruto" class="num">${$(l.bruto)}</td>
    <td data-label="CSS + SE" class="num">${$(l.css_empleado + l.se_empleado)}</td>
    <td data-label="ISR" class="num">${$(l.isr)}</td>
    <td data-label="Otros desc." class="num">${$(l.adelantos + l.otras_deducciones)}</td>
    <td data-label="Neto" class="num"><b>${$(l.neto)}</b></td>
    <td data-label="">${editable ? h`<a class="btn btn-icono" href="/nomina/planillas/${p.id}/linea/${l.empleado_id}" aria-label="Editar la línea de ${l.nombre}">${ico("pencil", 16)}</a>` : p.estado !== "borrador" ? h`<a class="btn btn-icono" href="/nomina/planillas/${p.id}/comprobante/${l.empleado_id}" aria-label="Comprobante de ${l.nombre}">${ico("file-text", 16)}</a>` : ""}${desc < 0 ? "" : ""}</td>
  </tr>`;
}

nomina.get("/nomina/planillas/:id", async (c) => {
  const p = datosDe<Planilla & { lineas: LineaPlanilla[]; cuadre: { cuadra: boolean; problemas: string[] } }>(await correrAccion(c, "planillas.ver", { id: c.req.param("id") }));
  if (!p) return c.notFound();
  const editable = p.estado === "borrador" && personas(c);
  const boton = (accion: string, texto: string, icono: string, clase = "") => h`<form method="post" action="/nomina/planillas/${p.id}/${accion}"><button class="btn ${clase}">${ico(icono, 16)} ${texto}</button></form>`;
  const cabeza = h`<div class="ficha-cabeza">
    <div class="acciones"><span class="mono apagado">${p.numero ?? "Borrador"}</span> ${insignia(NOMBRE_ESTADO_PLANILLA[p.estado], TONO[p.estado])} <span>${NOMBRE_PLANILLA[p.tipo]} · ${p.desde} → ${p.hasta}</span></div>
    <div class="acciones">
      ${editable ? boton("recalcular", "Recalcular", "refresh-cw") : ""}
      ${editable ? boton("aprobar", "Aprobar", "check", "btn-primario") : ""}
      ${p.estado === "aprobada" && personas(c) ? boton("enviar", "Mandar comprobantes", "mail") : ""}
    </div></div>`;
  const totales = h`<section class="tarjeta"><dl class="datos">
    <div><dt>Bruto</dt><dd class="mono">${$(p.bruto)}</dd></div>
    <div><dt>Descuentos</dt><dd class="mono">${$(p.deducciones)}</dd></div>
    <div><dt>Neto a pagar</dt><dd class="mono"><b>${$(p.neto)}</b></dd></div>
    <div><dt>Cuotas del patrono</dt><dd class="mono">${$(p.patronal)}</dd></div>
    <div><dt>Décimo que se acumula</dt><dd class="mono">${$(p.provision_decimo)}</dd></div>
    <div><dt>Fecha de pago</dt><dd>${p.fecha_pagada ? `Pagada el ${p.fecha_pagada}` : p.fecha_pago}</dd></div>
    <div class="ancho"><dt>¿Cuadra?</dt><dd>${p.cuadre.cuadra ? insignia("Cuadra", "ok") : h`${insignia("No cuadra", "bad")} ${p.cuadre.problemas.join(" ")}`}</dd></div>
  </dl></section>`;
  const tabla = p.lineas.length
    ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
        <thead><tr><th>Empleado</th><th class="num">Días</th><th class="num">Bruto</th><th class="num">CSS + SE</th><th class="num">ISR</th><th class="num">Otros desc.</th><th class="num">Neto</th><th></th></tr></thead>
        <tbody>${p.lineas.map((l) => filaLinea(p, l, editable))}</tbody></table></div>`
    : vacio("users", "Sin empleados en esta planilla");
  const pagar = p.estado === "aprobada" && personas(c)
    ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("banknote", 18)} Registrar el pago</div>
        <form method="post" action="/nomina/planillas/${p.id}/pagar" class="form">
          ${selector({ nombre: "metodo", etiqueta: "Cómo se pagó", opciones: [["transferencia", "Transferencia"], ["ach", "ACH"], ["efectivo", "Efectivo"], ["cheque", "Cheque"]], valor: "transferencia" })}
          ${campo({ nombre: "fecha", etiqueta: "Fecha", tipo: "date", valor: p.fecha_pago })}
          <div class="ancho acciones"><button class="btn btn-primario">${ico("check", 16)} Pagada</button></div></form></section>
      <details class="tarjeta"><summary>${ico("ban", 16)} Anular la planilla</summary>
        <form method="post" action="/nomina/planillas/${p.id}/anular" class="form" style="margin-top:12px">
          ${campo({ nombre: "motivo", etiqueta: "¿Por qué se anula?", requerido: true, ancho: true })}
          <div class="ancho acciones"><button class="btn btn-peligro">Anular</button></div></form></details>`
    : "";
  const descartar = editable
    ? h`<details class="tarjeta"><summary>${ico("trash-2", 16)} Descartar el borrador</summary>
        <form method="post" action="/nomina/planillas/${p.id}/descartar" class="form" style="margin-top:12px"><div class="ancho acciones"><button class="btn btn-peligro">Descartar</button></div></form></details>`
    : "";
  return html(c, pagina(c.get("marco"), { titulo: `${NOMBRE_PLANILLA[p.tipo]} ${p.numero ?? ""}`.trim(), activo: "nomina", ruta: `/nomina/planillas/${p.id}`, migas: migasNomina([{ etiqueta: p.numero ?? "Borrador" }]), cuerpo: h`${cabeza}${totales}${tabla}${pagar}${descartar}` }));
});

for (const [accion, id, ok] of [["recalcular", "planillas.recalcular", "Recalculada."], ["aprobar", "planillas.aprobar", "Planilla aprobada."], ["enviar", "planillas.enviar_comprobantes", "Comprobantes enviados."], ["descartar", "planillas.descartar", "Borrador descartado."]] as const) {
  nomina.post(`/nomina/planillas/:id/${accion}`, async (c) => {
    const pid = c.req.param("id");
    const r = await correrAccion(c, id, { id: pid });
    return res(c, r, ok, accion === "descartar" && r.ok ? "/nomina" : `/nomina/planillas/${pid}`);
  });
}
nomina.post("/nomina/planillas/:id/pagar", async (c) => {
  const pid = c.req.param("id");
  const b = await formulario(c);
  return res(c, await correrAccion(c, "planillas.pagar", { id: pid, metodo: txt(b, "metodo"), ...(txt(b, "fecha") ? { fecha: txt(b, "fecha") } : {}) }), "Pago registrado.", `/nomina/planillas/${pid}`);
});
nomina.post("/nomina/planillas/:id/anular", async (c) => {
  const pid = c.req.param("id");
  const b = await formulario(c);
  return res(c, await correrAccion(c, "planillas.anular", { id: pid, motivo: txt(b, "motivo") ?? "" }), "Planilla anulada.", `/nomina/planillas/${pid}`);
});

nomina.get("/nomina/planillas/:id/linea/:emp", async (c) => {
  const p = datosDe<Planilla & { lineas: LineaPlanilla[] }>(await correrAccion(c, "planillas.ver", { id: c.req.param("id") }));
  const l = p?.lineas.find((x) => x.empleado_id === c.req.param("emp"));
  if (!p || !l) return c.notFound();
  const cuerpo = h`<form method="post" action="/nomina/planillas/${p.id}/linea/${l.empleado_id}" class="form tarjeta">
    <div class="campo ancho"><span class="apagado">Empleado</span><b>${l.nombre} · salario ${$(l.salario_mensual)} al mes</b></div>
    ${p.tipo !== "decimo" ? campo({ nombre: "dias", etiqueta: "Días trabajados", inputmode: "numeric", valor: String(l.dias), ayuda: "La quincena completa son 15 días." }) : ""}
    ${campo({ nombre: "horas_extra", etiqueta: "Horas extra ($)", inputmode: "decimal", valor: dolares(l.horas_extra) })}
    ${campo({ nombre: "bono", etiqueta: "Bono ($)", inputmode: "decimal", valor: dolares(l.bono), ayuda: "Por ejemplo, el bono por meta. Lleva motivo." })}
    ${campo({ nombre: "bono_motivo", etiqueta: "Motivo del bono", valor: l.bono_motivo })}
    ${p.tipo === "quincenal" ? campo({ nombre: "vacaciones_dias", etiqueta: "Días de vacaciones pagados", inputmode: "numeric", valor: String(l.vacaciones_dias) }) : ""}
    ${campo({ nombre: "otros_ingresos", etiqueta: "Otros ingresos con cuotas ($)", inputmode: "decimal", valor: dolares(l.otros_ingresos) })}
    ${campo({ nombre: "sin_cuotas", etiqueta: "Pagos sin cuotas ($)", inputmode: "decimal", valor: dolares(l.sin_cuotas), ayuda: "Lo que por ley no paga CSS (p. ej. la indemnización). Lleva motivo." })}
    ${campo({ nombre: "sin_cuotas_motivo", etiqueta: "Motivo", valor: l.sin_cuotas_motivo })}
    ${campo({ nombre: "otras_deducciones", etiqueta: "Otros descuentos ($)", inputmode: "decimal", valor: dolares(l.otras_deducciones) })}
    ${campo({ nombre: "otras_motivo", etiqueta: "Motivo del descuento", valor: l.otras_motivo })}
    <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar y recalcular</button><a class="btn" href="/nomina/planillas/${p.id}">Cancelar</a></div>
  </form>`;
  return html(c, pagina(c.get("marco"), { titulo: l.nombre, activo: "nomina", ruta: `/nomina/planillas/${p.id}`, migas: migasNomina([{ etiqueta: p.numero ?? "Borrador", ruta: `/nomina/planillas/${p.id}` }, { etiqueta: l.nombre }]), cuerpo }));
});

nomina.post("/nomina/planillas/:id/linea/:emp", async (c) => {
  const pid = c.req.param("id");
  const b = await formulario(c);
  const campos = ["dias", "horas_extra", "bono", "bono_motivo", "vacaciones_dias", "otros_ingresos", "sin_cuotas", "sin_cuotas_motivo", "otras_deducciones", "otras_motivo"];
  const args: Record<string, string> = {};
  for (const k of campos) {
    const v = txt(b, k);
    if (v !== undefined) args[k] = v === "" && !k.endsWith("motivo") ? "0" : v;
  }
  return res(c, await correrAccion(c, "planillas.editar_linea", { planilla_id: pid, empleado_id: c.req.param("emp"), ...args }), "Línea guardada.", `/nomina/planillas/${pid}`);
});

nomina.get("/nomina/planillas/:id/comprobante/:emp", async (c) => {
  const d = datosDe<{ texto: string }>(await correrAccion(c, "planillas.comprobante", { planilla_id: c.req.param("id"), empleado_id: c.req.param("emp") }));
  if (!d) return c.notFound();
  const cuerpo = h`<section class="tarjeta"><pre style="white-space:pre-wrap;font-family:inherit;margin:0">${d.texto}</pre></section>
    <div class="acciones"><button class="btn" onclick="print()">${ico("printer", 16)} Imprimir</button><a class="btn" href="/nomina/planillas/${c.req.param("id")}">Volver</a></div>`;
  return html(c, pagina(c.get("marco"), { titulo: "Comprobante de pago", activo: "nomina", ruta: "/nomina", migas: migasNomina([{ etiqueta: "Comprobante" }]), cuerpo }));
});

// ── Empleados ─────────────────────────────────────────────────────────────
function formEmpleado(e: Partial<Empleado>, accion: string): Html {
  return h`<form method="post" action="${accion}" class="form">
    ${campo({ nombre: "nombre", etiqueta: "Nombre completo", requerido: true, valor: e.nombre })}
    ${campo({ nombre: "cedula", etiqueta: "Cédula", valor: e.cedula })}
    ${campo({ nombre: "seguro_social", etiqueta: "Seguro social", valor: e.seguro_social })}
    ${campo({ nombre: "cargo", etiqueta: "Cargo", valor: e.cargo })}
    ${campo({ nombre: "correo", etiqueta: "Correo (para el comprobante)", tipo: "email", valor: e.correo })}
    ${campo({ nombre: "celular", etiqueta: "Celular", tipo: "tel", inputmode: "tel", valor: e.celular ?? "" })}
    ${campo({ nombre: "fecha_ingreso", etiqueta: "Fecha de ingreso", tipo: "date", requerido: true, valor: e.fecha_ingreso ?? hoyPanama() })}
    ${campo({ nombre: "salario_mensual", etiqueta: "Salario mensual ($)", requerido: true, inputmode: "decimal", valor: e.salario_mensual != null ? dolares(e.salario_mensual) : "" })}
    ${selector({ nombre: "forma_pago", etiqueta: "Forma de pago", opciones: [["transferencia", "Transferencia"], ["efectivo", "Efectivo"], ["cheque", "Cheque"]], valor: e.forma_pago ?? "transferencia" })}
    ${campo({ nombre: "cuenta_banco", etiqueta: "Cuenta de banco", valor: e.cuenta_banco })}
    <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
  </form>`;
}

const datosEmpleado = (b: Awaited<ReturnType<typeof formulario>>) => {
  const o: Record<string, string> = {};
  for (const k of ["nombre", "cedula", "seguro_social", "cargo", "correo", "celular", "fecha_ingreso", "salario_mensual", "forma_pago", "cuenta_banco"]) {
    const v = txt(b, k);
    if (v) o[k] = v;
  }
  return o;
};

nomina.get("/nomina/empleados", async (c) => {
  const filas = datosDe<Empleado[]>(await correrAccion(c, "empleados.buscar", { incluir_bajas: c.req.query("bajas") === "1" })) ?? [];
  const cuerpo = h`
    ${personas(c) ? h`<details class="tarjeta"><summary>${ico("user-plus", 16)} Nuevo empleado</summary><div style="margin-top:12px">${formEmpleado({}, "/nomina/empleados")}</div></details>` : ""}
    <div class="chips" role="group" aria-label="Filtro"><a class="chip" href="/nomina/empleados" aria-current="${c.req.query("bajas") !== "1"}">Activos</a><a class="chip" href="/nomina/empleados?bajas=1" aria-current="${c.req.query("bajas") === "1"}">Con bajas</a></div>
    ${filas.length
      ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Código</th><th>Nombre</th><th>Cargo</th><th>Ingreso</th><th class="num">Salario</th><th>Estado</th></tr></thead>
          <tbody>${filas.map((e) => h`<tr>
            <td data-label="Código" class="mono"><a class="fila-enlace" href="/nomina/empleados/${e.id}">${e.codigo}</a></td>
            <td data-label="">${e.nombre}</td><td data-label="Cargo">${e.cargo || "—"}</td><td data-label="Ingreso">${e.fecha_ingreso}</td>
            <td data-label="Salario" class="num">${$(e.salario_mensual)}</td>
            <td data-label="Estado">${e.activo ? insignia("Activo", "ok") : insignia(`Salió ${e.fecha_salida ?? ""}`, "dim")}</td></tr>`)}</tbody></table></div>`
      : vacio("users", "Sin empleados", "Agregue a las personas que están en planilla.")}`;
  return html(c, pagina(c.get("marco"), { titulo: "Empleados", activo: "nomina", ruta: "/nomina/empleados", migas: migasNomina([{ etiqueta: "Empleados" }]), cuerpo }));
});

nomina.post("/nomina/empleados", async (c) => {
  const r = await correrAccion(c, "empleados.crear", datosEmpleado(await formulario(c)));
  const d = datosDe<Empleado>(r);
  avisar(c, d ? `${d.nombre} agregado.` : r.ok ? "Listo." : r.mensaje, d ? "ok" : "bad");
  return ir(c, d ? `/nomina/empleados/${d.id}` : "/nomina/empleados");
});

nomina.get("/nomina/empleados/:id", async (c) => {
  const e = datosDe<Empleado & { saldos: { vacaciones_saldo: number; decimo_acumulado: number; adelantos_saldo: number } }>(await correrAccion(c, "empleados.ver", { id: c.req.param("id") }));
  if (!e) return c.notFound();
  const cuerpo = h`<section class="tarjeta"><dl class="datos">
      <div><dt>Código</dt><dd class="mono">${e.codigo}</dd></div>
      <div><dt>Vacaciones por tomar</dt><dd>${e.saldos.vacaciones_saldo} días</dd></div>
      <div><dt>Décimo acumulado</dt><dd class="mono">${$(e.saldos.decimo_acumulado)}</dd></div>
      <div><dt>Adelantos por descontar</dt><dd class="mono">${$(e.saldos.adelantos_saldo)}</dd></div>
    </dl></section>
    ${personas(c) ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("pencil", 18)} Datos</div>${formEmpleado(e, `/nomina/empleados/${e.id}`)}</section>` : ""}`;
  return html(c, pagina(c.get("marco"), { titulo: e.nombre, activo: "nomina", ruta: "/nomina/empleados", migas: migasNomina([{ etiqueta: "Empleados", ruta: "/nomina/empleados" }, { etiqueta: e.nombre }]), cuerpo }));
});

nomina.post("/nomina/empleados/:id", async (c) => {
  const eid = c.req.param("id");
  return res(c, await correrAccion(c, "empleados.actualizar", { id: eid, ...datosEmpleado(await formulario(c)) }), "Guardado.", `/nomina/empleados/${eid}`);
});

// ── Adelantos ─────────────────────────────────────────────────────────────
nomina.get("/nomina/adelantos", async (c) => {
  const filas = datosDe<{ id: string; numero: string; empleado: string; fecha: string; monto: number; cuota: number; saldo: number; estado: string }[]>(await correrAccion(c, "adelantos.buscar", {})) ?? [];
  const emps = datosDe<Empleado[]>(await correrAccion(c, "empleados.buscar", {})) ?? [];
  const cuerpo = h`
    ${personas(c) && emps.length
      ? h`<details class="tarjeta"><summary>${ico("plus", 16)} Nuevo adelanto o préstamo</summary>
          <form method="post" action="/nomina/adelantos" class="form" style="margin-top:12px">
            ${selector({ nombre: "empleado_id", etiqueta: "Empleado", opciones: emps.map((e): [string, string] => [e.id, e.nombre]) })}
            ${campo({ nombre: "monto", etiqueta: "Monto ($)", requerido: true, inputmode: "decimal" })}
            ${campo({ nombre: "cuota", etiqueta: "Cuota por planilla ($)", requerido: true, inputmode: "decimal" })}
            ${selector({ nombre: "metodo", etiqueta: "Salió de", opciones: [["transferencia", "Transferencia"], ["efectivo", "Efectivo"], ["yappy", "Yappy"], ["ach", "ACH"], ["cheque", "Cheque"]], valor: "transferencia" })}
            ${campo({ nombre: "motivo", etiqueta: "Motivo", ancho: true })}
            <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Registrar</button></div></form></details>`
      : ""}
    ${filas.length
      ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Número</th><th>Empleado</th><th>Fecha</th><th class="num">Monto</th><th class="num">Cuota</th><th class="num">Saldo</th><th>Estado</th></tr></thead>
          <tbody>${filas.map((a) => h`<tr><td data-label="Número" class="mono">${a.numero}</td><td data-label="">${a.empleado}</td><td data-label="Fecha">${a.fecha}</td>
            <td data-label="Monto" class="num">${$(a.monto)}</td><td data-label="Cuota" class="num">${$(a.cuota)}</td><td data-label="Saldo" class="num">${$(a.saldo ?? 0)}</td>
            <td data-label="Estado">${insignia(a.estado, a.estado === "activo" ? "info" : "dim")}</td></tr>`)}</tbody></table></div>`
      : vacio("hand-coins", "Sin adelantos", "Un adelanto se descuenta solo, cuota a cuota, en cada planilla.")}`;
  return html(c, pagina(c.get("marco"), { titulo: "Adelantos", activo: "nomina", ruta: "/nomina/adelantos", migas: migasNomina([{ etiqueta: "Adelantos" }]), cuerpo }));
});

nomina.post("/nomina/adelantos", async (c) => {
  const b = await formulario(c);
  return res(c, await correrAccion(c, "adelantos.crear", { empleado_id: txt(b, "empleado_id"), monto: txt(b, "monto"), cuota: txt(b, "cuota"), metodo: txt(b, "metodo"), ...(txt(b, "motivo") ? { motivo: txt(b, "motivo") } : {}) }), "Adelanto registrado.", "/nomina/adelantos");
});

// ── Tasas ─────────────────────────────────────────────────────────────────
nomina.get("/nomina/ajustes", async (c) => {
  const a = datosDe<AjustesNomina & { pendientes: string[] }>(await correrAccion(c, "nomina.ajustes", {}));
  if (!a) return c.notFound();
  const pct = (n: number | null) => (n == null ? "" : (n / 100).toString());
  const tasa = (k: keyof AjustesNomina & string, etiqueta: string) => campo({ nombre: k, etiqueta: `${etiqueta} (%)`, inputmode: "decimal", valor: pct(a[k] as number | null), ayuda: a.fuentes[k] ?? undefined });
  const cuerpo = h`
    ${a.pendientes.length ? aviso(a.pendientes.join(" "), "warn") : aviso(`Tasas confirmadas por ${a.confirmadas_por}.`, "ok")}
    <form method="post" action="/nomina/ajustes" class="form tarjeta">
      ${tasa("css_empleado", "CSS del empleado")}
      ${tasa("css_patrono", "CSS del patrono")}
      ${tasa("se_empleado", "Seguro educativo del empleado")}
      ${tasa("se_patrono", "Seguro educativo del patrono")}
      ${tasa("css_decimo_empleado", "CSS sobre el décimo, empleado")}
      ${tasa("css_decimo_patrono", "CSS sobre el décimo, patrono")}
      ${tasa("riesgo", "Riesgos profesionales")}
      ${campo({ nombre: "fuente_riesgo", etiqueta: "De dónde sale la tasa de riesgos", valor: a.fuentes.riesgo ?? "", ancho: true })}
      <p class="ayuda-texto ancho">ISR anual: ${a.isr_tramos.map((t) => `${t.hasta == null ? "lo demás" : `hasta ${$(t.hasta)}`} → ${t.tasa / 100} %`).join(" · ")}. ${a.fuentes.isr ?? ""}</p>
      <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
    </form>
    ${personas(c) && !a.confirmadas_por
      ? h`<form method="post" action="/nomina/ajustes/confirmar" class="tarjeta form"><div class="ancho"><label class="check"><input type="checkbox" name="ok" value="1" required> <span>Revisé estas tasas con el contador</span></label></div><div class="ancho acciones"><button class="btn btn-primario">${ico("shield-check", 16)} Confirmar las tasas</button></div></form>`
      : ""}`;
  return html(c, pagina(c.get("marco"), { titulo: "Tasas de la nómina", activo: "nomina", ruta: "/nomina/ajustes", migas: migasNomina([{ etiqueta: "Tasas" }]), cuerpo }));
});

nomina.post("/nomina/ajustes", async (c) => {
  const b = await formulario(c);
  const o: Record<string, string> = {};
  for (const k of ["css_empleado", "css_patrono", "se_empleado", "se_patrono", "css_decimo_empleado", "css_decimo_patrono", "riesgo", "fuente_riesgo"]) {
    const v = txt(b, k);
    if (v) o[k] = v;
  }
  return res(c, await correrAccion(c, "nomina.guardar_ajustes", o), "Tasas guardadas.", "/nomina/ajustes");
});

nomina.post("/nomina/ajustes/confirmar", async (c) => {
  const b = await formulario(c);
  if (!marcado(b, "ok")) {
    avisar(c, "Marque la casilla para confirmar.", "bad");
    return ir(c, "/nomina/ajustes");
  }
  return res(c, await correrAccion(c, "nomina.confirmar_tasas", {}), "Tasas confirmadas.", "/nomina/ajustes");
});
