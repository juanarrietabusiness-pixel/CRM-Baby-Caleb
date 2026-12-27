import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { Ctx } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import { hoyPanama, id as nuevoId, jsonSeguro, todos, uno } from "../nucleo/db";
import { NOMBRE_ROL } from "../nucleo/roles";
import { descifrar } from "../seguridad/cripto";
import { separarAdjunto } from "../nucleo/adjuntos";
import { accionesPara, ejecutarAccion } from "../acciones/ejecutar";
import { esSensible, nombreMcp, type Accion } from "../acciones/registro";
import { buscarEnGuia } from "../ui/guia";
import { explicarPantalla, rutaPermitida } from "../ui/mapa";
import { MODELO_POR_DEFECTO } from "../bot/cerebro";
import { decir, loQueVende } from "../nucleo/giro";
import { anotarUso } from "../nucleo/ia";

/**
 * EL AGENTE: un solo asistente interno que trabaja con las mismas acciones
 * que el panel y MCP.
 *
 *  · Ve solo los módulos encendidos y lo que el ROL de quien le habla permite
 *    (actúa en nombre de esa persona, por el canal «agente»).
 *  · Lo sensible (mandar algo a un cliente, aprobar, cobrar) NO lo hace: queda
 *    por confirmar y le llega a Gerencia con botones en Telegram.
 *  · Con el freno de emergencia puesto, solo lee.
 *  · Todo queda escrito (agente_mensajes, que no se edita) y cada llamada a la
 *    IA anota sus tokens y su costo (ia_consumo).
 *
 * Para no meter 200 herramientas en cada llamada, la IA tiene dos:
 * `buscar_herramientas` (devuelve las que sirven, con sus datos) y
 * `usar_herramienta` (corre una por su nombre). En el prompt va la lista de
 * nombres y títulos, que es corta.
 */

export interface LlamadaHerramienta {
  id: string;
  nombre: "buscar_herramientas" | "usar_herramienta" | "mostrar_boton";
  argumentos: Record<string, unknown>;
}

export interface PasoCerebro {
  texto: string;
  llamadas: LlamadaHerramienta[];
  uso?: { modelo: string; entrada: number; salida: number };
  /** Para el cerebro de Claude: el contenido tal cual, que se devuelve sin tocar en la siguiente vuelta. */
  crudo?: unknown;
}

export interface ResultadoHerramienta {
  id: string;
  contenido: string;
}

export interface CerebroAgente {
  nombre: string;
  /** Una vuelta: con lo dicho hasta ahora y los resultados de la vuelta anterior. */
  pensar(e: { sistema: string; conBotones?: boolean; historial: { autor: "persona" | "agente"; texto: string }[]; pasos: { paso: PasoCerebro; resultados: ResultadoHerramienta[] }[] }): Promise<PasoCerebro>;
}

export const MAX_VUELTAS = 8;

/** Precios por millón de tokens (USD, entrada / salida), lista de precios de Anthropic al 2026-11. */

// ── Las herramientas que ve la IA ──────────────────────────────────────────
function catalogoTexto(acciones: Accion[], emp: Empresa): string {
  return acciones.map((a) => `- ${nombreMcp(a.id)}: ${decir(emp.modo, a.titulo)}${esSensible(a, emp) ? " (queda por confirmar)" : ""}`).join("\n");
}

function fichaHerramienta(a: Accion, emp?: Empresa) {
  return {
    nombre: nombreMcp(a.id),
    titulo: a.titulo,
    descripcion: emp ? decir(emp.modo, a.descripcion) : a.descripcion,
    cambia_algo: a.escribe,
    queda_por_confirmar: emp ? esSensible(a, emp) : !!a.sensible || !!a.aprobacion,
    datos: z.toJSONSchema(a.entrada, { io: "input", unrepresentable: "any" }),
  };
}

