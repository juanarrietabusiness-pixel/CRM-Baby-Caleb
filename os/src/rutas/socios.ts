import { Hono } from "hono";
import type { App, C } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, txt } from "./comun";
import { h, ico } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, campo, cuando, insignia, vacio } from "../ui/componentes";
import { dolares } from "../ui/documentos";
import { exigirModulo } from "../nucleo/empresa";
import { formatoDinero } from "../nucleo/dinero";
import type { AjustesSocios, Ticket } from "../acciones/socios";
import type { EntradaSoporte } from "../plataforma/agencia";
import { selector } from "../ui/componentes";

/** Socios con puntos y el programa de vendedores; y Soporte (pedidos de ayuda), que es de todos. */
export const socios = new Hono<App>();

for (const ruta of ["/socios", "/socios/*"]) {
  socios.use(ruta, async (c, next) => {
    exigirModulo(c.get("marco").empresa, "socios");
    await next();
  });
}

const rol = (c: C) => c.get("marco").usuario.rol;
const mandan = (c: C) => ["gerencia", "administrador"].includes(rol(c));
const hacen = (c: C) => ["caja", "gerencia", "administrador"].includes(rol(c));
const responder = (c: C, r: Awaited<ReturnType<typeof correrAccion>>, ok: string, volver: string) => {
  if (r.ok && "porConfirmar" in r) avisar(c, `Quedó por confirmar: ${r.porConfirmar.resumen}`);
  else avisar(c, r.ok ? ok : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, volver);
};

