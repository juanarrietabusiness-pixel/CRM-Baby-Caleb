import { beforeAll, describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { ctxDe, dbDe, hacer, instalar, mcp, Navegador, persona, type Persona } from "./ayuda";
import { codigoTotp } from "../src/seguridad/totp";
import { b64url, token } from "../src/seguridad/cripto";

const AG = "https://agencia.juancitoads.com";
const REGRESO = "https://claude.ai/api/mcp/auth_callback";

async function pkce() {
  const verificador = token(48);
  const reto = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verificador))));
  return { verificador, reto };
}

async function registrar(uris: string[] = [REGRESO]) {
  const r = await SELF.fetch(`${AG}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude", redirect_uris: uris, token_endpoint_auth_method: "none" }) });
  return { status: r.status, cuerpo: (await r.json()) as { client_id?: string; error?: string } };
}

const pedir = (clienteId: string, reto: string, extra: Record<string, string> = {}) =>
  `/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: clienteId, redirect_uri: REGRESO, code_challenge: reto, code_challenge_method: "S256", state: "estado123", scope: "mcp", resource: `${AG}/mcp`, ...extra })}`;

async function canjear(datos: Record<string, string>) {
  const r = await SELF.fetch(`${AG}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(datos) });
  return { status: r.status, cuerpo: (await r.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string } };
}

