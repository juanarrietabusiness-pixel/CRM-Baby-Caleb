import { beforeAll, describe, expect, it } from "vitest";
import { ctxDe, dbDe, hacer, instalar, mcp, navegadorAgencia, persona, type Navegador, type Persona } from "./ayuda";
import type { Resultado } from "../src/acciones/ejecutar";

const AG = "https://agencia.juancitoads.com";

function datos<T = Record<string, unknown>>(r: Resultado): T {
  if (!r.ok) throw new Error(`falló: ${r.mensaje}`);
  if ("porConfirmar" in r) throw new Error(`quedó por confirmar: ${r.porConfirmar.resumen}`);
  return r.datos as T;
}

type Sim = { conversacion_id: string; respondio?: string; paso_a_persona?: string; calla?: string };

describe("contactos sin bot: por interruptor o por etiqueta", () => {
  let admin: Persona;
  let llave = "";
  let nav: Navegador;
  const g = () => ctxDe("agencia", admin.usuario);
  const simular = async (de: string, texto: string, nombre?: string) => datos<Sim>(await hacer(g(), "canales.simular_mensaje", { de, texto, ...(nombre ? { nombre } : {}) }));
  const contactoDe = async (conv: string) => (await dbDe("agencia").prepare("SELECT contacto_id FROM conversaciones WHERE id = ?").bind(conv).first<{ contacto_id: string }>())!.contacto_id;
  const avisos = async (conv: string) =>
    (await dbDe("agencia").prepare("SELECT texto, para_roles FROM avisos WHERE entidad = 'conversacion' AND entidad_id = ? ORDER BY creado_en").bind(conv).all<{ texto: string; para_roles: string }>()).results;

  beforeAll(async () => {
    await instalar("agencia");
    admin = await persona("agencia", "administrador", { con2fa: true });
    const k = datos<{ llave: string }>(await hacer(g(), "llaves.crear", { nombre: "Claude" }));
    llave = k.llave;
    nav = navegadorAgencia();
    await nav.entrar(admin);
  });

  it("con el interruptor, el mensaje entra, el bot calla y avisa una vez por tanda", async () => {
    const primero = await simular("50791000001", "Hola", "Cliente fijo Uno");
    expect(primero.calla).toBeUndefined();
    const cid = await contactoDe(primero.conversacion_id);

    datos(await hacer(g(), "contactos.sin_bot", { id: cid, sin_bot: true }));
    await dbDe("agencia").prepare("UPDATE conversaciones SET no_leidos = 0 WHERE id = ?").bind(primero.conversacion_id).run();
    const antes = (await avisos(primero.conversacion_id)).length;

    const r = await simular("50791000001", "Juan, ¿me mandas la factura del mes?");
    expect(r.calla).toBe("El bot nunca le contesta a este contacto.");
    expect(r.respondio).toBeUndefined();
    const m = await dbDe("agencia").prepare("SELECT autor, texto FROM mensajes WHERE conversacion_id = ? ORDER BY creado_en DESC LIMIT 1").bind(r.conversacion_id).first<{ autor: string; texto: string }>();
    expect(m).toEqual({ autor: "cliente", texto: "Juan, ¿me mandas la factura del mes?" });
    const nuevos = (await avisos(r.conversacion_id)).slice(antes);
    expect(nuevos).toHaveLength(1);
    expect(nuevos[0]!.texto).toContain("el bot no le contesta");
    // Nadie asignado: avisa también a Gerencia y a la administración.
    expect(nuevos[0]!.para_roles).toContain("administrador");

    // Otro mensaje de la misma tanda (sin leer): no repite el aviso.
    await simular("50791000001", "¿Me oyes?");
    expect((await avisos(r.conversacion_id)).slice(antes)).toHaveLength(1);

    // La conversación lo dice, y la ficha también.
    const v = datos<{ exencion: { exento: boolean; sin_bot: boolean } }>(await hacer(g(), "conversaciones.ver", { id: r.conversacion_id }));
    expect(v.exencion).toMatchObject({ exento: true, sin_bot: true });

    // Se apaga y el bot vuelve a contestar.
    datos(await hacer(g(), "contactos.sin_bot", { id: cid, sin_bot: false }));
    const otra = await simular("50791000001", "Hola de nuevo");
    expect(otra.calla ?? "").not.toContain("nunca le contesta");
  });

  it("por etiqueta: vale para los que ya la tienen y para los que se etiqueten después", async () => {
    const a = await simular("50791000002", "Buenas", "Cliente Dos");
    const b = await simular("50791000003", "Buenas", "Cliente Tres");
    const ca = await contactoDe(a.conversacion_id);
    const cb = await contactoDe(b.conversacion_id);
    datos(await hacer(g(), "contactos.actualizar", { id: ca, etiquetas: ["Cliente fijo"] }));

    const marcada = datos<{ contactos: number }>(await hacer(g(), "etiquetas.sin_bot", { etiqueta: "Cliente fijo", sin_bot: true }));
    expect(marcada.contactos).toBe(1);
    expect((await simular("50791000002", "¿Cómo va lo mío?")).calla).toBe("El bot no le contesta: tiene la etiqueta «Cliente fijo».");
    expect((await simular("50791000003", "¿Cómo va lo mío?")).calla).toBeUndefined();

    // Se etiqueta después: queda exento sin tocar nada más.
    datos(await hacer(g(), "contactos.actualizar", { id: cb, etiquetas: ["Cliente fijo"] }));
    expect((await simular("50791000003", "Otra cosa")).calla).toContain("Cliente fijo");
    const ficha = datos<{ etiquetas_sin_bot: string[]; sin_bot: number }>(await hacer(g(), "contactos.ver", { id: cb }));
    expect(ficha).toMatchObject({ etiquetas_sin_bot: ["Cliente fijo"], sin_bot: 0 });

    // La lista «Sin bot» los muestra; etiquetas.listar dice cuál es.
    const lista = datos<{ filas: { id: string }[] }>(await hacer(g(), "contactos.buscar", { filtro: "sin_bot" }));
    expect(lista.filas.map((f) => f.id)).toEqual(expect.arrayContaining([ca, cb]));
    const etq = datos<{ nombre: string; sin_bot: number }[]>(await hacer(g(), "etiquetas.listar", {}));
    expect(etq.find((e) => e.nombre === "Cliente fijo")?.sin_bot).toBe(1);

    // Se desmarca la etiqueta y el bot vuelve.
    datos(await hacer(g(), "etiquetas.sin_bot", { etiqueta: "Cliente fijo", sin_bot: false }));
    // (El bot simulado ya la había pasado a una persona por no saber; lo que importa: ya no es por la etiqueta.)
    expect((await simular("50791000003", "¿Y ahora?")).calla ?? "").not.toContain("etiqueta");
    // Una etiqueta que no existe no se «desmarca».
    expect((await hacer(g(), "etiquetas.sin_bot", { etiqueta: "No existe", sin_bot: false })).ok).toBe(false);
  });

  it("por MCP: las dos herramientas existen y funcionan sin pasar por aprobación", async () => {
    const tl = await mcp(AG, llave, "tools/list");
    const nombres = (tl.cuerpo?.result?.tools ?? []).map((t) => t.name);
    expect(nombres).toEqual(expect.arrayContaining(["contactos_sin_bot", "etiquetas_sin_bot"]));
    const s = await simular("50791000004", "Hola", "Cliente Cuatro");
    const cid = await contactoDe(s.conversacion_id);
    const r = await mcp(AG, llave, "tools/call", { name: "contactos_sin_bot", arguments: { id: cid, sin_bot: true } });
    expect(r.cuerpo?.result?.isError).not.toBe(true);
    expect((await simular("50791000004", "¿Siguen ahí?")).calla).toBe("El bot nunca le contesta a este contacto.");
    const t = await mcp(AG, llave, "tools/call", { name: "etiquetas_sin_bot", arguments: { etiqueta: "Socio", sin_bot: true } });
    expect(t.cuerpo?.result?.isError).not.toBe(true);
    expect((await dbDe("agencia").prepare("SELECT sin_bot FROM etiquetas WHERE nombre = 'Socio'").first<{ sin_bot: number }>())?.sin_bot).toBe(1);
  });

  it("en el panel: el interruptor sale en la ficha y en la conversación, y la etiqueta en Conexiones", async () => {
    const s = await simular("50791000005", "Hola", "Cliente Cinco");
    const cid = await contactoDe(s.conversacion_id);
    const ficha = await (await nav.ir(`/contactos/${cid}`)).text();
    expect(ficha).toContain("El bot nunca le contesta");
    const conv = await (await nav.ir(`/conversaciones/${s.conversacion_id}`)).text();
    expect(conv).toContain(`action="/conversaciones/${s.conversacion_id}/sin-bot"`);

    // Encenderlo desde la conversación.
    const r = await nav.enviar(`/conversaciones/${s.conversacion_id}/sin-bot`, { sin_bot: "1" });
    expect(r.status).toBe(303);
    expect((await dbDe("agencia").prepare("SELECT sin_bot FROM contactos WHERE id = ?").bind(cid).first<{ sin_bot: number }>())?.sin_bot).toBe(1);
    expect(await (await nav.ir(`/conversaciones/${s.conversacion_id}`)).text()).toContain("Sin bot: lo atiende una persona");
    // Apagarlo desde la ficha (el interruptor apagado no manda el campo).
    expect((await nav.enviar(`/contactos/${cid}/sin-bot`, {})).status).toBe(303);
    expect((await dbDe("agencia").prepare("SELECT sin_bot FROM contactos WHERE id = ?").bind(cid).first<{ sin_bot: number }>())?.sin_bot).toBe(0);

    // La etiqueta, desde Ajustes › Conexiones.
    expect((await nav.enviar("/ajustes/conexiones/etiqueta-sin-bot", { etiqueta: "VIP", sin_bot: "1" })).status).toBe(303);
    const conex = await (await nav.ir("/ajustes/conexiones")).text();
    expect(conex).toContain("Contactos sin bot");
    expect(conex).toContain('value="VIP"');
  });
});
