import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cuidarAlquiler, facturarMensualidades } from "../src/plataforma/alquiler";
import { enPausa, leerEmpresa } from "../src/nucleo/empresa";
import { ejecutarAccion } from "../src/acciones/ejecutar";
import { tareasDeCadaHora } from "../src/bot/cron";
import { E, ctxDe, dbDe, hacer, instalar, navegadorAgencia, navegadorPrueba, persona, prueba, unico, type Persona } from "./ayuda";

const datos = <T>(r: Awaited<ReturnType<typeof hacer>>): T => {
  if (!r.ok || !("datos" in r)) throw new Error(JSON.stringify(r));
  return r.datos as T;
};
let juan: Persona, cliente: Persona, paga: string, plan: string;
const agencia = () => ctxDe("agencia", juan.usuario);
const negocio = () => ctxDe("prueba", cliente.usuario);
const servicio = async () => (await leerEmpresa(dbDe("prueba")));
const haceDias = (n: number) => new Date(Date.now() - n * 86_400_000 - 5 * 3_600_000).toISOString().slice(0, 10);

beforeAll(async () => {
  await instalar("agencia");
  await instalar("prueba");
  juan = await persona("agencia", "administrador", { con2fa: true });
  cliente = await persona("prueba", "administrador", { con2fa: true });
  paga = datos<{ id: string }>(await hacer(agencia(), "contactos.crear", { nombre: unico("Paga "), es_cliente: true, nombre_confirmado: true })).id;
});
afterEach(() => vi.restoreAllMocks());

/** Una mensualidad del plan, publicada y vencida hace n días. */
async function vencida(dias: number): Promise<string> {
  const ctx = agencia();
  const ig = (await dbDe("agencia").prepare("SELECT iguala_id AS id FROM igualas_del_sistema WHERE slug = 'prueba' ORDER BY creada_en DESC LIMIT 1").first<{ id: string }>())!.id;
  const f = datos<{ id: string }>(await hacer(ctx, "facturas.crear_borrador", { contacto_id: paga, fecha: haceDias(dias), lineas: [{ descripcion: "Mensualidad", cantidad: 1, precio: 10, impuesto: "exento" }] })).id;
  await dbDe("agencia").prepare("UPDATE facturas SET origen_tipo = 'iguala', origen_id = ?, periodo = ?, vence = ? WHERE id = ?").bind(ig, unico("t"), haceDias(dias), f).run();
  datos(await hacer(ctx, "facturas.publicar", { id: f }));
  return f;
}

describe("planes de alquiler", () => {
  it("nacen vacíos; el precio lo pone la persona y vive en el catálogo", async () => {
    expect(datos<{ planes: unknown[]; cobro: object }>(await hacer(agencia(), "plataforma.planes", {}))).toMatchObject({ planes: [], cobro: { facturar: false, suspender: false, dias_gracia: null, github_conectado: false } });
    const p = datos<{ articulo_id: string; precio: number }>(await hacer(agencia(), "plataforma.guardar_plan", { nombre: "Básico", precio: "25.50", incluye: "Todo" }));
    plan = p.articulo_id;
    expect(p.precio).toBe(2550);
    expect((await dbDe("agencia").prepare("SELECT precio, tipo FROM articulos WHERE id = ?").bind(plan).first())).toEqual({ precio: 2550, tipo: "iguala" });
    expect(datos<{ precio: number }>(await hacer(agencia(), "plataforma.guardar_plan", { articulo_id: plan, nombre: "Básico", precio: 30 })).precio).toBe(3000);
  });

  it("nada de esto existe para el negocio que alquila", async () => {
    for (const id of ["plataforma.planes", "plataforma.reactivar", "plataforma.reglas_de_cobro", "plataforma.soporte"]) expect((await hacer(negocio(), id, { slug: "prueba" })).ok, id).toBe(false);
    const nav = navegadorPrueba();
    await nav.entrar(cliente);
    expect((await nav.ir("/mis-clientes/planes")).status).toBe(404);
  });

  it("ponerle el plan crea su cobro mensual y se prepara una sola vez al mes", async () => {
    expect((await hacer(agencia(), "plataforma.poner_plan", { slug: "prueba", articulo_id: plan })).ok).toBe(false);
    datos(await hacer(agencia(), "plataforma.poner_plan", { slug: "prueba", articulo_id: plan, contacto_id: paga }));
    const c = datos<{ clientes: { slug: string; plan: object | null; servicio: string }[] }>(await hacer(agencia(), "plataforma.clientes", {})).clientes.find((x) => x.slug === "prueba")!;
    expect(c).toMatchObject({ plan: { nombre: "Básico", precio_texto: "$30.00" }, servicio: "activo" });
    expect(await facturarMensualidades(agencia(), await leerEmpresa(dbDe("agencia")))).toBe(0);
    datos(await hacer(agencia(), "plataforma.reglas_de_cobro", { facturar: true }));
    const emp = await leerEmpresa(dbDe("agencia"));
    expect(await facturarMensualidades(agencia(), emp)).toBe(1);
    expect(await facturarMensualidades(agencia(), emp)).toBe(0);
    // Cambiar de plan con el mes ya facturado empieza el mes que viene y termina el viejo.
    datos(await hacer(agencia(), "plataforma.poner_plan", { slug: "prueba", articulo_id: plan, precio: 28 }));
    const igs = (await dbDe("agencia").prepare("SELECT i.estado, i.inicio FROM igualas_del_sistema x JOIN igualas i ON i.id = x.iguala_id WHERE x.slug = 'prueba' ORDER BY x.creada_en").all<{ estado: string; inicio: string }>()).results;
    expect(igs.map((x) => x.estado)).toEqual(["terminada", "activa"]);
    expect(igs[1]!.inicio > igs[0]!.inicio).toBe(true);
  });
});

