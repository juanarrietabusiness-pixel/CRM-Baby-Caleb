import { Hono } from "hono";
import type { App, C } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, marcado, txt, valores } from "./comun";
import { h, ico, raw, type Html } from "../ui/html";
import { pagina, paginaSuelta } from "../ui/layout";
import { aviso, campo, cuando, insignia, vacio } from "../ui/componentes";
import { hoyPanama, uno } from "../nucleo/db";
import { exigirModulo } from "../nucleo/empresa";
import { formatoDinero } from "../nucleo/dinero";
import { CATEGORIAS_GASTO } from "../acciones/gastos";
import { VALIDAN } from "../acciones/facturacion";
import type { MovimientoSugerido, Sugerencia } from "../acciones/dinero";
import { b64 } from "../seguridad/cripto";

/** «Mi dinero»: el banco, lo que le deben y lo que debe; y cada depósito con su factura, para cobrarla con un toque. */
export const dinero = new Hono<App>();

for (const ruta of ["/dinero", "/dinero/*"]) {
  dinero.use(ruta, async (c, next) => {
    exigirModulo(c.get("marco").empresa, "contabilidad");
    if (c.get("marco").usuario.rol === "vendedor") return c.redirect("/", 302);
    await next();
  });
}

const cobra = (c: C) => (VALIDAN as readonly string[]).includes(c.get("marco").usuario.rol);
const pag = (c: C, titulo: string, ruta: string, cuerpo: Html, status = 200) =>
  html(c, pagina(c.get("marco"), { titulo, activo: "contabilidad", ruta, migas: ruta === "/dinero" ? [{ etiqueta: "Mi dinero" }] : [{ etiqueta: "Mi dinero", ruta: "/dinero" }, { etiqueta: titulo }], cuerpo }), status);

interface Resumen {
  banco_texto: string; caja: number; caja_texto: string;
  le_deben: { facturas: number; monto_texto: string; vencido: number; vencido_texto: string };
  por_pagar: { gastos: number; monto_texto: string };
  por_identificar: { total: number; entradas: number; salidas: number };
  banco_hasta: string | null; cargado_en: number | null;
}

const facturasTexto = (s: Sugerencia) => h`${s.facturas.map((f, i) => h`${i ? ", " : ""}<a href="/facturas/${f.id}" class="mono">${f.numero}</a>`)}${s.facturas.length === 1 ? ` (debe ${s.facturas[0]!.saldo_texto})` : ` (${s.facturas.length} facturas)`}`;
const botonCobrar = (m: MovimientoSugerido, s: Sugerencia, principal: boolean) => h`<form method="post" action="/dinero/${m.id}/cobrar">${s.facturas.map((f) => h`<input type="hidden" name="facturas" value="${f.id}">`)}
  <button class="btn ${principal ? "btn-primario" : ""}" data-ocupado="Cobrando…">${ico("check", 16)} ${principal ? "Sí, cobrar" : `Es de ${s.cliente}`}</button></form>`;

/** Un depósito con lo que el sistema cree que es. */
function deposito(m: MovimientoSugerido, puede: boolean): Html {
  const s = m.sugerencias[0];
  const libro = m.en_libros[0];
  const parcial = s && s.facturas.length === 1 && m.monto < s.facturas[0]!.saldo;
  return h`<article class="tarjeta movimiento">
    <div class="mov-monto"><b>${m.monto_texto}</b><span class="ayuda-texto">${m.fecha}</span></div>
    <div class="mov-que"><span>${m.descripcion}</span>${m.referencia ? h` <span class="apagado mono" style="font-size:12px">${m.referencia}</span>` : ""}
      ${libro
        ? h`<div class="mov-sugerencia">${ico("link", 16)} <span>Ya está registrado: ${libro.concepto} (${libro.fecha}).</span></div>`
        : s
          ? h`<div class="mov-sugerencia ${s.confianza}">${ico("lightbulb", 16)} <span>${s.confianza === "alta" ? "Es el pago de" : "Puede ser de"} <a href="/contactos/${s.contacto_id}"><b>${s.cliente}</b></a>, ${facturasTexto(s)}${parcial ? h` · <b>pago parcial</b>` : ""}<small>${s.porque.join(" · ")}</small></span></div>`
          : h`<div class="mov-sugerencia">${ico("circle-help", 16)} <span>Ninguna factura por cobrar cuadra con este depósito.</span></div>`}
    </div>
    ${puede ? h`<div class="acciones">
      ${libro ? h`<form method="post" action="/dinero/${m.id}/unir"><input type="hidden" name="linea_id" value="${libro.linea_id}"><button class="btn btn-primario" data-ocupado="Uniendo…">${ico("check", 16)} Sí, es ese</button></form>` : s && s.confianza !== "baja" ? botonCobrar(m, s, true) : ""}
      <a class="btn" href="/dinero/${m.id}">${s || libro ? "Es otra cosa" : "Decir qué es"}</a>
    </div>` : ""}
  </article>`;
}

