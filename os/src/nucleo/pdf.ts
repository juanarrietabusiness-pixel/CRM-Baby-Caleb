import { leerPng } from "./paleta";

/**
 * Un PDF hecho a mano, sin librerías: texto en Helvetica, rayas, fondos y una
 * imagen. Lo justo para una factura o una cotización. Las coordenadas van
 * desde arriba a la izquierda, en puntos (carta: 612 × 792).
 */
export const ANCHO = 612;
export const ALTO = 792;

// Anchos de Helvetica y Helvetica-Bold (métricas públicas de Adobe), del espacio a la «~».
const NORMAL = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const NEGRITA = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];
const ESPECIALES: Record<string, number> = { "€": 0x80, "…": 0x85, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "−": 0x2d, "\u00a0": 0x20 };

/** El texto en los códigos que entiende Helvetica (WinAnsi). Lo que no existe ahí (un emoji) se quita. */
function codigos(t: string): number[] {
  const s: number[] = [];
  for (const ch of t.normalize("NFC")) {
    const c = ch.codePointAt(0)!;
    if (ESPECIALES[ch] !== undefined) s.push(ESPECIALES[ch]!);
    else if ((c >= 32 && c < 127) || (c >= 161 && c <= 255)) s.push(c);
    else if (c === 9 || c === 10 || c === 13) s.push(32);
  }
  return s;
}

export function anchoTexto(t: string, tam: number, negrita = false): number {
  const m = negrita ? NEGRITA : NORMAL;
  let n = 0;
  for (const c of codigos(t)) {
    const base = c < 127 ? c : String.fromCharCode(c).normalize("NFD").charCodeAt(0);
    n += m[base - 32] ?? 556;
  }
  return (n * tam) / 1000;
}

/** Parte un texto en renglones que quepan. Una palabra más larga que el renglón se corta. */
export function renglones(t: string, ancho: number, tam: number, negrita = false): string[] {
  const salida: string[] = [];
  for (const parrafo of t.split(/\r?\n/)) {
    let r = "";
    for (let palabra of parrafo.split(/\s+/)) {
      while (anchoTexto(palabra, tam, negrita) > ancho && palabra.length > 1) {
        let n = palabra.length - 1;
        while (n > 1 && anchoTexto(palabra.slice(0, n), tam, negrita) > ancho) n--;
        if (r) salida.push(r);
        salida.push(palabra.slice(0, n));
        r = "";
        palabra = palabra.slice(n);
      }
      const junto = r ? `${r} ${palabra}` : palabra;
      if (anchoTexto(junto, tam, negrita) <= ancho) r = junto;
      else {
        salida.push(r);
        r = palabra;
      }
    }
    salida.push(r);
  }
  return salida;
}

export interface ImagenPdf {
  ancho: number;
  alto: number;
  datos: Uint8Array;
  filtro: "DCTDecode" | "FlateDecode";
  gris?: boolean;
}

/** Un JPG va tal cual; un PNG se aplana sobre blanco. Otros formatos: null (el PDF sale sin logo). */
export async function imagenPdf(bytes: Uint8Array, tipo: string): Promise<ImagenPdf | null> {
  if (tipo === "image/jpeg") {
    for (let p = 2; p + 9 < bytes.length; ) {
      if (bytes[p] !== 0xff) return null;
      const marca = bytes[p + 1]!;
      if (marca >= 0xc0 && marca <= 0xcf && marca !== 0xc4 && marca !== 0xc8 && marca !== 0xcc) {
        const canales = bytes[p + 9]!;
        if (canales !== 1 && canales !== 3) return null;
        return { alto: (bytes[p + 5]! << 8) | bytes[p + 6]!, ancho: (bytes[p + 7]! << 8) | bytes[p + 8]!, datos: bytes, filtro: "DCTDecode", gris: canales === 1 };
      }
      p += 2 + ((bytes[p + 2]! << 8) | bytes[p + 3]!);
    }
    return null;
  }
  if (tipo !== "image/png") return null;
  const png = await leerPng(bytes, 160_000);
  if (!png) return null;
  const rgb = new Uint8Array(png.ancho * png.alto * 3);
  for (let i = 0, j = 0; i < png.rgba.length; i += 4) {
    const a = png.rgba[i + 3]! / 255;
    for (let k = 0; k < 3; k++) rgb[j++] = Math.round(png.rgba[i + k]! * a + 255 * (1 - a));
  }
  const flujo = new Blob([rgb]).stream().pipeThrough(new CompressionStream("deflate"));
  return { ancho: png.ancho, alto: png.alto, datos: new Uint8Array(await new Response(flujo).arrayBuffer()), filtro: "FlateDecode" };
}

