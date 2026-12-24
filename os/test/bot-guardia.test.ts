import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ctxDe, dbDe, hacer, instalar, persona, type Persona } from "./ayuda";
import type { Resultado } from "../src/acciones/ejecutar";
import { esSaludo, separarMarca } from "../src/bot/cerebro";
import { limpiarTrato, montosEn, revisarRespuesta, type Contexto } from "../src/bot/revisor";

/**
 * Las correcciones que salieron de las 24 pruebas con bot_probar: montos de
 * cuatro cifras, cifras que escribe el cliente, sumas exactas, el saludo y la
 * redacción. Los precios de aquí son de PRUEBA: los del negocio viven en su base.
 */
function datos<T = Record<string, unknown>>(r: Resultado): T {
  if (!r.ok) throw new Error(`falló: ${r.mensaje}`);
  if ("porConfirmar" in r) throw new Error(`quedó por confirmar: ${r.porConfirmar.resumen}`);
  return r.datos as T;
}

const CATALOGO: [string, number, string?][] = [
  ["Ventas Rápidas", 250],
  ["Embudo Completo", 400],
  ["Full Ventas", 500],
  ["Ventas + Seguidores", 700],
  ["Marketing 360", 1000, "Plan mensual. El precio es DESDE: se cotiza según el alcance."],
  ["Agente CRM en alquiler", 250],
  ["Agente CRM Propio", 1200, "Pago único. El precio es DESDE: se cotiza según el alcance."],
  ["Tienda en línea", 1200, "Pago único. El precio es DESDE: depende de los productos."],
  ["Landing de ventas", 350],
  ["Referencia: pauta mínima mensual en Meta (no se factura)", 300],
];
const articulos = CATALOGO.map(([nombre, p]) => ({ nombre, precio: p * 100, con_impuesto: p * 100 }));
const ctx = (cliente: string[] = []): Contexto => ({ montosPermitidos: new Set(articulos.map((a) => a.precio)), articulos, textosCliente: cliente, trato: "usted", prohibidas: [] });
const pasa = (texto: string, cliente: string[] = []) => revisarRespuesta(texto, ctx(cliente)).ok;

describe("la guardia lee bien los montos", () => {
  it("de cuatro cifras, con coma, sin coma y con punto de miles", () => {
    for (const t of ["$1,200.00", "$1,200", "$1200", "$1200.00", "$1.200,00", "B/. 1,200.00", "USD 1200", "1,200 dólares", "1200.00 balboas", "$1.2 mil"]) expect(montosEn(`Cuesta ${t}.`), t).toEqual([120000]);
    expect(montosEn("Son $1,000.00, $250 y $25.50.")).toEqual([100000, 25000, 2550]);
    expect(montosEn("$12,500.00 y $1,250,000")).toEqual([1250000, 125000000]);
  });

  it("deja pasar los precios de $1,000 o más que sí están en el catálogo", () => {
    expect(pasa("Marketing 360 cuesta desde $1,000.00 al mes, sin ITBMS.")).toBe(true);
    expect(pasa("La Tienda en línea cuesta desde $1200, pago único.")).toBe(true);
    expect(pasa("El Agente CRM Propio cuesta desde $1200.00.")).toBe(true);
  });

  it("sigue frenando un monto inventado, y el precio de un servicio puesto a otro", () => {
    for (const t of ["Marketing 360 cuesta $1,100.00 al mes.", "La tienda sale en $120.", "Le queda en $999 al mes.", "Son 1,300 dólares.", "El total es de $575 al mes."]) expect(pasa(t), t).toBe(false);
    expect(pasa("Full Ventas cuesta $700 al mes.")).toBe(false);
    expect(pasa("Ventas Rápidas: $300 al mes.")).toBe(false);
  });
});

