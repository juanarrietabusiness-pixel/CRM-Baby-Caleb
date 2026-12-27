import { Hono } from "hono";
import type { App, C } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, marcado, paginaDe, txt } from "./comun";
import { h, ico } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, campo, cuando, insignia, interruptor, paginador, selector, vacio } from "../ui/componentes";
import { exigirModulo } from "../nucleo/empresa";
import { ErrorUsuario } from "../nucleo/errores";
import { formatoDinero } from "../nucleo/dinero";
import { MODOS_META } from "../web/meta";
import { decir } from "../nucleo/giro";

/** La tienda web: los pedidos que llegaron por la API, los eventos de compra a Meta y la llave. */
export const tienda = new Hono<App>();

for (const ruta of ["/web", "/web/*"]) {
  tienda.use(ruta, async (c, next) => {
    exigirModulo(c.get("marco").empresa, "web");
    await next();
  });
}

const rol = (c: C) => c.get("marco").usuario.rol;
const mandan = (c: C) => rol(c) === "gerencia" || rol(c) === "administrador";
const miran = (c: C) => ["caja", "contador", "gerencia", "administrador"].includes(rol(c));

const ESTADO_VENTA: Record<string, [string, "acento" | "ok" | "bad" | "dim"]> = { confirmada: ["Por facturar", "acento"], facturada: ["Facturada", "ok"], cancelada: ["Cancelada", "bad"] };
const ESTADO_META: Record<string, [string, "ok" | "info" | "warn" | "bad" | "dim"]> = { pendiente: ["Por mandar", "warn"], enviado: ["Mandado", "ok"], simulado: ["Simulado", "info"], error: ["Falló", "bad"], descartado: ["Descartado", "dim"] };
const NOMBRE_MODO: Record<string, string> = { apagado: "Apagado", simulado: "Simulado (sin llaves, para probar)", real: "Real (API de Conversiones)" };

interface EstadoWeb {
  tiene_llave: boolean;
  llave_pista: string;
  llave_creada_en: number | null;
  crear_entrega: boolean;
  api: string;
  meta: { modo: string; pixel_id: string; tiene_token: boolean; test_event_code: string; version: string; listo: boolean; nota: string };
}

