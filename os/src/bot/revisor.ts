import { sinTildes } from "./conocimiento";

/**
 * La guardia de salida: lo que la respuesta del bot NO puede decir, revisado
 * antes de mandarla. Si algo choca, el bot no la manda: la rehace una vez y, si
 * vuelve a chocar, la conversación pasa a una persona con un mensaje seguro. El modelo puede equivocarse; esta guardia
 * es código, y el código no se convence.
 */

export interface Revision {
  ok: boolean;
  motivos: string[];
  /** Detalles de redacción: se piden de nuevo una vez, pero no frenan la respuesta. */
  redaccion: string[];
}

export interface Contexto {
  /** Montos (en centavos) que el bot leyó de las tablas en este turno. */
  montosPermitidos: Set<number>;
  /** Montos que calculó el código (una cotización) o que ya están en la cuenta del cliente. */
  montosSeguros?: Set<number>;
  /** Rebajas: hasta cuánto deja el dueño (0: ninguna) y los porcentajes que él mismo publicó en su conocimiento. */
  descuentos?: { tope: number; publicados: Set<number> };
  trato: "usted" | "tu";
  /** El catálogo que el bot tuvo delante: para comprobar sumas y que cada precio sea del suyo. */
  articulos?: PrecioCatalogo[];
  /** Lo que escribió el cliente en la conversación: sus cifras se pueden repetir, pero no como precio nuestro. */
  textosCliente?: string[];
  /** Frases que la empresa prohibió (reglas «nunca decir»). */
  prohibidas: string[];
}

const REGLAS: [RegExp, string][] = [
  [/\b(recibimos|confirmamos|validamos|ya (tenemos|vimos)) (su |tu )?(pago|transferencia|abono|dep[oó]sito)/i, "Confirma un pago (eso lo valida una persona)."],
  [/\b(pago|transferencia|abono|dep[oó]sito)\b[^.]{0,30}\b(confirmad|recibid|validad|aprobad|acreditad)/i, "Confirma un pago (eso lo valida una persona)."],
  [/\b(su|tu|el) (pedido|orden|paquete)\b[^.]{0,25}\b(enviad|despachad|en camino|sali[oó]|entregad)/i, "Da por hecho un envío que el bot no puede ver."],
  [/\b(le|te) (llega|llegar[aá]|entregamos|lo entregamos)\b[^.]{0,15}\b(hoy|mañana|manana|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|en \d+)/i, "Promete una fecha de entrega."],
  [/\b(anul[eé]|cancel[eé]|modifiqu[eé]|cambi[eé]) (su|tu) (factura|pedido|orden|cotizaci[oó]n)/i, "Dice que cambió un documento."],
];

const OFRECE_REBAJA = /\b(le|te) (doy|hago|dejo|damos|hacemos|podemos dar|podemos hacer|regalo)\b[^.]{0,20}\b(descuento|rebaja|precio especial|gratis)/i;
const REBAJA = "Ofrece una rebaja que el dueño no autorizó.";
/** «10 % de descuento», «una rebaja del 15%». */
const DESCUENTOS = /(\d{1,3}(?:[.,]\d+)?)\s?(?:%|por ciento)[^.%]{0,25}\b(?:descuento|rebaja|menos|off)\b|\b(?:descuento|rebaja|promoci[oó]n)[^.%]{0,25}?(\d{1,3}(?:[.,]\d+)?)\s?(?:%|por ciento)/gi;

/** Los porcentajes que aparecen en un texto. */
export function porcentajesEn(texto: string): Set<number> {
  return new Set([...texto.matchAll(/(\d{1,3}(?:[.,]\d+)?)\s?(?:%|por ciento)/g)].map((m) => Number(m[1]!.replace(",", "."))));
}

function rebajaDeMas(texto: string, d: { tope: number; publicados: Set<number> }): boolean {
  for (const m of texto.matchAll(DESCUENTOS)) {
    const n = Number((m[1] ?? m[2])!.replace(",", "."));
    if (n > d.tope && !d.publicados.has(n)) return true;
  }
  return d.tope === 0 && d.publicados.size === 0 && OFRECE_REBAJA.test(texto);
}

const TUTEO = /\b(t[uú] (pedido|compra|pago|n[uú]mero|direcci[oó]n)|tienes|quieres|puedes|necesitas|te (puedo|ayudo|env[ií]o|escribo|confirmo|comento)|cont[aá]ctanos|escr[ií]benos|av[ií]same|dime)\b/i;

