import { Hono } from "hono";
import type { App, C } from "./comun";
import { esSegura, html } from "./comun";
import { h, ico } from "../ui/html";
import { paginaSuelta } from "../ui/layout";
import { aviso } from "../ui/componentes";
import { correr, id, jsonSeguro, uno } from "../nucleo/db";
import { leerEmpresa } from "../nucleo/empresa";
import { NOMBRE_ROL } from "../nucleo/roles";
import { sentenciaBitacora } from "../nucleo/bitacora";
import type { Ctx, Usuario } from "../nucleo/contexto";
import { b64url, iguales, sha256, token } from "../seguridad/cripto";
import { COOKIE_SESION, leerSesion, type Sesion } from "../seguridad/sesiones";
import { empresaPorHost, leerCookie, recursosDe } from "../plataforma/tenencia";
import type { EmpresaRegistrada } from "../plataforma/empresas.gen";

/**
 * OAuth 2.1 para el MCP: lo que pide claude.ai para «Agregar conector
 * personalizado». La persona pega https://<empresa>crm.juancitoads.com/mcp,
 * Claude la manda a ESTA pantalla, entra con su contraseña y su código de
 * 2 pasos, ve qué pide y toca «Permitir». Ninguna llave viaja en la URL.
 *
 *   /.well-known/oauth-protected-resource   dónde está el servidor de permisos (RFC 9728)
 *   /.well-known/oauth-authorization-server sus direcciones (RFC 8414)
 *   POST /oauth/register                    registro dinámico del programa (RFC 7591)
 *   GET|POST /oauth/authorize               la pantalla de permiso (con sesión del panel)
 *   POST /oauth/token                       canje del código (PKCE S256) y refresco
 *
 * Solo por el dominio propio de la empresa: así nunca se confunde de base.
 * Lo que Claude recibe es una fila de claves_api (ver 0008_oauth_conector.sql).
 */

/** Cuánto dura el acceso antes de renovarse solo. */
export const ACCESO_MS = 3600_000;
/** Sin usarse este tiempo, el conector se vence y hay que volver a entrar. */
export const REFRESCO_MS = 30 * 24 * 3600_000;
const CODIGO_MS = 10 * 60_000;
const MAX_CLIENTES = 500;
export const COOKIE_VOLVER = "os_volver";

/** A dónde puede volver el permiso: Claude en la web y Claude Code en la computadora. */
export function regresoPermitido(uri: string): boolean {
  if (uri === "https://claude.ai/api/mcp/auth_callback" || uri === "https://claude.com/api/mcp/auth_callback") return true;
  try {
    const u = new URL(uri);
    return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1") && !u.username && !u.password && !u.hash;
  } catch {
    return false;
  }
}

const sinCache = { "Cache-Control": "no-store", Pragma: "no-cache" };
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "content-type, authorization, mcp-protocol-version" };
const jsonCors = (cuerpo: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { "content-type": "application/json; charset=utf-8", ...cors, ...extra } });
const errorOAuth = (error: string, descripcion: string, status = 400) => jsonCors({ error, error_description: descripcion }, status, sinCache);

function empresaDe(c: C): EmpresaRegistrada | null {
  return empresaPorHost(new URL(c.req.url).host);
}
const origenDe = (c: C) => new URL(c.req.url).origin;

/** La dirección de la ficha de metadatos que el 401 del MCP le señala a Claude. */
export function urlMetadatosRecurso(origen: string): string {
  return `${origen}/.well-known/oauth-protected-resource`;
}

// ── Lo público: metadatos, registro y canje (sin sesión; antes de todo lo demás) ──
export const oauthPublico = new Hono<App>();

oauthPublico.options("/.well-known/*", () => new Response(null, { status: 204, headers: cors }));
oauthPublico.options("/oauth/register", () => new Response(null, { status: 204, headers: cors }));
oauthPublico.options("/oauth/token", () => new Response(null, { status: 204, headers: cors }));

const fichaRecurso = (c: C) => {
  if (!empresaDe(c)) return jsonCors({ error: "Entre por el dominio de su empresa." }, 404);
  const o = origenDe(c);
  return jsonCors({ resource: `${o}/mcp`, authorization_servers: [o], bearer_methods_supported: ["header"], resource_name: "Juancito Ads OS" });
};
oauthPublico.get("/.well-known/oauth-protected-resource", fichaRecurso);
oauthPublico.get("/.well-known/oauth-protected-resource/mcp", fichaRecurso);

