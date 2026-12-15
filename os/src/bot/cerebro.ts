import Anthropic from "@anthropic-ai/sdk";
import type { FichaEncontrada } from "./conocimiento";
import { palabrasDe, sinTildes } from "./conocimiento";

/**
 * El cerebro del bot: recibe la pregunta con lo que el motor ya juntó (fichas
 * publicadas y datos vivos leídos de las tablas) y devuelve el texto.
 *
 * Dos cerebros con la misma entrada y salida:
 *  · «simulado»: sin IA ni costo. Contesta con la ficha que mejor coincide y
 *    con el precio leído de la tabla; si no sabe, pasa a una persona. Es el que
 *    corre mientras la empresa no pone su llave, y el de las pruebas.
 *  · «anthropic»: Claude, con la llave de la empresa (cifrada en su base).
 *
 * Ninguno decide nada solo: lo que dicen pasa después por la guardia de salida.
 */

export interface DatoVivo {
  articulo_id: string;
  nombre: string;
  tipo: string;
  precio: number;
  con_impuesto: number;
  disponible: boolean;
}

export interface EntradaCerebro {
  empresa: string;
  descripcion: string;
  trato: "usted" | "tu";
  historial: { autor: string; texto: string }[];
  pregunta: string;
  fichas: FichaEncontrada[];
  datos: DatoVivo[];
  siempre: string[];
  pasarSi: string[];
}

export interface SalidaCerebro {
  texto: string;
  pasar: boolean;
  motivo?: string;
  sabia: boolean;
}

export interface ConfigCerebro {
  proveedor: "simulado" | "anthropic";
  modelo: string;
  llave?: string;
}

export const MODELO_POR_DEFECTO = "claude-opus-5-5";
export const MODELOS = [
  ["claude-opus-5-5", "Claude Opus 5.5 (el más capaz)"],
  ["claude-sonnet-5-5", "Claude Sonnet 5.5 (rápido y capaz)"],
  ["claude-haiku-5-5", "Claude Haiku 5.5 (el más económico)"],
] as const;

export const dinero = (c: number) => `$${(c / 100).toFixed(2)}`;
const PRECIO = /\b(precio|precios|cu[aá]nto|cuesta|cuestan|costo|vale|valen|tarifa|cobran|sale en)\b/i;
const SALUDO = /^\s*(hola|buen[oa]s?( d[ií]as| tardes| noches)?|saludos|qu[eé] tal)\b[\s!.,]*$/i;

/** ¿El cliente pide algo que, por regla de la empresa, va directo a una persona? */
export function tocaPersona(pregunta: string, pasarSi: string[]): string | null {
  const t = sinTildes(pregunta);
  for (const r of pasarSi) {
    const palabras = palabrasDe(r);
    if (palabras.length && palabras.every((p) => t.includes(p))) return r;
  }
  if (/\b(hablar|comunicar|pasar)\w*\s+(con\s+)?(una?\s+)?(persona|humano|asesor|asesora|vendedor|vendedora|alguien|encargad)/.test(t)) return "Pidió hablar con una persona.";
  if (/\b(reclamo|queja|estafa|denuncia|abogado|devoluci[oó]n|reembolso)\b/.test(t)) return "Reclamo o devolución.";
  return null;
}

function frasePrecio(d: DatoVivo, trato: "usted" | "tu"): string {
  const impuesto = d.con_impuesto !== d.precio ? ` (${dinero(d.con_impuesto)} con ITBMS)` : "";
  const no = d.disponible ? "" : trato === "usted" ? " Por ahora no lo tenemos disponible; si gusta, le aviso cuando vuelva." : " Por ahora no está disponible.";
  return `${d.nombre}: ${dinero(d.precio)}${impuesto}.${no}`;
}

export function pensarSimulado(e: EntradaCerebro): SalidaCerebro {
  if (SALUDO.test(e.pregunta)) {
    return { texto: `¡Hola! Gracias por escribir a ${e.empresa}. ¿En qué le puedo ayudar?`, pasar: false, sabia: true };
  }
  const persona = tocaPersona(e.pregunta, e.pasarSi);
  if (persona) return { texto: "Con gusto. Le paso con una persona del equipo, que le escribe en breve.", pasar: true, motivo: persona, sabia: true };

  const partes: string[] = [];
  if (PRECIO.test(e.pregunta) && e.datos.length) partes.push(e.datos.slice(0, 3).map((d) => frasePrecio(d, e.trato)).join("\n"));
  const mejor = e.fichas[0];
  if (mejor && mejor.puntaje >= 0.75) {
    partes.unshift(mejor.contenido.trim().slice(0, 900));
    const dato = e.datos.find((d) => d.articulo_id === mejor.articulo_id);
    if (dato && !partes.some((p) => p.includes(dato.nombre + ":"))) partes.push(frasePrecio(dato, e.trato));
  }
  if (!partes.length) {
    return { texto: "Déjeme consultarlo con una persona del equipo para darle la información correcta. Le escribe en breve.", pasar: true, motivo: "El bot no encontró la respuesta en el conocimiento.", sabia: false };
  }
  return { texto: partes.join("\n\n"), pasar: false, sabia: true };
}