export function buscarHerramientas(acciones: Accion[], texto: string, limite = 8, emp?: Empresa) {
  const palabras = texto
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9_]+/)
    .filter((p) => p.length > 2);
  const plano = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const puntaje = (a: Accion) => {
    const nombre = plano(nombreMcp(a.id));
    const resto = plano(`${a.titulo} ${a.descripcion}`);
    return palabras.reduce((s, p) => s + (nombre.includes(p) ? 3 : 0) + (resto.includes(p) ? 1 : 0), 0);
  };
  const exacta = acciones.find((a) => nombreMcp(a.id) === texto.trim() || a.id === texto.trim());
  const lista = exacta ? [exacta] : acciones.map((a) => [a, puntaje(a)] as const).filter(([, n]) => n > 0).sort((x, y) => y[1] - x[1]).slice(0, limite).map(([a]) => a);
  return lista.map((a) => fichaHerramienta(a, emp));
}

/** Recorta un resultado para devolvérselo a la IA sin llenar la ventana. */
function recortar(v: unknown, max = 6000): string {
  const s = JSON.stringify(v ?? null);
  return s.length > max ? `${s.slice(0, max)}… (recortado)` : s;
}

export interface Enlace {
  ruta: string;
  texto: string;
}

async function correrHerramienta(ctx: Ctx, acciones: Accion[], ll: LlamadaHerramienta, emp?: Empresa): Promise<{ contenido: string; herramienta: string | null; resultado: unknown; enlace?: Enlace }> {
  if (ll.nombre === "mostrar_boton" && emp) {
    const ruta = rutaPermitida(String(ll.argumentos.ruta ?? ""), { rol: ctx.usuario.rol, empresa: emp, plataforma: ctx.empresa.plataforma });
    if (!ruta) return { contenido: recortar({ ok: false, mensaje: "Esa pantalla no existe o su puesto no la abre. Use la ruta que devuelve guia_buscar." }), herramienta: null, resultado: { ok: false } };
    return { contenido: recortar({ ok: true, mensaje: "El botón sale debajo de su respuesta." }), herramienta: null, resultado: { ok: true }, enlace: { ruta, texto: String(ll.argumentos.texto || "Llévame ahí").slice(0, 60) } };
  }
  if (ll.nombre === "buscar_herramientas") {
    const r = buscarHerramientas(acciones, String(ll.argumentos.texto ?? ""), 8, emp);
    return { contenido: recortar(r.length ? r : { aviso: "No encontré herramientas con esas palabras. Pruebe con otras." }, 12000), herramienta: null, resultado: { encontradas: r.map((x) => x.nombre) } };
  }
  const nombre = String(ll.argumentos.nombre ?? "");
  const a = acciones.find((x) => nombreMcp(x.id) === nombre || x.id === nombre);
  if (!a) return { contenido: recortar({ ok: false, mensaje: `No tiene la herramienta «${nombre}» (no existe, su módulo está apagado o su rol no la permite).` }), herramienta: nombre, resultado: { ok: false } };
  const r = await ejecutarAccion(ctx, a.id, ll.argumentos.argumentos ?? {});
  const salida = !r.ok
    ? { ok: false, mensaje: r.mensaje, campos: r.campos }
    : "porConfirmar" in r
      ? { ok: true, por_confirmar: true, mensaje: `Quedó POR CONFIRMAR: ${r.porConfirmar.resumen}. Gerencia lo aprueba en el panel o en Telegram; dígaselo así a la persona.` }
      : { ok: true, datos: separarAdjunto(r.datos).datos };
  return { contenido: recortar(salida), herramienta: a.id, resultado: !r.ok ? { ok: false, mensaje: r.mensaje } : "porConfirmar" in r ? { por_confirmar: r.porConfirmar.id } : { ok: true } };
}

