import { aleatorio, b64url, deB64 } from "../seguridad/cripto";

/**
 * Avisos al teléfono (web push) a mano, con WebCrypto: el cifrado del mensaje
 * (RFC 8291, aes128gcm) y la firma del negocio (VAPID, RFC 8292). El servicio
 * de avisos del navegador solo ve un bloque cifrado: lo abre el equipo.
 */
export interface EquipoPush { endpoint: string; p256dh: string; auth: string }

const te = new TextEncoder();
export const deB64url = (s: string): Uint8Array => deB64(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "="));

function unir(...partes: Uint8Array[]): Uint8Array {
  const r = new Uint8Array(partes.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of partes) { r.set(p, i); i += p.length; }
  return r;
}

async function hkdf(sal: Uint8Array, material: Uint8Array, info: Uint8Array, largo: number): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", material, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: sal, info }, k, largo * 8));
}

/** Solo los servicios de avisos de los navegadores: el sistema no manda nada a otra dirección. */
const SERVICIOS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*push\.apple\.com$/, /^([a-z0-9-]+\.)*notify\.windows\.com$/];
export function endpointValido(url: string): boolean {
  if (url.length > 1000 || !URL.canParse(url)) return false;
  const u = new URL(url);
  return u.protocol === "https:" && !u.port && !u.username && SERVICIOS.some((s) => s.test(u.hostname));
}

export async function cifrarPush(equipo: Pick<EquipoPush, "p256dh" | "auth">, texto: string): Promise<Uint8Array> {
  const suya = deB64url(equipo.p256dh);
  const llaveSuya = await crypto.subtle.importKey("raw", suya, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const par = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const mia = new Uint8Array((await crypto.subtle.exportKey("raw", par.publicKey)) as ArrayBuffer);
  // Los tipos de Workers llaman «$public» a lo que el estándar llama «public».
  const comun = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: llaveSuya } as unknown as SubtleCryptoDeriveKeyAlgorithm, par.privateKey, 256));
  const material = await hkdf(deB64url(equipo.auth), comun, unir(te.encode("WebPush: info\0"), suya, mia), 32);
  const sal = aleatorio(16);
  const llave = await crypto.subtle.importKey("raw", await hkdf(sal, material, te.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["encrypt"]);
  const iv = await hkdf(sal, material, te.encode("Content-Encoding: nonce\0"), 12);
  const cifrado = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, llave, unir(te.encode(texto), new Uint8Array([2]))));
  return unir(sal, new Uint8Array([0, 0, 16, 0, mia.length]), mia, cifrado);
}

export interface LlavesPush { publica: string; privada: string }

export async function nuevasLlavesPush(): Promise<LlavesPush> {
  const par = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  return {
    publica: b64url(new Uint8Array((await crypto.subtle.exportKey("raw", par.publicKey)) as ArrayBuffer)),
    privada: JSON.stringify(await crypto.subtle.exportKey("jwk", par.privateKey)),
  };
}

export async function firmaVapid(endpoint: string, llaves: LlavesPush, sitio: string, ahora: number): Promise<string> {
  const parte = (x: unknown) => b64url(te.encode(JSON.stringify(x)));
  const datos = `${parte({ typ: "JWT", alg: "ES256" })}.${parte({ aud: new URL(endpoint).origin, exp: Math.floor(ahora / 1000) + 12 * 3600, sub: sitio })}`;
  const k = await crypto.subtle.importKey("jwk", JSON.parse(llaves.privada) as JsonWebKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const f = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, k, te.encode(datos));
  return `vapid t=${datos}.${b64url(new Uint8Array(f))}, k=${llaves.publica}`;
}

/** Manda un aviso a un equipo. «fuera»: ese navegador ya no los recibe y hay que olvidarlo. */
export async function mandarPush(equipo: EquipoPush, datos: unknown, llaves: LlavesPush, sitio: string, ahora: number, pedir: typeof fetch = fetch): Promise<"ok" | "fuera" | "fallo"> {
  if (!endpointValido(equipo.endpoint)) return "fuera";
  const r = await pedir(equipo.endpoint, {
    method: "POST",
    headers: { "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: "86400", urgency: "high", authorization: await firmaVapid(equipo.endpoint, llaves, sitio, ahora) },
    body: await cifrarPush(equipo, JSON.stringify(datos)),
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
  });
  await r.body?.cancel();
  return r.ok ? "ok" : r.status === 404 || r.status === 410 ? "fuera" : "fallo";
}