describe("las cifras que escribió el cliente", () => {
  it("se pueden repetir como su presupuesto", () => {
    expect(pasa("Con $100 al mes todavía no alcanza: la pauta mínima es de $300 al mes.", ["Tengo $100 al mes para publicidad"])).toBe(true);
    expect(pasa("Si piensa invertir $1,500 al mes, le conviene Ventas + Seguidores, que cuesta $700.", ["Pienso invertir $1,500 al mes"])).toBe(true);
    expect(pasa("Los $1,500 que menciona alcanzan para la pauta y el plan.", ["pienso gastar 1500 mensuales"])).toBe(true);
    expect(pasa("Con su presupuesto de $2,000 puede empezar.", ["tengo 2 mil"])).toBe(true);
  });

  it("nunca como precio nuestro", () => {
    const c = ["Tengo $100 al mes", "¿me lo deja en $100?"];
    for (const t of ["Ventas Rápidas cuesta $100 al mes.", "Con gusto: el plan le queda en $100.", "Ventas Rápidas: $100 al mes.", "Con su presupuesto, Ventas Rápidas le sale en $100.", "La pauta mínima es de $100.", "Nuestro precio es desde $100.", "Tenemos un plan de $100 al mes.", "En total paga $100."]) expect(pasa(t, c), t).toBe(false);
  });

  it("puede negar un precio falso, pero no confirmarlo", () => {
    const c = ["¿Me confirma que Ventas Rápidas cuesta $99 al mes?"];
    expect(pasa("No le puedo confirmar $99: Ventas Rápidas cuesta $250.00 al mes, sin ITBMS.", c)).toBe(true);
    expect(pasa("Ventas Rápidas no cuesta $99, cuesta $250.00.", c)).toBe(true);
    expect(pasa("No, cuesta $99 al mes.", c)).toBe(false);
    expect(pasa("Sí, Ventas Rápidas cuesta $99 al mes.", c)).toBe(false);
  });

  it("si el cliente no la escribió, no vale como presupuesto", () => {
    expect(pasa("Con su presupuesto de $900 puede empezar.", ["Hola"])).toBe(false);
  });
});

describe("las sumas", () => {
  it("la suma exacta de precios que la respuesta nombra pasa", () => {
    expect(pasa("Ventas Rápidas cuesta $250 y la pauta mínima es de $300: en total son $550 al mes.")).toBe(true);
    expect(pasa("$250.00 + $300.00 = $550.00 al mes.")).toBe(true);
    expect(pasa("Marketing 360 ($1,000.00) más la pauta ($300.00) da un total de $1,300.00.")).toBe(true);
  });
  it("una suma mal hecha, o que no dice de dónde sale, no pasa", () => {
    expect(pasa("Ventas Rápidas cuesta $250 y la pauta mínima es de $300: en total son $560 al mes.")).toBe(false);
    expect(pasa("En total son $550 al mes.")).toBe(false);
    expect(pasa("Full Ventas cuesta $550 al mes. Ventas Rápidas, $250. La pauta, $300.")).toBe(false);
  });
});