tienda.get("/web", async (c) => {
  const texto = c.req.query("q")?.slice(0, 100) || undefined;
  const pag = paginaDe(c);
  const d = datosDe<{ total: number; filas: { externo_id: string; venta_id: string; numero: string; estado: string; cliente: string; total_texto: string; pago_metodo: string; pago_referencia: string; entrega: string | null; entrega_estado: string | null; creado_en: number }[] }>(
    await correrAccion(c, "web.pedidos", { ...(texto ? { texto } : {}), pagina: pag }),
  ) ?? { total: 0, filas: [] };
  const est = miran(c) ? datosDe<EstadoWeb>(await correrAccion(c, "web.estado", {})) : null;
  const envia = c.get("marco").empresa.modo !== "servicios";
  const cuerpo = h`${est && !est.tiene_llave ? aviso(h`La tienda todavía no tiene llave para mandar pedidos. ${mandan(c) ? h`Créela en <a href="/web/ajustes">Llave y ajustes</a>.` : "Gerencia la crea en Llave y ajustes."}`, "warn") : ""}
    <div class="barra-lista">
      <form class="buscar" method="get" action="/web" role="search">
        <input name="q" value="${texto ?? ""}" placeholder="Pedido, venta o cliente" aria-label="Buscar pedidos">
        <button class="btn btn-icono" aria-label="Buscar">${ico("search", 18)}</button>
      </form>
    </div>
    ${d.filas.length
      ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Pedido</th><th>Cliente</th><th>Llegó</th><th class="num">Total</th><th>Pago que dijo</th>${envia ? h`<th>Entrega</th>` : ""}<th>Estado</th></tr></thead>
          <tbody>${d.filas.map((p) => h`<tr>
            <td data-label="Pedido" class="mono"><a class="fila-enlace" href="/ventas/${p.venta_id}">${p.externo_id}</a> <span class="apagado" style="font-size:12px">${p.numero}</span></td>
            <td data-label="">${p.cliente}</td>
            <td data-label="Llegó">${cuando(p.creado_en)}</td>
            <td data-label="Total" class="num">${p.total_texto}</td>
            <td data-label="Pago">${p.pago_metodo || "—"}${p.pago_referencia ? h` <span class="apagado mono" style="font-size:12px">${p.pago_referencia}</span>` : ""}</td>
            ${envia ? h`<td data-label="Entrega">${p.entrega ?? "—"}</td>` : ""}
            <td data-label="Estado">${insignia(...(ESTADO_VENTA[p.estado] ?? [p.estado, "dim"]))}</td></tr>`)}</tbody></table></div>
        <p class="ayuda-texto">Un pedido web entra como venta confirmada${envia ? ": ya bajó el inventario y creó su entrega" : ""}. Lo que dice del pago es lo que dijo la tienda: Caja lo comprueba en el banco y factura.</p>`
      : vacio("globe", texto ? "Nada con ese filtro" : "Todavía no han llegado pedidos de la tienda", texto ? undefined : "Cuando la tienda mande un pedido con su llave, aparece aquí.")}
    ${paginador({ total: d.total, pagina: pag, porPagina: 50, base: texto ? `/web?q=${encodeURIComponent(texto)}` : "/web" })}`;
  return html(c, pagina(c.get("marco"), { titulo: "Tienda web", activo: "web", ruta: "/web", migas: [{ etiqueta: "Tienda web", ruta: "/web" }, { etiqueta: "Pedidos" }], cuerpo }));
});

tienda.get("/web/meta", async (c) => {
  if (!miran(c)) throw new ErrorUsuario("Su rol no ve los eventos de Meta.", "prohibido");
  const eq = c.req.query("estado") ?? "";
  const estado = eq in ESTADO_META ? eq : "";
  const pag = paginaDe(c);
  const [d, est] = await Promise.all([
    correrAccion(c, "meta.eventos", { ...(estado ? { estado } : {}), pagina: pag }).then((r) => datosDe<{ total: number; filas: { id: string; event_id: string; evento: string; origen_tipo: string; origen_id: string; estado: string; intentos: number; respuesta: string | null; creado_en: number; valor: number | null }[] }>(r)),
    correrAccion(c, "meta.estado", {}).then((r) => datosDe<EstadoWeb["meta"] & { eventos: Record<string, number> }>(r)),
  ]);
  const filas = d?.filas ?? [];
  const cuerpo = h`${est ? aviso(est.nota, est.listo ? "info" : "warn") : ""}
    ${est && ((est.eventos.pendiente ?? 0) + (est.eventos.error ?? 0)) > 0 && rol(c) !== "contador"
      ? h`<form method="post" action="/web/meta/enviar" class="acciones"><button class="btn btn-primario">${ico("send", 16)} Mandar ahora ${(est.eventos.pendiente ?? 0) + (est.eventos.error ?? 0)} pendiente(s)</button></form>`
      : ""}
    <div class="chips" role="group" aria-label="Estado">
      <a class="chip" href="/web/meta" aria-current="${!estado}">Todos</a>
      ${Object.entries(ESTADO_META).map(([k, [t]]) => h`<a class="chip" href="/web/meta?estado=${k}" aria-current="${estado === k}">${t}${est?.eventos[k] ? ` (${est.eventos[k]})` : ""}</a>`)}
    </div>
    ${filas.length
      ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Evento</th><th>Cuándo</th><th class="num">Valor</th><th>Intentos</th><th>Estado</th></tr></thead>
          <tbody>${filas.map((e) => h`<tr>
            <td data-label=""><b>${e.evento}</b> <span class="apagado mono" style="font-size:12px">${e.event_id}</span>${e.origen_tipo === "venta" ? h` · <a href="/ventas/${e.origen_id}">venta</a>` : ""}</td>
            <td data-label="Cuándo">${cuando(e.creado_en)}</td>
            <td data-label="Valor" class="num">${e.valor !== null ? formatoDinero(Math.round(e.valor * 100)) : "—"}</td>
            <td data-label="Intentos">${e.intentos}</td>
            <td data-label="Estado">${insignia(...(ESTADO_META[e.estado] ?? [e.estado, "dim"]))}${e.estado === "error" && e.respuesta ? h`<br><span class="apagado" style="font-size:12px">${e.respuesta.slice(0, 160)}</span>` : ""}</td></tr>`)}</tbody></table></div>`
      : vacio("radio-tower", "Todavía no hay eventos", "Cada venta de la tienda web deja un evento de compra (Purchase) para Meta, con los datos de la persona cifrados.")}
    ${paginador({ total: d?.total ?? 0, pagina: pag, porPagina: 50, base: estado ? `/web/meta?estado=${estado}` : "/web/meta" })}`;
  return html(c, pagina(c.get("marco"), { titulo: "Eventos a Meta", activo: "web", ruta: "/web/meta", migas: [{ etiqueta: "Tienda web", ruta: "/web" }, { etiqueta: "Eventos a Meta" }], cuerpo }));
});