export function sistemaAgente(emp: Empresa, ctx: Ctx, acciones: Accion[]): string {
  return [
    `Usted es el asistente interno de ${emp.nombre}. Habla con ${ctx.usuario.nombre} (${NOMBRE_ROL[ctx.usuario.rol]}), del equipo de la empresa, no con un cliente.`,
    "Hace el trabajo con herramientas del sistema: búsquelas con buscar_herramientas (le da sus datos) y córralas con usar_herramienta. Use solo lo que devuelven: nunca invente un monto, un precio, un cliente ni un número de documento.",
    "Lo marcado «queda por confirmar» no se hace solo: queda esperando a que Gerencia lo apruebe (en el panel o con un botón en Telegram). Cuando pase, dígalo claro.",
    "Si le falta un dato para hacer algo (a qué cliente, cuántos, qué artículo), pregúntelo en vez de suponer. Responda corto, en español de Panamá, sin markdown.",
    "Si preguntan cómo o dónde se hace algo, o para qué sirve un botón, use guia_buscar o guia_pantalla y conteste con los pasos de verdad: nunca invente un botón ni un menú. Si tiene mostrar_boton, ponga el botón que lleva a esa pantalla. Si es algo que usted puede hacer con sus herramientas, ofrézcalo o hágalo si ya se lo pidieron.",
    `${loQueVende(emp.modo)} Hoy es ${hoyPanama(ctx.ahora)}. Módulos encendidos: ${emp.encendidos.map((m) => m.nombre).join(", ")}.`,
    `Herramientas que puede usar (nombre: qué hace):\n${catalogoTexto(acciones, emp)}`,
  ].join("\n\n");
}

// ── Cerebros ──────────────────────────────────────────────────────────────
/**
 * El cerebro simulado: sin IA ni costo. Entiende dos órdenes para quien quiera
 * usar el agente sin llave (y para las pruebas):
 *   /buscar <palabras>              → busca herramientas
 *   /usar <herramienta> {json}      → corre una herramienta
 * Cualquier otra cosa la contesta con la Guía.
 */
export function cerebroSimulado(guia?: (t: string) => { titulo: string; como: string }[]): CerebroAgente {
  return {
    nombre: "simulado",
    async pensar(e) {
      const ultimo = e.pasos.at(-1);
      if (ultimo) {
        const r = ultimo.resultados.map((x) => x.contenido).join("\n");
        return { texto: r.length > 1500 ? `${r.slice(0, 1500)}…` : r, llamadas: [] };
      }
      const t = e.historial.at(-1)?.texto.trim() ?? "";
      const usar = /^\/usar\s+([a-z0-9_.]+)\s*([\s\S]*)$/i.exec(t);
      if (usar) {
        const argumentos = jsonSeguro<Record<string, unknown> | null>(usar[2]?.trim() || "{}", null);
        if (!argumentos) return { texto: "Los datos tienen que ir en JSON, por ejemplo: /usar contactos_buscar {\"texto\": \"Ana\"}", llamadas: [] };
        return { texto: "", llamadas: [{ id: nuevoId("ll"), nombre: "usar_herramienta", argumentos: { nombre: usar[1], argumentos } }] };
      }
      const buscar = /^\/buscar\s+(.+)$/i.exec(t);
      if (buscar) return { texto: "", llamadas: [{ id: nuevoId("ll"), nombre: "buscar_herramientas", argumentos: { texto: buscar[1] } }] };
      const g = guia ? guia(t).slice(0, 3) : [];
      const sugerencias = g.length ? `\n\nEsto puede servirle:\n${g.map((x) => `· ${x.titulo}: ${x.como}`).join("\n")}` : "";
      return {
        texto: `Para que entienda lo que me escribe, ponga la llave de IA en Conversaciones › Ajustes del bot. Mientras, puedo correr herramientas con /buscar <palabras> y /usar <herramienta> {datos}.${sugerencias}`,
        llamadas: [],
      };
    },
  };
}

