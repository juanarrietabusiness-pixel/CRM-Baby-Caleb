import { beforeAll, describe, expect, it, vi } from "vitest";
import { cifrarPush, deB64url, endpointValido, firmaVapid, nuevasLlavesPush } from "../src/nucleo/push";
import { despacharAvisosPush } from "../src/acciones/avisos-equipo";
import { acentoLegible, contraste } from "../src/nucleo/empresa";
import { b64url } from "../src/seguridad/cripto";
import { sentenciaAviso } from "../src/nucleo/avisos";
import { E, ctxDe, dbDe, hacer, instalar, mcp, navegadorPrueba, persona, type Persona } from "./ayuda";

const URL_ = "https://prueba.juancitoads.com";
const css = (E as unknown as { ESTILOS: string }).ESTILOS;
let admin: Persona, vende: Persona;

async function equipoFalso() {
  const par = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const publica = new Uint8Array((await crypto.subtle.exportKey("raw", par.publicKey)) as ArrayBuffer);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const hkdf = async (salt: Uint8Array, m: Uint8Array, info: Uint8Array, n: number) =>
    new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, await crypto.subtle.importKey("raw", m, "HKDF", false, ["deriveBits"]), n * 8));
  const te = new TextEncoder();
  /** Lo que hace el navegador al recibirlo (RFC 8291). */
  const abrir = async (b: Uint8Array) => {
    const sal = b.slice(0, 16), suya = b.slice(21, 21 + b[20]!), cifrado = b.slice(21 + b[20]!);
    const k = await crypto.subtle.importKey("raw", suya, { name: "ECDH", namedCurve: "P-256" }, false, []);
    const comun = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: k } as unknown as SubtleCryptoDeriveKeyAlgorithm, par.privateKey, 256));
    const m = await hkdf(auth, comun, new Uint8Array([...te.encode("WebPush: info\0"), ...publica, ...suya]), 32);
    const llave = await crypto.subtle.importKey("raw", await hkdf(sal, m, te.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["decrypt"]);
    const claro = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: await hkdf(sal, m, te.encode("Content-Encoding: nonce\0"), 12) }, llave, cifrado));
    expect(claro.at(-1)).toBe(2);
    return JSON.parse(new TextDecoder().decode(claro.slice(0, -1))) as Record<string, string>;
  };
  return { p256dh: b64url(publica), auth: b64url(auth), abrir };
}

beforeAll(async () => {
  await instalar("prueba");
  admin = await persona("prueba", "administrador", { con2fa: true });
  vende = await persona("prueba", "vendedor");
});

describe("apariencia", () => {
  it("cada persona escoge la suya, por el panel y por MCP", async () => {
    const nav = navegadorPrueba();
    await nav.entrar(vende);
    expect(await (await nav.ir("/")).text()).toContain('data-tema="oscuro"');
    expect((await nav.enviar("/ajustes/cuenta/apariencia", { tema: "claro" })).status).toBe(303);
    expect(await (await nav.ir("/")).text()).toContain('data-tema="claro"');
    const r = await hacer(ctxDe("prueba", admin.usuario), "llaves.crear", { nombre: "Claude" });
    const llave = (r as { datos: { llave: string } }).datos.llave;
    await mcp(URL_, llave, "tools/call", { name: "cuenta_apariencia", arguments: { tema: "equipo" } });
    const f = await dbDe("prueba").prepare("SELECT id, tema FROM usuarios WHERE id IN (?, ?)").bind(admin.usuario.id, vende.usuario.id).all<{ id: string; tema: string }>();
    expect(Object.fromEntries(f.results.map((x) => [x.id, x.tema]))).toEqual({ [admin.usuario.id]: "equipo", [vende.usuario.id]: "claro" });
  });

  it("en claro y en oscuro las letras se leen, y «como mi equipo» es el mismo claro", () => {
    const bloque = (desde: string) => { const i = css.indexOf(desde); return css.slice(i, css.indexOf("}", i)); };
    const fichas = (t: string) => Object.fromEntries([...t.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1]!, m[2]!]));
    const oscuro = fichas(bloque(":root {")), claro = fichas(bloque(':root[data-tema="claro"]'));
    expect(fichas(bloque(':root[data-tema="equipo"]'))).toEqual(claro);
    for (const [k, v] of Object.entries({ cream: 7, muted: 4.5, ok: 4.5, info: 4.5, warn: 4.5, bad: 4.5, dim: 4.5 })) {
      for (const fondo of ["--bg", "--panel", "--panel2"]) expect(contraste(claro[`--${k}`]!, claro[fondo]!), `claro ${k} sobre ${fondo}`).toBeGreaterThanOrEqual(v);
    }
    expect(contraste(oscuro["--cream"]!, oscuro["--panel"]!)).toBeGreaterThan(7);
    for (const c of ["#1E90FF", "#000080", "#FFFF00", "#777777", "#FFFFFF", "#000000"]) for (const f of ["#0F1E33", "#EEF3FA"]) expect(contraste(acentoLegible(c, f), f), `${c} en ${f}`).toBeGreaterThanOrEqual(4.5);
  });
});

