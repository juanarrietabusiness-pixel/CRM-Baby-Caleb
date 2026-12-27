import { afterEach, describe, expect, it, vi } from "vitest";
import { ctxDe, dbDe, hacer, instalar, navegadorPrueba, persona, unico, type Persona } from "./ayuda";
import type { Resultado } from "../src/acciones/ejecutar";
import { codigoTotp } from "../src/seguridad/totp";
import { limpiarFichas, leerWeb, textoDeHtml } from "../src/bot/aprender";
import { RUBROS, preguntasDe } from "../src/bot/entrevista";
import { datoVivoEn } from "../src/bot/conocimiento";
import { leerEmpresa } from "../src/nucleo/empresa";

function datos<T = Record<string, unknown>>(r: Resultado): T {
  if (!r.ok) throw new Error(`falló: ${r.mensaje} ${JSON.stringify(r.campos ?? "")}`);
  if ("porConfirmar" in r) throw new Error("quedó por confirmar");
  return r.datos as T;
}
const db = () => dbDe("prueba");
const corre = (p: Persona, id: string, args: unknown) => hacer(ctxDe("prueba", p.usuario), id, args);
const admin = async () => { await instalar("prueba"); return persona("prueba", "administrador", { con2fa: true }); };
const codigosEn = (t: string) => [...(/id="codigos-respaldo"[^>]*>([^<]*)</.exec(t)?.[1] ?? "").matchAll(/\b[a-z2-9]{5}-[a-z2-9]{5}\b/g)].map((m) => m[0]);

afterEach(() => vi.unstubAllGlobals());