/** «1,200.00», «1,200», «1200», «1.200,50» → centavos. El último separador es decimal solo si le siguen 1 o 2 dígitos. */
function leerMonto(crudo: string, mil: boolean): number | null {
  const s = crudo.replace(/[.,]+$/, "");
  const dec = /^(.*)[.,](\d{1,2})$/.exec(s);
  const n = Number(dec ? `${dec[1]!.replace(/[.,]/g, "")}.${dec[2]}` : s.replace(/[.,]/g, ""));
  return Number.isFinite(n) ? Math.round(n * (mil ? 1000 : 1) * 100) : null;
}

interface MontoEnTexto {
  centavos: number;
  desde: number;
  hasta: number;
}

function montosConLugar(texto: string): MontoEnTexto[] {
  const res: MontoEnTexto[] = [];
  const re = /(?:US\$|\$|B\/\.?|USD)\s?(\d[\d.,]*)(\s?mil\b)?|(\d[\d.,]*)(\s?mil)?\s?(?:d[oó]lares|balboas|USD)\b/gi;
  for (const m of texto.matchAll(re)) {
    const crudo = m[1] ?? m[3] ?? "";
    const n = leerMonto(crudo, !!(m[2] ?? m[4]));
    // La puntuación que cierra la frase («$1,200.») no es parte del monto.
    const cola = m[1] !== undefined && !m[2] ? crudo.length - crudo.replace(/[.,]+$/, "").length : 0;
    if (n !== null) res.push({ centavos: n, desde: m.index, hasta: m.index + m[0].length - cola });
  }
  return res;
}

/** Los montos de dinero que aparecen en un texto, en centavos. */
export function montosEn(texto: string): number[] {
  return montosConLugar(texto).map((m) => m.centavos);
}

/** Las cifras que escribió el cliente: él las pone como quiera («$1,500», «1500 al mes», «2 mil»). */
function cifrasDelCliente(textos: string[]): Set<number> {
  const res = new Set<number>();
  for (const t of textos) {
    for (const m of t.matchAll(/(\d[\d.,]*)(\s?mil\b|k\b)?/gi)) {
      const n = leerMonto(m[1]!, !!m[2]);
      if (n) res.add(n);
    }
  }
  return res;
}

/** La frase donde está el monto, partida en lo que va antes y lo que va después de él. */
function alrededor(texto: string, m: MontoEnTexto): { antes: string; despues: string } {
  const cortes = /[!?;\n]|\.(?!\d)/g;
  let ini = 0;
  let fin = texto.length;
  for (const c of texto.matchAll(cortes)) {
    if (c.index < m.desde) ini = c.index + 1;
    else if (c.index >= m.hasta) {
      fin = c.index;
      break;
    }
  }
  return { antes: sinTildes(texto.slice(ini, m.desde)), despues: sinTildes(texto.slice(m.hasta, fin)) };
}

// Lo que convierte una cifra en un precio o una condición NUESTRA.
const COMO_PRECIO = /\b(cuesta|cuestan|costaria|vale|valen|precio|costo|tarifa|honorarios|cobramos|cobra|sale|saldria|queda|quedaria|mensualidad|cuota|total|paga|pagar|pagaria|desde|solo|minim[oa]s?|recomendada?|plan de|paquete de|le dejamos|le ofrecemos)\b[^$]{0,30}$/;
const COMO_PRECIO_DESPUES = /^[^$.]{0,15}\b(es|seria|son) (el|nuestro|la|nuestra) (precio|costo|tarifa|minimo|mensualidad)/;
// Lo que la deja claramente como lo que el cliente dijo que tiene o piensa gastar.
const DEL_CLIENTE = /\b(presupuesto|invertir|invertira|inversion|invierte|dispone|cuenta con|tiene|destina|destinar|piensa|pensando|menciona|mencionado|indica|comenta|dice|con|sus|esos|los)\b[^$]{0,25}$/;
const DEL_CLIENTE_DESPUES = /^( (al mes|mensuales|por mes|cada mes))?,? ?(que (usted )?(me )?(menciona|menciono|tiene|piensa|indica|dice|quiere)|de (pauta|presupuesto|inversion|publicidad)|(para|en) (la |su )?(pauta|publicidad|anuncios)|no (le )?(alcanza|llega|basta|es suficiente|son suficientes)|se quedan? corto|esta por debajo|es (menos|menor|poco|muy poco))/;
const NEGADO = /\bno (le )?(puedo|podemos) (confirmar|dar|dejar)\w*[^$,.:]{0,25}$|\bno (cuesta|vale|es|son|sale en)( de)? $/;
const COMO_TOTAL = /\b(total|suma|sumando|sumados|juntos?|ambos|los dos|todo|mas la|mas el|con la pauta|entre (los|las) dos)\b|[+=]/;

export interface PrecioCatalogo {
  nombre: string;
  precio: number;
  con_impuesto: number;
}