type Color = readonly [number, number, number];
export const colorPdf = (hex: string): Color => (/^#[0-9a-f]{6}$/i.test(hex) ? [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as unknown as Color : [0.12, 0.56, 1]);
const n = (x: number) => String(Math.round(x * 100) / 100);

export class Pdf {
  private paginas: string[] = [""];
  constructor(private imagen: ImagenPdf | null = null, private titulo = "Documento") {}

  private pon(s: string): void {
    this.paginas[this.paginas.length - 1] += `${s}\n`;
  }
  nuevaPagina(): void {
    this.paginas.push("");
  }
  texto(t: string, x: number, y: number, o: { tam?: number; negrita?: boolean; color?: Color; derecha?: boolean } = {}): void {
    const tam = o.tam ?? 10;
    const hex = codigos(t).map((c) => c.toString(16).padStart(2, "0")).join("");
    const px = o.derecha ? x - anchoTexto(t, tam, o.negrita) : x;
    this.pon(`BT /${o.negrita ? "F2" : "F1"} ${n(tam)} Tf ${(o.color ?? [0.1, 0.12, 0.18]).map(n).join(" ")} rg ${n(px)} ${n(ALTO - y)} Td <${hex}> Tj ET`);
  }
  raya(x1: number, y: number, x2: number, color: Color = [0.82, 0.84, 0.88], grosor = 0.6): void {
    this.pon(`${color.map(n).join(" ")} RG ${n(grosor)} w ${n(x1)} ${n(ALTO - y)} m ${n(x2)} ${n(ALTO - y)} l S`);
  }
  caja(x: number, y: number, ancho: number, alto: number, color: Color): void {
    this.pon(`${color.map(n).join(" ")} rg ${n(x)} ${n(ALTO - y - alto)} ${n(ancho)} ${n(alto)} re f`);
  }
  logo(x: number, y: number, maxAncho: number, maxAlto: number): number {
    if (!this.imagen) return 0;
    const k = Math.min(maxAncho / this.imagen.ancho, maxAlto / this.imagen.alto);
    const w = this.imagen.ancho * k, al = this.imagen.alto * k;
    this.pon(`q ${n(w)} 0 0 ${n(al)} ${n(x)} ${n(ALTO - y - al)} cm /Im1 Do Q`);
    return al;
  }

  bytes(): Uint8Array {
    const enc = new TextEncoder();
    const partes: Uint8Array[] = [];
    const donde: number[] = [];
    let largo = 0;
    const suma = (b: Uint8Array | string) => {
      const u = typeof b === "string" ? enc.encode(b) : b;
      partes.push(u);
      largo += u.length;
    };
    const objeto = (i: number, cuerpo: string, flujo?: Uint8Array) => {
      donde[i] = largo;
      suma(`${i} 0 obj\n${cuerpo}\n`);
      if (flujo) { suma("stream\n"); suma(flujo); suma("\nendstream\n"); }
      suma("endobj\n");
    };
    const total = this.paginas.length;
    const conImagen = !!this.imagen;
    const base = conImagen ? 7 : 6; // 1 catálogo, 2 páginas, 3-4 letras, 5 datos, 6 imagen
    suma("%PDF-1.4\n");
    objeto(1, "<< /Type /Catalog /Pages 2 0 R /Lang (es-PA) >>");
    objeto(2, `<< /Type /Pages /Count ${total} /Kids [${this.paginas.map((_, i) => `${base + i * 2} 0 R`).join(" ")}] >>`);
    objeto(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    objeto(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    objeto(5, `<< /Title <${codigos(this.titulo).map((c) => c.toString(16).padStart(2, "0")).join("")}> /Producer (Juancito Ads OS) >>`);
    if (this.imagen) {
      const im = this.imagen;
      objeto(6, `<< /Type /XObject /Subtype /Image /Width ${im.ancho} /Height ${im.alto} /ColorSpace /${im.gris ? "DeviceGray" : "DeviceRGB"} /BitsPerComponent 8 /Filter /${im.filtro} /Length ${im.datos.length} >>`, im.datos);
    }
    this.paginas.forEach((p, i) => {
      const f = enc.encode(p);
      objeto(base + i * 2, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${ANCHO} ${ALTO}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${conImagen ? " /XObject << /Im1 6 0 R >>" : ""} >> /Contents ${base + i * 2 + 1} 0 R >>`);
      objeto(base + i * 2 + 1, `<< /Length ${f.length} >>`, f);
    });
    const objetos = base + total * 2;
    const xref = largo;
    suma(`xref\n0 ${objetos}\n0000000000 65535 f \n${Array.from({ length: objetos - 1 }, (_, i) => `${String(donde[i + 1]).padStart(10, "0")} 00000 n \n`).join("")}`);
    suma(`trailer\n<< /Size ${objetos} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    const todo = new Uint8Array(largo);
    let p = 0;
    for (const x of partes) { todo.set(x, p); p += x.length; }
    return todo;
  }
}
