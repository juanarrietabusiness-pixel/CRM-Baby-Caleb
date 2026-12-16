import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { ctxDe, dbDe, hacer, mcp, persona } from "./ayuda";

const AG = "https://agencia.juancitoads.com";

async function llaveDe(slug: "agencia" | "prueba", rol: "administrador" | "vendedor" | "agente" = "administrador") {
  const admin = await persona(slug, "administrador");
  const dueño = rol === "administrador" ? admin : await persona(slug, rol);
  const r = await hacer(ctxDe(slug, admin.usuario), "llaves.crear", { nombre: "Claude", ...(dueño !== admin ? { usuario_id: dueño.usuario.id } : {}) });
  if (!r.ok || !("datos" in r)) throw new Error("no se creó la llave");
  return { admin, dueño, llave: (r.datos as { llave: string }).llave };
}

describe("servidor MCP por empresa", () => {
  it("sin llave contesta 401; con llave se presenta y lista herramientas", async () => {
    const sin = await SELF.fetch(`${AG}/mcp`, { method: "POST", body: "{}" });
    expect(sin.status).toBe(401);
    const { llave } = await llaveDe("agencia");
    const ini = await mcp(AG, llave, "initialize", { protocolVersion: "2025-06-18" });
    expect(ini.cuerpo?.result?.protocolVersion).toBe("2025-06-18");
    const tl = await mcp(AG, llave, "tools/list");
    const nombres = tl.cuerpo!.result!.tools!.map((t) => t.name);
    for (const n of ["contactos_crear", "articulos_crear", "modulos_cambiar", "guia_buscar", "sistema_resumen"]) expect(nombres).toContain(n);
    // Lo que es solo del panel no se ofrece por MCP.
    expect(nombres).not.toContain("llaves_crear");
    expect(nombres).not.toContain("por_confirmar_decidir");
  });

  it("crea un cliente y un servicio, y apaga un módulo — igual que el panel, con bitácora", async () => {
    const { admin, llave } = await llaveDe("agencia");
    const c = await mcp(AG, llave, "tools/call", { name: "contactos_crear", arguments: { nombre: "Cliente MCP", celular: "6123-4567", es_cliente: true, nombre_confirmado: true } });
    expect(c.cuerpo?.result?.isError).toBeFalsy();
    const s = await mcp(AG, llave, "tools/call", { name: "articulos_crear", arguments: { nombre: "Gestión de redes", tipo: "servicio", precio: "350" } });
    expect(s.cuerpo?.result?.isError).toBeFalsy();
    expect(JSON.parse(s.cuerpo!.result!.content![0]!.text).precio).toBe(35000);
    // Por defecto, apagar un módulo por MCP pide aprobación…
    const pedida = await mcp(AG, llave, "tools/call", { name: "modulos_cambiar", arguments: { modulo: "contactos", encendido: false } });
    expect(pedida.cuerpo!.result!.content![0]!.text).toMatch(/POR CONFIRMAR/);
    expect((await mcp(AG, llave, "tools/list")).cuerpo!.result!.tools!.map((t) => t.name)).toContain("contactos_buscar");
    // …y si la empresa quita esa aprobación en Ajustes, sale directo.
    const panel = ctxDe("agencia", admin.usuario);
    expect((await hacer(panel, "aprobaciones.ajustar", { modulos: false })).ok).toBe(true);
    const m = await mcp(AG, llave, "tools/call", { name: "modulos_cambiar", arguments: { modulo: "contactos", encendido: false } });
    expect(m.cuerpo?.result?.isError).toBeFalsy();
    const tl = await mcp(AG, llave, "tools/list");
    expect(tl.cuerpo!.result!.tools!.map((t) => t.name)).not.toContain("contactos_buscar");
    await mcp(AG, llave, "tools/call", { name: "modulos_cambiar", arguments: { modulo: "contactos", encendido: true } });
    expect((await hacer(panel, "aprobaciones.ajustar", { modulos: true })).ok).toBe(true);
    const b = await dbDe("agencia").prepare("SELECT canal FROM bitacora WHERE entidad = 'articulo' AND accion = 'creado' ORDER BY id DESC LIMIT 1").first<{ canal: string }>();
    expect(b?.canal).toBe("mcp");
  });

  it("por MCP, un cliente con nombre sin confirmar no se marca como cliente", async () => {
    const { llave } = await llaveDe("agencia");
    const r = await mcp(AG, llave, "tools/call", { name: "contactos_crear", arguments: { nombre: "maria_bonita92", es_cliente: true } });
    expect(r.cuerpo?.result?.isError).toBe(true);
    expect(r.cuerpo!.result!.content![0]!.text).toMatch(/nombre real/);
  });

  it("lo sensible queda por confirmar y solo una persona lo aprueba desde el panel", async () => {
    const { admin, llave } = await llaveDe("agencia");
    const ctx = ctxDe("agencia", admin.usuario);
    const art = (await hacer(ctx, "articulos.crear", { nombre: "Logo", tipo: "servicio", precio: 100 })) as { datos: { id: string } };
    const r = await mcp(AG, llave, "tools/call", { name: "articulos_precios_en_bloque", arguments: { cambios: [{ id: art.datos.id, precio: "120" }] } });
    expect(r.cuerpo?.result?.isError).toBe(true);
    expect(r.cuerpo!.result!.content![0]!.text).toMatch(/POR CONFIRMAR/);
    const sigue = await dbDe("agencia").prepare("SELECT precio FROM articulos WHERE id = ?").bind(art.datos.id).first<{ precio: number }>();
    expect(sigue?.precio).toBe(10000);

    const pend = (await hacer(ctx, "por_confirmar.listar", {})) as { datos: { id: string }[] };
    expect(pend.datos.length).toBeGreaterThan(0);
    // Por MCP no se puede aprobar.
    const auto = await mcp(AG, llave, "tools/call", { name: "por_confirmar_decidir", arguments: { id: pend.datos[0]!.id, aprobar: true } });
    expect(auto.cuerpo?.result?.isError).toBe(true);
    // Una persona en el panel sí.
    const ok = await hacer(ctx, "por_confirmar.decidir", { id: pend.datos[0]!.id, aprobar: true });
    expect(ok.ok).toBe(true);
    const ahora = await dbDe("agencia").prepare("SELECT precio FROM articulos WHERE id = ?").bind(art.datos.id).first<{ precio: number }>();
    expect(ahora?.precio).toBe(12000);
    // Dos veces no.
    expect((await hacer(ctx, "por_confirmar.decidir", { id: pend.datos[0]!.id, aprobar: true })).ok).toBe(false);
  });

  it("la llave de una empresa no abre otra, y una llave anulada deja de funcionar", async () => {
    const { admin, llave } = await llaveDe("prueba");
    const ajena = await mcp(AG, llave, "tools/list");
    expect(ajena.status).toBe(401);
    const propia = await mcp("https://prueba.juancitoads.com", llave, "tools/list");
    expect(propia.status).toBe(200);
    // En la URL compartida, la llave dice de qué empresa es.
    const compartida = await mcp("https://juancitoads-os.example.workers.dev", llave, "tools/list");
    expect(compartida.status).toBe(200);
    const id = (await dbDe("prueba").prepare("SELECT id FROM claves_api ORDER BY creada_en DESC LIMIT 1").first<{ id: string }>())!.id;
    await hacer(ctxDe("prueba", admin.usuario), "llaves.revocar", { id });
    expect((await mcp("https://prueba.juancitoads.com", llave, "tools/list")).status).toBe(401);
  });

  it("un vendedor no ve las herramientas de administración", async () => {
    const { llave } = await llaveDe("agencia", "vendedor");
    const nombres = (await mcp(AG, llave, "tools/list")).cuerpo!.result!.tools!.map((t) => t.name);
    expect(nombres).toContain("contactos_crear");
    expect(nombres).not.toContain("modulos_cambiar");
    expect(nombres).not.toContain("usuarios_crear");
    const r = await mcp(AG, llave, "tools/call", { name: "usuarios_crear", arguments: { nombre: "X", correo: "x@x.co", rol: "administrador" } });
    expect(r.cuerpo?.result?.isError).toBe(true);
  });
});