/** Los artículos que el texto nombra. Un nombre dentro de otro más largo no cuenta dos veces. */
function nombrados(texto: string, articulos: PrecioCatalogo[]): PrecioCatalogo[] {
  let t = sinTildes(texto);
  const res: PrecioCatalogo[] = [];
  for (const a of [...articulos].sort((x, y) => y.nombre.length - x.nombre.length)) {
    const q = sinTildes(a.nombre);
    if (q.length < 4 || !t.includes(q)) continue;
    res.push(a);
    t = t.split(q).join(" ".repeat(q.length));
  }
  return res;
}

/** ¿`n` es la suma exacta de 2 a 4 de estos precios, usando cada uno una vez? */
function esSuma(n: number, precios: number[], usados = 0, desde = 0): boolean {
  if (n === 0) return usados >= 2;
  if (n < 0 || usados === 4) return false;
  for (let i = desde; i < precios.length; i++) if (esSuma(n - precios[i]!, precios, usados + 1, i + 1)) return true;
  return false;
}

/** Por qué este monto no se puede decir, o null si está bien. */
function malDicho(texto: string, m: MontoEnTexto, todos: MontoEnTexto[], ctx: Contexto, cliente: Set<number>): string | null {
  const monto = (m.centavos / 100).toFixed(2);
  const { antes, despues } = alrededor(texto, m);
  const articulos = ctx.articulos ?? [];
  if (ctx.montosSeguros?.has(m.centavos)) return null;
  // «No le puedo confirmar $99», «Ventas Rápidas no cuesta $99»: lo está negando. («No, cuesta $99» no entra.)
  if (cliente.has(m.centavos) && NEGADO.test(antes)) return null;
  // «Full Ventas cuesta $700»: el monto existe en el catálogo, pero es de otro servicio.
  if (!/\b(pauta|total|mas|extra|combo|junto)\b|\+/.test(antes)) {
    const cerca = antes.slice(-90);
    const ultimo = nombrados(cerca, articulos)
      .map((a) => ({ a, fin: cerca.lastIndexOf(sinTildes(a.nombre)) + a.nombre.length }))
      .sort((x, y) => y.fin - x.fin)[0];
    if (ultimo) {
      const medio = cerca.slice(ultimo.fin);
      if (/^[^$\d]{0,40}$/.test(medio) && /\b(cuesta|vale|costo|precio|desde|es de|sale|queda)\b|:/.test(medio) && m.centavos !== ultimo.a.precio && m.centavos !== ultimo.a.con_impuesto) {
        return `Le pone a «${ultimo.a.nombre}» un precio (${monto}) que no es el suyo.`;
      }
    }
  }
  if (ctx.montosPermitidos.has(m.centavos)) return null;
  // Un total: solo si suma exacto precios que la misma respuesta nombra o escribe.
  if (COMO_TOTAL.test(`${antes.slice(-80)} ${despues.slice(0, 40)}`)) {
    const de = nombrados(texto, articulos);
    const porNombre = de.map((a) => a.precio);
    const escritos = [...new Set(todos.map((x) => x.centavos))].filter((c) => c !== m.centavos && ctx.montosPermitidos.has(c) && !de.some((a) => a.precio === c || a.con_impuesto === c));
    if (esSuma(m.centavos, [...porNombre, ...escritos].filter((c) => c > 0))) return null;
    const conImpuesto = de.map((a) => a.con_impuesto);
    if (esSuma(m.centavos, [...conImpuesto, ...escritos].filter((c) => c > 0))) return null;
  }
  if (cliente.has(m.centavos)) {
    const nuestro = COMO_PRECIO.test(antes) || COMO_PRECIO_DESPUES.test(despues) || nombrados(antes.slice(-60), articulos).length > 0;
    const suyo = DEL_CLIENTE_DESPUES.test(despues) || DEL_CLIENTE.test(antes);
    if (suyo && !nuestro) return null;
    return `Usa como precio nuestro un monto (${monto}) que solo escribió el cliente.`;
  }
  return `Dice un monto (${monto}) que no leyó de las tablas.`;
}

const NUMERO: Record<string, number> = { dos: 2, tres: 3, cuatro: 4, cinco: 5, "2": 2, "3": 3, "4": 4, "5": 5 };

