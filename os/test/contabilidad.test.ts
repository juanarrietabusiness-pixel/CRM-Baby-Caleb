import { describe, expect, it } from "vitest";
import { ctxDe, dbDe, hacer, mcp, persona, type Persona } from "./ayuda";
import type { Resultado } from "../src/acciones/ejecutar";
import { leerExtracto, leerMonto } from "../src/contabilidad/extracto";
import { calcularRenta } from "../src/contabilidad/reportes";

const AG = "https://agencia.juancitoads.com";

function datos<T = Record<string, unknown>>(r: Resultado): T {
  if (!r.ok) throw new Error(`falló: ${r.mensaje}`);
  if ("porConfirmar" in r) throw new Error(`quedó por confirmar: ${r.porConfirmar.resumen}`);
  return r.datos as T;
}

async function cliente(p: Persona, nombre: string) {
  return datos<{ id: string }>(await hacer(ctxDe("agencia", p.usuario), "contactos.crear", { nombre, es_cliente: true, nombre_confirmado: true })).id;
}

async function equipo() {
  const admin = await persona("agencia", "administrador");
  const gerencia = await persona("agencia", "gerencia");
  const caja = await persona("agencia", "caja");
  const contador = await persona("agencia", "contador");
  const vendedor = await persona("agencia", "vendedor");
  return { admin, gerencia, caja, contador, vendedor };
}

type Cuadre = {
  cuadra: boolean;
  motivos: string[];
  utilidad: number;
  puente: { utilidad: number; itbms: number; por_cobrar: number; por_pagar: number; otros: number; cambio_dinero: number };
  banco: { inicio: number; fin: number };
  extracto: { neto: number; pendientes: number; conciliados: number };
  diferencia_extracto: number | null;
};