const fichaServidor = (c: C) => {
  if (!empresaDe(c)) return jsonCors({ error: "Entre por el dominio de su empresa." }, 404);
  const o = origenDe(c);
  return jsonCors({
    issuer: o,
    authorization_endpoint: `${o}/oauth/authorize`,
    token_endpoint: `${o}/oauth/token`,
    registration_endpoint: `${o}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["mcp"],
  });
};
oauthPublico.get("/.well-known/oauth-authorization-server", fichaServidor);
oauthPublico.get("/.well-known/oauth-authorization-server/mcp", fichaServidor);

async function cuerpoDe(c: C): Promise<Record<string, unknown>> {
  const tipo = c.req.header("content-type") ?? "";
  try {
    if (tipo.includes("application/json")) return ((await c.req.json()) as Record<string, unknown>) ?? {};
    const f = await c.req.parseBody();
    return Object.fromEntries(Object.entries(f).filter(([, v]) => typeof v === "string"));
  } catch {
    return {};
  }
}
const cad = (b: Record<string, unknown>, k: string) => (typeof b[k] === "string" ? (b[k] as string).trim() : "");

oauthPublico.post("/oauth/register", async (c) => {
  const e = empresaDe(c);
  if (!e) return errorOAuth("invalid_request", "Entre por el dominio de su empresa.", 404);
  const { db } = recursosDe(c.env, e);
  const b = await cuerpoDe(c);
  const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.filter((u): u is string => typeof u === "string") : [];
  if (!uris.length || uris.length > 5) return errorOAuth("invalid_redirect_uri", "Hace falta al menos una dirección de regreso.");
  const mala = uris.find((u) => !regresoPermitido(u));
  if (mala) return errorOAuth("invalid_redirect_uri", "Esa dirección de regreso no es de Claude: este sistema solo se conecta con Claude.");
  const metodo = cad(b, "token_endpoint_auth_method") || "none";
  if (metodo !== "none") return errorOAuth("invalid_client_metadata", "Solo programas públicos con PKCE (token_endpoint_auth_method = none).");
  const n = await uno<{ n: number }>(db, "SELECT COUNT(*) AS n FROM oauth_clientes");
  if ((n?.n ?? 0) >= MAX_CLIENTES) return errorOAuth("invalid_request", "Demasiados registros. Avise a Juancito Ads.", 429);
  const nombre = (cad(b, "client_name") || "Claude").replace(/[\u0000-\u001f]/g, "").slice(0, 60);
  const cid = id("ocl");
  const ahora = Date.now();
  await correr(db, "INSERT INTO oauth_clientes (id, nombre, redirect_uris, creado_en) VALUES (?, ?, ?, ?)", cid, nombre, JSON.stringify(uris), ahora);
  return jsonCors(
    {
      client_id: cid,
      client_id_issued_at: Math.floor(ahora / 1000),
      client_name: nombre,
      redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    201,
    sinCache,
  );
});

interface FilaUsuario { id: string; nombre: string; correo: string; rol: Usuario["rol"] }

async function usuarioActivo(db: D1Database, usuarioId: string): Promise<FilaUsuario | null> {
  return uno<FilaUsuario>(db, "SELECT id, nombre, correo, rol FROM usuarios WHERE id = ? AND activo = 1 AND rol != 'agente'", usuarioId);
}

function ctxDe(c: C, e: EmpresaRegistrada, db: D1Database, u: FilaUsuario, ahora: number): Ctx {
  return { env: c.env, empresa: e, db, r2: recursosDe(c.env, e).r2, usuario: u, canal: "mcp", ahora, origen: origenDe(c) };
}

function respuestaTokens(acceso: string, refresco: string) {
  return jsonCors({ access_token: acceso, token_type: "Bearer", expires_in: ACCESO_MS / 1000, refresh_token: refresco, scope: "mcp" }, 200, sinCache);
}

oauthPublico.post("/oauth/token", async (c) => {
  const e = empresaDe(c);
  if (!e) return errorOAuth("invalid_request", "Entre por el dominio de su empresa.", 404);
  const { db } = recursosDe(c.env, e);
  const b = await cuerpoDe(c);
  const ahora = Date.now();
  const clienteId = cad(b, "client_id");
  const tipo = cad(b, "grant_type");

  if (tipo === "authorization_code") {
    const codigo = cad(b, "code");
    const verificador = cad(b, "code_verifier");
    if (!codigo || !verificador || !clienteId) return errorOAuth("invalid_request", "Faltan code, code_verifier o client_id.");
    const hash = await sha256(codigo);
    const f = await uno<{ cliente_id: string; usuario_id: string; redirect_uri: string; challenge: string; vence_en: number; usado_en: number | null; llave_id: string | null }>(
      db,
      "SELECT cliente_id, usuario_id, redirect_uri, challenge, vence_en, usado_en, llave_id FROM oauth_codigos WHERE hash = ?",
      hash,
    );
    if (!f) return errorOAuth("invalid_grant", "Ese código no existe.");
    if (f.usado_en) {
      // Un código canjeado dos veces es señal de robo: se anula lo que salió de él.
      if (f.llave_id) await correr(db, "UPDATE claves_api SET revocada_en = ? WHERE id = ? AND revocada_en IS NULL", ahora, f.llave_id);
      return errorOAuth("invalid_grant", "Ese código ya se usó.");
    }
    if (ahora > f.vence_en) return errorOAuth("invalid_grant", "Ese código venció. Vuelva a conectar.");
    if (f.cliente_id !== clienteId) return errorOAuth("invalid_grant", "Ese código es de otro programa.");
    if (cad(b, "redirect_uri") && cad(b, "redirect_uri") !== f.redirect_uri) return errorOAuth("invalid_grant", "La dirección de regreso no coincide.");
    const reto = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verificador))));
    if (!iguales(reto, f.challenge)) return errorOAuth("invalid_grant", "El verificador PKCE no corresponde.");
    const usado = await db.prepare("UPDATE oauth_codigos SET usado_en = ? WHERE hash = ? AND usado_en IS NULL").bind(ahora, hash).run();
    if (!usado.meta.changes) return errorOAuth("invalid_grant", "Ese código ya se usó.");
    const u = await usuarioActivo(db, f.usuario_id);
    if (!u) return errorOAuth("invalid_grant", "Esa cuenta ya no está activa.");
    const cliente = await uno<{ nombre: string }>(db, "SELECT nombre FROM oauth_clientes WHERE id = ?", clienteId);
    const acceso = `jos_${e.slug}_${token(24)}`;
    const refresco = `jor_${token(32)}`;
    const lid = id("key");
    const nombre = `${cliente?.nombre ?? "Claude"} (conector)`.slice(0, 60);
    const ctx = ctxDe(c, e, db, u, ahora);
    await db.batch([
      db
        .prepare(
          `INSERT INTO claves_api (id, usuario_id, nombre, prefijo, hash, creada_en, vence_en, refresco_hash, refresco_vence, cliente_oauth)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(lid, u.id, nombre, acceso.slice(0, 14), await sha256(acceso), ahora, ahora + ACCESO_MS, await sha256(refresco), ahora + REFRESCO_MS, clienteId),
      db.prepare("UPDATE oauth_codigos SET llave_id = ? WHERE hash = ?").bind(lid, hash),
      sentenciaBitacora(ctx, { entidad: "llave", entidadId: lid, accion: "conector autorizado", despues: { nombre, cliente: clienteId } }),
    ]);
    return respuestaTokens(acceso, refresco);
  }

  if (tipo === "refresh_token") {
    const refresco = cad(b, "refresh_token");
    if (!refresco || !clienteId) return errorOAuth("invalid_request", "Faltan refresh_token o client_id.");
    const viejo = await sha256(refresco);
    const k = await uno<{ id: string; usuario_id: string; cliente_oauth: string; refresco_vence: number; revocada_en: number | null }>(
      db,
      "SELECT id, usuario_id, cliente_oauth, refresco_vence, revocada_en FROM claves_api WHERE refresco_hash = ?",
      viejo,
    );
    if (!k || k.revocada_en) return errorOAuth("invalid_grant", "Esa conexión se anuló o ya se renovó. Vuelva a conectar.");
    if (k.cliente_oauth !== clienteId) return errorOAuth("invalid_grant", "Ese refresco es de otro programa.");
    if (ahora > k.refresco_vence) return errorOAuth("invalid_grant", "La conexión venció por falta de uso. Vuelva a conectar.");
    if (!(await usuarioActivo(db, k.usuario_id))) return errorOAuth("invalid_grant", "Esa cuenta ya no está activa.");
    const acceso = `jos_${e.slug}_${token(24)}`;
    const nuevo = `jor_${token(32)}`;
    const r = await db
      .prepare("UPDATE claves_api SET hash = ?, prefijo = ?, vence_en = ?, refresco_hash = ?, refresco_vence = ? WHERE id = ? AND refresco_hash = ? AND revocada_en IS NULL")
      .bind(await sha256(acceso), acceso.slice(0, 14), ahora + ACCESO_MS, await sha256(nuevo), ahora + REFRESCO_MS, k.id, viejo)
      .run();
    if (!r.meta.changes) return errorOAuth("invalid_grant", "Esa conexión ya se renovó.");
    return respuestaTokens(acceso, nuevo);
  }

  return errorOAuth("unsupported_grant_type", "Solo authorization_code y refresh_token.");
});

