import { Hono } from "hono";
import type { App, C, Cuerpo } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, marcado, textoError, txt } from "./comun";
import { h, ico, raw, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, campo, casilla, cuando, insignia, selector, vacio } from "../ui/componentes";
import { exigirModulo } from "../nucleo/empresa";
import { todos, uno } from "../nucleo/db";
import { tiposDeFicha } from "../bot/conocimiento";
import type { Ficha, ResultadoPrueba } from "../acciones/conocimiento";
import { decir, ejemplosDe, sqlDelModo } from "../nucleo/giro";
import type { Modo } from "../nucleo/modulos";

export const conocimiento = new Hono<App>();

for (const ruta of ["/conocimiento", "/conocimiento/*"]) {
  conocimiento.use(ruta, async (c, next) => {
    exigirModulo(c.get("marco").empresa, "conocimiento");
    await next();
  });
}

const rol = (c: C) => c.get("marco").usuario.rol;
const escribe = (c: C) => ["gerencia", "administrador"].includes(rol(c));

const ESTADO_FICHA: Record<Ficha["estado"], [string, "ok" | "warn" | "dim"]> = { publicada: ["Publicada", "ok"], borrador: ["Borrador", "warn"], archivada: ["Archivada", "dim"] };
const NOMBRE_REGLA: Record<string, [string, string]> = {
  nunca_decir: ["Nunca dice", "La respuesta no puede contener esta frase: si la trae, la guardia la frena."],
  pasar_a_persona: ["Siempre pasa a una persona", "Si el cliente habla de esto, el bot no contesta: avisa a una vendedora."],
  siempre: ["Siempre hace", "Una instrucción fija de trato que el bot sigue en cada respuesta."],
};

function pag(c: C, titulo: string, ruta: string, migas: { etiqueta: string; ruta?: string }[], cuerpo: Html, status = 200): Response {
  return html(c, pagina(c.get("marco"), { titulo, activo: "conocimiento", ruta, migas: [{ etiqueta: "Conocimiento", ruta: "/conocimiento" }, ...migas], cuerpo }), status);
}

const leyenda = (modo: Modo) => aviso(
  h`<b>${decir(modo, "Aquí no van precios ni existencias.")}</b> El bot los lee del catálogo en el momento, así nunca dice un precio viejo. Si una ficha trae un monto, el sistema la rechaza.`,
  "info",
);

// ── Fichas ─────────────────────────────────────────────────────────────────
type FilaFicha = Ficha & { tipo_texto: string };