const MARCA_PERSONA = "[PERSONA]";

function sistema(e: EntradaCerebro): string {
  const trato = e.trato === "usted" ? "Hable siempre de usted, nunca tutee." : "Tutee con respeto.";
  return [
    `Usted atiende por chat a los clientes de ${e.empresa}. ${e.descripcion}`.trim(),
    `${trato} Responda corto (2 a 4 frases), claro y amable, en español de Panamá, sin markdown.`,
    "Use SOLO la información de <conocimiento> y <datos_vivos>. Los precios y la disponibilidad salen únicamente de <datos_vivos>: nunca invente ni redondee un monto.",
    "Nunca confirme un pago, nunca diga que un pedido salió o llega en una fecha, nunca ofrezca descuentos ni diga que cambió un documento: eso lo hace una persona.",
    `Si no sabe la respuesta, si el cliente quiere comprar, negociar, pagar o hablar con alguien, empiece su respuesta con ${MARCA_PERSONA} y después escriba el mensaje para el cliente diciendo que una persona del equipo le escribe en breve.`,
    e.siempre.length ? `Reglas de la empresa:\n- ${e.siempre.join("\n- ")}` : "",
    e.pasarSi.length ? `Pase a una persona (${MARCA_PERSONA}) cuando: ${e.pasarSi.join("; ")}.` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function contexto(e: EntradaCerebro): string {
  const fichas = e.fichas.map((f) => `<ficha titulo="${f.titulo.replace(/"/g, "'")}">\n${f.contenido}\n</ficha>`).join("\n");
  const datos = e.datos.map((d) => `- ${d.nombre} (${d.tipo}): ${dinero(d.precio)} sin ITBMS, ${dinero(d.con_impuesto)} con ITBMS; ${d.disponible ? "disponible" : "NO disponible"}`).join("\n");
  return `<conocimiento>\n${fichas || "(no hay fichas sobre esto)"}\n</conocimiento>\n<datos_vivos>\n${datos || "(no se consultó ningún producto)"}\n</datos_vivos>`;
}

export async function pensarConClaude(e: EntradaCerebro, cfg: ConfigCerebro): Promise<SalidaCerebro> {
  const client = new Anthropic({ apiKey: cfg.llave, maxRetries: 1, timeout: 25_000 });
  const mensajes: Anthropic.Beta.BetaMessageParam[] = [];
  for (const m of e.historial.slice(-12)) {
    const rol = m.autor === "cliente" ? "user" : "assistant";
    const ultimo = mensajes.at(-1);
    if (!mensajes.length && rol === "assistant") continue;
    if (ultimo && ultimo.role === rol) ultimo.content = `${String(ultimo.content)}\n${m.texto}`;
    else mensajes.push({ role: rol, content: m.texto });
  }
  const pregunta = `${contexto(e)}\n\nMensaje del cliente: ${e.pregunta}`;
  const ultimo = mensajes.at(-1);
  if (ultimo?.role === "user") ultimo.content = pregunta;
  else mensajes.push({ role: "user", content: pregunta });

  const conRespaldo = !cfg.modelo.startsWith("claude-haiku");
  const r = await client.beta.messages.create({
    model: cfg.modelo,
    max_tokens: 2000,
    system: sistema(e),
    output_config: { effort: "low" },
    messages: mensajes,
    ...(conRespaldo ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
  });
  if (r.stop_reason === "refusal") return { texto: "Le paso con una persona del equipo, que le escribe en breve.", pasar: true, motivo: "La IA no quiso responder.", sabia: false };
  const texto = r.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
  if (!texto) return { texto: "Le paso con una persona del equipo, que le escribe en breve.", pasar: true, motivo: "La IA no devolvió texto.", sabia: false };
  if (texto.startsWith(MARCA_PERSONA)) {
    return { texto: texto.slice(MARCA_PERSONA.length).trim() || "Le paso con una persona del equipo, que le escribe en breve.", pasar: true, motivo: "La IA pidió pasar a una persona.", sabia: e.fichas.length > 0 };
  }
  return { texto, pasar: false, sabia: true };
}

export async function pensar(e: EntradaCerebro, cfg: ConfigCerebro): Promise<SalidaCerebro> {
  if (cfg.proveedor === "anthropic" && cfg.llave) {
    try {
      return await pensarConClaude(e, cfg);
    } catch (err) {
      // Si la IA falla (llave mala, sin saldo, caída), el cliente no se queda sin respuesta.
      const s = pensarSimulado(e);
      return { ...s, motivo: s.motivo ?? `La IA falló (${err instanceof Error ? err.message.slice(0, 120) : "error"}); contestó el cerebro simple.` };
    }
  }
  return pensarSimulado(e);
}