const selectorCategoria = (idc: string) => h`<select name="categoria" id="${idc}" aria-label="Categoría del gasto" required><option value="">¿En qué se fue?</option>${CATEGORIAS_GASTO.map(([k, t]) => h`<option value="${k}">${t}</option>`)}</select>`;

function salida(m: MovimientoSugerido): Html {
  const g = m.gastos[0];
  const libro = m.en_libros[0];
  return h`<article class="tarjeta movimiento">
    <div class="mov-monto"><b class="sale">${m.monto_texto}</b><span class="ayuda-texto">${m.fecha}</span></div>
    <div class="mov-que"><span>${m.descripcion}</span>
      ${libro ? h`<div class="mov-sugerencia">${ico("link", 16)} <span>Ya está registrado: ${libro.concepto} (${libro.fecha}).</span></div>`
        : g ? h`<div class="mov-sugerencia media">${ico("lightbulb", 16)} <span>Puede ser <a href="/gastos/${g.id}"><b>${g.descripcion}</b></a>${g.proveedor ? ` de ${g.proveedor}` : ""}, que estaba por pagar.</span></div>` : ""}
    </div>
    <div class="acciones">
      ${libro
        ? h`<form method="post" action="/dinero/${m.id}/unir"><input type="hidden" name="linea_id" value="${libro.linea_id}"><button class="btn btn-primario" data-ocupado="Uniendo…">${ico("check", 16)} Sí, es ese</button></form>`
        : g
          ? h`<form method="post" action="/dinero/${m.id}/pagado"><input type="hidden" name="gasto_id" value="${g.id}"><button class="btn btn-primario" data-ocupado="Guardando…">${ico("check", 16)} Sí, pagué eso</button></form>`
          : h`<form method="post" action="/dinero/${m.id}/gasto" class="acciones">${selectorCategoria(`cat-${m.id}`)}<label class="check"><input type="checkbox" name="con_itbms" value="1"> <span>Trae ITBMS</span></label><button class="btn btn-primario" data-ocupado="Guardando…">${ico("check", 16)} Es un gasto</button></form>`}
      <a class="btn" href="/contabilidad/banco/${m.id}">Otra cosa</a>
    </div>
  </article>`;
}

function subir(abierto: boolean): Html {
  return h`<details class="tarjeta" ${abierto ? raw("open") : ""}><summary>${ico("upload", 16)} Subir los movimientos del banco</summary>
    <form method="post" action="/dinero/subir" class="subir" enctype="multipart/form-data" data-hx-boost="false">
      <label class="zona" data-zona><input type="file" name="archivo" accept=".xlsx,.xls,.csv,.txt,.pdf,image/*" aria-label="Archivo o foto del banco">
        ${ico("file-text", 28)}<b data-zona-nombre>Toque para escoger, o arrastre el archivo aquí</b><span class="ayuda-texto">Excel, CSV o PDF del banco, o una captura de la banca en línea o del aviso de Yappy</span></label>
      <details><summary class="ayuda-texto" style="cursor:pointer;min-height:44px;display:flex;align-items:center">O pegue el texto del aviso</summary>
        <div class="campo"><label class="sr-only" for="f-texto-banco">Texto del aviso</label><textarea id="f-texto-banco" name="texto" placeholder="Pegue aquí el correo o el mensaje del banco"></textarea></div></details>
      <div class="acciones"><button class="btn btn-primario" data-ocupado="Leyendo… puede tardar un minuto">${ico("upload", 16)} Leer</button><span class="ayuda-texto">Lo que ya estaba no se repite. Las fotos y los PDF los lee la IA y usted los revisa antes de guardar.</span></div>
    </form></details>`;
}