describe("entrar sin sustos", () => {
  it("activar la verificación da ocho códigos de respaldo, y cada uno abre una sola vez", async () => {
    await instalar("prueba");
    const g = await persona("prueba", "gerencia");
    const nav = navegadorPrueba();
    await nav.enviar("/ingresar", { correo: g.usuario.correo, clave: g.clave });
    const pag = await (await nav.ir("/ingresar/activar-2fa")).text();
    expect(pag).toMatch(/href="otpauth:\/\/totp\/[^"]+"[^>]*>[\s\S]*?Abrir en mi app/);
    const secreto = /secret=([A-Z2-7]+)/.exec(pag)![1]!;
    const fin = await nav.enviar("/ingresar/activar-2fa", { codigo: await codigoTotp(secreto) });
    expect(fin.headers.get("cache-control")).toContain("no-store");
    const codigos = [...new Set(codigosEn(await fin.text()))];
    expect(codigos).toHaveLength(8);
    // En la base no queda ninguno escrito.
    const guardado = JSON.stringify((await db().prepare("SELECT * FROM codigos_respaldo WHERE usuario_id = ?").bind(g.usuario.id).all()).results);
    for (const c of codigos) expect(guardado).not.toContain(c);

    const entrar = async (respaldo: string) => {
      const otro = navegadorPrueba();
      await otro.enviar("/ingresar", { correo: g.usuario.correo, clave: g.clave });
      return { otro, r: await otro.enviar("/ingresar/2fa", { respaldo }) };
    };
    const uno = await entrar(codigos[0]!.toUpperCase());
    expect(uno.r.status).toBe(303);
    expect((await uno.otro.ir("/")).status).toBe(200);
    expect((await entrar(codigos[0]!)).r.status).toBe(401);
    expect((await entrar("aaaaa-aaaaa")).r.status).toBe(401);
    // Hacer nuevos apaga los viejos.
    const t = await (await uno.otro.enviar("/ajustes/cuenta/codigos", {})).text();
    expect(codigosEn(t)).toHaveLength(8);
    expect((await entrar(codigos[1]!)).r.status).toBe(401);
  });

  it("los códigos de una persona no le sirven a otra", async () => {
    const [a, b] = [await admin(), await admin()];
    const { codigos } = datos<{ codigos: string[] }>(await corre(a, "cuenta.codigos_respaldo", {}));
    const nav = navegadorPrueba();
    await nav.enviar("/ingresar", { correo: b.usuario.correo, clave: b.clave });
    expect((await nav.enviar("/ingresar/2fa", { respaldo: codigos[0]! })).status).toBe(401);
  });

  it("un administrador restablece el acceso; la persona pone su contraseña antes de ver nada", async () => {
    const a = await admin();
    const g = await persona("prueba", "gerencia", { con2fa: true });
    const suya = navegadorPrueba();
    await suya.entrar(g);
    const nav = navegadorPrueba();
    await nav.entrar(a);
    const r = await nav.enviar(`/ajustes/usuarios/${g.usuario.id}/restablecer`, { dosfa: "1" });
    const temporal = /id="clave-temporal">([^<]+)</.exec(await r.text())![1]!;
    expect((await suya.ir("/")).status).toBe(302);
    expect((await suya.enviar("/ingresar", { correo: g.usuario.correo, clave: g.clave })).status).toBe(401);

    const v = await persona("prueba", "vendedor");
    const t2 = datos<{ clave_temporal: string }>(await corre(a, "usuarios.restablecer", { id: v.usuario.id })).clave_temporal;
    const nv = navegadorPrueba();
    await nv.enviar("/ingresar", { correo: v.usuario.correo, clave: t2 });
    expect((await nv.ir("/contactos")).headers.get("location")).toBe("/ajustes/cuenta/clave-nueva");
    expect((await nv.enviar("/ajustes/cuenta/clave-nueva", { nueva: t2 })).status).toBe(422);
    expect((await nv.enviar("/ajustes/cuenta/clave-nueva", { nueva: "corta" })).status).toBe(422);
    expect((await nv.enviar("/ajustes/cuenta/clave-nueva", { nueva: "una-clave-propia-22" })).status).toBe(303);
    expect((await nv.ir("/contactos")).status).toBe(200);
    // Con la suya puesta, esa puerta (que no pide la actual) queda cerrada.
    expect((await corre(v, "cuenta.clave_nueva", { nueva: "otra-clave-propia-33" })).ok).toBe(false);
    expect(temporal.length).toBeGreaterThan(10);
  });

  it("nadie más que un administrador restablece, ni se hace por MCP", async () => {
    const [a, g, v] = [await admin(), await persona("prueba", "gerencia"), await persona("prueba", "vendedor")];
    expect((await corre(g, "usuarios.restablecer", { id: v.usuario.id })).ok).toBe(false);
    expect((await hacer(ctxDe("prueba", a.usuario, "mcp"), "usuarios.restablecer", { id: v.usuario.id })).ok).toBe(false);
    expect((await corre(a, "usuarios.restablecer", { id: a.usuario.id })).ok).toBe(false);
  });
});

