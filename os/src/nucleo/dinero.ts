/**
 * Dinero en centavos, siempre enteros. Un REAL suma 0.1 + 0.2 = 0.30000000000000004
 * y una factura no puede tener eso.
 */

export function aCentavos(texto: string | number): number | null {
  if (typeof texto === "number") return Number.isFinite(texto) ? Math.round(texto * 100) : null;
  const limpio = texto.replace(/[\s$B/.,]/g, (c) => (c === "." || c === "," ? c : "")).trim();
  if (limpio === "") return null;
  // Acepta "1,234.56", "1234.56" y "1234,56" (coma decimal si es la última y lleva 1–2 dígitos).
  let normal = limpio;
  const ultimaComa = normal.lastIndexOf(",");
  const ultimoPunto = normal.lastIndexOf(".");
  if (ultimaComa > ultimoPunto && /,\d{1,2}$/.test(normal)) normal = normal.replace(/\./g, "").replace(",", ".");
  else normal = normal.replace(/,/g, "");
  if (!/^-?\d+(\.\d{0,2})?$/.test(normal)) return null;
  return Math.round(Number(normal) * 100);
}

export function formatoDinero(centavos: number, moneda = "USD"): string {
  const signo = centavos < 0 ? "-" : "";
  const abs = Math.abs(centavos);
  const entero = Math.floor(abs / 100).toLocaleString("en-US");
  const dec = String(abs % 100).padStart(2, "0");
  const simbolo = moneda === "PAB" ? "B/." : "$";
  return `${signo}${simbolo}${entero}.${dec}`;
}

export const TASA_IMPUESTO: Record<string, number> = { itbms7: 700, itbms10: 1000, itbms15: 1500, exento: 0 };

/** ITBMS de una línea: base × tasa (en puntos básicos), redondeado al centavo. */
export function impuestoDe(baseCentavos: number, impuesto: string): number {
  const bp = TASA_IMPUESTO[impuesto] ?? 0;
  return Math.round((baseCentavos * bp) / 10_000);
}
