import { SELF } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type Persona, ctxDe, dbDe, hacer, instalar, persona } from "./ayuda";
import { type Canal, leerPuenteQr } from "../src/canales/conectores";
import { leerEmpresa } from "../src/nucleo/empresa";
import { avisarFalloIa, procesarEntrante } from "../src/bot/motor";

const datos = <T>(r: unknown): T => {
  const x = r as { ok: boolean; datos: T; mensaje?: string };
  if (!x.ok) throw new Error(x.mensaje);
  return x.datos;
};

describe("el bot atiende sin fallar en silencio", () => {
  let admin: Persona;
  let canal: { id: string; webhook: string };
  const g = () => ctxDe("agencia", admin.usuario);
  const db = () => dbDe("agencia");
  const llega = async (de: string, mensajes: Record<string, unknown>[]) =>
    (await SELF.fetch(new URL(canal.webhook, "https://agencia.juancitoads.com").href, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: de, profile: { name: "Rita" } }], messages: mensajes.map((m, i) => ({ from: de, id: `wamid.${de}.${Date.now()}.${i}.${Math.random()}`, ...m })) } }] }] }),
    })).status;
  const chat = async (de: string) => db().prepare("SELECT * FROM conversaciones WHERE canal_id = ? AND externo = ?").bind(canal.id, de).first<{ id: string; atiende: string; asignada_a: string | null }>();
  const autores = async (cid: string) => (await db().prepare("SELECT autor FROM mensajes WHERE conversacion_id = ? ORDER BY creado_en, rowid").bind(cid).all<{ autor: string }>()).results.map((x) => x.autor);

  beforeAll(async () => {
    await instalar("agencia");
    admin = await persona("agencia", "administrador");
    const k = datos<{ id: string }>(await hacer(g(), "canales.crear", { tipo: "whatsapp_api" }));
    const lista = datos<{ canales: { id: string; webhook: string }[] } | { id: string; webhook: string }[]>(await hacer(g(), "canales.listar", {}));
    canal = (Array.isArray(lista) ? lista : lista.canales).find((x) => x.id === k.id)!;
    datos(await hacer(g(), "articulos.crear", { nombre: "Corte de cabello", tipo: "servicio", precio: 12, impuesto: "exento" }));
  });
  afterEach(() => vi.restoreAllMocks());

  it("varios mensajes seguidos se contestan una sola vez, con todo lo que escribió", async () => {
    expect(await llega("50761110001", [{ type: "text", text: { body: "Hola" } }, { type: "text", text: { body: "una consulta" } }, { type: "text", text: { body: "¿cuánto cuesta el corte de cabello?" } }])).toBe(200);
    const c = (await chat("50761110001"))!;
    expect(await autores(c.id)).toEqual(["cliente", "cliente", "cliente", "bot"]);
    const r = await db().prepare("SELECT texto FROM mensajes WHERE conversacion_id = ? AND autor = 'bot'").bind(c.id).first<{ texto: string }>();
    expect(r!.texto).toContain("$12.00");
  });

  it("un corazón no entra y un sticker no saca la conversación del bot", async () => {
    await llega("50761110002", [{ type: "reaction", reaction: { message_id: "x", emoji: "❤️" } }]);
    expect(await chat("50761110002")).toBeNull();
    await llega("50761110002", [{ type: "sticker", sticker: { id: "123" } }]);
    const c = (await chat("50761110002"))!;
    expect(c.atiende).toBe("bot");
    expect(await autores(c.id)).toEqual(["cliente"]);
    expect(leerPuenteQr([{ de: "50761110002", texto: "", adjunto: "reactionMessage", id: "a" }])).toEqual([]);
  });

  it("si nadie atendió en 24 horas, el bot la retoma; antes no, y con 0 nunca", async () => {
    await llega("50761110003", [{ type: "text", text: { body: "quiero hablar con una persona" } }]);
    const c = (await chat("50761110003"))!;
    expect(c.atiende).toBe("persona");
    const k = (await db().prepare("SELECT * FROM canales WHERE id = ?").bind(canal.id).first<Canal>())!;
    const luego = async (horas: number) => procesarEntrante({ ...g(), ahora: Date.now() + horas * 3600_000 }, await leerEmpresa(db()), k, { externo: "50761110003", texto: "¿cuánto cuesta el corte de cabello?", externo_id: `luego-${horas}` });
    expect((await luego(20)).calla).toBe("La atiende una persona.");
    datos(await hacer(g(), "bot.atencion", { horas_volver: 0 }));
    expect((await luego(40)).calla).toBe("La atiende una persona.");
    datos(await hacer(g(), "bot.atencion", { horas_volver: 24 }));
    expect((await luego(41)).respondio).toContain("$12.00");
    expect(await chat("50761110003")).toMatchObject({ atiende: "bot", asignada_a: null });
  });

  it("los tiempos se cambian también por MCP y no pisan la llave ni el saludo", async () => {
    datos(await hacer(g(), "bot.saludo", { saludo: "Soy el asistente. ¿Qué necesita?" }));
    expect(datos(await hacer({ ...g(), canal: "mcp" }, "bot.atencion", { horas_volver: 5, espera_seg: 3 }))).toMatchObject({ horas_volver: 5, espera_seg: 3, horas_callado: 12 });
    datos(await hacer(g(), "bot.ajustes", { trato: "usted" }));
    expect(datos(await hacer(g(), "bot.atencion", {}))).toMatchObject({ horas_volver: 5, espera_seg: 3 });
    expect((await hacer(g(), "bot.atencion", { espera_seg: 60 })).ok).toBe(false);
  });

  it("si la IA falla, el cliente recibe respuesta y el dueño un aviso claro, uno solo", async () => {
    datos(await hacer(g(), "bot.ajustes", { llave: "sk-ant-de-prueba-no-es-real", modelo: "claude-haiku-5-5" }));
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, { status: 401 }));
    for (const de of ["50761110004", "50761110005"]) await llega(de, [{ type: "text", text: { body: "¿cuánto cuesta el corte de cabello?" } }]);
    expect(await autores((await chat("50761110004"))!.id)).toContain("bot");
    const av = (await db().prepare("SELECT texto FROM avisos WHERE tipo = 'ia_fallo'").all<{ texto: string }>()).results;
    expect(av).toHaveLength(1);
    expect(av[0]!.texto).toContain("La llave de la IA no sirve");
    expect(av[0]!.texto).not.toContain("sk-ant");
    // Pasadas seis horas, si sigue fallando, avisa otra vez.
    await avisarFalloIa({ ...g(), ahora: Date.now() + 7 * 3600_000 }, "prueba.");
    expect((await db().prepare("SELECT COUNT(*) AS n FROM avisos WHERE tipo = 'ia_fallo'").first<{ n: number }>())!.n).toBe(2);
  });

  it("lo que gasta el bot en IA queda anotado como «bot»", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({ id: "msg_1", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "El corte de cabello cuesta $12.00, sin ITBMS." }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 900, output_tokens: 40 } }));
    datos(await hacer(g(), "bot.probar", { pregunta: "¿Cuánto cuesta el corte de cabello?" }));
    expect(await db().prepare("SELECT modelo, tokens_entrada, tokens_salida FROM ia_consumo WHERE uso = 'bot'").first()).toEqual({ modelo: "claude-haiku-5-5", tokens_entrada: 900, tokens_salida: 40 });
  });
});