// ── La pantalla de permiso: con la sesión del panel ──────────────────────────
export const oauthPermiso = new Hono<App>();

interface Pedido {
  cliente: { id: string; nombre: string };
  redirect_uri: string;
  state: string;
  challenge: string;
}

type Validado = { ok: true; pedido: Pedido } | { ok: false; pantalla: string } | { ok: false; regreso: string };

/** Revisa lo que pide Claude. Un programa o regreso malo NO se redirige (pantalla de error). */
async function validar(c: C, p: Record<string, string>): Promise<Validado> {
  const db = c.get("db");
  const cliente = await uno<{ id: string; nombre: string; redirect_uris: string }>(db, "SELECT id, nombre, redirect_uris FROM oauth_clientes WHERE id = ?", p.client_id ?? "");
  if (!cliente) return { ok: false, pantalla: "No reconozco el programa que pide el permiso. Vuelva a agregar el conector desde Claude." };
  const uris = jsonSeguro<string[]>(cliente.redirect_uris, []);
  const ru = p.redirect_uri || (uris.length === 1 ? uris[0]! : "");
  if (!ru || !uris.includes(ru) || !regresoPermitido(ru)) return { ok: false, pantalla: "La dirección de regreso no es la que registró el programa." };
  const mal = (error: string, descripcion: string) => {
    const u = new URL(ru);
    u.searchParams.set("error", error);
    u.searchParams.set("error_description", descripcion);
    if (p.state) u.searchParams.set("state", p.state);
    u.searchParams.set("iss", origenDe(c));
    return { ok: false as const, regreso: u.toString() };
  };
  if (p.response_type !== "code") return mal("unsupported_response_type", "Solo response_type=code.");
  if (!p.code_challenge || p.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(p.code_challenge)) return mal("invalid_request", "Hace falta PKCE con S256.");
  if (p.resource && p.resource.replace(/\/$/, "") !== `${origenDe(c)}/mcp` && p.resource.replace(/\/$/, "") !== origenDe(c)) return mal("invalid_target", "Ese recurso no es este servidor MCP.");
  return { ok: true, pedido: { cliente: { id: cliente.id, nombre: cliente.nombre }, redirect_uri: ru, state: p.state ?? "", challenge: p.code_challenge } };
}

