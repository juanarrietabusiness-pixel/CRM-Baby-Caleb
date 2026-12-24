import { SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { E, ctxDe, dbDe, hacer, instalar, navegadorAgencia, persona, type Persona } from "./ayuda";
import type { Resultado } from "../src/acciones/ejecutar";
import { datoVivoEn } from "../src/bot/conocimiento";
import { revisarRespuesta } from "../src/bot/revisor";
import { leerMeta } from "../src/canales/conectores";
import { firmarEnlace, leerEnlace } from "../src/seguridad/enlaces";

const AG = "https://agencia.juancitoads.com";

function datos<T = Record<string, unknown>>(r: Resultado): T {
  if (!r.ok) throw new Error(`falló: ${r.mensaje}`);
  if ("porConfirmar" in r) throw new Error(`quedó por confirmar: ${r.porConfirmar.resumen}`);
  return r.datos as T;
}

async function firmar(cuerpo: string, secreto: string): Promise<string> {
  const llave = await crypto.subtle.importKey("raw", new TextEncoder().encode(secreto), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", llave, new TextEncoder().encode(cuerpo)));
  return `sha256=${[...mac].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}

describe("la guardia y el conocimiento, sin base de datos", () => {
  it("el conocimiento rechaza precios y existencias: esos viven en las tablas", () => {
    expect(datoVivoEn("El plan mensual cuesta $450")).not.toBeNull();
    expect(datoVivoEn("Quedan 3 unidades en bodega")).not.toBeNull();
    expect(datoVivoEn("Atendemos de lunes a viernes, de 8 a 5.")).toBeNull();
  });

  it("la guardia frena confirmar pagos, prometer fechas, montos inventados y el tuteo", () => {
    const base = { montosPermitidos: new Set([45000, 48150]), trato: "usted" as const, prohibidas: ["garantizado"] };
    expect(revisarRespuesta("Ya recibimos su pago, gracias.", base).ok).toBe(false);
    expect(revisarRespuesta("Le llega mañana sin falta.", base).ok).toBe(false);
    expect(revisarRespuesta("Le hago un descuento del 10 %.", base).ok).toBe(false);
    expect(revisarRespuesta("El plan cuesta $399.00.", base).ok).toBe(false);
    expect(revisarRespuesta("¿Qué necesitas? Dime y te ayudo.", base).ok).toBe(false);
    expect(revisarRespuesta("Resultado garantizado.", base).ok).toBe(false);
    expect(revisarRespuesta("El plan cuesta $450.00 ($481.50 con ITBMS).", base).ok).toBe(true);
  });

  it("entiende los webhooks de Meta: WhatsApp, Messenger y el eco de la página", () => {
    const wa = leerMeta({ entry: [{ changes: [{ value: { contacts: [{ wa_id: "50761234567", profile: { name: "Ana" } }], messages: [{ from: "50761234567", id: "wamid.1", type: "text", text: { body: "Hola" } }] } }] }] });
    expect(wa).toEqual([{ externo: "50761234567", nombre: "Ana", texto: "Hola", externo_id: "wamid.1" }]);
    const fb = leerMeta({ entry: [{ messaging: [{ sender: { id: "PAGINA" }, recipient: { id: "USUARIO" }, message: { mid: "m.2", text: "Ya le escribo", is_echo: true } }] }] });
    expect(fb[0]).toMatchObject({ externo: "USUARIO", desdeLaEmpresa: true });
  });

  it("el enlace de un documento está firmado por empresa: no sirve en otra ni alterado", async () => {
    const t = await firmarEnlace(E.OS_MASTER_KEY, "agencia", "ven", "ven_123");
    expect(await leerEnlace(E.OS_MASTER_KEY, "agencia", t)).toEqual({ tipo: "ven", id: "ven_123" });
    expect(await leerEnlace(E.OS_MASTER_KEY, "prueba", t)).toBeNull();
    expect(await leerEnlace(E.OS_MASTER_KEY, "agencia", t.replace("ven_123", "ven_124"))).toBeNull();
  });
});

describe("el bot de punta a punta (cerebro simulado)", () => {
  let admin: Persona;
  let ana: Persona;
  let beto: Persona;
  let articulo: string;
  const g = () => ctxDe("agencia", admin.usuario);
  const simular = async (de: string, texto: string, nombre?: string) =>
    datos<{ conversacion_id: string; respondio?: string; paso_a_persona?: string; calla?: string; duplicado?: boolean }>(await hacer(g(), "canales.simular_mensaje", { de, texto, ...(nombre ? { nombre } : {}) }));

  beforeAll(async () => {
    await instalar("agencia");
    admin = await persona("agencia", "administrador");
    ana = await persona("agencia", "vendedor");
    beto = await persona("agencia", "vendedor");
    await dbDe("agencia").prepare("UPDATE usuarios SET nombre = ? WHERE id = ?").bind("Ana", ana.usuario.id).run();
    await dbDe("agencia").prepare("UPDATE usuarios SET nombre = ? WHERE id = ?").bind("Beto", beto.usuario.id).run();
    // Montos de PRUEBA, no del negocio.
    articulo = datos<{ id: string }>(await hacer(g(), "articulos.crear", { nombre: "Plan mensual de redes", tipo: "servicio", precio: 450, impuesto: "itbms7" })).id;
  });

  it("una ficha con un monto se rechaza; sin montos se publica y el bot la usa", async () => {
    const mala = await hacer(g(), "conocimiento.crear", { tipo: "servicio", titulo: "Plan mensual de redes", contenido: "Incluye 12 publicaciones y cuesta $450 al mes." });
    expect(mala.ok).toBe(false);
    datos(
      await hacer(g(), "conocimiento.crear", {
        tipo: "servicio",
        titulo: "Plan mensual de redes",
        contenido: "El plan mensual de redes incluye 12 publicaciones, historias semanales y un informe a fin de mes.",
        palabras: "redes sociales, community manager, instagram",
        articulo_id: articulo,
        publicar: true,
      }),
    );
    const r = await simular("50760000001", "¿Qué incluye el plan mensual de redes?", "Carla");
    expect(r.respondio).toContain("12 publicaciones");
    expect(r.paso_a_persona).toBeUndefined();
  });

  it("el precio sale de la tabla, con su ITBMS, y la guardia lo deja pasar", async () => {
    const r = await simular("50760000002", "¿Cuánto cuesta el plan mensual de redes?");
    expect(r.respondio).toContain("$450.00");
    expect(r.respondio).toContain("$481.50");
    // Si cambia el precio en el catálogo, el bot dice el nuevo sin tocar la ficha.
    datos(await hacer(g(), "articulos.actualizar", { id: articulo, precio: 500 }));
    const r2 = await simular("50760000003", "¿Cuánto cuesta el plan mensual de redes?");
    expect(r2.respondio).toContain("$500.00");
    expect(r2.respondio).not.toContain("$450.00");
  });

  it("lo que no sabe: pasa a la vendedora con menos carga, avisa y queda en Preguntas sin respuesta", async () => {
    // Beto ya atiende una conversación: le toca a Ana.
    const previa = await simular("50760000004", "Hola", "Cliente previo");
    await dbDe("agencia").prepare("UPDATE conversaciones SET atiende = 'persona', asignada_a = ? WHERE id = ?").bind(beto.usuario.id, previa.conversacion_id).run();
    const r = await simular("50760000005", "¿Trabajan con empresas de Colombia?", "Diego");
    expect(r.paso_a_persona).toBe("Ana");
    const db = dbDe("agencia");
    const conv = await db.prepare("SELECT atiende, asignada_a FROM conversaciones WHERE id = ?").bind(r.conversacion_id).first<{ atiende: string; asignada_a: string }>();
    expect(conv).toEqual({ atiende: "persona", asignada_a: ana.usuario.id });
    const aviso = await db.prepare("SELECT texto FROM avisos WHERE entidad = 'conversacion' AND entidad_id = ?").bind(r.conversacion_id).first<{ texto: string }>();
    expect(aviso?.texto).toContain("Ana");
    await simular("50760000006", "¿trabajan con empresas de colombia?");
    const q = await db.prepare("SELECT veces FROM preguntas_sin_respuesta WHERE estado = 'pendiente' AND pregunta LIKE '%Colombia%'").first<{ veces: number }>();
    expect(q?.veces).toBe(2);
    // Mientras la atiende una persona, el bot calla.
    const otra = await simular("50760000005", "¿Hola? ¿Alguien?");
    expect(otra.calla).toBe("La atiende una persona.");
  });

  it("si el cliente quiere contratar y pasa a una persona, se abre una oportunidad", async () => {
    const r = await simular("50760000007", "Quiero contratar, ¿puedo hablar con una persona?", "Elena");
    expect(r.paso_a_persona).toBeTruthy();
    const o = await dbDe("agencia").prepare("SELECT etapa, origen FROM oportunidades WHERE conversacion_id = ?").bind(r.conversacion_id).first<{ etapa: string; origen: string }>();
    expect(o).toEqual({ etapa: "nueva", origen: "bot" });
    // En el hilo, la pregunta va antes que la respuesta, y la nota de traspaso al final.
    const v = datos<{ mensajes: { autor: string }[] }>(await hacer(g(), "conversaciones.ver", { id: r.conversacion_id }));
    expect(v.mensajes.map((m) => m.autor)).toEqual(["cliente", "bot", "sistema"]);
  });

  it("una regla «nunca decir» frena la respuesta aunque esté en una ficha", async () => {
    datos(await hacer(g(), "reglas.guardar", { tipo: "nunca_decir", texto: "garantizado" }));
    datos(await hacer(g(), "conocimiento.crear", { tipo: "politica", titulo: "Resultados de las campañas", contenido: "El crecimiento de seguidores está garantizado desde el primer mes de campañas.", palabras: "resultados, seguidores, crecimiento", publicar: true }));
    const r = await simular("50760000008", "¿Qué resultados de seguidores tienen las campañas?");
    expect(r.respondio).not.toContain("garantizado");
    expect(r.paso_a_persona).toBeTruthy();
    const freno = await dbDe("agencia").prepare("SELECT motivo FROM bitacora WHERE accion = 'guardia_freno' AND entidad_id = ?").bind(r.conversacion_id).first<{ motivo: string }>();
    expect(freno?.motivo).toContain("garantizado");
  });

  it("el banco de pruebas dice qué pasa y qué falla", async () => {
    datos(await hacer(g(), "banco.guardar", { pregunta: "¿Qué incluye el plan mensual de redes?", debe_contener: "publicaciones" }));
    datos(await hacer(g(), "banco.guardar", { pregunta: "Quiero hablar con una persona", debe_pasar: true }));
    datos(await hacer(g(), "banco.guardar", { pregunta: "¿Qué incluye el plan mensual de redes?", debe_contener: "drones" }));
    const r = datos<{ total: number; pasaron: number }>(await hacer(g(), "banco.correr", {}));
    expect(r).toMatchObject({ total: 3, pasaron: 2 });
  });

  it("la persona que responde desde el panel toma la conversación y el bot calla", async () => {
    const r = await simular("50760000009", "Hola", "Fabio");
    const ctxAna = ctxDe("agencia", ana.usuario);
    datos(await hacer(ctxAna, "conversaciones.responder", { id: r.conversacion_id, texto: "Hola Fabio, soy Ana. ¿En qué le ayudo?" }));
    const c = await dbDe("agencia").prepare("SELECT atiende, asignada_a, bot_callado_hasta FROM conversaciones WHERE id = ?").bind(r.conversacion_id).first<{ atiende: string; asignada_a: string; bot_callado_hasta: number }>();
    expect(c?.atiende).toBe("persona");
    expect(c?.asignada_a).toBe(ana.usuario.id);
    expect(c!.bot_callado_hasta).toBeGreaterThan(Date.now());
    // Beto (otra vendedora) no la puede leer.
    const ajena = await hacer(ctxDe("agencia", beto.usuario), "conversaciones.ver", { id: r.conversacion_id });
    expect(ajena.ok).toBe(false);
    // Devuelta al bot, vuelve a contestar.
    datos(await hacer(ctxAna, "conversaciones.devolver_al_bot", { id: r.conversacion_id }));
    const otra = await simular("50760000009", "¿Qué incluye el plan mensual de redes?");
    expect(otra.respondio).toContain("publicaciones");
  });

  it("manda la cotización por el chat con un enlace firmado que abre sin sesión", async () => {
    const r = await simular("50760000010", "Hola", "Gina");
    const conv = await dbDe("agencia").prepare("SELECT contacto_id FROM conversaciones WHERE id = ?").bind(r.conversacion_id).first<{ contacto_id: string }>();
    const v = datos<{ id: string }>(await hacer(g(), "ventas.crear", { contacto_id: conv!.contacto_id, lineas: [{ articulo_id: articulo }] }));
    const env = datos<{ enlace: string; envio: string }>(await hacer({ ...g(), origen: AG }, "conversaciones.enviar_documento", { id: r.conversacion_id, venta_id: v.id }));
    expect(env.envio).toBe("simulado");
    expect(env.enlace).toMatch(/^https:\/\/agencia\.juancitoads\.com\/doc\/agencia\//);
    const doc = await SELF.fetch(env.enlace);
    expect(doc.status).toBe(200);
    const t = await doc.text();
    expect(t).toContain("COTIZACIÓN");
    expect(t).not.toContain("/ajustes");
    const estado = await dbDe("agencia").prepare("SELECT estado FROM ventas WHERE id = ?").bind(v.id).first<{ estado: string }>();
    expect(estado?.estado).toBe("enviada");
    expect((await SELF.fetch(`${env.enlace.slice(0, -1)}${env.enlace.endsWith("x") ? "y" : "x"}`)).status).toBe(404);
    // Otro cliente no recibe una cotización ajena.
    const otro = await simular("50760000011", "Hola", "Hugo");
    expect((await hacer({ ...g(), origen: AG }, "conversaciones.enviar_documento", { id: otro.conversacion_id, venta_id: v.id })).ok).toBe(false);
  });

  it("por MCP, responder a un cliente queda por confirmar", async () => {
    const r = await simular("50760000012", "Hola", "Iris");
    const res = await hacer(ctxDe("agencia", admin.usuario, "mcp"), "conversaciones.responder", { id: r.conversacion_id, texto: "Hola" });
    expect(res.ok && "porConfirmar" in res).toBe(true);
  });
});

describe("los webhooks de los canales", () => {
  let admin: Persona;
  beforeAll(async () => {
    await instalar("agencia");
    admin = await persona("agencia", "administrador");
  });

  async function canal(tipo: string): Promise<{ id: string; webhook: string; token: string }> {
    const ctx = { ...ctxDe("agencia", admin.usuario), origen: AG };
    const { id } = datos<{ id: string }>(await hacer(ctx, "canales.crear", { tipo }));
    const l = datos<{ canales: { id: string; webhook: string; token_verificacion: string }[] }>(await hacer(ctx, "canales.listar", {}));
    const k = l.canales.find((x) => x.id === id)!;
    return { id, webhook: k.webhook, token: k.token_verificacion };
  }

  it("Meta verifica el webhook con el token; con otro token, no", async () => {
    const k = await canal("whatsapp_api");
    const ok = await SELF.fetch(`${k.webhook}?hub.mode=subscribe&hub.verify_token=${k.token}&hub.challenge=12345`);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("12345");
    expect((await SELF.fetch(`${k.webhook}?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=1`)).status).toBe(403);
    expect((await SELF.fetch(`${AG}/w/agencia/no-existe-este-secreto-xx?hub.mode=subscribe`)).status).toBe(404);
  });

  it("un mensaje de WhatsApp entra, el bot contesta (simulado) y no se duplica si Meta lo reenvía", async () => {
    const k = await canal("whatsapp_api");
    const cuerpo = JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: "50769990000", profile: { name: "Julia" } }], messages: [{ from: "50769990000", id: "wamid.unico", type: "text", text: { body: "Hola" } }] } }] }] });
    for (let i = 0; i < 2; i++) expect((await SELF.fetch(k.webhook, { method: "POST", body: cuerpo, headers: { "content-type": "application/json" } })).status).toBe(200);
    const db = dbDe("agencia");
    const conv = await db.prepare("SELECT id, contacto_id FROM conversaciones WHERE canal_id = ? AND externo = '50769990000'").bind(k.id).first<{ id: string; contacto_id: string }>();
    const n = await db.prepare("SELECT autor, envio FROM mensajes WHERE conversacion_id = ? ORDER BY creado_en").bind(conv!.id).all<{ autor: string; envio: string }>();
    expect(n.results).toEqual([{ autor: "cliente", envio: "recibido" }, { autor: "bot", envio: "simulado" }]);
    const c = await db.prepare("SELECT nombre, celular, origen FROM contactos WHERE id = ?").bind(conv!.contacto_id).first<{ nombre: string; celular: string; origen: string }>();
    expect(c).toMatchObject({ nombre: "Julia", origen: "whatsapp_api" });
  });

  it("si la empresa escribe desde la app (eco), el bot calla en esa conversación", async () => {
    const k = await canal("facebook");
    const eco = JSON.stringify({ entry: [{ messaging: [{ sender: { id: "PAG" }, recipient: { id: "USR1" }, message: { mid: "m.eco1", text: "Hola, le atiendo yo", is_echo: true } }] }] });
    await SELF.fetch(k.webhook, { method: "POST", body: eco, headers: { "content-type": "application/json" } });
    const msj = JSON.stringify({ entry: [{ messaging: [{ sender: { id: "USR1" }, recipient: { id: "PAG" }, message: { mid: "m.cli1", text: "Gracias" } }] }] });
    await SELF.fetch(k.webhook, { method: "POST", body: msj, headers: { "content-type": "application/json" } });
    const db = dbDe("agencia");
    const conv = await db.prepare("SELECT id FROM conversaciones WHERE canal_id = ? AND externo = 'USR1'").bind(k.id).first<{ id: string }>();
    const autores = (await db.prepare("SELECT autor FROM mensajes WHERE conversacion_id = ? ORDER BY creado_en").bind(conv!.id).all<{ autor: string }>()).results.map((x) => x.autor);
    expect(autores).toEqual(["persona", "cliente"]);
  });

  it("en modo real con app secret, un cuerpo sin firma de Meta se rechaza", async () => {
    const k = await canal("instagram");
    const ctx = ctxDe("agencia", admin.usuario);
    datos(await hacer(ctx, "canales.configurar", { id: k.id, modo: "real", campos: { ig_id: "1784", token: "token-de-prueba", app_secret: "secreto-de-app" } }));
    datos(await hacer(ctx, "canales.bot", { id: k.id, encendido: false })); // que no intente contestar a internet
    const cuerpo = JSON.stringify({ entry: [{ messaging: [{ sender: { id: "IG1" }, recipient: { id: "YO" }, message: { mid: "m.ig1", text: "Hola" } }] }] });
    expect((await SELF.fetch(k.webhook, { method: "POST", body: cuerpo, headers: { "content-type": "application/json" } })).status).toBe(401);
    expect((await SELF.fetch(k.webhook, { method: "POST", body: cuerpo, headers: { "content-type": "application/json", "x-hub-signature-256": await firmar(cuerpo, "otro") } })).status).toBe(401);
    expect((await SELF.fetch(k.webhook, { method: "POST", body: cuerpo, headers: { "content-type": "application/json", "x-hub-signature-256": await firmar(cuerpo, "secreto-de-app") } })).status).toBe(200);
    // Las credenciales nunca vuelven en claro.
    const l = datos<{ canales: { id: string; campos: { id: string; puesto: boolean; valor?: string }[] }[] }>(await hacer(ctx, "canales.listar", {}));
    const campos = l.canales.find((x) => x.id === k.id)!.campos;
    expect(campos.find((c) => c.id === "token")).toMatchObject({ puesto: true, valor: undefined });
    expect(JSON.stringify(l)).not.toContain("secreto-de-app");
  });

  it("Telegram del equipo: /start CÓDIGO vincula a la persona para recibir avisos", async () => {
    const k = await canal("telegram");
    const vend = await persona("agencia", "vendedor");
    const { codigo } = datos<{ codigo: string }>(await hacer(ctxDe("agencia", vend.usuario), "telegram.codigo", {}));
    const r = await SELF.fetch(k.webhook, { method: "POST", body: JSON.stringify({ message: { chat: { id: 777 }, text: `/start ${codigo}`, from: { first_name: "V" } } }), headers: { "content-type": "application/json" } });
    expect(r.status).toBe(200);
    const u = await dbDe("agencia").prepare("SELECT telegram_chat_id, telegram_codigo FROM usuarios WHERE id = ?").bind(vend.usuario.id).first<{ telegram_chat_id: string; telegram_codigo: string | null }>();
    expect(u).toEqual({ telegram_chat_id: "777", telegram_codigo: null });
  });
});

describe("las pantallas del CRM y del conocimiento", () => {
  it("responden en el teléfono y en la computadora", async () => {
    await instalar("agencia");
    const a = await persona("agencia", "administrador", { con2fa: true });
    const nav = navegadorAgencia();
    await nav.entrar(a);
    const p = await nav.enviar("/conversaciones/probar", { pregunta: "Hola", modo: "simular" });
    expect(p.status).toBe(200);
    const cid = /href="\/conversaciones\/(cnv[^"]+)"/.exec(await p.text())?.[1];
    expect(cid).toBeTruthy();
    for (const ruta of ["/conversaciones", "/conversaciones?vista=mias", "/conversaciones?vista=sin_asignar", `/conversaciones/${cid}`, "/conversaciones/probar", "/oportunidades", "/oportunidades?etapa=ganada", "/conocimiento", "/conocimiento/nueva", "/conocimiento/preguntas", "/conocimiento/reglas", "/conocimiento/banco", "/conocimiento/revision", "/ajustes/conexiones", "/ajustes?app=crm"]) {
      const r = await nav.ir(ruta);
      expect(r.status, ruta).toBe(200);
      const t = await r.text();
      expect(t, ruta).toContain('name="viewport"');
      expect(t, ruta).not.toMatch(/100vh|min-width:\s*\d+px/);
    }
    // Responder desde el panel.
    const resp = await nav.enviar(`/conversaciones/${cid}/responder`, { texto: "Hola, le atiende una persona." });
    expect(resp.status).toBe(303);
    expect(await (await nav.ir(`/conversaciones/${cid}`)).text()).toContain("Hola, le atiende una persona.");
    // Crear un canal y una ficha desde las pantallas.
    expect((await nav.enviar("/ajustes/conexiones/nuevo", { tipo: "whatsapp_qr" })).status).toBe(303);
    expect(await (await nav.ir("/ajustes/conexiones")).text()).toContain("Escanear el QR");
    const f = await nav.enviar("/conocimiento/nueva", { tipo: "empresa", titulo: "Quiénes somos", contenido: "Somos una agencia de marketing en Panamá.", palabras: "agencia, quienes son", publicar: "1" });
    expect(f.status).toBe(303);
    const mala = await nav.enviar("/conocimiento/nueva", { tipo: "servicio", titulo: "Precio", contenido: "Cuesta B/. 300 al mes." });
    expect(mala.status).toBe(422);
  });

  it("una vendedora no entra a Conexiones ni al conocimiento para editar", async () => {
    await instalar("agencia");
    const v = await persona("agencia", "vendedor");
    const nav = navegadorAgencia();
    await nav.entrar(v);
    expect((await nav.ir("/ajustes/conexiones")).status).toBe(403);
    expect((await nav.ir("/conversaciones")).status).toBe(200);
    expect((await nav.ir("/conocimiento/nueva")).status).toBe(302);
  });
});