socios.get("/socios", async (c) => {
  const q = c.req.query("q")?.slice(0, 80) || undefined;
  const filas = datosDe<{ socios: { id: string; nombre: string; celular: string | null; saldo: number; ganados: number; canjeados: number }[] }>(await correrAccion(c, "socios.buscar", q ? { q } : {}))?.socios ?? [];
  const aj = datosDe<AjustesSocios & { pendientes: string[] }>(await correrAccion(c, "socios.ajustes", {}));
  const cuerpo = h`
    ${aj && aj.pendientes.length ? aviso(h`El programa está PENDIENTE: ${aj.pendientes.join(" ")} ${mandan(c) ? h`<a href="/socios/ajustes">Decidirlo</a>` : ""}`, "warn") : ""}
    <div class="barra-lista">
      <form class="buscar" method="get" action="/socios" role="search"><input name="q" value="${q ?? ""}" placeholder="Nombre o celular" aria-label="Buscar socios"><button class="btn btn-icono" aria-label="Buscar">${ico("search", 18)}</button></form>
    </div>
    ${filas.length
      ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Socio</th><th class="num">Ganados</th><th class="num">Canjeados</th><th class="num">Saldo</th>${aj?.valor_punto ? h`<th class="num">Vale</th>` : ""}</tr></thead>
          <tbody>${filas.map((s) => h`<tr><td data-label=""><a class="fila-enlace" href="/socios/${s.id}">${s.nombre}</a></td>
            <td data-label="Ganados" class="num">${s.ganados}</td><td data-label="Canjeados" class="num">${s.canjeados}</td><td data-label="Saldo" class="num"><b>${s.saldo}</b></td>
            ${aj?.valor_punto ? h`<td data-label="Vale" class="num">${formatoDinero(s.saldo * aj.valor_punto)}</td>` : ""}</tr>`)}</tbody></table></div>`
      : vacio("award", "Nadie tiene puntos todavía", "Los puntos se dan solos cuando una factura queda cobrada del todo.")}`;
  return html(c, pagina(c.get("marco"), { titulo: "Socios", activo: "socios", ruta: "/socios", migas: [{ etiqueta: "Socios", ruta: "/socios" }, { etiqueta: "Todos" }], cuerpo }));
});

socios.get("/socios/ajustes", async (c) => {
  const a = datosDe<AjustesSocios & { pendientes: string[] }>(await correrAccion(c, "socios.ajustes", {}));
  if (!a) return c.notFound();
  const cuerpo = h`
    ${a.pendientes.length ? aviso(`Mientras falte esto no se reparte ningún punto: ${a.pendientes.join(" ")}`, "warn") : aviso("El programa está andando: los puntos se reparten cada noche.", "ok")}
    <form method="post" action="/socios/ajustes" class="form tarjeta">
      ${campo({ nombre: "puntos_por_dolar", etiqueta: "Puntos por cada dólar cobrado", inputmode: "numeric", valor: a.puntos_por_dolar != null ? String(a.puntos_por_dolar) : "" })}
      ${campo({ nombre: "valor_punto", etiqueta: "Lo que vale un punto al canjearlo ($)", inputmode: "decimal", valor: a.valor_punto != null ? dolares(a.valor_punto) : "" })}
      ${campo({ nombre: "referido_por_dolar", etiqueta: "Puntos para quien refiere, por dólar", inputmode: "numeric", valor: a.referido_por_dolar != null ? String(a.referido_por_dolar) : "", ayuda: "El programa de vendedores: quien trae una venta gana puntos cuando se cobra. Vacío = sin programa." })}
      ${campo({ nombre: "etiqueta", etiqueta: "Solo para contactos con la etiqueta", valor: a.etiqueta ?? "", ayuda: "Vacío = todos los clientes ganan puntos." })}
      <div class="ancho acciones">${mandan(c) ? h`<button class="btn btn-primario">${ico("save", 16)} Guardar</button>` : ""}</div>
    </form>`;
  return html(c, pagina(c.get("marco"), { titulo: "Programa de puntos", activo: "socios", ruta: "/socios/ajustes", migas: [{ etiqueta: "Socios", ruta: "/socios" }, { etiqueta: "Programa" }], cuerpo }));
});

socios.post("/socios/ajustes", async (c) => {
  const b = await formulario(c);
  const o: Record<string, string> = {};
  for (const k of ["puntos_por_dolar", "valor_punto", "referido_por_dolar", "etiqueta"]) o[k] = txt(b, k) ?? "";
  for (const k of ["puntos_por_dolar", "valor_punto", "referido_por_dolar"]) if (o[k] === "") o[k] = "0";
  return responder(c, await correrAccion(c, "socios.guardar_ajustes", o), "Programa guardado.", "/socios/ajustes");
});

socios.get("/socios/:id", async (c) => {
  const d = datosDe<{ contacto: { id: string; nombre: string }; saldo: number; valor: number | null; movimientos: { puntos: number; tipo: string; motivo: string; creado_en: number }[] }>(await correrAccion(c, "socios.saldo", { contacto_id: c.req.param("id") }));
  if (!d) return c.notFound();
  const cuerpo = h`<section class="tarjeta"><dl class="datos">
      <div><dt>Contacto</dt><dd><a href="/contactos/${d.contacto.id}">${d.contacto.nombre}</a></dd></div>
      <div><dt>Saldo</dt><dd><b>${d.saldo}</b> puntos${d.valor != null ? ` · ${formatoDinero(d.valor)}` : ""}</dd></div>
    </dl></section>
    ${hacen(c) && d.saldo > 0
      ? h`<details class="tarjeta"><summary>${ico("gift", 16)} Canjear</summary><form method="post" action="/socios/${d.contacto.id}/canjear" class="form" style="margin-top:12px">
          ${campo({ nombre: "puntos", etiqueta: "Puntos", inputmode: "numeric", requerido: true })}
          ${campo({ nombre: "motivo", etiqueta: "Por qué", requerido: true })}
          <div class="ancho acciones"><button class="btn btn-primario">Canjear</button></div></form></details>`
      : ""}
    ${mandan(c)
      ? h`<details class="tarjeta"><summary>${ico("pencil", 16)} Ajustar a mano</summary><form method="post" action="/socios/${d.contacto.id}/ajustar" class="form" style="margin-top:12px">
          ${campo({ nombre: "puntos", etiqueta: "Puntos (negativo para restar)", inputmode: "numeric", requerido: true })}
          ${campo({ nombre: "motivo", etiqueta: "Por qué", requerido: true })}
          <div class="ancho acciones"><button class="btn">Ajustar</button></div></form></details>`
      : ""}
    ${d.movimientos.length
      ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse"><thead><tr><th>Cuándo</th><th>Tipo</th><th>Motivo</th><th class="num">Puntos</th></tr></thead>
          <tbody>${d.movimientos.map((m) => h`<tr><td data-label="Cuándo">${cuando(m.creado_en)}</td><td data-label="Tipo">${m.tipo}</td><td data-label="Motivo">${m.motivo}</td><td data-label="Puntos" class="num">${m.puntos > 0 ? "+" : ""}${m.puntos}</td></tr>`)}</tbody></table></div>`
      : vacio("award", "Sin movimientos")}`;
  return html(c, pagina(c.get("marco"), { titulo: d.contacto.nombre, activo: "socios", ruta: "/socios", migas: [{ etiqueta: "Socios", ruta: "/socios" }, { etiqueta: d.contacto.nombre }], cuerpo }));
});

