import { describe, expect, it } from "vitest";
import { ctxDe, dbDe, hacer, instalar, navegadorAgencia, persona, type Persona } from "./ayuda";
import type { Resultado } from "../src/acciones/ejecutar";
import { proponerRecordatorios } from "../src/acciones/facturar";
import { leerEmpresa } from "../src/nucleo/empresa";
import { SISTEMA } from "../src/nucleo/contexto";

function datos<T = Record<string, unknown>>(r: Resultado): T {
  if (!r.ok) throw new Error(`falló: ${r.mensaje} ${JSON.stringify(r.campos ?? "")}`);
  if ("porConfirmar" in r) throw new Error(`quedó por confirmar: ${r.porConfirmar.resumen}`);
  return r.datos as T;
}
const cliente = async (p: Persona, nombre: string, extra: Record<string, unknown> = {}) =>
  datos<{ id: string }>(await hacer(ctxDe("agencia", p.usuario), "contactos.crear", { nombre, es_cliente: true, nombre_confirmado: true, ...extra })).id;
type F = { id: string; numero: string; estado: string; subtotal: number; itbms: number; total: number; envio: { enviada: boolean; via: string | null; whatsapp?: string } | null; contacto_id: string };
const form = (pares: [string, string][]): RequestInit => ({ method: "POST", body: new URLSearchParams(pares), headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://agencia.juancitoads.com" } });
const HACE = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);

describe("facturar en tres preguntas", () => {
  it("cliente nuevo, precio con el ITBMS incluido, publicada y con su WhatsApp listo", async () => {
    const caja = await persona("agencia", "caja");
    const ctx = ctxDe("agencia", caja.usuario);
    const f = datos<F>(await hacer(ctx, "facturas.rapida", { cliente_nuevo: { nombre: "Panadería Luz", celular: "61234567" }, lineas: [{ descripcion: "Mensualidad", precio: "107", precio_con_itbms: true }], enviar: true }));
    expect(f).toMatchObject({ estado: "publicada", subtotal: 10000, itbms: 700, total: 10700 });
    expect(f.numero).toMatch(/^FAC-/);
    expect(f.envio).toMatchObject({ enviada: false, via: "enlace" });
    expect(f.envio!.whatsapp).toContain("wa.me/50761234567");
    const c = await dbDe("agencia").prepare("SELECT es_cliente FROM contactos WHERE id = ?").bind(f.contacto_id).first<{ es_cliente: number }>();
    expect(c?.es_cliente).toBe(1);
  });

  it("un precio con ITBMS incluido nunca se pasa: base + ITBMS da lo que se cobró", async () => {
    const ctx = ctxDe("agencia", (await persona("agencia", "caja")).usuario);
    for (const [precio, total] of [["25", 2500], ["99.99", 9999], ["10.70", 1070]] as const) {
      const r = datos<{ total: number; subtotal: number; itbms: number }>(await hacer(ctx, "facturas.calcular", { lineas: [{ descripcion: "x", precio, precio_con_itbms: true }] }));
      expect(r.subtotal + r.itbms).toBe(r.total);
      expect(Math.abs(r.total - total)).toBeLessThanOrEqual(1);
    }
  });

  it("por MCP queda por confirmar, con el cliente y el total a la vista", async () => {
    const g = await persona("agencia", "gerencia");
    const id = await cliente(g, "Taller Vega");
    const r = await hacer(ctxDe("agencia", g.usuario, "mcp"), "facturas.rapida", { contacto_id: id, lineas: [{ descripcion: "Diseño", precio: 200 }], enviar: true });
    expect(r.ok && "porConfirmar" in r).toBe(true);
    if (r.ok && "porConfirmar" in r) {
      expect(r.porConfirmar.resumen).toContain("Taller Vega");
      expect(r.porConfirmar.resumen).toContain("214.00");
    }
    const n = await dbDe("agencia").prepare("SELECT COUNT(*) AS n FROM facturas WHERE contacto_id = ?").bind(id).first<{ n: number }>();
    expect(n?.n).toBe(0);
  });

  it("la pantalla: busca, dibuja, avisa lo que falta y factura", async () => {
    await instalar("agencia");
    const caja = await persona("agencia", "caja");
    const id = await cliente(caja, "Ferretería El Puente", { celular: "69998888" });
    const nav = navegadorAgencia();
    await nav.entrar(caja);
    const lista = await (await nav.ir("/facturas/clientes?q=puente")).text();
    expect(lista).toContain(`data-id="${id}"`);
    expect(lista).toContain("Crear «puente» como cliente nuevo");

    const base: [string, string][] = [["contacto_id", id], ["cliente", "Ferretería El Puente"], ["l_articulo", ""], ["l_descripcion", "Campaña"], ["l_cantidad", "2"], ["l_precio", "50"], ["itbms", "mas"]];
    const previa = await (await nav.ir("/facturas/previa", form(base))).text();
    expect(previa).toContain('data-total="$107.00"');
    expect(previa).toContain("Ferretería El Puente");
    // A medio escribir no se rompe.
    expect((await nav.ir("/facturas/previa", form([["l_descripcion", "Ca"], ["l_precio", ""]]))).status).toBe(200);

    const vacia = await nav.ir("/facturas/nueva", form([["cliente", ""], ["l_descripcion", ""], ["l_precio", ""], ["hacer", "facturar"]]));
    expect(vacia.status).toBe(422);
    expect(await vacia.text()).toContain("¿A quién le factura?");
    // Un nombre que no existe no se crea solo por un error de dedo: primero lo dice.
    const nuevo = await nav.ir("/facturas/nueva", form([["cliente", "Alguien Nuevo SA"], ["l_descripcion", "Campaña"], ["l_precio", "50"], ["itbms", "mas"], ["hacer", "facturar"]]));
    expect(nuevo.status).toBe(422);
    expect(await nuevo.text()).toContain("Ese cliente es nuevo");

    const r = await nav.ir("/facturas/nueva", form([...base, ["hacer", "enviar"]]));
    expect(r.status).toBe(303);
    const destino = r.headers.get("location")!;
    expect(destino).toMatch(/^\/facturas\/[\w-]+\?listo=1$/);
    const ficha = await (await nav.ir(destino)).text();
    expect(ficha).toContain("wa.me/50769998888");
    expect(ficha).toContain("Hacer otra");
  });

  it("quien vende guarda el borrador, pero no publica aunque lo pida", async () => {
    await instalar("agencia");
    const v = await persona("agencia", "vendedor");
    const id = await cliente(v, "Cliente de Vendedor");
    const nav = navegadorAgencia();
    await nav.entrar(v);
    const r = await nav.ir("/facturas/nueva", form([["contacto_id", id], ["cliente", "Cliente de Vendedor"], ["l_descripcion", "Algo"], ["l_precio", "10"], ["itbms", "mas"], ["hacer", "enviar"]]));
    expect(r.status).toBe(303);
    const f = await dbDe("agencia").prepare("SELECT estado FROM facturas WHERE contacto_id = ?").bind(id).first<{ estado: string }>();
    expect(f?.estado).toBe("borrador");
  });
});

describe("repetir y recordar", () => {
  it("repite la del mes pasado en borrador, con los mismos renglones y fecha de hoy", async () => {
    const g = await persona("agencia", "gerencia");
    const ctx = ctxDe("agencia", g.usuario);
    const id = await cliente(g, "Clínica Sol");
    const hoy = HACE(0);
    const antes = new Date(Date.UTC(+hoy.slice(0, 4), +hoy.slice(5, 7) - 2, 15)).toISOString().slice(0, 10);
    const f = datos<F>(await hacer(ctx, "facturas.rapida", { contacto_id: id, fecha: antes, lineas: [{ descripcion: "Redes", precio: 300 }], enviar: false }));
    const p = datos<{ periodo: string; filas: { id: string; ya_este_mes: boolean }[] }>(await hacer(ctx, "facturas.para_repetir", { periodo: antes.slice(0, 7) }));
    expect(p.filas.find((x) => x.id === f.id)).toMatchObject({ ya_este_mes: false });
    const r = datos<{ creadas: { id: string }[]; fallidas: unknown[] }>(await hacer(ctx, "facturas.repetir", { ids: [f.id] }));
    expect(r.creadas).toHaveLength(1);
    const n = datos<F & { lineas: { descripcion: string }[] }>(await hacer(ctx, "facturas.ver", { id: r.creadas[0]!.id }));
    expect(n).toMatchObject({ estado: "borrador", total: 32100, contacto_id: id });
    expect(n.lineas[0]!.descripcion).toBe("Redes");
  });

  it("recordar: junta lo vencido por cliente, deja constancia y no sale solo", async () => {
    await instalar("agencia");
    const g = await persona("agencia", "gerencia", { con2fa: true });
    const ctx = ctxDe("agencia", g.usuario);
    const id = await cliente(g, "Moroso Prueba", { celular: "67771111" });
    for (const n of [40, 20]) datos(await hacer(ctx, "facturas.rapida", { contacto_id: id, fecha: HACE(n), dias_credito: 5, lineas: [{ descripcion: `Servicio ${n}`, precio: 100, impuesto: "exento" }], enviar: false }));
    const p = datos<{ clientes: { contacto_id: string; saldo_texto: string; facturas: unknown[]; texto: string; via: string }[] }>(await hacer(ctx, "facturas.por_recordar", { contactos: [id] }));
    expect(p.clientes[0]).toMatchObject({ saldo_texto: "$200.00", via: "enlace" });
    expect(p.clientes[0]!.facturas).toHaveLength(2);
    expect(p.clientes[0]!.texto).toContain("Hola, Moroso Prueba.");

    // Lo que el sistema propone solo queda por confirmar: nada le llega al cliente.
    const enviados = async () => (await dbDe("agencia").prepare("SELECT COUNT(*) AS n FROM recordatorios WHERE contacto_id = ?").bind(id).first<{ n: number }>())!.n;
    const propuestos = async () => (await dbDe("agencia").prepare("SELECT COUNT(*) AS n FROM acciones_por_confirmar WHERE accion = 'facturas.recordar' AND estado = 'pendiente'").first<{ n: number }>())!.n;
    const sis = { ...ctx, usuario: SISTEMA, canal: "sistema" as const };
    // Sin chat ni correo conectado no hay nada que aprobar: eso lo manda una persona.
    expect(await proponerRecordatorios(sis, await leerEmpresa(ctx.db))).toBe(0);
    const db = dbDe("agencia");
    await db.prepare("INSERT INTO canales (id, tipo, nombre, modo, activo, secreto, creado_en, actualizado_en) VALUES ('can_r', 'whatsapp_qr', 'WA', 'real', 1, 'sec_r', 1, 1)").run();
    await db.prepare("INSERT INTO conversaciones (id, canal_id, externo, contacto_id, creado_en, actualizado_en) VALUES ('cnv_r', 'can_r', '50767771111', ?, 1, 1)").bind(id).run();
    expect(await proponerRecordatorios(sis, await leerEmpresa(ctx.db))).toBe(1);
    // Al otro día no lo vuelve a proponer.
    expect(await proponerRecordatorios(sis, await leerEmpresa(ctx.db))).toBe(0);
    expect([await propuestos(), await enviados()]).toEqual([1, 0]);
    await db.prepare("UPDATE canales SET activo = 0 WHERE id = 'can_r'").run();

    const nav = navegadorAgencia();
    await nav.entrar(g);
    expect(await (await nav.ir(`/facturas/recordar?contacto=${id}`)).text()).toContain("Moroso Prueba");
    const r = await nav.ir("/facturas/recordar", form([["contactos", id], ["mensaje", "Buenas, {nombre}. Le recuerdo:"]]));
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("wa.me/50767771111");
    expect(await enviados()).toBe(2);
  });

  it("varias a la vez: publicar borradores y validar cobros marcados", async () => {
    await instalar("agencia");
    const caja = await persona("agencia", "caja");
    const ctx = ctxDe("agencia", caja.usuario);
    const id = await cliente(caja, "Varias Prueba");
    const ids: string[] = [];
    for (const n of [1, 2]) ids.push(datos<{ id: string }>(await hacer(ctx, "facturas.crear_borrador", { contacto_id: id, lineas: [{ descripcion: `L${n}`, precio: 10 * n }] })).id);
    const nav = navegadorAgencia();
    await nav.entrar(caja);
    const r = await nav.ir("/facturas/varias", form([...ids.map((i) => ["ids", i] as [string, string]), ["hacer", "publicar"]]));
    expect(r.status).toBe(303);
    const cobros: string[] = [];
    for (const i of ids) {
      const f = datos<F>(await hacer(ctx, "facturas.ver", { id: i }));
      expect(f.estado).toBe("publicada");
      cobros.push(datos<{ id: string }>(await hacer(ctx, "cobros.registrar", { factura_id: i, monto: f.total / 100, metodo: "ach", referencia: `R-${i}` })).id);
    }
    expect((await nav.ir("/cobros/validar", form(cobros.map((i) => ["ids", i])))).status).toBe(303);
    for (const i of ids) expect(datos<{ saldo: number }>(await hacer(ctx, "facturas.ver", { id: i })).saldo).toBe(0);
  });

  it("la lista se ordena y la ficha del cliente dice lo que debe", async () => {
    await instalar("agencia");
    const caja = await persona("agencia", "caja");
    const ctx = ctxDe("agencia", caja.usuario);
    const id = await cliente(caja, "Orden Prueba", { celular: "65554444" });
    for (const precio of [30, 10, 20]) datos(await hacer(ctx, "facturas.rapida", { contacto_id: id, lineas: [{ descripcion: "x", precio, impuesto: "exento" }], enviar: false }));
    const de = async (orden: string) => datos<{ filas: { total: number }[] }>(await hacer(ctx, "facturas.buscar", { texto: "Orden Prueba", orden })).filas.map((f) => f.total);
    expect(await de("total")).toEqual([1000, 2000, 3000]);
    expect(await de("-total")).toEqual([3000, 2000, 1000]);
    const nav = navegadorAgencia();
    await nav.entrar(caja);
    const lista = await (await nav.ir("/facturas?orden=-total&q=Orden")).text();
    expect(lista).toContain('aria-sort="descending"');
    const ficha = await (await nav.ir(`/contactos/${id}`)).text();
    expect(ficha).toContain("$60.00");
    expect(ficha).toContain(`/facturas/nueva?contacto=${id}`);
    expect(await (await nav.ir("/contactos?orden=-debe")).text()).toContain("Orden Prueba");
  });
});
