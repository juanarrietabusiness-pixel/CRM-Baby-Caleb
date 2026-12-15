/** Criptografía con WebCrypto. Nada hecho a mano salvo el formato de guardado. */

const te = new TextEncoder();

export function b64(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const x of u) s += String.fromCharCode(x);
  return btoa(s);
}

export function deB64(s: string): Uint8Array {
  const bin = atob(s);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}

export function b64url(bytes: Uint8Array): string {
  return b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function aleatorio(n = 32): Uint8Array {
  const u = new Uint8Array(n);
  crypto.getRandomValues(u);
  return u;
}

export function token(n = 32): string {
  return b64url(aleatorio(n));
}

export async function sha256(texto: string): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", te.encode(texto));
  return [...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Comparación en tiempo constante (para hashes del mismo largo). */
export function iguales(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// ── Contraseñas: PBKDF2-SHA256, 100 000 vueltas (el máximo que acepta Workers) ──
const VUELTAS = 100_000;

async function derivar(clave: string, sal: Uint8Array, vueltas: number): Promise<Uint8Array> {
  const base = await crypto.subtle.importKey("raw", te.encode(clave), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: sal, iterations: vueltas }, base, 256);
  return new Uint8Array(bits);
}

export async function hashClave(clave: string): Promise<string> {
  const sal = aleatorio(16);
  const h = await derivar(clave, sal, VUELTAS);
  return `pbkdf2$${VUELTAS}$${b64(sal)}$${b64(h)}`;
}

export async function verificarClave(clave: string, guardado: string | null): Promise<boolean> {
  if (!guardado) return false;
  const [alg, v, sal, h] = guardado.split("$");
  if (alg !== "pbkdf2" || !v || !sal || !h) return false;
  const calc = await derivar(clave, deB64(sal), Number(v));
  return iguales(b64(calc), h);
}

export function claveSegura(clave: string): string | null {
  if (clave.length < 10) return "La contraseña debe tener al menos 10 caracteres.";
  if (!/[a-zA-Z]/.test(clave) || !/\d/.test(clave)) return "La contraseña debe mezclar letras y números.";
  return null;
}

// ── Cifrado de secretos: AES-256-GCM con la llave maestra del Worker ──
async function llaveMaestra(maestra: string | undefined): Promise<CryptoKey> {
  if (!maestra || maestra.length < 32) {
    throw new Error("Falta OS_MASTER_KEY en el Worker: no se pueden guardar claves cifradas.");
  }
  const material = await crypto.subtle.digest("SHA-256", te.encode(maestra));
  return crypto.subtle.importKey("raw", material, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function cifrar(texto: string, maestra: string | undefined): Promise<string> {
  const k = await llaveMaestra(maestra);
  const iv = aleatorio(12);
  const c = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, te.encode(texto));
  return `v1.${b64(iv)}.${b64(c)}`;
}

export async function descifrar(sobre: string, maestra: string | undefined): Promise<string> {
  const [v, iv, c] = sobre.split(".");
  if (v !== "v1" || !iv || !c) throw new Error("secreto con formato desconocido");
  const k = await llaveMaestra(maestra);
  const p = await crypto.subtle.decrypt({ name: "AES-GCM", iv: deB64(iv) }, k, deB64(c));
  return new TextDecoder().decode(p);
}
