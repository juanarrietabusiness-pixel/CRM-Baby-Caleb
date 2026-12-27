import { Hono } from "hono";
import type { App, C } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, marcado, txt } from "./comun";
import { h, ico, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, campo, cuando, insignia, selector, vacio } from "../ui/componentes";
import { exigirModulo } from "../nucleo/empresa";
import { formatoDinero } from "../nucleo/dinero";
import { todos } from "../nucleo/db";
import { NOMBRE_ESTADO_CAMPANA, type Campana } from "../acciones/marketing";

/** Marketing: el tablero, las campañas (WhatsApp y correo) y la configuración del correo. */
export const marketing = new Hono<App>();

for (const ruta of ["/marketing", "/marketing/*"]) {
  marketing.use(ruta, async (c, next) => {
    // El correo es de Ajustes (lo usan también los comprobantes de nómina): se ve aunque Marketing esté apagado.
    if (!c.req.path.startsWith("/marketing/correo")) exigirModulo(c.get("marco").empresa, "marketing");
    await next();
  });
}

const rol = (c: C) => c.get("marco").usuario.rol;
const hacen = (c: C) => ["gerencia", "administrador"].includes(rol(c));
const TONO: Record<Campana["estado"], "warn" | "info" | "ok" | "dim"> = { borrador: "warn", enviando: "info", terminada: "ok", cancelada: "dim" };
const migas = (x: { etiqueta: string; ruta?: string }[]) => [{ etiqueta: "Marketing", ruta: "/marketing" }, ...x];
const responder = (c: C, r: Awaited<ReturnType<typeof correrAccion>>, ok: string, volver: string) => {
  if (r.ok && "porConfirmar" in r) avisar(c, `Quedó por confirmar: ${r.porConfirmar.resumen}`);
  else avisar(c, r.ok ? ok : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, volver);
};