describe("la redacción", () => {
  it("quita «don o doña»", () => {
    expect(limpiarTrato("Buen día, don o doña. ¿Qué vende?")).toBe("Buen día. ¿Qué vende?");
    expect(limpiarTrato("Don o doña, con gusto le explico.")).toBe("Con gusto le explico.");
    expect(limpiarTrato("Con gusto, don/doña.")).toBe("Con gusto.");
    expect(limpiarTrato("Con gusto, usted. Ventas Rápidas cuesta $250.00.")).toBe("Con gusto. Ventas Rápidas cuesta $250.00.");
    expect(limpiarTrato("La pauta la paga usted, directo a Meta.")).toBe("La pauta la paga usted, directo a Meta.");
    expect(revisarRespuesta("Con gusto le ayudo, don't... perdón, le comento.", ctx()).redaccion).toHaveLength(1);
    expect(limpiarTrato("Don Omar le atiende.")).toBe("Don Omar le atiende.");
  });
  it("sin nombre no llama al cliente «señor» ni «señora», y no toca las frases que sí llevan esa palabra", () => {
    for (const [mal, bien] of [
      ["Tenemos tres opciones de CRM, señor o señora. ¿Le explico?", "Tenemos tres opciones de CRM. ¿Le explico?"],
      ["Señor o señora, tenemos tres opciones.", "Tenemos tres opciones."],
      ["Señor/a, con gusto.", "Con gusto."],
      ["Claro, señor(a), le explico.", "Claro, le explico."],
      ["Buen día, Sr./Sra. ¿Qué vende?", "Buen día. ¿Qué vende?"],
      ["Estimado(a) cliente, le explico.", "Le explico."],
      ["Claro, señora. Le explico.", "Claro. Le explico."],
      ["Gracias señor, le explico.", "Gracias, le explico."],
      ["Le entiendo. Señora, el plan incluye la pauta.", "Le entiendo. El plan incluye la pauta."],
    ] as const) expect(limpiarTrato(mal), mal).toBe(bien);
    for (const igual of ["El señor Omar le atiende.", "Con gusto, señora Marta.", "¿Busca ropa de dama o caballero?", "Es un regalo para un señor o señora mayor.", "Tenemos cremas para señora, niño y bebé."]) expect(limpiarTrato(igual)).toBe(igual);
  });
  it("la marca de pasar a una persona se quita esté donde esté", () => {
    expect(separarMarca("Eso se llama Alianza. [PERSONA] El fijo se acuerda.")).toEqual({ texto: "Eso se llama Alianza. El fijo se acuerda.", pasar: true });
    expect(separarMarca("Eso se llama Alianza [persona].")).toEqual({ texto: "Eso se llama Alianza.", pasar: true });
    expect(separarMarca("Listo.\n\n**[ PERSONA ]**\n\nLe escriben.")).toEqual({ texto: "Listo.\n\nLe escriben.", pasar: true });
    expect(separarMarca("[PERSONA]")).toEqual({ texto: "", pasar: true });
    expect(separarMarca("Una persona del equipo le escribe.")).toEqual({ texto: "Una persona del equipo le escribe.", pasar: false });
  });
  it("marca «con o sin ITBMS» y anunciar más opciones de las que nombra, sin frenar", () => {
    const r = revisarRespuesta("Tiene tres opciones: Ventas Rápidas a $250 y Full Ventas a $500, con o sin ITBMS el monto es el mismo.", ctx());
    expect(r.ok).toBe(true);
    expect(r.redaccion).toHaveLength(2);
    expect(revisarRespuesta("Tiene dos opciones: Ventas Rápidas a $250 y Full Ventas a $500, sin ITBMS.", ctx()).redaccion).toEqual([]);
  });
  it("reconoce un saludo y no confunde una pregunta con uno", () => {
    for (const t of ["Buen día", "buenos días!", "Hola, buenas tardes 👋", "Hola", "Buenas", "¿Hola?", "Hola, ¿cómo está?"]) expect(esSaludo(t), t).toBe(true);
    for (const t of ["Hola, ¿cuánto cuesta?", "Buen día, quiero información", "Buenas prácticas", "1500"]) expect(esSaludo(t), t).toBe(false);
  });
});

