// Candados sobre el Worker: lo que lo mantiene vivo no se puede perder en una
// "limpieza". Se leen del código porque el Durable Object con contenedor no
// corre fuera de Cloudflare.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const src = readFileSync("src/worker.ts", "utf8");
const toml = readFileSync("wrangler.toml", "utf8");

describe("lo que mantiene vivo el canal (bitácora, 17-sep-2026)", () => {
  it("extiende Container y NO sobrescribe alarm()", () => {
    expect(src).toMatch(/class PuenteWa extends Container<Env>/);
    expect(src).not.toMatch(/^\s*(override\s+)?(async\s+)?alarm\s*\(/m);
  });
  it("la vigilancia va por schedule() cada 30 s y renueva la actividad", () => {
    expect(src).toContain('this.schedule(VIGILANCIA_S, "vigilar")');
    expect(src).toContain("this.renewActivityTimeout()");
    expect(src).toContain('override sleepAfter = "6h"');
  });
  it("un solo sitio programa, y borra la pendiente antes (nunca dos cadenas)", () => {
    expect(src.match(/this\.schedule\(/g)?.length).toBe(1);
    const asegurar = src.slice(src.indexOf("async #asegurarVigilancia"));
    expect(asegurar.indexOf('this.deleteSchedules("vigilar")')).toBeLessThan(asegurar.indexOf("this.schedule("));
  });
  it("la próxima vigilancia se pide ANTES de cualquier cosa que pueda fallar", () => {
    const vigilar = src.slice(src.indexOf("async vigilar()"), src.indexOf("async #asegurarVigilancia"));
    expect(vigilar.indexOf("#asegurarVigilancia()")).toBeLessThan(vigilar.indexOf("#arrancar()"));
  });
  it("el cron cada minuto solo despierta (desfibrilador, no segundo corazón)", () => {
    expect(toml).toMatch(/crons = \["\* \* \* \* \*"\]/);
    const cron = src.slice(src.indexOf("async scheduled("), src.indexOf("async fetch("));
    expect(cron).toContain(".despertar()");
    expect(cron).not.toContain(".vigilar()");
    const despertar = src.slice(src.indexOf("async despertar()"), src.indexOf("// ── Lo que pide el OS"));
    expect(despertar).toContain("latidoVencido(");
  });
  it("esperando el QR no se reinicia; prendido y mudo, cinco latidos y el martillo", () => {
    expect(src).toContain('veredicto === "esperando-a-una-persona"');
    expect(src).toContain("LATIDOS_ANTES_DE_REINICIAR");
    expect(src).toContain("#pedirReconexion()");
  });
  it("los mensajes van al OS por service binding (1042 por URL pública)", () => {
    expect(toml).toMatch(/\[\[services\]\]\s*\nbinding = "OS"\s*\nservice = "juancitoads-os"/);
    expect(src).toContain("env.OS.fetch(");
  });
  it("una instancia por línea y el tamaño medido", () => {
    expect(toml).toContain('instance_type = "lite"');
    expect(src).toContain("env.WA.idFromName(linea)");
  });
});

describe("cada línea aislada", () => {
  it("todas las consultas a wa_auth filtran por línea", () => {
    const consultas = src.match(/(SELECT|INSERT INTO|DELETE FROM)[^`"]*wa_auth[^`"]*/g) ?? [];
    expect(consultas.length).toBeGreaterThan(5);
    for (const q of consultas) expect(q).toMatch(/linea/);
  });
  it("el contenedor entra con la llave de SU línea; el OS, con la clave", () => {
    expect(src).toContain("llaveDeContenedor(env.PUENTE_WA_CLAVE, linea)");
    expect(src).toContain("tokensIguales(bearer(request), env.PUENTE_WA_CLAVE)");
  });
});