async function sesionCompleta(c: C): Promise<Sesion | null> {
  const e = await leerEmpresa(c.get("db"));
  const inactividad = (e.ajustes.seguridad as { inactividad_min?: number } | undefined)?.inactividad_min;
  const s = await leerSesion(c.get("db"), leerCookie(c.req.header("cookie") ?? null, COOKIE_SESION), Date.now(), inactividad);
  return s && !s.dosfaPendiente ? s : null;
}

const firma = (s: Sesion, p: Pedido) => sha256(`${s.id}|${p.cliente.id}|${p.redirect_uri}|${p.challenge}|${p.state}`);

const PARAMS = ["response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state", "scope", "resource"] as const;

function pantallaError(c: C, texto: string, status = 400) {
  return html(c, paginaSuelta("Conectar Claude", h`<div class="caja">${ico("plug", 22)}${aviso(texto, "bad")}<a class="btn" href="/">Ir al Inicio</a></div>`), status);
}

oauthPermiso.get("/oauth/authorize", async (c) => {
  if (!empresaDe(c)) return pantallaError(c, "Entre por el dominio de su empresa.", 404);
  const p = Object.fromEntries(PARAMS.map((k) => [k, c.req.query(k) ?? ""]));
  const v = await validar(c, p);
  if (!v.ok) return "pantalla" in v ? pantallaError(c, v.pantalla) : c.redirect(v.regreso, 302);
  const empresa = await leerEmpresa(c.get("db"));
  if (!empresa.instalada) return pantallaError(c, "Esta empresa aún no está instalada.");
  const s = await sesionCompleta(c);
  if (!s) {
    // Entra con la pantalla de siempre (contraseña y código) y vuelve aquí.
    const destino = `/oauth/authorize?${new URL(c.req.url).searchParams.toString()}`;
    c.header("Set-Cookie", `${COOKIE_VOLVER}=${encodeURIComponent(destino)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=900${esSegura(c) ? "; Secure" : ""}`, { append: true });
    return c.redirect("/ingresar", 302);
  }
  if (s.usuario.rol === "agente") return pantallaError(c, "Un agente no puede autorizar conectores.", 403);
  const pd = v.pedido;
  const regreso = new URL(pd.redirect_uri).host;
  c.header("Cache-Control", "no-store");
  return html(
    c,
    paginaSuelta(
      "Conectar Claude",
      h`<div class="caja" style="max-width:480px">
        <div style="display:flex;align-items:center;gap:10px">${ico("plug", 22)}<h1 style="font-size:20px;font-weight:700">¿Conectar ${pd.cliente.nombre} con ${empresa.nombre || "su empresa"}?</h1></div>
        <p class="ayuda-texto">Va a entrar como <b>${s.usuario.nombre}</b> (${NOMBRE_ROL[s.usuario.rol]}).</p>
        <ul class="ayuda-texto" style="display:flex;flex-direction:column;gap:8px;padding:0;list-style:none">
          <li>${ico("check", 16)} Podrá hacer en el sistema lo mismo que usted, con sus permisos.</li>
          <li>${ico("check", 16)} Lo sensible queda «por confirmar» hasta que una persona lo apruebe.</li>
          <li>${ico("check", 16)} Puede quitarlo cuando quiera en Ajustes › Mi cuenta y llaves.</li>
        </ul>
        <p class="ayuda-texto" style="font-size:12px">Al permitir, vuelve a <span class="mono">${regreso}</span>.</p>
        <form method="post" action="/oauth/authorize" style="display:flex;flex-direction:column;gap:10px">
          ${PARAMS.map((k) => h`<input type="hidden" name="${k}" value="${p[k] ?? ""}">`)}
          <input type="hidden" name="firma" value="${await firma(s, pd)}">
          <button class="btn btn-primario" name="decision" value="permitir" style="width:100%">${ico("check", 16)} Permitir</button>
          <button class="btn" name="decision" value="negar" style="width:100%">No permitir</button>
        </form>
      </div>`,
      empresa.color_acento,
    ),
  );
});