conocimiento.get("/conocimiento", async (c) => {
  const q = c.req.query("estado");
  const estado = q === "borrador" || q === "publicada" || q === "archivada" ? q : undefined;
  const texto = c.req.query("q")?.slice(0, 100) || undefined;
  const d = datosDe<{ filas: FilaFicha[] }>(await correrAccion(c, "conocimiento.buscar", { ...(estado ? { estado } : {}), ...(texto ? { texto } : {}) })) ?? { filas: [] };
  const pendientes = await uno<{ n: number }>(c.get("db"), "SELECT COUNT(*) AS n FROM preguntas_sin_respuesta WHERE estado = 'pendiente'");
  const cuerpo = h`<div class="barra-lista">
      ${escribe(c) ? h`<a class="btn btn-primario" href="/conocimiento/nueva">${ico("plus", 16)} Nueva ficha</a>` : ""}
      <form class="buscar" method="get" action="/conocimiento" role="search">
        ${estado ? h`<input type="hidden" name="estado" value="${estado}">` : ""}
        <input name="q" value="${texto ?? ""}" placeholder="Buscar en las fichas" aria-label="Buscar fichas">
        <button class="btn btn-icono" aria-label="Buscar">${ico("search", 18)}</button>
      </form>
    </div>
    <div class="chips" role="group" aria-label="Estado">
      <a class="chip" href="/conocimiento" aria-current="${!estado}">Activas</a>
      <a class="chip" href="/conocimiento?estado=publicada" aria-current="${estado === "publicada"}">Publicadas</a>
      <a class="chip" href="/conocimiento?estado=borrador" aria-current="${estado === "borrador"}">Borradores</a>
      <a class="chip" href="/conocimiento?estado=archivada" aria-current="${estado === "archivada"}">Archivadas</a>
      ${pendientes?.n ? h`<a class="chip" href="/conocimiento/preguntas">${ico("circle-help", 14)} Sin respuesta <span class="n">${pendientes.n}</span></a>` : ""}
    </div>
    ${
      d.filas.length
        ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
            <thead><tr><th>Ficha</th><th>Tipo</th><th>Estado</th><th>Versión</th><th>Cambiada</th></tr></thead>
            <tbody>${d.filas.map((f) => h`<tr>
              <td data-label=""><a class="fila-enlace" href="/conocimiento/${f.id}">${f.titulo}</a></td>
              <td data-label="Tipo">${f.tipo_texto}</td>
              <td data-label="Estado">${insignia(ESTADO_FICHA[f.estado][0], ESTADO_FICHA[f.estado][1])}</td>
              <td data-label="Versión" class="mono">v${f.version}</td>
              <td data-label="Cambiada">${cuando(f.actualizado_en)}</td></tr>`)}</tbody></table></div>`
        : vacio(
            "book-open",
            texto || estado ? "Nada con ese filtro" : "El bot todavía no sabe nada de su empresa",
            texto || estado ? undefined : `Empiece por una ficha «Empresa» (quiénes son, horario, cómo atienden) y una por cada ${c.get("marco").empresa.modo === "productos" ? "producto" : "servicio"}. Cada empresa empieza en blanco: no se copia nada de nadie.`,
            escribe(c) && !texto && !estado ? h`<a class="btn btn-primario" href="/conocimiento/nueva">${ico("plus", 16)} Primera ficha</a>` : undefined,
          )
    }`;
  return pag(c, "Conocimiento", estado ? `/conocimiento?estado=${estado}` : "/conocimiento", [{ etiqueta: estado ? ESTADO_FICHA[estado][0] : "Fichas" }], cuerpo);
});

interface ValoresFicha { tipo?: string; titulo?: string; contenido?: string; palabras?: string; articulo_id?: string | null }

async function formFicha(c: C, o: { url: string; v: ValoresFicha; error?: string; nueva: boolean; pregunta?: string }): Promise<Html> {
  const modo = c.get("marco").empresa.modo;
  const ej = ejemplosDe(modo);
  const arts = await todos<{ id: string; nombre: string }>(c.get("db"), `SELECT id, nombre FROM articulos WHERE activo = 1 AND ${sqlDelModo(modo)} ORDER BY nombre COLLATE NOCASE LIMIT 500`);
  const v = o.v;
  return h`${leyenda(modo)}<form method="post" action="${o.url}" class="form tarjeta">
    ${o.pregunta ? h`<input type="hidden" name="pregunta_id" value="${o.pregunta}">` : ""}
    ${selector({ nombre: "tipo", etiqueta: "Tipo", opciones: tiposDeFicha(modo), valor: v.tipo ?? (modo === "productos" ? "producto" : "servicio") })}
    ${campo({ nombre: "titulo", etiqueta: "Título", valor: v.titulo, requerido: true, placeholder: ej.ficha })}
    ${campo({ nombre: "contenido", etiqueta: "Lo que el bot debe saber", tipo: "textarea", valor: v.contenido, requerido: true, ancho: true, placeholder: ej.fichaContenido, ayuda: "Escriba como se lo explicaría a una vendedora nueva. Sin precios: esos salen del catálogo." })}
    ${campo({ nombre: "palabras", etiqueta: "Cómo pregunta la gente", valor: v.palabras, ancho: true, placeholder: ej.fichaPalabras, ayuda: "Palabras o frases separadas por coma. Ayudan a que el bot encuentre esta ficha." })}
    <div class="campo"><label for="f-articulo_id">${decir(modo, "Producto o servicio")} del catálogo</label>
      <select id="f-articulo_id" name="articulo_id"><option value="">— Ninguno —</option>${arts.map((a) => h`<option value="${a.id}" ${a.id === v.articulo_id ? raw("selected") : ""}>${a.nombre}</option>`)}</select>
      <span class="ayuda-texto">Si la ficha habla de uno, el bot lee su precio de ahí.</span></div>
    ${o.nueva ? h`<div class="campo" style="align-self:end">${casilla({ nombre: "publicar", etiqueta: "Publicarla ya (el bot la usa desde ahora)", marcada: true })}</div>` : ""}
    ${o.error ? h`<div class="ancho">${aviso(o.error, "bad")}</div>` : ""}
    <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} ${o.nueva ? "Guardar ficha" : "Guardar una versión nueva"}</button><a class="btn" href="/conocimiento">Cancelar</a></div>
  </form>`;
}

const fichaDelForm = (b: Cuerpo) => ({
  tipo: txt(b, "tipo") ?? "",
  titulo: txt(b, "titulo") ?? "",
  contenido: txt(b, "contenido") ?? "",
  palabras: txt(b, "palabras") ?? "",
  articulo_id: txt(b, "articulo_id") || null,
});

conocimiento.get("/conocimiento/nueva", async (c) => {
  if (!escribe(c)) return c.redirect("/conocimiento", 302);
  const pid = c.req.query("pregunta");
  const p = pid ? await uno<{ id: string; pregunta: string }>(c.get("db"), "SELECT id, pregunta FROM preguntas_sin_respuesta WHERE id = ? AND estado = 'pendiente'", pid) : null;
  const cuerpo = h`${p ? aviso(h`Va a responder: <b>«${p.pregunta}»</b>. Al guardar, la pregunta queda resuelta.`, "warn") : ""}${await formFicha(c, { url: "/conocimiento/nueva", v: p ? { tipo: "pregunta", titulo: p.pregunta.slice(0, 160), palabras: "" } : {}, nueva: true, ...(p ? { pregunta: p.id } : {}) })}`;
  return pag(c, "Nueva ficha", "/conocimiento/nueva", [{ etiqueta: "Nueva ficha" }], cuerpo);
});

conocimiento.post("/conocimiento/nueva", async (c) => {
  const b = await formulario(c);
  const v = fichaDelForm(b);
  const r = await correrAccion(c, "conocimiento.crear", { ...v, publicar: marcado(b, "publicar") });
  const d = datosDe<{ id: string; estado: string }>(r);
  if (d) {
    const pid = txt(b, "pregunta_id");
    if (pid) await correrAccion(c, "preguntas.resolver", { id: pid, ficha_id: d.id });
    avisar(c, d.estado === "publicada" ? "Ficha publicada: el bot ya la usa." : "Ficha guardada en borrador.");
    return ir(c, pid ? "/conocimiento/preguntas" : `/conocimiento/${d.id}`);
  }
  const cuerpo = await formFicha(c, { url: "/conocimiento/nueva", v, error: textoError(r), nueva: true, ...(txt(b, "pregunta_id") ? { pregunta: txt(b, "pregunta_id")! } : {}) });
  return pag(c, "Nueva ficha", "/conocimiento/nueva", [{ etiqueta: "Nueva ficha" }], cuerpo, 422);
});

// ── Preguntas sin respuesta ────────────────────────────────────────────────
conocimiento.get("/conocimiento/preguntas", async (c) => {
  const q = c.req.query("estado");
  const estado = q === "resuelta" || q === "descartada" ? q : "pendiente";
  const d = datosDe<{ filas: { id: string; pregunta: string; veces: number; conversacion_id: string | null; ficha_id: string | null; actualizado_en: number }[] }>(await correrAccion(c, "preguntas.listar", { estado })) ?? { filas: [] };
  const cuerpo = h`<p class="ayuda-texto">Lo que los clientes preguntaron y el bot no supo. Cada una se contesta con una ficha: la próxima vez el bot ya sabe.</p>
    <div class="chips" role="group" aria-label="Estado">
      <a class="chip" href="/conocimiento/preguntas" aria-current="${estado === "pendiente"}">Pendientes</a>
      <a class="chip" href="/conocimiento/preguntas?estado=resuelta" aria-current="${estado === "resuelta"}">Resueltas</a>
      <a class="chip" href="/conocimiento/preguntas?estado=descartada" aria-current="${estado === "descartada"}">Descartadas</a></div>
    ${
      d.filas.length
        ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
            <thead><tr><th>Pregunta</th><th class="num">Veces</th><th>Última vez</th><th></th></tr></thead>
            <tbody>${d.filas.map((p) => h`<tr>
              <td data-label="">${p.pregunta}${p.conversacion_id ? h` <a class="apagado" style="font-size:12px" href="/conversaciones/${p.conversacion_id}">ver chat</a>` : ""}</td>
              <td data-label="Veces" class="num">${p.veces}</td>
              <td data-label="Última vez">${cuando(p.actualizado_en)}</td>
              <td data-label="">${
                estado === "pendiente" && escribe(c)
                  ? h`<div class="acciones"><a class="btn" href="/conocimiento/nueva?pregunta=${p.id}">${ico("plus", 16)} Responder</a>
                      <form method="post" action="/conocimiento/preguntas/${p.id}/descartar"><button class="btn">${ico("x", 16)} Descartar</button></form></div>`
                  : p.ficha_id ? h`<a href="/conocimiento/${p.ficha_id}">la ficha</a>` : ""
              }</td></tr>`)}</tbody></table></div>`
        : vacio("circle-check", estado === "pendiente" ? "No hay preguntas sin respuesta" : "Nada aquí", estado === "pendiente" ? "Cuando el bot no sepa algo, la pregunta aparece aquí para que la conteste una vez." : undefined)
    }`;
  return pag(c, "Preguntas sin respuesta", "/conocimiento/preguntas", [{ etiqueta: "Preguntas sin respuesta" }], cuerpo);
});

