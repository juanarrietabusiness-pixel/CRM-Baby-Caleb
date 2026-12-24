import { Hono } from "hono";
import type { App, C } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, txt } from "./comun";
import { h, ico, raw, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, cuando, insignia, vacio } from "../ui/componentes";
import { ErrorUsuario } from "../nucleo/errores";
import type { ClienteSistema, EstadoCanal } from "../acciones/plataforma";

/** «Mis clientes del sistema»: solo en la empresa que lo alquila, y solo el estado de cada negocio. */
export const plataforma = new Hono<App>();

for (const ruta of ["/mis-clientes", "/mis-clientes/*"]) {
  plataforma.use(ruta, async (c, next) => {
    const m = c.get("marco");
    if (!m.plataforma) return c.notFound();
    if (m.usuario.rol !== "administrador") throw new ErrorUsuario("Su rol no permite ver esta pantalla.", "prohibido");
    await next();
  });
}

const WHATSAPP: Record<EstadoCanal, [string, "ok" | "bad" | "warn" | "dim"]> = {
  conectado: ["Conectado", "ok"],
  caido: ["Se cayó", "bad"],
  apagado: ["Apagado", "warn"],
  sin_conectar: ["Sin conectar", "dim"],
};

const entro = (x: ClienteSistema) => (x.dias_sin_entrar === null ? "Nunca" : x.dias_sin_entrar === 0 ? "Hoy" : x.dias_sin_entrar === 1 ? "Ayer" : `Hace ${x.dias_sin_entrar} días`);

function tarjeta(x: ClienteSistema, contactos: { id: string; nombre: string }[]): Html {
  const [wa, tono] = WHATSAPP[x.whatsapp];
  const dato = (t: string, v: Html | string) => h`<div><dt>${t}</dt><dd>${v}</dd></div>`;
  return h`<article class="tarjeta negocio ${x.avisos.length ? "atender" : ""}">
    <div class="negocio-cabeza"><h2>${x.nombre}</h2>${x.propia && x.contesta ? insignia("De prueba", "dim") : !x.contesta ? insignia("No contesta", "bad") : !x.instalada ? insignia("Sin instalar", "warn") : x.avisos.length ? insignia("Atender", "warn") : insignia("Todo bien", "ok")}</div>
    ${x.avisos.length ? h`<ul class="negocio-avisos">${x.avisos.map((a) => h`<li>${ico("triangle-alert", 14)} ${a}</li>`)}</ul>` : ""}
    <dl class="datos">
      ${dato("Entró", entro(x))}
      ${dato("WhatsApp", insignia(wa, tono))}
      ${dato("Respaldo", x.respaldo_en ? h`${cuando(x.respaldo_en)}${x.respaldo_bien ? "" : h` ${insignia("Falló", "bad")}`}` : "—")}
      ${dato("Le debe", x.cobro ? (x.cobro.debe ? h`<b class="${x.cobro.vencido ? "rojo" : ""}">${x.cobro.debe_texto}</b>` : "Nada") : "—")}
    </dl>
    <div class="acciones">
      ${x.cobro ? h`<a class="btn" href="/facturas/nueva?contacto=${x.cobro.contacto_id}">${ico("plus", 16)} Facturarle</a><a class="btn" href="/contactos/${x.cobro.contacto_id}">Ver ${x.cobro.cliente}</a>` : ""}
      ${x.direccion ? h`<a class="btn" href="${x.direccion}" target="_blank" rel="noopener" hx-boost="false">${ico("external-link", 16)} Su página de entrada</a>` : ""}
    </div>
    <details><summary class="ayuda-texto" style="cursor:pointer;min-height:44px;display:flex;align-items:center">${x.cobro ? "Cambiar a quién le cobra" : "Decir a quién le cobra"}</summary>
      <form method="post" action="/mis-clientes/${x.slug}/cobro" class="acciones">
        <select name="contacto_id" aria-label="Contacto que paga ${x.nombre}"><option value="">Nadie todavía</option>${contactos.map((k) => h`<option value="${k.id}" ${x.cobro?.contacto_id === k.id ? raw("selected") : ""}>${k.nombre}</option>`)}</select>
        <button class="btn btn-primario">Guardar</button></form></details>
  </article>`;
}

plataforma.get("/mis-clientes", async (c: C) => {
  const r = await correrAccion(c, "plataforma.clientes", {});
  const d = datosDe<{ total: number; por_atender: number; clientes: ClienteSistema[] }>(r);
  const contactos = datosDe<{ filas: { id: string; nombre: string }[] }>(await correrAccion(c, "contactos.buscar", { filtro: "clientes", por_pagina: 100 }))?.filas ?? [];
  const activos = d?.clientes.filter((x) => !x.propia && x.dias_sin_entrar !== null && x.dias_sin_entrar < 7).length ?? 0;
  const cuerpo = d
    ? h`<div class="contadores tres">
        <div class="contador"><span class="que">${ico("building-2", 16)} Negocios</span><span class="num">${d.total}</span></div>
        <div class="contador"><span class="que">${ico("circle-check", 16)} Entraron esta semana</span><span class="num">${activos}</span></div>
        <div class="contador"><span class="que">${ico("triangle-alert", 16)} Por atender</span><span class="num">${d.por_atender}</span></div>
      </div>
      ${d.clientes.length ? h`<div class="negocios">${d.clientes.map((x) => tarjeta(x, contactos))}</div>` : vacio("building-2", "Todavía no hay negocios", "Cuando agregue el primero, sale aquí.")}
      <section class="tarjeta"><div class="tarjeta-titulo">${ico("plus", 18)} Agregar un negocio</div>
        <p class="ayuda-texto">Cada negocio nace vacío, con su propia base y su propio enlace para crear su cuenta. Se agrega desde GitHub, con el botón «Run workflow», o pidiéndoselo a Claude.</p>
        <div class="acciones" style="margin-top:10px"><a class="btn" href="https://github.com/juanarrietabusiness-pixel/CRM-Baby-Caleb/actions/workflows/os-nueva-empresa.yml" target="_blank" rel="noopener" hx-boost="false">${ico("external-link", 16)} Abrir «Nueva empresa»</a></div></section>
      <p class="ayuda-texto">${ico("lock", 14)} Aquí solo se ve el estado. Los clientes, los mensajes y el dinero de cada negocio son de cada negocio.</p>`
    : aviso(r.ok ? "" : r.mensaje, "bad");
  return html(c, pagina(c.get("marco"), { titulo: "Mis clientes del sistema", activo: "plataforma", ruta: "/mis-clientes", migas: [{ etiqueta: "Inicio", ruta: "/" }, { etiqueta: "Mis clientes del sistema" }], cuerpo }));
});

plataforma.post("/mis-clientes/:slug/cobro", async (c) => {
  const contacto = txt(await formulario(c), "contacto_id");
  const r = await correrAccion(c, "plataforma.a_quien_cobrar", { slug: c.req.param("slug"), ...(contacto ? { contacto_id: contacto } : {}) });
  avisar(c, r.ok ? "Guardado." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/mis-clientes");
});