marketing.get("/marketing", async (c) => {
  const d = datosDe<{
    lo_que_se_mueve: { id: string; nombre: string; cantidad: number; total: number }[];
    sin_foto: { id: string; codigo: string | null; nombre: string }[];
    contactos_con_permiso: number;
    contactos: number;
    campanas: { id: string; numero: string; nombre: string; canal: string; estado: Campana["estado"]; total: number; enviados: number; clics: number }[];
    meta: { pendientes: number | null; enviados: number | null } | null;
  }>(await correrAccion(c, "marketing.tablero", {}));
  if (!d) return c.notFound();
  const cuerpo = h`
    <div class="inteligentes">
      <a class="tarjeta" href="/contactos"><b>${d.contactos_con_permiso}</b> de ${d.contactos} contactos aceptan mensajes</a>
      <a class="tarjeta" href="/marketing/campanas"><b>${d.campanas.filter((x) => x.estado === "enviando").length}</b> campañas saliendo</a>
      ${d.meta ? h`<a class="tarjeta" href="/web/meta"><b>${d.meta.enviados ?? 0}</b> compras avisadas a Meta${d.meta.pendientes ? ` · ${d.meta.pendientes} pendientes` : ""}</a>` : ""}
    </div>
    <section class="tarjeta"><div class="tarjeta-titulo">${ico("trending-up", 18)} Lo que se mueve (30 días)</div>
      ${d.lo_que_se_mueve.length
        ? h`<ol>${d.lo_que_se_mueve.map((x) => h`<li><a href="/articulos/${x.id}">${x.nombre}</a> · ${x.cantidad} · <span class="mono">${formatoDinero(x.total)}</span></li>`)}</ol>`
        : h`<p class="ayuda-texto">Aún no hay facturas en los últimos 30 días.</p>`}
    </section>
    ${c.get("marco").empresa.modo === "servicios" ? "" : h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("image-off", 18)} Productos sin foto (${d.sin_foto.length})</div>
      ${d.sin_foto.length
        ? h`<ul>${d.sin_foto.slice(0, 20).map((x) => h`<li><a href="/articulos/${x.id}">${x.codigo ? `${x.codigo} · ` : ""}${x.nombre}</a></li>`)}</ul>`
        : h`<p class="ayuda-texto">Todos sus productos tienen foto.</p>`}
    </section>`}
    <section class="tarjeta"><div class="tarjeta-titulo">${ico("megaphone", 18)} Campañas recientes</div>
      ${d.campanas.length
        ? h`<ul>${d.campanas.map((x) => h`<li><a href="/marketing/campanas/${x.id}">${x.numero} · ${x.nombre}</a> ${insignia(NOMBRE_ESTADO_CAMPANA[x.estado], TONO[x.estado])} <span class="apagado">${x.enviados}/${x.total} · ${x.clics} clics</span></li>`)}</ul>`
        : h`<p class="ayuda-texto">Sin campañas todavía. <a href="/marketing/campanas/nueva">Prepare la primera</a>.</p>`}
    </section>`;
  return html(c, pagina(c.get("marco"), { titulo: "Marketing", activo: "marketing", ruta: "/marketing", migas: migas([{ etiqueta: "Tablero" }]), cuerpo }));
});

marketing.get("/marketing/campanas", async (c) => {
  const filas = datosDe<(Campana & { clics: number; lista: string | null })[]>(await correrAccion(c, "campanas.buscar", {})) ?? [];
  const nueva = hacen(c) ? h`<a class="btn btn-primario" href="/marketing/campanas/nueva">${ico("plus", 16)} Nueva campaña</a>` : undefined;
  const cuerpo = h`<div class="barra-lista">${nueva ?? ""}</div>
    ${filas.length
      ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Número</th><th>Nombre</th><th>Canal</th><th>Lista</th><th class="num">Enviados</th><th class="num">Clics</th><th>Estado</th></tr></thead>
          <tbody>${filas.map((x) => h`<tr><td data-label="Número" class="mono"><a class="fila-enlace" href="/marketing/campanas/${x.id}">${x.numero}</a></td>
            <td data-label="">${x.nombre}</td><td data-label="Canal">${x.canal === "whatsapp" ? "WhatsApp" : "Correo"}</td><td data-label="Lista">${x.lista ?? "Todos con permiso"}</td>
            <td data-label="Enviados" class="num">${x.enviados}/${x.total}</td><td data-label="Clics" class="num">${x.clics}</td>
            <td data-label="Estado">${insignia(NOMBRE_ESTADO_CAMPANA[x.estado], TONO[x.estado])}</td></tr>`)}</tbody></table></div>`
      : vacio("megaphone", "Sin campañas", "Una campaña manda un mensaje a una lista de contactos que aceptaron mensajes, de a poco.", nueva)}`;
  return html(c, pagina(c.get("marco"), { titulo: "Campañas", activo: "marketing", ruta: "/marketing/campanas", migas: migas([{ etiqueta: "Campañas" }]), cuerpo }));
});

async function formCampana(c: C, v: Partial<Campana>, accion: string): Promise<Html> {
  const listas = await todos<{ id: string; nombre: string }>(c.get("db"), "SELECT id, nombre FROM listas WHERE entidad = 'contactos' ORDER BY nombre COLLATE NOCASE");
  return h`<form method="post" action="${accion}" class="form tarjeta">
    ${campo({ nombre: "nombre", etiqueta: "Nombre (interno)", requerido: true, valor: v.nombre })}
    ${selector({ nombre: "canal", etiqueta: "Canal", opciones: [["whatsapp", "WhatsApp"], ["correo", "Correo"]], valor: v.canal ?? "whatsapp" })}
    ${selector({ nombre: "lista_id", etiqueta: "Para quién", opciones: [["", "Todos los que aceptan mensajes"], ...listas.map((l): [string, string] => [l.id, l.nombre])], valor: v.lista_id ?? "", ayuda: "Las listas se guardan desde Contactos. Solo reciben los que aceptaron mensajes." })}
    ${campo({ nombre: "asunto", etiqueta: "Asunto (solo correo)", valor: v.asunto })}
    ${campo({ nombre: "mensaje", etiqueta: "Mensaje", tipo: "textarea", requerido: true, ancho: true, valor: v.mensaje, ayuda: "{nombre} pone el primer nombre; {enlace} pone el enlace corto que cuenta clics." })}
    ${campo({ nombre: "enlace_destino", etiqueta: "A dónde lleva el enlace", tipo: "url", valor: v.enlace_destino, placeholder: "https://…" })}
    ${campo({ nombre: "por_dia", etiqueta: "Mensajes por día", inputmode: "numeric", valor: String(v.por_dia ?? 40), ayuda: "Por WhatsApp, más de ~40 al día arriesga que bloqueen el número." })}
    <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar borrador</button></div>
  </form>`;
}

