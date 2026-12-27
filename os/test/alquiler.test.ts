import { beforeAll, describe, expect, it } from "vitest";
import { agencia, ctxDe, dbDe, hacer, instalar, navegadorAgencia, navegadorPrueba, persona, unico, type Persona } from "./ayuda";
import { leerEmpresa } from "../src/nucleo/empresa";
import { MODULOS } from "../src/nucleo/modulos";
import type { Rol } from "../src/nucleo/roles";
import { NO_VE, armarMenu } from "../src/ui/menu";
import { accionesPara } from "../src/acciones/ejecutar";
import { COOKIE_EQUIPO } from "../src/seguridad/sesiones";
import { codigoTotp } from "../src/seguridad/totp";

type Datos<T> = { ok: true; datos: T };

let admin: Persona;
beforeAll(async () => {
  await instalar("agencia");
  await instalar("prueba");
  admin = await persona("agencia", "administrador", { con2fa: true });
});

describe("recordar este equipo 30 días", () => {
  const entrar = async (nav: ReturnType<typeof navegadorAgencia>, p: Persona, recordar: boolean) => {
    const r = await nav.enviar("/ingresar", { correo: p.usuario.correo, clave: p.clave });
    if (r.headers.get("location") !== "/ingresar/2fa") return r.headers.get("location");
    await nav.enviar("/ingresar/2fa", { codigo: await codigoTotp(p.totp!), ...(recordar ? { recordar: "1" } : {}) });
    return "/ingresar/2fa";
  };

  it("ahorra el código, nunca la contraseña, y solo a esa persona en ese equipo", async () => {
    const a = await persona("agencia", "administrador", { con2fa: true });
    const nav = navegadorAgencia();
    expect(await entrar(nav, a, true)).toBe("/ingresar/2fa");
    expect(nav.cookies.has(COOKIE_EQUIPO)).toBe(true);
    const equipo = nav.cookies.get(COOKIE_EQUIPO)!;
    // La base guarda la huella, no el token.
    expect((await dbDe("agencia").prepare("SELECT COUNT(*) AS n FROM equipos_recordados WHERE id = ?").bind(equipo).first<{ n: number }>())?.n).toBe(0);

    const otra = navegadorAgencia();
    otra.cookies.set(COOKIE_EQUIPO, equipo);
    const mala = await otra.enviar("/ingresar", { correo: a.usuario.correo, clave: "no-es-la-clave" });
    expect(mala.status).not.toBe(303);
    expect(await entrar(otra, a, false)).not.toBe("/ingresar/2fa");
    expect((await otra.ir("/")).status).toBe(200);

    const b = await persona("agencia", "gerencia", { con2fa: true });
    const ajena = navegadorAgencia();
    ajena.cookies.set(COOKIE_EQUIPO, equipo);
    expect(await entrar(ajena, b, false)).toBe("/ingresar/2fa");
  });

  it("sin marcar la casilla no se recuerda; vence; se olvida; y la contraseña nueva los borra", async () => {
    const a = await persona("agencia", "administrador", { con2fa: true });
    const db = dbDe("agencia");
    const sin = navegadorAgencia();
    await entrar(sin, a, false);
    expect(sin.cookies.has(COOKIE_EQUIPO)).toBe(false);

    const recordado = async () => { await db.prepare("UPDATE usuarios SET totp_ultimo = NULL WHERE id = ?").bind(a.usuario.id).run().catch(() => null); const n = navegadorAgencia(); await entrar(n, a, true); return n.cookies.get(COOKIE_EQUIPO); };
    const pide = async (cookie: string) => { const n = navegadorAgencia(); n.cookies.set(COOKIE_EQUIPO, cookie); const r = await n.enviar("/ingresar", { correo: a.usuario.correo, clave: a.clave }); return r.headers.get("location") === "/ingresar/2fa"; };

    const uno = (await recordado())!;
    expect(uno).toBeTruthy();
    expect(await pide(uno)).toBe(false);
    await db.prepare("UPDATE equipos_recordados SET vence_en = 1 WHERE usuario_id = ?").bind(a.usuario.id).run();
    expect(await pide(uno)).toBe(true);

    await db.prepare("UPDATE equipos_recordados SET vence_en = ? WHERE usuario_id = ?").bind(Date.now() + 1e9, a.usuario.id).run();
    const ctx = ctxDe("agencia", a.usuario);
    const lista = (await hacer(ctx, "cuenta.equipos", {})) as Datos<{ id: string }[]>;
    expect(lista.datos).toHaveLength(1);
    expect((await hacer(ctx, "cuenta.olvidar_equipo", { id: lista.datos[0]!.id })).ok).toBe(true);
    expect(await pide(uno)).toBe(true);

    await db.prepare("UPDATE equipos_recordados SET olvidado = 0 WHERE usuario_id = ?").bind(a.usuario.id).run();
    expect(await pide(uno)).toBe(false);
    const cambio = await hacer(ctx, "cuenta.cambiar_clave", { actual: a.clave, nueva: "otra-clave-larga-456" });
    expect(cambio.ok, JSON.stringify(cambio)).toBe(true);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM equipos_recordados WHERE usuario_id = ? AND olvidado = 0").bind(a.usuario.id).first<{ n: number }>())?.n).toBe(0);
  });
});