/** Entra (si hace falta) y toca el botón de la pantalla de permiso. Devuelve la URL de regreso. */
async function permitir(nav: Navegador, ruta: string, decision = "permitir"): Promise<URL> {
  const pantalla = await nav.ir(ruta);
  expect(pantalla.status).toBe(200);
  const cuerpo = await pantalla.text();
  expect(cuerpo).toContain("Permitir");
  const campos = Object.fromEntries([...cuerpo.matchAll(/<input type="hidden" name="([a-z_]+)" value="([^"]*)">/g)].map((m) => [m[1]!, m[2]!.replace(/&amp;/g, "&")]));
  const r = await nav.enviar("/oauth/authorize", { ...campos, decision });
  expect(r.status).toBe(303);
  return new URL(r.headers.get("location")!);
}

describe("OAuth del MCP (conector de claude.ai)", () => {
  let admin: Persona;
  beforeAll(async () => {
    await instalar("agencia");
    admin = await persona("agencia", "administrador", { con2fa: true });
  });

  it("publica sus metadatos y el 401 del MCP los señala", async () => {
    const pr = (await (await SELF.fetch(`${AG}/.well-known/oauth-protected-resource`)).json()) as { resource: string; authorization_servers: string[] };
    expect(pr.resource).toBe(`${AG}/mcp`);
    expect(pr.authorization_servers).toEqual([AG]);
    const as = (await (await SELF.fetch(`${AG}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>;
    expect(as.issuer).toBe(AG);
    expect(as.code_challenge_methods_supported).toEqual(["S256"]);
    expect(as.registration_endpoint).toBe(`${AG}/oauth/register`);
    const sin = await SELF.fetch(`${AG}/mcp`, { method: "POST", body: "{}" });
    expect(sin.status).toBe(401);
    expect(sin.headers.get("www-authenticate")).toContain(`resource_metadata="${AG}/.well-known/oauth-protected-resource"`);
    // En la URL compartida no hay OAuth: no se sabe de qué empresa es.
    expect((await SELF.fetch("https://juancitoads-os.ejemplo.workers.dev/.well-known/oauth-authorization-server")).status).toBe(404);
  });

  it("solo registra programas que vuelven a Claude", async () => {
    expect((await registrar(["https://sitio-raro.example/callback"])).status).toBe(400);
    expect((await registrar(["http://localhost:6274/oauth/callback"])).status).toBe(201);
    const ok = await registrar();
    expect(ok.status).toBe(201);
    expect(ok.cuerpo.client_id).toMatch(/^ocl_/);
  });

  it("entra con contraseña y código, permite, y el conector usa el MCP y se renueva", async () => {
    const { client_id } = (await registrar()).cuerpo;
    const { verificador, reto } = await pkce();
    const nav = new Navegador(AG);

    // Sin sesión: a la pantalla de siempre, y de vuelta a la de permiso.
    const r0 = await nav.ir(pedir(client_id!, reto));
    expect(r0.status).toBe(302);
    expect(r0.headers.get("location")).toBe("/ingresar");
    const r1 = await nav.enviar("/ingresar", { correo: admin.usuario.correo, clave: admin.clave });
    expect(r1.headers.get("location")).toBe("/ingresar/2fa");
    const r2 = await nav.enviar("/ingresar/2fa", { codigo: await codigoTotp(admin.totp!) });
    expect(r2.status).toBe(303);
    const vuelta = r2.headers.get("location")!;
    expect(vuelta.startsWith("/oauth/authorize?")).toBe(true);

    const regreso = await permitir(nav, vuelta);
    expect(`${regreso.origin}${regreso.pathname}`).toBe(REGRESO);
    expect(regreso.searchParams.get("state")).toBe("estado123");
    expect(regreso.searchParams.get("iss")).toBe(AG);
    const code = regreso.searchParams.get("code")!;
    expect(code).toBeTruthy();

    // PKCE: un verificador que no es, no canjea.
    const malo = await canjear({ grant_type: "authorization_code", code, client_id: client_id!, redirect_uri: REGRESO, code_verifier: token(48) });
    expect(malo.cuerpo.error).toBe("invalid_grant");
    const t = await canjear({ grant_type: "authorization_code", code, client_id: client_id!, redirect_uri: REGRESO, code_verifier: verificador });
    expect(t.status).toBe(200);
    expect(t.cuerpo.expires_in).toBe(3600);
    const acceso = t.cuerpo.access_token!;

    const tl = await mcp(AG, acceso, "tools/list");
    expect(tl.status).toBe(200);
    expect(tl.cuerpo!.result!.tools!.map((x) => x.name)).toContain("contactos_crear");

    // Queda como «conector» en Mi cuenta, y por MCP también se ve.
    const lista = (await hacer(ctxDe("agencia", admin.usuario), "llaves.listar", {})) as { datos: { id: string; tipo: string; nombre: string }[] };
    expect(lista.datos.some((k) => k.tipo === "conector" && k.nombre === "Claude (conector)")).toBe(true);
    const porMcp = await mcp(AG, acceso, "tools/call", { name: "llaves_listar", arguments: {} });
    expect(porMcp.cuerpo!.result!.content![0]!.text).toContain("conector");

    // Renovar: el acceso y el refresco viejos dejan de servir.
    const n = await canjear({ grant_type: "refresh_token", refresh_token: t.cuerpo.refresh_token!, client_id: client_id! });
    expect(n.status).toBe(200);
    expect((await mcp(AG, acceso, "tools/list")).status).toBe(401);
    expect((await mcp(AG, n.cuerpo.access_token!, "tools/list")).status).toBe(200);
    expect((await canjear({ grant_type: "refresh_token", refresh_token: t.cuerpo.refresh_token!, client_id: client_id! })).cuerpo.error).toBe("invalid_grant");

    // Vencido: 401 que le dice al conector que renueve.
    await dbDe("agencia").prepare("UPDATE claves_api SET vence_en = ? WHERE cliente_oauth = ?").bind(Date.now() - 1, client_id!).run();
    const vencido = await SELF.fetch(`${AG}/mcp`, { method: "POST", headers: { authorization: `Bearer ${n.cuerpo.access_token}`, "content-type": "application/json" }, body: "{}" });
    expect(vencido.status).toBe(401);
    expect(vencido.headers.get("www-authenticate")).toContain('error="invalid_token"');

    // Anulado desde Mi cuenta: ya no se renueva.
    const k = (await hacer(ctxDe("agencia", admin.usuario), "llaves.listar", {})) as { datos: { id: string; tipo: string; revocada_en: number | null }[] };
    const conector = k.datos.find((x) => x.tipo === "conector" && !x.revocada_en)!;
    expect((await hacer(ctxDe("agencia", admin.usuario), "llaves.revocar", { id: conector.id })).ok).toBe(true);
    expect((await canjear({ grant_type: "refresh_token", refresh_token: n.cuerpo.refresh_token!, client_id: client_id! })).cuerpo.error).toBe("invalid_grant");

    const b = await dbDe("agencia").prepare("SELECT accion FROM bitacora WHERE entidad = 'llave' AND accion = 'conector autorizado' LIMIT 1").first<{ accion: string }>();
    expect(b?.accion).toBe("conector autorizado");
  });

  it("un código se canjea una sola vez: el segundo intento anula lo que salió de él", async () => {
    const { client_id } = (await registrar()).cuerpo;
    const { verificador, reto } = await pkce();
    const nav = new Navegador(AG);
    await nav.entrar(admin);
    const code = (await permitir(nav, pedir(client_id!, reto))).searchParams.get("code")!;
    const datos = { grant_type: "authorization_code", code, client_id: client_id!, redirect_uri: REGRESO, code_verifier: verificador };
    const t = await canjear(datos);
    expect(t.status).toBe(200);
    expect((await canjear(datos)).cuerpo.error).toBe("invalid_grant");
    expect((await mcp(AG, t.cuerpo.access_token!, "tools/list")).status).toBe(401);
    // Y otro programa no puede canjear un código ajeno.
    const otro = (await registrar()).cuerpo.client_id!;
    const p2 = await pkce();
    const code2 = (await permitir(nav, pedir(client_id!, p2.reto))).searchParams.get("code")!;
    expect((await canjear({ ...datos, code: code2, client_id: otro, code_verifier: p2.verificador })).cuerpo.error).toBe("invalid_grant");
  });

  it("«No permitir», un regreso ajeno o sin PKCE no dan código", async () => {
    const { client_id } = (await registrar()).cuerpo;
    const { reto } = await pkce();
    const nav = new Navegador(AG);
    await nav.entrar(admin);
    const no = await permitir(nav, pedir(client_id!, reto), "negar");
    expect(no.searchParams.get("error")).toBe("access_denied");
    expect(no.searchParams.get("code")).toBeNull();
    // Regreso que el programa no registró: pantalla de error, sin redirigir a ningún lado.
    const ajeno = await nav.ir(pedir(client_id!, reto, { redirect_uri: "https://sitio-raro.example/cb" }));
    expect(ajeno.status).toBe(400);
    expect(ajeno.headers.get("location")).toBeNull();
    // Sin PKCE: vuelve a Claude con el error.
    const sinPkce = await nav.ir(pedir(client_id!, reto, { code_challenge_method: "plain" }));
    expect(sinPkce.status).toBe(302);
    expect(new URL(sinPkce.headers.get("location")!).searchParams.get("error")).toBe("invalid_request");
    // Un formulario sin la firma de la sesión no sirve.
    const falso = await nav.enviar("/oauth/authorize", { response_type: "code", client_id: client_id!, redirect_uri: REGRESO, code_challenge: reto, code_challenge_method: "S256", state: "x", decision: "permitir", firma: "0".repeat(64) });
    expect(falso.status).toBe(403);
  });
});
