import { sinTildes } from "./conocimiento";

/**
 * La guardia de salida: lo que la respuesta del bot NO puede decir, revisado
 * antes de mandarla. Si algo choca, el bot no la manda: la conversación pasa a
 * una persona con un mensaje seguro. El modelo puede equivocarse; esta guardia
 * es código, y el código no se convence.
 */

export interface Revision {
  ok: boolean;
  motivos: string[];
}

export interface Contexto {
  /** Montos (en centavos) que el bot leyó de las tablas en este turno. */
  montosPermitidos: Set<number>;
  trato: "usted" | "tu";
  /** Frases que la empresa prohibió (reglas «nunca decir»). */
  prohibidas: string[];
}

const REGLAS: [RegExp, string][] = [
  [/\b(recibimos|confirmamos|validamos|ya (tenemos|vimos)) (su |tu )?(pago|transferencia|abono|dep[oó]sito)/i, "Confirma un pago (eso lo valida una persona)."],
  [/\b(pago|transferencia|abono|dep[oó]sito)\b[^.]{0,30}\b(confirmad|recibid|validad|aprobad|acreditad)/i, "Confirma un pago (eso lo valida una persona)."],
  [/\b(su|tu|el) (pedido|orden|paquete)\b[^.]{0,25}\b(enviad|despachad|en camino|sali[oó]|entregad)/i, "Da por hecho un envío que el bot no puede ver."],
  [/\b(le|te) (llega|llegar[aá]|entregamos|lo entregamos)\b[^.]{0,15}\b(hoy|mañana|manana|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|en \d+)/i, "Promete una fecha de entrega."],
  [/\b(le|te) (doy|hago|dejo|damos|hacemos|podemos dar|podemos hacer|regalo)\b[^.]{0,20}\b(descuento|rebaja|precio especial|gratis)/i, "Ofrece un descuento (eso lo decide una vendedora)."],
  [/\b(anul[eé]|cancel[eé]|modifiqu[eé]|cambi[eé]) (su|tu) (factura|pedido|orden|cotizaci[oó]n)/i, "Dice que cambió un documento."],
];

const TUTEO = /\b(t[uú] (pedido|compra|pago|n[uú]mero|direcci[oó]n)|tienes|quieres|puedes|necesitas|te (puedo|ayudo|env[ií]o|escribo|confirmo|comento)|cont[aá]ctanos|escr[ií]benos|av[ií]same|dime)\b/i;

/** Los montos de dinero que aparecen en un texto, en centavos. */
export function montosEn(texto: string): number[] {
  const res: number[] = [];
  const re = /(?:\$|B\/\.?\s?|USD\s?)\s?(\d{1,3}(?:[,.]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)|(\d+(?:[.,]\d{1,2})?)\s?(?:d[oó]lares|balboas)/gi;
  for (const m of texto.matchAll(re)) {
    let s = (m[1] ?? m[2] ?? "").replace(/\s/g, "");
    // 1,250.00 → 1250.00 ; 1.250,00 → 1250.00 ; 25,50 → 25.50
    if (/[.,]\d{1,2}$/.test(s)) {
      const dec = s.slice(-3).replace(",", ".");
      s = s.slice(0, -3).replace(/[.,]/g, "") + (dec.startsWith(".") ? dec : "." + dec.replace(/^\D/, ""));
    } else s = s.replace(/[.,]/g, "");
    const n = Math.round(Number(s) * 100);
    if (Number.isFinite(n)) res.push(n);
  }
  return res;
}

export function revisarRespuesta(texto: string, ctx: Contexto): Revision {
  const motivos: string[] = [];
  for (const [re, m] of REGLAS) if (re.test(texto) && !motivos.includes(m)) motivos.push(m);
  for (const n of montosEn(texto)) {
    if (!ctx.montosPermitidos.has(n)) {
      motivos.push(`Dice un monto (${(n / 100).toFixed(2)}) que no leyó de las tablas.`);
      break;
    }
  }
  if (ctx.trato === "usted" && TUTEO.test(texto)) motivos.push("Tutea (la empresa habla de usted).");
  const t = sinTildes(texto);
  for (const p of ctx.prohibidas) {
    const q = sinTildes(p).trim();
    if (q && t.includes(q)) motivos.push(`Dice algo prohibido: «${p}».`);
  }
  return { ok: motivos.length === 0, motivos };
}
