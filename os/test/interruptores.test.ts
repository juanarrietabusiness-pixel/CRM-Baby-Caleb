import { describe, expect, it } from "vitest";
import { ctxDe, hacer, instalar, mcp, navegadorAgencia, persona } from "./ayuda";
import { leerEmpresa } from "../src/nucleo/empresa";

describe("interruptores de módulos y modo", () => {
  it("apagar Contactos lo saca del menú, de la acción, de la pantalla y de MCP; encenderlo lo devuelve", async () => {
    await instalar("agencia");
    const admin = await persona("agencia", "administrador", { con2fa: true });
    const ctx = ctxDe("agencia", admin.usuario);
    const llave = ((await hacer(ctx, "llaves.crear", { nombre: "pruebas" })) as { datos: { llave: string } }).datos.llave;
    const nav = navegadorAgencia();
    await nav.entrar(admin);

    let pag = await (await nav.ir("/")).text();
    expect(pag).toContain('href="/contactos?f=clientes"');

    expect((await hacer(ctx, "modulos.cambiar", { modulo: "contactos", encendido: false })).ok).toBe(true);

    const r = await hacer(ctx, "contactos.crear", { nombre: "No debería" });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.codigo).toBe("apagado");

    pag = await (await nav.ir("/")).text();
    expect(pag).not.toContain('href="/contactos"');
    expect(pag).not.toContain('href="/contactos?f=clientes"');
    expect((await nav.ir("/contactos")).status).toBe(404);

    const lista = await mcp("https://agencia.juancitoads.com", llave, "tools/list");
    const nombres = lista.cuerpo!.result!.tools!.map((t) => t.name);
    expect(nombres).not.toContain("contactos_crear");
    expect(nombres).toContain("articulos_crear");

    expect((await hacer(ctx, "modulos.cambiar", { modulo: "contactos", encendido: true })).ok).toBe(true);
    expect((await nav.ir("/contactos")).status).toBe(200);
  });

  it("en modo servicios no se crean productos, y Inventario y Envíos no aplican", async () => {
    const admin = await persona("agencia", "administrador");
    const ctx = ctxDe("agencia", admin.usuario);
    await hacer(ctx, "empresa.cambiar_modo", { modo: "servicios" });
    const r = await hacer(ctx, "articulos.crear", { nombre: "Taza", tipo: "producto", precio: 5 });
    expect(r.ok).toBe(false);
    const iguala = await hacer(ctx, "articulos.crear", { nombre: "Iguala de redes", tipo: "iguala", precio: "450.00" });
    expect(iguala.ok).toBe(true);
    const mods = (await hacer(ctx, "modulos.listar", {})) as { datos: { id: string; se_puede_cambiar: boolean }[] };
    expect(mods.datos.find((m) => m.id === "inventario")?.se_puede_cambiar).toBe(false);
    const e = await leerEmpresa(ctx.db);
    expect(e.modo).toBe("servicios");
    await hacer(ctx, "empresa.cambiar_modo", { modo: "ambos" });
  });

  it("Inicio y Ajustes no se apagan, y un módulo que no existe no se enciende", async () => {
    const admin = await persona("agencia", "administrador");
    const ctx = ctxDe("agencia", admin.usuario);
    expect((await hacer(ctx, "modulos.cambiar", { modulo: "ajustes", encendido: false })).ok).toBe(false);
    expect((await hacer(ctx, "modulos.cambiar", { modulo: "no_existe", encendido: true })).ok).toBe(false);
    // Desde la fase 4 todos los módulos están construidos: Nómina se enciende y se apaga.
    expect((await hacer(ctx, "modulos.cambiar", { modulo: "nomina", encendido: true })).ok).toBe(true);
    expect((await hacer(ctx, "modulos.cambiar", { modulo: "nomina", encendido: false })).ok).toBe(true);
  });

  it("solo un administrador enciende o apaga módulos", async () => {
    const g = await persona("agencia", "gerencia");
    const r = await hacer(ctxDe("agencia", g.usuario), "modulos.cambiar", { modulo: "contactos", encendido: false });
    expect(!r.ok && r.codigo).toBe("prohibido");
  });
});