const HERRAMIENTAS_CLAUDE: Anthropic.Beta.BetaToolUnion[] = [
  {
    name: "buscar_herramientas",
    description: "Busca herramientas del sistema por palabras (p. ej. «crear cotización», «cobros pendientes») y devuelve sus nombres, qué hacen y los datos que piden.",
    input_schema: { type: "object", properties: { texto: { type: "string", description: "Qué quiere hacer o el nombre exacto de la herramienta." } }, required: ["texto"] },
  },
  {
    name: "usar_herramienta",
    description: "Corre una herramienta del sistema por su nombre con sus datos. Antes de usar una que no conoce, búsquela para ver qué datos pide.",
    input_schema: {
      type: "object",
      properties: { nombre: { type: "string", description: "Nombre exacto de la herramienta (p. ej. ventas_crear)." }, argumentos: { type: "object", description: "Los datos que pide la herramienta." } },
      required: ["nombre", "argumentos"],
    },
  },
];

const MOSTRAR_BOTON: Anthropic.Beta.BetaToolUnion = {
  name: "mostrar_boton",
  description: "Pone debajo de su respuesta un botón que lleva a la persona a una pantalla del sistema. La ruta sale de guia_buscar (p. ej. /facturas/nueva) o es la ficha de algo que encontró (p. ej. /facturas/fac_…).",
  input_schema: { type: "object", properties: { ruta: { type: "string" }, texto: { type: "string", description: "Lo que dice el botón, corto (p. ej. «Llévame a facturar»)." } }, required: ["ruta", "texto"] },
};

