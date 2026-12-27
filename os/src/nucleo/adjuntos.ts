import { ErrorUsuario } from "./errores";

/** Un archivo que devuelve una acción (en la llave `adjunto` de su respuesta). */
export interface Adjunto {
  nombre: string;
  tipo: string;
  datos: Uint8Array;
}

/** Separa el archivo de lo demás: los bytes nunca van como texto. */
export function separarAdjunto(datos: unknown): { datos: unknown; adjunto: Adjunto | null } {
  const a = datos && typeof datos === "object" ? (datos as { adjunto?: Adjunto }).adjunto : undefined;
  if (!a || !(a.datos instanceof Uint8Array)) return { datos, adjunto: null };
  const { adjunto: _, ...resto } = datos as Record<string, unknown>;
  return { datos: resto, adjunto: a };
}

export function base64DeBytes(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export function bytesDeBase64(t: string): Uint8Array {
  try {
    return Uint8Array.from(atob(t.replace(/^data:[^,]+,/, "")), (ch) => ch.charCodeAt(0));
  } catch {
    throw new ErrorUsuario("El contenido no es base64 válido.");
  }
}
