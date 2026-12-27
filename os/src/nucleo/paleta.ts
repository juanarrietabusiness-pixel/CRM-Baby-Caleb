/**
 * Los colores de un logo, para proponer el color principal del panel.
 *
 * Un solo algoritmo, en el servidor: el navegador solo reduce la imagen a unos
 * pocos píxeles (sirve para PNG, JPG, WEBP y SVG) y aquí se decide. Sin
 * navegador (o por MCP), el servidor lee él mismo el PNG o el SVG guardado.
 * Es una propuesta: la persona la acepta o escoge otro.
 */

export interface PaletaLogo {
  /** Hasta 5 colores del logo, del más presente al menos (sin el fondo blanco). */
  colores: string[];
  /** El que mejor sirve de color principal (botones y resaltados), o null si el logo no tiene color. */
  propuesto: string | null;
}

const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((x) => Math.round(x).toString(16).padStart(2, "0")).join("")}`.toUpperCase();

function hsl(r: number, g: number, b: number): { s: number; l: number } {
  const R = r / 255, G = g / 255, B = b / 255;
  const max = Math.max(R, G, B), min = Math.min(R, G, B);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  return { s, l };
}

const distancia = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);

/** De píxeles RGBA (4 bytes por píxel) a la paleta. */
export function paletaDePixeles(rgba: ArrayLike<number>): PaletaLogo {
  const cubos = new Map<number, { n: number; r: number; g: number; b: number }>();
  let opacos = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const a = rgba[i + 3]!;
    if (a < 128) continue;
    const r = rgba[i]!, g = rgba[i + 1]!, b = rgba[i + 2]!;
    opacos++;
    const k = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const c = cubos.get(k);
    if (c) { c.n++; c.r += r; c.g += g; c.b += b; } else cubos.set(k, { n: 1, r, g, b });
  }
  return elegir(
    [...cubos.values()].map((c) => ({ n: c.n, rgb: [c.r / c.n, c.g / c.n, c.b / c.n] })),
    opacos,
  );
}

function elegir(cubos: { n: number; rgb: number[] }[], total: number): PaletaLogo {
  if (!total) return { colores: [], propuesto: null };
  cubos.sort((a, b) => b.n - a.n);
  // Junta los parecidos: el antialias del borde no cuenta como otro color.
  const grupos: { n: number; rgb: number[] }[] = [];
  for (const c of cubos) {
    const g = grupos.find((x) => distancia(x.rgb, c.rgb) < 48);
    if (g) g.n += c.n;
    else grupos.push({ n: c.n, rgb: c.rgb });
  }
  grupos.sort((a, b) => b.n - a.n);
  const visibles = grupos.filter((g) => g.n / total >= 0.01 && hsl(g.rgb[0]!, g.rgb[1]!, g.rgb[2]!).l < 0.94);
  const colores = visibles.slice(0, 5).map((g) => hex(g.rgb[0]!, g.rgb[1]!, g.rgb[2]!));
  // El principal: con color de verdad (ni gris, ni casi blanco, ni casi negro),
  // y entre esos, el que más se ve, pesando un poco la saturación.
  let mejor: { p: number; c: string } | null = null;
  for (const g of visibles.slice(0, 8)) {
    const { s, l } = hsl(g.rgb[0]!, g.rgb[1]!, g.rgb[2]!);
    if (s < 0.25 || l < 0.12 || l > 0.85) continue;
    const p = (g.n / total) * (0.5 + s);
    if (!mejor || p > mejor.p) mejor = { p, c: hex(g.rgb[0]!, g.rgb[1]!, g.rgb[2]!) };
  }
  return { colores, propuesto: mejor?.c ?? null };
}

/** Un SVG: cuenta los colores que nombra (#abc, #aabbcc, rgb()). */
export function paletaDeSvg(texto: string): PaletaLogo {
  const cubos: { n: number; rgb: number[] }[] = [];
  const sumar = (rgb: number[]) => {
    const c = cubos.find((x) => distancia(x.rgb, rgb) < 1);
    if (c) c.n++;
    else cubos.push({ n: 1, rgb });
  };
  for (const m of texto.matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})\b/gi)) {
    const v = m[1]!;
    const largo = v.length === 3 ? v.split("").map((x) => x + x).join("") : v;
    const n = parseInt(largo, 16);
    sumar([(n >> 16) & 255, (n >> 8) & 255, n & 255]);
  }
  for (const m of texto.matchAll(/rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/gi)) sumar([Number(m[1]), Number(m[2]), Number(m[3])].map((x) => Math.min(255, x)));
  return elegir(cubos, cubos.reduce((s, c) => s + c.n, 0));
}

/**
 * Lee un PNG (8 o 16 bits, sin entrelazar) y devuelve sus píxeles en RGBA,
 * tomando como mucho ~40 000 para no gastar. null si no lo entiende.
 */
export async function pixelesDePng(bytes: Uint8Array): Promise<Uint8Array | null> {
  return (await leerPng(bytes))?.rgba ?? null;
}

/** Lo mismo, con el tamaño de lo que devuelve. `maximo`: cuántos píxeles como mucho. */
export async function leerPng(bytes: Uint8Array, maximo = 40_000): Promise<{ ancho: number; alto: number; rgba: Uint8Array } | null> {
  const firma = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 33 || firma.some((b, i) => bytes[i] !== b)) return null;
  const vista = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let ancho = 0, alto = 0, bits = 0, tipo = 0, entrelazado = 0;
  let paleta: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const datos: Uint8Array[] = [];
  for (let p = 8; p + 8 <= bytes.length; ) {
    const largo = vista.getUint32(p);
    const nombre = String.fromCharCode(...bytes.subarray(p + 4, p + 8));
    const cuerpo = bytes.subarray(p + 8, p + 8 + largo);
    if (nombre === "IHDR") {
      ancho = vista.getUint32(p + 8); alto = vista.getUint32(p + 12);
      bits = cuerpo[8]!; tipo = cuerpo[9]!; entrelazado = cuerpo[12]!;
    } else if (nombre === "PLTE") paleta = cuerpo;
    else if (nombre === "tRNS") trns = cuerpo;
    else if (nombre === "IDAT") datos.push(cuerpo);
    else if (nombre === "IEND") break;
    p += 12 + largo;
  }
  const canales = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[tipo];
  if (!ancho || !alto || !canales || entrelazado || (bits !== 8 && bits !== 16) || (tipo === 3 && (!paleta || bits !== 8))) return null;
  if (ancho * alto > 25_000_000) return null;

  let crudo: Uint8Array;
  try {
    const flujo = new Blob(datos).stream().pipeThrough(new DecompressionStream("deflate"));
    crudo = new Uint8Array(await new Response(flujo).arrayBuffer());
  } catch {
    return null;
  }
  const bpp = canales * (bits / 8);
  const fila = ancho * bpp;
  if (crudo.length < (fila + 1) * alto) return null;

  // Quita los filtros de cada fila (hay que hacerlo con todas: cada una depende de la anterior).
  const limpio = new Uint8Array(fila * alto);
  for (let y = 0; y < alto; y++) {
    const filtro = crudo[y * (fila + 1)]!;
    const o = y * (fila + 1) + 1;
    const d = y * fila;
    for (let x = 0; x < fila; x++) {
      const c = crudo[o + x]!;
      const izq = x >= bpp ? limpio[d + x - bpp]! : 0;
      const arr = y > 0 ? limpio[d - fila + x]! : 0;
      const diag = x >= bpp && y > 0 ? limpio[d - fila + x - bpp]! : 0;
      let v: number;
      if (filtro === 0) v = c;
      else if (filtro === 1) v = c + izq;
      else if (filtro === 2) v = c + arr;
      else if (filtro === 3) v = c + ((izq + arr) >> 1);
      else if (filtro === 4) {
        const pp = izq + arr - diag;
        const pa = Math.abs(pp - izq), pb = Math.abs(pp - arr), pc = Math.abs(pp - diag);
        v = c + (pa <= pb && pa <= pc ? izq : pb <= pc ? arr : diag);
      } else return null;
      limpio[d + x] = v & 255;
    }
  }

  // Muestra parejo: como mucho ~200 × 200 píxeles.
  const paso = Math.max(1, Math.ceil(Math.sqrt((ancho * alto) / maximo)));
  const salida: number[] = [];
  const b = bits / 8; // con 16 bits se toma el byte alto
  for (let y = 0; y < alto; y += paso) {
    for (let x = 0; x < ancho; x += paso) {
      const i = y * fila + x * bpp;
      const m = (k: number) => limpio[i + k * b]!;
      if (tipo === 0) salida.push(m(0), m(0), m(0), 255);
      else if (tipo === 2) salida.push(m(0), m(1), m(2), 255);
      else if (tipo === 4) salida.push(m(0), m(0), m(0), m(1));
      else if (tipo === 6) salida.push(m(0), m(1), m(2), m(3));
      else {
        const k = limpio[i]!;
        salida.push(paleta![k * 3] ?? 0, paleta![k * 3 + 1] ?? 0, paleta![k * 3 + 2] ?? 0, trns && k < trns.length ? trns[k]! : 255);
      }
    }
  }
  return { ancho: Math.ceil(ancho / paso), alto: Math.ceil(alto / paso), rgba: Uint8Array.from(salida) };
}

/** Los píxeles que reduce el navegador llegan en base64; se aceptan hasta 96 × 96. */
export function pixelesDeBase64(b64: string | undefined | null): Uint8Array | null {
  if (!b64 || b64.length > 50_000 || !/^[A-Za-z0-9+/=]+$/.test(b64)) return null;
  try {
    const bin = atob(b64);
    if (bin.length < 4 || bin.length % 4 || bin.length > 96 * 96 * 4) return null;
    return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  } catch {
    return null;
  }
}

/** La paleta de un archivo de logo, si el servidor lo sabe leer (PNG o SVG). */
export async function paletaDeArchivo(bytes: Uint8Array, tipo: string): Promise<PaletaLogo | null> {
  if (tipo === "image/svg+xml") return paletaDeSvg(new TextDecoder().decode(bytes));
  if (tipo === "image/png") {
    const px = await pixelesDePng(bytes);
    return px ? paletaDePixeles(px) : null;
  }
  return null;
}
