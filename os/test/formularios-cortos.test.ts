import { beforeAll, describe, expect, it } from "vitest";
import { deIaRecibo } from "../src/contabilidad/recibo";
import { ctxDe, dbDe, hacer, instalar, navegadorPrueba, persona, unico, type Persona } from "./ayuda";

let jefa: Persona;
const datos = <T>(r: Awaited<ReturnType<typeof hacer>>): T => {
  if (!r.ok || !("datos" in r)) throw new Error(JSON.stringify(r));
  return r.datos as T;
};

beforeAll(async () => {
  await instalar("prueba");
  jefa = await persona("prueba", "administrador", { con2fa: true });
  for (const m of ["ventas", "inventario", "gastos"]) await hacer(ctxDe("prueba", jefa.usuario), "modulos.cambiar", { modulo: m, encendido: true });
});

describe("la cotización se arma como la factura", () => {
  it("trae el buscador de clientes y el dibujo, y crea al cliente nuevo con su cotización", async () => {
    const n = navegadorPrueba();
    await n.entrar(jefa);
    const html = await (await n.ir("/ventas/nueva")).text();
    expect(html).toContain('action="/ventas/nueva"');
    expect(html).toContain('data-previa="/facturas/previa?tipo=cotizacion"');
    expect(html).toContain("COTIZACIÓN");
    expect(html).not.toContain("Días para pagar");

    const nombre = unico("Cliente de cotización ");
    const campos = { cliente: nombre, l_descripcion: "Instalación", l_articulo: "", l_cantidad: "2", l_precio: "50", l_impuesto: "", itbms: "mas" };
    const primero = await n.enviar("/ventas/nueva", campos);
    expect(primero.status).toBe(422);
    expect(await primero.text()).toContain("Ese cliente es nuevo");
    const r = await n.enviar("/ventas/nueva", { ...campos, nuevo: "1", celular: "" });
    expect(r.status).toBe(303);
    const v = await dbDe("prueba").prepare("SELECT v.total, c.nombre FROM ventas v JOIN contactos c ON c.id = v.contacto_id WHERE c.nombre = ?").bind(nombre).first<{ total: number; nombre: string }>();
    expect(v).toEqual({ total: 10700, nombre });
  });

  it("sin cliente o sin renglones lo dice junto al campo y no crea nada", async () => {
    const n = navegadorPrueba();
    await n.entrar(jefa);
    const r = await n.enviar("/ventas/nueva", { cliente: "", itbms: "mas" });
    expect(r.status).toBe(422);
    const html = await r.text();
    expect(html).toContain("¿A quién le cotiza?");
    expect(html).toContain("Escriba qué le cotiza y el precio.");
  });
});

describe("el producto pide lo suyo y pregunta cuántos hay", () => {
  it("lo de la iguala y lo del producto van marcados por tipo", async () => {
    const n = navegadorPrueba();
    await n.entrar(jefa);
    const html = await (await n.ir("/articulos/nuevo")).text();
    expect(html).toMatch(/data-solo-tipo="producto"[^>]*>\s*<div class="form">/);
    expect(html).toContain("¿Cuántos tiene ahora?");
  });

  it("con existencias y costo, nace con su inventario; sin costo no crea nada", async () => {
    const n = navegadorPrueba();
    await n.entrar(jefa);
    const nombre = unico("Martillo ");
    const base = { tipo: "producto", nombre, precio: "12.00", impuesto: "itbms7", lleva_inventario: "1", existencia: "8" };
    const sin = await n.enviar("/articulos/nuevo", base);
    expect(sin.status).toBe(422);
    expect(await sin.text()).toContain("Escriba cuánto le costó cada uno");
    expect(await dbDe("prueba").prepare("SELECT COUNT(*) AS n FROM articulos WHERE nombre = ?").bind(nombre).first<{ n: number }>()).toEqual({ n: 0 });

    const con = await n.enviar("/articulos/nuevo", { ...base, costo_inicial: "7.50" });
    expect(con.status).toBe(303);
    const a = (await dbDe("prueba").prepare("SELECT id, costo FROM articulos WHERE nombre = ?").bind(nombre).first<{ id: string; costo: number }>())!;
    expect(a.costo).toBe(750);
    const hay = await dbDe("prueba").prepare("SELECT COALESCE(SUM(cantidad), 0) AS n FROM inventario_movimientos WHERE articulo_id = ?").bind(a.id).first<{ n: number }>();
    expect(hay?.n).toBe(8000);
  });
});

