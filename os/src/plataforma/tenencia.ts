import type { Env } from "../env";
import { EMPRESAS, type EmpresaRegistrada } from "./empresas.gen";

/**
 * ¿De qué empresa es esta petición?
 *
 * 1. Por el dominio: agenciacrm.juancitoads.com → "agencia" (cada empresa
 *    tiene su host en empresas.json; el patrón es <empresa>crm.juancitoads.com).
 * 2. En la URL compartida de workers.dev no hay subdominio por empresa: ahí
 *    se elige entrando a /e/<slug>, que deja una cookie.
 *
 * Nunca se adivina: si no se puede saber, no hay empresa y se contesta 404.
 * Así ninguna petición cae por accidente en la base de otro negocio.
 */
export const COOKIE_EMPRESA = "os_empresa";

export function buscarEmpresa(slug: string | null | undefined): EmpresaRegistrada | null {
  if (!slug) return null;
  return EMPRESAS.find((e) => e.slug === slug) ?? null;
}

export function empresaPorHost(host: string): EmpresaRegistrada | null {
  const h = host.toLowerCase().split(":")[0] ?? "";
  const porHost = EMPRESAS.find((e) => e.hosts.includes(h));
  if (porHost) return porHost;
  // workers.dev y localhost son URLs compartidas: el primer pedazo NO es una empresa.
  if (h.endsWith(".workers.dev") || h === "localhost" || h === "127.0.0.1") return null;
  const primero = h.split(".")[0] ?? "";
  // <empresa>crm.juancitoads.com, aunque el host aún no esté en empresas.json.
  return buscarEmpresa(primero) ?? (primero.endsWith("crm") ? buscarEmpresa(primero.slice(0, -3)) : null);
}

export function leerCookie(cabecera: string | null, nombre: string): string | null {
  if (!cabecera) return null;
  for (const parte of cabecera.split(";")) {
    const [k, ...v] = parte.trim().split("=");
    if (k === nombre) return decodeURIComponent(v.join("="));
  }
  return null;
}

export function empresaDePeticion(req: Request): EmpresaRegistrada | null {
  const url = new URL(req.url);
  return empresaPorHost(url.host) ?? buscarEmpresa(leerCookie(req.headers.get("cookie"), COOKIE_EMPRESA));
}

export interface Recursos {
  db: D1Database;
  r2: R2Bucket;
}

export function recursosDe(env: Env, e: EmpresaRegistrada): Recursos {
  const db = env[e.d1] as D1Database | undefined;
  const r2 = env[e.r2] as R2Bucket | undefined;
  if (!db || !r2) throw new Error(`la empresa ${e.slug} no tiene sus recursos atados al Worker`);
  return { db, r2 };
}