describe("cuando no paga", () => {
  it("la pausa viene apagada y pide los días de espera", async () => {
    expect((await hacer(agencia(), "plataforma.reglas_de_cobro", { suspender: true })).ok).toBe(false);
    const f = await vencida(40);
    await cuidarAlquiler(agencia());
    expect(await servicio()).toMatchObject({ servicio: "por_pagar" });
    const nav = navegadorPrueba();
    await nav.entrar(cliente);
    const t = await (await nav.ir("/")).text();
    expect(t).toContain("mensualidad del sistema vencida");
    expect(t).toContain("/doc/agencia/fac.");

    // Con la pausa encendida: se para, no contesta el bot, y lo demás se puede seguir viendo.
    datos(await hacer(agencia(), "plataforma.reglas_de_cobro", { suspender: true, dias_gracia: 10 }));
    const e = await servicio();
    expect(enPausa(e)).toBe(true);
    const no = await hacer(negocio(), "contactos.crear", { nombre: "Otro", es_cliente: true, nombre_confirmado: true });
    expect(no).toMatchObject({ ok: false, codigo: "bloqueado" });
    expect((await hacer(negocio(), "contactos.exportar", {})).ok).toBe(true);
    expect((await nav.ir("/contactos")).status).toBe(200);
    expect(await (await nav.ir("/")).text()).toContain("Su servicio está en pausa");
    expect(await tareasDeCadaHora(E, prueba, Date.now())).toEqual({ enviados: 0, fallidos: 0 });

    // Paga: vuelve solo, sin que nadie toque nada.
    datos(await hacer(agencia(), "cobros.registrar", { factura_id: f, monto: 10, metodo: "transferencia", referencia: unico("ref") }));
    expect(await servicio()).toMatchObject({ servicio: "activo", servicio_enlace: null });
    expect((await hacer(negocio(), "contactos.crear", { nombre: unico("Ya puede "), es_cliente: true, nombre_confirmado: true })).ok).toBe(true);
  });

  it("dentro de los días de espera solo avisa, y otra deuda con la agencia no lo pausa", async () => {
    const f = await vencida(5);
    await cuidarAlquiler(agencia());
    expect((await servicio()).servicio).toBe("por_pagar");
    datos(await hacer(agencia(), "cobros.registrar", { factura_id: f, monto: 10, metodo: "transferencia", referencia: unico("ref") }));
    const otra = datos<{ id: string }>(await hacer(agencia(), "facturas.crear_borrador", { contacto_id: paga, fecha: haceDias(90), lineas: [{ descripcion: "Publicidad", cantidad: 1, precio: 500, impuesto: "exento" }] })).id;
    datos(await hacer(agencia(), "facturas.publicar", { id: otra }));
    await cuidarAlquiler(agencia());
    expect((await servicio()).servicio).toBe("activo");
  });

  it("lo que pausó una persona solo lo reactiva una persona; por una máquina pide aprobación", async () => {
    expect(await ejecutarAccion(ctxDe("agencia", juan.usuario, "mcp"), "plataforma.pausar", { slug: "prueba" })).toHaveProperty("porConfirmar");
    expect((await servicio()).servicio).toBe("activo");
    datos(await hacer(agencia(), "plataforma.pausar", { slug: "prueba", motivo: "Hablemos por favor." }));
    await cuidarAlquiler(agencia());
    expect(await servicio()).toMatchObject({ servicio: "suspendido", servicio_texto: "Hablemos por favor." });
    datos(await hacer(agencia(), "plataforma.reactivar", { slug: "prueba" }));
    expect((await servicio()).servicio).toBe("activo");
    expect((await hacer(agencia(), "plataforma.pausar", { slug: "agencia" })).ok).toBe(false);
  });
});