dinero.get("/dinero", async (c) => {
  // Primero el resumen: si hay que poner los libros al día, se hace una sola vez.
  const r = datosDe<Resumen>(await correrAccion(c, "dinero.resumen", {}));
  if (!r) return c.redirect("/", 302);
  const ms = r.por_identificar.total ? datosDe<{ movimientos: MovimientoSugerido[] }>(await correrAccion(c, "banco.sugerencias", { limite: 40 }))?.movimientos ?? [] : [];
  const entran = ms.filter((m) => m.monto > 0), salen = ms.filter((m) => m.monto < 0);
  const asienta = ["contador", "gerencia", "administrador"].includes(c.get("marco").usuario.rol);
  const inicial = asienta ? await uno<{ n: number }>(c.get("db"), "SELECT COUNT(*) AS n FROM asientos WHERE origen_tipo = 'saldo_inicial' AND origen_id = 'banco'") : null;
  const pedirSaldo = asienta && !inicial?.n ? h`<section class="tarjeta" id="saldo-inicial" aria-labelledby="t-saldo">
      <div class="tarjeta-titulo" id="t-saldo">${ico("landmark", 18)} ¿Cuánto tenía en el banco al empezar?</div>
      <p class="ayuda-texto">Lo que había en su cuenta el día que empezó a usar el sistema. Sin esto, «En el banco» arranca en cero y puede salir en negativo aunque usted tenga dinero. Se pone una sola vez.</p>
      <form method="post" action="/dinero/saldo-inicial" class="acciones" style="align-items:flex-end;margin-top:10px">
        ${campo({ nombre: "monto", etiqueta: "Saldo ($)", inputmode: "decimal", requerido: true, placeholder: "0.00" })}
        ${campo({ nombre: "fecha", etiqueta: "Ese día fue", tipo: "date", valor: hoyPanama() })}
        <button class="btn btn-primario" data-ocupado="Guardando…">${ico("save", 16)} Guardar saldo</button>
      </form>
    </section>` : "";
  const cuerpo = h`<div class="contadores tres">
      <a class="contador" href="/contabilidad/banco"><span class="que">${ico("landmark", 16)} En el banco</span><span class="num">${r.banco_texto}</span><span class="ayuda-texto">Según lo registrado${r.banco_hasta ? ` · movimientos hasta el ${r.banco_hasta}` : ""}${r.caja ? ` · en caja ${r.caja_texto}` : ""}</span></a>
      <a class="contador" href="/facturas/por-cobrar"><span class="que">${ico("hand-coins", 16)} Le deben</span><span class="num">${r.le_deben.monto_texto}</span><span class="ayuda-texto">${r.le_deben.facturas} factura${r.le_deben.facturas === 1 ? "" : "s"}${r.le_deben.vencido ? h` · <b class="rojo">${r.le_deben.vencido_texto} vencido</b>` : ""}</span></a>
      <a class="contador" href="/gastos?estado=por_pagar"><span class="que">${ico("wallet", 16)} Por pagar</span><span class="num">${r.por_pagar.monto_texto}</span><span class="ayuda-texto">${r.por_pagar.gastos} gasto${r.por_pagar.gastos === 1 ? "" : "s"}</span></a>
    </div>
    ${r.le_deben.vencido && cobra(c) ? h`<div class="acciones"><a class="btn" href="/facturas/recordar">${ico("bell", 16)} Recordarles a los atrasados</a></div>` : ""}
    ${pedirSaldo}
    ${subir(!r.cargado_en)}
    ${r.cargado_en && !ms.length ? vacio("party-popper", "Todo identificado", `Lo último se cargó ${cuando(r.cargado_en)}. Cuando tenga movimientos nuevos, súbalos arriba.`) : ""}
    ${entran.length ? h`<h2 class="seccion">Entró dinero: ¿de quién es? <span class="n">${r.por_identificar.entradas}</span></h2><div class="pila">${entran.map((m) => deposito(m, cobra(c)))}</div>` : ""}
    ${salen.length ? h`<h2 class="seccion">Salió dinero: ¿en qué se fue? <span class="n">${r.por_identificar.salidas}</span></h2><div class="pila">${salen.map(salida)}</div>` : ""}
    ${r.por_identificar.total > ms.length ? h`<p class="ayuda-texto">Se muestran ${ms.length} de ${r.por_identificar.total}. Al resolver estos, salen los demás.</p>` : ""}`;
  return pag(c, "Mi dinero", "/dinero", cuerpo);
});