const datosCampana = (b: Awaited<ReturnType<typeof formulario>>) => ({
  nombre: txt(b, "nombre") ?? "",
  canal: txt(b, "canal") ?? "whatsapp",
  lista_id: txt(b, "lista_id") ?? "",
  asunto: txt(b, "asunto") ?? "",
  mensaje: txt(b, "mensaje") ?? "",
  enlace_destino: txt(b, "enlace_destino") ?? "",
  ...(txt(b, "por_dia") ? { por_dia: txt(b, "por_dia") } : {}),
});

marketing.get("/marketing/campanas/nueva", async (c) => {
  if (!hacen(c)) return c.redirect("/marketing/campanas", 302);
  return html(c, pagina(c.get("marco"), { titulo: "Nueva campaña", activo: "marketing", ruta: "/marketing/campanas/nueva", migas: migas([{ etiqueta: "Campañas", ruta: "/marketing/campanas" }, { etiqueta: "Nueva" }]), cuerpo: await formCampana(c, {}, "/marketing/campanas/nueva") }));
});

marketing.post("/marketing/campanas/nueva", async (c) => {
  const v = datosCampana(await formulario(c));
  const r = await correrAccion(c, "campanas.crear", { ...v, lista_id: v.lista_id || undefined });
  const d = datosDe<Campana>(r);
  if (d) {
    avisar(c, "Campaña guardada en borrador.");
    return ir(c, `/marketing/campanas/${d.id}`);
  }
  const cuerpo = h`${aviso(r.ok ? "" : r.mensaje, "bad")}${await formCampana(c, v as unknown as Partial<Campana>, "/marketing/campanas/nueva")}`;
  return html(c, pagina(c.get("marco"), { titulo: "Nueva campaña", activo: "marketing", ruta: "/marketing/campanas/nueva", migas: migas([{ etiqueta: "Campañas", ruta: "/marketing/campanas" }, { etiqueta: "Nueva" }]), cuerpo }), 422);
});

