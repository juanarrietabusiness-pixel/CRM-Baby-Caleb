import { beforeAll, describe, expect, it } from "vitest";
import { E, ctxDe, dbDe, hacer, instalar, navegadorPrueba, persona, prueba, unico, type Persona } from "./ayuda";
import { leerEmpresa, moduloEncendido } from "../src/nucleo/empresa";
import { CORREO_SOPORTE, ID_SOPORTE, planDe } from "../src/nucleo/plan";
import { anotarFalla, limpiarFalla, rutaSinIds } from "../src/nucleo/fallas";
import { configCerebro } from "../src/bot/motor";
import type { Usuario } from "../src/nucleo/contexto";

let juan: Persona, duena: Persona;
const agencia = () => ctxDe("agencia", juan.usuario);
const negocio = () => ctxDe("prueba", duena.usuario);
const SOPORTE: Usuario = { id: ID_SOPORTE, nombre: "Soporte", correo: CORREO_SOPORTE, rol: "administrador" };
const datos = <T>(r: Awaited<ReturnType<typeof hacer>>): T => {
  if (!r.ok || !("datos" in r)) throw new Error(JSON.stringify(r));
  return r.datos as T;
};
const falla = async (r: Promise<Awaited<ReturnType<typeof hacer>>>): Promise<string> => {
  const x = await r;
  if (x.ok) throw new Error(`debió fallar: ${JSON.stringify(x)}`);
  return x.mensaje;
};
const empresaPrueba = () => leerEmpresa(dbDe("prueba"));

beforeAll(async () => {
  await instalar("agencia");
  await instalar("prueba");
  juan = await persona("agencia", "administrador", { con2fa: true });
  duena = await persona("prueba", "administrador", { con2fa: true });
  for (const m of ["gastos", "contabilidad", "facturacion", "ventas"]) await hacer(negocio(), "modulos.cambiar", { modulo: m, encendido: true });
});