describe("la configuración inicial en una pantalla", () => {
  it("deja el negocio, cómo le pagan, el impuesto, la moneda y el número de factura", async () => {
    const a = await admin();
    const nav = navegadorPrueba();
    await nav.entrar(a);
    const pag = await (await nav.ir("/asistente")).text();
    for (const x of ["¿Qué vende?", "¿Cómo le pagan?", "¿Lo que vende lleva ITBMS?", "¿En qué número sigue"]) expect(pag).toContain(x);
    const base = { nombre: "Taller Sol", modo: "ambos", ruc: "8-1-1", dv: "2", telefono: "", datos_pago: "Yappy 6000-0000", impuesto: "exento", moneda: "PAB" };
    const mal = await nav.enviar("/asistente", { ...base, siguiente: "abc" });
    expect(mal.status).toBe(422);
    expect(await mal.text()).toContain("Yappy 6000-0000");
    expect((await nav.enviar("/asistente", { ...base, siguiente: "1200" })).headers.get("location")).toBe("/");
    const e = await leerEmpresa(db());
    expect(e.moneda).toBe("PAB");
    expect(e.ajustes.asistente).toEqual({ terminado: true });
    expect((e.ajustes.facturacion as { impuesto: string }).impuesto).toBe("exento");

    // Lo que se crea sin decir el impuesto sale exento, también lo escrito a mano.
    const art = datos<{ id: string }>(await corre(a, "articulos.crear", { nombre: unico("Pulida "), tipo: "servicio", precio: 50 }));
    expect((await db().prepare("SELECT impuesto FROM articulos WHERE id = ?").bind(art.id).first<{ impuesto: string }>())!.impuesto).toBe("exento");
    const con = datos<{ id: string }>(await corre(a, "contactos.crear", { nombre: "Rosa Moneda", es_cliente: true, nombre_confirmado: true }));
    const f = datos<{ id: string; numero: string; itbms: number }>(await corre(a, "facturas.rapida", { contacto_id: con.id, lineas: [{ descripcion: "Trabajo", precio: 80 }], enviar: false }));
    expect(f.numero).toMatch(/1200$/);
    expect(f.itbms).toBe(0);
    const doc = await (await nav.ir(`/facturas/${f.id}/imprimir`)).text();
    expect(doc).toContain("B/.");

    // Ya se emitió una: el número no se vuelve a tocar.
    const otra = await corre(a, "facturacion.numeracion", { serie: "factura", siguiente: 5 });
    expect(otra.ok).toBe(false);
    await corre(a, "facturacion.ajustes", { impuesto: "itbms7" });
    await corre(a, "empresa.actualizar", { moneda: "USD" });
  });

  it("por MCP, cambiar la numeración espera a una persona", async () => {
    const a = await admin();
    const r = await hacer(ctxDe("prueba", a.usuario, "mcp"), "facturacion.numeracion", { serie: "nota_credito", siguiente: 40 });
    expect(r.ok && "porConfirmar" in r).toBe(true);
  });
});

