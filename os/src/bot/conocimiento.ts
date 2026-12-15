import { todos } from "../nucleo/db";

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
export type TipoFicha = (typeof TIPOS_FICHA)[number][0];
export const NOMBRE_TIPO_FICHA = Object.fromEntries(TIPOS_FICHA) as Record<TipoFicha, string>;

/** Un monto de dinero escrito: «$25», «25.00», «B/. 30», «30 dólares». */
const MONTO = /(\$|B\/\.?|USD|US\$)\s?\d|\d+[.,]\d{2}\b|\d+\s?(d[oó]lares|balboas)\b/i;

/** ¿Este texto trae un dato vivo que no debe ir en el conocimiento? */
export function datoVivoEn(texto: string): string | null {
  if (MONTO.test(texto)) return "Lleva un monto de dinero. Los precios viven en Productos y servicios y el bot los lee de ahí: escriba la ficha sin el precio.";
  if (/\b(quedan|hay|tenemos)\s+\d+\s+(unidades|en existencia|disponibles)/i.test(texto)) return "Lleva una cantidad de existencias. Eso lo lee el bot del inventario: quítela de la ficha.";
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
 */
export async function buscarFichas(db: D1Database, texto: string, limite = 3): Promise<FichaEncontrada[]> {
  const q = palabrasDe(texto);
  if (!q.length) return [];
  const filas = await todos<Omit<FichaEncontrada, "puntaje"> & { palabras: string }>(
    db,
    "SELECT id, tipo, titulo, contenido, palabras, articulo_id FROM fichas WHERE estado = 'publicada'",
  );
  const res: FichaEncontrada[] = [];
  for (const f of filas) {
    const titulo = new Set(palabrasDe(f.titulo));
    const clave = new Set(palabrasDe(f.palabras));
    const cuerpo = new Set(palabrasDe(f.contenido));
    let p = 0;
    for (const w of q) {
      const raiz = w.length > 5 ? w.slice(0, 5) : w;
      const toca = (s: Set<string>) => s.has(w) || [...s].some((x) => x.length > 4 && x.startsWith(raiz));
      if (toca(clave)) p += 3;
      if (toca(titulo)) p += 3;
      if (toca(cuerpo)) p += 1;
    }
    if (p > 0) res.push({ id: f.id, tipo: f.tipo, titulo: f.titulo, contenido: f.contenido, articulo_id: f.articulo_id, puntaje: p / Math.max(2, q.length) });
  }
  return res.sort((a, b) => b.puntaje - a.puntaje).slice(0, limite);
}