describe("Fase 2 · Listo cuando: el CUFE (simulado) funciona y la utilidad cuadra con el banco", () => {
  it("enero de la agencia: igualas con CUFE, cobros, gastos, extracto conciliado y cuadre", async () => {
    const t = await equipo();
    const db = dbDe("agencia");
    await db.prepare("UPDATE empresa SET ruc = '155000000-2-2026', dv = '55' WHERE id = 1").run();
    const adm = ctxDe("agencia", t.admin.usuario);
    const g = ctxDe("agencia", t.gerencia.usuario);
    const cj = ctxDe("agencia", t.caja.usuario);
    const ct = ctxDe("agencia", t.contador.usuario);

    // Factura electrónica: el PAC simulado, al publicar.
    const fe = datos<{ proveedor: string; automatico: boolean }>(await hacer(adm, "fe.configurar", { proveedor: "simulado", ambiente: "pruebas", automatico: true }));
    expect(fe).toMatchObject({ proveedor: "simulado", automatico: true });

    // Saldo inicial del banco: aporte de capital (asiento manual).
    const inicial = datos<{ numero: string }>(await hacer(ct, "contabilidad.asiento_manual", {
      fecha: "2027-01-01",
      concepto: "Capital inicial depositado en el banco",
      partidas: [{ cuenta: "1102", debe: 1000 }, { cuenta: "3101", haber: 1000 }],
    }));
    expect(inicial.numero).toMatch(/^AS-\d{6}$/);

    // Montos de PRUEBA: los reales los carga la agencia.
    const servicio = datos<{ id: string }>(await hacer(g, "articulos.crear", { nombre: "Iguala mensual de prueba", tipo: "iguala", precio: 400, periodicidad: "mensual" })).id;
    const nombres = ["D'CASA", "Baby Caleb", "Feria del Lente", "Rofer", "57DMC"];
    const precios = [500, 450, 400, 350, 300];
    const clientes: string[] = [];
    for (const [i, n] of nombres.entries()) {
      const cid = await cliente(t.gerencia, `${n} ${Date.now()}`);
      clientes.push(cid);
      datos(await hacer(g, "igualas.crear", { contacto_id: cid, articulo_id: servicio, precio: precios[i], inicio: "2027-01" }));
    }
    datos(await hacer(g, "igualas.facturar_mes", { periodo: "2027-01", fecha: "2027-01-02" }));
    const borradores = [] as string[];
    for (const cid of clientes) {
      const f = await db.prepare("SELECT id FROM facturas WHERE contacto_id = ? AND periodo = '2027-01'").bind(cid).first<{ id: string }>();
      borradores.push(f!.id);
    }
    const lote = datos<{ publicadas: unknown[]; fallidas: unknown[] }>(await hacer(g, "facturas.publicar_lote", { ids: borradores }));
    expect(lote.fallidas).toEqual([]);

    // Cada factura salió con su CUFE simulado: ya no es comprobante.
    for (const fid of borradores) {
      const f = datos<{ cufe: string; fe_estado: string; es_comprobante: boolean }>(await hacer(cj, "facturas.ver", { id: fid }));
      expect(f.fe_estado).toBe("simulada");
      expect(f.cufe).toMatch(/^SIM-FE01-[0-9A-F]{40}$/);
      expect(f.es_comprobante).toBe(false);
    }

    // Y cada una ya está asentada: CxC contra ingresos por servicios e ITBMS.
    const emision = await db
      .prepare("SELECT a.numero, a.tipo FROM asientos a WHERE a.origen_tipo = 'factura' AND a.origen_id = ?")
      .bind(borradores[0])
      .all<{ numero: string; tipo: string }>();
    expect(emision.results.length).toBe(1);
    const lineas = await db
      .prepare("SELECT l.cuenta, l.debe, l.haber FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id WHERE a.origen_id = ? ORDER BY l.orden")
      .bind(borradores[0])
      .all<{ cuenta: string; debe: number; haber: number }>();
    expect(lineas.results).toEqual([
      { cuenta: "1110", debe: 53500, haber: 0 },
      { cuenta: "2110", debe: 0, haber: 3500 },
      { cuenta: "4102", debe: 0, haber: 50000 },
    ]);

    // Cobros por transferencia, cada uno con su referencia.
    for (const [i, fid] of borradores.entries()) {
      const total = precios[i]! * 107;
      const k = datos<{ estado: string }>(await hacer(cj, "cobros.registrar", { factura_id: fid, monto: (total / 100).toFixed(2), metodo: "transferencia", referencia: `TRF-${9100 + i}`, fecha: `2027-01-1${i}` }));
      expect(k.estado).toBe("validado");
    }

    // Gastos: dos pagados por el banco y uno a crédito.
    datos(await hacer(cj, "gastos.registrar", { fecha: "2027-01-15", categoria: "software", descripcion: "Suscripción de diseño", subtotal: 50, con_itbms: true, metodo: "transferencia", factura_proveedor: "SW-1" }));
    datos(await hacer(cj, "gastos.registrar", { fecha: "2027-01-20", categoria: "publicidad", descripcion: "Pauta en redes", subtotal: 200, metodo: "tarjeta" }));
    datos(await hacer(cj, "gastos.registrar", { fecha: "2027-01-25", categoria: "honorarios", descripcion: "Contador de enero", subtotal: 100, metodo: "por_pagar" }));

    // El extracto del banco (como lo descarga la banca en línea).
    const csv = [
      "Fecha;Descripción;Referencia;Débito;Crédito;Saldo",
      "01/01/2027;DEPOSITO CAPITAL;;;1,000.00;1,000.00",
      ...precios.map((p, i) => `1${i}/01/2027;TRANSF RECIBIDA TRF-${9100 + i};TRF-${9100 + i};;${(p * 1.07).toFixed(2)};`),
      "15/01/2027;PAGO SUSCRIPCION;SW-1;53.50;;",
      "21/01/2027;CONSUMO TARJETA PAUTA;;200.00;;",
      "31/01/2027;COMISION ACH;;5.00;;",
      "31/01/2027;SALDO FINAL;;;;2,881.50",
    ].join("\n");
    const imp = datos<{ nuevas: number; repetidas: number; conciliados_solos: number }>(await hacer(cj, "banco.importar", { nombre: "Enero 2027", csv }));
    expect(imp.nuevas).toBe(9);
    expect(imp.conciliados_solos).toBe(8);
    // Cargarlo otra vez no repite nada.
    const otra = datos<{ nuevas: number; repetidas: number }>(await hacer(cj, "banco.importar", { nombre: "Enero 2027 otra vez", csv }));
    expect(otra).toMatchObject({ nuevas: 0, repetidas: 9 });

    // Antes de resolver la comisión, no cuadra (y dice por qué).
    let cuadre = datos<Cuadre>(await hacer(ct, "banco.cuadre", { mes: "2027-01", saldo_extracto: "2881.50" }));
    expect(cuadre.cuadra).toBe(false);
    expect(cuadre.motivos.join(" ")).toMatch(/1 movimiento del banco sin conciliar/);

    // La comisión no estaba en los libros: se registra como gasto desde el banco.
    const comision = await db.prepare("SELECT id FROM banco_movimientos WHERE descripcion = 'COMISION ACH'").first<{ id: string }>();
    const rg = datos<{ movimiento: { estado: string } }>(await hacer(cj, "banco.registrar_gasto", { id: comision!.id, categoria: "bancarios", descripcion: "Comisión ACH de enero" }));
    expect(rg.movimiento.estado).toBe("conciliado");

    // Ahora sí: la utilidad cuadra con el banco.
    cuadre = datos<Cuadre>(await hacer(ct, "banco.cuadre", { mes: "2027-01", saldo_extracto: "2881.50" }));
    expect(cuadre.motivos).toEqual([]);
    expect(cuadre.cuadra).toBe(true);
    expect(cuadre.banco).toMatchObject({ inicio: 0, fin: 288150 });
    expect(cuadre.extracto.neto).toBe(288150);
    expect(cuadre.diferencia_extracto).toBe(0);
    // Utilidad = 2 000 de ingresos − (50 + 200 + 100 + 5) de gastos.
    expect(cuadre.utilidad).toBe(164500);
    // El puente: utilidad + ITBMS por pagar + lo que se debe al contador + el capital = lo que subió el banco.
    expect(cuadre.puente).toEqual({ utilidad: 164500, itbms: 13650, por_cobrar: 0, por_pagar: 10000, otros: 100000, cambio_dinero: 288150 });

    // Los estados dicen lo mismo, y el balance cuadra.
    const er = datos<{ ventas_netas: number; total_gastos: number; utilidad: number }>(await hacer(ct, "contabilidad.estado_resultados", { mes: "2027-01" }));
    expect(er).toMatchObject({ ventas_netas: 200000, total_gastos: 35500, utilidad: 164500 });
    const bal = datos<{ diferencia: number; comprobacion: { cuadra: boolean } }>(await hacer(ct, "contabilidad.balance", { hasta: "2027-01-31" }));
    expect(bal.diferencia).toBe(0);
    expect(bal.comprobacion.cuadra).toBe(true);

    // ITBMS de enero: 140.00 cobrado − 3.50 pagado = 136.50 para la DGI.
    const itbms = datos<{ debito: number; credito: number; a_pagar: number; ventas_gravadas: number; pagado: unknown }>(await hacer(ct, "impuestos.itbms", { mes: "2027-01" }));
    expect(itbms).toMatchObject({ debito: 14000, credito: 350, a_pagar: 13650, ventas_gravadas: 200000, pagado: null });
    const pago = datos<{ pagado: { numero: string } | null }>(await hacer(ct, "impuestos.pagar_itbms", { mes: "2027-01", fecha: "2027-02-10" }));
    expect(pago.pagado?.numero).toMatch(/^AS-/);
    const dos = await hacer(ct, "impuestos.pagar_itbms", { mes: "2027-01", fecha: "2027-02-11" });
    expect(dos.ok).toBe(false);
    // Lo ya declarado de enero no cambia con el pago.
    const despues = datos<{ a_pagar: number }>(await hacer(ct, "impuestos.itbms", { mes: "2027-01" }));
    expect(despues.a_pagar).toBe(13650);

    // Renta del año (persona jurídica: 25 % de la renta neta).
    const renta = datos<{ ingresos: number; costos_gastos: number; renta_neta: number; impuesto: number; fuente: string }>(await hacer(ct, "impuestos.renta", { anio: "2027" }));
    expect(renta.ingresos).toBeGreaterThanOrEqual(200000);
    expect(renta.impuesto).toBe(Math.round(renta.renta_neta * 0.25));
    expect(renta.fuente).toMatch(/Código Fiscal/);

    // Estadísticas del año: enero con sus ventas sin ITBMS.
    const est = datos<{ meses: { ventas: number; cobrado: number }[]; clientes: { contacto_id: string }[] }>(await hacer(ct, "estadisticas.resumen", { anio: "2027" }));
    expect(est.meses[0]!.ventas).toBe(200000);
    expect(est.meses[0]!.cobrado).toBe(214000);
    expect(est.clientes.some((c) => c.contacto_id === clientes[0])).toBe(true);

    // Un vendedor no ve los libros.
    const v = await hacer(ctxDe("agencia", t.vendedor.usuario), "contabilidad.estado_resultados", { mes: "2027-01" });
    expect(v.ok).toBe(false);
  });
});

