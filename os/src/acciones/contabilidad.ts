import { z } from "zod";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import { exigirPeriodoAbierto } from "../nucleo/empresa";
import { hoyPanama, id as nuevoId, todos, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { aCentavos, formatoDinero } from "../nucleo/dinero";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { FECHA, sumarDias } from "../nucleo/lineas";
import { sha256 } from "../seguridad/cripto";
import type { Rol } from "../nucleo/roles";
import { CUENTA, NOMBRE_ORIGEN, cuentaDeDinero, type Cuenta } from "../contabilidad/plan";
import { asentarPendientes, candidatosDe, conciliarSolo, huellaDe, sentenciasAsiento, sentenciasReverso, type Partida } from "../contabilidad/motor";
import { balanceGeneral, comprobacion, cuadreBanco, estadoResultados, itbmsMes, rentaAnio, saldos, ultimoDia, type Contribuyente } from "../contabilidad/reportes";
import { leerExtracto, leerMonto, type Lectura } from "../contabilidad/extracto";
import { CATEGORIAS_GASTO } from "./gastos";

/** Quienes ven los libros. */
const VEN: readonly Rol[] = ["contador", "gerencia", "administrador", "agente"];
/** Quienes escriben asientos a mano o pagan impuestos. */
const ASIENTAN: readonly Rol[] = ["contador", "gerencia", "administrador", "agente"];
/** Quienes trabajan el banco (cargar el extracto y conciliar). */
export const BANCO: readonly Rol[] = ["caja", "contador", "gerencia", "administrador", "agente"];

const MES = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Escriba el mes como AAAA-MM.");
const ANIO = z.string().regex(/^\d{4}$/, "Escriba el año como AAAA.");
const montoEntrada = z.union([z.number(), z.string()]).transform((v, c) => {
  const n = aCentavos(v);
  if (n === null || n < 0) {
    c.addIssue({ code: "custom", message: "Escriba un monto como 25 o 25.50." });
    return z.NEVER;
  }
  return n;
});

export const mesDe = (ahora: number) => hoyPanama(ahora).slice(0, 7);
export const ajustesContabilidad = (e: Empresa) => {
  const a = (e.ajustes.contabilidad ?? {}) as { contribuyente?: string };
  return { contribuyente: (a.contribuyente === "natural" ? "natural" : "juridica") as Contribuyente };
};

const dinero = (n: number) => formatoDinero(n);

export interface FilaAsiento {
  id: string;
  numero: string;
  fecha: string;
  concepto: string;
  origen_tipo: string;
  origen_id: string;
  evento: string;
  version: number;
  tipo: "asiento" | "reverso";
  revertido: number;
  total: number;
  quien: string;
  creado_en: number;
}

/** El documento que dio origen a un asiento, para enlazarlo en el panel. */
export function enlaceOrigen(a: Pick<FilaAsiento, "origen_tipo" | "origen_id">): string | null {
  switch (a.origen_tipo) {
    case "factura": return `/facturas/${a.origen_id}`;
    case "cobro": return `/cobros?id=${a.origen_id}`;
    case "gasto": return `/gastos/${a.origen_id}`;
    case "banco": return `/contabilidad/banco?id=${a.origen_id}`;
    case "itbms": return `/contabilidad/impuestos?mes=${a.origen_id}`;
    case "inventario": return `/inventario/operaciones/${a.origen_id}`;
    default: return null;
  }
}

async function verAsiento(db: D1Database, aid: string) {
  const a = await uno<FilaAsiento>(db, "SELECT * FROM asientos WHERE id = ? OR numero = ?", aid, aid);
  if (!a) throw new ErrorUsuario("No encontré ese asiento.", "no_encontrado");
  const lineas = await todos<Partida & { id: string; nombre: string; contacto: string | null; conciliado: string | null }>(
    db,
    `SELECT l.id, l.cuenta, c.nombre, l.debe, l.haber, l.contacto_id, k.nombre AS contacto, l.detalle,
            COALESCE((SELECT b.id FROM banco_movimientos b WHERE b.linea_id = l.id), (SELECT b.movimiento_id FROM banco_lineas b WHERE b.linea_id = l.id)) AS conciliado
     FROM asiento_lineas l JOIN cuentas c ON c.codigo = l.cuenta LEFT JOIN contactos k ON k.id = l.contacto_id
     WHERE l.asiento_id = ? ORDER BY l.orden`,
    a.id,
  );
  const relacionados = await todos<Pick<FilaAsiento, "id" | "numero" | "fecha" | "tipo" | "version" | "revertido" | "evento">>(
    db,
    "SELECT id, numero, fecha, tipo, version, revertido, evento FROM asientos WHERE origen_tipo = ? AND origen_id = ? AND id <> ? ORDER BY evento, version",
    a.origen_tipo,
    a.origen_id,
    a.id,
  );
  return { ...a, origen_texto: NOMBRE_ORIGEN[a.origen_tipo] ?? a.origen_tipo, enlace_origen: enlaceOrigen(a), total_texto: dinero(a.total), lineas, relacionados };
}

const PARTIDA = z.object({
  cuenta: z.string().regex(/^\d{4}$/).describe("Código de la cuenta (contabilidad_cuentas)."),
  debe: montoEntrada.optional(),
  haber: montoEntrada.optional(),
  detalle: z.string().trim().max(200).optional(),
  contacto_id: z.string().optional().nullable(),
});

async function siguienteVersion(db: D1Database, origenTipo: string, origenId: string, evento: string): Promise<number> {
  return ((await uno<{ v: number | null }>(db, "SELECT MAX(version) AS v FROM asientos WHERE origen_tipo = ? AND origen_id = ? AND evento = ?", origenTipo, origenId, evento))?.v ?? 0) + 1;
}

async function exigirCuentas(db: D1Database, codigos: string[]) {
  const hay = await todos<{ codigo: string }>(db, `SELECT codigo FROM cuentas WHERE codigo IN (${codigos.map(() => "?").join(",")})`, ...codigos);
  const faltan = codigos.filter((c) => !hay.some((h) => h.codigo === c));
  if (faltan.length) throw new ErrorUsuario(`No existe la cuenta ${faltan.join(", ")}. Vea el catálogo en Contabilidad › Cuentas.`);
}

// ── Movimientos del banco ──────────────────────────────────────────────────
export interface Movimiento {
  id: string;
  fecha: string;
  descripcion: string;
  referencia: string;
  monto: number;
  estado: "pendiente" | "conciliado" | "ignorado";
  linea_id: string | null;
  quien: string | null;
  motivo: string | null;
  importacion_id: string;
}

function filasEscritas(filas: { fecha: string; descripcion: string; referencia?: string | undefined; monto: number | string }[]): Lectura {
  const errores: string[] = [];
  const ok: Lectura["filas"] = [];
  filas.forEach((f, i) => {
    const monto = leerMonto(String(f.monto));
    if (!monto) errores.push(`Fila ${i + 1}: escriba el monto como 150.00 (o -20.00 si salió).`);
    else ok.push({ fecha: f.fecha, descripcion: f.descripcion, referencia: f.referencia ?? "", monto });
  });
  if (errores.length) throw new ErrorUsuario(errores[0]!);
  return { filas: ok, errores };
}

export async function exigirMovimiento(db: D1Database, mid: string): Promise<Movimiento> {
  const m = await uno<Movimiento>(db, "SELECT * FROM banco_movimientos WHERE id = ?", mid);
  if (!m) throw new ErrorUsuario("No encontré ese movimiento del banco.", "no_encontrado");
  return m;
}

export async function movimientoCompleto(db: D1Database, m: Movimiento) {
  const asiento = m.linea_id
    ? await uno<{ id: string; numero: string; concepto: string; origen_tipo: string; origen_id: string }>(
        db,
        "SELECT a.id, a.numero, a.concepto, a.origen_tipo, a.origen_id FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id WHERE l.id = ?",
        m.linea_id,
      )
    : null;
  return { ...m, monto_texto: dinero(m.monto), asiento: asiento ? { ...asiento, enlace: enlaceOrigen(asiento) } : null };
}

export const accionesContabilidad = [
  accion({
    id: "contabilidad.estado_resultados",
    modulo: "contabilidad",
    titulo: "Estado de resultados",
    descripcion: "Ingresos, costos, gastos y utilidad de un mes (mes) o de un rango de fechas (desde, hasta). Sale de los asientos que el sistema hace solo.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ mes: MES.optional(), desde: FECHA.optional(), hasta: FECHA.optional() }),
    ejecutar: async (ctx, e) => {
      const mes = e.mes ?? (e.desde || e.hasta ? undefined : mesDe(ctx.ahora));
      const desde = mes ? `${mes}-01` : (e.desde ?? `${hoyPanama(ctx.ahora).slice(0, 4)}-01-01`);
      const hasta = mes ? ultimoDia(mes) : (e.hasta ?? hoyPanama(ctx.ahora));
      if (hasta < desde) throw new ErrorUsuario("La fecha final va después de la inicial.");
      return estadoResultados(ctx.db, desde, hasta);
    },
  }),
  accion({
    id: "contabilidad.balance",
    modulo: "contabilidad",
    titulo: "Balance general",
    descripcion: "Activos, pasivos y patrimonio a una fecha (hasta; por defecto, hoy). diferencia siempre es 0: la partida doble lo garantiza.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ hasta: FECHA.optional() }),
    ejecutar: async (ctx, e) => {
      const hasta = e.hasta ?? hoyPanama(ctx.ahora);
      return { ...(await balanceGeneral(ctx.db, hasta)), comprobacion: await comprobacion(ctx.db, hasta) };
    },
  }),
  accion({
    id: "contabilidad.cuentas",
    modulo: "contabilidad",
    titulo: "Catálogo de cuentas con saldos",
    descripcion: "El catálogo fijo de cuentas de Panamá con el saldo de cada una a una fecha. Las cuentas no se crean ni se cambian: cada categoría de gasto y cada método de pago ya tiene la suya.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ hasta: FECHA.optional() }),
    ejecutar: async (ctx, e, emp) => {
      const hasta = e.hasta ?? hoyPanama(ctx.ahora);
      // Las cuentas del otro giro solo salen si tienen movimientos.
      const ajenas = emp.modo === "servicios" ? ["1130", "4101", "5101", "5102"] : emp.modo === "productos" ? ["4102"] : [];
      return { hasta, cuentas: (await saldos(ctx.db, hasta)).filter((k) => k.debe || k.haber || !ajenas.includes(k.codigo)) };
    },
  }),
  accion({
    id: "contabilidad.mayor",
    modulo: "contabilidad",
    titulo: "Mayor de una cuenta",
    descripcion: "Los movimientos de una cuenta en un rango de fechas, con el saldo inicial y el saldo después de cada línea.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ cuenta: z.string().regex(/^\d{4}$/), desde: FECHA.optional(), hasta: FECHA.optional(), pagina: z.number().int().min(1).optional() }),
    ejecutar: async (ctx, e) => {
      const c = await uno<Cuenta>(ctx.db, "SELECT * FROM cuentas WHERE codigo = ?", e.cuenta);
      if (!c) throw new ErrorUsuario("No existe esa cuenta.", "no_encontrado");
      const hasta = e.hasta ?? hoyPanama(ctx.ahora);
      const desde = e.desde ?? `${hasta.slice(0, 7)}-01`;
      const deudora = c.tipo === "activo" || c.tipo === "costo" || c.tipo === "gasto";
      const previo = await uno<{ d: number; h: number }>(ctx.db, "SELECT COALESCE(SUM(debe), 0) AS d, COALESCE(SUM(haber), 0) AS h FROM asiento_lineas WHERE cuenta = ? AND fecha < ?", c.codigo, desde);
      const inicial = deudora ? (previo?.d ?? 0) - (previo?.h ?? 0) : (previo?.h ?? 0) - (previo?.d ?? 0);
      const porPagina = 100;
      const pagina = e.pagina ?? 1;
      const total = (await uno<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM asiento_lineas WHERE cuenta = ? AND fecha >= ? AND fecha <= ?", c.codigo, desde, hasta))?.n ?? 0;
      const filas = await todos<{ asiento_id: string; numero: string; fecha: string; concepto: string; debe: number; haber: number; contacto: string | null; tipo: string }>(
        ctx.db,
        `SELECT a.id AS asiento_id, a.numero, l.fecha, a.concepto, l.debe, l.haber, k.nombre AS contacto, a.tipo
         FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id LEFT JOIN contactos k ON k.id = l.contacto_id
         WHERE l.cuenta = ? AND l.fecha >= ? AND l.fecha <= ? ORDER BY l.fecha, a.numero LIMIT ? OFFSET ?`,
        c.codigo, desde, hasta, porPagina, (pagina - 1) * porPagina,
      );
      // El saldo corrido de la página empieza donde terminó la anterior.
      const antesPagina = pagina > 1
        ? await uno<{ d: number; h: number }>(ctx.db, `SELECT COALESCE(SUM(debe), 0) AS d, COALESCE(SUM(haber), 0) AS h FROM (SELECT l.debe, l.haber FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id WHERE l.cuenta = ? AND l.fecha >= ? AND l.fecha <= ? ORDER BY l.fecha, a.numero LIMIT ?)`, c.codigo, desde, hasta, (pagina - 1) * porPagina)
        : { d: 0, h: 0 };
      let corrido = inicial + (deudora ? (antesPagina?.d ?? 0) - (antesPagina?.h ?? 0) : (antesPagina?.h ?? 0) - (antesPagina?.d ?? 0));
      const lineas = filas.map((f) => {
        corrido += deudora ? f.debe - f.haber : f.haber - f.debe;
        return { ...f, saldo: corrido };
      });
      const fin = await uno<{ d: number; h: number }>(ctx.db, "SELECT COALESCE(SUM(debe), 0) AS d, COALESCE(SUM(haber), 0) AS h FROM asiento_lineas WHERE cuenta = ? AND fecha >= ? AND fecha <= ?", c.codigo, desde, hasta);
      const final = inicial + (deudora ? (fin?.d ?? 0) - (fin?.h ?? 0) : (fin?.h ?? 0) - (fin?.d ?? 0));
      return { cuenta: c, desde, hasta, saldo_inicial: inicial, saldo_final: final, total, pagina, por_pagina: porPagina, lineas };
    },
  }),
  accion({
    id: "contabilidad.asientos",
    modulo: "contabilidad",
    titulo: "Libro diario",
    descripcion: "Los asientos de un mes, del más reciente al más viejo. origen: factura · cobro · gasto · manual · banco · itbms · inventario. texto busca en el número o el concepto.",
    roles: VEN,
    escribe: false,
    entrada: z.object({
      mes: MES.optional(),
      origen: z.enum(["factura", "cobro", "gasto", "manual", "banco", "itbms", "inventario"]).optional(),
      texto: z.string().trim().max(100).optional(),
      pagina: z.number().int().min(1).optional(),
    }),
    ejecutar: async (ctx, e) => {
      const cond: string[] = [];
      const p: unknown[] = [];
      if (e.mes) { cond.push("fecha >= ? AND fecha <= ?"); p.push(`${e.mes}-01`, ultimoDia(e.mes)); }
      if (e.origen) { cond.push("origen_tipo = ?"); p.push(e.origen); }
      if (e.texto) { const t = `%${e.texto.replace(/[%_]/g, "")}%`; cond.push("(numero LIKE ? OR concepto LIKE ?)"); p.push(t, t); }
      const where = cond.length ? `WHERE ${cond.join(" AND ")}` : "";
      const porPagina = 50;
      const pagina = e.pagina ?? 1;
      const total = (await uno<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM asientos ${where}`, ...p))?.n ?? 0;
      const filas = await todos<FilaAsiento>(ctx.db, `SELECT * FROM asientos ${where} ORDER BY fecha DESC, numero DESC LIMIT ? OFFSET ?`, ...p, porPagina, (pagina - 1) * porPagina);
      return { total, pagina, por_pagina: porPagina, filas: filas.map((f) => ({ ...f, origen_texto: NOMBRE_ORIGEN[f.origen_tipo] ?? f.origen_tipo, total_texto: dinero(f.total) })) };
    },
  }),
  accion({
    id: "contabilidad.asiento_ver",
    modulo: "contabilidad",
    titulo: "Ver un asiento",
    descripcion: "Un asiento con sus líneas (cuenta, debe, haber), el documento que lo originó y sus versiones (reversos y correcciones).",
    roles: VEN,
    escribe: false,
    entrada: z.object({ id: z.string().min(3).describe("as_… o el número AS-000001.") }),
    ejecutar: async (ctx, e) => verAsiento(ctx.db, e.id),
  }),
  accion({
    id: "contabilidad.asiento_manual",
    modulo: "contabilidad",
    titulo: "Asiento manual",
    descripcion:
      "Un asiento escrito a mano (saldo inicial del banco, aporte de capital, préstamo, depreciación…). Tiene que cuadrar: la suma del debe igual a la del haber. Lo de facturas, cobros y gastos NO se asienta a mano: el sistema lo hace solo. Sensible.",
    roles: ASIENTAN,
    escribe: true,
    sinRepetir: 60,
    sensible: true,
    entrada: z.object({
      fecha: FECHA.optional(),
      concepto: z.string().trim().min(3).max(300),
      partidas: z.array(PARTIDA).min(2).max(50),
    }),
    resumen: (e) => `Asiento manual: ${e.concepto}`,
    ejecutar: async (ctx, e, emp) => {
      const fecha = e.fecha ?? hoyPanama(ctx.ahora);
      exigirPeriodoAbierto(emp, fecha);
      const partidas = e.partidas.map((p) => ({ cuenta: p.cuenta, debe: p.debe ?? 0, haber: p.haber ?? 0, detalle: p.detalle ?? "", contacto_id: p.contacto_id ?? null }));
      for (const p of partidas) {
        if ((p.debe > 0) === (p.haber > 0)) throw new ErrorUsuario(`La línea de la cuenta ${p.cuenta} lleva debe o haber (uno de los dos, mayor que cero).`);
      }
      const d = partidas.reduce((s, p) => s + p.debe, 0);
      const h = partidas.reduce((s, p) => s + p.haber, 0);
      if (d !== h) throw new ErrorUsuario(`No cuadra: el debe suma ${dinero(d)} y el haber ${dinero(h)}.`);
      await exigirCuentas(ctx.db, [...new Set(partidas.map((p) => p.cuenta))]);
      const aid = nuevoId("as");
      const r = sentenciasAsiento(ctx, { id: aid, fecha, concepto: e.concepto, origen_tipo: "manual", origen_id: aid, evento: "manual", version: 1, tipo: "asiento", huella: await huellaDe({ fecha, partidas }), partidas }, ctx.usuario.nombre);
      await ctx.db.batch([
        ...r.sentencias,
        sentenciaBitacora(ctx, { entidad: "asiento", entidadId: aid, accion: "manual", despues: { fecha, concepto: e.concepto, total: d } }),
      ]);
      await conciliarSolo(ctx);
      return verAsiento(ctx.db, aid);
    },
  }),
  accion({
    id: "banco.saldo_inicial",
    modulo: "contabilidad",
    titulo: "Poner el saldo inicial del banco",
    descripcion:
      "Lo que había en el banco (o en la caja) el día que el negocio empezó a usar el sistema. Entra contra los aportes del dueño, para que «En el banco» no arranque en cero o en negativo. Se pone una sola vez por cuenta; después se corrige con un asiento. Sin monto, solo dice si ya está puesto. Sensible.",
    roles: ASIENTAN,
    escribe: true,
    sensible: true,
    sinRepetir: 60,
    entrada: z.object({
      monto: montoEntrada.optional().describe("Lo que había, en dólares. Sin él, solo consulta."),
      fecha: FECHA.optional().describe("El día de ese saldo. Por defecto, hoy."),
      donde: z.enum(["banco", "caja"]).optional().describe("banco (por defecto) o caja (efectivo)."),
    }),
    resumen: (e) => (e.monto === undefined ? "Ver el saldo inicial" : `Saldo inicial de ${e.donde ?? "banco"}: ${dinero(e.monto)}`),
    ejecutar: async (ctx, e, emp) => {
      const donde = e.donde ?? "banco";
      const ya = await uno<{ id: string; numero: string; fecha: string; total: number }>(ctx.db, "SELECT id, numero, fecha, total FROM asientos WHERE origen_tipo = 'saldo_inicial' AND origen_id = ? ORDER BY version DESC LIMIT 1", donde);
      if (e.monto === undefined) return { puesto: !!ya, ...(ya ? { fecha: ya.fecha, monto: ya.total, monto_texto: dinero(ya.total), asiento: ya.numero } : {}) };
      if (ya) throw new ErrorUsuario(`El saldo inicial de ${donde === "banco" ? "el banco" : "la caja"} ya se puso (${dinero(ya.total)} el ${ya.fecha}, asiento ${ya.numero}). Para corregirlo, haga un asiento en Contabilidad › Libro diario.`, "conflicto");
      if (e.monto <= 0) throw new ErrorUsuario("Escriba cuánto había, mayor que cero. Si empezó en cero, no hace falta poner nada.");
      const fecha = e.fecha ?? hoyPanama(ctx.ahora);
      exigirPeriodoAbierto(emp, fecha);
      const cuenta = donde === "banco" ? CUENTA.BANCO : CUENTA.CAJA;
      const partidas = [
        { cuenta, debe: e.monto, haber: 0, detalle: "Saldo inicial", contacto_id: null },
        { cuenta: CUENTA.APORTES, debe: 0, haber: e.monto, detalle: "Saldo inicial", contacto_id: null },
      ];
      const aid = nuevoId("as");
      const r = sentenciasAsiento(ctx, { id: aid, fecha, concepto: `Saldo inicial de ${donde === "banco" ? "el banco" : "la caja"}`, origen_tipo: "saldo_inicial", origen_id: donde, evento: "inicial", version: 1, tipo: "asiento", huella: await huellaDe({ fecha, partidas }), partidas }, ctx.usuario.nombre);
      await ctx.db.batch([
        ...r.sentencias,
        sentenciaBitacora(ctx, { entidad: "asiento", entidadId: aid, accion: "saldo_inicial", despues: { fecha, donde, monto: e.monto } }),
      ]);
      return { puesto: true, fecha, monto: e.monto, monto_texto: dinero(e.monto), asiento: (await verAsiento(ctx.db, aid)).numero };
    },
  }),
  accion({
    id: "contabilidad.asiento_revertir",
    modulo: "contabilidad",
    titulo: "Revertir un asiento",
    descripcion: "Revierte un asiento manual, de banco o de pago de ITBMS con su asiento contrario (nada se borra). Los de facturas, cobros y gastos se corrigen en su documento: el sistema los revierte solo. Sensible.",
    roles: ASIENTAN,
    escribe: true,
    sensible: true,
    entrada: z.object({ id: z.string().min(3), motivo: z.string().trim().min(5).max(300) }),
    resumen: (e) => `Revertir el asiento ${e.id}: ${e.motivo}`,
    ejecutar: async (ctx, e, emp) => {
      const a = await uno<FilaAsiento>(ctx.db, "SELECT * FROM asientos WHERE id = ? OR numero = ?", e.id, e.id);
      if (!a) throw new ErrorUsuario("No encontré ese asiento.", "no_encontrado");
      if (!["manual", "banco", "itbms"].includes(a.origen_tipo)) {
        throw new ErrorUsuario(`Ese asiento es de ${(NOMBRE_ORIGEN[a.origen_tipo] ?? a.origen_tipo).toLowerCase()}: se corrige anulando o corrigiendo el documento, y el sistema lo revierte solo.`, "bloqueado");
      }
      if (a.tipo === "reverso") throw new ErrorUsuario("Un reverso no se revierte.", "bloqueado");
      if (a.revertido) throw new ErrorUsuario("Ese asiento ya está revertido.", "conflicto");
      exigirPeriodoAbierto(emp, a.fecha);
      const st = await sentenciasReverso(ctx, a, a.origen_tipo, a.origen_id, e.motivo, ctx.usuario.nombre);
      await ctx.db.batch([...st, sentenciaBitacora(ctx, { entidad: "asiento", entidadId: a.id, accion: "revertido", motivo: e.motivo })]);
      return verAsiento(ctx.db, a.id);
    },
  }),
  accion({
    id: "contabilidad.poner_al_dia",
    modulo: "contabilidad",
    titulo: "Poner la contabilidad al día",
    descripcion: "Revisa todas las facturas, cobros y gastos y asienta lo que falte (pasa sola después de cada cambio y cada noche). Devuelve cuántos documentos revisó y si algo no se pudo asentar.",
    roles: ["contador", "gerencia", "administrador"],
    escribe: true,
    entrada: z.object({}),
    ejecutar: async (ctx) => asentarPendientes(ctx, { completo: true }),
  }),
  accion({
    id: "contabilidad.ajustes",
    modulo: "contabilidad",
    titulo: "Ajustes de contabilidad",
    descripcion: "Tipo de contribuyente para el estimado de renta: juridica (sociedad) o natural (persona).",
    roles: ["contador", "gerencia", "administrador"],
    escribe: true,
    entrada: z.object({ contribuyente: z.enum(["juridica", "natural"]) }),
    ejecutar: async (ctx, e, emp) => {
      const antes = ajustesContabilidad(emp);
      const ajustes = { ...emp.ajustes, contabilidad: { ...(emp.ajustes.contabilidad ?? {}), contribuyente: e.contribuyente } };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify(ajustes), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "ajustes_contabilidad", antes, despues: { contribuyente: e.contribuyente } }),
      ]);
      return { contribuyente: e.contribuyente };
    },
  }),

  // ── Banco ────────────────────────────────────────────────────────────────
  accion({
    id: "banco.importar",
    modulo: "contabilidad",
    titulo: "Cargar el extracto del banco",
    descripcion:
      "Carga el extracto del banco en CSV (el texto del archivo que se descarga de la banca en línea): fecha, descripción, referencia y monto (o débito y crédito). Lo que ya estaba no se repite. Después concilia solo cada movimiento que tenga una sola pareja en los libros. También acepta los movimientos ya leídos (filas), p. ej. los que devuelve banco.leer_archivo de una foto o un PDF, después de que una persona los revise.",
    roles: BANCO,
    escribe: true,
    entrada: z
      .object({
        nombre: z.string().trim().max(120).optional(),
        csv: z.string().min(10).max(600_000).optional(),
        filas: z
          .array(z.object({ fecha: FECHA, descripcion: z.string().trim().min(1).max(300), referencia: z.string().trim().max(80).optional(), monto: z.union([z.number(), z.string()]).describe("En dólares, con signo: 150.00 entró, -20.00 salió.") }))
          .min(1)
          .max(2000)
          .optional(),
        origen: z.enum(["archivo", "ia"]).optional().describe("ia = lo leyó una IA de una foto, PDF o aviso y una persona lo revisó. Por defecto, archivo."),
      })
      .refine((x) => !!x.csv !== !!x.filas, "Mande el CSV o las filas (uno de los dos)."),
    ejecutar: async (ctx, e) => {
      const lectura = e.csv ? leerExtracto(e.csv) : filasEscritas(e.filas!);
      const origen = e.origen ?? "archivo";
      if (!lectura.filas.length) throw new ErrorUsuario(lectura.errores[0] ?? "El archivo no trae movimientos.");
      const imp = nuevoId("imp");
      // La huella de cada fila: lo mismo dos veces en el mismo extracto son dos movimientos (k = 0, 1…).
      const vistos = new Map<string, number>();
      const filas: { fila: (typeof lectura.filas)[number]; huella: string }[] = [];
      for (const f of lectura.filas) {
        const base = `${f.fecha}|${f.monto}|${f.descripcion.trim().toLowerCase()}|${f.referencia.trim().toLowerCase()}`;
        const k = vistos.get(base) ?? 0;
        vistos.set(base, k + 1);
        filas.push({ fila: f, huella: (await sha256(`${base}|${k}`)).slice(0, 40) });
      }
      const ya = new Set<string>();
      for (let i = 0; i < filas.length; i += 90) {
        const parte = filas.slice(i, i + 90).map((x) => x.huella);
        for (const r of await todos<{ huella: string }>(ctx.db, `SELECT huella FROM banco_movimientos WHERE huella IN (${parte.map(() => "?").join(",")})`, ...parte)) ya.add(r.huella);
      }
      let nuevas = filas.filter((x) => !ya.has(x.huella));
      // El mismo movimiento puede haber entrado antes por la otra puerta (la foto del aviso y luego el Excel del
      // banco), con otra descripción: mismo monto y fechas a dos días o menos, una sola vez cada uno.
      if (nuevas.length) {
        const fs = nuevas.map((x) => x.fila.fecha).sort();
        const otros = await todos<{ id: string; fecha: string; monto: number }>(
          ctx.db,
          "SELECT m.id, m.fecha, m.monto FROM banco_movimientos m JOIN banco_importaciones i ON i.id = m.importacion_id WHERE i.origen <> ? AND m.fecha >= ? AND m.fecha <= ?",
          origen,
          sumarDias(fs[0]!, -2),
          sumarDias(fs[fs.length - 1]!, 2),
        );
        if (otros.length) {
          nuevas = nuevas.filter(({ fila }) => {
            const i = otros.findIndex((o) => o.monto === fila.monto && Math.abs(Date.parse(o.fecha) - Date.parse(fila.fecha)) <= 2 * 86_400_000);
            if (i >= 0) otros.splice(i, 1);
            return i < 0;
          });
        }
      }
      const st: D1PreparedStatement[] = nuevas.map((x) =>
        ctx.db
          .prepare("INSERT OR IGNORE INTO banco_movimientos (id, fecha, descripcion, referencia, monto, huella, importacion_id, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(nuevoId("mov"), x.fila.fecha, x.fila.descripcion, x.fila.referencia, x.fila.monto, x.huella, imp, ctx.ahora),
      );
      st.push(
        ctx.db
          .prepare("INSERT INTO banco_importaciones (id, nombre, filas, nuevas, repetidas, creada_por, quien, creada_en, origen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(imp, e.nombre ?? "Extracto", filas.length, nuevas.length, filas.length - nuevas.length, ctx.usuario.id, ctx.usuario.nombre, ctx.ahora, origen),
        sentenciaBitacora(ctx, { entidad: "banco", entidadId: imp, accion: "extracto_cargado", despues: { filas: filas.length, nuevas: nuevas.length } }),
      );
      for (let i = 0; i < st.length; i += 80) await ctx.db.batch(st.slice(i, i + 80));
      await asentarPendientes(ctx);
      const conciliados = await conciliarSolo(ctx);
      const fechas = nuevas.map((x) => x.fila.fecha).sort();
      return {
        importacion_id: imp,
        filas: filas.length,
        nuevas: nuevas.length,
        repetidas: filas.length - nuevas.length,
        conciliados_solos: conciliados,
        desde: fechas[0] ?? null,
        hasta: fechas[fechas.length - 1] ?? null,
        avisos: lectura.errores.slice(0, 20),
      };
    },
  }),
  accion({
    id: "banco.movimientos",
    modulo: "contabilidad",
    titulo: "Movimientos del banco",
    descripcion: "Los movimientos del extracto de un mes, con su estado (pendiente, conciliado o ignorado) y el asiento con el que se concilió.",
    roles: BANCO,
    escribe: false,
    entrada: z.object({ mes: MES.optional(), estado: z.enum(["pendiente", "conciliado", "ignorado"]).optional(), pagina: z.number().int().min(1).optional() }),
    ejecutar: async (ctx, e) => {
      const cond: string[] = [];
      const p: unknown[] = [];
      if (e.mes) { cond.push("fecha >= ? AND fecha <= ?"); p.push(`${e.mes}-01`, ultimoDia(e.mes)); }
      if (e.estado) { cond.push("estado = ?"); p.push(e.estado); }
      const where = cond.length ? `WHERE ${cond.join(" AND ")}` : "";
      const porPagina = 100;
      const pagina = e.pagina ?? 1;
      const total = (await uno<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM banco_movimientos ${where}`, ...p))?.n ?? 0;
      const filas = await todos<Movimiento>(ctx.db, `SELECT * FROM banco_movimientos ${where} ORDER BY fecha DESC, id LIMIT ? OFFSET ?`, ...p, porPagina, (pagina - 1) * porPagina);
      return { total, pagina, por_pagina: porPagina, filas: await Promise.all(filas.map((m) => movimientoCompleto(ctx.db, m))) };
    },
  }),
  accion({
    id: "banco.movimiento",
    modulo: "contabilidad",
    titulo: "Ver un movimiento del banco",
    descripcion: "Un movimiento del extracto con las partidas de los libros que pueden ser él (mismo monto, fechas cercanas).",
    roles: BANCO,
    escribe: false,
    entrada: z.object({ id: z.string().min(3) }),
    ejecutar: async (ctx, e) => {
      const m = await exigirMovimiento(ctx.db, e.id);
      return { ...(await movimientoCompleto(ctx.db, m)), candidatos: m.estado === "pendiente" ? await candidatosDe(ctx.db, m, 31) : [] };
    },
  }),
  accion({
    id: "banco.conciliar",
    modulo: "contabilidad",
    titulo: "Conciliar un movimiento del banco",
    descripcion: "Une un movimiento del extracto con la partida de los libros que le corresponde (linea_id, de banco_movimiento). Tiene que ser del mismo monto.",
    roles: BANCO,
    escribe: true,
    entrada: z.object({ id: z.string().min(3), linea_id: z.string().min(3) }),
    ejecutar: async (ctx, e) => {
      const m = await exigirMovimiento(ctx.db, e.id);
      if (m.estado !== "pendiente") throw new ErrorUsuario(m.estado === "conciliado" ? "Ese movimiento ya está conciliado." : "Ese movimiento está ignorado.", "conflicto");
      const ocupada = await uno<{ id: string }>(ctx.db, "SELECT id FROM banco_movimientos WHERE linea_id = ?1 UNION SELECT movimiento_id FROM banco_lineas WHERE linea_id = ?1", e.linea_id);
      if (ocupada) throw new ErrorUsuario("Esa partida ya está unida a otro movimiento.", "conflicto");
      try {
        await ctx.db.batch([
          ctx.db.prepare("UPDATE banco_movimientos SET estado = 'conciliado', linea_id = ?, conciliado_por = ?, quien = ?, conciliado_en = ? WHERE id = ? AND estado = 'pendiente'").bind(e.linea_id, ctx.usuario.id, ctx.usuario.nombre, ctx.ahora, m.id),
          sentenciaBitacora(ctx, { entidad: "banco", entidadId: m.id, accion: "conciliado", despues: { linea_id: e.linea_id } }),
        ]);
      } catch (err) {
        if (/no corresponde/.test(err instanceof Error ? err.message : String(err))) throw new ErrorUsuario("Esa partida no es del banco o no es del mismo monto que el movimiento.");
        throw err;
      }
      return movimientoCompleto(ctx.db, await exigirMovimiento(ctx.db, m.id));
    },
  }),
  accion({
    id: "banco.desconciliar",
    modulo: "contabilidad",
    titulo: "Deshacer una conciliación",
    descripcion: "Suelta un movimiento conciliado (o quita el «ignorado») para conciliarlo de nuevo. Si se había registrado con «otra cuenta», ese asiento se revierte.",
    roles: ["contador", "gerencia", "administrador", "agente"],
    escribe: true,
    entrada: z.object({ id: z.string().min(3), motivo: z.string().trim().min(3).max(300) }),
    ejecutar: async (ctx, e, emp) => {
      const m = await exigirMovimiento(ctx.db, e.id);
      if (m.estado === "pendiente") throw new ErrorUsuario("Ese movimiento no está conciliado.", "conflicto");
      const st: D1PreparedStatement[] = [];
      if (m.linea_id) {
        const a = await uno<FilaAsiento>(ctx.db, "SELECT a.* FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id WHERE l.id = ?", m.linea_id);
        if (a && a.origen_tipo === "banco" && a.origen_id === m.id && !a.revertido) {
          exigirPeriodoAbierto(emp, a.fecha);
          st.push(...(await sentenciasReverso(ctx, a, a.origen_tipo, a.origen_id, e.motivo, ctx.usuario.nombre)));
        }
      }
      st.push(
        ctx.db.prepare("UPDATE banco_movimientos SET estado = 'pendiente', linea_id = NULL, conciliado_por = NULL, quien = NULL, conciliado_en = NULL, motivo = NULL WHERE id = ?").bind(m.id),
        ctx.db.prepare("DELETE FROM banco_lineas WHERE movimiento_id = ?").bind(m.id),
        sentenciaBitacora(ctx, { entidad: "banco", entidadId: m.id, accion: "desconciliado", motivo: e.motivo }),
      );
      await ctx.db.batch(st);
      return movimientoCompleto(ctx.db, await exigirMovimiento(ctx.db, m.id));
    },
  }),
  accion({
    id: "banco.ignorar",
    modulo: "contabilidad",
    titulo: "Ignorar un movimiento del banco",
    descripcion: "Marca un movimiento del extracto como ignorado (p. ej. una línea repetida o de otra cuenta), con motivo. No se borra.",
    roles: BANCO,
    escribe: true,
    entrada: z.object({ id: z.string().min(3), motivo: z.string().trim().min(5).max(300) }),
    ejecutar: async (ctx, e) => {
      const m = await exigirMovimiento(ctx.db, e.id);
      if (m.estado !== "pendiente") throw new ErrorUsuario("Solo se ignora un movimiento pendiente.", "conflicto");
      await ctx.db.batch([
        ctx.db.prepare("UPDATE banco_movimientos SET estado = 'ignorado', motivo = ?, conciliado_por = ?, quien = ?, conciliado_en = ? WHERE id = ? AND estado = 'pendiente'").bind(e.motivo, ctx.usuario.id, ctx.usuario.nombre, ctx.ahora, m.id),
        sentenciaBitacora(ctx, { entidad: "banco", entidadId: m.id, accion: "ignorado", motivo: e.motivo }),
      ]);
      return movimientoCompleto(ctx.db, await exigirMovimiento(ctx.db, m.id));
    },
  }),
  accion({
    id: "banco.registrar_gasto",
    modulo: "contabilidad",
    titulo: "Registrar como gasto un movimiento del banco",
    descripcion: "Una salida del banco que no estaba en los libros (comisión, cargo, pago con tarjeta): registra el gasto pagado por transferencia con esa fecha y monto, y lo deja conciliado.",
    roles: ["caja", "contador", "gerencia", "administrador", "agente"],
    escribe: true,
    sinRepetir: 60,
    aprobacion: "gastos",
    resumen: (e) => `Registrar como gasto el movimiento del banco ${e.id}${e.descripcion ? ` («${e.descripcion}»)` : ""}`,
    entrada: z.object({
      id: z.string().min(3),
      categoria: z.enum(CATEGORIAS_GASTO.map(([k]) => k) as [string, ...string[]]),
      descripcion: z.string().trim().min(2).max(300).optional(),
      proveedor_id: z.string().min(3).optional().nullable(),
      con_itbms: z.boolean().optional().describe("true: el monto ya trae el 7 % de ITBMS."),
    }),
    ejecutar: async (ctx, e, emp) => {
      const m = await exigirMovimiento(ctx.db, e.id);
      if (m.estado !== "pendiente") throw new ErrorUsuario("Ese movimiento ya no está pendiente.", "conflicto");
      if (m.monto >= 0) throw new ErrorUsuario("Ese movimiento es una entrada al banco, no un gasto.");
      exigirPeriodoAbierto(emp, m.fecha);
      const total = -m.monto;
      const subtotal = e.con_itbms ? Math.round((total * 10_000) / 10_700) : total;
      const { hacer } = await import("./ejecutar");
      const g = await hacer<{ id: string; numero: string }>(ctx, "gastos.registrar", {
        fecha: m.fecha,
        categoria: e.categoria,
        descripcion: e.descripcion ?? m.descripcion,
        proveedor_id: e.proveedor_id ?? null,
        subtotal: (subtotal / 100).toFixed(2),
        itbms: ((total - subtotal) / 100).toFixed(2),
        metodo: "transferencia",
        // Ya pasó la misma puerta (grupo «gastos»): aprobada o sin aprobación en esta empresa.
      }, { confirmada: true });
      await asentarPendientes(ctx);
      const linea = await uno<{ id: string }>(
        ctx.db,
        `SELECT l.id FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
         WHERE a.origen_tipo = 'gasto' AND a.origen_id = ? AND a.evento = 'pago' AND a.tipo = 'asiento' AND a.revertido = 0 AND l.cuenta = '1102'`,
        g.id,
      );
      if (linea) {
        await ctx.db.prepare("UPDATE banco_movimientos SET estado = 'conciliado', linea_id = ?, conciliado_por = ?, quien = ?, conciliado_en = ? WHERE id = ? AND estado = 'pendiente'").bind(linea.id, ctx.usuario.id, ctx.usuario.nombre, ctx.ahora, m.id).run();
      }
      return { gasto: g, movimiento: await movimientoCompleto(ctx.db, await exigirMovimiento(ctx.db, m.id)) };
    },
  }),
  accion({
    id: "banco.otra_cuenta",
    modulo: "contabilidad",
    titulo: "Registrar un movimiento del banco contra otra cuenta",
    descripcion:
      "Un movimiento del banco que no es venta, cobro ni gasto: aporte o retiro del dueño (3102), capital (3101), depósito de efectivo de la caja (1101), préstamo (2201), intereses ganados (4201)… Hace el asiento y lo deja conciliado.",
    roles: ["contador", "gerencia", "administrador", "agente"],
    escribe: true,
    sensible: true,
    entrada: z.object({ id: z.string().min(3), cuenta: z.string().regex(/^\d{4}$/), concepto: z.string().trim().min(3).max(300).optional() }),
    resumen: (e) => `Registrar el movimiento ${e.id} contra la cuenta ${e.cuenta}`,
    ejecutar: async (ctx, e, emp) => {
      const m = await exigirMovimiento(ctx.db, e.id);
      if (m.estado !== "pendiente") throw new ErrorUsuario("Ese movimiento ya no está pendiente.", "conflicto");
      if (e.cuenta === CUENTA.BANCO) throw new ErrorUsuario("La contrapartida no puede ser el mismo banco.");
      await exigirCuentas(ctx.db, [e.cuenta]);
      exigirPeriodoAbierto(emp, m.fecha);
      const monto = Math.abs(m.monto);
      const partidas: Partida[] = m.monto > 0
        ? [{ cuenta: CUENTA.BANCO, debe: monto, haber: 0 }, { cuenta: e.cuenta, debe: 0, haber: monto }]
        : [{ cuenta: e.cuenta, debe: monto, haber: 0 }, { cuenta: CUENTA.BANCO, debe: 0, haber: monto }];
      const version = await siguienteVersion(ctx.db, "banco", m.id, "contrapartida");
      const r = sentenciasAsiento(ctx, { fecha: m.fecha, concepto: e.concepto ?? m.descripcion, origen_tipo: "banco", origen_id: m.id, evento: "contrapartida", version, tipo: "asiento", huella: await huellaDe({ fecha: m.fecha, partidas }), partidas }, ctx.usuario.nombre);
      const lineaBanco = r.lineas.find((l) => l.cuenta === CUENTA.BANCO)!;
      await ctx.db.batch([
        ...r.sentencias,
        ctx.db.prepare("UPDATE banco_movimientos SET estado = 'conciliado', linea_id = ?, conciliado_por = ?, quien = ?, conciliado_en = ? WHERE id = ? AND estado = 'pendiente'").bind(lineaBanco.id, ctx.usuario.id, ctx.usuario.nombre, ctx.ahora, m.id),
        sentenciaBitacora(ctx, { entidad: "banco", entidadId: m.id, accion: "otra_cuenta", despues: { cuenta: e.cuenta, monto: m.monto } }),
      ]);
      return movimientoCompleto(ctx.db, await exigirMovimiento(ctx.db, m.id));
    },
  }),
  accion({
    id: "banco.cuadre",
    modulo: "contabilidad",
    titulo: "Cuadre del mes con el banco",
    descripcion:
      "¿La utilidad del mes cuadra con el banco? Muestra el puente de la utilidad al cambio en caja y banco (ITBMS, por cobrar, por pagar, otros), los movimientos del banco sin conciliar y lo de los libros que no aparece en el banco. saldo_extracto (opcional): el saldo final que dice el banco, para compararlo.",
    roles: BANCO,
    escribe: false,
    entrada: z.object({ mes: MES.optional(), saldo_extracto: z.union([z.number(), z.string()]).optional() }),
    ejecutar: async (ctx, e) => {
      let saldo: number | null = null;
      if (e.saldo_extracto !== undefined && String(e.saldo_extracto).trim() !== "") {
        const s = String(e.saldo_extracto).trim();
        const neg = s.startsWith("-");
        const c = aCentavos(neg ? s.slice(1) : s);
        if (c === null) throw new ErrorUsuario("El saldo del banco se escribe como 1234.56.");
        saldo = neg ? -c : c;
      }
      return cuadreBanco(ctx.db, e.mes ?? mesDe(ctx.ahora), saldo);
    },
  }),

  // ── Impuestos ────────────────────────────────────────────────────────────
  accion({
    id: "impuestos.itbms",
    modulo: "contabilidad",
    titulo: "ITBMS del mes",
    descripcion: "Lo que se declara de ITBMS en un mes: ventas gravadas y exentas, ITBMS cobrado (débito), ITBMS pagado en compras (crédito) y lo que queda por pagar a la DGI.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ mes: MES.optional() }),
    ejecutar: async (ctx, e) => itbmsMes(ctx.db, e.mes ?? mesDe(ctx.ahora)),
  }),
  accion({
    id: "impuestos.itbms_anio",
    modulo: "contabilidad",
    titulo: "ITBMS mes por mes del año",
    descripcion: "El resumen de ITBMS de los doce meses de un año: débito, crédito, a pagar y si ya se registró el pago.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ anio: ANIO.optional() }),
    ejecutar: async (ctx, e) => {
      const anio = e.anio ?? hoyPanama(ctx.ahora).slice(0, 4);
      const meses = await Promise.all(Array.from({ length: 12 }, (_, i) => itbmsMes(ctx.db, `${anio}-${String(i + 1).padStart(2, "0")}`)));
      return { anio, meses };
    },
  }),
  accion({
    id: "impuestos.pagar_itbms",
    modulo: "contabilidad",
    titulo: "Registrar el pago del ITBMS de un mes",
    descripcion: "Registra que se pagó a la DGI el ITBMS de un mes: cruza el débito con el crédito y saca la diferencia del banco (o de la caja). Solo si hay ITBMS por pagar. Sensible.",
    roles: ASIENTAN,
    escribe: true,
    sinRepetir: 60,
    sensible: true,
    entrada: z.object({ mes: MES, fecha: FECHA.optional(), metodo: z.enum(["transferencia", "ach", "tarjeta", "cheque", "efectivo"]).optional() }),
    resumen: (e) => `Registrar el pago del ITBMS de ${e.mes}`,
    ejecutar: async (ctx, e, emp) => {
      const r = await itbmsMes(ctx.db, e.mes);
      if (r.pagado) throw new ErrorUsuario(`El ITBMS de ${e.mes} ya está registrado como pagado (${r.pagado.numero}).`, "conflicto");
      if (r.a_pagar <= 0) throw new ErrorUsuario(`En ${e.mes} no hay ITBMS por pagar (el crédito es igual o mayor que el débito).`);
      const fecha = e.fecha ?? hoyPanama(ctx.ahora);
      if (fecha < `${e.mes}-01`) throw new ErrorUsuario("El pago no puede ser antes del mes que se declara.");
      exigirPeriodoAbierto(emp, fecha);
      const partidas: Partida[] = [
        { cuenta: CUENTA.ITBMS_POR_PAGAR, debe: r.debito, haber: 0 },
        { cuenta: CUENTA.ITBMS_PAGADO, debe: 0, haber: r.credito },
        { cuenta: cuentaDeDinero(e.metodo ?? "transferencia"), debe: 0, haber: r.a_pagar },
      ];
      const version = await siguienteVersion(ctx.db, "itbms", e.mes, "pago");
      const s = sentenciasAsiento(ctx, { fecha, concepto: `Pago del ITBMS de ${e.mes} a la DGI`, origen_tipo: "itbms", origen_id: e.mes, evento: "pago", version, tipo: "asiento", huella: await huellaDe({ fecha, partidas }), partidas }, ctx.usuario.nombre);
      await ctx.db.batch([...s.sentencias, sentenciaBitacora(ctx, { entidad: "asiento", entidadId: s.id, accion: "pago_itbms", despues: { mes: e.mes, monto: r.a_pagar } })]);
      await conciliarSolo(ctx);
      return { ...(await itbmsMes(ctx.db, e.mes)), asiento: await verAsiento(ctx.db, s.id) };
    },
  }),
  accion({
    id: "impuestos.renta",
    modulo: "contabilidad",
    titulo: "Estimado de renta del año",
    descripcion: "Estimado del impuesto sobre la renta de un año con lo que está en el sistema (Código Fiscal de Panamá, arts. 699 y 700). No sustituye la declaración que prepara el contador.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ anio: ANIO.optional() }),
    ejecutar: async (ctx, e, emp) => rentaAnio(ctx.db, e.anio ?? hoyPanama(ctx.ahora).slice(0, 4), ajustesContabilidad(emp).contribuyente, hoyPanama(ctx.ahora)),
  }),
];

export type { Ctx };
