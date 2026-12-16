import { Hono } from "hono";
import type { App, C } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, txt } from "./comun";
import { h, ico } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, cuando, insignia, vacio } from "../ui/componentes";
import { exigirModulo } from "../nucleo/empresa";

/** El agente: una conversación con el asistente interno, su registro y el consumo de IA. */
export const agente = new Hono<App>();

for (const ruta of ["/agente", "/agente/*"]) {
  agente.use(ruta, async (c, next) => {
    exigirModulo(c.get("marco").empresa, "agente");
    await next();
  });
}

const mandan = (c: C) => ["gerencia", "administrador"].includes(c.get("marco").usuario.rol);
const migas = (x: string) => [{ etiqueta: "Agente", ruta: "/agente" }, { etiqueta: x }];

interface Mensaje {
  autor: "persona" | "agente" | "herramienta";
  texto: string;
  herramienta: string | null;
  resultado: string | null;
  creado_en: number;
}

agente.get("/agente", async (c) => {
  const hiloId = c.req.query("hilo");
  const hilos = datosDe<{ id: string; titulo: string; actualizado_en: number }[]>(await correrAccion(c, "agente.hilos", {})) ?? [];
  const hilo = hiloId ? datosDe<{ id: string; titulo: string; mensajes: Mensaje[] }>(await correrAccion(c, "agente.ver_hilo", { id: hiloId })) : null;
  const burbuja = (m: Mensaje) =>
    m.autor === "herramienta"
      ? h`<li class="apagado" style="font-size:12px">${ico("wrench", 14)} Usó <span class="mono">${m.herramienta ?? ""}</span>${m.resultado?.includes("por_confirmar") ? h` · ${insignia("Por confirmar", "warn")}` : ""}</li>`
      : h`<li class="tarjeta" style="margin:0;${m.autor === "persona" ? "background:var(--superficie-2, transparent)" : ""}"><b>${m.autor === "persona" ? "Usted" : "Agente"}</b><div style="white-space:pre-wrap">${m.texto}</div></li>`;
  const cuerpo = h`
    ${aviso("El agente trabaja con los módulos encendidos y con los permisos de su rol. Lo sensible (mandar documentos, cobros, pagos) queda por confirmar y Gerencia lo aprueba aquí o por Telegram.", "info")}
    ${hilo
      ? h`<ol style="list-style:none;padding:0;display:grid;gap:8px">${hilo.mensajes.map(burbuja)}</ol>`
      : hilos.length
        ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("history", 18)} Conversaciones</div><ul>${hilos.map((x) => h`<li><a href="/agente?hilo=${x.id}">${x.titulo}</a> <span class="apagado" style="font-size:12px">${cuando(x.actualizado_en)}</span></li>`)}</ul></section>`
        : vacio("bot", "Pídale algo al agente", "Por ejemplo: «arma una cotización para Ana con 2 consultas y mándasela».")}
    <form method="post" action="/agente" class="form tarjeta">
      ${hilo ? h`<input type="hidden" name="hilo_id" value="${hilo.id}">` : ""}
      <div class="campo ancho"><label for="f-texto">${hilo ? "Responder" : "¿Qué necesita?"}</label><textarea id="f-texto" name="texto" required maxlength="4000"></textarea></div>
      <div class="ancho acciones"><button class="btn btn-primario">${ico("send", 16)} Enviar</button>${hilo ? h`<a class="btn" href="/agente">Nueva conversación</a>` : ""}</div>
    </form>`;
  return html(c, pagina(c.get("marco"), { titulo: hilo?.titulo ?? "Agente", activo: "agente", ruta: "/agente", migas: migas(hilo ? "Conversación" : "Hablar"), cuerpo }));
});

agente.post("/agente", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "agente.conversar", { texto: txt(b, "texto") ?? "", ...(txt(b, "hilo_id") ? { hilo_id: txt(b, "hilo_id") } : {}) });
  const d = datosDe<{ hilo_id: string; por_confirmar: string[] }>(r);
  if (!d) {
    avisar(c, r.ok ? "Listo." : r.mensaje, "bad");
    return ir(c, "/agente");
  }
  if (d.por_confirmar.length) avisar(c, "Algo quedó por confirmar: Gerencia lo aprueba en Ajustes › Por confirmar o por Telegram.");
  return ir(c, `/agente?hilo=${d.hilo_id}`);
});

agente.get("/agente/registro", async (c) => {
  if (!mandan(c)) return c.redirect("/agente", 302);
  const filas = datosDe<{ herramienta: string; argumentos: string; resultado: string; creado_en: number; hilo_id: string; persona: string | null }[]>(await correrAccion(c, "agente.registro", { limite: 100 })) ?? [];
  const cuerpo = filas.length
    ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
        <thead><tr><th>Cuándo</th><th>Quién pidió</th><th>Herramienta</th><th>Resultado</th></tr></thead>
        <tbody>${filas.map((f) => h`<tr><td data-label="Cuándo">${cuando(f.creado_en)}</td><td data-label="Quién">${f.persona ?? "—"}</td>
          <td data-label="Herramienta" class="mono"><a href="/agente?hilo=${f.hilo_id}">${f.herramienta}</a></td>
          <td data-label="Resultado">${f.resultado?.includes("por_confirmar") ? insignia("Por confirmar", "warn") : f.resultado?.includes('"ok":false') ? insignia("Falló", "bad") : insignia("Hecho", "ok")}</td></tr>`)}</tbody></table></div>`
    : vacio("list", "El agente aún no ha usado herramientas");
  return html(c, pagina(c.get("marco"), { titulo: "Registro del agente", activo: "agente", ruta: "/agente/registro", migas: migas("Registro"), cuerpo }));
});

agente.get("/agente/consumo", async (c) => {
  if (!mandan(c)) return c.redirect("/agente", 302);
  const d = datosDe<{ filas: { mes: string; uso: string; modelo: string; llamadas: number; entrada: number; salida: number; costo_micro: number }[]; total_micro: number }>(await correrAccion(c, "ia.consumo", {})) ?? { filas: [], total_micro: 0 };
  const usd = (micro: number) => `$${(micro / 1_000_000).toFixed(2)}`;
  const cuerpo = h`${aviso(`Costo estimado con los precios de lista: ${usd(d.total_micro)} en los últimos 6 meses. Lo cobra su proveedor de IA a su llave.`, "info")}
    ${d.filas.length
      ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Mes</th><th>Uso</th><th>Modelo</th><th class="num">Llamadas</th><th class="num">Tokens entrada</th><th class="num">Tokens salida</th><th class="num">Costo</th></tr></thead>
          <tbody>${d.filas.map((f) => h`<tr><td data-label="Mes">${f.mes}</td><td data-label="Uso">${f.uso}</td><td data-label="Modelo" class="mono">${f.modelo}</td>
            <td data-label="Llamadas" class="num">${f.llamadas}</td><td data-label="Entrada" class="num">${f.entrada}</td><td data-label="Salida" class="num">${f.salida}</td><td data-label="Costo" class="num">${usd(f.costo_micro)}</td></tr>`)}</tbody></table></div>`
      : vacio("gauge", "Sin consumo todavía")}`;
  return html(c, pagina(c.get("marco"), { titulo: "Consumo de IA", activo: "agente", ruta: "/agente/consumo", migas: migas("Consumo de IA"), cuerpo }));
});
