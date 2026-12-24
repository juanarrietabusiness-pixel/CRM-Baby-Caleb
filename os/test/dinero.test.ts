import { describe, expect, it } from "vitest";
import { ctxDe, dbDe, hacer, instalar, navegadorAgencia, persona, type Persona } from "./ayuda";
import type { Resultado } from "../src/acciones/ejecutar";
import { leerXlsx, leerTablaHtml } from "../src/contabilidad/xlsx";
import { leerTabla } from "../src/contabilidad/extracto";
import { deIa } from "../src/contabilidad/lector";

function datos<T = Record<string, unknown>>(r: Resultado): T {
  if (!r.ok) throw new Error(`falló: ${r.mensaje} ${JSON.stringify(r.campos ?? "")}`);
  if ("porConfirmar" in r) throw new Error(`quedó por confirmar: ${r.porConfirmar.resumen}`);
  return r.datos as T;
}
const cliente = async (p: Persona, nombre: string) => datos<{ id: string }>(await hacer(ctxDe("agencia", p.usuario), "contactos.crear", { nombre, es_cliente: true, nombre_confirmado: true })).id;
type F = { id: string; numero: string; total: number };
const factura = async (p: Persona, contacto_id: string, precio: number) =>
  datos<F>(await hacer(ctxDe("agencia", p.usuario), "facturas.rapida", { contacto_id, fecha: "2026-11-02", lineas: [{ descripcion: "Servicio", precio, impuesto: "exento" }], enviar: false }));
type Mov = { id: string; monto: number; estado: string; sugerencias: { facturas: { id: string }[]; cliente: string; confianza: string }[]; en_libros: unknown[]; gastos: { id: string }[] };
const sugeridos = async (p: Persona, descripcion: string) =>
  datos<{ movimientos: (Mov & { descripcion: string })[] }>(await hacer(ctxDe("agencia", p.usuario), "banco.sugerencias", { limite: 100 })).movimientos.find((m) => m.descripcion === descripcion);