describe("lo que el plan permite", () => {
  let plan = "";
  it("un plan dice qué módulos, cuántas personas y si trae la IA; sin tope no se incluye la IA", async () => {
    expect(await falla(hacer(agencia(), "plataforma.guardar_plan", { nombre: unico("Con IA "), precio: 20, ia_incluida: true }))).toContain("tope");
    expect(await falla(hacer(agencia(), "plataforma.guardar_plan", { nombre: unico("Malo "), precio: 20, modulos: ["no-existe"] }))).toContain("No existe el módulo");
    const personas = datos<{ personas: number }>(await hacer(negocio(), "plan.ver", {})).personas;
    const p = datos<{ articulo_id: string; modulos: string[]; usuarios: number; ia_incluida: boolean; ia_tope: number }>(
      await hacer(agencia(), "plataforma.guardar_plan", { nombre: unico("Esencial "), precio: "25", modulos: ["contactos", "articulos", "facturacion", "crm"], usuarios: personas, ia_incluida: true, ia_tope: "5" }),
    );
    plan = p.articulo_id;
    expect(p).toMatchObject({ modulos: ["contactos", "articulos", "facturacion", "crm"], usuarios: personas, ia_incluida: true, ia_tope: 500 });
  });

  it("al ponérselo a un negocio, lo que no trae se apaga y no cabe una persona más", async () => {
    const paga = datos<{ id: string }>(await hacer(agencia(), "contactos.crear", { nombre: unico("Paga "), es_cliente: true, nombre_confirmado: true })).id;
    datos(await hacer(agencia(), "plataforma.poner_plan", { slug: "prueba", articulo_id: plan, contacto_id: paga }));
    const e = await empresaPrueba();
    expect(planDe(e)).toMatchObject({ modulos: ["contactos", "articulos", "facturacion", "crm"], ia_incluida: true, ia_tope: 500 });
    expect(moduloEncendido(e, "facturacion")).toBe(true);
    expect(moduloEncendido(e, "gastos")).toBe(false);
    expect(moduloEncendido(e, "ajustes")).toBe(true);
    expect(e.encendidos.some((m) => m.id === "gastos")).toBe(false);
    // Lo que el negocio tenía encendido no se pierde: sigue guardado para cuando su plan lo traiga.
    expect(e.modulos.gastos).toBe(true);
    expect(await falla(hacer(negocio(), "gastos.buscar", {}))).toContain("apagado");
    expect(await falla(hacer(negocio(), "modulos.cambiar", { modulo: "gastos", encendido: true }))).toContain("Su plan no incluye");
    expect(await falla(hacer(negocio(), "usuarios.crear", { nombre: "Una Más", correo: `${unico("mas")}@prueba.test`, rol: "vendedor" }))).toContain("Su plan permite");
    const nav = navegadorPrueba();
    await nav.entrar(duena);
    expect((await nav.ir("/gastos")).status).not.toBe(200);
    expect(await (await nav.ir("/soporte")).text()).toContain("Su plan:");
  });

  it("la IA incluida usa la llave de la agencia, solo hasta el tope del mes", async () => {
    const sin = await configCerebro({ env: E, db: dbDe("prueba"), ahora: Date.now() }, await empresaPrueba());
    expect(sin.proveedor).toBe("simulado");
    expect(sin.fallo).toContain("todavía no la ha conectado");
    expect(await falla(hacer(agencia(), "plataforma.conectar_ia", { llave: "no-es-una-llave" }))).toContain("sk-ant-");
    const llave = `sk-ant-${"x".repeat(40)}`;
    datos(await hacer(agencia(), "plataforma.conectar_ia", { llave }));
    // Guardada cifrada: la base no tiene la llave a la vista.
    expect(JSON.stringify(await dbDe("agencia").prepare("SELECT ajustes FROM empresa WHERE id = 1").first())).not.toContain(llave);
    const con = await configCerebro({ env: E, db: dbDe("prueba"), ahora: Date.now() }, await empresaPrueba());
    expect(con).toMatchObject({ proveedor: "anthropic", llave });
    await dbDe("prueba").prepare("INSERT INTO ia_consumo (id, uso, modelo, tokens_entrada, tokens_salida, costo_micro, creado_en) VALUES (?, 'bot', 'x', 1, 1, ?, ?)").bind(unico("iac_"), 5_000_000, Date.now()).run();
    const tope = await configCerebro({ env: E, db: dbDe("prueba"), ahora: Date.now() }, await empresaPrueba());
    expect(tope.proveedor).toBe("simulado");
    expect(tope.fallo).toContain("Se acabó la IA incluida");
    expect(datos<{ ia_agotada: boolean; ia_tope_texto: string }>(await hacer(negocio(), "plan.ver", {}))).toMatchObject({ ia_agotada: true, ia_tope_texto: "$5.00" });
  });

  it("al cambiar el plan, el negocio queda con lo nuevo; al quitárselo, sin límites", async () => {
    const nombre = (await dbDe("agencia").prepare("SELECT nombre FROM articulos WHERE id = ?").bind(plan).first<{ nombre: string }>())!.nombre;
    datos(await hacer(agencia(), "plataforma.guardar_plan", { articulo_id: plan, nombre, precio: 25, modulos: null, usuarios: null, ia_incluida: false }));
    expect(planDe(await empresaPrueba())).toMatchObject({ modulos: null, usuarios: null, ia_incluida: false });
    expect(moduloEncendido(await empresaPrueba(), "gastos")).toBe(true);
    datos(await hacer(agencia(), "plataforma.poner_plan", { slug: "prueba" }));
    expect(planDe(await empresaPrueba())).toBeNull();
  });
});

