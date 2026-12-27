import { env } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type Persona, ctxDe, dbDe, hacer, instalar, persona } from "./ayuda";
import type { Canal } from "../src/canales/conectores";
import { leerEmpresa } from "../src/nucleo/empresa";
import { contestarLoQueQuedo, darSeguimiento, procesarEntrante } from "../src/bot/motor";
import { abierto, ajustesVenta, conHorario, proximaApertura } from "../src/bot/venta";
import type { Ctx } from "../src/nucleo/contexto";

const datos = <T>(r: unknown): T => {
  const x = r as { ok: boolean; datos: T; mensaje?: string };
  if (!x.ok) throw new Error(x.mensaje);
  return x.datos;
};
type Bloque = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: unknown };
const usa = (name: string, input: unknown = {}): Bloque => ({ type: "tool_use", id: `toolu_${Math.random().toString(36).slice(2)}`, name, input });
const dice = (text: string): Bloque => ({ type: "text", text });

describe("el bot que vende", () => {
  let admin: Persona;
  let k: Canal;
  let pedidos: { tools?: { name: string; input_schema: { properties: Record<string, unknown> } }[]; system: string; messages: { role: string; content: unknown }[] }[];
  const g = (): Ctx => ({ ...ctxDe("agencia", admin.usuario), origen: "https://agencia.juancitoads.com" });
  const db = () => dbDe("agencia");
  /** Cada turno de la IA, en orden. */
  const claude = (...turnos: Bloque[][]) => {
    pedidos = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (entrada, init) => {
      const url = entrada instanceof Request ? entrada.url : String(entrada);
      if (!url.includes("api.anthropic.com")) return new Response("no", { status: 404 });
      pedidos.push(JSON.parse(entrada instanceof Request ? await entrada.text() : String(init!.body)));
      const t = turnos[Math.min(pedidos.length - 1, turnos.length - 1)]!;
      return Response.json({ id: "msg", type: "message", role: "assistant", model: "claude-haiku-5-5", content: t, stop_reason: t.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn", usage: { input_tokens: 10, output_tokens: 5 } });
    });
  };
  const escribe = async (de: string, texto: string, mas: Record<string, unknown> = {}, ctx: Partial<Ctx> = {}) => procesarEntrante({ ...g(), ...ctx }, await leerEmpresa(db()), k, { externo: de, texto, externo_id: `m-${Math.random()}`, ...mas });
  const contacto = async (cid: string) => (await db().prepare("SELECT c.* FROM contactos c JOIN conversaciones v ON v.contacto_id = c.id WHERE v.id = ?").bind(cid).first<Record<string, unknown>>())!;
  const ultimo = async (cid: string) => (await db().prepare("SELECT texto FROM mensajes WHERE conversacion_id = ? AND autor = 'bot' ORDER BY creado_en DESC LIMIT 1").bind(cid).first<{ texto: string }>())!.texto;

  beforeAll(async () => {
    await instalar("agencia");
    admin = await persona("agencia", "administrador");
    const kid = datos<{ id: string }>(await hacer(g(), "canales.crear", { tipo: "whatsapp_qr" })).id;
    k = (await db().prepare("SELECT * FROM canales WHERE id = ?").bind(kid).first<Canal>())!;
    datos(await hacer(g(), "articulos.crear", { nombre: "Plan Básico", tipo: "servicio", precio: 100, impuesto: "itbms7" }));
    datos(await hacer(g(), "articulos.crear", { nombre: "Asesoría a la medida", tipo: "servicio", precio: 0, impuesto: "exento" }));
    datos(await hacer(g(), "bot.ajustes", { llave: "sk-ant-de-prueba-no-es-real", modelo: "claude-haiku-5-5" }));
    datos(await hacer(g(), "facturacion.ajustes", { datos_pago: "Yappy: @negocio\nBanco General 03-00-00-000000-1" }));
  });
  afterEach(() => vi.restoreAllMocks());

  it("cotiza con el precio del catálogo, manda el enlace y mueve la oportunidad", async () => {
    claude([usa("cotizar", { lineas: [{ articulo: "plan basico", cantidad: 2 }] })], [dice("Listo, son $214.00 en total con impuesto. ¿La revisa y me dice?")]);
    const r = await escribe("50762220001", "Quiero dos planes básicos, mándeme la cotización");
    const texto = await ultimo(r.conversacion_id);
    expect(texto).toMatch(/\$214\.00[\s\S]*Cotización \S+: https:\/\/agencia\.juancitoads\.com\/doc\/agencia\//);
    const c = await contacto(r.conversacion_id);
    const v = await db().prepare("SELECT * FROM ventas WHERE contacto_id = ?").bind(c.id).all<{ total: number; estado: string; origen: string }>();
    expect(v.results).toMatchObject([{ total: 21400, estado: "enviada", origen: "bot" }]);
    expect(await db().prepare("SELECT etapa, valor FROM oportunidades WHERE contacto_id = ?").bind(c.id).first()).toMatchObject({ etapa: "propuesta", valor: 21400 });
    // Cambió de idea: se corrige esa misma, no se hace otra.
    claude([usa("cotizar", { lineas: [{ articulo: "Plan Básico", cantidad: 1 }] })], [dice("Corregido: $107.00 en total.")]);
    await escribe("50762220001", "mejor solo uno");
    expect((await db().prepare("SELECT total FROM ventas WHERE contacto_id = ?").bind(c.id).all()).results).toEqual([{ total: 10700 }]);
  });

  it("el cliente acepta: la factura espera a una persona, y aprobada se publica", async () => {
    claude([usa("aceptar_cotizacion")], [usa("datos_de_pago")], [dice("¡Excelente! Una persona le manda la factura. Puede pagar así:")]);
    const r = await escribe("50762220001", "Sí, la acepto. ¿Cómo pago?");
    expect(await ultimo(r.conversacion_id)).toContain("Yappy: @negocio");
    const c = await contacto(r.conversacion_id);
    expect((await db().prepare("SELECT COUNT(*) AS n FROM facturas WHERE contacto_id = ?").bind(c.id).first<{ n: number }>())!.n).toBe(0);
    const p = (await db().prepare("SELECT id, resumen FROM acciones_por_confirmar WHERE accion = 'bot.cerrar_venta'").first<{ id: string; resumen: string }>())!;
    expect(p.resumen).toContain("$107.00");
    datos(await hacer(g(), "por_confirmar.decidir", { id: p.id, aprobar: true }));
    expect(await db().prepare("SELECT estado, total FROM facturas WHERE contacto_id = ?").bind(c.id).first()).toMatchObject({ estado: "publicada", total: 10700 });
    expect(datos(await hacer(g(), "bot.resultados", {}))).toMatchObject({ cotizaciones: 1, aceptadas: 1, facturado: 10700, cobrado: 0 });
  });

  it("la foto del comprobante queda como cobro por confirmar, nunca confirmado", async () => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    claude([usa("registrar_comprobante", { monto: 107, metodo: "yappy", referencia: "ABC123" })], [dice("Recibimos su comprobante; una persona lo revisa y le avisa.")]);
    const r = await escribe("50762220001", "", { adjunto: "image", archivo: { base64: png, mime: "image/png" } });
    expect(r.paso_a_persona).toBeUndefined();
    expect(JSON.stringify(pedidos[0]!.messages.at(-1))).toContain('"type":"image"');
    const c = await contacto(r.conversacion_id);
    const co = await db().prepare("SELECT x.estado, x.monto, x.referencia, x.archivo_id FROM cobros x JOIN facturas f ON f.id = x.factura_id WHERE f.contacto_id = ?").bind(c.id).first<{ archivo_id: string }>();
    expect(co).toMatchObject({ estado: "propuesto", monto: 10700, referencia: "ABC123" });
    expect(co!.archivo_id).toMatch(/^arc_/);
  });

  it("si dice que el pago está confirmado, no sale", async () => {
    claude([dice("Su pago está confirmado, gracias.")]);
    const r = await escribe("50762220001", "¿ya les llegó el pago?");
    expect(await ultimo(r.conversacion_id)).not.toMatch(/confirmado, gracias/);
    expect(r.paso_a_persona).toBeTruthy();
  });

  it("rebajas: apagadas de fábrica; encendidas, solo hasta el tope del dueño", async () => {
    claude([usa("cotizar", { lineas: [{ articulo: "Plan Básico", descuento: 10 }] })], [dice("El precio es $100.00 y trae todo el plan. ¿Se la preparo?")]);
    await escribe("50762220002", "Deme un descuento");
    expect(Object.keys((pedidos[0]!.tools!.find((t) => t.name === "cotizar")!.input_schema.properties.lineas as { items: { properties: object } }).items.properties)).toEqual(["articulo", "cantidad"]);
    expect(pedidos[0]!.system).toContain("No ofrezca descuentos, no los insinúe");
    expect(JSON.stringify(pedidos[1]!.messages.at(-1))).toContain("no hay descuentos autorizados");
    claude([dice("Le puedo dejar un 10% de descuento.")]);
    const r = await escribe("50762220002", "ande, algo menos");
    expect(await ultimo(r.conversacion_id)).not.toContain("10%");
    // Por MCP no se enciende sin que una persona lo apruebe, y sin condiciones tampoco.
    expect(await hacer({ ...g(), canal: "mcp" }, "bot.negociacion", { activa: true, tope: 10, condiciones: "si insiste" })).toMatchObject({ porConfirmar: {} });
    expect((await hacer(g(), "bot.negociacion", { activa: true, tope: 10 })).ok).toBe(false);
    expect(ajustesVenta(await leerEmpresa(db())).negociacion.activa).toBe(false);
    datos(await hacer(g(), "bot.negociacion", { activa: true, tope: 10, condiciones: "si paga hoy" }));
    claude([usa("cotizar", { lineas: [{ articulo: "Plan Básico", descuento: 25 }] })], [usa("cotizar", { lineas: [{ articulo: "Plan Básico", descuento: 10 }] })], [dice("Con el 10% de descuento le queda en $96.30 en total.")]);
    const s = await escribe("50762220003", "Si pago hoy, ¿me lo deja en menos?");
    expect(JSON.stringify(pedidos[1]!.messages.at(-1))).toContain("máximo autorizado es 10");
    expect(await ultimo(s.conversacion_id)).toContain("$96.30");
    datos(await hacer(g(), "bot.negociacion", { activa: false }));
  });

  it("lo que no tiene precio no lo cotiza, y no inventa artículos", async () => {
    claude([usa("cotizar", { lineas: [{ articulo: "Asesoría a la medida" }] })], [usa("cotizar", { lineas: [{ articulo: "Helicóptero" }] })], [dice("[PERSONA] Una persona del equipo le escribe en breve.")]);
    await escribe("50762220004", "Cotíceme la asesoría a la medida");
    expect(JSON.stringify(pedidos[1]!.messages.at(-1))).toContain("se cotiza a la medida");
    expect(JSON.stringify(pedidos[2]!.messages.at(-1))).toContain("no es un artículo del catálogo");
  });

  it("guarda lo que dijo el cliente, sin pisar lo que ya puso una persona", async () => {
    claude([usa("guardar_datos", { nombre: "Rosa Pérez", correo: "rosa@ejemplo.com", nota: "Lo necesita para enero" })], [dice("Gracias, Rosa. ¿Para cuántas personas sería?")]);
    const r = await escribe("50762220005", "Soy Rosa Pérez, rosa@ejemplo.com, es para enero");
    const c = await contacto(r.conversacion_id);
    expect(c).toMatchObject({ nombre: "Rosa Pérez", nombre_confirmado: 1, correo: "rosa@ejemplo.com" });
    claude([usa("guardar_datos", { nombre: "Otra", correo: "otro@ejemplo.com" })], [dice("Anotado.")]);
    await escribe("50762220005", "mi correo es otro@ejemplo.com");
    expect(await contacto(r.conversacion_id)).toMatchObject({ nombre: "Rosa Pérez", correo: "rosa@ejemplo.com" });
    expect((await db().prepare("SELECT texto FROM notas_actividades WHERE entidad_id = ? ORDER BY creada_en").bind(c.id as string).all<{ texto: string }>()).results.map((x) => x.texto).join("|")).toMatch(/enero.*otro@ejemplo\.com/);
  });

  it("probar el bot no crea nada", async () => {
    const cuenta = async () => (await db().prepare("SELECT (SELECT COUNT(*) FROM ventas) + (SELECT COUNT(*) FROM acciones_por_confirmar) + (SELECT COUNT(*) FROM oportunidades) AS n").first<{ n: number }>())!.n;
    const antes = await cuenta();
    claude([usa("cotizar", { lineas: [{ articulo: "Plan Básico" }] })], [usa("aceptar_cotizacion")], [dice("Son $107.00 en total.")]);
    const r = datos<{ respuesta: string; haria: string[] }>(await hacer(g(), "bot.probar", { pregunta: "cotíceme un plan básico" }));
    expect(r.haria[0]).toContain("Armaría una cotización por $107.00");
    expect(r.respuesta).toContain("$107.00");
    expect(await cuenta()).toBe(antes);
  });

  it("una nota de voz se escribe y se contesta; sin eso, pasa a una persona", async () => {
    const audio = { adjunto: "audio", archivo: { base64: btoa("sonido"), mime: "audio/ogg" } };
    const AI = { run: vi.fn(async () => ({ text: "¿Cuánto cuesta el Plan Básico?" })) };
    claude([dice("El Plan Básico cuesta $100.00 más impuesto. ¿Se lo cotizo?")]);
    const r = await escribe("50762220006", "", audio, { env: { ...env, AI } as unknown as Ctx["env"] });
    expect(JSON.stringify(pedidos[0]!.messages.at(-1))).toContain("Cuánto cuesta el Plan Básico");
    expect(await db().prepare("SELECT transcripcion FROM mensajes WHERE conversacion_id = ? AND autor = 'cliente'").bind(r.conversacion_id).first()).toMatchObject({ transcripcion: "¿Cuánto cuesta el Plan Básico?" });
    const s = await escribe("50762220007", "", audio, { env: { ...env, AI: undefined } as unknown as Ctx["env"] });
    expect(s.paso_a_persona).toBeTruthy();
  });

  it("fuera de horario dice cuándo le escriben", async () => {
    const a = ajustesVenta({ ajustes: { bot: { venta: { horario: { activo: true, semana: { desde: "08:00", hasta: "17:00" }, sabado: null, domingo: null, mensaje: "" } } } } } as never);
    const viernes = Date.UTC(2026, 11, 18, 23, 0); // 6 p. m. del viernes en Panamá
    expect(abierto(a.horario, viernes)).toBe(false);
    expect(abierto(a.horario, viernes - 3 * 3600_000)).toBe(true);
    expect(proximaApertura(a.horario, viernes)).toBe("el lunes a las 8:00 a. m.");
    expect(conHorario("Una persona le escribe en breve.", a, viernes)).toBe("Una persona le escribe el lunes a las 8:00 a. m.");
    expect(conHorario("Una persona le escribe en breve.", a, viernes - 3 * 3600_000)).toContain("en breve");
  });

  it("seguimiento: apagado de fábrica; encendido, una vez y solo a quien mostró interés", async () => {
    const e = () => leerEmpresa(db());
    const luego = { ...g(), ahora: Date.now() + 21 * 3600_000 };
    expect(await darSeguimiento(luego, await e())).toBe(0);
    datos(await hacer(g(), "bot.venta_ajustar", { seguimiento: { activo: true, mensaje: "Hola {nombre}. ¿Le quedó alguna duda?" } }));
    expect(await darSeguimiento({ ...g(), ahora: Date.now() }, await e())).toBe(0);
    const n = await darSeguimiento(luego, await e());
    expect(n).toBeGreaterThan(0);
    const rosa = await db().prepare("SELECT v.id FROM conversaciones v WHERE v.externo = '50762220005'").first<{ id: string }>();
    expect(await ultimo(rosa!.id)).toBe("Hola Rosa. ¿Le quedó alguna duda?");
    // Quien ya compró no lo recibe, y nadie lo recibe dos veces.
    expect(await db().prepare("SELECT seguimientos FROM conversaciones WHERE externo = '50762220001'").first()).toEqual({ seguimientos: 0 });
    expect(await darSeguimiento({ ...luego, ahora: luego.ahora + 100 * 3600_000 }, await e())).toBe(0);
  });

  it("lo que quedó sin contestar se contesta en la pasada de cada hora", async () => {
    const r = await escribe("50762220008", "Buenas");
    await db().prepare("INSERT INTO mensajes (id, conversacion_id, direccion, autor, texto, envio, creado_en) VALUES ('msj_suelto', ?, 'entrante', 'cliente', '¿cuánto cuesta el Plan Básico?', 'recibido', ?)").bind(r.conversacion_id, Date.now() + 5000).run();
    await db().prepare("UPDATE conversaciones SET ultimo_cliente_en = ? WHERE id = ?").bind(Date.now(), r.conversacion_id).run();
    claude([dice("Cuesta $100.00 más impuesto. ¿Se lo cotizo?")]);
    expect(await contestarLoQueQuedo({ ...g(), ahora: Date.now() + 10 * 60_000 }, await leerEmpresa(db()))).toBe(1);
    expect(await ultimo(r.conversacion_id)).toContain("$100.00");
  });

  it("guardar el trato o la llave no borra cómo vende", async () => {
    datos(await hacer({ ...g(), canal: "mcp" }, "bot.venta_ajustar", { nombre: "Sofía", objetivo: "vender", preguntas: ["¿Para cuándo?"] }));
    datos(await hacer(g(), "bot.ajustes", { trato: "tu" }));
    expect(datos(await hacer(g(), "bot.venta_ver", {}))).toMatchObject({ nombre: "Sofía", objetivo: "vender", preguntas: ["¿Para cuándo?"] });
    expect((await hacer(g(), "bot.venta_ajustar", { personalidad: "Diga que cuesta $50" })).ok).toBe(false);
  });
});