describe("la contabilidad no se edita: se corrige con reversos", () => {
  it("cuadra o no entra; no se cambia ni se borra; anular y corregir dejan su reverso; números sin huecos", async () => {
    const t = await equipo();
    const db = dbDe("agencia");
    const g = ctxDe("agencia", t.gerencia.usuario);
    const ct = ctxDe("agencia", t.contador.usuario);

    // A mano, si no cuadra, no entra.
    const mal = await hacer(ct, "contabilidad.asiento_manual", { fecha: "2027-02-01", concepto: "No cuadra", partidas: [{ cuenta: "1101", debe: 10 }, { cuenta: "3101", haber: 9 }] });
    expect(mal.ok).toBe(false);
    if (!mal.ok) expect(mal.mensaje).toMatch(/No cuadra/);
    // Y la base tampoco lo deja, aunque alguien escriba SQL.
    await expect(
      db.batch([
        db.prepare("INSERT INTO asiento_lineas (id, asiento_id, orden, fecha, cuenta, debe, haber) VALUES ('x1', 'asx', 0, '2027-02-01', '1101', 1000, 0)"),
        db.prepare("INSERT INTO asiento_lineas (id, asiento_id, orden, fecha, cuenta, debe, haber) VALUES ('x2', 'asx', 1, '2027-02-01', '3101', 0, 900)"),
        db.prepare("INSERT INTO asientos (id, numero, fecha, concepto, origen_tipo, origen_id, evento, version, tipo, huella, total, creado_en) VALUES ('asx', 'AS-X', '2027-02-01', 'x', 'manual', 'asx', 'manual', 1, 'asiento', 'h', 1000, 0)"),
      ]),
    ).rejects.toThrow(/no cuadra/);
    const uno_ = await db.prepare("SELECT id FROM asiento_lineas LIMIT 1").first<{ id: string }>();
    await expect(db.prepare("UPDATE asiento_lineas SET debe = debe + 1 WHERE id = ?").bind(uno_!.id).run()).rejects.toThrow(/no cambia/);
    await expect(db.prepare("DELETE FROM asientos").run()).rejects.toThrow(/no se borran/);
    await expect(db.prepare("UPDATE asientos SET total = total + 1").run()).rejects.toThrow(/no cambia/);

    // Anular una factura deja el reverso de su asiento.
    const cid = await cliente(t.gerencia, `Cliente anulado ${Date.now()}`);
    const b = datos<{ id: string }>(await hacer(g, "facturas.crear_borrador", { contacto_id: cid, fecha: "2027-02-03", lineas: [{ descripcion: "Diseño", precio: 100, cantidad: 1 }] }));
    datos(await hacer(g, "facturas.publicar", { id: b.id }));
    datos(await hacer(g, "facturas.anular", { id: b.id, motivo: "Se facturó al cliente equivocado" }));
    const versiones = await db.prepare("SELECT tipo, revertido, version FROM asientos WHERE origen_tipo = 'factura' AND origen_id = ? ORDER BY version").bind(b.id).all<{ tipo: string; revertido: number; version: number }>();
    expect(versiones.results).toEqual([{ tipo: "asiento", revertido: 1, version: 1 }, { tipo: "reverso", revertido: 0, version: 2 }]);
    const cxc = await db.prepare("SELECT COALESCE(SUM(debe - haber), 0) AS s FROM asiento_lineas WHERE cuenta = '1110' AND contacto_id = ?").bind(cid).first<{ s: number }>();
    expect(cxc?.s).toBe(0);

    // Corregir un gasto: se revierte lo anterior y se asienta lo nuevo.
    const cj = ctxDe("agencia", t.caja.usuario);
    const gas = datos<{ id: string }>(await hacer(cj, "gastos.registrar", { fecha: "2027-02-05", categoria: "materiales", descripcion: "Papel", subtotal: 10, metodo: "efectivo" }));
    datos(await hacer(ct, "gastos.actualizar", { id: gas.id, subtotal: 12, categoria: "otros" }));
    const vigentes = await db
      .prepare("SELECT a.evento, l.cuenta, l.debe FROM asientos a JOIN asiento_lineas l ON l.asiento_id = a.id WHERE a.origen_id = ? AND a.tipo = 'asiento' AND a.revertido = 0 AND l.debe > 0 ORDER BY a.evento, l.cuenta")
      .bind(gas.id)
      .all<{ evento: string; cuenta: string; debe: number }>();
    expect(vigentes.results).toEqual([{ evento: "pago", cuenta: "2101", debe: 1200 }, { evento: "provision", cuenta: "6199", debe: 1200 }]);
    const neto = await db.prepare("SELECT COALESCE(SUM(l.debe - l.haber), 0) AS s FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id WHERE a.origen_id = ? AND l.cuenta = '6109'").bind(gas.id).first<{ s: number }>();
    expect(neto?.s).toBe(0);
    // Pasar la contabilidad otra vez no cambia nada.
    const pasada = datos<{ asentados: number; errores: string[] }>(await hacer(ct, "contabilidad.poner_al_dia", {}));
    expect(pasada).toMatchObject({ asentados: 0, errores: [] });

    // Los números no tienen huecos.
    const nums = (await db.prepare("SELECT numero FROM asientos").all<{ numero: string }>()).results.map((r) => Number(r.numero.slice(3))).sort((a, b) => a - b);
    for (let i = 1; i < nums.length; i++) expect(nums[i]).toBe(nums[i - 1]! + 1);

    // Un periodo cerrado ya no recibe asientos (ni a mano ni por SQL).
    datos(await hacer(cj, "gastos.registrar", { fecha: "2026-06-10", categoria: "transporte", descripcion: "Taxi", subtotal: 8, metodo: "efectivo" }));
    datos(await hacer(ctxDe("agencia", t.admin.usuario), "periodo.cerrar", { hasta: "2026-06-30" }));
    const cerrado = await hacer(ct, "contabilidad.asiento_manual", { fecha: "2026-06-15", concepto: "Tarde", partidas: [{ cuenta: "1101", debe: 1 }, { cuenta: "3101", haber: 1 }] });
    expect(cerrado.ok).toBe(false);
    await expect(
      db.batch([
        db.prepare("INSERT INTO asiento_lineas (id, asiento_id, orden, fecha, cuenta, debe, haber) VALUES ('y1', 'asy', 0, '2026-06-20', '1101', 100, 0)"),
        db.prepare("INSERT INTO asiento_lineas (id, asiento_id, orden, fecha, cuenta, debe, haber) VALUES ('y2', 'asy', 1, '2026-06-20', '3101', 0, 100)"),
        db.prepare("INSERT INTO asientos (id, numero, fecha, concepto, origen_tipo, origen_id, evento, version, tipo, huella, total, creado_en) VALUES ('asy', 'AS-Y', '2026-06-20', 'y', 'manual', 'asy', 'manual', 1, 'asiento', 'h', 100, 0)"),
      ]),
    ).rejects.toThrow(/periodo cerrado/);
    // El taxi de junio quedó asentado antes de cerrar.
    const taxi = await db.prepare("SELECT COUNT(*) AS n FROM asientos WHERE fecha = '2026-06-10' AND origen_tipo = 'gasto'").first<{ n: number }>();
    expect(taxi?.n).toBe(2);

    // Solo se revierten a mano los asientos manuales, de banco y de ITBMS.
    const deFactura = await db.prepare("SELECT id FROM asientos WHERE origen_tipo = 'factura' LIMIT 1").first<{ id: string }>();
    const no = await hacer(ct, "contabilidad.asiento_revertir", { id: deFactura!.id, motivo: "Probar que no se puede" });
    expect(no.ok).toBe(false);
  });
});