describe("entrar como Soporte", () => {
  const entradas = async () => datos<{ entradas: { id: string; estado: string; vigente: boolean; veces: number }[] }>(await hacer(negocio(), "soporte.entradas", {})).entradas;

  it("sin permiso del negocio nadie entra", async () => {
    expect(await falla(hacer(agencia(), "plataforma.entrar", { slug: "prueba" }))).toContain("no ha dado permiso");
    expect(await falla(hacer(negocio(), "plataforma.entrar", { slug: "prueba" }))).toContain("No existe");
  });

  it("la agencia pide, el negocio decide, y el pase sirve una sola vez", async () => {
    datos(await hacer(agencia(), "plataforma.pedir_entrada", { slug: "prueba", motivo: "Revisar por qué no llegan los mensajes" }));
    expect(await falla(hacer(agencia(), "plataforma.pedir_entrada", { slug: "prueba", motivo: "Otra vez lo mismo, por favor" }))).toBeTruthy();
    const [pedida] = await entradas();
    expect(pedida).toMatchObject({ estado: "pedida", vigente: false });
    expect((await dbDe("prueba").prepare("SELECT COUNT(*) AS n FROM avisos WHERE entidad = 'soporte_entrada' AND entidad_id = ?").bind(pedida!.id).first<{ n: number }>())!.n).toBe(1);
    // Pedido no es permiso.
    expect(await falla(hacer(agencia(), "plataforma.entrar", { slug: "prueba" }))).toContain("no ha dado permiso");
    // Solo un administrador del negocio lo permite.
    const gerente = await persona("prueba", "gerencia", { con2fa: true });
    expect(await falla(hacer(ctxDe("prueba", gerente.usuario), "soporte.permitir_entrada", { id: pedida!.id, horas: 1 }))).toContain("rol");
    datos(await hacer(negocio(), "soporte.permitir_entrada", { id: pedida!.id, horas: 1 }));

    const ingresosAntes = (await dbDe("prueba").prepare("SELECT COUNT(*) AS n FROM accesos WHERE evento = 'ingreso'").first<{ n: number }>())!.n;
    const url = new URL(datos<{ url: string }>(await hacer(agencia(), "plataforma.entrar", { slug: "prueba" })).url);
    expect(url.host).toBe(prueba.hosts[0]);
    const nav = navegadorPrueba();
    const r = await nav.ir(`${url.pathname}${url.search}`);
    expect(r.status).toBe(302);
    const inicio = await nav.ir("/");
    expect(inicio.status).toBe(200);
    expect(await inicio.text()).toContain("Está dentro como <b>Soporte</b>");
    // El mismo pase no sirve dos veces.
    expect((await navegadorPrueba().ir(`${url.pathname}${url.search}`)).status).toBe(403);
    // Entró Soporte, no el negocio: no cuenta como que el cliente usó el sistema.
    expect((await dbDe("prueba").prepare("SELECT COUNT(*) AS n FROM accesos WHERE evento = 'ingreso'").first<{ n: number }>())!.n).toBe(ingresosAntes);
    expect((await dbDe("prueba").prepare("SELECT COUNT(*) AS n FROM accesos WHERE evento = 'soporte'").first<{ n: number }>())!.n).toBe(1);
    expect((await dbDe("prueba").prepare("SELECT quien FROM bitacora WHERE entidad = 'soporte_entrada' AND accion = 'entró'").first<{ quien: string }>())!.quien).toBe("Soporte");
    expect((await entradas())[0]).toMatchObject({ vigente: true, veces: 1 });

    // Lo que Soporte no toca.
    expect((await nav.ir("/ajustes/usuarios")).status).toBe(403);
    expect((await nav.ir("/ajustes/cuenta")).status).toBe(403);
    const soporte = ctxDe("prueba", SOPORTE);
    expect(await falla(hacer(soporte, "usuarios.crear", { nombre: "Colado", correo: `${unico("c")}@prueba.test`, rol: "administrador" }))).toContain("no Soporte");
    expect(await falla(hacer(soporte, "llaves.listar", {}))).toContain("no Soporte");
    expect(await falla(hacer(soporte, "soporte.permitir_entrada", { horas: 72 }))).toContain("no Soporte");
    expect(await falla(hacer(negocio(), "usuarios.activar", { id: ID_SOPORTE, activo: false }))).toContain("Soporte");
    expect(datos<{ id: string }[]>(await hacer(negocio(), "usuarios.listar", {})).some((u) => u.id === ID_SOPORTE)).toBe(false);
    // Lo delicado que pida queda por confirmar: lo aprueba el negocio.
    const sensible = await hacer(soporte, "banco.saldo_inicial", { monto: "100" });
    expect(sensible).toMatchObject({ ok: true, porConfirmar: { resumen: expect.stringContaining("Saldo inicial") } });
    expect((await dbDe("prueba").prepare("SELECT COUNT(*) AS n FROM asientos WHERE origen_tipo = 'saldo_inicial'").first<{ n: number }>())!.n).toBe(0);

    // El negocio lo saca cuando quiera: la sesión muere ahí mismo.
    datos(await hacer(negocio(), "soporte.terminar_entrada", {}));
    expect((await nav.ir("/")).headers.get("location")).toBe("/ingresar");
    expect(await falla(hacer(agencia(), "plataforma.entrar", { slug: "prueba" }))).toContain("no ha dado permiso");
  });

  it("un permiso vencido no deja entrar, y la sesión no dura más que el permiso", async () => {
    const e = datos<{ id: string }>(await hacer(negocio(), "soporte.permitir_entrada", { horas: 1 }));
    const url = new URL(datos<{ url: string }>(await hacer(agencia(), "plataforma.entrar", { slug: "prueba" })).url);
    const nav = navegadorPrueba();
    expect((await nav.ir(`${url.pathname}${url.search}`)).status).toBe(302);
    const s = await dbDe("prueba").prepare("SELECT MAX(vence_en) AS v FROM sesiones WHERE usuario_id = ? AND revocada = 0").bind(ID_SOPORTE).first<{ v: number }>();
    const p = await dbDe("prueba").prepare("SELECT vence_en AS v FROM soporte_entradas WHERE id = ?").bind(e.id).first<{ v: number }>();
    expect(s!.v).toBeLessThanOrEqual(p!.v);
    await dbDe("prueba").prepare("UPDATE soporte_entradas SET vence_en = ? WHERE id = ?").bind(Date.now() - 1000, e.id).run();
    expect(await falla(hacer(agencia(), "plataforma.entrar", { slug: "prueba" }))).toContain("no ha dado permiso");
    datos(await hacer(negocio(), "soporte.terminar_entrada", {}));
  });

  it("el negocio lo ve y lo responde en su pantalla de Soporte", async () => {
    datos(await hacer(agencia(), "plataforma.pedir_entrada", { slug: "prueba", motivo: "Ayudarle a conectar su WhatsApp" }));
    const nav = navegadorPrueba();
    await nav.entrar(duena);
    const html = await (await nav.ir("/soporte")).text();
    expect(html).toContain("Ayudarle a conectar su WhatsApp");
    expect(html).toContain("/soporte/entrada/permitir");
    const id = (await entradas())[0]!.id;
    expect((await nav.enviar("/soporte/entrada/negar", { id })).status).toBe(303);
    expect((await entradas())[0]).toMatchObject({ estado: "negada" });
  });
});

