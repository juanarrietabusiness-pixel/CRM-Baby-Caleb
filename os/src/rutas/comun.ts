import { separarAdjunto } from "../nucleo/adjuntos";
import type { Context } from "hono";
import type { Env } from "../env";
import type { Ctx } from "../nucleo/contexto";
import type { EmpresaRegistrada } from "../plataforma/empresas.gen";
import type { Marco } from "../ui/layout";
import type { Html } from "../ui/html";
import { ejecutarAccion, type Resultado } from "../acciones/ejecutar";
import { b64url, deB64 } from "../seguridad/cripto";
import type { Sesion } from "../seguridad/sesiones";

export interface Variables {
  empresaReg: EmpresaRegistrada;
  db: D1Database;
  r2: R2Bucket;
  ctx: Ctx;
  marco: Marco;
  sesionId: string;
  sesion?: Sesion;
}

export type App = { Bindings: Env; Variables: Variables };
export type C = Context<App>;

export const COOKIE_AVISO = "os_aviso";

export function esSegura(c: C): boolean {
  return new URL(c.req.url).protocol === "https:";
}

/** Deja algo corriendo después de contestar (en las pruebas, sin contexto de ejecución, se espera). */
export function despuesDe(c: C): NonNullable<Ctx["despues"]> {
  return (p) => c.executionCtx.waitUntil(p.catch((err) => console.error("lo de después de contestar falló", err)));
}

export function html(c: C, cuerpo: Html, status = 200): Response {
  return c.html(cuerpo.s, status as 200);
}

/** Deja un aviso para la próxima página (sobrevive al redirect). */
export function avisar(c: C, texto: string, tipo: "ok" | "bad" = "ok"): void {
  const v = b64url(new TextEncoder().encode(JSON.stringify({ texto, tipo })));
  c.header("Set-Cookie", `${COOKIE_AVISO}=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=60${esSegura(c) ? "; Secure" : ""}`, { append: true });
}

export function leerAviso(valor: string | null): { texto: string; tipo: "ok" | "bad" } | null {
  if (!valor) return null;
  try {
    const s = valor.replace(/-/g, "+").replace(/_/g, "/");
    const j = JSON.parse(new TextDecoder().decode(deB64(s + "=".repeat((4 - (s.length % 4)) % 4)))) as { texto: string; tipo: "ok" | "bad" };
    return typeof j.texto === "string" ? { texto: j.texto.slice(0, 300), tipo: j.tipo === "bad" ? "bad" : "ok" } : null;
  } catch {
    return null;
  }
}

/**
 * Redirige con 303 (después de un POST) — funciona con htmx y sin él.
 *
 * Cuando el panel manda `X-Directo`, index.ts convierte este HX-Location en la
 * página ya pintada: el navegador se ahorra el segundo viaje.
 */
export function ir(c: C, ruta: string): Response {
  if (c.req.header("hx-request")) {
    c.header("HX-Location", JSON.stringify({ path: ruta, target: "body" }));
    return c.body(null, 200);
  }
  return c.redirect(ruta, 303);
}

export type Cuerpo = Record<string, string | File | (string | File)[]>;

export async function formulario(c: C): Promise<Cuerpo> {
  return (await c.req.parseBody({ all: true })) as Cuerpo;
}

export function txt(b: Cuerpo, k: string): string | undefined {
  const v = b[k];
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === "string" ? s.trim() : undefined;
}

/** Texto o undefined si viene vacío (para no pisar con "" lo que no se tocó). */
export function txtOpc(b: Cuerpo, k: string): string | undefined {
  const s = txt(b, k);
  return s === undefined || s === "" ? undefined : s;
}

export function marcado(b: Cuerpo, k: string): boolean {
  return txt(b, k) === "1" || txt(b, k) === "on";
}

export function lista(b: Cuerpo, k: string): string[] {
  return (txt(b, k) ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}

/** Corre una acción desde el panel con el contexto de la petición. */
export function correrAccion(c: C, id: string, args: unknown): Promise<Resultado> {
  return ejecutarAccion(c.get("ctx"), id, args);
}

/** Solo rutas internas como destino de "volver" (nada de redirecciones abiertas). */
export function rutaSegura(r: string | undefined, porDefecto = "/"): string {
  return r && r.startsWith("/") && !r.startsWith("//") ? r : porDefecto;
}

export function textoError(r: Resultado): string {
  return r.ok ? "" : r.mensaje;
}

/** Los datos de una acción que salió bien (o null si falló o quedó por confirmar). */
export function datosDe<T>(r: Resultado): T | null {
  return r.ok && "datos" in r ? (r.datos as T) : null;
}

/** Número de página desde ?p= */
export function paginaDe(c: C): number {
  const n = Number(c.req.query("p") ?? "1");
  return Number.isInteger(n) && n >= 1 && n <= 10_000 ? n : 1;
}

/** Todos los valores de un campo repetido (líneas de un documento), con los vacíos, para no desalinear filas. */
export function valores(b: Cuerpo, k: string): string[] {
  const v = b[k] ?? b[`${k}[]`];
  if (v === undefined) return [];
  return (Array.isArray(v) ? v : [v]).map((x) => (typeof x === "string" ? x.trim() : ""));
}

/** Un PDF para guardar. */
export const respuestaPdf = (b: Uint8Array, nombre: string): Response =>
  new Response(b, { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${nombre.replace(/[^\w.\-]+/g, "_")}"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff", "x-robots-tag": "noindex" } });

/** Lo que devuelve facturas.pdf o ventas.pdf, como descarga. null si no se pudo. */
export function bajarPdf(r: Resultado): Response | null {
  const a = r.ok && !("porConfirmar" in r) ? separarAdjunto(r.datos).adjunto : null;
  return a ? respuestaPdf(a.datos, a.nombre) : null;
}