describe("traer las listas que ya existen", () => {
  type L = { entran: number; total: number; filas: Record<string, unknown>[] };
  it("clientes de una hoja con título encima, sin repetir a nadie", async () => {
    const a = await admin();
    const cel = "6" + String(Date.now()).slice(-7);
    const texto = `Mi negocio, S. A.\nNombre\tTeléfono celular\tE-mail\tRUC\nana lópez\t${cel.slice(0, 4)}-${cel.slice(4)}\tANA${cel}@x.com\t\nAna otra vez\t+507 ${cel}\t\t\nLuis\t12\tno-es-correo\t\n\t61112222\t\t`;
    const l = datos<L>(await corre(a, "importar.leer", { que: "clientes", texto }));
    expect(l.total).toBe(4);
    expect(l.filas.map((f) => [f.entra, f.repetido])).toEqual([[true, false], [false, true], [true, false], [false, false]]);
    expect(l.filas[0]).toMatchObject({ celular: `507${cel}`, correo: `ana${cel}@x.com` });
    expect(l.filas[2]!.problema).toContain("celular");
    const filas = l.filas.filter((f) => f.entra).map(({ nombre, celular, correo, ruc }) => ({ nombre, celular, correo, ruc }));
    expect(datos(await corre(a, "contactos.importar", { filas }))).toEqual({ nuevos: 2, ya_estaban: 0 });
    expect(datos(await hacer({ ...ctxDe("prueba", a.usuario) }, "contactos.importar", { filas: [filas[0]!] }))).toEqual({ nuevos: 0, ya_estaban: 1 });
  });

  it("productos: separa el ITBMS si venía adentro, pone códigos seguidos y no pisa precios", async () => {
    const a = await admin();
    const [x, y] = [unico("Crema "), unico("Jabón ")];
    const antes = (await db().prepare("SELECT siguiente FROM secuencias WHERE serie = 'articulo'").first<{ siguiente: number }>())!.siguiente;
    const l = datos<L>(await corre(a, "importar.leer", { que: "articulos", texto: `Producto;Precio de venta;ITBMS;Costo\n${x};B/. 10.70;7%;4\n${y};5,00;no;\nSin precio;;;\n`, precio_con_itbms: true }));
    expect(l.filas.map((f) => f.precio)).toEqual(["10.00", "5.00", null]);
    expect(l.filas.map((f) => f.impuesto)).toEqual(["itbms7", "exento", "itbms7"]);
    const filas = l.filas.filter((f) => f.entra).map(({ nombre, precio, costo, impuesto }) => ({ nombre, precio, costo, impuesto }));
    expect(datos(await corre(a, "articulos.importar", { filas, tipo: "producto" }))).toEqual({ nuevos: 2, ya_estaban: 0 });
    const g = (await db().prepare("SELECT nombre, codigo, precio, costo, lleva_inventario FROM articulos WHERE nombre IN (?, ?) ORDER BY codigo").bind(x, y).all<{ nombre: string; codigo: string; precio: number; costo: number; lleva_inventario: number }>()).results;
    expect(g.map((r) => [r.nombre, r.precio, r.costo, r.lleva_inventario])).toEqual([[x, 1000, 400, 1], [y, 500, 0, 1]]);
    expect(Number(g[1]!.codigo.replace(/\D/g, "")) - Number(g[0]!.codigo.replace(/\D/g, ""))).toBe(1);
    expect((await db().prepare("SELECT siguiente FROM secuencias WHERE serie = 'articulo'").first<{ siguiente: number }>())!.siguiente).toBe(antes + 2);
    expect(datos(await corre(a, "articulos.importar", { filas: [{ nombre: x, precio: 99 }] }))).toEqual({ nuevos: 0, ya_estaban: 1 });
    expect((await db().prepare("SELECT precio FROM articulos WHERE nombre = ?").bind(x).first<{ precio: number }>())!.precio).toBe(1000);
  });

  it("sin títulos adivina las columnas; desde el panel se ve antes de guardar", async () => {
    const a = await admin();
    const nav = navegadorPrueba();
    await nav.entrar(a);
    const n = unico("Zoila Prueba ");
    const r = await nav.enviar("/traer/clientes", { texto: `${n}\t6${String(Date.now() + 7).slice(-7)}\nOtra Persona\t6${String(Date.now() + 99).slice(-7)}` });
    const t = await r.text();
    expect(r.status).toBe(200);
    expect(t).toContain("Guardar 2");
    expect(await db().prepare("SELECT 1 FROM contactos WHERE nombre = ?").bind(n).first()).toBeNull();
    const filas = /name="filas" value="([^"]*)"/.exec(t)![1]!.replace(/&quot;/g, '"').replace(/&amp;/g, "&");
    expect((await nav.enviar("/traer/clientes/guardar", { filas })).headers.get("location")).toBe("/contactos");
    expect(await db().prepare("SELECT 1 FROM contactos WHERE nombre = ?").bind(n).first()).not.toBeNull();
  });

  it("un vendedor no trae listas enteras", async () => {
    await instalar("prueba");
    const v = await persona("prueba", "vendedor");
    expect((await corre(v, "contactos.importar", { filas: [{ nombre: "X Y" }] })).ok).toBe(false);
  });
});