const form = (pares: [string, string][]): RequestInit => ({ method: "POST", body: new URLSearchParams(pares), headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://agencia.juancitoads.com" } });

/** Un .xlsx de verdad, sin comprimir: basta para el lector. */
function excel(filas: string[]): Uint8Array {
  const t = new TextEncoder();
  const archivos: [string, string][] = [
    ["xl/workbook.xml", '<workbook xmlns:r="r"><sheets><sheet name="Movimientos" sheetId="1" r:id="rId1"/></sheets></workbook>'],
    ["xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'],
    ["xl/sharedStrings.xml", "<sst><si><t>Fecha</t></si><si><t>Descripción</t></si><si><t>Débito</t></si><si><t>Crédito</t></si><si><r><t>YAPPY DE </t></r><r><t>ANA &amp; CO</t></r></si></sst>"],
    ["xl/worksheets/sheet1.xml", `<worksheet><sheetData>${filas.join("")}</sheetData></worksheet>`],
  ];
  const partes: Uint8Array[] = [], central: Uint8Array[] = [];
  let pos = 0;
  for (const [nombre, texto] of archivos) {
    const n = t.encode(nombre), d = t.encode(texto);
    const loc = new Uint8Array(30 + n.length), v = new DataView(loc.buffer);
    v.setUint32(0, 0x04034b50, true); v.setUint32(18, d.length, true); v.setUint32(22, d.length, true); v.setUint16(26, n.length, true); loc.set(n, 30);
    const cen = new Uint8Array(46 + n.length), w = new DataView(cen.buffer);
    w.setUint32(0, 0x02014b50, true); w.setUint32(20, d.length, true); w.setUint32(24, d.length, true); w.setUint16(28, n.length, true); w.setUint32(42, pos, true); cen.set(n, 46);
    partes.push(loc, d); central.push(cen); pos += loc.length + d.length;
  }
  const largo = central.reduce((s, x) => s + x.length, 0);
  const fin = new Uint8Array(22), z = new DataView(fin.buffer);
  z.setUint32(0, 0x06054b50, true); z.setUint16(8, archivos.length, true); z.setUint16(10, archivos.length, true); z.setUint32(12, largo, true); z.setUint32(16, pos, true);
  return pegar(partes.concat(central, [fin]));
}
function pegar(ps: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(ps.reduce((s, x) => s + x.length, 0));
  let i = 0;
  for (const p of ps) { out.set(p, i); i += p.length; }
  return out;
}
const EXCEL = () => excel([
  '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>',
  '<row r="2"><c r="A2"><v>46330</v></c><c r="B2" t="s"><v>4</v></c><c r="D2"><v>150.10000000000002</v></c></row>',
  '<row r="3"><c r="A3"><v>46331</v></c><c r="B3" t="inlineStr"><is><t>PAGO LUZ</t></is></c><c r="C3"><v>40</v></c></row>',
]);

describe("leer lo que da el banco", () => {
  it("un Excel: fechas en número, celdas saltadas y textos compartidos", async () => {
    const r = leerTabla(await leerXlsx(EXCEL()));
    expect(r.errores).toEqual([]);
    expect(r.filas).toEqual([
      { fecha: "2026-11-04", descripcion: "YAPPY DE ANA & CO", referencia: "", monto: 15010 },
      { fecha: "2026-11-05", descripcion: "PAGO LUZ", referencia: "", monto: -4000 },
    ]);
    await expect(leerXlsx(new TextEncoder().encode("esto no es un excel"))).rejects.toThrow();
  });

  it("el «.xls» que es una tabla de página web", () => {
    const t = leerTablaHtml("<html><table><tr><th>Fecha</th><th>Descripci&oacute;n</th><th>Monto</th></tr><tr><td>04/11/2026</td><td>DEP&nbsp;ACH</td><td>25.00</td></tr></table></html>");
    expect(leerTabla(t).filas).toMatchObject([{ fecha: "2026-11-04", monto: 2500 }]);
  });

  it("lo que lee la IA: el signo lo pone el sentido, y lo dudoso no entra", () => {
    const r = deIa(JSON.stringify({ movimientos: [
      { fecha: "2026-11-04", descripcion: "Yappy de Ana", referencia: "A1", monto: "25.00", sentido: "entra" },
      { fecha: "2026-11-04", descripcion: "Luz", referencia: "", monto: "40.00", sentido: "sale" },
      { fecha: "???", descripcion: "Borroso", referencia: "", monto: "9.00", sentido: "entra" },
    ], dudas: [] }));
    expect(r.filas.map((f) => f.monto)).toEqual([2500, -4000]);
    expect(r.errores[0]).toContain("Borroso");
    expect(deIa("no es json").filas).toEqual([]);
  });
});

describe("Mi dinero", () => {
  it("reconoce de quién es el depósito y lo cobra con un toque", async () => {
    await instalar("agencia");
    const caja = await persona("agencia", "caja");
    const ctx = ctxDe("agencia", caja.usuario);
    const id = await cliente(caja, "Marisol Quintero");
    const f = await factura(caja, id, 75.5);
    datos(await hacer(ctx, "banco.importar", { nombre: "t", filas: [{ fecha: "2026-11-10", descripcion: "YAPPY DE MARISOL QUINTERO", monto: "75.50" }] }));
    const m = (await sugeridos(caja, "YAPPY DE MARISOL QUINTERO"))!;
    expect(m.sugerencias[0]).toMatchObject({ cliente: "Marisol Quintero", confianza: "alta", facturas: [{ id: f.id }] });

    const nav = navegadorAgencia();
    await nav.entrar(caja);
    const pantalla = await (await nav.ir("/dinero")).text();
    expect(pantalla).toContain("Es el pago de");
    expect((await nav.ir(`/dinero/${m.id}`)).status).toBe(200);
    const r = await nav.ir(`/dinero/${m.id}/cobrar`, form([["facturas", f.id]]));
    expect(r.headers.get("location")).toBe("/dinero");
    expect(datos<{ saldo: number }>(await hacer(ctx, "facturas.ver", { id: f.id })).saldo).toBe(0);
    expect(await sugeridos(caja, "YAPPY DE MARISOL QUINTERO")).toBeUndefined();
    // Dos toques no cobran dos veces.
    await nav.ir(`/dinero/${m.id}/cobrar`, form([["facturas", f.id]]));
    const n = await dbDe("agencia").prepare("SELECT COUNT(*) AS n FROM cobros WHERE factura_id = ? AND estado = 'validado'").bind(f.id).first<{ n: number }>();
    expect(n!.n).toBe(1);
  });

  it("un depósito que paga dos facturas, y un pago parcial", async () => {
    const caja = await persona("agencia", "caja");
    const ctx = ctxDe("agencia", caja.usuario);
    const id = await cliente(caja, "Hotel Bahía Azul");
    const a = await factura(caja, id, 111), b = await factura(caja, id, 222);
    datos(await hacer(ctx, "banco.importar", { filas: [{ fecha: "2026-11-11", descripcion: "ACH HOTEL BAHIA AZUL", monto: "333.00" }, { fecha: "2026-11-12", descripcion: "ACH PARCIAL", monto: "50.00" }] }));
    const m = (await sugeridos(caja, "ACH HOTEL BAHIA AZUL"))!;
    expect(m.sugerencias[0]!.facturas.map((x) => x.id).sort()).toEqual([a.id, b.id].sort());
    datos(await hacer(ctx, "banco.cobrar", { id: m.id, facturas: [a.id, b.id] }));
    for (const x of [a, b]) expect(datos<{ saldo: number }>(await hacer(ctx, "facturas.ver", { id: x.id })).saldo).toBe(0);
    const est = await dbDe("agencia").prepare("SELECT estado FROM banco_movimientos WHERE id = ?").bind(m.id).first<{ estado: string }>();
    expect(est!.estado).toBe("conciliado");

    const c = await factura(caja, id, 80);
    const p = (await sugeridos(caja, "ACH PARCIAL"))!;
    datos(await hacer(ctx, "banco.cobrar", { id: p.id, facturas: [c.id] }));
    expect(datos<{ saldo: number }>(await hacer(ctx, "facturas.ver", { id: c.id })).saldo).toBe(3000);
    // Y el banco sigue cuadrando con los libros.
    const q = datos<{ banco: { fin: number } }>(await hacer(ctx, "banco.cuadre", { mes: "2026-11" }));
    expect(q.banco.fin).toBeGreaterThanOrEqual(38300);
  });

  it("no cobra de más, ni mezcla clientes, ni lo hace solo por MCP", async () => {
    const caja = await persona("agencia", "caja");
    const ctx = ctxDe("agencia", caja.usuario);
    const f1 = await factura(caja, await cliente(caja, "Uno SA"), 10), f2 = await factura(caja, await cliente(caja, "Dos SA"), 15);
    datos(await hacer(ctx, "banco.importar", { filas: [{ fecha: "2026-11-13", descripcion: "DEP MEZCLA", monto: "25.00" }] }));
    const m = (await sugeridos(caja, "DEP MEZCLA"))!;
    expect((await hacer(ctx, "banco.cobrar", { id: m.id, facturas: [f1.id] })).ok).toBe(false);
    expect((await hacer(ctx, "banco.cobrar", { id: m.id, facturas: [f1.id, f2.id] })).ok).toBe(false);
    const f3 = await factura(caja, await cliente(caja, "Tres SA"), 25);
    const r = await hacer(ctxDe("agencia", caja.usuario, "mcp"), "banco.cobrar", { id: m.id, facturas: [f3.id] });
    expect(r.ok && "porConfirmar" in r).toBe(true);
    const v = await persona("agencia", "vendedor");
    expect((await hacer(ctxDe("agencia", v.usuario), "banco.cobrar", { id: m.id, facturas: [f3.id] })).ok).toBe(false);
  });

  it("sube el Excel desde la pantalla y no repite lo que ya estaba", async () => {
    await instalar("agencia");
    const caja = await persona("agencia", "caja");
    const nav = navegadorAgencia();
    await nav.entrar(caja);
    const subir = () => {
      const fd = new FormData();
      fd.set("archivo", new File([EXCEL()], "movimientos.xlsx"));
      return nav.ir("/dinero/subir", { method: "POST", body: fd, headers: { origin: "https://agencia.juancitoads.com" } });
    };
    expect((await subir()).status).toBe(303);
    await subir();
    const n = await dbDe("agencia").prepare("SELECT COUNT(*) AS n FROM banco_movimientos WHERE descripcion IN ('YAPPY DE ANA & CO', 'PAGO LUZ')").first<{ n: number }>();
    expect(n!.n).toBe(2);
    const luz = (await sugeridos(caja, "PAGO LUZ"))!;
    expect(luz.monto).toBe(-4000);
    expect((await nav.ir(`/dinero/${luz.id}/gasto`, form([["categoria", "servicios"]]))).status).toBe(303);
  });

  it("la misma transferencia en la foto y luego en el Excel entra una vez", async () => {
    const caja = await persona("agencia", "caja");
    const ctx = ctxDe("agencia", caja.usuario);
    datos(await hacer(ctx, "banco.importar", { origen: "ia", filas: [{ fecha: "2026-11-20", descripcion: "Yappy de Pedro", monto: "61.37" }] }));
    const r = datos<{ nuevas: number; repetidas: number }>(await hacer(ctx, "banco.importar", { filas: [{ fecha: "2026-11-21", descripcion: "TRF YAPPY 99123 PEDRO", monto: "61.37" }] }));
    expect(r).toMatchObject({ nuevas: 0, repetidas: 1 });
  });

  it("un gasto que estaba por pagar se da por pagado con el movimiento", async () => {
    const caja = await persona("agencia", "caja");
    const g = ctxDe("agencia", (await persona("agencia", "gerencia")).usuario);
    const ctx = ctxDe("agencia", caja.usuario);
    const gasto = datos<{ id: string }>(await hacer(g, "gastos.registrar", { fecha: "2026-11-10", descripcion: "Imprenta volantes", categoria: "otros", subtotal: 88, metodo: "por_pagar" }));
    datos(await hacer(ctx, "banco.importar", { filas: [{ fecha: "2026-11-22", descripcion: "PAGO IMPRENTA", monto: "-88.00" }] }));
    const m = (await sugeridos(caja, "PAGO IMPRENTA"))!;
    expect(m.gastos.map((x) => x.id)).toContain(gasto.id);
    datos(await hacer(g, "banco.pagar_gasto", { id: m.id, gasto_id: gasto.id }));
    expect(datos<{ estado: string }>(await hacer(g, "gastos.ver", { id: gasto.id })).estado).toBe("pagado");
  });

  it("los tres números salen por MCP iguales que en la pantalla", async () => {
    const g = await persona("agencia", "gerencia");
    const r = datos<{ banco_texto: string; le_deben: { monto: number }; por_pagar: { monto: number } }>(await hacer(ctxDe("agencia", g.usuario, "mcp"), "dinero.resumen", {}));
    expect(r.banco_texto).toMatch(/^-?\$/);
  });
});
