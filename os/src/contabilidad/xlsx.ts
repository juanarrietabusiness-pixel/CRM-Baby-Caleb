/**
 * Lee la primera hoja con datos de un Excel (.xlsx) sin librerías: un .xlsx es
 * un zip con XML adentro. Solo hace falta leer celdas; fórmulas, estilos y
 * gráficos no importan para un estado de cuenta.
 */

const u16 = (d: DataView, i: number) => d.getUint16(i, true);
const u32 = (d: DataView, i: number) => d.getUint32(i, true);
/** Tope de lo que se descomprime: un archivo pequeño puede inflarse muchísimo. */
const TOPE = 20_000_000;

async function inflar(b: Uint8Array): Promise<Uint8Array> {
  const lector = new Response(b).body!.pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const partes: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await lector.read();
    if (done) break;
    n += value.byteLength;
    if (n > TOPE) {
      await lector.cancel();
      throw new Error("el archivo es demasiado grande");
    }
    partes.push(value);
  }
  const out = new Uint8Array(n);
  let i = 0;
  for (const p of partes) {
    out.set(p, i);
    i += p.byteLength;
  }
  return out;
}

/** El directorio del zip: nombre → contenido (se descomprime solo lo que se pide). */
function abrirZip(b: Uint8Array): Map<string, () => Promise<string>> {
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let fin = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65_600); i--) if (u32(d, i) === 0x06054b50) { fin = i; break; }
  if (fin < 0) throw new Error("no es un Excel que se pueda abrir");
  const n = u16(d, fin + 10);
  let p = u32(d, fin + 16);
  const m = new Map<string, () => Promise<string>>();
  for (let k = 0; k < n && u32(d, p) === 0x02014b50; k++) {
    const metodo = u16(d, p + 10);
    const tam = u32(d, p + 20);
    const lNombre = u16(d, p + 28);
    const nombre = new TextDecoder().decode(b.subarray(p + 46, p + 46 + lNombre));
    const loc = u32(d, p + 42);
    m.set(nombre, async () => {
      const ini = loc + 30 + u16(d, loc + 26) + u16(d, loc + 28);
      const datos = b.subarray(ini, ini + tam);
      return new TextDecoder().decode(metodo === 8 ? await inflar(datos) : datos);
    });
    p += 46 + lNombre + u16(d, p + 30) + u16(d, p + 32);
  }
  return m;
}

const ENTIDAD: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export const sinEntidades = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (t, e: string) => {
    if (e[0] !== "#") return ENTIDAD[e.toLowerCase()] ?? t;
    const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
  });

const textos = (xml: string) => [...xml.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((m) => sinEntidades(m[1]!)).join("");

function columnaDe(ref: string): number {
  let n = 0;
  for (const ch of ref) {
    const k = ch.charCodeAt(0) - 64;
    if (k < 1 || k > 26) break;
    n = n * 26 + k;
  }
  return n - 1;
}

/** Un número de Excel puede traer basura al final (150.10000000000002): se deja a dos decimales. */
const numero = (v: string) => (/^-?\d+$/.test(v) ? v : Number.isFinite(+v) ? String(Math.round(+v * 100) / 100) : v);

export async function leerXlsx(b: Uint8Array): Promise<string[][]> {
  const zip = abrirZip(b);
  const comp = zip.get("xl/sharedStrings.xml");
  const compartidos = comp ? [...(await comp()).matchAll(/<(?:\w+:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?si>/g)].map((m) => textos(m[1]!)) : [];
  const hojas = [...zip.keys()].filter((k) => /^xl\/worksheets\/[^/]+\.xml$/.test(k)).sort((a, c) => a.localeCompare(c, "es", { numeric: true }));
  for (const nombre of hojas) {
    const xml = await zip.get(nombre)!();
    const filas: string[][] = [];
    for (const f of xml.matchAll(/<(?:\w+:)?row\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
      const fila: string[] = [];
      for (const c of (f[1] ?? "").matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
        const ref = /\br="([A-Z]+)\d*"/.exec(c[1]!)?.[1];
        const i = ref ? columnaDe(ref) : fila.length;
        if (i > 200) continue;
        const tipo = /\bt="(\w+)"/.exec(c[1]!)?.[1];
        const v = /<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/.exec(c[2] ?? "")?.[1];
        while (fila.length < i) fila.push("");
        fila[i] = tipo === "s" ? compartidos[Number(v)] ?? "" : tipo === "inlineStr" ? textos(c[2] ?? "") : v === undefined ? "" : tipo === "str" || tipo === "d" ? sinEntidades(v) : numero(v);
      }
      if (fila.some((x) => x.trim())) filas.push(fila.map((x) => x.trim()));
    }
    if (filas.length > 1) return filas;
  }
  return [];
}

/** Muchos bancos descargan «.xls» que en realidad es una tabla HTML. */
export function leerTablaHtml(t: string): string[][] {
  return [...t.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)]
    .map((f) => [...f[1]!.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => sinEntidades(c[1]!.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim()))
    .filter((f) => f.some(Boolean));
}