// ── Subir ──────────────────────────────────────────────────────────────────
type FilaLeida = { fecha: string; descripcion: string; referencia: string; monto: number; monto_texto: string; repetido: boolean };

function hecho(c: C, d: { nuevas: number; repetidas: number; conciliados_solos: number; avisos: string[] }): Response {
  avisar(c, d.nuevas ? `${d.nuevas} movimiento${d.nuevas === 1 ? "" : "s"} nuevo${d.nuevas === 1 ? "" : "s"}${d.repetidas ? ` (${d.repetidas} ya estaban)` : ""}.${d.conciliados_solos ? ` ${d.conciliados_solos} se unieron solos con lo que ya estaba registrado.` : ""}${d.avisos.length ? ` ${d.avisos.length} línea(s) no se pudieron leer.` : ""}` : "Todo eso ya estaba cargado: no se repitió nada.");
  return ir(c, "/dinero");
}

dinero.post("/dinero/saldo-inicial", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "banco.saldo_inicial", { monto: txt(b, "monto") ?? "", ...(txt(b, "fecha") ? { fecha: txt(b, "fecha") } : {}) });
  avisar(c, r.ok ? "Saldo inicial guardado. «En el banco» ya parte de ahí." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/dinero");
});

dinero.post("/dinero/subir", async (c) => {
  const b = await formulario(c);
  const f = b.archivo;
  const archivo = f instanceof File && f.size > 0 ? f : null;
  const texto = txt(b, "texto") ?? "";
  const fallo = (m: string) => {
    avisar(c, m, "bad");
    return ir(c, "/dinero");
  };
  if (!archivo && texto.length < 8) return fallo("Escoja un archivo o pegue el texto del aviso.");
  if (archivo && archivo.size > 8_000_000) return fallo("El archivo pesa más de 8 MB.");
  const nombre = archivo?.name.slice(0, 120) || "Texto pegado";
  const r = await correrAccion(c, "banco.leer_archivo", archivo ? { archivo_base64: b64(new Uint8Array(await archivo.arrayBuffer())) } : { texto });
  const d = datosDe<{ origen: "archivo" | "ia"; filas: FilaLeida[]; avisos: string[] }>(r);
  if (!d) return fallo(r.ok ? "No se pudo leer." : r.mensaje);
  if (d.origen === "archivo") {
    // El Excel o el CSV del banco es exacto: entra de una vez.
    const i = await correrAccion(c, "banco.importar", { nombre, filas: d.filas.slice(0, 2000).map((x) => ({ fecha: x.fecha, descripcion: x.descripcion, referencia: x.referencia, monto: (x.monto / 100).toFixed(2) })) });
    const di = datosDe<{ nuevas: number; repetidas: number; conciliados_solos: number; avisos: string[] }>(i);
    return di ? hecho(c, { ...di, avisos: d.avisos }) : fallo(i.ok ? "Quedó por confirmar." : i.mensaje);
  }
  const repetidos = d.filas.filter((x) => x.repetido).length;
  const cuerpo = h`${aviso(h`Esto fue lo que leí. <b>Compárelo con su foto o su PDF</b>, corrija lo que haga falta y guarde. Lo que salió va con signo menos.`, "info")}
    ${d.avisos.length ? aviso(h`${d.avisos.map((a) => h`${a}<br>`)}`, "warn") : ""}
    ${repetidos ? aviso(`${repetidos} parece que ya ${repetidos === 1 ? "está" : "están"} en el sistema: ${repetidos === 1 ? "va" : "van"} sin marcar.`, "warn") : ""}
    <form method="post" action="/dinero/guardar" class="pila"><input type="hidden" name="nombre" value="${nombre}">
      <div class="tabla"><table class="tablecards revisar" style="width:100%;border-collapse:collapse">
        <thead><tr><th>Guardar</th><th>Fecha</th><th>Descripción</th><th>Referencia</th><th class="num">Monto ($)</th></tr></thead>
        <tbody>${d.filas.map((x, i) => h`<tr>
          <td data-label="Guardar"><label class="check"><input type="checkbox" name="si" value="${i}" ${x.repetido ? "" : raw("checked")} aria-label="Guardar la fila ${i + 1}">${x.repetido ? insignia("Ya está", "warn") : ""}</label></td>
          <td data-label="Fecha"><input type="date" name="f_fecha" value="${x.fecha}" aria-label="Fecha"></td>
          <td data-label="Descripción"><input name="f_desc" value="${x.descripcion}" aria-label="Descripción"></td>
          <td data-label="Referencia"><input name="f_ref" value="${x.referencia}" aria-label="Referencia"></td>
          <td data-label="Monto"><input name="f_monto" value="${(x.monto / 100).toFixed(2)}" inputmode="decimal" aria-label="Monto" class="mono" style="text-align:right"></td></tr>`)}</tbody></table></div>
      <div class="acciones"><button class="btn btn-primario" data-ocupado="Guardando…">${ico("check", 16)} Está bien, guardar</button><a class="btn" href="/dinero">No guardar nada</a></div>
    </form>`;
  return pag(c, "Revise lo que leí", "/dinero/subir", cuerpo);
});

