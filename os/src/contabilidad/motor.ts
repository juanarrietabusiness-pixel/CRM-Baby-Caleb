/**
 * La contabilidad automática.
 *
 * Cada documento (factura, nota de crédito, cobro, gasto) sabe qué asientos
 * le tocan según su estado de AHORA («lo deseado»). El motor compara eso con
 * lo último que se asentó para cada evento del documento y, si cambió, deja
 * el reverso de lo anterior y el asiento nuevo, en una sola transacción.
 *
 * Así no hay que acordarse de asentar en cada acción: después de cada cambio
 * (y cada noche, por si acaso) `asentarPendientes` pone la contabilidad al
 * día. Lo que no cambió no se toca, y la llave única de la base impide que
 * dos procesos a la vez asienten lo mismo dos veces.
 */
import type { Ctx } from "../nucleo/contexto";
import { id as nuevoId, todos, uno } from "../nucleo/db";
import { sha256 } from "../seguridad/cripto";
import { NUMERO_TOMADO, subirContador } from "../nucleo/secuencias";
import { CUENTA, cuentaDeDinero, cuentaDeGasto, cuentaDeIngreso } from "./plan";

export interface Partida {
  cuenta: string;
  debe: number;
  haber: number;
  contacto_id?: string | null;
  detalle?: string;
}

export interface Deseado {
  evento: string;
  fecha: string;
  concepto: string;
  partidas: Partida[];
}

interface Ultimo {
  id: string;
  numero: string;
  evento: string;
  version: number;
  tipo: "asiento" | "reverso";
  huella: string;
  fecha: string;
}

/** Quita líneas en cero y junta las de la misma cuenta, lado y contacto. */
export function compactar(partidas: Partida[]): Partida[] {
  const m = new Map<string, Partida>();
  for (const p of partidas) {
    const neto = p.debe - p.haber;
    if (neto === 0) continue;
    const lado = neto > 0 ? "D" : "H";
    const k = `${p.cuenta}|${lado}|${p.contacto_id ?? ""}`;
    const v = Math.abs(neto);
    const ya = m.get(k);
    if (ya) {
      if (lado === "D") ya.debe += v;
      else ya.haber += v;
    } else {
      m.set(k, { cuenta: p.cuenta, debe: lado === "D" ? v : 0, haber: lado === "H" ? v : 0, contacto_id: p.contacto_id ?? null, detalle: p.detalle ?? "" });
    }
  }
  // Primero el debe, después el haber, como se escribe un asiento a mano.
  return [...m.values()].sort((a, b) => (b.debe > 0 ? 1 : 0) - (a.debe > 0 ? 1 : 0) || a.cuenta.localeCompare(b.cuenta));
}

/** La huella dice si lo asentado sigue igual: fecha y partidas (no el texto). */
export async function huellaDe(d: Pick<Deseado, "fecha" | "partidas">): Promise<string> {
  const p = compactar(d.partidas).map((x) => [x.cuenta, x.debe, x.haber, x.contacto_id ?? ""]);
  p.sort((a, b) => String(a).localeCompare(String(b)));
  return (await sha256(JSON.stringify([d.fecha, p]))).slice(0, 32);
}

export interface NuevoAsiento {
  id?: string;
  fecha: string;
  concepto: string;
  origen_tipo: string;
  origen_id: string;
  evento: string;
  version: number;
  tipo: "asiento" | "reverso";
  huella: string;
  partidas: Partida[];
}

/**
 * Las sentencias que guardan un asiento: sube el contador, las líneas y, al
 * final, la cabecera (la base revisa ahí que cuadre). Devuelve también los
 * ids de las líneas, por si hay que conciliar una con el banco en el mismo batch.
 */