for (const accion of ["canjear", "ajustar"] as const) {
  socios.post(`/socios/:id/${accion}`, async (c) => {
    const cid = c.req.param("id");
    const b = await formulario(c);
    return responder(c, await correrAccion(c, `socios.${accion}`, { contacto_id: cid, puntos: txt(b, "puntos") ?? "", motivo: txt(b, "motivo") ?? "" }), "Listo.", `/socios/${cid}`);
  });
}

// ── Soporte ───────────────────────────────────────────────────────────────
const TONO_TICKET: Record<Ticket["estado"], "warn" | "info" | "dim"> = { abierto: "warn", respondido: "info", cerrado: "dim" };

socios.get("/soporte", async (c) => {
  const filas = datosDe<{ tickets: Ticket[] }>(await correrAccion(c, "soporte.buscar", {}))?.tickets ?? [];
  const alquilado = !c.get("marco").plataforma;
  const esAdmin = rol(c) === "administrador";
  const entradas = alquilado && mandan(c) ? datosDe<{ entradas: EntradaSoporte[] }>(await correrAccion(c, "soporte.entradas", {}))?.entradas ?? [] : [];
  const plan = alquilado && mandan(c) ? datosDe<{ plan: string | null; modulos?: string[] | "todos"; personas: number; personas_tope?: number | null; ia_incluida?: boolean; ia_usa_su_llave?: boolean; ia_usado_texto?: string; ia_tope_texto?: string; ia_agotada?: boolean }>(await correrAccion(c, "plan.ver", {})) : null;
  const pedida = entradas.find((x) => x.estado === "pedida"), vigente = entradas.find((x) => x.vigente);
  const horas = selector({ nombre: "horas", etiqueta: "Por cuánto tiempo", opciones: [["1", "1 hora"], ["4", "4 horas"], ["24", "1 día"], ["72", "3 días"]], valor: "4" });
  const ESTADO_ENTRADA = (x: EntradaSoporte): [string, "ok" | "warn" | "dim" | "bad"] => x.vigente ? ["Puede entrar", "ok"] : x.estado === "pedida" ? ["Espera su respuesta", "warn"] : x.estado === "negada" ? ["No se permitió", "dim"] : x.estado === "terminada" ? ["Terminada", "dim"] : ["Venció", "dim"];
  const bloqueEntrada = !alquilado || !mandan(c) ? "" : h`<section class="tarjeta" id="entrada" aria-labelledby="t-entrada">
      <div class="tarjeta-titulo" id="t-entrada">${ico("lock", 18)} Que Soporte entre a ayudarle</div>
      <p class="ayuda-texto">Soporte solo entra si usted lo permite, por el tiempo que diga. No puede tocar sus usuarios, contraseñas ni llaves; lo delicado que pida le queda a usted por confirmar, y todo lo que haga sale en la Bitácora a nombre de «Soporte».</p>
      ${pedida ? h`<div class="aviso aviso-warn" role="status">${ico("life-buoy", 18)}<span><b>${pedida.pedida_por || "Soporte"} pide entrar:</b> ${pedida.motivo}</span></div>
          ${esAdmin ? h`<form method="post" action="/soporte/entrada/permitir" class="form"><input type="hidden" name="id" value="${pedida.id}">${horas}
            <div class="ancho acciones"><button class="btn btn-primario">${ico("circle-check", 16)} Permitir</button><button class="btn" formaction="/soporte/entrada/negar">No permitir</button></div></form>` : h`<p class="ayuda-texto">Lo responde un administrador.</p>`}`
        : vigente ? h`<div class="aviso aviso-ok" role="status">${ico("circle-check", 18)}<span>Soporte puede entrar hasta <b>${cuando(vigente.vence_en)}</b>.${vigente.veces ? ` Ha entrado ${vigente.veces === 1 ? "una vez" : `${vigente.veces} veces`}.` : " Todavía no ha entrado."}</span></div>
          <form method="post" action="/soporte/entrada/terminar" class="acciones"><button class="btn btn-peligro" data-confirmar="¿Sacar a Soporte ahora? Se le cierra la sesión al instante.">${ico("x", 16)} Sacar a Soporte ahora</button></form>`
        : esAdmin ? h`<details><summary style="cursor:pointer;min-height:44px;display:flex;align-items:center;gap:8px">${ico("plus", 16)} Dejar entrar a Soporte</summary>
          <form method="post" action="/soporte/entrada/permitir" class="form">${horas}<div class="ancho acciones"><button class="btn btn-primario">${ico("circle-check", 16)} Permitir</button></div></form></details>` : ""}
      ${entradas.length ? h`<details><summary class="ayuda-texto" style="cursor:pointer;min-height:44px;display:flex;align-items:center;gap:6px">Las veces que se ha pedido (${entradas.length})</summary>
        <ul style="list-style:none;padding:0;display:grid;gap:6px">${entradas.map((x) => { const [t, tono] = ESTADO_ENTRADA(x); return h`<li class="ficha-mini">${insignia(t, tono)} <span>${x.motivo}</span> <span class="apagado" style="font-size:12px">${cuando(x.pedida_en)}${x.resuelta_por ? ` · respondió ${x.resuelta_por}` : ""}${x.veces ? ` · entró ${x.veces === 1 ? "una vez" : `${x.veces} veces`}` : ""}</span></li>`; })}</ul></details>` : ""}
    </section>`;
  const bloquePlan = plan?.plan ? h`<section class="tarjeta" aria-labelledby="t-plan"><div class="tarjeta-titulo" id="t-plan">${ico("hand-coins", 18)} Su plan: ${plan.plan}</div>
      <dl class="datos">
        <div><dt>Personas</dt><dd>${plan.personas}${plan.personas_tope ? ` de ${plan.personas_tope}` : " (sin tope)"}</dd></div>
        <div><dt>Módulos</dt><dd>${plan.modulos === "todos" || !plan.modulos ? "Todos" : `${plan.modulos.length} incluidos`}</dd></div>
        <div><dt>IA incluida</dt><dd>${plan.ia_incluida ? (plan.ia_usa_su_llave ? "Sí, pero usa su propia llave" : h`${plan.ia_usado_texto} de ${plan.ia_tope_texto} este mes${plan.ia_agotada ? h` ${insignia("Se acabó", "bad")}` : ""}`) : "No"}</dd></div>
      </dl></section>` : "";
  const cuerpo = h`
    ${bloqueEntrada}${bloquePlan}
    ${c.get("marco").plataforma ? "" : h`<p class="ayuda-texto">Le llega a quien le alquila el sistema. No escriba contraseñas ni datos de sus clientes.</p>`}
    <form method="post" action="/soporte" class="form tarjeta">
      ${campo({ nombre: "asunto", etiqueta: "¿Qué necesita?", requerido: true, ancho: true })}
      ${campo({ nombre: "detalle", etiqueta: "Cuéntenos qué pasó", tipo: "textarea", ancho: true })}
      ${campo({ nombre: "pantalla", etiqueta: "¿En qué pantalla?", ancho: true, valor: c.req.query("desde") ?? "" })}
      <div class="ancho acciones"><button class="btn btn-primario">${ico("life-buoy", 16)} Pedir ayuda</button><a class="btn" href="/guia">${ico("book-open", 16)} Ver la Guía</a></div>
    </form>
    ${filas.length
      ? h`<ul style="list-style:none;padding:0;display:grid;gap:8px">${filas.map((t) => h`<li class="tarjeta" style="margin:0">
          <div class="acciones"><span class="mono apagado">${t.numero}</span> ${insignia(t.estado, TONO_TICKET[t.estado])} <b>${t.asunto}</b> <span class="apagado" style="font-size:12px">${t.quien} · ${cuando(t.creado_en)}</span></div>
          ${t.detalle ? h`<p style="white-space:pre-wrap">${t.detalle}</p>` : ""}
          ${t.respuesta ? h`<p style="white-space:pre-wrap"><b>Respuesta:</b> ${t.respuesta}</p>` : ""}
          ${mandan(c) && t.estado !== "cerrado"
            ? h`<form method="post" action="/soporte/${t.id}" class="form">${campo({ nombre: "respuesta", etiqueta: "Responder", ancho: true, requerido: true })}
                <label class="check"><input type="checkbox" name="cerrar" value="1"> <span>Cerrar</span></label>
                <div class="ancho acciones"><button class="btn">Responder</button></div></form>`
            : ""}</li>`)}</ul>`
      : vacio("life-buoy", "Sin pedidos de ayuda")}`;
  return html(c, pagina(c.get("marco"), { titulo: "Soporte", activo: "ajustes", ruta: "/soporte", migas: [{ etiqueta: "Ajustes", ruta: "/ajustes" }, { etiqueta: "Soporte" }], cuerpo }));
});