describe("novedades, plantillas, uso y fallas", () => {
  it("una novedad llega al panel de cada negocio", async () => {
    const titulo = unico("Gastos con foto ");
    const n = datos<{ negocios: number }>(await hacer(agencia(), "plataforma.publicar_novedad", { titulo, texto: "Tómele foto al recibo y el gasto se llena solo.", enlace: "/gastos/nuevo" }));
    expect(n.negocios).toBeGreaterThanOrEqual(1);
    expect(await falla(hacer(agencia(), "plataforma.publicar_novedad", { titulo: "Con enlace de afuera", texto: "No debe pasar.", enlace: "https://otro.sitio" }))).toBeTruthy();
    expect(datos<{ novedades: { titulo: string }[] }>(await hacer(negocio(), "novedades.listar", {})).novedades[0]!.titulo).toBe(titulo);
    expect((await dbDe("prueba").prepare("SELECT COUNT(*) AS n FROM avisos WHERE tipo = 'novedad' AND texto LIKE ?").bind(`%${titulo}%`).first<{ n: number }>())!.n).toBe(1);
    const nav = navegadorPrueba();
    await nav.entrar(duena);
    expect(await (await nav.ir("/novedades")).text()).toContain(titulo);
    expect(await falla(hacer(negocio(), "plataforma.publicar_novedad", { titulo: "Desde el negocio", texto: "No existe aquí." }))).toContain("No existe");
  });

  it("una plantilla deja al negocio con sus módulos, sin borrar nada", async () => {
    const d = datos<{ plantillas: { id: string; de_fabrica: boolean }[] }>(await hacer(agencia(), "plataforma.plantillas", {}));
    expect(d.plantillas.filter((p) => p.de_fabrica).map((p) => p.id)).toEqual(["fab_tienda", "fab_servicios", "fab_completo"]);
    expect(await falla(hacer(agencia(), "plataforma.guardar_plantilla", { id: "fab_tienda", nombre: "Tienda", modo: "productos", modulos: [] }))).toContain("fábrica");
    expect(await falla(hacer(agencia(), "plataforma.guardar_plantilla", { nombre: "Mala", modo: "ambos", modulos: ["inventado"] }))).toContain("No existe el módulo");
    const p = datos<{ id: string }>(await hacer(agencia(), "plataforma.guardar_plantilla", { nombre: unico("Consultorio "), modo: "servicios", modulos: ["contactos", "facturacion", "crm"] }));
    const contactos = (await dbDe("prueba").prepare("SELECT COUNT(*) AS n FROM contactos").first<{ n: number }>())!.n;
    datos(await hacer(agencia(), "plataforma.aplicar_plantilla", { slug: "prueba", plantilla_id: p.id }));
    const e = await empresaPrueba();
    expect([e.modulos.facturacion, e.modulos.crm, e.modulos.gastos, e.modulos.contabilidad]).toEqual([true, true, false, false]);
    // Ya tiene cuenta: el giro no se le cambia por debajo.
    expect(e.modo).not.toBe("servicios");
    expect((await dbDe("prueba").prepare("SELECT COUNT(*) AS n FROM contactos").first<{ n: number }>())!.n).toBe(contactos);
    datos(await hacer(agencia(), "plataforma.quitar_plantilla", { id: p.id }));
    expect(await falla(hacer(agencia(), "plataforma.aplicar_plantilla", { slug: "prueba", plantilla_id: p.id }))).toContain("no existe");
  });

  it("las fallas se anotan sin datos del negocio, y la agencia ve solo cuentas", async () => {
    expect(limpiarFalla(new Error('UNIQUE falló con "María Pérez" y el 61234567'))).toBe("Error: UNIQUE falló con «…» y el #");
    expect(rutaSinIds("/facturas/fac_ab12cd34/pdf?x=1")).toBe("/facturas/:id/pdf");
    const secreto = unico("ClienteSecreto");
    await hacer(negocio(), "contactos.crear", { nombre: secreto, es_cliente: true, nombre_confirmado: true });
    await anotarFalla(dbDe("prueba"), "POST", "/contactos/con_abc123/editar", new TypeError(`no se pudo leer "${secreto}"`));
    const u = datos<{ errores_7_dias: number; errores: { ruta: string; mensaje: string }[]; personas: number }>(await hacer(agencia(), "plataforma.uso", { slug: "prueba" }));
    expect(u.errores_7_dias).toBeGreaterThanOrEqual(1);
    expect(u.errores[0]).toMatchObject({ ruta: "/contactos/:id/editar", mensaje: "TypeError: no se pudo leer «…»" });
    expect(u.personas).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(u)).not.toContain(secreto);
    expect(await falla(hacer(negocio(), "plataforma.uso", { slug: "prueba" }))).toContain("No existe");
  });
});
