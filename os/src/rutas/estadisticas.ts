import { Hono } from "hono";
import type { App, C } from "./comun";
import { correrAccion, datosDe, html } from "./comun";
import { h, ico, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { vacio } from "../ui/componentes";
import { exigirModulo } from "../nucleo/empresa";
import { ErrorUsuario } from "../nucleo/errores";
import { hoyPanama } from "../nucleo/db";
import { formatoDinero } from "../nucleo/dinero";
import type { Rol } from "../nucleo/roles";

/** Estadísticas del año: lo mismo que `estadisticas_resumen` por MCP, en gráficas de barras de puro CSS. */
export const estadisticas = new Hono<App>();

for (const ruta of ["/estadisticas", "/estadisticas/*"]) {
  estadisticas.use(ruta, async (c, next) => {
    exigirModulo(c.get("marco").empresa, "estadisticas");
    await next();
  });
}

const VEN: readonly Rol[] = ["contador", "gerencia", "administrador"];

interface Resumen {
  anio: string;
  meses: { mes: string; etiqueta: string; ventas: number; cobrado: number; gastos: number; utilidad: number }[];
  totales: { ventas: number; cobrado: number; gastos: number; utilidad: number; facturas: number; ticket_promedio: number };
  clientes: { contacto_id: string; nombre: string; base: number; facturas: number }[];
  articulos: { articulo_id: string | null; nombre: string; base: number; cantidad: number }[];
  gastos_por_categoria: { categoria: string; nombre: string; monto: number }[];
  por_cobrar: { corriente: number; d30: number; d60: number; d90: number };
  ultimos_30_dias: { fecha: string; base: number }[];
  crm: { abiertas: number; ganadas: number; perdidas: number; valor_ganado: number; valor_abierto: number; conversaciones: number; atendidas_por_persona: number };
}

const dinero = formatoDinero;
const pct = (x: number, max: number) => (max > 0 ? Math.max(0, Math.min(100, Math.round((Math.abs(x) / max) * 1000) / 10)) : 0);

/** Barras horizontales: una fila por elemento, una o dos series. */
function barras(filas: { etiqueta: string; a: number; b?: number; enlace?: string }[], conB = false): Html {
  const max = Math.max(1, ...filas.flatMap((f) => [Math.abs(f.a), Math.abs(f.b ?? 0)]));
  return h`<ul class="grafica">${filas.map((f) => h`<li>
    <span class="apagado">${f.enlace ? h`<a href="${f.enlace}">${f.etiqueta}</a>` : f.etiqueta}</span>
    <span class="pista" role="img" aria-label="${f.etiqueta}: ${dinero(f.a)}${conB ? ` · ${dinero(f.b ?? 0)}` : ""}">
      <span class="relleno ${f.a < 0 ? "neg" : ""}" style="width:${pct(f.a, max)}%"></span>
      ${conB ? h`<span class="relleno b" style="width:${pct(f.b ?? 0, max)}%"></span>` : ""}
    </span>
    <span class="valor">${dinero(f.a)}</span>
  </li>`)}</ul>`;
}

estadisticas.get("/estadisticas", async (c: C) => {
  if (!VEN.includes(c.get("marco").usuario.rol)) throw new ErrorUsuario("Su rol no permite ver las estadísticas del negocio.", "prohibido");
  const hoy = hoyPanama();
  const anio = /^\d{4}$/.test(c.req.query("anio") ?? "") ? c.req.query("anio")! : hoy.slice(0, 4);
  const d = datosDe<Resumen>(await correrAccion(c, "estadisticas.resumen", { anio }));
  const anios = [Number(anio) - 1, Number(anio), Number(anio) + 1].map(String);
  const chips = h`<div class="chips" role="group" aria-label="Año">${anios.map((a) => h`<a class="chip" href="/estadisticas?anio=${a}" aria-current="${a === anio}">${a}</a>`)}</div>`;
  if (!d) throw new ErrorUsuario("No se pudieron leer las estadísticas.");
  const hayAlgo = d.totales.ventas || d.totales.gastos || d.totales.cobrado;
  const t = d.totales;
  const contadores = h`<div class="contadores">
    <div class="contador"><span class="etiqueta">Ventas sin ITBMS</span><b class="num">${dinero(t.ventas)}</b></div>
    <div class="contador"><span class="etiqueta">Cobrado</span><b class="num">${dinero(t.cobrado)}</b></div>
    <div class="contador"><span class="etiqueta">Gastos</span><b class="num">${dinero(t.gastos)}</b></div>
    <div class="contador"><span class="etiqueta">Utilidad</span><b class="num" style="color:${t.utilidad < 0 ? "var(--bad)" : "inherit"}">${dinero(t.utilidad)}</b></div>
    <div class="contador"><span class="etiqueta">Ticket promedio</span><b class="num">${dinero(t.ticket_promedio)}</b></div>
  </div>`;
  const pc = d.por_cobrar;
  const cuerpo = !hayAlgo
    ? h`${chips}${vacio("chart-column", `Aún no hay movimiento en ${anio}`, "En cuanto publique facturas y registre gastos, aquí verá el año mes por mes.")}`
    : h`${chips}${contadores}
      <section class="tarjeta"><div class="tarjeta-titulo">${ico("chart-column", 18)} Ventas y cobros por mes</div>
        <div class="leyenda"><span><i></i>Ventas sin ITBMS</span><span><i class="b"></i>Cobrado</span></div>
        ${barras(d.meses.map((m) => ({ etiqueta: m.etiqueta, a: m.ventas, b: m.cobrado, enlace: `/contabilidad?mes=${m.mes}` })), true)}
      </section>
      <section class="tarjeta"><div class="tarjeta-titulo">${ico("trending-up", 18)} Utilidad por mes</div>
        <p class="ayuda-texto">Sale de la contabilidad: es la misma del estado de resultados.</p>
        ${barras(d.meses.map((m) => ({ etiqueta: m.etiqueta, a: m.utilidad, enlace: `/contabilidad?mes=${m.mes}` })))}
      </section>
      ${d.clientes.length ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("users", 18)} Quién más compra</div>
        ${barras(d.clientes.map((k) => ({ etiqueta: k.nombre, a: k.base, enlace: `/contactos/${k.contacto_id}` })))}</section>` : ""}
      ${d.articulos.length ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("package", 18)} Lo que más se vende</div>
        ${barras(d.articulos.map((a) => ({ etiqueta: a.nombre, a: a.base })))}</section>` : ""}
      ${d.gastos_por_categoria.length ? h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("wallet", 18)} En qué se gasta</div>
        ${barras(d.gastos_por_categoria.map((g) => ({ etiqueta: g.nombre, a: g.monto })))}</section>` : ""}
      <section class="tarjeta"><div class="tarjeta-titulo">${ico("clock", 18)} Lo que le deben hoy</div>
        ${barras([
          { etiqueta: "Al día", a: pc.corriente },
          { etiqueta: "1–30 días vencido", a: pc.d30 },
          { etiqueta: "31–60 días", a: pc.d60 },
          { etiqueta: "Más de 60", a: pc.d90 },
        ])}
        <div class="acciones"><a class="btn" href="/facturas/por-cobrar">${ico("banknote", 16)} Ver quién debe</a></div>
      </section>
      <section class="tarjeta"><div class="tarjeta-titulo">${ico("message-circle", 18)} Ventas por chat</div>
        <dl class="datos">
          <div><dt>Oportunidades abiertas</dt><dd>${d.crm.abiertas} · <span class="mono">${dinero(d.crm.valor_abierto)}</span></dd></div>
          <div><dt>Ganadas</dt><dd>${d.crm.ganadas} · <span class="mono">${dinero(d.crm.valor_ganado)}</span></dd></div>
          <div><dt>Perdidas</dt><dd>${d.crm.perdidas}</dd></div>
          <div><dt>Conversaciones</dt><dd>${d.crm.conversaciones} (${d.crm.atendidas_por_persona} con una persona)</dd></div>
        </dl>
      </section>`;
  return html(c, pagina(c.get("marco"), { titulo: "Estadísticas", activo: "estadisticas", ruta: "/estadisticas", migas: [{ etiqueta: "Estadísticas", ruta: "/estadisticas" }, { etiqueta: anio }], cuerpo }));
});