dinero.post("/dinero/guardar", async (c) => {
  const b = await formulario(c);
  const si = new Set(valores(b, "si").map(Number));
  const fecha = valores(b, "f_fecha"), desc = valores(b, "f_desc"), ref = valores(b, "f_ref"), monto = valores(b, "f_monto");
  const filas = fecha.map((f, i) => ({ fecha: f, descripcion: desc[i] || "(sin descripción)", referencia: ref[i] ?? "", monto: monto[i] ?? "" })).filter((_, i) => si.has(i));
  if (!filas.length) {
    avisar(c, "No marcó ninguno: no se guardó nada.", "bad");
    return ir(c, "/dinero");
  }
  const r = await correrAccion(c, "banco.importar", { nombre: txt(b, "nombre"), origen: "ia", filas });
  const d = datosDe<{ nuevas: number; repetidas: number; conciliados_solos: number; avisos: string[] }>(r);
  if (d) return hecho(c, d);
  // Lo que corrigió no se pierde: con «Atrás» vuelve a la tabla.
  return html(c, paginaSuelta("No se guardó", h`<div class="tarjeta pila" style="max-width:32rem;margin:10dvh auto">${aviso(r.ok ? "Quedó por confirmar." : r.mensaje, "bad")}<button class="btn btn-primario" onclick="history.back()">Volver a corregir</button></div>`, c.get("marco").empresa.color_acento), 422);
});