export function cerebroClaude(llave: string, modelo: string): CerebroAgente {
  const client = new Anthropic({ apiKey: llave, maxRetries: 1, timeout: 60_000 });
  return {
    nombre: modelo,
    async pensar(e) {
      const mensajes: Anthropic.Beta.BetaMessageParam[] = [];
      for (const m of e.historial.slice(-16)) {
        const rol = m.autor === "persona" ? "user" : "assistant";
        const ultimo = mensajes.at(-1);
        if (!mensajes.length && rol === "assistant") continue;
        if (ultimo && ultimo.role === rol) ultimo.content = `${String(ultimo.content)}\n${m.texto}`;
        else mensajes.push({ role: rol, content: m.texto });
      }
      // Las vueltas de este turno van tal cual (con su razonamiento), seguidas de sus resultados.
      for (const p of e.pasos) {
        mensajes.push({ role: "assistant", content: p.paso.crudo as Anthropic.Beta.BetaContentBlockParam[] });
        mensajes.push({ role: "user", content: p.resultados.map((r) => ({ type: "tool_result" as const, tool_use_id: r.id, content: r.contenido })) });
      }
      const conRespaldo = !modelo.startsWith("claude-haiku");
      const r = await client.beta.messages.create({
        model: modelo,
        max_tokens: 8000,
        system: [{ type: "text", text: e.sistema, cache_control: { type: "ephemeral" } }],
        tools: e.conBotones ? [...HERRAMIENTAS_CLAUDE, MOSTRAR_BOTON] : HERRAMIENTAS_CLAUDE,
        output_config: { effort: "medium" },
        messages: mensajes,
        ...(conRespaldo ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      });
      const uso = { modelo: r.model ?? modelo, entrada: (r.usage.input_tokens ?? 0) + (r.usage.cache_read_input_tokens ?? 0) + (r.usage.cache_creation_input_tokens ?? 0), salida: r.usage.output_tokens ?? 0 };
      if (r.stop_reason === "refusal") return { texto: "No puedo ayudar con eso.", llamadas: [], uso };
      const texto = r.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
      const llamadas: LlamadaHerramienta[] =
        r.stop_reason === "tool_use"
          ? r.content.flatMap((b) => (b.type === "tool_use" && (b.name === "buscar_herramientas" || b.name === "usar_herramienta" || b.name === "mostrar_boton") ? [{ id: b.id, nombre: b.name, argumentos: (b.input ?? {}) as Record<string, unknown> }] : []))
          : [];
      return { texto: texto || (llamadas.length ? "" : r.stop_reason === "max_tokens" ? "Se me acabó el espacio para responder; pídamelo por partes." : ""), llamadas, uso, crudo: r.content };
    },
  };
}

/** El cerebro que toca según los ajustes de la empresa (la misma llave de IA del bot). */
export async function cerebroDeEmpresa(ctx: Ctx, emp: Empresa): Promise<CerebroAgente> {
  const guia = (t: string) => buscarEnGuia(t, { rol: ctx.usuario.rol, empresa: emp, plataforma: ctx.empresa.plataforma }).resultados;
  const a = (emp.ajustes.bot ?? {}) as { proveedor?: string; modelo?: string; llave?: string };
  if (a.proveedor === "anthropic" && a.llave) {
    try {
      return cerebroClaude(await descifrar(a.llave, ctx.env.OS_MASTER_KEY), a.modelo ?? MODELO_POR_DEFECTO);
    } catch {
      return cerebroSimulado(guia);
    }
  }
  return cerebroSimulado(guia);
}

/** ¿Tiene llave de IA? Sin ella, el ayudante contesta con la Guía. */
export const tieneCerebro = (emp: Empresa): boolean => {
  const a = (emp.ajustes.bot ?? {}) as { proveedor?: string; llave?: string };
  return a.proveedor === "anthropic" && !!a.llave;
};

/** Lo último que se habló en ese hilo, si es de esa persona. */
export async function ultimoDelHilo(ctx: Ctx, hilo: string, limite = 12): Promise<{ autor: "persona" | "agente"; texto: string }[]> {
  return (
    await todos<{ autor: "persona" | "agente"; texto: string }>(
      ctx.db,
      "SELECT m.autor, m.texto FROM agente_mensajes m JOIN agente_hilos h ON h.id = m.hilo_id WHERE h.id = ? AND h.usuario_id = ? AND m.autor IN ('persona', 'agente') AND m.texto <> '' ORDER BY m.creado_en DESC LIMIT ?",
      hilo,
      ctx.usuario.id,
      limite,
    )
  ).reverse();
}

// ── Una conversación ──────────────────────────────────────────────────────
export interface RespuestaAgente {
  hilo_id: string;
  texto: string;
  herramientas: { nombre: string; resultado: unknown }[];
  por_confirmar: string[];
  /** Botones «Llévame ahí» que puso el asistente (solo en el panel). */
  enlaces: Enlace[];
}

async function guardar(ctx: Ctx, hilo: string, m: { autor: "persona" | "agente" | "herramienta"; texto?: string; herramienta?: string | null; argumentos?: unknown; resultado?: unknown }) {
  await ctx.db
    .prepare("INSERT INTO agente_mensajes (id, hilo_id, autor, texto, herramienta, argumentos, resultado, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(nuevoId("agm"), hilo, m.autor, (m.texto ?? "").slice(0, 8000), m.herramienta ?? null, m.argumentos === undefined ? null : JSON.stringify(m.argumentos).slice(0, 8000), m.resultado === undefined ? null : JSON.stringify(m.resultado).slice(0, 4000), Date.now())
    .run();
}

/**
 * Le habla al agente. `ctx` es el de la PERSONA (su usuario y su rol); aquí
 * se cambia el canal a «agente» para que lo sensible quede por confirmar.
 */
export async function conversar(ctxPersona: Ctx, emp: Empresa, e: { hilo_id?: string; texto: string; canal?: "panel" | "telegram"; pantalla?: string }, cerebro?: CerebroAgente): Promise<RespuestaAgente> {
  const ctx: Ctx = { ...ctxPersona, canal: "agente" };
  let hilo = e.hilo_id ? await uno<{ id: string; usuario_id: string }>(ctx.db, "SELECT id, usuario_id FROM agente_hilos WHERE id = ?", e.hilo_id) : null;
  if (hilo && hilo.usuario_id !== ctx.usuario.id) hilo = null;
  const hiloId = hilo?.id ?? nuevoId("agh");
  if (!hilo) {
    await ctx.db
      .prepare("INSERT INTO agente_hilos (id, usuario_id, canal, titulo, creado_en, actualizado_en) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(hiloId, ctx.usuario.id, e.canal ?? "panel", e.texto.slice(0, 80), ctx.ahora, ctx.ahora)
      .run();
  }
  const historial = (await todos<{ autor: "persona" | "agente"; texto: string }>(ctx.db, "SELECT autor, texto FROM agente_mensajes WHERE hilo_id = ? AND autor IN ('persona', 'agente') AND texto <> '' ORDER BY creado_en DESC LIMIT 20", hiloId)).reverse();
  const aqui = e.pantalla ? explicarPantalla(e.pantalla, { rol: ctx.usuario.rol, empresa: emp, plataforma: ctx.empresa.plataforma }) : null;
  // Dónde está parada la persona va con su mensaje (no en las instrucciones, que se reusan) y no se guarda.
  const donde = aqui ? `[Está en la pantalla «${aqui.nombre}» (${e.pantalla}): ${aqui.para}${aqui.botones.length ? ` Botones: ${aqui.botones.map((b) => b.letrero ?? b.titulo).join("; ")}.` : ""}]\n` : "";
  historial.push({ autor: "persona", texto: donde + e.texto });
  await guardar(ctx, hiloId, { autor: "persona", texto: e.texto });

  const acciones = accionesPara(ctx, emp).filter((a) => a.modulo !== "agente");
  const sistema = sistemaAgente(emp, ctx, acciones);
  const c = cerebro ?? (await cerebroDeEmpresa(ctx, emp));
  const pasos: { paso: PasoCerebro; resultados: ResultadoHerramienta[] }[] = [];
  const usadas: RespuestaAgente["herramientas"] = [];
  const porConfirmar: string[] = [];
  const enlaces: Enlace[] = [];
  const conBotones = (e.canal ?? "panel") === "panel";
  let texto = "";
  for (let vuelta = 0; vuelta < MAX_VUELTAS; vuelta++) {
    let paso: PasoCerebro;
    try {
      paso = await c.pensar({ sistema, conBotones, historial, pasos });
    } catch (err) {
      texto = `No pude pensar la respuesta (${err instanceof Error ? err.message.slice(0, 120) : "error"}). Intente de nuevo en un momento.`;
      break;
    }
    if (paso.uso) {
      await anotarUso(ctx, "agente", paso.uso);
    }
    if (!paso.llamadas.length) {
      texto = paso.texto;
      break;
    }
    const resultados: ResultadoHerramienta[] = [];
    for (const ll of paso.llamadas) {
      const r = await correrHerramienta({ ...ctx, ahora: Date.now() }, acciones, ll, emp);
      resultados.push({ id: ll.id, contenido: r.contenido });
      if (r.enlace && !enlaces.some((x) => x.ruta === r.enlace!.ruta)) enlaces.push(r.enlace);
      if (r.herramienta) usadas.push({ nombre: r.herramienta, resultado: r.resultado });
      const cnf = (r.resultado as { por_confirmar?: string } | null)?.por_confirmar;
      if (cnf) porConfirmar.push(cnf);
      await guardar(ctx, hiloId, { autor: "herramienta", herramienta: ll.nombre === "usar_herramienta" ? r.herramienta ?? String(ll.argumentos.nombre ?? "") : ll.nombre, argumentos: ll.argumentos, resultado: r.resultado });
    }
    pasos.push({ paso, resultados });
    if (vuelta === MAX_VUELTAS - 1) texto = paso.texto || "Llegué al límite de pasos de una sola vez. Dígame si sigo.";
  }
  if (!texto) texto = "Listo.";
  await guardar(ctx, hiloId, { autor: "agente", texto });
  await ctx.db.prepare("UPDATE agente_hilos SET actualizado_en = ? WHERE id = ?").bind(Date.now(), hiloId).run();
  return { hilo_id: hiloId, texto, herramientas: usadas, por_confirmar: porConfirmar, enlaces };
}
