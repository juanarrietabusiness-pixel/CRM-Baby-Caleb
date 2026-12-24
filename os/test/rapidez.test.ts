import { beforeAll, describe, expect, it } from "vitest";
import { ctxDe, dbDe, hacer, instalar, mcp, navegadorAgencia, persona, unico, type Navegador, type Persona } from "./ayuda";
import type { Resultado } from "../src/acciones/ejecutar";
import { decidirDesdeTelegram } from "../src/acciones/conexiones";
import { ejecutarAccion } from "../src/acciones/ejecutar";

const datos = <T>(r: Resultado): T => {
  if (!r.ok || !("datos" in r)) throw new Error(`falló: ${r.ok ? "por confirmar" : r.mensaje}`);
  return r.datos as T;
};
const db = () => dbDe("agencia");
const cuantos = async (sql: string, ...p: unknown[]) => (await db().prepare(sql).bind(...p).first<{ n: number }>())!.n;

describe("rápido y seguro", () => {
  let admin: Persona;
  let ger: Persona;
  let nav: Navegador;
  let llave = "";

  beforeAll(async () => {
    await instalar("agencia");
    admin = await persona("agencia", "administrador", { con2fa: true });
    ger = await persona("agencia", "gerencia", { con2fa: true });
    const panel = ctxDe("agencia", admin.usuario);
    for (const m of ["ventas", "facturacion", "gastos", "contabilidad"]) await hacer(panel, "modulos.cambiar", { modulo: m, encendido: true });
    await hacer(panel, "aprobaciones.ajustar", { gastos: true });
    llave = datos<{ llave: string }>(await hacer(panel, "llaves.crear", { nombre: unico("Claude ") })).llave;
    nav = navegadorAgencia();
    await nav.entrar(admin);
  });

  async function facturaDe(precio: number): Promise<string> {
    const p = ctxDe("agencia", admin.usuario);
    const c = datos<{ id: string }>(await hacer(p, "contactos.crear", { nombre: unico("Cliente "), es_cliente: true }));
    const f = datos<{ id: string }>(await hacer(p, "facturas.crear_borrador", { contacto_id: c.id, lineas: [{ descripcion: "Servicio", cantidad: 1, precio }] }));
    datos(await hacer(p, "facturas.publicar", { id: f.id }));
    return f.id;
  }

  it("doble toque: dos abonos iguales a la vez dejan uno solo", async () => {
    const f = await facturaDe(100);
    const abono = () => hacer(ctxDe("agencia", admin.usuario), "cobros.registrar", { factura_id: f, monto: 30, metodo: "efectivo" });
    const rs = await Promise.all([abono(), abono(), abono()]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(rs.filter((r) => !r.ok && r.codigo === "conflicto")).toHaveLength(2);
    expect(await cuantos("SELECT COUNT(*) AS n FROM cobros WHERE factura_id = ?", f)).toBe(1);
    // Un abono distinto sí pasa.
    expect((await hacer(ctxDe("agencia", admin.usuario), "cobros.registrar", { factura_id: f, monto: 31, metodo: "efectivo" })).ok).toBe(true);
  });

  it("si la orden falló, se puede volver a intentar enseguida", async () => {
    const f = await facturaDe(10);
    const c = ctxDe("agencia", admin.usuario);
    const de = (monto: number) => hacer(c, "cobros.registrar", { factura_id: f, monto, metodo: "efectivo" });
    const a = await de(9999);
    const b = await de(9999);
    expect(a.ok || b.ok).toBe(false);
    if (!a.ok && !b.ok) expect(b.mensaje).toBe(a.mensaje);
  });

  it("nunca entra más de lo que se debe, aunque lleguen dos abonos distintos a la vez", async () => {
    const f = await facturaDe(100); // $107 con ITBMS
    const c = ctxDe("agencia", admin.usuario);
    await Promise.all([60, 61, 62].map((monto) => hacer(c, "cobros.registrar", { factura_id: f, monto, metodo: "efectivo" })));
    const v = (await db().prepare("SELECT f.total, f.pagado, (SELECT COALESCE(SUM(monto), 0) FROM cobros WHERE factura_id = f.id AND estado = 'validado') AS cobrado FROM facturas f WHERE f.id = ?").bind(f).first<{ total: number; pagado: number; cobrado: number }>())!;
    expect(v.cobrado).toBeLessThanOrEqual(v.total);
    expect(v.pagado).toBe(v.cobrado);
  });

  it("por MCP el mismo candado: lo repetido no se hace", async () => {
    const nombre = unico("Repetido ");
    const uno = await mcp("https://agencia.juancitoads.com", llave, "tools/call", { name: "contactos_crear", arguments: { nombre } });
    const dos = await mcp("https://agencia.juancitoads.com", llave, "tools/call", { name: "contactos_crear", arguments: { nombre } });
    expect(uno.cuerpo?.result?.isError).toBeFalsy();
    expect(dos.cuerpo?.result?.isError).toBe(true);
    expect(await cuantos("SELECT COUNT(*) AS n FROM contactos WHERE nombre = ?", nombre)).toBe(1);
  });

  it("la contabilidad se cierra después de contestar, y queda hecha", async () => {
    const f = await facturaDe(50);
    const luego: Promise<unknown>[] = [];
    const ctx = { ...ctxDe("agencia", admin.usuario), ahora: Date.now(), despues: (p: Promise<unknown>) => void luego.push(p) };
    expect((await ejecutarAccion(ctx, "cobros.registrar", { factura_id: f, monto: 53.5, metodo: "efectivo" })).ok).toBe(true);
    expect(luego.length).toBeGreaterThan(0);
    await Promise.all(luego);
    const cobro = (await db().prepare("SELECT id FROM cobros WHERE factura_id = ?").bind(f).first<{ id: string }>())!.id;
    expect(await cuantos("SELECT COUNT(*) AS n FROM asientos WHERE origen_id = ?", cobro)).toBeGreaterThan(0);
  });

  it("un solo viaje: el botón trae la pantalla ya pintada; sin pedirlo, sigue como siempre", async () => {
    const f = await facturaDe(20);
    const h = { "hx-request": "true", "hx-current-url": `https://agencia.juancitoads.com/facturas/${f}` };
    const r = await nav.enviar(`/facturas/${f}/cobro`, { monto: "5", metodo: "efectivo" }, { ...h, "x-directo": "1" });
    expect(r.status).toBe(200);
    expect(r.headers.get("hx-location")).toBeNull();
    expect(r.headers.get("hx-push-url")).toBe(`/facturas/${f}`);
    expect(r.headers.get("hx-reselect")).toBe("#contenido");
    expect(await r.text()).toContain('id="contenido"');
    const s = await nav.enviar(`/facturas/${f}/cobro`, { monto: "6", metodo: "efectivo" }, h);
    expect(s.headers.get("hx-location")).toContain(`/facturas/${f}`);
  });

  it("traer una página por adelantado no cuenta como haberla visto", async () => {
    const pre = { "hx-request": "true", "hx-boosted": "true", "hx-preloaded": "true" };
    const r = await nav.ir("/facturas", { headers: pre });
    expect(r.headers.get("cache-control")).toContain("max-age=6");
    expect((await nav.ir("/facturas")).headers.get("cache-control")).not.toContain("max-age=6");
    await hacer(ctxDe("agencia", admin.usuario), "modulos.cambiar", { modulo: "crm", encendido: true });
    const tel = `5076${Math.floor(1_000_000 + Math.random() * 8_999_999)}`;
    datos(await hacer(ctxDe("agencia", admin.usuario), "canales.simular_mensaje", { de: tel, nombre: "Curiosa", texto: "Hola" }));
    const conv = (await db().prepare("SELECT id FROM conversaciones WHERE externo = ?").bind(tel).first<{ id: string }>())!.id;
    await db().prepare("UPDATE conversaciones SET no_leidos = 3 WHERE id = ?").bind(conv).run();
    const leidos = () => cuantos("SELECT no_leidos AS n FROM conversaciones WHERE id = ?", conv);
    await nav.ir(`/conversaciones/${conv}`, { headers: pre });
    expect(await leidos()).toBe(3);
    await nav.ir(`/conversaciones/${conv}`);
    expect(await leidos()).toBe(0);
  });

  const pedir = async (desc: string) => {
    const r = await hacer(ctxDe("agencia", admin.usuario, "mcp"), "gastos.registrar", { categoria: "software", descripcion: desc, subtotal: 3, metodo: "tarjeta" });
    if (!r.ok || !("porConfirmar" in r)) throw new Error("no quedó por confirmar");
    return r.porConfirmar.id;
  };
  const estado = async (id: string) => (await db().prepare("SELECT estado FROM acciones_por_confirmar WHERE id = ?").bind(id).first<{ estado: string }>())!.estado;

  it("aprobar varias desde el panel: solo las marcadas, y lo que falla se dice", async () => {
    const [a, b, d] = [await pedir(unico("A ")), await pedir(unico("B ")), await pedir(unico("C "))];
    const pagina = await (await nav.ir("/ajustes/por-confirmar")).text();
    expect(pagina).toContain('form="varias"');
    expect(pagina).toContain("Aprobar");
    const cuerpo = new URLSearchParams([["aprobar", "1"], ["ids", a!], ["ids", b!]]);
    const r = await nav.ir("/ajustes/por-confirmar", { method: "POST", body: cuerpo, headers: { "content-type": "application/x-www-form-urlencoded", origin: nav.base } });
    expect(r.status).toBe(303);
    expect([await estado(a!), await estado(b!), await estado(d!)]).toEqual(["aprobada", "aprobada", "pendiente"]);
    const otra = datos<{ decididas: number; fallidas: unknown[] }>(await hacer(ctxDe("agencia", admin.usuario), "por_confirmar.decidir_varias", { ids: [a, d], aprobar: false }));
    expect(otra.decididas).toBe(1);
    expect(otra.fallidas).toHaveLength(1);
    expect(await estado(d!)).toBe("rechazada");
  });

  it("una máquina no puede aprobarse sola, tampoco en bloque", async () => {
    const a = await pedir(unico("Máquina "));
    const r = await hacer(ctxDe("agencia", admin.usuario, "mcp"), "por_confirmar.decidir_varias", { ids: [a], aprobar: true });
    expect(r.ok && "datos" in r).toBe(false);
    expect(await estado(a)).toBe("pendiente");
  });

  it("por Telegram: la lista y un botón que aprueba solo lo que se mostró, y solo Gerencia", async () => {
    await db().prepare("UPDATE acciones_por_confirmar SET estado = 'rechazada' WHERE estado = 'pendiente'").run();
    const a = await pedir(unico("T1 "));
    const b = await pedir(unico("T2 "));
    await db().prepare("UPDATE acciones_por_confirmar SET creada_en = creada_en - 5000 WHERE id IN (?, ?)").bind(a, b).run();
    const ult = (await db().prepare("SELECT id FROM acciones_por_confirmar WHERE id IN (?, ?) ORDER BY creada_en DESC, id DESC LIMIT 1").bind(a, b).first<{ id: string }>())!.id;
    const llegoDespues = await pedir(unico("T3 "));
    const chat = String(Math.floor(Math.random() * 1e9));
    const vend = await persona("agencia", "vendedor");
    await db().prepare("UPDATE usuarios SET telegram_chat_id = ? WHERE id = ?").bind(`${chat}1`, vend.usuario.id).run();
    await db().prepare("UPDATE usuarios SET telegram_chat_id = ? WHERE id = ?").bind(chat, ger.usuario.id).run();
    const ctx = { ...ctxDe("agencia", admin.usuario, "sistema"), ahora: Date.now() };
    await decidirDesdeTelegram(ctx, `${chat}1`, `cnf:lote:${ult}`);
    expect(await estado(a)).toBe("pendiente");
    await decidirDesdeTelegram(ctx, chat, `cnf:lote:${ult}`);
    expect([await estado(a), await estado(b), await estado(llegoDespues)]).toEqual(["aprobada", "aprobada", "pendiente"]);
  });
});