describe("enseñarle al bot", () => {
  it("cada rubro hace entre 8 y 10 preguntas, ninguna con precios en el ejemplo", () => {
    for (const [r] of RUBROS) {
      const ps = preguntasDe(r);
      expect(ps.length, r).toBeGreaterThanOrEqual(8);
      expect(ps.length, r).toBeLessThanOrEqual(10);
      expect(new Set(ps.map((p) => p.id)).size).toBe(ps.length);
      for (const p of ps) expect(datoVivoEn(`${p.titulo} ${p.ejemplo} ${p.palabras}`), p.id).toBeNull();
    }
  });

  it("contestar, corregir lo que trae un precio, revisar y publicar", async () => {
    const a = await admin();
    const nav = navegadorPrueba();
    await nav.entrar(a);
    const marca = unico("Somos el taller ");
    const mal = await nav.enviar("/bot/ensenar", { rubro: "taller", r_quienes: marca, r_pagos: "Cobramos $25.00 por revisar." });
    expect(mal.status).toBe(422);
    expect(await mal.text()).toContain(marca);
    expect(await db().prepare("SELECT 1 FROM fichas WHERE contenido = ?").bind(marca).first()).toBeNull();
    const bien = await nav.enviar("/bot/ensenar", { rubro: "taller", r_quienes: marca, r_pagos: "Yappy o transferencia, al terminar." });
    expect(bien.headers.get("location")).toBe("/bot/ensenar/revisar");
    const f = (await db().prepare("SELECT id, estado FROM fichas WHERE contenido = ?").bind(marca).first<{ id: string; estado: string }>())!;
    expect(f.estado).toBe("borrador");
    expect(await (await nav.ir("/bot/ensenar/revisar")).text()).toContain(marca);
    expect((await nav.enviar("/bot/ensenar/publicar", { id: f.id })).headers.get("location")).toBe("/conversaciones/probar");
    expect((await db().prepare("SELECT estado FROM fichas WHERE id = ?").bind(f.id).first<{ estado: string }>())!.estado).toBe("publicada");
  });

  it("lo que propone la IA se limpia: sin precios, sin tipos raros, sin basura", () => {
    const fs = limpiarFichas(JSON.stringify({ fichas: [
      { tipo: "servicio", titulo: "Pulido", contenido: "Pulimos el auto completo. Cuesta $45.00. Tarda un día.", palabras: "pulir" },
      { tipo: "inventado", titulo: "Horario", contenido: "Atendemos de lunes a viernes.", palabras: "" },
      { tipo: "empresa", titulo: "X", contenido: "corto", palabras: "" },
    ] }));
    expect(fs.map((f) => [f.tipo, f.contenido])).toEqual([["servicio", "Pulimos el auto completo. Tarda un día."], ["pregunta", "Atendemos de lunes a viernes."]]);
    expect(limpiarFichas("no es json")).toEqual([]);
  });

  it("la página web: solo direcciones públicas, también después de una redirección", async () => {
    for (const mala of ["http://127.0.0.1/", "http://localhost/", "https://algo.internal/", "http://10.0.0.1/", "file:///etc/passwd", "http://sitio.com:8080/", "http://[::1]/"]) await expect(leerWeb(mala), mala).rejects.toThrow();
    vi.stubGlobal("fetch", async (u: URL) => (u.hostname === "trampa.com" ? new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } }) : new Response("<h1>Hola</h1><script>x()</script><p>Somos &amp; seremos</p>", { headers: { "content-type": "text/html" } })));
    await expect(leerWeb("trampa.com")).rejects.toThrow();
    expect(await leerWeb("www.bueno.com")).toBe("Hola\nSomos & seremos");
    expect(textoDeHtml("<style>a{}</style>a<br>b")).toBe("a\nb");
  });

  it("sin llave de IA lo dice claro, y el trato se cambia por MCP", async () => {
    const a = await admin();
    const r = await corre(a, "conocimiento.leer_material", { texto: "Somos un taller de pintura y pulido en la ciudad de Panamá desde hace años." });
    expect(!r.ok && r.mensaje).toContain("llave de la IA");
    const m = await hacer(ctxDe("prueba", a.usuario, "mcp"), "bot.presentar", { descripcion: "Pintamos autos." });
    expect(datos<{ descripcion: string }>(m).descripcion).toBe("Pintamos autos.");
    expect((await corre(a, "bot.presentar", { saludo: "Hoy a $5.00" })).ok).toBe(false);
  });
});