describe("factura electrónica: sin CUFE es comprobante", () => {
  it("un PAC real sin credenciales deja el comprobante; el simulado da CUFE; las credenciales no van por MCP", async () => {
    const t = await equipo();
    const adm = ctxDe("agencia", t.admin.usuario);
    const g = ctxDe("agencia", t.gerencia.usuario);
    datos(await hacer(adm, "fe.configurar", { proveedor: "facturafacil", ambiente: "pruebas", automatico: true }));
    const cid = await cliente(t.gerencia, `Cliente FE ${Date.now()}`);
    const b = datos<{ id: string }>(await hacer(g, "facturas.crear_borrador", { contacto_id: cid, fecha: "2027-03-02", lineas: [{ descripcion: "Sesión de fotos", precio: 80, cantidad: 1 }] }));
    const f = datos<{ cufe: string | null; fe_estado: string; es_comprobante: boolean; fe_detalle: string }>(await hacer(g, "facturas.publicar", { id: b.id }));
    expect(f).toMatchObject({ cufe: null, fe_estado: "sin_enviar", es_comprobante: true });
    expect(f.fe_detalle).toMatch(/credenciales/);
    const reintento = datos<{ ok: boolean; mensaje: string }>(await hacer(g, "facturas.emitir_fe", { id: b.id }));
    expect(reintento.ok).toBe(false);
    const estado = datos<{ proveedor: string; tiene_credenciales: boolean; sin_cufe: number }>(await hacer(g, "fe.estado", {}));
    expect(estado).toMatchObject({ proveedor: "facturafacil", tiene_credenciales: false });
    expect(estado.sin_cufe).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(estado)).not.toMatch(/credenciales"\s*:\s*"/);

    // Las credenciales del PAC no se escriben por MCP.
    const porMcp = await hacer({ ...adm, canal: "mcp" }, "fe.configurar", { proveedor: "facturafacil", clave: "secreta" });
    expect(porMcp.ok).toBe(false);
    // En el panel sí, y quedan cifradas.
    datos(await hacer(adm, "fe.configurar", { proveedor: "facturafacil", usuario: "agencia", clave: "secreta-de-prueba" }));
    const ajustes = await dbDe("agencia").prepare("SELECT ajustes FROM empresa WHERE id = 1").first<{ ajustes: string }>();
    expect(ajustes!.ajustes).not.toContain("secreta-de-prueba");

    // Con el simulado, el mismo documento recibe su CUFE (y la nota de crédito el suyo).
    datos(await hacer(adm, "fe.configurar", { proveedor: "simulado" }));
    const ok = datos<{ ok: boolean; factura: { cufe: string; es_comprobante: boolean } }>(await hacer(g, "facturas.emitir_fe", { id: b.id }));
    expect(ok.ok).toBe(true);
    expect(ok.factura.cufe).toMatch(/^SIM-FE01-/);
    expect(ok.factura.es_comprobante).toBe(false);
    const nc = datos<{ cufe: string; numero: string }>(await hacer(g, "facturas.nota_credito", { factura_id: b.id, motivo: "Descuento acordado después" , lineas: [{ descripcion: "Descuento", precio: 10, cantidad: 1 }] }));
    expect(nc.cufe).toMatch(/^SIM-FE04-/);
    // La nota de crédito también quedó asentada (resta de los ingresos).
    const ncAs = await dbDe("agencia").prepare("SELECT l.cuenta, l.debe, l.haber FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id WHERE a.origen_tipo = 'factura' AND a.origen_id = (SELECT id FROM facturas WHERE numero = ?) ORDER BY l.orden").bind(nc.numero).all<{ cuenta: string; debe: number; haber: number }>();
    expect(ncAs.results).toEqual([
      { cuenta: "2110", debe: 70, haber: 0 },
      { cuenta: "4190", debe: 1000, haber: 0 },
      { cuenta: "1110", debe: 0, haber: 1070 },
    ]);
  });
});

