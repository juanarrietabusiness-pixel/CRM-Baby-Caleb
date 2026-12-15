import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Env } from "../src/env";
import type { Ctx, Canal, Usuario } from "../src/nucleo/contexto";
import type { Rol } from "../src/nucleo/roles";
import { EMPRESAS } from "../src/plataforma/empresas.gen";
import { recursosDe } from "../src/plataforma/tenencia";
import { cifrar, hashClave } from "../src/seguridad/cripto";
import { codigoTotp, nuevoSecretoTotp } from "../src/seguridad/totp";
import { ejecutarAccion } from "../src/acciones/ejecutar";

export const E = env as unknown as Env;
export const agencia = EMPRESAS.find((e) => e.slug === "agencia")!;
export const prueba = EMPRESAS.find((e) => e.slug === "prueba")!;
export const dbDe = (slug: "agencia" | "prueba") => recursosDe(E, slug === "agencia" ? agencia : prueba).db;

let n = 0;
export const unico = (p: string) => `${p}${Date.now().toString(36)}${n++}`;

export interface Persona { usuario: Usuario; clave: string; totp?: string }

/** Una persona creada directo en la base (como si ya existiera). */
export async function persona(slug: "agencia" | "prueba", rol: Rol, o: { con2fa?: boolean } = {}): Promise<Persona> {
  const db = dbDe(slug);
  const id = unico("usr_");
  const correo = `${id}@ejemplo.test`;
  const clave = "clave-segura-123";
  const totp = o.con2fa ? nuevoSecretoTotp() : undefined;
  await db
    .prepare("INSERT INTO usuarios (id, nombre, correo, clave_hash, rol, totp_cifrado, totp_activo, creado_en, actualizado_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, `Persona ${rol}`, correo, rol === "agente" ? null : await hashClave(clave), rol, totp ? await cifrar(totp, E.OS_MASTER_KEY) : null, totp ? 1 : 0, Date.now(), Date.now())
    .run();
  return { usuario: { id, nombre: `Persona ${rol}`, correo, rol }, clave, ...(totp ? { totp } : {}) };
}

export async function instalar(slug: "agencia" | "prueba"): Promise<void> {
  await dbDe(slug).prepare("UPDATE empresa SET instalada = 1 WHERE id = 1").run();
}

export function ctxDe(slug: "agencia" | "prueba", usuario: Usuario, canal: Canal = "panel"): Ctx {
  const e = slug === "agencia" ? agencia : prueba;
  const { db, r2 } = recursosDe(E, e);
  return { env: E, empresa: e, db, r2, usuario, canal, ahora: Date.now() };
}

export const hacer = (ctx: Ctx, id: string, args: unknown) => ejecutarAccion({ ...ctx, ahora: Date.now() }, id, args);

// ── Un navegador de mentira, con cookies ───────────────────────────────────
export class Navegador {
  cookies = new Map<string, string>();
  constructor(public base: string) {}
  private guardar(r: Response) {
    for (const c of r.headers.getSetCookie()) {
      const [par] = c.split(";");
      const [k, ...v] = (par ?? "").split("=");
      if (!k) continue;
      const valor = v.join("=");
      if (/Max-Age=0/i.test(c) || valor === "") this.cookies.delete(k.trim());
      else this.cookies.set(k.trim(), valor);
    }
  }
  async ir(ruta: string, init: RequestInit = {}): Promise<Response> {
    const h = new Headers(init.headers);
    if (this.cookies.size) h.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const r = await SELF.fetch(`${this.base}${ruta}`, { ...init, headers: h, redirect: "manual" });
    this.guardar(r);
    return r;
  }
  enviar(ruta: string, datos: Record<string, string>, extra: Record<string, string> = {}): Promise<Response> {
    return this.ir(ruta, { method: "POST", body: new URLSearchParams(datos), headers: { "content-type": "application/x-www-form-urlencoded", origin: this.base, ...extra } });
  }
  /** Entra con correo y clave (y el código de 2 pasos si la persona lo tiene). */
  async entrar(p: Persona): Promise<void> {
    const r = await this.enviar("/ingresar", { correo: p.usuario.correo, clave: p.clave });
    if (r.status !== 303) throw new Error(`no entró: ${r.status} ${await r.text()}`);
    if (r.headers.get("location") === "/ingresar/2fa") {
      const r2 = await this.enviar("/ingresar/2fa", { codigo: await codigoTotp(p.totp!) });
      if (r2.status !== 303) throw new Error(`2FA falló: ${r2.status}`);
    }
  }
}

export const navegadorAgencia = () => new Navegador("https://agencia.juancitoads.com");
export const navegadorPrueba = () => new Navegador("https://prueba.juancitoads.com");

/** Una llamada JSON-RPC al MCP con una llave. */
export async function mcp(base: string, llave: string, method: string, params: unknown = {}, id: number | string = 1) {
  const r = await SELF.fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${llave}` },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  return { status: r.status, cuerpo: (await r.json().catch(() => null)) as { result?: Record<string, unknown> & { content?: { text: string }[]; isError?: boolean; tools?: { name: string }[] }; error?: { code: number; message: string } } | null };
}