describe("el menú", () => {
  it("nadie ve un módulo donde no puede leer nada, y nadie pierde uno donde sí", async () => {
    const e = await leerEmpresa(dbDe("agencia"));
    const todo = { ...e, modo: "ambos" as const, modulos: Object.fromEntries(MODULOS.map((m) => [m.id, true])) };
    for (const rol of ["vendedor", "caja", "contador", "gerencia", "administrador"] as Rol[]) {
      const lee = new Set(accionesPara({ usuario: { id: "x", nombre: "x", correo: "", rol }, canal: "panel", empresa: agencia }, todo).filter((a) => !a.escribe).map((a) => a.modulo));
      const sinNada = MODULOS.filter((m) => m.disponible && !m.fijo && !lee.has(m.id)).map((m) => m.id);
      expect([...NO_VE[rol]].sort(), rol).toEqual(sinNada.sort());
    }
  });

  it("sencillo: las cinco de siempre y lo demás guardado; quien lleva los libros ve el completo", async () => {
    const db = dbDe("agencia");
    await db.prepare("UPDATE empresa SET ajustes = json_remove(ajustes, '$.menu') WHERE id = 1").run();
    const e = await leerEmpresa(db);
    const m = armarMenu(e, "administrador", true);
    expect(m.sencillo).toBe(true);
    expect(m.principales.map((g) => g.nombre)).toEqual(["Inicio", "Chats", "Facturar", "Clientes", "Mi dinero"]);
    expect(m.mas[0]!.nombre).toBe("Mis clientes del sistema");
    expect(armarMenu(e, "administrador", false).mas.some((g) => g.id === "plataforma")).toBe(false);
    expect(armarMenu(e, "gerencia", true).mas.some((g) => g.id === "plataforma")).toBe(false);
    expect(armarMenu(e, "vendedor", false).principales.map((g) => g.nombre)).toEqual(["Inicio", "Chats", "Facturar", "Clientes"]);
    expect(armarMenu(e, "contador", false).sencillo).toBe(false);

    const r = await hacer(ctxDe("agencia", admin.usuario), "empresa.menu", { menu: "completo" });
    expect(r.ok).toBe(true);
    expect(armarMenu(await leerEmpresa(db), "administrador", true).sencillo).toBe(false);
    const v = await persona("agencia", "vendedor");
    expect((await hacer(ctxDe("agencia", v.usuario), "empresa.menu", { menu: "sencillo" })).ok).toBe(false);
  });

  it("en el teléfono salen los mismos cinco, y cada pantalla responde", async () => {
    const nav = navegadorAgencia();
    await nav.entrar(admin);
    const t = await (await nav.ir("/")).text();
    const barra = t.slice(t.indexOf('class="barra-inferior"'), t.indexOf('id="cajon"'));
    for (const x of ["Inicio", "Chats", "Facturar", "Mi dinero", "Menú"]) expect(barra).toContain(`<span>${x}</span>`);
    expect(t).toContain("Para hoy");
    expect(t).not.toContain("Lo que viene");
  });
});