describe("el extracto y la renta", () => {
  it("lee los formatos de banco más comunes", () => {
    expect(leerMonto("1,234.56")).toBe(123456);
    expect(leerMonto("(12.00)")).toBe(-1200);
    expect(leerMonto("1.234,56")).toBe(123456);
    expect(leerMonto("B/. 50.00")).toBe(5000);
    expect(leerMonto("-7")).toBe(-700);
    const a = leerExtracto("Fecha,Concepto,Monto\n2027-01-05,\"Pago, cliente\",100.00\n06/01/2027,Cargo,-2.50\n,Totales,97.50");
    expect(a.filas).toEqual([
      { fecha: "2027-01-05", descripcion: "Pago, cliente", referencia: "", monto: 10000 },
      { fecha: "2027-01-06", descripcion: "Cargo", referencia: "", monto: -250 },
    ]);
    expect(leerExtracto("nada que ver").filas).toEqual([]);
  });

  it("calcula la renta con la tabla de Panamá", () => {
    // Persona natural: 0 hasta 11 000; 15 % hasta 50 000; 5 850 + 25 % de ahí en adelante.
    expect(calcularRenta("natural", 1_100_000, 0).impuesto).toBe(0);
    expect(calcularRenta("natural", 3_000_000, 0).impuesto).toBe(285_000);
    expect(calcularRenta("natural", 6_000_000, 0).impuesto).toBe(835_000);
    // Persona jurídica: 25 %; con más de 1.5 millones, el CAIR si sale mayor.
    expect(calcularRenta("juridica", 10_000_000, 6_000_000)).toMatchObject({ impuesto: 1_000_000, metodo: "Tradicional" });
    expect(calcularRenta("juridica", 200_000_000, 199_000_000)).toMatchObject({ impuesto: 2_335_000, metodo: "CAIR" });
  });
});

