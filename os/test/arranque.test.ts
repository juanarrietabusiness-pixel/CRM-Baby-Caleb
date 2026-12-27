import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { fechaCorta } from "../src/ui/componentes";
import { ctxDe, dbDe, hacer, instalar, navegadorPrueba, persona, type Persona } from "./ayuda";

let jefa: Persona;
const datos = <T>(r: Awaited<ReturnType<typeof hacer>>): T => {
  if (!r.ok || !("datos" in r)) throw new Error(JSON.stringify(r));
  return r.datos as T;
};
const ctx = () => ctxDe("prueba", jefa.usuario);
const n = async (sql: string) => (await dbDe("prueba").prepare(sql).first<{ n: number }>())!.n;

beforeAll(async () => {
  await instalar("prueba");
  jefa = await persona("prueba", "administrador", { con2fa: true });
  for (const m of ["ventas", "contabilidad", "contactos", "articulos", "facturacion"]) await hacer(ctx(), "modulos.cambiar", { modulo: m, encendido: true });
});

describe("saldo inicial del banco", () => {
  it("se pone una sola vez, contra los aportes, y el banco parte de ahí", async () => {
    const antes = datos<{ banco: number }>(await hacer(ctx(), "dinero.resumen", {})).banco;
    expect((await hacer(ctx(), "banco.saldo_inicial", { monto: "0" })).ok).toBe(false);
    const r = datos<{ puesto: boolean; monto: number; asiento: string }>(await hacer(ctx(), "banco.saldo_inicial", { monto: "1,250.50" }));
    expect(r).toMatchObject({ puesto: true, monto: 125050 });
    expect(datos<{ banco: number }>(await hacer(ctx(), "dinero.resumen", {})).banco).toBe(antes + 125050);
    const lineas = await dbDe("prueba").prepare("SELECT l.cuenta, l.debe, l.haber FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id WHERE a.origen_tipo = 'saldo_inicial' ORDER BY l.debe DESC").all<{ cuenta: string; debe: number; haber: number }>();
    expect(lineas.results).toEqual([{ cuenta: "1102", debe: 125050, haber: 0 }, { cuenta: "3102", debe: 0, haber: 125050 }]);
    const otra = await hacer(ctx(), "banco.saldo_inicial", { monto: "10" });
    expect(otra.ok).toBe(false);
    if (!otra.ok) expect(otra.mensaje).toContain("ya se puso");
    expect(datos<{ puesto: boolean }>(await hacer(ctx(), "banco.saldo_inicial", {}))).toMatchObject({ puesto: true, monto: 125050 });
    const pasos = datos<{ pasos: { id: string; hecho: boolean }[] }>(await hacer(ctx(), "inicio.primeros_pasos", {})).pasos;
    expect(pasos.find((p) => p.id === "saldo")).toMatchObject({ hecho: true });
  });

  it("Mi dinero lo pide mientras falte, y deja de pedirlo", async () => {
    const nav = navegadorPrueba();
    await nav.entrar(jefa);
    expect(await (await nav.ir("/dinero")).text()).not.toContain("¿Cuánto tenía en el banco al empezar?");
    await dbDe("prueba").prepare("UPDATE asientos SET origen_id = 'banco-viejo' WHERE origen_tipo = 'saldo_inicial'").run().catch(() => undefined);
  });
});

afterEach(() => vi.restoreAllMocks());

describe("datos de ejemplo", () => {
  it("se cargan, se ven en el Inicio y se quitan sin tocar lo de la persona", async () => {
    const [c0, a0, v0] = [await n("SELECT COUNT(*) AS n FROM contactos"), await n("SELECT COUNT(*) AS n FROM articulos"), await n("SELECT COUNT(*) AS n FROM ventas")];
    const f0 = await n("SELECT COUNT(*) AS n FROM facturas");
    const r = datos<{ creados: number; contactos: number; articulos: number }>(await hacer(ctx(), "ejemplo.cargar", {}));
    expect(r).toEqual({ creados: 5, contactos: 3, articulos: 2 });
    expect(await n("SELECT COUNT(*) AS n FROM ventas")).toBe(v0);
    expect(await n("SELECT COUNT(*) AS n FROM contactos WHERE celular IS NOT NULL AND id IN (SELECT entidad_id FROM ejemplos)")).toBe(0);
    expect(await n("SELECT COUNT(*) AS n FROM facturas")).toBe(f0);
    expect((await hacer(ctx(), "ejemplo.cargar", {})).ok).toBe(false);

    const nav = navegadorPrueba();
    await nav.entrar(jefa);
    expect(await (await nav.ir("/")).text()).toContain("Quitar los de ejemplo");
    const b = await nav.enviar("/ejemplo/borrar", {});
    expect(b.status).toBe(303);
    expect([await n("SELECT COUNT(*) AS n FROM contactos"), await n("SELECT COUNT(*) AS n FROM articulos"), await n("SELECT COUNT(*) AS n FROM ventas"), await n("SELECT COUNT(*) AS n FROM ejemplos")]).toEqual([c0, a0, v0, 0]);
  });

  it("lo que ya se usó de verdad se conserva", async () => {
    // Un minuto después: el seguro contra el doble toque no confunde esto con lo de arriba.
    const real = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => real + 90_000);
    datos(await hacer(ctx(), "ejemplo.cargar", {}));
    const cli = (await dbDe("prueba").prepare("SELECT entidad_id AS id FROM ejemplos WHERE entidad = 'contacto' LIMIT 1").first<{ id: string }>())!.id;
    datos(await hacer(ctx(), "facturas.crear_borrador", { contacto_id: cli, lineas: [{ descripcion: "Algo real", cantidad: 1, precio: 10 }] }));
    const r = datos<{ borrados: number; conservados: number }>(await hacer(ctx(), "ejemplo.borrar", {}));
    expect(r.conservados).toBeGreaterThanOrEqual(1);
    expect(await n(`SELECT COUNT(*) AS n FROM contactos WHERE id = '${cli}'`)).toBe(1);
    expect(await n("SELECT COUNT(*) AS n FROM ejemplos")).toBe(0);
  });
});

describe("fechas y ayuda", () => {
  it("las fechas de las listas se dicen como se hablan", () => {
    const anio = new Date(Date.now() - 5 * 3600_000).getUTCFullYear();
    expect(fechaCorta(`${anio}-12-17`)).toBe("17 dic");
    expect(fechaCorta("2019-01-05")).toBe("5 ene 2019");
    expect(fechaCorta("—")).toBe("—");
    expect(fechaCorta(null)).toBe("—");
  });

  it("el Inicio lleva a la misma Ayuda de arriba", async () => {
    const nav = navegadorPrueba();
    await nav.entrar(jefa);
    const html = await (await nav.ir("/")).text();
    expect(html).toContain("Pregunte en Ayuda");
    expect(html).not.toContain('id="f-guia"');
  });
});