oauthPermiso.post("/oauth/authorize", async (c) => {
  if (!empresaDe(c)) return pantallaError(c, "Entre por el dominio de su empresa.", 404);
  const f = await c.req.parseBody();
  const p = Object.fromEntries(PARAMS.map((k) => [k, typeof f[k] === "string" ? (f[k] as string) : ""]));
  const v = await validar(c, p);
  if (!v.ok) return "pantalla" in v ? pantallaError(c, v.pantalla) : c.redirect(v.regreso, 303);
  const s = await sesionCompleta(c);
  if (!s) return pantallaError(c, "Su sesión terminó. Vuelva a conectar desde Claude.", 401);
  if (s.usuario.rol === "agente") return pantallaError(c, "Un agente no puede autorizar conectores.", 403);
  const pd = v.pedido;
  if (typeof f.firma !== "string" || !iguales(f.firma, await firma(s, pd))) return pantallaError(c, "El formulario no es válido. Vuelva a conectar desde Claude.", 403);
  const u = new URL(pd.redirect_uri);
  if (f.decision !== "permitir") {
    u.searchParams.set("error", "access_denied");
    u.searchParams.set("error_description", "La persona no lo permitió.");
  } else {
    const codigo = token(32);
    const db = c.get("db");
    const ahora = Date.now();
    // Limpieza de paso: los códigos viejos no sirven para nada.
    await correr(db, "DELETE FROM oauth_codigos WHERE vence_en < ?", ahora - 24 * 3600_000);
    await correr(
      db,
      "INSERT INTO oauth_codigos (hash, cliente_id, usuario_id, redirect_uri, challenge, vence_en) VALUES (?, ?, ?, ?, ?, ?)",
      await sha256(codigo),
      pd.cliente.id,
      s.usuario.id,
      pd.redirect_uri,
      pd.challenge,
      ahora + CODIGO_MS,
    );
    u.searchParams.set("code", codigo);
  }
  if (pd.state) u.searchParams.set("state", pd.state);
  u.searchParams.set("iss", origenDe(c));
  return c.redirect(u.toString(), 303);
});

/** Tras entrar: si veníamos de autorizar un conector, volver allá (y olvidar la cookie). */
export function destinoTrasIngreso(c: C, porDefecto: string): string {
  const v = leerCookie(c.req.header("cookie") ?? null, COOKIE_VOLVER);
  if (!v) return porDefecto;
  c.header("Set-Cookie", `${COOKIE_VOLVER}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${esSegura(c) ? "; Secure" : ""}`, { append: true });
  return v.startsWith("/oauth/authorize?") && !v.includes("//") ? v : porDefecto;
}