describe("el gasto empieza por el recibo", () => {
  it("el formulario pone la foto primero y el error arriba", async () => {
    const n = navegadorPrueba();
    await n.entrar(jefa);
    const html = await (await n.ir("/gastos/nuevo")).text();
    expect(html.indexOf("Empiece por la foto del recibo")).toBeGreaterThan(0);
    expect(html.indexOf("Empiece por la foto del recibo")).toBeLessThan(html.indexOf("Fecha del recibo"));
    expect(html).toContain('formaction="/gastos/leer"');
    const r = await n.enviar("/gastos/nuevo", { fecha: "", categoria: "otros", descripcion: "", subtotal: "", metodo: "efectivo" });
    expect(r.status).toBe(422);
    const mal = await r.text();
    expect(mal.indexOf('role="alert"')).toBeLessThan(mal.indexOf("Fecha del recibo"));
  });

  it("sin IA lo dice claro y no inventa nada", async () => {
    const r = await hacer(ctxDe("prueba", jefa.usuario), "gastos.leer_recibo", { archivo_base64: btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0)) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.mensaje).toContain("hace falta la IA");
  });

  it("lo que lee la IA se comprueba: nada de cifras supuestas", () => {
    const cats = ["materiales", "otros"];
    const bien = deIaRecibo(JSON.stringify({ fecha: "15/12/2026", proveedor: "Ferretería X", numero: "A-12", descripcion: "Tornillos", categoria: "materiales", subtotal: "10.00", itbms: "0.70", total: "10.70", dudas: [] }), cats);
    expect(bien).toMatchObject({ fecha: "2026-12-15", categoria: "materiales", subtotal: 1000, itbms: 70, total: 1070, dudas: [] });
    // Solo el total impreso: no se le quita un 7 % supuesto.
    const soloTotal = deIaRecibo(JSON.stringify({ fecha: "", proveedor: "", numero: "", descripcion: "", categoria: "inventada", subtotal: "", itbms: "", total: "10.70", dudas: [] }), cats);
    expect(soloTotal).toMatchObject({ fecha: null, categoria: null, subtotal: null, itbms: null, total: 1070 });
    expect(soloTotal.dudas.join(" ")).toContain("no separa el ITBMS");
    // Total menos el ITBMS impreso sí es una resta, no una suposición.
    expect(deIaRecibo(JSON.stringify({ subtotal: "", itbms: "0.70", total: "10.70" }), cats).subtotal).toBe(1000);
    expect(deIaRecibo(JSON.stringify({ subtotal: "5.00", itbms: "0.70", total: "10.70" }), cats).dudas.join(" ")).toContain("no da el total");
    expect(deIaRecibo("no es json", cats).dudas.length).toBe(1);
  });

  it("gastos.leer_recibo está en el MCP y no escribe", async () => {
    void datos;
    const antes = await dbDe("prueba").prepare("SELECT COUNT(*) AS n FROM gastos").first<{ n: number }>();
    await hacer(ctxDe("prueba", jefa.usuario, "mcp"), "gastos.leer_recibo", { archivo_base64: btoa("%PDF-1.4 recibo") });
    expect(await dbDe("prueba").prepare("SELECT COUNT(*) AS n FROM gastos").first<{ n: number }>()).toEqual(antes);
  });
});
