import { beforeAll, describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { CATALOGO } from "../src/acciones/catalogo";
import { bytesDeBase64 } from "../src/nucleo/adjuntos";
import { Pdf, anchoTexto, imagenPdf, renglones } from "../src/nucleo/pdf";
import { ctxDe, dbDe, hacer, instalar, mcp, persona, unico, type Persona } from "./ayuda";

const URL_ = "https://prueba.juancitoads.com";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
let admin: Persona, llave: string;
const panel = () => ctxDe("prueba", admin.usuario);
type Contenido = { type: string; text?: string; data?: string; mimeType?: string; resource?: { mimeType: string; blob: string } };
const pedir = async (name: string, args: unknown = {}) => {
  const r = (await mcp(URL_, llave, "tools/call", { name, arguments: args })).cuerpo!.result!;
  return { error: !!r.isError, contenido: r.content as unknown as Contenido[], texto: r.content![0]!.text };
};
const datos = <T>(r: Awaited<ReturnType<typeof hacer>>): T => {
  if (!r.ok || !("datos" in r)) throw new Error(JSON.stringify(r));
  return r.datos as T;
};
/** Pide algo sensible por MCP y lo aprueba una persona en el panel. */
async function pedirYAprobar(name: string, args: unknown) {
  const p = await pedir(name, args);
  expect(p.texto).toMatch(/POR CONFIRMAR/);
  const id = /solicitud (\w+)/.exec(p.texto)![1]!;
  return datos<unknown>(await hacer(panel(), "por_confirmar.decidir", { id, aprobar: true }));
}

beforeAll(async () => {
  await instalar("prueba");
  admin = await persona("prueba", "administrador");
  llave = datos<{ llave: string }>(await hacer(panel(), "llaves.crear", { nombre: "Claude" })).llave;
});

describe("todo por MCP", () => {
  it("solo quedan para personas: llaves, contraseñas, el pase de Soporte, el permiso de avisos del navegador, validar cobros, aprobar y las conversaciones del panel", () => {
    expect(CATALOGO.filter((a) => a.soloPanel).map((a) => a.id).sort()).toEqual([
      "agente.conversar", "avisos.encender_equipo", "ayudante.preguntar", "bot.ajustes", "canales.configurar", "cobros.validar", "cobros.validar_lote",
      "cuenta.cambiar_clave", "cuenta.clave_nueva", "cuenta.codigos_respaldo", "llaves.crear", "nomina.confirmar_tasas",
      "plataforma.conectar_github", "plataforma.conectar_ia", "plataforma.enlace_de_cuenta", "plataforma.entrar",
      "por_confirmar.decidir", "por_confirmar.decidir_varias", "telegram.codigo", "usuarios.restablecer", "web.generar_llave",
    ]);
  });

  it("la factura y la cotización salen en PDF, por MCP, por el panel y por el enlace del cliente", async () => {
    const c = datos<{ id: string }>(await hacer(panel(), "contactos.crear", { nombre: "Panadería Ñandú (Colón)", es_cliente: true, nombre_confirmado: true }));
    const lineas = Array.from({ length: 45 }, (_, i) => ({ descripcion: `Renglón ${i + 1} con una descripción larga para que dé la vuelta en la columna`, cantidad: "2", precio: "10" }));
    const v = datos<{ id: string }>(await hacer(panel(), "ventas.crear", { contacto_id: c.id, lineas }));
    const f = datos<{ id: string }>(await hacer(panel(), "facturas.crear_borrador", { contacto_id: c.id, lineas }));
    expect((await pedir("facturas_pdf", { id: f.id })).texto).toMatch(/borrador/);
    datos(await hacer(panel(), "facturas.publicar", { id: f.id }));
    for (const [n, id] of [["facturas_pdf", f.id], ["ventas_pdf", v.id]] as const) {
      const r = await pedir(n, { id });
      expect(r.error).toBe(false);
      expect(r.texto).not.toMatch(/adjunto|blob/);
      expect(r.contenido[1]!.resource!.mimeType).toBe("application/pdf");
      const pdf = new TextDecoder("latin1").decode(bytesDeBase64(r.contenido[1]!.resource!.blob));
      expect(pdf.startsWith("%PDF-1.4")).toBe(true);
      expect(pdf).toMatch(/\/Count [2-9]/);
      const enlace = JSON.parse(r.texto).enlace as string;
      const pub = await SELF.fetch(`${enlace.replace(/^https?:\/\/[^/]+/, URL_)}/pdf`);
      expect(pub.headers.get("content-type")).toBe("application/pdf");
      await pub.arrayBuffer();
    }
    const malo = await SELF.fetch(`${URL_}/doc/prueba/inventado/pdf`);
    expect(malo.status).toBe(404);
    await malo.text();
  });

  it("el logo se pone y los respaldos se ven como imagen", async () => {
    expect((await pedir("marca_poner_logo", { nombre: "logo.png", tipo_mime: "image/png", base64: PNG })).error).toBe(false);
    expect((await dbDe("prueba").prepare("SELECT logo_archivo FROM empresa").first<{ logo_archivo: string }>())!.logo_archivo).toMatch(/^arc_/);
    expect((await pedir("marca_poner_logo", { nombre: "x", tipo_mime: "image/png", base64: "%%%%" })).error).toBe(true);
    const a = JSON.parse((await pedir("archivos_subir", { nombre: "recibo.png", tipo_mime: "image/png", base64: PNG })).texto) as { archivo_id: string };
    const r = await pedir("archivos_ver", { id: a.archivo_id });
    expect(r.contenido[1]).toMatchObject({ type: "image", mimeType: "image/png", data: PNG });
    // Lo que mandó un cliente por chat no lo abre la caja suelto.
    await dbDe("prueba").prepare("UPDATE archivos SET entidad = 'mensaje' WHERE id = ?").bind(a.archivo_id).run();
    const caja = await persona("prueba", "caja");
    expect((await hacer(ctxDe("prueba", caja.usuario, "mcp"), "archivos.ver", { id: a.archivo_id })).ok).toBe(false);
  });

  it("canales, reglas, cerebro y cierre se piden por MCP y los aprueba una persona; los tokens no entran", async () => {
    const k = JSON.parse((await pedir("canales_crear", { tipo: "whatsapp_api", nombre: unico("Canal ") })).texto) as { id: string };
    await pedirYAprobar("canales_modo", { id: k.id, nombre: "Ventas" });
    expect((await dbDe("prueba").prepare("SELECT nombre, modo FROM canales WHERE id = ?").bind(k.id).first())).toEqual({ nombre: "Ventas", modo: "simulado" });
    // Sin sus tokens no pasa a real, aunque lo aprueben.
    const p = await pedir("canales_modo", { id: k.id, modo: "real" });
    const no = await hacer(panel(), "por_confirmar.decidir", { id: /solicitud (\w+)/.exec(p.texto)![1]!, aprobar: true });
    expect(JSON.stringify(no)).toMatch(/faltan/);
    expect((await pedir("canales_configurar", { id: k.id, campos: { token: "secreto" } })).error).toBe(true);
    await pedirYAprobar("canales_desactivar", { id: k.id, activo: false });

    await pedirYAprobar("reglas_guardar", { tipo: "nunca_decir", texto: "garantizado de por vida" });
    expect((await pedir("reglas_listar")).texto).toMatch(/garantizado de por vida/);
    const bot = JSON.parse((await pedir("bot_ver")).texto) as Record<string, unknown>;
    expect(bot).toMatchObject({ llave_puesta: false, proveedor: "simulado" });
    expect(bot).not.toHaveProperty("llave");
    const q = await pedir("bot_cerebro", { proveedor: "anthropic" });
    expect(JSON.stringify(await hacer(panel(), "por_confirmar.decidir", { id: /solicitud (\w+)/.exec(q.texto)![1]!, aprobar: true }))).toMatch(/llave/);
    await pedirYAprobar("seguridad_ajustar", { inactividad_min: 45 });
    await pedirYAprobar("periodo_cerrar", { hasta: "2024-12-31" });
  });

  it("el freno se pone por MCP, y solo una persona lo quita", async () => {
    expect((await pedir("sistema_freno", { puesto: true, motivo: "prueba" })).error).toBe(false);
    expect((await pedir("sistema_freno", { puesto: false })).error).toBe(true);
    datos(await hacer(panel(), "sistema.freno", { puesto: false }));
    expect((await pedir("contactos_crear", { nombre: "Después del freno" })).error).toBe(false);
  });

  it("las listas que solo existían en pantalla", async () => {
    expect(JSON.parse((await pedir("cuenta_ver")).texto)).toMatchObject({ rol: "administrador", telegram: false });
    expect(JSON.parse((await pedir("inventario_operaciones")).texto)).toHaveProperty("filas");
    expect(JSON.parse((await pedir("igualas_facturas")).texto)).toHaveProperty("meses");
    expect(JSON.parse((await pedir("igualas_facturas", { periodo: "2026-01" })).texto)).toMatchObject({ filas: [], total: 0 });
    expect((JSON.parse((await pedir("usuarios_listar")).texto) as object[])[0]).toHaveProperty("telegram_vinculado");
  });
});

describe("el PDF hecho a mano", () => {
  it("la tabla de posiciones apunta de verdad a cada objeto", async () => {
    const p = new Pdf(await imagenPdf(bytesDeBase64(PNG), "image/png"), "Prueba ñ");
    p.logo(10, 10, 50, 50);
    p.texto("Año 2026 — $1,250.00 😀", 10, 100);
    p.nuevaPagina();
    p.raya(10, 20, 100);
    const t = new TextDecoder("latin1").decode(p.bytes());
    const inicio = Number(/startxref\n(\d+)/.exec(t)![1]);
    expect(t.slice(inicio, inicio + 4)).toBe("xref");
    [...t.matchAll(/^(\d{10}) 00000 n $/gm)].forEach((m, i) => expect(t.slice(Number(m[1]), Number(m[1]) + 8)).toMatch(new RegExp(`^${i + 1} 0 obj`)));
    expect(t).toContain("<41f16f2032303236209720");
  });
  it("parte los renglones sin pasarse del ancho", () => {
    for (const r of renglones("Una descripción larguísima con unapalabraquenotermina".repeat(6), 120, 10)) expect(anchoTexto(r, 10)).toBeLessThanOrEqual(120);
  });
});