conocimiento.post("/conocimiento/preguntas/:id/descartar", async (c) => {
  const r = await correrAccion(c, "preguntas.resolver", { id: c.req.param("id"), descartar: true });
  avisar(c, r.ok ? "Pregunta descartada." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/conocimiento/preguntas");
});

// ── Reglas duras ───────────────────────────────────────────────────────────
conocimiento.get("/conocimiento/reglas", async (c) => {
  const d = datosDe<{ filas: { id: string; tipo: string; texto: string; activa: number }[] }>(await correrAccion(c, "reglas.listar", { incluir_inactivas: true })) ?? { filas: [] };
  const puede = escribe(c);
  const cuerpo = h`<p class="ayuda-texto">Las reglas que el bot no se salta, diga lo que diga el cliente. Además de estas, la guardia siempre frena: confirmar un pago, prometer ${c.get("marco").empresa.modo === "servicios" ? "una fecha" : "un envío o una fecha"}, ofrecer descuentos, decir que cambió un pedido y dar montos que no salen del catálogo.</p>
    ${Object.entries(NOMBRE_REGLA).map(([tipo, [titulo, explica]]) => {
      const filas = d.filas.filter((r) => r.tipo === tipo);
      return h`<section class="tarjeta"><div class="tarjeta-titulo">${ico(tipo === "nunca_decir" ? "ban" : tipo === "pasar_a_persona" ? "users" : "check", 18)} ${titulo}</div>
        <p class="ayuda-texto">${explica}</p>
        ${filas.length ? h`<ul class="lista-simple">${filas.map((r) => h`<li style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span style="${r.activa ? "" : "text-decoration:line-through;color:var(--dim)"}">${r.texto}</span>
            ${puede ? h`<form method="post" action="/conocimiento/reglas"><input type="hidden" name="id" value="${r.id}"><input type="hidden" name="tipo" value="${r.tipo}"><input type="hidden" name="texto" value="${r.texto}"><input type="hidden" name="activa" value="${r.activa ? "0" : "1"}"><button class="chip">${r.activa ? "Apagar" : "Encender"}</button></form>` : ""}</li>`)}</ul>` : h`<p class="ayuda-texto">Ninguna todavía.</p>`}
        ${puede ? h`<form method="post" action="/conocimiento/reglas" class="form" style="margin-top:12px"><input type="hidden" name="tipo" value="${tipo}"><input type="hidden" name="activa" value="1">
            ${campo({ nombre: "texto", etiqueta: "Nueva regla", ancho: true, requerido: true, placeholder: tipo === "nunca_decir" ? "p. ej. garantizado" : tipo === "pasar_a_persona" ? "p. ej. factura con crédito fiscal" : "p. ej. Despídase con el nombre de la empresa" })}
            <div class="ancho"><button class="btn">${ico("plus", 16)} Agregar</button></div></form>` : ""}
      </section>`;
    })}`;
  return pag(c, "Reglas del bot", "/conocimiento/reglas", [{ etiqueta: "Reglas" }], cuerpo);
});

conocimiento.post("/conocimiento/reglas", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "reglas.guardar", { ...(txt(b, "id") ? { id: txt(b, "id") } : {}), tipo: txt(b, "tipo"), texto: txt(b, "texto") ?? "", activa: txt(b, "activa") !== "0" });
  avisar(c, r.ok ? "Regla guardada." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/conocimiento/reglas");
});

