import { z } from "zod";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import { exigirPeriodoAbierto, moduloEncendido } from "../nucleo/empresa";
import { hoyPanama, id, todos, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { aCentavos, formatoDinero } from "../nucleo/dinero";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { NUMERO_TOMADO, subirContador } from "../nucleo/secuencias";
import type { Rol } from "../nucleo/roles";
import {
  LINEA_ENTRADA,
  PERIODO,
  FECHA,
  cantidadMil,
  calcularLinea,
  leerLineas,
  lineaVista,
  resolverLineas,
  sentenciasLineas,
  sumarDias,
  totalesDe,
  type Linea,
} from "../nucleo/lineas";
import { verContacto } from "./contactos";
import { facturaCompleta, sentenciasBorrador, verFactura } from "./facturacion";
import { ajustesVentas } from "./sistema";
import { batchConInventario, sentenciasDevolucion, sentenciasSalida } from "../inventario/existencias";


export type EstadoVenta = "cotizacion" | "enviada" | "confirmada" | "facturada" | "cancelada";
export const NOMBRE_ESTADO_VENTA: Record<EstadoVenta, string> = {
  cotizacion: "Cotización",
  enviada: "Cotización enviada",
  confirmada: "Confirmada",
  facturada: "Facturada",
  cancelada: "Cancelada",
};

export interface Venta {
  id: string;
  numero: string;
  contacto_id: string;
  vendedor_id: string | null;
  estado: EstadoVenta;
  fecha: string;
  valida_hasta: string | null;
  subtotal: number;
  descuento: number;
  itbms: number;
  total: number;
  nota: string;
  origen: string;
  factura_id: string | null;
  motivo_cancelacion: string | null;
  creada_por: string | null;
  creada_en: number;
  actualizada_en: number;
}

const VENDEN: readonly Rol[] = ["vendedor", "caja", "gerencia", "administrador", "agente"];
const VEN: readonly Rol[] = ["vendedor", "caja", "contador", "gerencia", "administrador", "agente"];

/** Tope de descuento sin Gerencia (Ajustes › Ventas). Por defecto 10 %. */
export function topeDescuentoBp(emp: Empresa): number {
  const v = Number((emp.ajustes.ventas as { descuento_max?: number } | undefined)?.descuento_max);
  return Number.isFinite(v) && v >= 0 && v <= 100 ? Math.round(v * 100) : 1000;
}

function revisarDescuentos(ctx: Ctx, emp: Empresa, lineas: Linea[]): void {
  if (ctx.usuario.rol === "gerencia" || ctx.usuario.rol === "administrador") return;
  const tope = topeDescuentoBp(emp);
  const pasa = lineas.find((l) => l.descuento_bp > tope);
  if (pasa) {
    throw new ErrorUsuario(
      `El descuento de «${pasa.descripcion.slice(0, 40)}» (${pasa.descuento_bp / 100} %) pasa de su tope (${tope / 100} %). Pídale a Gerencia que lo apruebe o que lo ponga.`,
      "prohibido",
    );
  }
}

async function exigirVenta(ctx: Ctx, vid: string): Promise<Venta> {
  const v = await uno<Venta>(ctx.db, "SELECT * FROM ventas WHERE id = ?", vid);
  if (!v) throw new ErrorUsuario("No encontré esa venta.", "no_encontrado");
  // El vendedor ve las suyas; los demás, todas.
  if (ctx.usuario.rol === "vendedor" && v.vendedor_id && v.vendedor_id !== ctx.usuario.id) {
    throw new ErrorUsuario("Esa venta es de otra persona.", "prohibido");
  }
  return v;
}

async function exigirCliente(ctx: Ctx, cid: string) {
  const c = await verContacto(ctx.db, cid);
  if (!c) throw new ErrorUsuario("No encontré ese contacto.", "no_encontrado");
  if (c.archivado) throw new ErrorUsuario(`${c.nombre} está archivado. Recupérelo antes de venderle.`);
  return c;
}

export async function ventaCompleta(db: D1Database, v: Venta) {
  const [lineas, contacto] = await Promise.all([
    leerLineas(db, v.id),
    uno<{ id: string; nombre: string; celular: string | null; correo: string | null }>(db, "SELECT id, nombre, celular, correo FROM contactos WHERE id = ?", v.contacto_id),
  ]);
  return { ...v, total_texto: formatoDinero(v.total), estado_texto: NOMBRE_ESTADO_VENTA[v.estado], contacto, lineas: lineas.map(lineaVista) };
}
export type VentaCompleta = Awaited<ReturnType<typeof ventaCompleta>>;

export const FILTRO_VENTAS = z.object({
  estado: z.enum(["cotizacion", "enviada", "confirmada", "facturada", "cancelada", "abiertas"]).optional().describe("abiertas = cotización, enviada o confirmada."),
  contacto_id: z.string().optional(),
  texto: z.string().trim().max(100).optional(),
  pagina: z.number().int().min(1).optional(),
});

export const accionesVentas = [
  accion({
    id: "ventas.buscar",
    modulo: "ventas",
    titulo: "Buscar ventas y cotizaciones",
    descripcion: "Lista cotizaciones y ventas por estado (cotizacion, enviada, confirmada, facturada, cancelada o abiertas), cliente o número. Un vendedor ve solo las suyas.",
    roles: VEN,
    escribe: false,
    entrada: FILTRO_VENTAS,
    ejecutar: async (ctx, e) => {
      const cond: string[] = [];
      const p: unknown[] = [];
      if (e.estado === "abiertas") cond.push("v.estado IN ('cotizacion', 'enviada', 'confirmada')");
      else if (e.estado) { cond.push("v.estado = ?"); p.push(e.estado); }
      if (e.contacto_id) { cond.push("v.contacto_id = ?"); p.push(e.contacto_id); }
      if (ctx.usuario.rol === "vendedor") { cond.push("(v.vendedor_id = ? OR v.vendedor_id IS NULL)"); p.push(ctx.usuario.id); }
      if (e.texto) {
        const t = `%${e.texto.replace(/[%_]/g, "")}%`;
        cond.push("(v.numero LIKE ? OR c.nombre LIKE ?)");
        p.push(t, t);
      }
      const where = cond.length ? `WHERE ${cond.join(" AND ")}` : "";
      const pagina = e.pagina ?? 1;
      const total = (await uno<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM ventas v JOIN contactos c ON c.id = v.contacto_id ${where}`, ...p))?.n ?? 0;
      const filas = await todos<Venta & { cliente: string }>(
        ctx.db,
        `SELECT v.*, c.nombre AS cliente FROM ventas v JOIN contactos c ON c.id = v.contacto_id ${where} ORDER BY v.creada_en DESC LIMIT 50 OFFSET ?`,
        ...p,
        (pagina - 1) * 50,
      );
      return { total, pagina, filas: filas.map((v) => ({ ...v, total_texto: formatoDinero(v.total), estado_texto: NOMBRE_ESTADO_VENTA[v.estado] })) };
    },
  }),
  accion({
    id: "ventas.ver",
    modulo: "ventas",
    titulo: "Ver una venta o cotización",
    descripcion: "Una cotización o venta con sus líneas y totales.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ id: z.string().min(3) }),
    ejecutar: async (ctx, e) => ventaCompleta(ctx.db, await exigirVenta(ctx, e.id)),
  }),
  accion({
    id: "ventas.crear",
    modulo: "ventas",
    titulo: "Crear cotización",
    descripcion:
      "Crea una cotización (VEN-00001) para un cliente con sus líneas. Precios SIN ITBMS; el ITBMS se suma solo. Un descuento por encima del tope del vendedor (Ajustes, 10 % por defecto) lo pone Gerencia.",
    roles: VENDEN,
    escribe: true,
    sinRepetir: 20,
    entrada: z.object({
      contacto_id: z.string().min(3),
      lineas: z.array(LINEA_ENTRADA).min(1).max(200),
      valida_dias: z.number().int().min(1).max(180).optional().describe("Días que vale la cotización. Por defecto 15."),
      nota: z.string().trim().max(2000).optional().describe("Condiciones o detalle que sale en la cotización."),
    }),
    ejecutar: async (ctx, e, emp) => {
      await exigirCliente(ctx, e.contacto_id);
      const vid = id("ven");
      const lineas = await resolverLineas(ctx.db, vid, e.lineas);
      revisarDescuentos(ctx, emp, lineas);
      const t = totalesDe(lineas);
      const fecha = hoyPanama(ctx.ahora);
      await ctx.db.batch([
        subirContador(ctx.db, "venta"),
        ctx.db
          .prepare(
            `INSERT INTO ventas (id, numero, contacto_id, vendedor_id, estado, fecha, valida_hasta, subtotal, descuento, itbms, total, nota, origen, creada_por, creada_en, actualizada_en)
             VALUES (?, ${NUMERO_TOMADO}, ?, ?, 'cotizacion', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(vid, "venta", e.contacto_id, ctx.usuario.rol === "agente" ? null : ctx.usuario.id, fecha, sumarDias(fecha, e.valida_dias ?? ajustesVentas(emp).dias_validez), t.subtotal, t.descuento, t.itbms, t.total, e.nota ?? "", ctx.canal, ctx.usuario.id, ctx.ahora, ctx.ahora),
        ...sentenciasLineas(ctx.db, lineas),
        sentenciaBitacora(ctx, { entidad: "venta", entidadId: vid, accion: "creada", despues: { contacto_id: e.contacto_id, total: t.total } }),
      ]);
      return ventaCompleta(ctx.db, await exigirVenta(ctx, vid));
    },
  }),
  accion({
    id: "ventas.actualizar",
    modulo: "ventas",
    titulo: "Cambiar una cotización",
    descripcion: "Cambia las líneas (las reemplaza todas), el cliente o la nota de una cotización que aún no está confirmada.",
    roles: VENDEN,
    escribe: true,
    entrada: z.object({
      id: z.string().min(3),
      contacto_id: z.string().min(3).optional(),
      lineas: z.array(LINEA_ENTRADA).min(1).max(200).optional(),
      nota: z.string().trim().max(2000).optional(),
    }),
    ejecutar: async (ctx, e, emp) => {
      const v = await exigirVenta(ctx, e.id);
      if (v.estado !== "cotizacion" && v.estado !== "enviada") throw new ErrorUsuario("Solo se cambia una cotización que aún no está confirmada.", "bloqueado");
      if (e.contacto_id) await exigirCliente(ctx, e.contacto_id);
      const lineas = e.lineas ? await resolverLineas(ctx.db, v.id, e.lineas) : await leerLineas(ctx.db, v.id);
      if (e.lineas) revisarDescuentos(ctx, emp, lineas);
      const t = totalesDe(lineas);
      await ctx.db.batch([
        ...(e.lineas ? [ctx.db.prepare("DELETE FROM lineas WHERE documento_id = ?").bind(v.id), ...sentenciasLineas(ctx.db, lineas)] : []),
        ctx.db
          .prepare("UPDATE ventas SET contacto_id = ?, nota = ?, subtotal = ?, descuento = ?, itbms = ?, total = ?, actualizada_en = ? WHERE id = ?")
          .bind(e.contacto_id ?? v.contacto_id, e.nota ?? v.nota, t.subtotal, t.descuento, t.itbms, t.total, ctx.ahora, v.id),
        sentenciaBitacora(ctx, { entidad: "venta", entidadId: v.id, accion: "cambiada", antes: { total: v.total }, despues: { total: t.total } }),
      ]);
      return ventaCompleta(ctx.db, await exigirVenta(ctx, v.id));
    },
  }),
  accion({
    id: "ventas.cambiar_estado",
    modulo: "ventas",
    titulo: "Marcar enviada, confirmar o cancelar",
    descripcion: "Mueve una venta: «enviada» (se la mandó al cliente), «confirmada» (el cliente dijo que sí: saca del inventario los productos que lo llevan, y no confirma si no alcanza) o «cancelada» (con motivo; si estaba confirmada, la mercancía vuelve). Una facturada ya no se cancela aquí: se anula su factura.",
    roles: VENDEN,
    escribe: true,
    entrada: z.object({
      id: z.string().min(3),
      estado: z.enum(["enviada", "confirmada", "cancelada"]),
      motivo: z.string().trim().min(3).max(300).optional().describe("Obligatorio para cancelar."),
    }),
    ejecutar: async (ctx, e, emp) => {
      const v = await exigirVenta(ctx, e.id);
      const permitido: Record<string, EstadoVenta[]> = { enviada: ["cotizacion"], confirmada: ["cotizacion", "enviada"], cancelada: ["cotizacion", "enviada", "confirmada"] };
      if (!permitido[e.estado]!.includes(v.estado)) throw new ErrorUsuario(`Una venta ${NOMBRE_ESTADO_VENTA[v.estado].toLowerCase()} no pasa a ${e.estado}.`, "conflicto");
      if (e.estado === "cancelada" && !e.motivo) throw new ErrorUsuario("Escriba por qué se cancela.");
      // Confirmar saca la mercancía; cancelar una confirmada la devuelve. En la misma transacción.
      const hoy = hoyPanama(ctx.ahora);
      const inventario =
        e.estado === "confirmada"
          ? await sentenciasSalida(ctx, emp, await leerLineas(ctx.db, v.id), { tipo: "venta", id: v.id, numero: v.numero }, hoy)
          : e.estado === "cancelada" && v.estado === "confirmada"
            ? await sentenciasDevolucion(ctx, { tipo: "venta", id: v.id, numero: v.numero }, hoy, `cancelada: ${e.motivo}`)
            : [];
      await batchConInventario(ctx.db, [
        ...inventario,
        ctx.db.prepare("UPDATE ventas SET estado = ?, motivo_cancelacion = ?, actualizada_en = ? WHERE id = ?").bind(e.estado, e.estado === "cancelada" ? e.motivo! : v.motivo_cancelacion, ctx.ahora, v.id),
        sentenciaBitacora(ctx, { entidad: "venta", entidadId: v.id, accion: e.estado, antes: { estado: v.estado }, despues: { estado: e.estado }, ...(e.motivo ? { motivo: e.motivo } : {}) }),
      ]);
      return ventaCompleta(ctx.db, await exigirVenta(ctx, v.id));
    },
  }),
  accion({
    id: "ventas.facturar",
    modulo: "ventas",
    titulo: "Facturar una venta",
    descripcion: "Crea el BORRADOR de factura de una venta (confirmándola si era cotización). Después hay que publicar la factura.",
    roles: ["caja", "gerencia", "administrador", "agente", "vendedor"],
    escribe: true,
    entrada: z.object({ id: z.string().min(3), dias_credito: z.number().int().min(0).max(120).optional() }),
    ejecutar: async (ctx, e, emp) => {
      if (!moduloEncendido(emp, "facturacion")) throw new ErrorUsuario("Encienda Facturación en Ajustes para facturar.", "apagado");
      const v = await exigirVenta(ctx, e.id);
      if (v.estado === "facturada" || v.factura_id) throw new ErrorUsuario("Esa venta ya tiene factura.", "conflicto");
      if (v.estado === "cancelada") throw new ErrorUsuario("Esa venta está cancelada.", "conflicto");
      const existe = await uno<{ id: string }>(ctx.db, "SELECT id FROM facturas WHERE origen_tipo = 'venta' AND origen_id = ? AND estado = 'borrador'", v.id);
      if (existe) return facturaCompleta(ctx.db, (await verFactura(ctx.db, existe.id))!);
      const fecha = hoyPanama(ctx.ahora);
      exigirPeriodoAbierto(emp, fecha);
      const fid = id("fac");
      const lineas = (await leerLineas(ctx.db, v.id)).map((l, i) => ({ ...l, id: id("lin"), documento_id: fid, orden: i }));
      const dias = e.dias_credito ?? (Number((emp.ajustes.facturacion as { dias_credito?: number } | undefined)?.dias_credito) || 15);
      const salida = v.estado === "cotizacion" || v.estado === "enviada" ? await sentenciasSalida(ctx, emp, lineas, { tipo: "venta", id: v.id, numero: v.numero }, fecha) : [];
      await batchConInventario(ctx.db, [
        ...salida,
        ...sentenciasBorrador(ctx, fid, { contacto_id: v.contacto_id, lineas, fecha, vence: sumarDias(fecha, dias), nota: v.nota, origen_tipo: "venta", origen_id: v.id }),
        ctx.db.prepare("UPDATE ventas SET estado = 'confirmada', actualizada_en = ? WHERE id = ? AND estado IN ('cotizacion', 'enviada')").bind(ctx.ahora, v.id),
      ]);
      return facturaCompleta(ctx.db, (await verFactura(ctx.db, fid))!);
    },
  }),
];

// ── Igualas ────────────────────────────────────────────────────────────────
export interface Iguala {
  id: string;
  contacto_id: string;
  articulo_id: string;
  descripcion: string;
  precio: number;
  cantidad: number;
  periodicidad: "mensual" | "trimestral" | "anual";
  dias_credito: number;
  inicio: string;
  fin: string | null;
  estado: "activa" | "pausada" | "terminada";
  creada_por: string | null;
  creada_en: number;
  actualizada_en: number;
}

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
export const nombrePeriodo = (p: string) => `${MESES[Number(p.slice(5, 7)) - 1]} ${p.slice(0, 4)}`;

const mesesEntre = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + (Number(b.slice(5, 7)) - Number(a.slice(5, 7)));

/** ¿Le toca factura a esta iguala en este periodo? */
export function tocaEn(i: Pick<Iguala, "inicio" | "fin" | "periodicidad" | "estado">, periodo: string): boolean {
  if (i.estado !== "activa") return false;
  if (periodo < i.inicio) return false;
  if (i.fin && periodo > i.fin) return false;
  const m = mesesEntre(i.inicio, periodo);
  const cada = i.periodicidad === "anual" ? 12 : i.periodicidad === "trimestral" ? 3 : 1;
  return m % cada === 0;
}

async function exigirIguala(ctx: Ctx, iid: string): Promise<Iguala> {
  const i = await uno<Iguala>(ctx.db, "SELECT * FROM igualas WHERE id = ?", iid);
  if (!i) throw new ErrorUsuario("No encontré esa iguala.", "no_encontrado");
  return i;
}

function igualaVista(i: Iguala & { cliente?: string; servicio?: string }) {
  const c = calcularLinea(i.cantidad, i.precio, 0, "itbms7");
  return { ...i, precio_texto: formatoDinero(i.precio), cantidad_texto: String(i.cantidad / 1000), base_texto: formatoDinero(c.base) };
}

const dineroIguala = z.union([z.number(), z.string()]).transform((v, c) => {
  const n = aCentavos(v);
  if (n === null || n < 0) {
    c.addIssue({ code: "custom", message: "Escriba un monto como 500 o 500.00." });
    return z.NEVER;
  }
  return n;
});

export const accionesIgualas = [
  accion({
    id: "igualas.buscar",
    modulo: "ventas",
    disponibleSi: (e) => e.modo !== "productos",
    titulo: "Ver las igualas",
    descripcion: "Las igualas (servicios que se cobran cada mes) por estado o cliente, con lo que se cobra en cada una.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ estado: z.enum(["activa", "pausada", "terminada"]).optional(), contacto_id: z.string().optional() }),
    ejecutar: async (ctx, e) => {
      const cond: string[] = [];
      const p: unknown[] = [];
      if (e.estado) { cond.push("i.estado = ?"); p.push(e.estado); }
      if (e.contacto_id) { cond.push("i.contacto_id = ?"); p.push(e.contacto_id); }
      const where = cond.length ? `WHERE ${cond.join(" AND ")}` : "";
      const filas = await todos<Iguala & { cliente: string; servicio: string }>(
        ctx.db,
        `SELECT i.*, c.nombre AS cliente, a.nombre AS servicio FROM igualas i
         JOIN contactos c ON c.id = i.contacto_id JOIN articulos a ON a.id = i.articulo_id ${where}
         ORDER BY CASE i.estado WHEN 'activa' THEN 0 WHEN 'pausada' THEN 1 ELSE 2 END, c.nombre COLLATE NOCASE`,
        ...p,
      );
      const mensual = filas.filter((i) => i.estado === "activa" && i.periodicidad === "mensual").reduce((s, i) => s + calcularLinea(i.cantidad, i.precio, 0, "itbms7").base, 0);
      return { filas: filas.map(igualaVista), mensual_sin_itbms: mensual, mensual_texto: formatoDinero(mensual) };
    },
  }),
  accion({
    id: "igualas.facturas",
    modulo: "ventas",
    disponibleSi: (e) => e.modo !== "productos",
    titulo: "Ver las facturas de las igualas",
    descripcion: "Las facturas que salieron de las igualas: de un mes (periodo AAAA-MM) o de una iguala (iguala_id). Sin datos, el resumen de los últimos 12 meses con cuántas faltan por emitir.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ periodo: z.string().regex(/^\d{4}-\d{2}$/).optional(), iguala_id: z.string().optional() }),
    ejecutar: async (ctx, e) => {
      if (!e.periodo && !e.iguala_id) {
        const meses = await todos<{ periodo: string; n: number; borradores: number; total: number }>(
          ctx.db,
          "SELECT periodo, COUNT(*) AS n, SUM(estado = 'borrador') AS borradores, SUM(total) AS total FROM facturas WHERE origen_tipo = 'iguala' AND estado IN ('borrador', 'publicada') GROUP BY periodo ORDER BY periodo DESC LIMIT 12",
        );
        return { meses: meses.map((m) => ({ ...m, total_texto: formatoDinero(m.total) })) };
      }
      const filas = await todos<{ id: string; numero: string | null; periodo: string; estado: string; total: number; cliente: string }>(
        ctx.db,
        `SELECT f.id, f.numero, f.periodo, f.estado, f.total, c.nombre AS cliente FROM facturas f JOIN contactos c ON c.id = f.contacto_id
         WHERE f.origen_tipo = 'iguala' AND (?1 IS NULL OR f.periodo = ?1) AND (?2 IS NULL OR f.origen_id = ?2)${e.iguala_id ? "" : " AND f.estado IN ('borrador', 'publicada')"}
         ORDER BY f.periodo DESC, c.nombre COLLATE NOCASE LIMIT 500`,
        e.periodo ?? null,
        e.iguala_id ?? null,
      );
      const total = filas.reduce((s, f) => s + (f.estado === "borrador" || f.estado === "publicada" ? f.total : 0), 0);
      return { filas: filas.map((f) => ({ ...f, total_texto: formatoDinero(f.total) })), total, total_texto: formatoDinero(total) };
    },
  }),
  accion({
    id: "igualas.crear",
    modulo: "ventas",
    disponibleSi: (e) => e.modo !== "productos",
    titulo: "Crear iguala",
    descripcion: "Le pone a un cliente un servicio que se le cobra cada mes (o cada trimestre/año, según el servicio). El precio va SIN ITBMS; si no se da, se usa el del servicio. inicio = primer mes que se cobra (AAAA-MM).",
    roles: ["gerencia", "administrador", "agente"],
    escribe: true,
    sinRepetir: 20,
    aprobacion: "igualas",
    resumen: (e) => `Crear una iguala para ${e.contacto_id}${e.precio !== undefined ? ` a ${formatoDinero(e.precio)} al mes` : ""} desde ${e.inicio}`,
    entrada: z.object({
      contacto_id: z.string().min(3),
      articulo_id: z.string().min(3).describe("El servicio o iguala (art_…)."),
      precio: dineroIguala.optional().describe("Precio mensual SIN ITBMS, en dólares."),
      cantidad: cantidadMil.optional(),
      descripcion: z.string().trim().max(300).optional(),
      inicio: PERIODO,
      fin: PERIODO.optional().nullable(),
      dias_credito: z.number().int().min(0).max(120).optional(),
    }),
    ejecutar: async (ctx, e) => {
      await exigirCliente(ctx, e.contacto_id);
      const a = await uno<{ id: string; nombre: string; tipo: string; precio: number; periodicidad: string | null; activo: number }>(
        ctx.db,
        "SELECT id, nombre, tipo, precio, periodicidad, activo FROM articulos WHERE id = ?",
        e.articulo_id,
      );
      if (!a || !a.activo) throw new ErrorUsuario("No encontré ese servicio (o está archivado).", "no_encontrado");
      if (a.tipo !== "iguala" && a.tipo !== "servicio") throw new ErrorUsuario("Una iguala es de un servicio, no de un producto.");
      if (e.fin && e.fin < e.inicio) throw new ErrorUsuario("El último mes no puede ser antes del primero.");
      const iid = id("igu");
      const periodicidad = (a.periodicidad ?? "mensual") as Iguala["periodicidad"];
      await ctx.db.batch([
        ctx.db
          .prepare(
            `INSERT INTO igualas (id, contacto_id, articulo_id, descripcion, precio, cantidad, periodicidad, dias_credito, inicio, fin, estado, creada_por, creada_en, actualizada_en)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'activa', ?, ?, ?)`,
          )
          .bind(iid, e.contacto_id, a.id, e.descripcion ?? "", e.precio ?? a.precio, e.cantidad ?? 1000, periodicidad, e.dias_credito ?? 15, e.inicio, e.fin ?? null, ctx.usuario.id, ctx.ahora, ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "iguala", entidadId: iid, accion: "creada", despues: { contacto_id: e.contacto_id, servicio: a.nombre, precio: e.precio ?? a.precio, inicio: e.inicio } }),
      ]);
      return igualaVista(await exigirIguala(ctx, iid));
    },
  }),
  accion({
    id: "igualas.actualizar",
    modulo: "ventas",
    disponibleSi: (e) => e.modo !== "productos",
    titulo: "Cambiar una iguala",
    descripcion: "Cambia precio, descripción, días de crédito, último mes o estado (activa, pausada, terminada) de una iguala. Lo ya facturado no cambia.",
    roles: ["gerencia", "administrador", "agente"],
    escribe: true,
    aprobacion: "igualas",
    resumen: (e) => `Cambiar la iguala ${e.id}${e.precio !== undefined ? `: precio a ${formatoDinero(e.precio)} al mes` : ""}${e.estado ? ` (${e.estado})` : ""}`,
    entrada: z.object({
      id: z.string().min(3),
      precio: dineroIguala.optional(),
      descripcion: z.string().trim().max(300).optional(),
      dias_credito: z.number().int().min(0).max(120).optional(),
      fin: PERIODO.optional().nullable(),
      estado: z.enum(["activa", "pausada", "terminada"]).optional(),
    }),
    ejecutar: async (ctx, e) => {
      const i = await exigirIguala(ctx, e.id);
      if (i.estado === "terminada" && e.estado && e.estado !== "terminada") throw new ErrorUsuario("Una iguala terminada no se reactiva: cree una nueva.", "bloqueado");
      const nuevo = {
        precio: e.precio ?? i.precio,
        descripcion: e.descripcion ?? i.descripcion,
        dias_credito: e.dias_credito ?? i.dias_credito,
        fin: e.fin === undefined ? i.fin : e.fin,
        estado: e.estado ?? i.estado,
      };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE igualas SET precio = ?, descripcion = ?, dias_credito = ?, fin = ?, estado = ?, actualizada_en = ? WHERE id = ?")
          .bind(nuevo.precio, nuevo.descripcion, nuevo.dias_credito, nuevo.fin, nuevo.estado, ctx.ahora, i.id),
        sentenciaBitacora(ctx, { entidad: "iguala", entidadId: i.id, accion: "cambiada", antes: { precio: i.precio, estado: i.estado, fin: i.fin }, despues: { precio: nuevo.precio, estado: nuevo.estado, fin: nuevo.fin } }),
      ]);
      return igualaVista(await exigirIguala(ctx, i.id));
    },
  }),
  accion({
    id: "igualas.facturar_mes",
    modulo: "ventas",
    disponibleSi: (e) => e.modo !== "productos",
    titulo: "Facturar las igualas del mes",
    descripcion:
      "Crea los BORRADORES de factura de todas las igualas activas a las que les toca ese mes (AAAA-MM). Nunca factura dos veces el mismo mes. Después se revisan y se publican (facturas.publicar_lote).",
    roles: ["caja", "gerencia", "administrador", "agente"],
    escribe: true,
    entrada: z.object({
      periodo: PERIODO.describe("El mes que se cobra, p. ej. 2027-01."),
      fecha: FECHA.optional().describe("Fecha de las facturas. Por defecto, hoy (o el día 1 del mes si el mes aún no empieza)."),
      solo: z.array(z.string().min(3)).max(500).optional().describe("Solo estas igualas (igu_…). Sin esto, todas."),
    }),
    ejecutar: async (ctx, e, emp) => {
      if (!moduloEncendido(emp, "facturacion")) throw new ErrorUsuario("Encienda Facturación en Ajustes para facturar las igualas.", "apagado");
      const hoy = hoyPanama(ctx.ahora);
      const primero = `${e.periodo}-01`;
      const fecha = e.fecha ?? (hoy > primero ? hoy : primero);
      exigirPeriodoAbierto(emp, fecha);
      const activas = await todos<Iguala & { servicio: string; servicio_desc: string; impuesto: Linea["impuesto"]; cliente: string; archivado: number }>(
        ctx.db,
        `SELECT i.*, a.nombre AS servicio, a.descripcion AS servicio_desc, a.impuesto, c.nombre AS cliente, c.archivado
         FROM igualas i JOIN articulos a ON a.id = i.articulo_id JOIN contactos c ON c.id = i.contacto_id
         WHERE i.estado = 'activa'`,
      );
      const ya = new Set(
        (await todos<{ origen_id: string }>(ctx.db, "SELECT origen_id FROM facturas WHERE origen_tipo = 'iguala' AND periodo = ? AND estado IN ('borrador', 'publicada')", e.periodo)).map((x) => x.origen_id),
      );
      const creadas: { factura_id: string; cliente: string; total: number; total_texto: string }[] = [];
      const omitidas: { iguala_id: string; cliente: string; motivo: string }[] = [];
      for (const i of activas) {
        if (e.solo && !e.solo.includes(i.id)) continue;
        if (!tocaEn(i, e.periodo)) continue;
        if (ya.has(i.id)) { omitidas.push({ iguala_id: i.id, cliente: i.cliente, motivo: "ya facturada ese mes" }); continue; }
        if (i.archivado) { omitidas.push({ iguala_id: i.id, cliente: i.cliente, motivo: "el cliente está archivado" }); continue; }
        const fid = id("fac");
        const c = calcularLinea(i.cantidad, i.precio, 0, i.impuesto);
        const linea: Linea = {
          id: id("lin"),
          documento_id: fid,
          orden: 0,
          articulo_id: i.articulo_id,
          descripcion: `${i.descripcion || i.servicio} — ${nombrePeriodo(e.periodo)}`,
          cantidad: i.cantidad,
          precio: i.precio,
          descuento_bp: 0,
          impuesto: i.impuesto,
          base: c.base,
          itbms: c.itbms,
          total: c.total,
        };
        try {
          await ctx.db.batch(sentenciasBorrador({ ...ctx, ahora: Date.now() }, fid, { contacto_id: i.contacto_id, lineas: [linea], fecha, vence: sumarDias(fecha, i.dias_credito), origen_tipo: "iguala", origen_id: i.id, periodo: e.periodo }));
          creadas.push({ factura_id: fid, cliente: i.cliente, total: c.total, total_texto: formatoDinero(c.total) });
        } catch (err) {
          if (/UNIQUE constraint failed/.test(String(err))) omitidas.push({ iguala_id: i.id, cliente: i.cliente, motivo: "ya facturada ese mes" });
          else throw err;
        }
      }
      const total = creadas.reduce((s, x) => s + x.total, 0);
      return { periodo: e.periodo, fecha, creadas, omitidas, total, total_texto: formatoDinero(total) };
    },
  }),
];
