import { beforeAll, describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { E, ctxDe, dbDe, hacer, instalar, navegadorAgencia, persona, type Navegador, type Persona } from "./ayuda";
import { leerMeta } from "../src/canales/conectores";
import { claseDe, tipoSeguro, traerAdjunto } from "../src/canales/adjuntos";
import type { Canal } from "../src/canales/conectores";

const CHAT = { "hx-request": "true", "x-chat": "1" };
const PNG = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8));
const datos = <T>(r: unknown) => (r as { datos: T }).datos;

describe("El chat: fotos, comprobantes, respuestas y quién contesta", () => {
  let admin: Persona;
  let nav: Navegador;
  let canal = "";
  let cid = "";
  const de = `5076${Date.now().toString().slice(-7)}`;
  const ctx = () => ctxDe("agencia", admin.usuario);
  const alOs = (mensajes: unknown[]) =>
    SELF.fetch("https://juancitoads-os.ejemplo.workers.dev/interno/wa", { method: "POST", headers: { authorization: `Bearer ${E.PUENTE_WA_CLAVE}`, "content-type": "application/json" }, body: JSON.stringify({ linea: `agencia.${canal}`, mensajes }) });
  const conv = async () => datos<{ contacto_id: string; mensajes: { id: string; texto: string; archivo_id: string | null; archivo_mime: string | null }[]; cuenta: { saldo: number; facturas: { id: string }[] }; sin_respuesta: { id: string }[] }>(await hacer(ctx(), "conversaciones.ver", { id: cid }));
  let foto = "";

  beforeAll(async () => {
    await instalar("agencia");
    admin = await persona("agencia", "administrador", { con2fa: true });
    nav = navegadorAgencia();
    await nav.entrar(admin);
    canal = datos<{ id: string }>(await hacer(ctx(), "canales.crear", { tipo: "whatsapp_qr" })).id;
    expect((await alOs([{ de, nombre: "Rosa Pérez", texto: "", id: `F-${de}`, adjunto: "imagen", media: { mime: "image/png", base64: PNG } }])).status).toBe(200);
    cid = (await dbDe("agencia").prepare("SELECT id FROM conversaciones WHERE externo = ?").bind(de).first<{ id: string }>())!.id;
  });

  it("la foto que manda el puente queda guardada y se ve en el chat, con su botón de pago", async () => {
    await expect.poll(async () => (await conv()).mensajes[0]?.archivo_id).toMatch(/^arc_/);
    const v = await conv();
    foto = v.mensajes[0]!.archivo_id!;
    expect(v.mensajes[0]!.archivo_mime).toBe("image/png");
    const pag = await (await nav.ir(`/conversaciones/${cid}`)).text();
    expect(pag).toContain(`src="/conversaciones/${cid}/archivo/${foto}"`);
    expect(pag).toContain("Registrar este pago");
    expect(pag).not.toMatch(/100vh|min-width:\s*\d+px/);

    const r = await nav.ir(`/conversaciones/${cid}/archivo/${foto}`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
    expect((await r.arrayBuffer()).byteLength).toBe(16);
    // El iPhone pide los audios por trozos.
    const t = await nav.ir(`/conversaciones/${cid}/archivo/${foto}`, { headers: { range: "bytes=0-3" } });
    expect(t.status).toBe(206);
    expect(t.headers.get("content-range")).toBe("bytes 0-3/16");
    expect((await t.arrayBuffer()).byteLength).toBe(4);
  });

  it("el archivo solo lo ve quien puede ver esa conversación", async () => {
    const otra = datos<{ conversacion_id: string }>(await hacer(ctxDe("agencia", admin.usuario, "sistema"), "canales.simular_mensaje", { de: `${de}9`, texto: "hola" })).conversacion_id;
    expect((await nav.ir(`/conversaciones/${otra}/archivo/${foto}`)).status).toBe(404);
    const caja = await persona("agencia", "caja", { con2fa: true });
    const nc = navegadorAgencia();
    await nc.entrar(caja);
    expect((await nc.ir(`/conversaciones/${cid}/archivo/${foto}`)).status).toBe(404);
    expect((await nc.ir(`/archivos/${foto}`)).status).toBe(404);
    await dbDe("agencia").prepare("UPDATE conversaciones SET asignada_a = ? WHERE id = ?").bind(admin.usuario.id, cid).run();
    const vende = await persona("agencia", "vendedor");
    const nv = navegadorAgencia();
    await nv.entrar(vende);
    expect((await nv.ir(`/conversaciones/${cid}/archivo/${foto}`)).status).toBe(403);
  });

  it("del comprobante sale un cobro POR VALIDAR con la foto unida; no baja la deuda", async () => {
    const v = await conv();
    await hacer(ctx(), "contactos.actualizar", { id: v.contacto_id, es_cliente: true, nombre_confirmado: true });
    const f = datos<{ id: string }>(await hacer(ctx(), "facturas.crear_borrador", { contacto_id: v.contacto_id, lineas: [{ descripcion: "Plan", cantidad: 1, precio: "100.00", impuesto: "exento" }] }));
    expect((await hacer(ctx(), "facturas.publicar", { id: f.id })).ok).toBe(true);
    expect((await conv()).cuenta.saldo).toBe(10000);

    const form = await (await nav.ir(`/conversaciones/${cid}?pago=${foto}`)).text();
    expect(form).toContain("Dejar por confirmar");
    // Sin monto no pasa, y no se pierde lo escrito.
    const mal = await nav.enviar(`/conversaciones/${cid}/pago`, { factura_id: f.id, monto: "", metodo: "yappy", referencia: "ABC-77", archivo_id: foto });
    expect(mal.status).toBe(422);
    expect(await mal.text()).toContain('value="ABC-77"');
    expect((await nav.enviar(`/conversaciones/${cid}/pago`, { factura_id: f.id, monto: "100", metodo: "yappy", referencia: "ABC-77", archivo_id: foto })).status).toBe(303);
    const k = await dbDe("agencia").prepare("SELECT estado, monto, archivo_id FROM cobros WHERE factura_id = ?").bind(f.id).first();
    expect(k).toEqual({ estado: "propuesto", monto: 10000, archivo_id: foto });
    expect((await conv()).cuenta.saldo).toBe(10000);
    // Ahora Caja sí ve el comprobante: lo necesita para validar.
    const caja = await persona("agencia", "caja", { con2fa: true });
    const nc = navegadorAgencia();
    await nc.entrar(caja);
    expect((await nc.ir(`/archivos/${foto}`)).status).toBe(200);
    // Una factura de otro cliente no entra por aquí.
    expect((await nav.enviar(`/conversaciones/${cid}/pago`, { factura_id: "fac_ajena", monto: "5", metodo: "yappy" })).status).toBe(422);
  });

  it("enviar devuelve solo el chat, y el interruptor cambia quién contesta", async () => {
    const r = await nav.enviar(`/conversaciones/${cid}/responder`, { texto: "Recibido, gracias." }, CHAT);
    expect(r.status).toBe(200);
    const t = await r.text();
    expect(t).toMatch(/^<section[^>]*id="chat"/);
    expect(t).toContain("Recibido, gracias.");
    expect(t).not.toContain("<html");
    const vacio = await nav.enviar(`/conversaciones/${cid}/responder`, { texto: " " }, CHAT);
    expect(vacio.status).toBe(422);
    expect(await vacio.text()).not.toContain("<");

    const bot = await (await nav.enviar(`/conversaciones/${cid}/devolver`, {}, CHAT)).text();
    expect(bot).toMatch(/aria-pressed="true" disabled>.*Contesta el bot/s);
    const yo = await (await nav.enviar(`/conversaciones/${cid}/tomar`, {}, CHAT)).text();
    expect(yo).toMatch(/aria-pressed="true" disabled[^>]*>(?:(?!<\/button>).)*Contesto yo/s);
  });

  it("respuestas rápidas: se guardan, salen en el chat con el nombre, y no llevan precios", async () => {
    expect((await hacer(ctx(), "respuestas.guardar", { titulo: "Horario", texto: "Hola {nombre}, abrimos de lunes a viernes." })).ok).toBe(true);
    expect((await hacer(ctx(), "respuestas.guardar", { titulo: "horario", texto: "Otra cosa" })).ok).toBe(false);
    expect((await hacer(ctx(), "respuestas.guardar", { titulo: "Precio", texto: "El plan cuesta $35.00" })).ok).toBe(false);
    expect(await (await nav.ir(`/conversaciones/${cid}`)).text()).toContain('data-rapida="Hola Rosa, abrimos de lunes a viernes."');
    expect(await (await nav.ir("/conversaciones/respuestas")).text()).toContain("abrimos de lunes a viernes");
  });

  it("enseñarle la respuesta: crea la ficha, cierra la pregunta y se la manda al cliente", async () => {
    const db = dbDe("agencia");
    const pone = (id: string) => db.prepare("INSERT INTO preguntas_sin_respuesta (id, conversacion_id, pregunta, clave, creado_en, actualizado_en) VALUES (?, ?, ?, ?, 1, 1)").bind(id, cid, `¿Atienden los domingos ${id}?`, id).run();
    await pone("psr_chat1");
    expect(await (await nav.ir(`/conversaciones/${cid}`)).text()).toContain("Enseñarle la respuesta");
    const conPrecio = await nav.enviar(`/conversaciones/${cid}/ensenar`, { pregunta_id: "psr_chat1", respuesta: "Sí, cuesta $20.00 más." });
    expect(conPrecio.status).toBe(422);
    expect((await nav.enviar(`/conversaciones/${cid}/ensenar`, { pregunta_id: "psr_chat1", respuesta: "Los domingos descansamos; el lunes le contestamos.", mandar: "1" })).status).toBe(303);
    const v = await conv();
    expect(v.sin_respuesta).toEqual([]);
    expect(v.mensajes.at(-1)!.texto).toContain("Los domingos descansamos");
    const f = await db.prepare("SELECT f.estado FROM preguntas_sin_respuesta q JOIN fichas f ON f.id = q.ficha_id WHERE q.id = 'psr_chat1'").first<{ estado: string }>();
    expect(f?.estado).toBe("publicada");
    // Por MCP también se enseña, pero queda en borrador hasta que una persona la publique.
    await pone("psr_chat2");
    const m = await hacer(ctxDe("agencia", admin.usuario, "mcp"), "preguntas.ensenar", { id: "psr_chat2", respuesta: "No abrimos los días feriados." });
    expect(datos<{ estado: string }>(m).estado).toBe("borrador");
  });

  it("los mensajes sin leer se cuentan para la pestaña y el aviso", async () => {
    await alOs([{ de, nombre: "Rosa Pérez", texto: "¿Ya lo vieron?", id: `G-${de}` }]);
    const d = (await (await nav.ir("/conversaciones/novedades", { headers: { "x-vivo": "1" } })).json()) as { sin_leer: number; ultima: { id: string; texto: string } };
    expect(d.sin_leer).toBeGreaterThan(0);
    expect(d.ultima).toMatchObject({ id: cid, texto: "¿Ya lo vieron?" });
  });

  it("se instala como aplicación con el nombre de la empresa", async () => {
    const r = await nav.ir("/manifest.webmanifest");
    expect(r.headers.get("content-type")).toContain("manifest+json");
    expect(((await r.json()) as { display: string }).display).toBe("standalone");
  });

  it("Meta: lee la foto con su leyenda y no baja archivos de sitios ajenos", async () => {
    const wa = leerMeta({ entry: [{ changes: [{ value: { messages: [{ from: "50761112222", id: "w1", type: "image", image: { id: "123456", caption: "Mi pago" } }, { from: "50761112222", id: "w2", type: "audio", audio: { id: "998877" } }] } }] }] });
    expect(wa[0]).toMatchObject({ texto: "Mi pago", adjunto: "image", archivo: { media_id: "123456" } });
    expect(wa[1]).toMatchObject({ adjunto: "audio", archivo: { media_id: "998877" } });
    const k = { modo: "real" } as Canal;
    for (const url of ["http://scontent.fbcdn.net/x.jpg", "https://evil.example/fbcdn.net", "https://fbcdn.net.evil.example/x", "https://127.0.0.1/x"]) {
      expect(await traerAdjunto(k, {}, { externo: "1", texto: "", archivo: { url } })).toBeNull();
    }
    expect(claseDe("voice")).toBe("audio");
    // Un HTML o un SVG nunca se sirven como tales: se guardan para bajar.
    expect(tipoSeguro("image/svg+xml")).toBe("application/octet-stream");
    expect(tipoSeguro("audio/ogg; codecs=opus")).toBe("audio/ogg");
  });
});