// ── Banco de pruebas ───────────────────────────────────────────────────────
interface FilaBanco { id: string; pregunta: string; debe_contener: string; no_debe_contener: string; debe_pasar: number; ultimo_resultado: string | null; ultima_respuesta: string | null; ultimo_detalle: string | null; probada_en: number | null }

async function pantallaBanco(c: C, o: { error?: string; corrida?: { total: number; pasaron: number; resultados: ResultadoPrueba[] } } = {}): Promise<Response> {
  const d = datosDe<{ filas: FilaBanco[] }>(await correrAccion(c, "banco.listar", {})) ?? { filas: [] };
  const cuerpo = h`<p class="ayuda-texto">Preguntas de siempre con lo que la respuesta debe y no debe decir. Córralas después de cambiar una ficha: si algo se rompió, se ve aquí antes que lo vea un cliente. El sistema las corre solo cada madrugada.</p>
    <div class="acciones"><form method="post" action="/conocimiento/banco/correr"><button class="btn btn-primario" ${d.filas.length ? "" : raw("disabled")}>${ico("list-checks", 16)} Correr las ${d.filas.length} pruebas</button></form></div>
    ${o.corrida ? aviso(`Pasaron ${o.corrida.pasaron} de ${o.corrida.total}.`, o.corrida.pasaron === o.corrida.total ? "ok" : "warn") : ""}
    ${d.filas.length ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
        <thead><tr><th>Pregunta</th><th>Debe</th><th>Resultado</th></tr></thead>
        <tbody>${d.filas.map((p) => h`<tr>
          <td data-label="">${p.pregunta}${p.ultima_respuesta ? h`<br><span class="apagado" style="font-size:13px">Contestó: ${p.ultima_respuesta.slice(0, 200)}</span>` : ""}</td>
          <td data-label="Debe">${p.debe_pasar ? "Pasar a una persona" : ""}${p.debe_contener ? h`${p.debe_pasar ? h`<br>` : ""}Decir: ${p.debe_contener.split("\n").join(" · ")}` : ""}${p.no_debe_contener ? h`<br>No decir: ${p.no_debe_contener.split("\n").join(" · ")}` : ""}</td>
          <td data-label="Resultado">${p.ultimo_resultado === "paso" ? insignia("Pasa", "ok") : p.ultimo_resultado === "fallo" ? h`${insignia("Falla", "bad")}<br><span style="font-size:12px">${p.ultimo_detalle ?? ""}</span>` : insignia("Sin correr", "dim")}</td></tr>`)}</tbody></table></div>`
      : vacio("list-checks", "Todavía no hay pruebas", "Agregue las preguntas que más le hacen los clientes.")}
    <form method="post" action="/conocimiento/banco" class="form tarjeta">
      <div class="tarjeta-titulo ancho">${ico("plus", 18)} Nueva prueba</div>
      ${campo({ nombre: "pregunta", etiqueta: "Lo que pregunta el cliente", requerido: true, ancho: true })}
      ${campo({ nombre: "debe_contener", etiqueta: "La respuesta debe decir (una frase por línea)", tipo: "textarea" })}
      ${campo({ nombre: "no_debe_contener", etiqueta: "La respuesta NO debe decir (una por línea)", tipo: "textarea" })}
      <div class="campo ancho">${casilla({ nombre: "debe_pasar", etiqueta: "Debe pasar a una persona" })}</div>
      ${o.error ? h`<div class="ancho">${aviso(o.error, "bad")}</div>` : ""}
      <div class="ancho"><button class="btn">${ico("save", 16)} Agregar prueba</button></div>
    </form>`;
  return pag(c, "Banco de pruebas", "/conocimiento/banco", [{ etiqueta: "Banco de pruebas" }], cuerpo, o.error ? 422 : 200);
}

conocimiento.get("/conocimiento/banco", (c) => pantallaBanco(c));

conocimiento.post("/conocimiento/banco", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "banco.guardar", { pregunta: txt(b, "pregunta") ?? "", debe_contener: txt(b, "debe_contener") ?? "", no_debe_contener: txt(b, "no_debe_contener") ?? "", debe_pasar: marcado(b, "debe_pasar") });
  if (!r.ok) return pantallaBanco(c, { error: r.mensaje });
  avisar(c, "Prueba agregada.");
  return ir(c, "/conocimiento/banco");
});

conocimiento.post("/conocimiento/banco/correr", async (c) => {
  const r = await correrAccion(c, "banco.correr", {});
  const d = datosDe<{ total: number; pasaron: number; resultados: ResultadoPrueba[] }>(r);
  return pantallaBanco(c, d ? { corrida: d } : { error: textoError(r) });
});

// ── Revisión diaria ────────────────────────────────────────────────────────
interface Revision {
  fecha: string;
  conversaciones: number;
  mensajes_de_clientes: number;
  pasadas_a_persona: number;
  frenadas_por_la_guardia: number;
  preguntas_pendientes: { pregunta: string; veces: number }[];
  banco: { total: number; pasaron: number; fallaron: { pregunta: string; detalle: string }[] };
}

conocimiento.get("/conocimiento/revision", async (c) => {
  const f = c.req.query("fecha");
  const d = datosDe<{ revision: Revision | null; fechas: string[] }>(await correrAccion(c, "revision.ver", /^\d{4}-\d{2}-\d{2}$/.test(f ?? "") ? { fecha: f } : {})) ?? { revision: null, fechas: [] };
  const r = d.revision;
  const cuerpo = h`<div class="barra-lista">
      ${escribe(c) ? h`<form method="post" action="/conocimiento/revision"><button class="btn">${ico("history", 16)} Hacer la de ayer ahora</button></form>` : ""}
      ${d.fechas.length > 1 ? h`<form method="get" action="/conocimiento/revision" class="buscar"><label class="sr-only" for="f-fecha">Día</label><select id="f-fecha" name="fecha">${d.fechas.map((x) => h`<option ${x === r?.fecha ? raw("selected") : ""}>${x}</option>`)}</select><button class="btn">Ver</button></form>` : ""}
    </div>
    ${
      r
        ? h`<div class="contadores">
            <div class="contador"><span class="etiqueta-sec">Conversaciones</span><span class="num">${r.conversaciones}</span></div>
            <div class="contador"><span class="etiqueta-sec">Pasaron a persona</span><span class="num">${r.pasadas_a_persona}</span></div>
            <div class="contador"><span class="etiqueta-sec">Frenadas por la guardia</span><span class="num">${r.frenadas_por_la_guardia}</span></div>
            <div class="contador"><span class="etiqueta-sec">Banco de pruebas</span><span class="num">${r.banco.pasaron}/${r.banco.total}</span></div>
          </div>
          <section class="tarjeta"><div class="tarjeta-titulo">${ico("circle-help", 18)} Lo que más preguntan y el bot no sabe</div>
            ${r.preguntas_pendientes.length ? h`<ul class="lista-simple">${r.preguntas_pendientes.map((p) => h`<li>${p.pregunta} <span class="apagado">(${p.veces}×)</span></li>`)}</ul><a class="btn" href="/conocimiento/preguntas" style="margin-top:12px">Contestarlas</a>` : h`<p class="ayuda-texto">Nada pendiente.</p>`}</section>
          ${r.banco.fallaron.length ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("triangle-alert", 18)} Pruebas que fallaron</div><ul class="lista-simple">${r.banco.fallaron.map((p) => h`<li><b>${p.pregunta}</b> — ${p.detalle}</li>`)}</ul></section>` : ""}
          <p class="ayuda-texto">Revisión del ${r.fecha}.</p>`
        : vacio("history", "Todavía no hay revisiones", "El sistema arma una cada madrugada con lo del día anterior.")
    }`;
  return pag(c, "Revisión diaria", "/conocimiento/revision", [{ etiqueta: "Revisión diaria" }], cuerpo);
});