describe("ajustes en secciones cortas", () => {
  it("la portada lleva a cada una, y cada una trae solo lo suyo", async () => {
    const nav = navegadorPrueba();
    await nav.entrar(admin);
    const portada = await (await nav.ir("/ajustes")).text();
    for (const [s, dice] of [["negocio", "Datos de la empresa"], ["marca", "Color principal"], ["menu", "Es como entra todo su equipo"], ["seguridad", "minutos sin uso"], ["aprobaciones", "Cuando lo pide el agente"], ["cierre", "Cerrar hasta"], ["freno", "Poner el freno"], ["ia", "Dirección de MCP"]] as const) {
      expect(portada).toContain(`/ajustes?s=${s}`);
      expect(portada).not.toContain(dice);
      expect(await (await nav.ir(`/ajustes?s=${s}`)).text(), s).toContain(dice);
    }
  });
});

describe("avisos al teléfono", () => {
  it("solo se manda a los servicios de avisos de los navegadores", () => {
    expect(endpointValido("https://fcm.googleapis.com/fcm/send/x")).toBe(true);
    expect(endpointValido("https://web.push.apple.com/x")).toBe(true);
    for (const m of ["http://fcm.googleapis.com/x", "https://ejemplo.com/x", "https://fcm.googleapis.com.ejemplo.com/x", "https://169.254.169.254/", "https://fcm.googleapis.com:8443/x"]) expect(endpointValido(m), m).toBe(false);
  });

  it("el mensaje lo abre solo ese equipo, y la firma es la del negocio", async () => {
    const q = await equipoFalso();
    expect(await q.abrir(await cifrarPush(q, JSON.stringify({ texto: "¿Tiene cita mañana?" })))).toEqual({ texto: "¿Tiene cita mañana?" });
    const ll = await nuevasLlavesPush();
    const f = await firmaVapid("https://fcm.googleapis.com/fcm/send/x", ll, URL_, Date.now());
    const [, t, k] = /^vapid t=([^,]+), k=(.+)$/.exec(f)!;
    const [a, b, firma] = t!.split(".");
    const pub = await crypto.subtle.importKey("raw", deB64url(k!), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, deB64url(firma!), new TextEncoder().encode(`${a}.${b}`))).toBe(true);
    expect(JSON.parse(new TextDecoder().decode(deB64url(b!)))).toMatchObject({ aud: "https://fcm.googleapis.com", sub: URL_ });
  });

  it("le suena a quien toca, una sola vez; el equipo que ya no existe se olvida", async () => {
    const db = dbDe("prueba");
    const deAdmin = await equipoFalso(), deVende = await equipoFalso();
    const nav = navegadorPrueba();
    await nav.entrar(vende);
    expect(((await (await nav.ir("/avisos/llave")).json()) as { publica: string }).publica.length).toBeGreaterThan(80);
    expect((await nav.enviar("/avisos/equipo", { endpoint: "https://fcm.googleapis.com/fcm/send/vende", p256dh: deVende.p256dh, auth: deVende.auth })).status).toBe(200);
    expect((await nav.enviar("/avisos/equipo", { endpoint: "https://ejemplo.com/x", p256dh: deVende.p256dh, auth: deVende.auth })).status).toBe(422);
    expect((await hacer(ctxDe("prueba", admin.usuario), "avisos.encender_equipo", { endpoint: "https://web.push.apple.com/admin", p256dh: deAdmin.p256dh, auth: deAdmin.auth })).ok).toBe(true);
    await db.prepare("UPDATE avisos SET push = 'enviado'").run();

    const salidas: { a: string; cuerpo: Uint8Array }[] = [];
    let estado = 201;
    const espia = vi.spyOn(globalThis, "fetch").mockImplementation(async (u, o) => { salidas.push({ a: String(u), cuerpo: o!.body as Uint8Array }); return new Response(null, { status: estado }); });
    try {
      const ctx = { ...ctxDe("prueba", admin.usuario), ahora: Date.now() };
      await sentenciaAviso(ctx, { para: ["gerencia", "administrador"], tipo: "por_confirmar", texto: "Por confirmar: algo", enlace: "/ajustes/por-confirmar" }).run();
      const n = await Promise.all([despacharAvisosPush(ctx), despacharAvisosPush(ctx)]);
      expect(n.reduce((a, b) => a + b, 0)).toBe(1);
      expect(salidas.map((s) => s.a)).toEqual(["https://web.push.apple.com/admin"]);
      expect(await deAdmin.abrir(salidas[0]!.cuerpo)).toMatchObject({ titulo: "Espera su aprobación", url: "/ajustes/por-confirmar" });

      // Una conversación con dueño: solo a esa persona, y se puede contestar desde el aviso.
      await db.prepare("INSERT INTO canales (id, tipo, nombre, secreto, creado_en, actualizado_en) VALUES ('can_push', 'prueba', 'Prueba', 'secreto-de-prueba', 1, 1)").run();
      await db.prepare("INSERT INTO conversaciones (id, canal_id, externo, asignada_a, atiende, creado_en, actualizado_en) VALUES ('cnv_push', 'can_push', 'x', ?, 'persona', 1, 1)").bind(vende.usuario.id).run();
      await sentenciaAviso(ctx, { para: ["vendedor", "administrador"], tipo: "conversacion", texto: "Ana volvió a escribir", enlace: "/conversaciones/cnv_push", entidad: "conversacion", entidadId: "cnv_push" }).run();
      salidas.length = 0;
      await despacharAvisosPush(ctx);
      expect(salidas.map((s) => s.a)).toEqual(["https://fcm.googleapis.com/fcm/send/vende"]);
      expect(await deVende.abrir(salidas[0]!.cuerpo)).toMatchObject({ conv: "cnv_push", marca: "conv-cnv_push" });

      estado = 410;
      expect((await hacer(ctxDe("prueba", vende.usuario), "avisos.probar", {})).ok).toBe(false);
    } finally { espia.mockRestore(); }
    expect(((await hacer(ctxDe("prueba", vende.usuario), "avisos.equipos", {})) as { datos: { filas: unknown[] } }).datos.filas).toEqual([]);
    // Nadie apaga el equipo de otra persona.
    await hacer(ctxDe("prueba", vende.usuario), "avisos.quitar_equipo", { endpoint: "https://web.push.apple.com/admin" });
    expect(((await hacer(ctxDe("prueba", admin.usuario), "avisos.equipos", {})) as { datos: { filas: unknown[] } }).datos.filas).toHaveLength(1);
    // Lo que no salió desde el aviso vuelve al redactor.
    expect(await (await nav.ir("/conversaciones/cnv_push?borrador=Ya%20le%20averiguo")).text()).toContain("Ya le averiguo</textarea>");
  });
});