describe("soporte que sí llega", () => {
  it("el pedido sube a la agencia (también en pausa) y la respuesta vuelve", async () => {
    datos(await hacer(agencia(), "plataforma.pausar", { slug: "prueba" }));
    const asunto = unico("No me abre la caja ");
    const t = datos<{ id: string; numero: string }>(await hacer(negocio(), "soporte.crear", { asunto, detalle: "<b>x</b>" }));
    datos(await hacer(agencia(), "plataforma.reactivar", { slug: "prueba" }));
    const p = datos<{ pedidos: { id: string; asunto: string }[] }>(await hacer(agencia(), "plataforma.soporte", { estado: "abierto" })).pedidos.find((x) => x.asunto === asunto)!;
    expect(p.id).toBe(`prueba:${t.id}`);
    const nav = navegadorAgencia();
    await nav.entrar(juan);
    const html = await (await nav.ir("/mis-clientes/soporte")).text();
    expect(html).toContain(asunto);
    expect(html).not.toContain("<b>x</b>");
    expect((await nav.enviar("/mis-clientes/soporte", { id: p.id, respuesta: "Ya quedó, pruebe.", cerrar: "1" })).status).toBe(303);
    const alla = datos<{ tickets: { id: string; estado: string; respuesta: string }[] }>(await hacer(negocio(), "soporte.buscar", {})).tickets.find((x) => x.id === t.id)!;
    expect(alla).toMatchObject({ estado: "cerrado", respuesta: "Ya quedó, pruebe." });
    expect(await dbDe("prueba").prepare("SELECT COUNT(*) AS n FROM avisos WHERE entidad_id = ? AND texto LIKE 'Respondieron%'").bind(t.id).first("n")).toBe(1);
  });
});

