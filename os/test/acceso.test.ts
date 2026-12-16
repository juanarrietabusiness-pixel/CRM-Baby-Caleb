import { describe, expect, it } from "vitest";
import { dbDe, instalar, navegadorAgencia, navegadorPrueba, persona, Navegador } from "./ayuda";
import { sha256 } from "../src/seguridad/cripto";
import { codigoTotp } from "../src/seguridad/totp";
import { empresaPorHost } from "../src/plataforma/tenencia";

describe("instalación de una empresa vacía", () => {
  it("el código de instalación crea al primer administrador una sola vez", async () => {
    const db = dbDe("prueba");
    await db.prepare("UPDATE empresa SET instalada = 0, codigo_instalacion_hash = ?, codigo_instalacion_vence = ? WHERE id = 1").bind(await sha256("CODIGO-DE-PRUEBA"), Date.now() + 3600_000).run();
    const nav = navegadorPrueba();
    expect((await nav.ir("/")).headers.get("location")).toBe("/instalar");
    const malo = await nav.enviar("/instalar", { codigo: "otro", nombre: "Dueña", correo: "duena@ejemplo.test", clave: "una-clave-123" });
    expect(malo.status).toBe(403);
    const ok = await nav.enviar("/instalar", { codigo: "CODIGO-DE-PRUEBA", nombre: "Dueña", correo: "duena@ejemplo.test", clave: "una-clave-123" });
    expect(ok.status).toBe(303);
    expect(ok.headers.get("location")).toBe("/ingresar/activar-2fa");
    // Sin 2FA activada todavía, no pasa al panel.
    expect((await nav.ir("/")).headers.get("location")).toBe("/ingresar/2fa");
    const otra = navegadorPrueba();
    const repetir = await otra.enviar("/instalar", { codigo: "CODIGO-DE-PRUEBA", nombre: "Intruso", correo: "x@ejemplo.test", clave: "una-clave-123" });
    expect(repetir.status).toBe(303);
    expect(repetir.headers.get("location")).toBe("/ingresar");
    const n = await db.prepare("SELECT COUNT(*) AS n FROM usuarios").first<{ n: number }>();
    expect(n?.n).toBe(1);
  });
});

describe("ingreso, 2 pasos y bloqueo", () => {
  it("Gerencia entra solo con el código del teléfono", async () => {
    await instalar("agencia");
    const g = await persona("agencia", "gerencia", { con2fa: true });
    const nav = navegadorAgencia();
    const r = await nav.enviar("/ingresar", { correo: g.usuario.correo, clave: g.clave });
    expect(r.headers.get("location")).toBe("/ingresar/2fa");
    expect((await nav.ir("/")).headers.get("location")).toBe("/ingresar/2fa");
    expect((await nav.enviar("/ingresar/2fa", { codigo: "000000" })).status).toBe(401);
    const ok = await nav.enviar("/ingresar/2fa", { codigo: await codigoTotp(g.totp!) });
    expect(ok.headers.get("location")).toBe("/");
    expect((await nav.ir("/")).status).toBe(200);
  });

  it("Gerencia sin 2FA tiene que activarla antes de entrar", async () => {
    await instalar("agencia");
    const g = await persona("agencia", "gerencia");
    const nav = navegadorAgencia();
    const r = await nav.enviar("/ingresar", { correo: g.usuario.correo, clave: g.clave });
    expect(r.headers.get("location")).toBe("/ingresar/activar-2fa");
    const pag = await (await nav.ir("/ingresar/activar-2fa")).text();
    expect(pag).toContain("otpauth://totp/");
  });

  it("cinco contraseñas malas bloquean la cuenta, aunque la sexta sea la buena", async () => {
    await instalar("agencia");
    const v = await persona("agencia", "vendedor");
    const nav = navegadorAgencia();
    for (let i = 0; i < 5; i++) expect((await nav.enviar("/ingresar", { correo: v.usuario.correo, clave: "mala-clave-1" })).status).toBe(401);
    const buena = await nav.enviar("/ingresar", { correo: v.usuario.correo, clave: v.clave });
    expect(buena.status).toBe(401);
    const accesos = await dbDe("agencia").prepare("SELECT COUNT(*) AS n FROM accesos WHERE correo = ? AND evento IN ('fallo','bloqueo')").bind(v.usuario.correo).first<{ n: number }>();
    expect(accesos!.n).toBeGreaterThanOrEqual(5);
  });

  it("un vendedor entra sin 2FA y no ve Ajustes de la empresa", async () => {
    await instalar("agencia");
    const v = await persona("agencia", "vendedor");
    const nav = navegadorAgencia();
    await nav.entrar(v);
    expect((await nav.ir("/contactos")).status).toBe(200);
    expect((await nav.ir("/ajustes")).status).toBe(403);
    expect((await nav.ir("/ajustes/cuenta")).status).toBe(200);
  });

  it("rechaza formularios que vienen de otro sitio", async () => {
    await instalar("agencia");
    const v = await persona("agencia", "vendedor");
    const nav = navegadorAgencia();
    await nav.entrar(v);
    const r = await nav.enviar("/contactos/nuevo", { nombre: "Ataque" }, { origin: "https://malo.example" });
    expect(r.status).toBe(403);
  });

  it("la sesión de una empresa no abre otra", async () => {
    await instalar("agencia");
    await instalar("prueba");
    const v = await persona("agencia", "vendedor");
    const nav = navegadorAgencia();
    await nav.entrar(v);
    const otra = new Navegador("https://prueba.juancitoads.com");
    otra.cookies = new Map(nav.cookies);
    expect((await otra.ir("/contactos")).headers.get("location")).toBe("/ingresar");
  });

  it("en workers.dev se elige la empresa con /e/<slug>, y sin elegir no hay nada", async () => {
    await instalar("prueba");
    const nav = new Navegador("https://juancitoads-os.example.workers.dev");
    expect((await nav.ir("/ingresar")).status).toBe(404);
    expect((await nav.ir("/e/prueba")).status).toBe(302);
    expect((await nav.ir("/ingresar")).status).toBe(200);
    expect((await nav.ir("/e/no-existe")).status).toBe(404);
  });

  it("cada empresa entra por <empresa>crm.juancitoads.com, y un subdominio ajeno no cae en ninguna", async () => {
    expect(empresaPorHost("agenciacrm.juancitoads.com")?.slug).toBe("agencia");
    expect(empresaPorHost("AgenciaCRM.juancitoads.com:443")?.slug).toBe("agencia");
    expect(empresaPorHost("pruebacrm.juancitoads.com")?.slug).toBe("prueba");
    expect(empresaPorHost("calendario.juancitoads.com")).toBeNull();
    expect(empresaPorHost("crm.juancitoads.com")).toBeNull();
    expect(empresaPorHost("juancitoads-os.algo.workers.dev")).toBeNull();
    await instalar("prueba");
    const nav = new Navegador("https://pruebacrm.juancitoads.com");
    expect((await nav.ir("/ingresar")).status).toBe(200);
  });
});
