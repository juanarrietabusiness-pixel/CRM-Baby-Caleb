/**
 * Códigos de 6 dígitos que cambian cada 30 s (RFC 6238), los de Google
 * Authenticator, Microsoft Authenticator, 1Password…
 */
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32(bytes: Uint8Array): string {
  let bits = 0, valor = 0, s = "";
  for (const b of bytes) {
    valor = (valor << 8) | b;
    bits += 8;
    while (bits >= 5) {
      s += B32[(valor >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) s += B32[(valor << (5 - bits)) & 31];
  return s;
}

export function deBase32(s: string): Uint8Array {
  const limpio = s.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0, valor = 0;
  const out: number[] = [];
  for (const ch of limpio) {
    valor = (valor << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((valor >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export function nuevoSecretoTotp(): string {
  const u = new Uint8Array(20);
  crypto.getRandomValues(u);
  return base32(u);
}

export async function codigoTotp(secreto: string, momento = Date.now(), paso = 30): Promise<string> {
  const contador = Math.floor(momento / 1000 / paso);
  const buf = new ArrayBuffer(8);
  const v = new DataView(buf);
  v.setUint32(0, Math.floor(contador / 2 ** 32));
  v.setUint32(4, contador >>> 0);
  const k = await crypto.subtle.importKey("raw", deBase32(secreto), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", k, buf));
  const o = (h[h.length - 1] ?? 0) & 15;
  const n = (((h[o] ?? 0) & 127) << 24) | ((h[o + 1] ?? 0) << 16) | ((h[o + 2] ?? 0) << 8) | (h[o + 3] ?? 0);
  return String(n % 1_000_000).padStart(6, "0");
}

/** Acepta el código de ahora y el de 30 s antes o después (relojes desfasados). */
export async function verificarTotp(secreto: string, codigo: string, momento = Date.now()): Promise<boolean> {
  const c = codigo.replace(/\s/g, "");
  if (!/^\d{6}$/.test(c)) return false;
  for (const d of [0, -30_000, 30_000]) {
    if ((await codigoTotp(secreto, momento + d)) === c) return true;
  }
  return false;
}

export function uriTotp(secreto: string, cuenta: string, emisor: string): string {
  return `otpauth://totp/${encodeURIComponent(`${emisor}:${cuenta}`)}?secret=${secreto}&issuer=${encodeURIComponent(emisor)}&algorithm=SHA1&digits=6&period=30`;
}