describe("para hoy", () => {
  it("dice qué hay que hacer, con su botón, y lo que no toca no sale", async () => {
    const ctx = ctxDe("agencia", admin.usuario);
    const db = dbDe("agencia");
    const con = (await hacer(ctx, "contactos.crear", { nombre: unico("Atrasado "), es_cliente: true, nombre_confirmado: true })) as Datos<{ id: string }>;
    const fac = (await hacer(ctx, "facturas.crear_borrador", { contacto_id: con.datos.id, fecha: "2026-01-05", lineas: [{ descripcion: "Servicio", cantidad: 1, precio: 100, impuesto: "itbms7" }] })) as Datos<{ id: string }>;
    expect(fac.ok, JSON.stringify(fac)).toBe(true);
    expect((await hacer(ctx, "facturas.publicar", { id: fac.datos.id })).ok).toBe(true);
    const v = await persona("agencia", "vendedor");
    expect((await hacer(ctxDe("agencia", v.usuario), "cobros.registrar", { factura_id: fac.datos.id, monto: 5, metodo: "yappy" })).ok).toBe(true);

    const r = (await hacer(ctx, "inicio.para_hoy", {})) as Datos<{ al_dia: boolean; pendientes: { id: string; ruta: string; boton: string; urgente: boolean }[] }>;
    const ids = r.datos.pendientes.map((p) => p.id);
    expect(ids).toContain("cobros");
    expect(ids).toContain("atrasados");
    const urg = r.datos.pendientes.map((p) => p.urgente);
    expect(urg).toEqual([...urg].sort((a, b) => Number(b) - Number(a)));

    // Cada botón lleva a una pantalla que existe.
    const nav = navegadorAgencia();
    await nav.entrar(admin);
    for (const p of r.datos.pendientes) expect((await nav.ir(p.ruta)).status, p.ruta).toBe(200);

    // La vendedora no confirma pagos ni ve lo del banco.
    const suyo = (await hacer(ctxDe("agencia", v.usuario), "inicio.para_hoy", {})) as typeof r;
    expect(suyo.datos.pendientes.some((p) => ["cobros", "depositos", "por_pagar", "por_confirmar"].includes(p.id))).toBe(false);
  });

  it("cada puesto abre su Inicio y todo lo que su menú le ofrece", async () => {
    const db = dbDe("agencia");
    const antes = await db.prepare("SELECT modulos, modo, ajustes FROM empresa WHERE id = 1").first<{ modulos: string; modo: string; ajustes: string }>();
    await db.prepare("UPDATE empresa SET modo = 'ambos', modulos = ?, ajustes = json_set(ajustes, '$.menu', json('{\"estilo\":\"completo\"}')) WHERE id = 1").bind(JSON.stringify(Object.fromEntries(MODULOS.map((m) => [m.id, true])))).run();
    const cerradas: string[] = [];
    for (const rol of ["vendedor", "caja", "contador", "gerencia"] as Rol[]) {
      const p = await persona("agencia", rol, { con2fa: rol === "gerencia" || rol === "contador" });
      const nav = navegadorAgencia();
      await nav.entrar(p);
      const r = await nav.ir("/");
      expect(r.status, rol).toBe(200);
      const t = await r.text();
      const abre = [...t.slice(t.indexOf('class="apps"'), t.indexOf('class="lateral-pie"')).matchAll(/href="([^"]+)"/g)].map((m) => m[1]!.replace(/&amp;/g, "&"));
      expect(abre.length, rol).toBeGreaterThan(3);
      for (const ruta of new Set(abre)) { const st = (await nav.ir(ruta)).status; if (st !== 200) cerradas.push(`${rol} ${ruta} ${st}`); }
    }
    await db.prepare("UPDATE empresa SET modulos = ?, modo = ?, ajustes = ? WHERE id = 1").bind(antes!.modulos, antes!.modo, antes!.ajustes).run();
    expect(cerradas).toEqual([]);
  });
});

