import { sha256 } from "./cripto";

/** Códigos para entrar cuando no se tiene el teléfono. Se ven una vez; en la base queda solo su huella. */
export const CUANTOS_CODIGOS = 8;
// Sin 0/o, 1/l/i: se copian a mano.
const LETRAS = "abcdefghjkmnpqrstuvwxyz23456789";

const limpio = (c: string) => c.toLowerCase().replace(/[^a-z0-9]/g, "");
const huella = (usuarioId: string, codigo: string) => sha256(`${usuarioId}:${limpio(codigo)}`);

function unCodigo(): string {
  let s = "";
  while (s.length < 10) {
    // 248 = 31 × 8: por encima se descarta, para que todas las letras salgan igual.
    for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < 248 && s.length < 10) s += LETRAS[b % 31];
  }
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}

/** Hace ocho códigos nuevos; los anteriores dejan de servir. */
export async function nuevosCodigos(db: D1Database, usuarioId: string, ahora: number): Promise<string[]> {
  const codigos = Array.from({ length: CUANTOS_CODIGOS }, unCodigo);
  const huellas = await Promise.all(codigos.map((c) => huella(usuarioId, c)));
  await db.batch([
    db.prepare("DELETE FROM codigos_respaldo WHERE usuario_id = ?").bind(usuarioId),
    ...huellas.map((x) => db.prepare("INSERT INTO codigos_respaldo (hash, usuario_id, creado_en) VALUES (?, ?, ?)").bind(x, usuarioId, ahora)),
  ]);
  return codigos;
}

/** Gasta un código: cada uno sirve una sola vez, aunque lleguen dos intentos a la vez. */
export async function usarCodigo(db: D1Database, usuarioId: string, codigo: string, ahora: number): Promise<boolean> {
  if (limpio(codigo).length !== 10) return false;
  const r = await db.prepare("UPDATE codigos_respaldo SET usado_en = ? WHERE hash = ? AND usuario_id = ? AND usado_en IS NULL").bind(ahora, await huella(usuarioId, codigo), usuarioId).run();
  return r.meta.changes > 0;
}

export async function codigosQueQuedan(db: D1Database, usuarioId: string): Promise<number> {
  return (await db.prepare("SELECT COUNT(*) AS n FROM codigos_respaldo WHERE usuario_id = ? AND usado_en IS NULL").bind(usuarioId).first<{ n: number }>())?.n ?? 0;
}
