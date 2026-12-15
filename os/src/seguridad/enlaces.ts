import { b64url } from "./cripto";

/**
 * Enlaces públicos firmados para mandarle al cliente su cotización o factura
 * por chat. El enlace dice qué documento es y lleva una firma HMAC con la llave
 * maestra: no se puede adivinar ni cambiar el id para ver el de otro.
 */
export type TipoEnlace = "fac" | "ven";

async function firma(maestra: string, texto: string): Promise<string> {
  const llave = await crypto.subtle.importKey("raw", new TextEncoder().encode(`enlaces:${maestra}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", llave, new TextEncoder().encode(texto)))).slice(0, 22);
}

export async function firmarEnlace(maestra: string | undefined, empresa: string, tipo: TipoEnlace, id: string): Promise<string> {
  if (!maestra) throw new Error("Falta la llave maestra.");
  return `${tipo}.${id}.${await firma(maestra, `${empresa}:${tipo}:${id}`)}`;
}

export async function leerEnlace(maestra: string | undefined, empresa: string, token: string): Promise<{ tipo: TipoEnlace; id: string } | null> {
  if (!maestra) return null;
  const [tipo, id, f] = token.split(".");
  if ((tipo !== "fac" && tipo !== "ven") || !id || !f) return null;
  const esperado = await firma(maestra, `${empresa}:${tipo}:${id}`);
  if (esperado.length !== f.length) return null;
  let d = 0;
  for (let i = 0; i < f.length; i++) d |= f.charCodeAt(i) ^ esperado.charCodeAt(i);
  return d === 0 ? { tipo, id } : null;
}