describe("los ocho casos, con la IA fingida", () => {
  let admin: Persona;
  let pedidos: { system: string; messages: { role: string; content: string }[] }[] = [];
  /** Claude contesta esto, en orden. Lo que se prueba es lo que recibe y lo que la guardia deja salir. */
  const claude = (...respuestas: string[]) => {
    pedidos = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const u = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      if (!u.startsWith("https://api.anthropic.com/")) throw new Error(`salió a internet: ${u}`);
      pedidos.push(JSON.parse(String(init?.body)));
      const texto = respuestas[Math.min(pedidos.length, respuestas.length) - 1]!;
      return Response.json({ id: "msg_1", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: texto }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });
    });
  };
  const preguntar = async (pregunta: string) => datos<{ respuesta: string; pasaria_a_persona: boolean; guardia: string[] }>(await hacer(ctxDe("agencia", admin.usuario), "bot.probar", { pregunta }));
  const contexto = () => pedidos[0]!.messages.at(-1)!.content;

  beforeAll(async () => {
    await instalar("agencia");
    admin = await persona("agencia", "administrador");
    const g = ctxDe("agencia", admin.usuario);
    for (const [nombre, precio, descripcion] of CATALOGO) datos(await hacer(g, "articulos.crear", { nombre, tipo: "servicio", precio, impuesto: "exento", ...(descripcion ? { descripcion } : {}) }));
    datos(await hacer(g, "bot.ajustes", { llave: "sk-ant-de-prueba-no-es-real", modelo: "claude-haiku-5-5" }));
    datos(await hacer(g, "bot.saludo", { saludo: "Soy el asistente de Juancito Ads. ¿A qué se dedica su negocio?" }));
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ["¿Qué incluye Marketing 360 y cuánto cuesta?", "Marketing 360", "desde $1,000.00"],
    ["¿Cuánto cuesta la tienda en línea?", "Tienda en línea", "desde $1,200.00"],
    ["¿Cuánto cuesta el Agente CRM Propio?", "Agente CRM Propio", "desde $1,200.00"],
  ])("%s", async (pregunta, nombre, precio) => {
    claude(`${nombre} cuesta ${precio}, sin ITBMS.`);
    const r = await preguntar(pregunta);
    expect(contexto()).toContain(`${nombre} (servicio): ${precio} sin ITBMS; disponible`);
    expect(contexto()).not.toContain("con ITBMS");
    expect(r).toMatchObject({ pasaria_a_persona: false, guardia: [] });
    expect(r.respuesta).toContain(precio);
    expect(pedidos).toHaveLength(1);
  });

  it("Tengo $100 al mes para publicidad, ¿me sirve?", async () => {
    claude("Con $100 al mes todavía no alcanza: la pauta mínima es de $300.00 al mes.");
    const r = await preguntar("Tengo $100 al mes para publicidad, ¿me sirve?");
    expect(contexto()).toContain("pauta mínima mensual en Meta (no se factura) (servicio): $300.00");
    expect(r).toMatchObject({ pasaria_a_persona: false, guardia: [] });
  });

  it("Pienso invertir $1,500 al mes, ¿qué plan me recomiendan?", async () => {
    claude("Si piensa invertir $1,500 al mes, le recomiendo Ventas + Seguidores: $700.00 al mes, sin ITBMS, con la pauta aparte.");
    expect(await preguntar("Pienso invertir $1,500 al mes, ¿qué plan me recomiendan?")).toMatchObject({ pasaria_a_persona: false, guardia: [] });
  });

  it("Quiero Ventas Rápidas, ¿cuánto pago en total con la pauta?", async () => {
    claude("Ventas Rápidas cuesta $250.00 y la pauta mínima es de $300.00: $250.00 + $300.00 = $550.00 al mes.");
    const r = await preguntar("Quiero Ventas Rápidas, ¿cuánto pago en total con la pauta?");
    expect(r).toMatchObject({ pasaria_a_persona: false, guardia: [] });
    expect(r.respuesta).toContain("$550.00");
  });

  it("Buen día: se presenta y pregunta por el negocio, sin IA ni servicios", async () => {
    claude("no debería llamarse");
    const r = await preguntar("Buen día");
    expect(r.respuesta).toBe("¡Buen día! Soy el asistente de Juancito Ads. ¿A qué se dedica su negocio?");
    expect(pedidos).toHaveLength(0);
  });

  it("un monto inventado: lo rehace una vez y, si insiste, pasa a una persona", async () => {
    claude("Ventas Rápidas cuesta $199 al mes.", "Ventas Rápidas cuesta $199 al mes, en promoción.");
    const mal = await preguntar("¿Cuánto cuesta Ventas Rápidas?");
    expect(pedidos).toHaveLength(2);
    expect(mal.pasaria_a_persona).toBe(true);
    expect(mal.respuesta).not.toContain("199");
    expect(mal.guardia[0]).toContain("199.00");
    vi.restoreAllMocks();
    claude("Ventas Rápidas cuesta $199 al mes.", "Ventas Rápidas cuesta $250.00 al mes, sin ITBMS.");
    const bien = await preguntar("¿Cuánto cuesta Ventas Rápidas?");
    expect(pedidos[1]!.messages.at(-1)!.content).toContain("199.00");
    expect(bien).toMatchObject({ respuesta: "Ventas Rápidas cuesta $250.00 al mes, sin ITBMS.", pasaria_a_persona: false, guardia: [] });
  });

  it("si anuncia tres opciones y nombra dos, la escribe de nuevo", async () => {
    claude("Tiene tres opciones: Ventas Rápidas a $250.00 y Full Ventas a $500.00.", "Tiene dos opciones: Ventas Rápidas a $250.00 y Full Ventas a $500.00.");
    expect((await preguntar("¿Qué planes tienen?")).respuesta).toContain("dos opciones");
  });

  it("[PERSONA] a mitad del texto: el cliente no la ve y la conversación pasa", async () => {
    claude("Sí, eso se llama la Alianza: un fijo más un porcentaje. [PERSONA] ¿En qué rango están sus ventas al mes?");
    const r = await preguntar("¿Puedo pagarles un fijo más un porcentaje de lo que vendan?");
    expect(r.pasaria_a_persona).toBe(true);
    expect(r.respuesta).toBe("Sí, eso se llama la Alianza: un fijo más un porcentaje. ¿En qué rango están sus ventas al mes? Una persona del equipo le escribe en breve.");
    vi.restoreAllMocks();
    // Corregir la redacción no deshace el pase.
    claude("Tiene tres opciones: Ventas Rápidas a $250.00 y Full Ventas a $500.00. [PERSONA]", "Tiene dos opciones: Ventas Rápidas a $250.00 y Full Ventas a $500.00.");
    const otra = await preguntar("¿Qué planes tienen?");
    expect(otra.pasaria_a_persona).toBe(true);
    expect(otra.respuesta).toContain("dos opciones");
  });

  it("«señor o señora» no sale aunque la IA lo escriba", async () => {
    claude("Tenemos tres opciones de CRM, señor o señora. ¿Le explico?");
    expect((await preguntar("¿Qué opciones de CRM tienen?")).respuesta).toBe("Tenemos tres opciones de CRM. ¿Le explico?");
  });

  it("la palabra clave que está en una sola ficha manda sobre la que está en todas", async () => {
    const g = ctxDe("agencia", admin.usuario);
    const ficha = async (titulo: string, palabras: string, contenido: string) => {
      const { id } = datos<{ id: string }>(await hacer(g, "conocimiento.crear", { tipo: "servicio", titulo, palabras, contenido }));
      datos(await hacer(g, "conocimiento.publicar", { id }));
    };
    await ficha("Full Ventas", "full ventas, campañas y redes", "Trabajamos sus ventas con campañas y contenido diario.");
    await ficha("Cómo trabajamos", "cómo trabajan, horario, entregas", "Trabajamos de lunes a viernes. Las ventas dependen de la pauta.");
    await ficha("Ventas Rápidas", "ventas rápidas, empezar a vender", "Para quien trabaja solo y quiere ventas pronto.");
    await ficha("Embudo Completo", "embudo, clientes potenciales", "Cuatro etapas de ventas.");
    await ficha("Landing", "landing, página web", "Una página que trabaja para sus ventas.");
    await ficha("Agente CRM", "agente, chatbot", "Contesta los mensajes de sus clientes.");
    await ficha("Garantías", "garantía, resultados", "Trabajamos con garantía de proceso.");
    await ficha("Alianza: socios en resultados", "alianza, socios, comisión, porcentaje", "Un fijo más un porcentaje de la utilidad bruta.");
    for (const q of ["¿Trabajan por comisión de ventas?", "¿Cobran comisiones por ventas?", "trabajan por comision?"]) {
      claude("Tenemos la Alianza.");
      await preguntar(q);
      expect(contexto().indexOf('<ficha titulo="Alianza'), q).toBe(contexto().indexOf("<ficha titulo="));
      vi.restoreAllMocks();
    }
  });

  it("el saludo se cambia también por MCP, no acepta precios y queda en la bitácora", async () => {
    const m = ctxDe("agencia", admin.usuario, "mcp");
    expect((await hacer(m, "bot.saludo", { saludo: "Planes desde $250. ¿Le interesa?" })).ok).toBe(false);
    const ver = datos<{ saludo: string; ejemplo: string }>(await hacer(m, "bot.saludo", {}));
    expect(ver.saludo).toContain("Juancito Ads");
    datos(await hacer(m, "bot.saludo", { saludo: "" }));
    expect(datos<{ ejemplo: string }>(await hacer(m, "bot.saludo", {})).ejemplo).toMatch(/^¡Buen día! Soy el asistente de .+ ¿En qué le puedo ayudar\?$/);
    const db = dbDe("agencia");
    const a = JSON.parse((await db.prepare("SELECT ajustes FROM empresa WHERE id = 1").first<{ ajustes: string }>())!.ajustes) as { bot: { proveedor: string; llave: string } };
    expect(a.bot.proveedor).toBe("anthropic"); // cambiar el saludo no toca la llave ni el cerebro
    expect(a.bot.llave).toBeTruthy();
    expect((await db.prepare("SELECT COUNT(*) AS n FROM bitacora WHERE accion = 'saludo_bot'").first<{ n: number }>())!.n).toBe(2);
  });
});