tienda.post("/web/meta/enviar", async (c) => {
  const r = await correrAccion(c, "meta.enviar", {});
  const d = datosDe<{ enviados: number; simulados: number; errores: number }>(r);
  avisar(c, d ? `Mandados: ${d.enviados} · simulados: ${d.simulados}${d.errores ? ` · fallaron: ${d.errores}` : ""}.` : r.ok ? "Listo." : r.mensaje, d && !d.errores ? "ok" : "bad");
  return ir(c, "/web/meta");
});

tienda.get("/web/ajustes", async (c) => {
  if (!miran(c)) throw new ErrorUsuario("Su rol no ve los ajustes de la tienda.", "prohibido");
  const est = datosDe<EstadoWeb>(await correrAccion(c, "web.estado", {}));
  if (!est) throw new ErrorUsuario("No se pudo leer el estado de la tienda.");
  const origen = new URL(c.req.url).origin;
  const api = est.api.startsWith("http") ? est.api : `${origen}${est.api}`;
  const llave = h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("key-round", 18)} Llave de la tienda</div>
      <p>${est.tiene_llave ? h`Hay una llave (${est.llave_pista}), creada ${cuando(est.llave_creada_en)}.` : "La tienda todavía no tiene llave: no puede mandar pedidos."}</p>
      ${mandan(c)
        ? h`<div class="acciones">
            <form method="post" action="/web/llave"><button class="btn btn-primario">${ico("key-round", 16)} ${est.tiene_llave ? "Cambiar la llave" : "Crear la llave"}</button></form>
            ${est.tiene_llave ? h`<form method="post" action="/web/llave/quitar"><button class="btn btn-peligro">Quitar la llave</button></form>` : ""}
          </div>
          <p class="ayuda-texto">La llave se muestra una sola vez. Va en el servidor de la tienda (nunca en el código que corre en el navegador). Al cambiarla, la anterior deja de servir.</p>`
        : ""}
    </section>`;
  const opciones = mandan(c) && c.get("marco").empresa.modo !== "servicios"
    ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("settings", 18)} Pedidos</div>
        <form method="post" action="/web/ajustes" class="form">
          <div class="ancho">${interruptor({ nombre: "crear_entrega", marcado: est.crear_entrega, etiqueta: "Crear la entrega sola cuando el pedido trae dirección" })}</div>
          <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
        </form></section>`
    : "";
  const m = est.meta;
  const meta = h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("radio-tower", 18)} Meta (API de Conversiones)</div>
    ${aviso(m.nota, m.listo ? "info" : "warn")}
    ${mandan(c)
      ? h`<form method="post" action="/web/meta" class="form" data-hx-boost="false">
          ${selector({ nombre: "modo", etiqueta: "Modo", opciones: MODOS_META.map((x) => [x, NOMBRE_MODO[x] ?? x]), valor: m.modo })}
          ${campo({ nombre: "pixel_id", etiqueta: "ID del píxel (conjunto de datos)", valor: m.pixel_id, inputmode: "numeric", placeholder: "Solo números" })}
          ${campo({ nombre: "token", etiqueta: m.tiene_token ? "Token (hay uno guardado; escriba otro para cambiarlo)" : "Token de acceso de la API de Conversiones", tipo: "password", autocomplete: "off", ancho: true, ayuda: "Lo genera en el Administrador de eventos de Meta › Configuración. Se guarda cifrado y no se vuelve a mostrar." })}
          ${campo({ nombre: "test_event_code", etiqueta: "Código de prueba (opcional)", valor: m.test_event_code, placeholder: "TEST12345", ayuda: "Con él, los eventos salen en «Probar eventos» y no cuentan para los anuncios. Bórrelo al terminar de probar." })}
          ${m.tiene_token ? h`<div class="campo" style="align-self:end"><label class="check"><input type="checkbox" name="quitar_token" value="1"> <span>Borrar el token guardado</span></label></div>` : ""}
          <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
        </form>`
      : h`<dl class="datos"><div><dt>Modo</dt><dd>${NOMBRE_MODO[m.modo] ?? m.modo}</dd></div><div><dt>Píxel</dt><dd>${m.pixel_id || "—"}</dd></div><div><dt>Token</dt><dd>${m.tiene_token ? "Guardado" : "Falta"}</dd></div></dl>`}
  </section>`;
  const docs = h`<details class="tarjeta"><summary>${ico("code", 16)} Cómo conecta la tienda (para quien programa la tienda)</summary>
    <div style="margin-top:12px">
      <p>Dirección de la API: <code class="mono">${api}</code></p>
      <ul class="lista-simple">
        <li><code class="mono">GET ${api}/catalogo</code> — ${decir(c.get("marco").empresa.modo, "productos y servicios")} con precio con ITBMS y <code>disponible</code> (sí/no). Sin llave. Nunca dice el costo ni cuántos quedan.</li>
        <li><code class="mono">GET ${api}/zonas</code> — zonas de envío con su tarifa. Sin llave.</li>
        <li><code class="mono">POST ${api}/pedidos</code> — con <code>Authorization: Bearer jweb_…</code>. Cuerpo JSON: <code>externo_id</code> (el número de su pedido, único), <code>cliente</code> {nombre, celular, correo, direccion, referencia}, <code>lineas</code> [{codigo o articulo_id, cantidad}], <code>zona</code>, <code>pago</code> {metodo, referencia}, <code>meta</code> {fbp, fbc, client_user_agent, client_ip_address, event_source_url}. Los precios los pone el sistema, no la tienda. Responde 201 (nuevo) o 200 (ya había llegado: no se duplica)${c.get("marco").empresa.modo === "servicios" ? "" : ", 409 si no alcanza el inventario (no queda nada a medias)"}.</li>
        <li><code class="mono">GET ${api}/pedidos/{externo_id}</code> — con la llave: el estado del pedido y de su entrega.</li>
      </ul>
      <p class="ayuda-texto">El evento de compra a Meta usa <code>pedido-{externo_id}</code> como event_id: si la tienda también manda el Purchase desde el píxel del navegador con ese mismo event_id, Meta no lo cuenta dos veces.</p>
    </div></details>`;
  return html(c, pagina(c.get("marco"), { titulo: "Llave y ajustes de la tienda", activo: "web", ruta: "/web/ajustes", migas: [{ etiqueta: "Tienda web", ruta: "/web" }, { etiqueta: "Llave y ajustes" }], cuerpo: h`${llave}${opciones}${meta}${docs}` }));
});

tienda.post("/web/llave", async (c) => {
  const r = await correrAccion(c, "web.generar_llave", {});
  const d = datosDe<{ llave: string; aviso: string }>(r);
  if (!d) {
    avisar(c, r.ok ? "Listo." : r.mensaje, "bad");
    return ir(c, "/web/ajustes");
  }
  // La llave se muestra en ESTA respuesta y en ninguna otra: no va en el aviso (cookie) ni en la URL.
  c.header("Cache-Control", "no-store");
  const cuerpo = h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("key-round", 18)} Su llave nueva</div>
      ${aviso(d.aviso, "warn")}
      <div class="campo ancho"><label for="llave">Llave</label><input id="llave" class="mono" value="${d.llave}" readonly></div>
      <div class="acciones"><a class="btn btn-primario" href="/web/ajustes">Ya la copié</a></div>
    </section>`;
  return html(c, pagina(c.get("marco"), { titulo: "Llave de la tienda", activo: "web", ruta: "/web/ajustes", migas: [{ etiqueta: "Tienda web", ruta: "/web" }, { etiqueta: "Llave nueva" }], cuerpo }));
});

tienda.post("/web/llave/quitar", async (c) => {
  const r = await correrAccion(c, "web.quitar_llave", {});
  avisar(c, r.ok ? "Llave quitada: la tienda ya no puede mandar pedidos." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/web/ajustes");
});

tienda.post("/web/ajustes", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "web.ajustes", { crear_entrega: marcado(b, "crear_entrega") });
  avisar(c, r.ok ? "Guardado." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/web/ajustes");
});

tienda.post("/web/meta", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "meta.configurar", {
    modo: txt(b, "modo") ?? "apagado",
    pixel_id: txt(b, "pixel_id") ?? "",
    ...(txt(b, "token") ? { token: txt(b, "token") } : {}),
    ...(marcado(b, "quitar_token") ? { quitar_token: true } : {}),
    test_event_code: txt(b, "test_event_code") ?? "",
  });
  avisar(c, r.ok ? "Meta guardado." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/web/ajustes");
});