socios.post("/soporte", async (c) => {
  const b = await formulario(c);
  return responder(c, await correrAccion(c, "soporte.crear", { asunto: txt(b, "asunto") ?? "", ...(txt(b, "detalle") ? { detalle: txt(b, "detalle") } : {}), ...(txt(b, "pantalla") ? { pantalla: txt(b, "pantalla") } : {}) }), "Pedido enviado: le avisamos cuando lo respondan.", "/soporte");
});

socios.post("/soporte/entrada/permitir", async (c) => {
  const b = await formulario(c);
  return responder(c, await correrAccion(c, "soporte.permitir_entrada", { ...(txt(b, "id") ? { id: txt(b, "id") } : {}), horas: Number(txt(b, "horas") ?? 4) }), "Listo: Soporte ya puede entrar. Puede sacarlo cuando quiera.", "/soporte#entrada");
});
socios.post("/soporte/entrada/negar", async (c) => responder(c, await correrAccion(c, "soporte.negar_entrada", { id: txt(await formulario(c), "id") ?? "" }), "No se permitió la entrada.", "/soporte#entrada"));
socios.post("/soporte/entrada/terminar", async (c) => responder(c, await correrAccion(c, "soporte.terminar_entrada", {}), "Soporte quedó afuera.", "/soporte#entrada"));

socios.post("/soporte/:id", async (c) => {
  const b = await formulario(c);
  return responder(c, await correrAccion(c, "soporte.responder", { ticket_id: c.req.param("id"), respuesta: txt(b, "respuesta") ?? "", cerrar: txt(b, "cerrar") === "1" }), "Respondido.", "/soporte");
});
