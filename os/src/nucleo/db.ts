/** Ayudas mínimas sobre D1. Nada de ORM: SQL a la vista. */

export function id(prefijo: string): string {
  const b = new Uint8Array(10);
  crypto.getRandomValues(b);
  const alfabeto = "0123456789abcdefghjkmnpqrstvwxyz";
  let s = "";
  for (const x of b) s += alfabeto[x % 32];
  return `${prefijo}_${s}`;
}

export async function uno<T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T | null> {
  return (await db.prepare(sql).bind(...params).first<T>()) ?? null;
}

export async function todos<T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T[]> {
  const r = await db.prepare(sql).bind(...params).all<T>();
  return r.results ?? [];
}

export async function correr(db: D1Database, sql: string, ...params: unknown[]): Promise<D1Result> {
  return db.prepare(sql).bind(...params).run();
}

export function jsonSeguro<T>(texto: string | null | undefined, porDefecto: T): T {
  if (!texto) return porDefecto;
  try {
    return JSON.parse(texto) as T;
  } catch {
    return porDefecto;
  }
}

/** Fecha de calendario en Panamá (UTC−5, sin horario de verano). */
export function hoyPanama(ahora = Date.now()): string {
  return new Date(ahora - 5 * 3600_000).toISOString().slice(0, 10);
}