marketing.get("/marketing/campanas/:id", async (c) => {
  const k = datosDe<Campana & { alcance: number; estados: { estado: string; n: number }[]; clics: number; errores: { destino: string; error: string; nombre: string }[]; muestra: string }>(await correrAccion(c, "campanas.ver", { id: c.req.param("id") }));
  if (!k) return c.notFound();
  const boton = (accion: string, texto: string, icono: string, clase = "") => h`<form method="post" action="/marketing/campanas/${k.id}/${accion}"><button class="btn ${clase}">${ico(icono, 16)} ${texto}</button></form>`;
  const cuerpo = h`<div class="ficha-cabeza">
      <div class="acciones"><span class="mono apagado">${k.numero}</span> ${insignia(NOMBRE_ESTADO_CAMPANA[k.estado], TONO[k.estado])} <span>${k.canal === "whatsapp" ? "WhatsApp" : "Correo"}</span></div>
      <div class="acciones">
        ${hacen(c) && k.estado === "borrador" ? boton("lanzar", `Lanzar a ${k.alcance}`, "rocket", "btn-primario") : ""}
        ${hacen(c) && k.estado === "enviando" ? boton("cancelar", "Parar", "circle-stop", "btn-peligro") : ""}
      </div></div>
    <section class="tarjeta"><dl class="datos">
      <div><dt>Alcance</dt><dd>${k.alcance} contactos</dd></div>
      <div><dt>Enviados</dt><dd>${k.enviados} de ${k.total}${k.fallidos ? ` · ${k.fallidos} fallaron` : ""}</dd></div>
      <div><dt>Ritmo</dt><dd>${k.por_dia} al día</dd></div>
      <div><dt>Clics</dt><dd>${k.clics}</dd></div>
      ${k.enlace_corto ? h`<div class="ancho"><dt>Enlace corto</dt><dd class="mono">${k.enlace_corto}</dd></div>` : ""}
      ${k.lanzada_en ? h`<div><dt>Lanzada</dt><dd>${cuando(k.lanzada_en)}</dd></div>` : ""}
      <div class="ancho"><dt>Así le llega a «Ana»</dt><dd style="white-space:pre-wrap">${k.muestra}</dd></div>
    </dl></section>
    ${k.errores.length ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("triangle-alert", 18)} No salieron</div><ul>${k.errores.map((e) => h`<li>${e.nombre}: ${e.error}</li>`)}</ul></section>` : ""}
    ${hacen(c) && k.estado === "borrador" ? h`<details class="tarjeta"><summary>${ico("pencil", 16)} Cambiar</summary>${await formCampana(c, k, `/marketing/campanas/${k.id}`)}</details>` : ""}`;
  return html(c, pagina(c.get("marco"), { titulo: k.nombre, activo: "marketing", ruta: `/marketing/campanas/${k.id}`, migas: migas([{ etiqueta: "Campañas", ruta: "/marketing/campanas" }, { etiqueta: k.numero }]), cuerpo }));
});

marketing.post("/marketing/campanas/:id", async (c) => {
  const cid = c.req.param("id");
  return responder(c, await correrAccion(c, "campanas.actualizar", { id: cid, ...datosCampana(await formulario(c)) }), "Guardado.", `/marketing/campanas/${cid}`);
});
marketing.post("/marketing/campanas/:id/lanzar", async (c) => {
  const cid = c.req.param("id");
  return responder(c, await correrAccion(c, "campanas.lanzar", { id: cid }), "Campaña lanzada: sale de a poco, en el horario del día.", `/marketing/campanas/${cid}`);
});
marketing.post("/marketing/campanas/:id/cancelar", async (c) => {
  const cid = c.req.param("id");
  return responder(c, await correrAccion(c, "campanas.cancelar", { id: cid }), "Campaña parada.", `/marketing/campanas/${cid}`);
});

// ── Correo ────────────────────────────────────────────────────────────────
marketing.get("/marketing/correo", async (c) => {
  const d = datosDe<{ proveedor: string; remitente: string; llave_puesta: boolean; ultimos: { para: string; asunto: string; estado: string; error: string | null; creado_en: number }[] }>(await correrAccion(c, "correo.ajustes", {}));
  if (!d) return c.redirect("/", 302);
  const cuerpo = h`
    ${d.proveedor === "simulado" ? aviso("El correo está SIMULADO: queda registrado aquí pero no sale. Para mandar de verdad, ponga su llave de Resend y un remitente de su dominio verificado.", "warn") : ""}
    <form method="post" action="/marketing/correo" class="form tarjeta">
      ${selector({ nombre: "proveedor", etiqueta: "Proveedor", opciones: [["simulado", "Simulado (no sale)"], ["resend", "Resend"]], valor: d.proveedor })}
      ${campo({ nombre: "remitente", etiqueta: "Remitente", tipo: "email", valor: d.remitente, placeholder: "hola@sudominio.com" })}
      ${campo({ nombre: "llave", etiqueta: d.llave_puesta ? "Llave de Resend (puesta; escriba otra para cambiarla)" : "Llave de Resend", tipo: "password", autocomplete: "off", ancho: true })}
      ${d.llave_puesta ? h`<label class="check ancho"><input type="checkbox" name="quitar_llave" value="1"> <span>Quitar la llave</span></label>` : ""}
      <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
    </form>
    ${d.ultimos.length
      ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("mail", 18)} Últimos correos</div><ul>${d.ultimos.map((x) => h`<li>${cuando(x.creado_en)} · ${x.para} · ${x.asunto} ${insignia(x.estado, x.estado === "fallido" ? "bad" : x.estado === "simulado" ? "dim" : "ok")}${x.error ? h` <span class="apagado">${x.error}</span>` : ""}</li>`)}</ul></section>`
      : ""}`;
  return html(c, pagina(c.get("marco"), { titulo: "Correo", activo: "marketing", ruta: "/marketing/correo", migas: migas([{ etiqueta: "Correo" }]), cuerpo }));
});

marketing.post("/marketing/correo", async (c) => {
  const b = await formulario(c);
  return responder(
    c,
    await correrAccion(c, "correo.guardar", { proveedor: txt(b, "proveedor") ?? "simulado", remitente: txt(b, "remitente") ?? "", ...(txt(b, "llave") ? { llave: txt(b, "llave") } : {}), ...(marcado(b, "quitar_llave") ? { quitar_llave: true } : {}) }),
    "Correo guardado.",
    "/marketing/correo",
  );
});