// ── Un depósito: decir qué es ──────────────────────────────────────────────
dinero.get("/dinero/:id", async (c) => {
  const mid = c.req.param("id");
  const m = datosDe<{ movimientos: MovimientoSugerido[] }>(await correrAccion(c, "banco.sugerencias", { id: mid }))?.movimientos[0];
  if (!m) return c.notFound();
  if (m.estado !== "pendiente" || m.monto < 0) return c.redirect(`/contabilidad/banco/${m.id}`, 302);
  const q = (c.req.query("q") ?? "").trim().slice(0, 80);
  const abiertas = datosDe<{ total: number; filas: { id: string; numero: string; cliente: string; vence: string; saldo: number }[] }>(await correrAccion(c, "facturas.buscar", { vista: "por_cobrar", ...(q ? { texto: q } : {}), orden: "cliente", por_pagina: 100 })) ?? { total: 0, filas: [] };
  const otras = m.sugerencias.slice(0, 4);
  const cuerpo = h`<section class="tarjeta movimiento"><div class="mov-monto"><b>${m.monto_texto}</b><span class="ayuda-texto">${m.fecha}</span></div><div class="mov-que">${m.descripcion}${m.referencia ? h` <span class="apagado mono">${m.referencia}</span>` : ""}</div></section>
    ${otras.length && cobra(c) ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("lightbulb", 18)} Puede ser</div><div class="pila">${otras.map((s) => h`<div class="mov-opcion"><span><b>${s.cliente}</b>, ${facturasTexto(s)}<small class="ayuda-texto"> ${s.porque.join(" · ")}</small></span>${botonCobrar(m, s, false)}</div>`)}</div></section>` : ""}
    ${cobra(c) ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("receipt-text", 18)} O escoja la factura</div>
      <form class="buscar" method="get" action="/dinero/${m.id}" role="search"><input name="q" value="${q}" placeholder="Cliente o número de factura" aria-label="Buscar la factura"><button class="btn btn-icono" aria-label="Buscar">${ico("search", 18)}</button></form>
      ${abiertas.filas.length
        ? h`<form method="post" action="/dinero/${m.id}/cobrar" class="pila" id="varias" data-marcar style="margin-top:12px"><div class="lista-escoger">${abiertas.filas.map((f) => h`<label class="check"><input type="checkbox" name="facturas" value="${f.id}"><span><b>${f.cliente}</b> <span class="mono">${f.numero}</span><small class="ayuda-texto"> vence ${f.vence}</small></span><b class="mono">${formatoDinero(f.saldo)}</b></label>`)}</div>
          <p class="ayuda-texto">Si el depósito pagó varias del mismo cliente, márquelas todas. Si es menos que la factura, queda como pago parcial.</p>
          <div class="acciones"><button class="btn btn-primario" data-con-marcadas data-ocupado="Cobrando…">${ico("check", 16)} Cobrar con este depósito</button></div></form>`
        : h`<p class="ayuda-texto" style="margin-top:12px">${q ? "Nadie con ese nombre debe nada." : "No hay facturas por cobrar."}</p>`}
    </section>` : ""}
    <section class="tarjeta"><div class="tarjeta-titulo">${ico("circle-help", 18)} No es de una factura</div><div class="acciones">
      <a class="btn" href="/facturas/nueva">${ico("plus", 16)} Todavía no le facturé: hacer la factura</a>
      <a class="btn" href="/contabilidad/banco/${m.id}">Es un préstamo, un aporte u otra cosa</a></div></section>`;
  return pag(c, "¿De quién es este depósito?", `/dinero/${m.id}`, cuerpo);
});

async function volver(c: C, r: Awaited<ReturnType<typeof correrAccion>>, ok: (d: Record<string, unknown>) => string): Promise<Response> {
  if (r.ok && "porConfirmar" in r) avisar(c, `Quedó por confirmar: ${r.porConfirmar.resumen}`);
  else avisar(c, r.ok ? ok(r.datos as Record<string, unknown>) : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/dinero");
}
const mov = (c: C) => c.req.param("id") ?? "";

dinero.post("/dinero/:id/cobrar", async (c) => {
  const facturas = valores(await formulario(c), "facturas").filter(Boolean);
  return volver(c, await correrAccion(c, "banco.cobrar", { id: mov(c), facturas }), (d) => {
    const ks = d.cobros as { factura: string }[];
    return `Cobrado: ${d.monto_texto as string} de ${d.cliente as string} (${ks.map((k) => k.factura).join(", ")})${d.parcial ? ". Quedó como pago parcial." : "."}`;
  });
});
dinero.post("/dinero/:id/unir", async (c) => {
  const b = await formulario(c);
  return volver(c, await correrAccion(c, "banco.conciliar", { id: mov(c), linea_id: txt(b, "linea_id") ?? "" }), () => "Listo: ese movimiento ya está identificado.");
});
dinero.post("/dinero/:id/pagado", async (c) => {
  const b = await formulario(c);
  return volver(c, await correrAccion(c, "banco.pagar_gasto", { id: mov(c), gasto_id: txt(b, "gasto_id") ?? "" }), (d) => `Gasto ${d.gasto as string} pagado.`);
});
dinero.post("/dinero/:id/gasto", async (c) => {
  const b = await formulario(c);
  return volver(c, await correrAccion(c, "banco.registrar_gasto", { id: mov(c), categoria: txt(b, "categoria") ?? "", con_itbms: marcado(b, "con_itbms") }), () => "Gasto registrado.");
});