export function sentenciasAsiento(ctx: Pick<Ctx, "db" | "usuario" | "ahora">, a: NuevoAsiento, quien = "Contabilidad automática") {
  const aid = a.id ?? nuevoId("as");
  const partidas = compactar(a.partidas);
  const total = partidas.reduce((s, p) => s + p.debe, 0);
  const lineas = partidas.map((p) => ({ ...p, id: nuevoId("asl") }));
  const st: D1PreparedStatement[] = [
    subirContador(ctx.db, "asiento"),
    ...lineas.map((p, i) =>
      ctx.db
        .prepare("INSERT INTO asiento_lineas (id, asiento_id, orden, fecha, cuenta, debe, haber, contacto_id, detalle) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(p.id, aid, i, a.fecha, p.cuenta, p.debe, p.haber, p.contacto_id ?? null, p.detalle ?? ""),
    ),
    ctx.db
      .prepare(
        `INSERT INTO asientos (id, numero, fecha, concepto, origen_tipo, origen_id, evento, version, tipo, huella, total, creado_por, quien, creado_en)
         VALUES (?, ${NUMERO_TOMADO}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(aid, "asiento", a.fecha, a.concepto.slice(0, 300), a.origen_tipo, a.origen_id, a.evento, a.version, a.tipo, a.huella, total, ctx.usuario.id, quien, ctx.ahora),
  ];
  return { id: aid, lineas, sentencias: st };
}

async function ultimos(db: D1Database, origenTipo: string, origenId: string): Promise<Map<string, Ultimo>> {
  const filas = await todos<Ultimo>(
    db,
    `SELECT a.id, a.numero, a.evento, a.version, a.tipo, a.huella, a.fecha FROM asientos a
     WHERE a.origen_tipo = ? AND a.origen_id = ?
       AND a.version = (SELECT MAX(b.version) FROM asientos b WHERE b.origen_tipo = a.origen_tipo AND b.origen_id = a.origen_id AND b.evento = a.evento)`,
    origenTipo,
    origenId,
  );
  return new Map(filas.map((f) => [f.evento, f]));
}

/** Las sentencias que revierten un asiento vigente (y sueltan su conciliación con el banco). */
export async function sentenciasReverso(ctx: Pick<Ctx, "db" | "usuario" | "ahora">, u: Pick<Ultimo, "id" | "numero" | "fecha" | "version" | "evento">, origenTipo: string, origenId: string, motivo: string, quien?: string) {
  const lineas = await todos<Partida>(ctx.db, "SELECT cuenta, debe, haber, contacto_id, detalle FROM asiento_lineas WHERE asiento_id = ? ORDER BY orden", u.id);
  const r = sentenciasAsiento(
    ctx,
    {
      fecha: u.fecha,
      concepto: `Reverso de ${u.numero}: ${motivo}`,
      origen_tipo: origenTipo,
      origen_id: origenId,
      evento: u.evento,
      version: u.version + 1,
      tipo: "reverso",
      huella: `reverso:${u.id}`,
      partidas: lineas.map((l) => ({ ...l, debe: l.haber, haber: l.debe })),
    },
    quien,
  );
  return [
    ...r.sentencias,
    ctx.db.prepare("UPDATE asientos SET revertido = 1 WHERE id = ? AND revertido = 0").bind(u.id),
    ctx.db
      .prepare("UPDATE banco_movimientos SET estado = 'pendiente', linea_id = NULL, conciliado_por = NULL, quien = NULL, conciliado_en = NULL WHERE linea_id IN (SELECT id FROM asiento_lineas WHERE asiento_id = ?1) OR id IN (SELECT movimiento_id FROM banco_lineas WHERE linea_id IN (SELECT id FROM asiento_lineas WHERE asiento_id = ?1))")
      .bind(u.id),
    // Un depósito que pagaba varias facturas: si se cae una, se sueltan todas sus partidas.
    ctx.db
      .prepare("DELETE FROM banco_lineas WHERE movimiento_id IN (SELECT movimiento_id FROM banco_lineas WHERE linea_id IN (SELECT id FROM asiento_lineas WHERE asiento_id = ?))")
      .bind(u.id),
  ];
}

const esConflicto = (e: unknown) => /UNIQUE constraint failed/.test(e instanceof Error ? e.message : String(e));

/**
 * Pone al día los asientos de UN documento. `motivo` es el texto del reverso
 * (p. ej. «la factura se anuló»).
 */
export async function sincronizarDocumento(
  ctx: Pick<Ctx, "db" | "usuario" | "ahora">,
  origenTipo: string,
  origenId: string,
  deseados: Deseado[],
  motivo: (evento: string) => string,
): Promise<{ cambios: number; error?: string }> {
  const hay = await ultimos(ctx.db, origenTipo, origenId);
  const eventos = new Set([...hay.keys(), ...deseados.map((d) => d.evento)]);
  let cambios = 0;
  const errores: string[] = [];
  for (const ev of eventos) {
    const d = deseados.find((x) => x.evento === ev && compactar(x.partidas).length >= 2);
    const h = d ? await huellaDe(d) : null;
    const u = hay.get(ev);
    const actual = u?.tipo === "asiento" ? u.huella : null;
    if (h === actual) continue;
    const st: D1PreparedStatement[] = [];
    let v = u?.version ?? 0;
    if (u && u.tipo === "asiento") {
      st.push(...(await sentenciasReverso(ctx, u, origenTipo, origenId, motivo(ev))));
      v += 1;
    }
    if (d && h) {
      st.push(...sentenciasAsiento(ctx, { fecha: d.fecha, concepto: d.concepto, origen_tipo: origenTipo, origen_id: origenId, evento: ev, version: v + 1, tipo: "asiento", huella: h, partidas: d.partidas }).sentencias);
    }
    try {
      await ctx.db.batch(st);
      cambios++;
    } catch (e) {
      // Otro proceso lo asentó primero: ya quedó bien.
      if (!esConflicto(e)) errores.push(`${origenTipo} ${origenId} (${ev}): ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return errores.length ? { cambios, error: errores.join("; ") } : { cambios };
}

// ── Lo deseado de cada documento ───────────────────────────────────────────
interface FilaFactura {
  id: string;
  tipo: "factura" | "nota_credito";
  numero: string | null;
  estado: string;
  contacto_id: string;
  fecha: string;
  cliente: string;
}

export async function deseadoFactura(db: D1Database, f: FilaFactura, modo: string): Promise<Deseado[]> {
  if (f.estado !== "publicada") return [];
  const lineas = await todos<{ base: number; itbms: number; tipo: string | null }>(
    db,
    "SELECT l.base, l.itbms, a.tipo FROM lineas l LEFT JOIN articulos a ON a.id = l.articulo_id WHERE l.documento_id = ?",
    f.id,
  );
  const itbms = lineas.reduce((s, l) => s + l.itbms, 0);
  const base = lineas.reduce((s, l) => s + l.base, 0);
  const total = base + itbms;
  if (f.tipo === "nota_credito") {
    return [{
      evento: "emision",
      fecha: f.fecha,
      concepto: `Nota de crédito ${f.numero} · ${f.cliente}`,
      partidas: [
        { cuenta: CUENTA.DEVOLUCIONES, debe: base, haber: 0 },
        { cuenta: CUENTA.ITBMS_POR_PAGAR, debe: itbms, haber: 0 },
        { cuenta: CUENTA.POR_COBRAR, debe: 0, haber: total, contacto_id: f.contacto_id },
      ],
    }];
  }
  return [{
    evento: "emision",
    fecha: f.fecha,
    concepto: `Factura ${f.numero} · ${f.cliente}`,
    partidas: [
      { cuenta: CUENTA.POR_COBRAR, debe: total, haber: 0, contacto_id: f.contacto_id },
      ...lineas.map((l) => ({ cuenta: cuentaDeIngreso(l.tipo, modo), debe: 0, haber: l.base })),
      { cuenta: CUENTA.ITBMS_POR_PAGAR, debe: 0, haber: itbms },
    ],
  }];
}

interface FilaCobro {
  id: string;
  numero: string | null;
  estado: string;
  contacto_id: string;
  monto: number;
  metodo: string;
  fecha: string;
  cliente: string;
  factura: string | null;
}

export function deseadoCobro(k: FilaCobro): Deseado[] {
  if (k.estado !== "validado") return [];
  return [{
    evento: "cobro",
    fecha: k.fecha,
    concepto: `Cobro ${k.numero} · ${k.cliente}${k.factura ? ` (${k.factura})` : ""}`,
    partidas: [
      { cuenta: cuentaDeDinero(k.metodo), debe: k.monto, haber: 0 },
      { cuenta: CUENTA.POR_COBRAR, debe: 0, haber: k.monto, contacto_id: k.contacto_id },
    ],
  }];
}

interface FilaGasto {
  id: string;
  numero: string;
  estado: string;
  proveedor_id: string | null;
  fecha: string;
  categoria: string;
  descripcion: string;
  subtotal: number;
  itbms: number;
  total: number;
  metodo: string;
  pagado_en: string | null;
}

export function deseadoGasto(g: FilaGasto): Deseado[] {
  if (g.estado === "anulado" || g.total <= 0) return [];
  const d: Deseado[] = [{
    evento: "provision",
    fecha: g.fecha,
    concepto: `Gasto ${g.numero} · ${g.descripcion}`,
    partidas: [
      { cuenta: cuentaDeGasto(g.categoria), debe: g.subtotal, haber: 0 },
      { cuenta: CUENTA.ITBMS_PAGADO, debe: g.itbms, haber: 0 },
      { cuenta: CUENTA.POR_PAGAR, debe: 0, haber: g.total, contacto_id: g.proveedor_id },
    ],
  }];
  if (g.estado === "pagado") {
    d.push({
      evento: "pago",
      fecha: g.pagado_en ?? g.fecha,
      concepto: `Pago del gasto ${g.numero} · ${g.descripcion}`,
      partidas: [
        { cuenta: CUENTA.POR_PAGAR, debe: g.total, haber: 0, contacto_id: g.proveedor_id },
        { cuenta: cuentaDeDinero(g.metodo), debe: 0, haber: g.total },
      ],
    });
  }
  return d;
}

interface FilaInventario {
  id: string;
  numero: string;
  tipo: string;
  fecha: string;
  motivo: string;
  valor: number;
}

/**
 * Lo que mueve el inventario en los libros. La compra entra al inventario por
 * su gasto (categoría «inventario»), así que la entrada no asienta nada aquí;
 * un traslado entre bodegas tampoco. Lo demás:
 *   venta        → costo de la mercancía vendida contra inventario
 *   devolución   → al revés
 *   merma/ajuste → mermas y ajustes contra inventario
 *   inicial      → inventario contra aportes del dueño
 */
export function deseadoInventario(o: FilaInventario): Deseado[] {
  const v = o.valor; // con signo: lo que entró (+) o salió (−) del inventario, en centavos
  if (!v || o.tipo === "entrada_compra" || o.tipo === "traslado") return [];
  const contra = o.tipo === "salida_venta" || o.tipo === "devolucion_venta" ? CUENTA.COSTO_MERCANCIA : o.tipo === "inicial" ? CUENTA.APORTES : CUENTA.MERMAS;
  const nombre: Record<string, string> = { salida_venta: "Costo de venta", devolucion_venta: "Devolución al inventario", merma: "Merma", ajuste: "Ajuste de inventario", inicial: "Inventario inicial" };
  return [{
    evento: "movimiento",
    fecha: o.fecha,
    concepto: `${nombre[o.tipo] ?? "Inventario"} ${o.numero}${o.motivo ? ` · ${o.motivo}` : ""}`,
    partidas: [
      { cuenta: CUENTA.INVENTARIO, debe: v > 0 ? v : 0, haber: v < 0 ? -v : 0 },
      { cuenta: contra, debe: v < 0 ? -v : 0, haber: v > 0 ? v : 0 },
    ],
  }];
}

interface FilaPlanilla {
  id: string;
  numero: string | null;
  tipo: string;
  estado: string;
  hasta: string;
  fecha_pagada: string | null;
  metodo_pago: string | null;
}

/**
 * La planilla en los libros (la nómina se lleva sola, como todo):
 *   aprobada → sueldos, cuotas patronales y provisión del décimo contra lo que
 *              se debe (CSS y seguro educativo, ISR retenido, sueldos por pagar)
 *              y lo que se recupera de adelantos.
 *   pagada   → sueldos por pagar contra el banco o la caja.
 * El décimo que se paga sale de lo provisionado (2150), no del gasto otra vez.
 */
export async function deseadoPlanilla(db: D1Database, p: FilaPlanilla): Promise<Deseado[]> {
  if (p.estado !== "aprobada" && p.estado !== "pagada") return [];
  const s = await uno<Record<string, number>>(
    db,
    `SELECT COALESCE(SUM(salario + horas_extra + bono + vacaciones + otros_ingresos), 0) AS sueldos, COALESCE(SUM(sin_cuotas), 0) AS sin_cuotas,
            COALESCE(SUM(decimo), 0) AS decimo, COALESCE(SUM(css_empleado + se_empleado), 0) AS cuotas_empleado,
            COALESCE(SUM(css_patrono + se_patrono + riesgo), 0) AS patronal, COALESCE(SUM(isr), 0) AS isr,
            COALESCE(SUM(adelantos), 0) AS adelantos, COALESCE(SUM(otras_deducciones), 0) AS otras,
            COALESCE(SUM(neto), 0) AS neto, COALESCE(SUM(provision_decimo), 0) AS provision
     FROM planillas_lineas WHERE planilla_id = ?`,
    p.id,
  );
  if (!s) return [];
  const nombre = p.tipo === "decimo" ? "Décimo tercer mes" : p.tipo === "liquidacion" ? "Liquidación" : "Planilla";
  const d: Deseado[] = [{
    evento: "planilla",
    fecha: p.hasta,
    concepto: `${nombre} ${p.numero ?? ""}`.trim(),
    partidas: [
      { cuenta: CUENTA.SUELDOS, debe: s.sueldos! + (p.tipo === "liquidacion" ? 0 : s.sin_cuotas!), haber: 0 },
      { cuenta: CUENTA.PRESTACIONES, debe: p.tipo === "liquidacion" ? s.sin_cuotas! : 0, haber: 0 },
      { cuenta: CUENTA.CUOTAS_PATRONALES, debe: s.patronal!, haber: 0 },
      { cuenta: CUENTA.DECIMO_GASTO, debe: s.provision!, haber: 0 },
      { cuenta: CUENTA.DECIMO_POR_PAGAR, debe: s.decimo!, haber: 0 },
      { cuenta: CUENTA.CUOTAS_POR_PAGAR, debe: 0, haber: s.cuotas_empleado! + s.patronal! },
      { cuenta: CUENTA.ISR_RETENIDO, debe: 0, haber: s.isr! },
      { cuenta: CUENTA.ADELANTOS, debe: 0, haber: s.adelantos! },
      { cuenta: CUENTA.OTROS_PASIVOS, debe: 0, haber: s.otras! },
      { cuenta: CUENTA.SUELDOS_POR_PAGAR, debe: 0, haber: s.neto! },
      { cuenta: CUENTA.DECIMO_POR_PAGAR, debe: 0, haber: s.provision! },
    ],
  }];
  if (p.estado === "pagada" && s.neto! > 0) {
    d.push({
      evento: "pago",
      fecha: p.fecha_pagada ?? p.hasta,
      concepto: `Pago de ${nombre.toLowerCase()} ${p.numero ?? ""}`.trim(),
      partidas: [
        { cuenta: CUENTA.SUELDOS_POR_PAGAR, debe: s.neto!, haber: 0 },
        { cuenta: cuentaDeDinero(p.metodo_pago ?? "transferencia"), debe: 0, haber: s.neto! },
      ],
    });
  }
  return d;
}

interface FilaAdelanto {
  id: string;
  numero: string;
  estado: string;
  fecha: string;
  monto: number;
  metodo: string;
  empleado: string;
}

export function deseadoAdelanto(a: FilaAdelanto): Deseado[] {
  if (a.estado !== "activo") return [];
  return [{
    evento: "entrega",
    fecha: a.fecha,
    concepto: `Adelanto ${a.numero} · ${a.empleado}`,
    partidas: [
      { cuenta: CUENTA.ADELANTOS, debe: a.monto, haber: 0 },
      { cuenta: cuentaDeDinero(a.metodo), debe: 0, haber: a.monto },
    ],
  }];
}

// ── La pasada: todo lo que cambió desde la última vez ─────────────────────
const MARGEN_MS = 2 * 60_000;
const LOTE = 300;

interface Fuente {
  tabla: string;
  columna: string;
  sql: string;
  origen: string;
  deseado: (db: D1Database, fila: never, modo: string) => Promise<Deseado[]> | Deseado[];
  motivo: (fila: never) => (evento: string) => string;
}

const FUENTES: Fuente[] = [
  {
    tabla: "facturas",
    columna: "f.actualizada_en",
    sql: "SELECT f.id, f.tipo, f.numero, f.estado, f.contacto_id, f.fecha, f.actualizada_en AS marca, c.nombre AS cliente FROM facturas f JOIN contactos c ON c.id = f.contacto_id",
    origen: "factura",
    deseado: (db, f: FilaFactura, modo) => deseadoFactura(db, f, modo),
    motivo: (f: FilaFactura) => () => (f.estado === "anulada" ? "el documento se anuló" : "el documento cambió"),
  },
  {
    tabla: "cobros",
    columna: "k.actualizado_en",
    sql: "SELECT k.id, k.numero, k.estado, k.contacto_id, k.monto, k.metodo, k.fecha, k.actualizado_en AS marca, c.nombre AS cliente, f.numero AS factura FROM cobros k JOIN contactos c ON c.id = k.contacto_id LEFT JOIN facturas f ON f.id = k.factura_id",
    origen: "cobro",
    deseado: (_db, k: FilaCobro) => deseadoCobro(k),
    motivo: (k: FilaCobro) => () => (k.estado === "anulado" ? "el cobro se anuló" : "el cobro cambió"),
  },
  {
    tabla: "gastos",
    columna: "g.actualizado_en",
    sql: "SELECT g.id, g.numero, g.estado, g.proveedor_id, g.fecha, g.categoria, g.descripcion, g.subtotal, g.itbms, g.total, g.metodo, g.pagado_en, g.actualizado_en AS marca FROM gastos g",
    origen: "gasto",
    deseado: (_db, g: FilaGasto) => deseadoGasto(g),
    motivo: (g: FilaGasto) => () => (g.estado === "anulado" ? "el gasto se anuló" : "el gasto se corrigió"),
  },
  {
    tabla: "inventario_operaciones",
    columna: "o.creado_en",
    sql: "SELECT o.id, o.numero, o.tipo, o.fecha, o.motivo, o.creado_en AS marca, (SELECT COALESCE(SUM(m.valor), 0) FROM inventario_movimientos m WHERE m.operacion_id = o.id) AS valor FROM inventario_operaciones o",
    origen: "inventario",
    deseado: (_db, o: FilaInventario) => deseadoInventario(o),
    motivo: () => () => "el movimiento cambió",
  },
  {
    tabla: "planillas",
    columna: "p.actualizada_en",
    sql: "SELECT p.id, p.numero, p.tipo, p.estado, p.hasta, p.fecha_pagada, p.metodo_pago, p.actualizada_en AS marca FROM planillas p",
    origen: "planilla",
    deseado: (db, p: FilaPlanilla) => deseadoPlanilla(db, p),
    motivo: (p: FilaPlanilla) => () => (p.estado === "anulada" ? "la planilla se anuló" : "la planilla cambió"),
  },
  {
    tabla: "adelantos",
    columna: "a.actualizado_en",
    sql: "SELECT a.id, a.numero, a.estado, a.fecha, a.monto, a.metodo, a.actualizado_en AS marca, e.nombre AS empleado FROM adelantos a JOIN empleados e ON e.id = a.empleado_id",
    origen: "adelanto",
    deseado: (_db, a: FilaAdelanto) => deseadoAdelanto(a),
    motivo: (a: FilaAdelanto) => () => (a.estado === "anulado" ? "el adelanto se anuló" : "el adelanto cambió"),
  },
];

export interface Pasada {
  revisados: number;
  asentados: number;
  errores: string[];
  conciliados: number;
}

/**
 * Asienta todo lo que cambió desde la última pasada. `completo` revisa todo
 * desde el principio (la pasada de cada noche y la primera de una empresa).
 */
export async function asentarPendientes(ctx: Pick<Ctx, "db" | "usuario" | "ahora">, o: { completo?: boolean } = {}): Promise<Pasada> {
  const r: Pasada = { revisados: 0, asentados: 0, errores: [], conciliados: 0 };
  // Un solo viaje para saber desde dónde va cada tabla, y otro para lo nuevo de las seis.
  const [emp, ms] = await ctx.db.batch([ctx.db.prepare("SELECT modo FROM empresa WHERE id = 1"), ctx.db.prepare("SELECT tabla, hasta FROM contabilidad_marcas")]);
  const modo = (emp!.results[0] as { modo: string } | undefined)?.modo ?? "ambos";
  const marcas = new Map((ms!.results as { tabla: string; hasta: number }[]).map((x) => [x.tabla, x.hasta]));
  const inicio = (f: Fuente) => Math.max(0, (o.completo ? 0 : (marcas.get(f.tabla) ?? 0)) - MARGEN_MS);
  const lote = (f: Fuente, desde: number) =>
    ctx.db.prepare(`${f.sql} WHERE ${f.columna} >= ? ORDER BY ${f.columna}, ${f.columna.split(".")[0]}.id LIMIT ?`).bind(desde, LOTE);
  const primeros = await ctx.db.batch<{ id: string; marca: number }>(FUENTES.map((f) => lote(f, inicio(f))));

  for (const [i, f] of FUENTES.entries()) {
    const marca = o.completo ? 0 : (marcas.get(f.tabla) ?? 0);
    let desde = inicio(f);
    let mayor = marca;
    let filas = primeros[i]!.results;
    for (let vuelta = 0; vuelta < 50; vuelta++) {
      // Las de la misma marca que la última de un lote se repiten en el siguiente; no importa (no cambian nada).
      for (const fila of filas) {
        r.revisados++;
        const deseados = await f.deseado(ctx.db, fila as never, modo);
        const s = await sincronizarDocumento(ctx, f.origen, fila.id, deseados, f.motivo(fila as never));
        r.asentados += s.cambios;
        if (s.error) r.errores.push(s.error);
        if (fila.marca > mayor) mayor = fila.marca;
      }
      if (filas.length < LOTE) break;
      const ultima = filas[filas.length - 1]!.marca;
      // Si todo el lote tiene la misma marca, avanza un milisegundo para no quedarse dando vueltas.
      desde = ultima > desde ? ultima : desde + 1;
      filas = (await lote(f, desde).all<{ id: string; marca: number }>()).results;
    }
    if (mayor > marca) {
      await ctx.db.prepare("INSERT INTO contabilidad_marcas (tabla, hasta) VALUES (?, ?) ON CONFLICT (tabla) DO UPDATE SET hasta = MAX(hasta, excluded.hasta)").bind(f.tabla, mayor).run();
    }
  }
  if (r.asentados > 0) r.conciliados = await conciliarSolo(ctx);
  if (r.errores.length) console.warn("contabilidad: no se pudo asentar", r.errores.slice(0, 5));
  return r;
}

/** ¿Hay algo más nuevo que la última pasada? (la que va después de contestar puede no haber terminado) */
export async function faltaAsentar(db: D1Database): Promise<boolean> {
  const sql = FUENTES.map((f) => {
    const col = f.columna.split(".")[1];
    return `EXISTS (SELECT 1 FROM ${f.tabla} WHERE ${col} > COALESCE((SELECT hasta FROM contabilidad_marcas WHERE tabla = '${f.tabla}'), 0))`;
  }).join(" OR ");
  return (await uno<{ si: number }>(db, `SELECT (${sql}) AS si`))?.si === 1;
}

// ── Conciliación con el banco ──────────────────────────────────────────────
export interface Candidato {
  linea_id: string;
  fecha: string;
  monto: number;
  asiento_id: string;
  numero: string;
  concepto: string;
  origen_tipo: string;
  origen_id: string;
  referencia: string;
}

/** Las partidas del banco en libros que pueden ser ese movimiento (mismo monto, fechas cercanas, sin conciliar). */
export async function candidatosDe(db: D1Database, m: { fecha: string; monto: number }, dias = 7): Promise<Candidato[]> {
  const monto = Math.abs(m.monto);
  return todos<Candidato>(
    db,
    `SELECT l.id AS linea_id, l.fecha, ? AS monto, a.id AS asiento_id, a.numero, a.concepto, a.origen_tipo, a.origen_id,
            COALESCE(k.referencia, g.factura_proveedor, '') AS referencia
     FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
     LEFT JOIN cobros k ON a.origen_tipo = 'cobro' AND k.id = a.origen_id
     LEFT JOIN gastos g ON a.origen_tipo = 'gasto' AND g.id = a.origen_id
     WHERE l.cuenta = '1102' AND a.tipo = 'asiento' AND a.revertido = 0
       AND ${m.monto > 0 ? "l.debe" : "l.haber"} = ?
       AND abs(julianday(l.fecha) - julianday(?)) <= ?
       AND NOT EXISTS (SELECT 1 FROM banco_movimientos b WHERE b.linea_id = l.id)
       AND NOT EXISTS (SELECT 1 FROM banco_lineas b WHERE b.linea_id = l.id)
     ORDER BY abs(julianday(l.fecha) - julianday(?)), l.fecha
     LIMIT 20`,
    monto,
    monto,
    m.fecha,
    dias,
    m.fecha,
  );
}

const normal = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Escoge el candidato solo cuando no hay duda: uno solo, o uno solo con la misma referencia. */
export function elegir(m: { descripcion: string; referencia: string }, cands: Candidato[]): Candidato | null {
  if (cands.length === 1) return cands[0]!;
  const texto = normal(`${m.descripcion} ${m.referencia}`);
  const conRef = cands.filter((c) => c.referencia && normal(c.referencia).length >= 3 && texto.includes(normal(c.referencia)));
  return conRef.length === 1 ? conRef[0]! : null;
}

/** Concilia sola cada línea del extracto que tenga una sola pareja posible en libros. */
export async function conciliarSolo(ctx: Pick<Ctx, "db" | "usuario" | "ahora">): Promise<number> {
  const pend = await todos<{ id: string; fecha: string; monto: number; descripcion: string; referencia: string }>(
    ctx.db,
    "SELECT id, fecha, monto, descripcion, referencia FROM banco_movimientos WHERE estado = 'pendiente' ORDER BY fecha, id LIMIT 1000",
  );
  let n = 0;
  for (const m of pend) {
    const c = elegir(m, await candidatosDe(ctx.db, m, 5));
    if (!c) continue;
    try {
      const r = await ctx.db
        .prepare("UPDATE banco_movimientos SET estado = 'conciliado', linea_id = ?, conciliado_por = ?, quien = 'Conciliación automática', conciliado_en = ? WHERE id = ? AND estado = 'pendiente'")
        .bind(c.linea_id, ctx.usuario.id, ctx.ahora, m.id)
        .run();
      n += r.meta.changes ?? 0;
    } catch (e) {
      if (!esConflicto(e)) throw e;
    }
  }
  return n;
}
