/** Normalizaciones de datos de Panamá. */

/**
 * El celular es la llave del contacto, así que se guarda de UNA forma:
 * solo dígitos, con código de país. "6123-4567" → "50761234567".
 * Devuelve null si no parece un número.
 */
export function normalizarCelular(entrada: string | null | undefined): string | null {
  if (!entrada) return null;
  let d = entrada.replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 8 && /^[6]/.test(d)) d = `507${d}`; // móvil panameño sin código
  if (d.length === 7) d = `507${d}`; // fijo panameño sin código
  if (d.length < 8 || d.length > 15) return null;
  return d;
}

export function celularBonito(d: string | null | undefined): string {
  if (!d) return "";
  if (d.startsWith("507") && d.length === 11) return `+507 ${d.slice(3, 7)}-${d.slice(7)}`;
  if (d.startsWith("507") && d.length === 10) return `+507 ${d.slice(3, 6)}-${d.slice(6)}`;
  return `+${d}`;
}

export function correoValido(c: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(c);
}

/** Pone "María josé PÉREZ" como "María José Pérez". */
export function nombrePropio(n: string): string {
  return n
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase()
    .replace(/(^|[\s-])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase());
}
