import { beforeAll, describe, expect, it } from "vitest";
import { ctxDe, dbDe, hacer, instalar, navegadorAgencia, persona, type Navegador, type Persona } from "./ayuda";

// Lo que pide htmx cuando la pantalla se refresca sola.
const VIVO = { "hx-request": "true", "x-vivo": "1" };
const des = (s: string) => s.replace(/&amp;/g, "&");

describe("Conversaciones en vivo: lo nuevo aparece sin recargar", () => {
  let admin: Persona;
  let nav: Navegador;
  const de = `5076${Date.now().toString().slice(-7)}`;
  let cid = "";

  const escribe = async (texto: string) => {
    const r = await hacer(ctxDe("agencia", admin.usuario, "sistema"), "canales.simular_mensaje", { de, nombre: "Clienta en vivo", texto });
    if (!r.ok || !("datos" in r)) throw new Error("no entró el mensaje");
    return (r.datos as { conversacion_id: string }).conversacion_id;
  };

  beforeAll(async () => {
    await instalar("agencia");
    admin = await persona("agencia", "administrador", { con2fa: true });
    nav = navegadorAgencia();
    await nav.entrar(admin);
    cid = await escribe("Hola, ¿tienen el plan mensual?");
  });

  it("la conversación abierta trae lo que escribió la clienta después (y nada si no hubo cambios)", async () => {
    const pag = await (await nav.ir(`/conversaciones/${cid}`)).text();
    const url = des(/id="chat" hx-get="([^"]+)"/.exec(pag)?.[1] ?? "");
    expect(url).toMatch(new RegExp(`^/conversaciones/${cid}/vivo\\?f=`));
    expect(pag).toContain("data-vivo");
    expect(pag).toContain('id="conv-cabeza"');

    // Sin cambios: 204, htmx no toca la pantalla (ni el borrador).
    expect((await nav.ir(url, { headers: VIVO })).status).toBe(204);

    // La clienta escribe otra vez: llega el chat nuevo y la cabecera fuera de banda.
    await escribe("¿Siguen ahí? Quiero pagar hoy");
    const r = await nav.ir(url, { headers: VIVO });
    expect(r.status).toBe(200);
    const t = await r.text();
    expect(t).toContain("¿Siguen ahí? Quiero pagar hoy");
    expect(t).toContain('id="conv-cabeza" hx-swap-oob="true"');
    expect(t).not.toContain("<html");
    const url2 = des(/id="chat" hx-get="([^"]+)"/.exec(t)?.[1] ?? "");
    expect(url2).not.toBe(url);
    expect((await nav.ir(url2, { headers: VIVO })).status).toBe(204);

    // Una respuesta desde el panel también cambia la firma (sale «enviado/simulado»).
    expect((await nav.enviar(`/conversaciones/${cid}/responder`, { texto: "Sí, aquí estamos." })).status).toBe(303);
    const r3 = await nav.ir(url2, { headers: VIVO });
    expect(r3.status).toBe(200);
    expect(await r3.text()).toContain("Sí, aquí estamos.");
  });

  it("la bandeja sube la conversación con el mensaje nuevo sin recargar", async () => {
    const pag = await (await nav.ir("/conversaciones?vista=abiertas")).text();
    const url = des(/id="bandeja" hx-get="([^"]+)"/.exec(pag)?.[1] ?? "");
    expect(url).toContain("parte=lista");
    expect((await nav.ir(url, { headers: VIVO })).status).toBe(204);

    await escribe("Otra pregunta: ¿hacen envíos?");
    const r = await nav.ir(url, { headers: VIVO });
    expect(r.status).toBe(200);
    const t = await r.text();
    expect(t).toContain("Otra pregunta: ¿hacen envíos?");
    expect(t).toMatch(/^<div id="bandeja"/);
    expect(t).not.toMatch(/100vh|min-width:\s*\d+px/);
  });

  it("lo que se refresca solo no cuenta como actividad: la pestaña olvidada igual cierra sesión", async () => {
    const db = dbDe("agencia");
    const antes = Date.now() - 5 * 60_000;
    await db.prepare("UPDATE sesiones SET ultima_actividad = ? WHERE usuario_id = ? AND revocada = 0").bind(antes, admin.usuario.id).run();
    const pag = await (await nav.ir(`/conversaciones/${cid}`, { headers: VIVO })).text();
    expect(pag.length).toBeGreaterThan(0);
    const leer = async () => (await db.prepare("SELECT MAX(ultima_actividad) AS u FROM sesiones WHERE usuario_id = ? AND revocada = 0").bind(admin.usuario.id).first<{ u: number }>())!.u;
    expect(await leer()).toBe(antes);
    await nav.ir(`/conversaciones/${cid}`);
    expect(await leer()).toBeGreaterThan(antes);
  });

  it("otra persona no ve por aquí una conversación que no le toca", async () => {
    await nav.enviar(`/conversaciones/${cid}/tomar`, {});
    const vend = await persona("agencia", "vendedor");
    const otra = navegadorAgencia();
    await otra.entrar(vend);
    expect((await otra.ir(`/conversaciones/${cid}/vivo?f=x`, { headers: VIVO })).status).toBe(404);
  });
});