describe("todo tiene su herramienta MCP", () => {
  it("las de contabilidad, banco, impuestos, factura electrónica y estadísticas", async () => {
    const admin = await persona("agencia", "administrador");
    const r = await hacer(ctxDe("agencia", admin.usuario), "llaves.crear", { nombre: "Contador por MCP", usuario_id: admin.usuario.id });
    const llave = datos<{ llave: string }>(r).llave;
    const lista = await mcp(AG, llave, "tools/list");
    const nombres = (lista.cuerpo?.result?.tools ?? []).map((x) => x.name);
    for (const n of [
      "contabilidad_estado_resultados", "contabilidad_balance", "contabilidad_cuentas", "contabilidad_mayor", "contabilidad_asientos", "contabilidad_asiento_ver",
      "contabilidad_asiento_manual", "contabilidad_asiento_revertir", "contabilidad_poner_al_dia", "contabilidad_ajustes",
      "banco_importar", "banco_movimientos", "banco_movimiento", "banco_conciliar", "banco_desconciliar", "banco_ignorar", "banco_registrar_gasto", "banco_otra_cuenta", "banco_cuadre",
      "impuestos_itbms", "impuestos_itbms_anio", "impuestos_pagar_itbms", "impuestos_renta",
      "fe_estado", "fe_configurar", "facturas_emitir_fe", "estadisticas_resumen",
    ]) expect(nombres, n).toContain(n);
    // Un asiento manual pedido por MCP queda por confirmar.
    const pedido = await mcp(AG, llave, "tools/call", { name: "contabilidad_asiento_manual", arguments: { fecha: "2027-04-01", concepto: "Por MCP", partidas: [{ cuenta: "1101", debe: 1 }, { cuenta: "3101", haber: 1 }] } });
    expect(pedido.cuerpo?.result?.content?.[0]?.text ?? "").toMatch(/POR CONFIRMAR/);
  });
});
