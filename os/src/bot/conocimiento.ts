import { todos } from "../nucleo/db";
import type { Modo } from "../nucleo/modulos";

/**
 * El conocimiento del bot: fichas que la empresa escribe y publica.
 *
 * Una regla manda sobre todas: los DATOS VIVOS no se escriben en una ficha.
 * El precio, las existencias o el saldo de un cliente viven en sus tablas y el
 * bot los lee de ahí en el momento. Si un precio se copia en una ficha, el día
 * que cambie el bot dice el viejo con toda seguridad. Por eso se rechaza.
 */

export const TIPOS_FICHA = [
  ["empresa", "La empresa"],
  ["servicio", "Servicio"],
  ["producto", "Producto"],
  ["politica", "Política (pagos, envíos, cambios…)"],
  ["pregunta", "Pregunta frecuente"],
  ["proceso", "Cómo se hace algo"],
] as const;
/** Los tipos de ficha que tienen sentido en este giro. */
export function tiposDeFicha(modo: Modo): [string, string][] {
  return TIPOS_FICHA.filter(([k]) => !(k === "producto" && modo === "servicios") && !(k === "servicio" && modo === "productos")).map(([k, t]) => [k, k === "politica" && modo === "servicios" ? "Política (pagos, citas, cambios…)" : t]);
}
export type TipoFicha = (typeof TIPOS_FICHA)[number][0];
export const NOMBRE_TIPO_FICHA = Object.fromEntries(TIPOS_FICHA) as Record<TipoFicha, string>;

/** Un monto de dinero escrito: «$25», «25.00», «B/. 30», «30 dólares». */
const MONTO = /(\$|B\/\.?|USD|US\$)\s?\d|\d+[.,]\d{2}\b|\d+\s?(d[oó]lares|balboas)\b/i;

/** ¿Este texto trae un dato vivo que no debe ir en el conocimiento? */
export function datoVivoEn(texto: string): string | null {
  if (MONTO.test(texto)) return "Lleva un monto de dinero. Los precios viven en su catálogo y el bot los lee de ahí: escriba la ficha sin el precio.";
  if (/\b(quedan|hay|tenemos)\s+\d+\s+(unidades|en existencia|disponibles)/i.test(texto)) return "Lleva una cantidad de existencias. Eso lo lee el bot del catálogo: quítela de la ficha.";
  return null;
}

export function sinTildes(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

const VACIAS = new Set(
  "a al algo alguna alguno ante como con cual cuales cuando de del donde el ella ellos en entre era es esa ese eso esta este esto estos fue ha hay la las le les lo los mas me mi mis muy nada ni no nos o os para pero por que quiero quisiera se si sin sobre son su sus te tiene tienen tu un una uno unos usted ustedes y ya yo buenas buenos dias tardes noches hola gracias favor saber necesito información informacion".split(" "),
);

/** Las palabras que importan de un texto, sin tildes ni palabras vacías. */
export function palabrasDe(texto: string): string[] {
  return [...new Set(sinTildes(texto).split(/[^a-z0-9ñ]+/).filter((p) => p.length > 2 && !VACIAS.has(p)))];
}

/** La misma palabra, en singular o en plural: «comisión» y «comisiones». */
function misma(a: string, b: string): boolean {
  const [corta, larga] = a.length <= b.length ? [a, b] : [b, a];
  return corta === larga || `${corta}s` === larga || `${corta}es` === larga;
}

const DE_PRECIO = new Set("precio precios cuanto cuantos cuanta cuesta cuestan costo costos vale valen tarifa cobran".split(" "));

/** Una clave estable para agrupar la misma pregunta escrita de varias formas. */
export function claveDe(texto: string): string {
  return palabrasDe(texto).sort().slice(0, 12).join(" ") || sinTildes(texto).trim().slice(0, 80);
}

export interface FichaEncontrada {
  id: string;
  tipo: TipoFicha;
  titulo: string;
  contenido: string;
  articulo_id: string | null;
  puntaje: number;
}

/**
 * Busca en las fichas PUBLICADAS. Puntúa por palabras en común, con más peso
 * en el título y en las palabras clave que en el contenido. Simple, sin costo y
 * explicable: cuando haya Vectorize por empresa, este puntaje queda como
 * respaldo.
 *
 * El ORDEN premia además la palabra clave rara: «comisión» casi no aparece en
 * otras fichas y dice mucho más de cuál es la correcta que «ventas» o
 * «trabajan», que están en casi todas. Solo cuenta la palabra misma
 * («recomiendan» no es «recompra») y las de precio no premian: el precio se
 * pregunta de cualquier servicio, no dice de cuál.
 */
export async function buscarFichas(db: D1Database, texto: string, limite = 3): Promise<FichaEncontrada[]> {
  const q = palabrasDe(texto);
  if (!q.length) return [];
  const filas = await todos<Omit<FichaEncontrada, "puntaje"> & { palabras: string }>(
    db,
    "SELECT id, tipo, titulo, contenido, palabras, articulo_id FROM fichas WHERE estado = 'publicada'",
  );
  const toca = (s: Set<string>, w: string) => {
    const raiz = w.length > 5 ? w.slice(0, 5) : w;
    return s.has(w) || [...s].some((x) => x.length > 4 && x.startsWith(raiz));
  };
  const partes = filas.map((f) => ({ f, titulo: new Set(palabrasDe(f.titulo)), clave: new Set(palabrasDe(f.palabras)), cuerpo: new Set(palabrasDe(f.contenido)) }));
  const premio = new Map(
    q.map((w) => {
      const en = partes.filter((x) => toca(x.clave, w) || toca(x.titulo, w) || toca(x.cuerpo, w)).length;
      return [w, DE_PRECIO.has(w) ? 0 : 3 * Math.max(0, Math.log2(filas.length / Math.max(1, en)) - 1)];
    }),
  );
  const res: (FichaEncontrada & { orden: number })[] = [];
  for (const { f, titulo, clave, cuerpo } of partes) {
    let p = 0;
    let extra = 0;
    for (const w of q) {
      if (toca(clave, w)) p += 3;
      if ([...clave].some((x) => misma(x, w))) extra += premio.get(w)!;
      if (toca(titulo, w)) p += 3;
      if (toca(cuerpo, w)) p += 1;
    }
    if (p > 0) res.push({ id: f.id, tipo: f.tipo, titulo: f.titulo, contenido: f.contenido, articulo_id: f.articulo_id, puntaje: p / Math.max(2, q.length), orden: p + extra });
  }
  return res.sort((a, b) => b.orden - a.orden).slice(0, limite).map(({ orden: _orden, ...f }) => f);
}
