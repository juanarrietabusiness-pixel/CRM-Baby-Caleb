import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { E, ctxDe, dbDe, hacer, instalar, mcp, navegadorAgencia, persona } from "./ayuda";
import { externoDeWhatsapp, leerPuenteQr } from "../src/canales/conectores";
import { partesDeLinea } from "../src/canales/puente";

// El puente de verdad (os/puente-wa) se finge en vitest.config.ts con el mismo
// contrato: `/api/l/<linea>/<qué>` con la clave compartida.
const AG = "https://agencia.juancitoads.com";

async function canalQr() {
  const a = await persona("agencia", "administrador", { con2fa: true });
  const ctx = ctxDe("agencia", a.usuario);
  const r = (await hacer(ctx, "canales.crear", { tipo: "whatsapp_qr" })) as { ok: boolean; datos: { id: string } };
  expect(r.ok).toBe(true);
  return { a, ctx, cid: r.datos.id };
}

/** Lo que el puente de mentira no hace solo: dar por escaneado el código. */
async function escanear(cid: string) {
  await E.PUENTE_WA!.fetch(`https://x/api/l/agencia.${cid}/escanear`, { method: "POST", headers: { authorization: `Bearer ${E.PUENTE_WA_CLAVE}` } });
}

function alOs(cuerpo: unknown, clave = E.PUENTE_WA_CLAVE) {
  return SELF.fetch("https://juancitoads-os.ejemplo.workers.dev/interno/wa", { method: "POST", headers: { authorization: `Bearer ${clave}`, "content-type": "application/json" }, body: JSON.stringify(cuerpo) });
}