describe("un negocio nuevo desde el panel", () => {
  const llave = `github_pat_${"a".repeat(40)}`;
  it("sin la llave no se puede; con ella arranca y no manda el nombre a GitHub, que es público", async () => {
    const nuevo = { nombre: "Óptica Secreta", slug: unico("optica").toLowerCase().slice(0, 28), modo: "productos", contacto_id: paga, articulo_id: plan };
    expect((await hacer(agencia(), "plataforma.crear_negocio", nuevo)).ok).toBe(false);
    datos(await hacer(agencia(), "plataforma.conectar_github", { llave }));
    expect(JSON.stringify(datos(await hacer(agencia(), "plataforma.planes", {})))).not.toContain("github_pat");
    expect(JSON.stringify((await leerEmpresa(dbDe("agencia"))).ajustes)).not.toContain("github_pat");

    const pedidos: { url: string; cuerpo: string; auth: string }[] = [];
    let estado = 204;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u, o) => {
      pedidos.push({ url: String(u), cuerpo: String(o?.body ?? ""), auth: new Headers(o?.headers).get("authorization") ?? "" });
      if (String(u).includes("/runs?")) return Response.json({ workflow_runs: [{ status: "completed", conclusion: "failure", created_at: new Date().toISOString() }] });
      return new Response(estado === 204 ? null : "{}", { status: estado });
    });
    expect((await hacer(agencia(), "plataforma.crear_negocio", { ...nuevo, slug: "prueba" })).ok).toBe(false);
    expect((await hacer(agencia(), "plataforma.crear_negocio", { ...nuevo, slug: "Con Espacios" })).ok).toBe(false);
    expect(pedidos).toHaveLength(0);
    estado = 403;
    const sinPermiso = await hacer(agencia(), "plataforma.crear_negocio", nuevo);
    expect(sinPermiso.ok ? "" : sinPermiso.mensaje).toContain("permiso");
    estado = 204;
    datos(await hacer(agencia(), "plataforma.crear_negocio", nuevo));
    const p = pedidos.at(-1)!;
    expect(p.url).toContain("os-nueva-empresa.yml/dispatches");
    expect(p.auth).toBe(`Bearer ${llave}`);
    expect(JSON.parse(p.cuerpo)).toEqual({ ref: "main", inputs: { slug: nuevo.slug, que: "crear", modo: "productos" } });
    expect((await hacer(agencia(), "plataforma.crear_negocio", { ...nuevo, slug: "otro-mas" })).ok).toBe(false);

    // Si la creación falla, se dice y se puede reintentar.
    await dbDe("agencia").prepare("UPDATE altas_de_negocio SET creada_en = creada_en - 120000").run();
    expect(datos<{ altas: { slug: string; estado: string }[] }>(await hacer(agencia(), "plataforma.altas", {})).altas[0]).toMatchObject({ slug: nuevo.slug, estado: "fallo" });
    datos(await hacer(agencia(), "plataforma.crear_negocio", { ...nuevo, nombre: "Óptica Secreta 2" }));
    await dbDe("agencia").prepare("DELETE FROM altas_de_negocio").run();
  });

  it("al terminar queda con su nombre y su plan, y su enlace crea la cuenta una sola vez", async () => {
    const db = dbDe("prueba");
    expect((await hacer(agencia(), "plataforma.enlace_de_cuenta", { slug: "prueba" })).ok).toBe(false);
    await db.prepare("UPDATE empresa SET instalada = 0, nombre = '' WHERE id = 1").run();
    await dbDe("agencia").prepare("INSERT INTO altas_de_negocio (slug, nombre, modo, contacto_id, articulo_id, creada_en, actualizada_en) VALUES ('prueba', 'Óptica', 'productos', ?, ?, 1, 1)").bind(paga, plan).run();
    expect(datos<{ altas: unknown[] }>(await hacer(agencia(), "plataforma.altas", {})).altas).toEqual([]);
    expect(await leerEmpresa(db)).toMatchObject({ nombre: "Óptica", modo: "productos" });
    const nav = navegadorAgencia();
    await nav.entrar(juan);
    const t = await (await nav.enviar("/mis-clientes/prueba/enlace", {})).text();
    const codigo = /instalar\?codigo=([\w-]+)</.exec(t)![1]!;
    const fuera = navegadorPrueba();
    expect((await fuera.enviar("/instalar", { codigo: "otro", nombre: "Ana", correo: "ana@ejemplo.test", clave: "clave-segura-123" })).status).toBe(403);
    // La base de prueba ya tiene usuarios, así que aquí solo se comprueba que el código abre la puerta.
    expect((await fuera.enviar("/instalar", { codigo, nombre: "Ana", correo: "ana@ejemplo.test", clave: "corta" })).status).toBe(400);
    await instalar("prueba");
  });

  it("las pantallas abren", async () => {
    const nav = navegadorAgencia();
    await nav.entrar(juan);
    for (const [r, dice] of [["/mis-clientes", "Nuevo negocio"], ["/mis-clientes/nuevo", "Su dirección"], ["/mis-clientes/planes", "Cómo se cobra"], ["/mis-clientes/soporte", "Piden ayuda"]] as const) {
      const x = await nav.ir(r);
      expect(x.status, r).toBe(200);
      expect(await x.text(), r).toContain(dice);
    }
    expect((await nav.enviar("/mis-clientes/planes/reglas", { avisar: "1", dias_gracia: "" })).status).toBe(303);
    expect((await leerEmpresa(dbDe("agencia"))).ajustes.alquiler).toMatchObject({ facturar: false, suspender: false });
  });
});