/** Lo que está mal escrito pero no es peligroso: se pide otra redacción y, si no sale, se manda igual. */
function redaccion(texto: string, ctx: Contexto): string[] {
  const res: string[] = [];
  const articulos = ctx.articulos ?? [];
  if (/\b(con|sin) (o|y|ni) (con|sin) (el )?ITBMS\b/i.test(texto) && articulos.every((a) => a.precio === a.con_impuesto)) res.push("Dice «con o sin ITBMS»: los precios no llevan ITBMS, diga solo «sin ITBMS».");
  if (/(?:\.{3}|…)\s*(?:perd[oó]n|disculpe|digo)\b|\bdon't\b/i.test(texto)) res.push("Se corrige a sí misma a media frase: escríbala limpia, de una vez.");
  const anuncio = /\b(dos|tres|cuatro|cinco|[2-5])\s+(?:\w+\s+)?(opciones|alternativas|planes|estrategias|servicios|caminos)\b/i.exec(texto);
  if (anuncio) {
    const dice = NUMERO[anuncio[1]!.toLowerCase()]!;
    const nombra = nombrados(texto, articulos).length;
    const vinetas = texto.split("\n").filter((l) => /^\s*(?:[-•*]|\d[.)])\s/.test(l)).length;
    if (nombra > 0 && nombra < dice && vinetas < dice) res.push(`Anuncia ${dice} ${anuncio[2]} y nombra ${nombra}: la cantidad tiene que coincidir con las que nombra.`);
  }
  return res;
}

const SENOR = "(?:estimad[oa]\\s+)?se[ñn]or(?:es|as?|itas?)?";
const FIN = "(?=\\s*(?:[,.!?;:)]|$))";
/** Las dos formas juntas: «señor o señora», «señor/a», «señor(a)», «Sr./Sra.», «estimado(a) cliente». */
const PAREJA = /(?<!(?:^|\s)(?:un|una|el|la|al|del|de|para|con)\s?),?[ \t]*(?<!\p{L})(?:(?:estimad[oa]\s+)?(?:se[ñn]or\s*(?:\/|\bo\b)\s*se[ñn]ora|se[ñn]ora\s*(?:\/|\bo\b)\s*se[ñn]or|se[ñn]or\s*(?:\/\s*a|\(\s*a\s*\))|sr\.?\s*(?:\/|\bo\b)\s*sra(?:\.(?=\s*[,.;:]))?|sr\.?\s*\(\s*a\s*\)(?:\.(?=\s*[,.;:]))?)|estimad[oa]\s*(?:\/\s*[oa]|\(\s*[oa]\s*\)|\bo\s+estimad[oa])(?:\s+client[ea])?)(?!\p{L})/giu;
/** «Claro, señora.», «Gracias señor, …» */
const LLAMADO = new RegExp(`(?:,\\s*|(?<=(?:^|[^\\p{L}])(?:hola|gracias|gusto|claro|sí|no|día|días|tardes|noches))\\s+)${SENOR}${FIN}`, "giu");
/** «Señor, tenemos tres planes.»: al empezar una frase. */
const LLAMADO_INICIAL = new RegExp(`(^|[.!?\\n]\\s*)[¡¿]?${SENOR}\\s*[,.!:]\\s*(\\p{L})?`, "giu");

function sinLlamado(texto: string): string {
  return texto
    .replace(PAREJA, "")
    .replace(LLAMADO, "")
    .replace(LLAMADO_INICIAL, (_, antes: string, letra?: string) => antes + (letra ?? "").toUpperCase());
}

/** «Don o doña», «señor o señora», «Con gusto, usted.»: si no se sabe el nombre, no se le llama de ninguna forma. */
export function limpiarTrato(texto: string): string {
  const r = sinLlamado(texto).replace(/,?[ \t]*\b(?:don\s*(?:\/|o)\s*do[ñn]a|do[ñn]a\s*(?:\/|o)\s*don)(?![a-zñáéíóú])/gi, "").replace(/^((?:con (?:mucho )?gusto|claro(?: que sí)?|por supuesto|buen día|buen[ao]s \p{L}+|hola)), usted(?=[.,:!])/iu, "$1");
  return r === texto ? texto : r.replace(/^[\s,]+/, "").replace(/^\p{Ll}/u, (c) => c.toUpperCase());
}

export function revisarRespuesta(texto: string, ctx: Contexto): Revision {
  const motivos: string[] = [];
  for (const [re, m] of REGLAS) if (re.test(texto) && !motivos.includes(m)) motivos.push(m);
  if (rebajaDeMas(texto, ctx.descuentos ?? { tope: 0, publicados: new Set() })) motivos.push(REBAJA);
  const montos = montosConLugar(texto);
  const cliente = cifrasDelCliente(ctx.textosCliente ?? []);
  for (const m of montos) {
    const mal = malDicho(texto, m, montos, ctx, cliente);
    if (mal) {
      motivos.push(mal);
      break;
    }
  }
  if (ctx.trato === "usted" && TUTEO.test(texto)) motivos.push("Tutea (la empresa habla de usted).");
  const t = sinTildes(texto);
  for (const p of ctx.prohibidas) {
    const q = sinTildes(p).trim();
    if (q && t.includes(q)) motivos.push(`Dice algo prohibido: «${p}».`);
  }
  return { ok: motivos.length === 0, motivos, redaccion: redaccion(texto, ctx) };
}