describe("WhatsApp por código QR", () => {
  it("lee lo que manda el puente: número, LID y mensajes vacíos", () => {
    expect(externoDeWhatsapp("50761234567")).toBe("50761234567");
    expect(externoDeWhatsapp("lid:123456789")).toBe("lid:123456789");
    const m = leerPuenteQr([
      { de: "50761234567", nombre: "Ana", texto: "Hola", id: "ABC" },
      { de: "lid:99887766", texto: "Desde un LID" },
      { de: "lid:", texto: "nada" },
      { de: "50760000000", texto: "" },
    ]);
    expect(m.map((x) => x.externo)).toEqual(["50761234567", "lid:99887766"]);
    expect(m[0]).toMatchObject({ nombre: "Ana", externo_id: "ABC" });
    expect(partesDeLinea("agencia.can_abc123")).toEqual({ slug: "agencia", canalId: "can_abc123" });
    expect(partesDeLinea("../x")).toBeNull();
  });

  it("encender → QR → escanear → conectado", async () => {
    const { ctx, cid } = await canalQr();
    const antes = (await hacer(ctx, "canales.qr_estado", { id: cid })) as { datos: { estado: unknown; mensaje: string } };
    expect(antes.datos.estado).toBeNull();
    expect(antes.datos.mensaje).toMatch(/simulado/);

    expect((await hacer(ctx, "canales.qr_encender", { id: cid })).ok).toBe(true);
    const espera = (await hacer(ctx, "canales.qr_estado", { id: cid })) as { datos: { estado: { conexion: string }; qr: { qr: string } } };
    expect(espera.datos.estado.conexion).toBe("esperando-qr");
    expect(espera.datos.qr.qr).toMatch(/^data:image\/png;base64,/);

    await escanear(cid);
    const listo = (await hacer(ctx, "canales.qr_estado", { id: cid })) as { datos: { estado: { conectado: boolean }; qr: unknown } };
    expect(listo.datos.estado.conectado).toBe(true);
    expect(listo.datos.qr).toBeNull();

    const probar = (await hacer(ctx, "canales.probar", { id: cid })) as { ok: boolean; datos: { ok: boolean } };
    expect(probar.datos.ok).toBe(true);
  });

  it("/interno/wa: sin la clave no entra; con ella el mensaje llega a Conversaciones", async () => {
    const { ctx, cid } = await canalQr();
    await hacer(ctx, "canales.qr_encender", { id: cid });
    await escanear(cid);
    expect((await alOs({ linea: `agencia.${cid}`, mensajes: [] }, "otra-clave")).status).toBe(401);
    expect((await alOs({ linea: `agencia.can_noexiste00`, mensajes: [] })).status).toBe(404);
    expect((await alOs({ linea: `nadie.${cid}`, mensajes: [] })).status).toBe(404);

    const r = await alOs({ linea: `agencia.${cid}`, mensajes: [{ de: "50761112222", nombre: "Cliente QR", texto: "Hola, ¿tienen servicio de redes?", id: "WAMID1" }] });
    expect(r.status).toBe(200);
    const conv = await dbDe("agencia").prepare("SELECT id, nombre FROM conversaciones WHERE canal_id = ? AND externo = ?").bind(cid, "50761112222").first<{ id: string; nombre: string }>();
    expect(conv?.nombre).toBe("Cliente QR");
    const m = await dbDe("agencia").prepare("SELECT texto, externo_id FROM mensajes WHERE conversacion_id = ? AND direccion = 'entrante'").bind(conv!.id).first<{ texto: string; externo_id: string }>();
    expect(m).toEqual({ texto: "Hola, ¿tienen servicio de redes?", externo_id: "WAMID1" });

    // Lo que contesta una persona desde el panel sale por el puente, al mismo número.
    const resp = await hacer(ctx, "conversaciones.responder", { id: conv!.id, texto: "Sí, con gusto le cuento." });
    expect(resp.ok).toBe(true);
    const env = (await (await E.PUENTE_WA!.fetch(`https://x/api/l/agencia.${cid}/enviados`, { headers: { authorization: `Bearer ${E.PUENTE_WA_CLAVE}` } })).json()) as { enviados: { para: string; texto: string }[] };
    expect(env.enviados).toContainEqual({ para: "50761112222", texto: "Sí, con gusto le cuento." });
    const sal = await dbDe("agencia").prepare("SELECT envio FROM mensajes WHERE conversacion_id = ? AND direccion = 'saliente' AND autor = 'persona'").bind(conv!.id).first<{ envio: string }>();
    expect(sal?.envio).toBe("enviado");
  });

  it("un canal apagado no recibe por el puente", async () => {
    const { ctx, cid } = await canalQr();
    await hacer(ctx, "canales.qr_encender", { id: cid });
    await hacer(ctx, "canales.desactivar", { id: cid, activo: false });
    expect((await alOs({ linea: `agencia.${cid}`, mensajes: [{ de: "50761112223", texto: "hola" }] })).status).toBe(404);
  });

  it("la pantalla «Escanear el QR» enciende, muestra el código y desvincula con confirmación", async () => {
    await instalar("agencia");
    const { a, cid } = await canalQr();
    const nav = navegadorAgencia();
    await nav.entrar(a);

    const lista = await (await nav.ir("/ajustes/conexiones")).text();
    expect(lista).toContain(`/ajustes/conexiones/${cid}/qr`);

    const ini = await nav.ir(`/ajustes/conexiones/${cid}/qr`);
    expect(ini.status).toBe(200);
    const tIni = await ini.text();
    expect(tIni).toContain("Encender WhatsApp");
    expect(tIni).toContain('name="viewport"');
    expect(tIni).not.toMatch(/100vh|min-width:\s*\d+px/);

    expect((await nav.enviar(`/ajustes/conexiones/${cid}/qr/encender`, {})).status).toBe(303);
    const conQr = await (await nav.ir(`/ajustes/conexiones/${cid}/qr`)).text();
    expect(conQr).toContain("data:image/png;base64,");
    expect(conQr).toContain("Dispositivos vinculados");
    expect(conQr).toContain(`hx-get="/ajustes/conexiones/${cid}/qr/bloque"`);

    await escanear(cid);
    const bloque = await (await nav.ir(`/ajustes/conexiones/${cid}/qr/bloque`)).text();
    expect(bloque).toContain("Conectado");
    expect(bloque).toContain("+50760000000");
    expect(bloque).not.toContain("hx-trigger");
    const diag = await (await nav.ir(`/ajustes/conexiones/${cid}/qr`)).text();
    expect(diag).toContain("Pasados a Conversaciones: 3");
    expect(diag).toContain("desde otro teléfono");

    expect((await nav.enviar(`/ajustes/conexiones/${cid}/qr/reiniciar`, {})).status).toBe(303);
    // Sin la casilla no desvincula.
    const sin = await nav.enviar(`/ajustes/conexiones/${cid}/qr/desvincular`, {});
    expect(sin.status).toBe(200);
    expect(await sin.text()).toContain("Marque la casilla");
    expect((await nav.enviar(`/ajustes/conexiones/${cid}/qr/desvincular`, { ok: "1" })).status).toBe(303);
    const b = await dbDe("agencia").prepare("SELECT accion FROM bitacora WHERE entidad = 'canal' AND entidad_id = ? ORDER BY id DESC LIMIT 1").bind(cid).first<{ accion: string }>();
    expect(b?.accion).toBe("whatsapp_desvinculado");
  });

  it("por MCP: ver y encender sí; desvincular queda por confirmar", async () => {
    const { ctx, cid } = await canalQr();
    const r = (await hacer(ctx, "llaves.crear", { nombre: "Claude" })) as { datos: { llave: string } };
    const llave = r.datos.llave;
    const nombres = (await mcp(AG, llave, "tools/list")).cuerpo!.result!.tools!.map((t) => t.name);
    for (const n of ["canales_qr_estado", "canales_qr_encender", "canales_qr_reiniciar", "canales_qr_desvincular"]) expect(nombres).toContain(n);

    const enc = await mcp(AG, llave, "tools/call", { name: "canales_qr_encender", arguments: { id: cid } });
    expect(enc.cuerpo?.result?.isError).toBeFalsy();
    const est = await mcp(AG, llave, "tools/call", { name: "canales_qr_estado", arguments: { id: cid } });
    expect(JSON.parse(est.cuerpo!.result!.content![0]!.text).qr.qr).toMatch(/^data:image/);

    await escanear(cid);
    const des = await mcp(AG, llave, "tools/call", { name: "canales_qr_desvincular", arguments: { id: cid } });
    expect(des.cuerpo?.result?.isError).toBe(true);
    expect(des.cuerpo!.result!.content![0]!.text).toMatch(/POR CONFIRMAR/);
    const sigue = (await hacer(ctx, "canales.qr_estado", { id: cid })) as { datos: { estado: { conectado: boolean } } };
    expect(sigue.datos.estado.conectado).toBe(true);
  });

  it("una vendedora no ve la pantalla del QR", async () => {
    await instalar("agencia");
    const { cid } = await canalQr();
    const v = await persona("agencia", "vendedor");
    const nav = navegadorAgencia();
    await nav.entrar(v);
    expect((await nav.ir(`/ajustes/conexiones/${cid}/qr`)).status).toBe(403);
  });

  it("pegar la llave de Claude cambia el cerebro a Claude; quitarla lo vuelve a simulado", async () => {
    const a = await persona("agencia", "administrador");
    const ctx = ctxDe("agencia", a.usuario);
    const r = (await hacer(ctx, "bot.ajustes", { proveedor: "simulado", llave: "sk-ant-de-prueba-no-es-real" })) as { ok: boolean; datos: { proveedor: string; llave_puesta: boolean } };
    expect(r.datos).toMatchObject({ proveedor: "anthropic", llave_puesta: true });
    // Guardar otra cosa sin tocar la llave respeta lo que se escoja.
    const s2 = (await hacer(ctx, "bot.ajustes", { proveedor: "simulado" })) as { datos: { proveedor: string; llave_puesta: boolean } };
    expect(s2.datos).toMatchObject({ proveedor: "simulado", llave_puesta: true });
    await hacer(ctx, "bot.ajustes", { proveedor: "anthropic" });
    const q = (await hacer(ctx, "bot.ajustes", { quitar_llave: true })) as { datos: { proveedor: string; llave_puesta: boolean } };
    expect(q.datos).toMatchObject({ proveedor: "simulado", llave_puesta: false });
  });
});