describe("primeros pasos", () => {
  it("se marcan solos, se ocultan y vuelven", async () => {
    const g = await persona("prueba", "administrador", { con2fa: true });
    const ctx = ctxDe("prueba", g.usuario);
    type P = Datos<{ hechos: number; visible: boolean; pasos: { id: string; hecho: boolean; ruta: string }[] }>;
    const paso = async (id: string) => ((await hacer(ctx, "inicio.primeros_pasos", {})) as P).datos.pasos.find((p) => p.id === id)?.hecho;
    expect(await paso("articulo")).toBe(false);
    expect((await hacer(ctx, "articulos.crear", { tipo: "servicio", nombre: "Consulta", precio: 50 })).ok).toBe(true);
    expect(await paso("articulo")).toBe(true);

    const nav = navegadorPrueba();
    await nav.entrar(g);
    expect(await (await nav.ir("/")).text()).toContain("Deje su negocio listo");
    for (const p of ((await hacer(ctx, "inicio.primeros_pasos", {})) as P).datos.pasos) expect((await nav.ir(p.ruta)).status, p.ruta).toBe(200);
    await nav.enviar("/primeros-pasos/ocultar", {});
    expect(await (await nav.ir("/")).text()).not.toContain("Deje su negocio listo");
    await nav.enviar("/primeros-pasos/mostrar", {});
    expect(await (await nav.ir("/")).text()).toContain("Deje su negocio listo");
  });

  it("el menú se escoge en Ajustes", async () => {
    const g = await persona("prueba", "administrador", { con2fa: true });
    const nav = navegadorPrueba();
    await nav.entrar(g);
    const t = await (await nav.ir("/ajustes?s=menu")).text();
    expect(t).toContain("Fácil: lo esencial en cada pantalla");
    expect((await nav.enviar("/ajustes/menu", { menu: "completo" })).status).toBe(303);
    expect((await leerEmpresa(dbDe("prueba"))).ajustes.menu).toEqual({ estilo: "completo" });
  });
});

describe("mis clientes del sistema", () => {
  it("solo los ve quien alquila el sistema, y solo Administración", async () => {
    const otro = await persona("prueba", "administrador", { con2fa: true });
    expect((await hacer(ctxDe("prueba", otro.usuario), "plataforma.clientes", {})).ok).toBe(false);
    const g = await persona("agencia", "gerencia", { con2fa: true });
    expect((await hacer(ctxDe("agencia", g.usuario), "plataforma.clientes", {})).ok).toBe(false);
    const nav = navegadorPrueba();
    await nav.entrar(otro);
    expect((await nav.ir("/mis-clientes")).status).toBe(404);
  });

  it("trae el estado y lo que deben, nunca los datos del negocio", async () => {
    const otro = await persona("prueba", "administrador", { con2fa: true });
    const secreto = unico("ClienteSecreto");
    await hacer(ctxDe("prueba", otro.usuario), "contactos.crear", { nombre: secreto, es_cliente: true, nombre_confirmado: true });
    const nav = navegadorPrueba();
    await nav.entrar(otro);

    const ctx = ctxDe("agencia", admin.usuario);
    const con = (await hacer(ctx, "contactos.crear", { nombre: unico("Paga "), es_cliente: true, nombre_confirmado: true })) as Datos<{ id: string }>;
    const fac = (await hacer(ctx, "facturas.crear_borrador", { contacto_id: con.datos.id, fecha: "2026-01-05", lineas: [{ descripcion: "Mensualidad", cantidad: 1, precio: 100, impuesto: "itbms7" }] })) as Datos<{ id: string }>;
    expect((await hacer(ctx, "facturas.publicar", { id: fac.datos.id })).ok).toBe(true);
    expect((await hacer(ctx, "plataforma.a_quien_cobrar", { slug: "agencia", contacto_id: con.datos.id })).ok).toBe(false);
    expect((await hacer(ctx, "plataforma.a_quien_cobrar", { slug: "prueba", contacto_id: con.datos.id })).ok).toBe(true);

    type R = Datos<{ clientes: { slug: string; contesta: boolean; dias_sin_entrar: number | null; avisos: string[]; cobro: { debe: number; vencido: number } | null }[] }>;
    const r = (await hacer(ctx, "plataforma.clientes", {})) as R;
    const p = r.datos.clientes.find((x) => x.slug === "prueba")!;
    expect(p).toMatchObject({ contesta: true, dias_sin_entrar: 0, cobro: { debe: 10700, vencido: 10700 } });
    expect(p.avisos[0]).toContain("$107.00");
    expect(r.datos.clientes.some((x) => x.slug === "agencia")).toBe(false);
    expect(JSON.stringify(r)).not.toContain(secreto);
    expect(JSON.stringify(r)).not.toContain(otro.usuario.correo!);

    const mio = navegadorAgencia();
    await mio.entrar(admin);
    const t = await mio.ir("/mis-clientes");
    expect(t.status).toBe(200);
    expect(await t.text()).toContain("Mis clientes del sistema");
  });
});