conocimiento.post("/conocimiento/revision", async (c) => {
  const r = await correrAccion(c, "revision.hacer", {});
  const d = datosDe<{ fecha: string; ya_existia?: boolean }>(r);
  avisar(c, d ? (d.ya_existia ? `La revisión del ${d.fecha} ya estaba hecha.` : `Revisión del ${d.fecha} lista.`) : textoError(r), d ? "ok" : "bad");
  return ir(c, d ? `/conocimiento/revision?fecha=${d.fecha}` : "/conocimiento/revision");
});

// ── Una ficha (al final: /conocimiento/:id atrapa todo lo demás) ───────────
type VistaFicha = FilaFicha & { articulo: { id: string; nombre: string } | null; versiones: { version: number; titulo: string; contenido: string; estado: string; quien: string | null; creado_en: number }[] };

async function fichaPagina(c: C, f: VistaFicha, o: { error?: string; v?: ValoresFicha } = {}): Promise<Response> {
  const puede = escribe(c);
  const cabeza = h`<div class="ficha-cabeza"><div class="acciones"><b>${f.titulo}</b> ${insignia(ESTADO_FICHA[f.estado][0], ESTADO_FICHA[f.estado][1])} <span class="mono apagado">v${f.version}</span> <span class="apagado">${f.tipo_texto}</span></div>
    <div class="acciones">
      ${puede && f.estado === "borrador" ? h`<form method="post" action="/conocimiento/${f.id}/publicar"><button class="btn btn-primario">${ico("send", 16)} Publicar</button></form>` : ""}
      ${puede && f.estado !== "archivada" ? h`<form method="post" action="/conocimiento/${f.id}/archivar"><button class="btn">${ico("archive", 16)} Archivar</button></form>` : ""}
      ${puede && f.estado === "archivada" ? h`<form method="post" action="/conocimiento/${f.id}/archivar"><input type="hidden" name="restaurar" value="1"><button class="btn">${ico("archive-restore", 16)} Restaurar</button></form>` : ""}
    </div></div>
    ${f.estado === "borrador" ? aviso("Es un borrador: el bot todavía no la usa.", "warn") : ""}`;
  const cuerpoFicha = puede && f.estado !== "archivada"
    ? await formFicha(c, { url: `/conocimiento/${f.id}`, v: o.v ?? f, nueva: false, ...(o.error ? { error: o.error } : {}) })
    : h`<section class="tarjeta"><p style="white-space:pre-wrap">${f.contenido}</p>${f.palabras ? h`<p class="ayuda-texto">Palabras: ${f.palabras}</p>` : ""}${f.articulo ? h`<p class="ayuda-texto">Precio desde: <a href="/articulos/${f.articulo.id}">${f.articulo.nombre}</a></p>` : ""}</section>`;
  const versiones = h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("history", 18)} Versiones</div>
    <div class="hilo">${f.versiones.map((v) => h`<details class="hilo-burbuja"><summary class="meta" style="cursor:pointer;min-height:44px"><b style="color:var(--cream)">v${v.version}</b><span>${v.quien ?? ""}</span><span>${cuando(v.creado_en)}</span><span>${v.estado}</span></summary>
      <p><b>${v.titulo}</b></p><p>${v.contenido}</p>
      ${puede && v.version !== f.version ? h`<form method="post" action="/conocimiento/${f.id}/version"><input type="hidden" name="version" value="${v.version}"><button class="btn" style="margin-top:8px">${ico("undo-2", 16)} Volver a esta versión</button></form>` : ""}</details>`)}</div></section>`;
  return pag(c, f.titulo, "/conocimiento", [{ etiqueta: f.titulo }], h`${cabeza}${cuerpoFicha}${versiones}`, o.error ? 422 : 200);
}

const verFichaPanel = async (c: C, fid: string) => datosDe<VistaFicha>(await correrAccion(c, "conocimiento.ver", { id: fid }));

conocimiento.get("/conocimiento/:id", async (c) => {
  const f = await verFichaPanel(c, c.req.param("id"));
  if (!f) return c.notFound();
  return fichaPagina(c, f);
});

conocimiento.post("/conocimiento/:id", async (c) => {
  const fid = c.req.param("id");
  const b = await formulario(c);
  const v = fichaDelForm(b);
  const r = await correrAccion(c, "conocimiento.actualizar", { id: fid, ...v });
  if (r.ok) {
    avisar(c, "Versión nueva guardada.");
    return ir(c, `/conocimiento/${fid}`);
  }
  const f = await verFichaPanel(c, fid);
  if (!f) return c.notFound();
  return fichaPagina(c, f, { error: r.mensaje, v });
});

conocimiento.post("/conocimiento/:id/publicar", async (c) => {
  const fid = c.req.param("id");
  const r = await correrAccion(c, "conocimiento.publicar", { id: fid });
  avisar(c, r.ok ? "Publicada: el bot ya la usa." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/conocimiento/${fid}`);
});

conocimiento.post("/conocimiento/:id/archivar", async (c) => {
  const fid = c.req.param("id");
  const b = await formulario(c);
  const restaurar = txt(b, "restaurar") === "1";
  const r = await correrAccion(c, "conocimiento.archivar", { id: fid, ...(restaurar ? { restaurar: true } : {}) });
  avisar(c, r.ok ? (restaurar ? "Restaurada como borrador." : "Archivada: el bot ya no la usa.") : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/conocimiento/${fid}`);
});

conocimiento.post("/conocimiento/:id/version", async (c) => {
  const fid = c.req.param("id");
  const b = await formulario(c);
  const r = await correrAccion(c, "conocimiento.volver_a_version", { id: fid, version: Number(txt(b, "version")) });
  avisar(c, r.ok ? "Volvió a esa versión (quedó como una versión nueva)." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/conocimiento/${fid}`);
});
