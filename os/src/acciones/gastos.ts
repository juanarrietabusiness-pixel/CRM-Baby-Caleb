import { z } from "zod";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import { exigirPeriodoAbierto } from "../nucleo/empresa";
import { hoyPanama, id, todos, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { aCentavos, formatoDinero, impuestoDe } from "../nucleo/dinero";
import { diferencias, sentenciaBitacora } from "../nucleo/bitacora";
import { NUMERO_TOMADO, subirContador } from "../nucleo/secuencias";
import { FECHA } from "../nucleo/lineas";
import type { Rol } from "../nucleo/roles";
import type { Modo } from "../nucleo/modulos";
import { deB64 } from "../seguridad/cripto";
import { leerRecibo } from "../contabilidad/recibo";

/**
 * Las categorías de gasto son fijas: cada una cae en una cuenta del catálogo
 * de Panamá (fase 2). Así el estado de resultados y la renta salen solos, sin
 * que nadie escoja cuentas contables.
 */
export const CATEGORIAS_GASTO = [
  ["alquiler", "Alquiler"],
  ["servicios_publicos", "Luz y agua"],
  ["internet_telefono", "Internet y teléfono"],
  ["honorarios", "Honorarios profesionales"],
  ["publicidad", "Publicidad y pauta"],
  ["software", "Software y suscripciones"],
  ["transporte", "Transporte y combustible"],
  ["comidas", "Comidas y atenciones"],
  ["materiales", "Materiales y útiles"],
  ["mantenimiento", "Mantenimiento y reparaciones"],
  ["impuestos_tasas", "Impuestos, tasas y avisos de operación"],
  ["bancarios", "Comisiones bancarias"],
  ["seguros", "Seguros"],
  ["mercancia", "Mercancía para la venta"],
  ["otros", "Otros gastos"],
] as const;
/** Las categorías que se ofrecen: «Mercancía para la venta» no existe para quien vende solo servicios. */
export const categoriasDe = (modo: Modo): [string, string][] => CATEGORIAS_GASTO.filter(([k]) => !(k === "mercancia" && modo === "servicios")).map(([k, t]) => [k, t]);
export type CategoriaGasto = (typeof CATEGORIAS_GASTO)[number][0];
const IDS_CATEGORIA = CATEGORIAS_GASTO.map(([k]) => k) as [CategoriaGasto, ...CategoriaGasto[]];
/** «inventario» no se escoge a mano: la pone Compras al recibir mercancía (entra al inventario, no al gasto). */
export const nombreCategoria = (k: string) => (k === "inventario" ? "Compra de mercancía al inventario" : CATEGORIAS_GASTO.find(([c]) => c === k)?.[1] ?? k);

/** Un gasto que nació de una compra recibida se corrige en Compras, no aquí: su mercancía ya está en el inventario. */
function exigirNoEsDeCompra(g: { categoria: string }) {
  if (g.categoria === "inventario") throw new ErrorUsuario("Este gasto viene de una compra recibida: su mercancía ya entró al inventario. Corrija con un ajuste de inventario y un asiento, no anulando el gasto.", "bloqueado");
}

export const METODOS_GASTO = ["efectivo", "transferencia", "yappy", "tarjeta", "ach", "cheque", "otro", "por_pagar"] as const;
export const NOMBRE_METODO_GASTO: Record<string, string> = {
  efectivo: "Efectivo", transferencia: "Transferencia", yappy: "Yappy", tarjeta: "Tarjeta", ach: "ACH", cheque: "Cheque", otro: "Otro", por_pagar: "Por pagar (crédito)",
};

export interface Gasto {
  id: string;
  numero: string;
  proveedor_id: string | null;
  fecha: string;
  categoria: CategoriaGasto | "inventario";
  descripcion: string;
  factura_proveedor: string;
  subtotal: number;
  itbms: number;
  total: number;
  metodo: (typeof METODOS_GASTO)[number];
  pagado_en: string | null;
  estado: "por_pagar" | "pagado" | "anulado";
  archivo_id: string | null;
  motivo: string | null;
  registrado_por: string | null;
  creado_en: number;
  actualizado_en: number;
}

const REGISTRAN: readonly Rol[] = ["caja", "contador", "gerencia", "administrador", "agente"];
const VEN: readonly Rol[] = ["caja", "contador", "gerencia", "administrador", "agente"];

const monto = z.union([z.number(), z.string()]).transform((v, c) => {
  const n = aCentavos(v);
  if (n === null || n < 0) {
    c.addIssue({ code: "custom", message: "Escriba un monto como 25 o 25.50." });
    return z.NEVER;
  }
  return n;
});

async function exigirGasto(ctx: Ctx, gid: string): Promise<Gasto> {
  const g = await uno<Gasto>(ctx.db, "SELECT * FROM gastos WHERE id = ?", gid);
  if (!g) throw new ErrorUsuario("No encontré ese gasto.", "no_encontrado");
  return g;
}

async function exigirProveedor(ctx: Ctx, pid: string) {
  const p = await uno<{ id: string; nombre: string; archivado: number }>(ctx.db, "SELECT id, nombre, archivado FROM contactos WHERE id = ?", pid);
  if (!p) throw new ErrorUsuario("No encontré ese proveedor.", "no_encontrado");
  return p;
}

export function gastoVista(g: Gasto & { proveedor?: string | null }) {
  return { ...g, total_texto: formatoDinero(g.total), categoria_texto: nombreCategoria(g.categoria), metodo_texto: NOMBRE_METODO_GASTO[g.metodo] ?? g.metodo };
}

/** El ITBMS de un gasto: el que trae el recibo, o el 7 % si solo se marcó «lleva ITBMS». */
function itbmsDe(subtotal: number, itbms: number | undefined, conItbms: boolean | undefined): number {
  if (itbms !== undefined) return itbms;
  return conItbms ? impuestoDe(subtotal, "itbms7") : 0;
}

export const FILTRO_GASTOS = z.object({
  periodo: z.string().regex(/^\d{4}-\d{2}$/).optional().describe("Mes (AAAA-MM)."),
  categoria: z.enum(IDS_CATEGORIA).optional(),
  estado: z.enum(["por_pagar", "pagado", "anulado"]).optional(),
  texto: z.string().trim().max(100).optional(),
  pagina: z.number().int().min(1).optional(),
});

export const accionesGastos = [
  accion({
    id: "gastos.leer_recibo",
    modulo: "gastos",
    titulo: "Leer un recibo con la IA",
    descripcion:
      "Lee la foto o el PDF de un recibo y propone el gasto (fecha, comercio, número, categoría, subtotal, ITBMS y total) SIN guardarlo. Lo que no se lee viene vacío y en «dudas». Revíselo con la persona y regístrelo con gastos.registrar.",
    roles: REGISTRAN,
    escribe: false,
    entrada: z.object({ archivo_base64: z.string().min(8).max(7_000_000).describe("La foto (JPG, PNG, WEBP) o el PDF del recibo en base64, hasta 5 MB.") }),
    ejecutar: async (ctx, e, emp) => {
      let b: Uint8Array;
      try {
        b = deB64(e.archivo_base64.replace(/^data:[^,]+,/, ""));
      } catch {
        throw new ErrorUsuario("El recibo no llegó completo. Súbalo de nuevo.");
      }
      const l = await leerRecibo(ctx, emp, b, categoriasDe(emp.modo));
      const prov = l.proveedor ? await uno<{ id: string; nombre: string }>(ctx.db, "SELECT id, nombre FROM contactos WHERE archivado = 0 AND es_proveedor = 1 AND nombre = ? COLLATE NOCASE", l.proveedor) : null;
      const txtDe = (n: number | null) => (n === null ? null : (n / 100).toFixed(2));
      return { ...l, proveedor_id: prov?.id ?? null, subtotal_texto: txtDe(l.subtotal), itbms_texto: txtDe(l.itbms), total_texto: txtDe(l.total), revisar: "Lo leyó la IA: confirme los montos con la persona antes de registrar." };
    },
  }),
  accion({
    id: "gastos.buscar",
    modulo: "gastos",
    titulo: "Buscar gastos",
    descripcion: "Lista gastos por mes, categoría, estado (por_pagar, pagado, anulado) o texto, con el total del filtro.",
    roles: VEN,
    escribe: false,
    entrada: FILTRO_GASTOS,
    ejecutar: async (ctx, e) => {
      const cond: string[] = [];
      const p: unknown[] = [];
      if (e.periodo) { cond.push("substr(g.fecha, 1, 7) = ?"); p.push(e.periodo); }
      if (e.categoria) { cond.push("g.categoria = ?"); p.push(e.categoria); }
      if (e.estado) { cond.push("g.estado = ?"); p.push(e.estado); } else cond.push("g.estado <> 'anulado'");
      if (e.texto) {
        const t = `%${e.texto.replace(/[%_]/g, "")}%`;
        cond.push("(g.descripcion LIKE ? OR g.numero LIKE ? OR g.factura_proveedor LIKE ? OR c.nombre LIKE ?)");
        p.push(t, t, t, t);
      }
      const where = `WHERE ${cond.join(" AND ")}`;
      const pagina = e.pagina ?? 1;
      const desde = `FROM gastos g LEFT JOIN contactos c ON c.id = g.proveedor_id ${where}`;
      const resumen = await uno<{ n: number; s: number; i: number }>(ctx.db, `SELECT COUNT(*) AS n, COALESCE(SUM(g.total), 0) AS s, COALESCE(SUM(g.itbms), 0) AS i ${desde}`, ...p);
      const filas = await todos<Gasto & { proveedor: string | null }>(ctx.db, `SELECT g.*, c.nombre AS proveedor ${desde} ORDER BY g.fecha DESC, g.numero DESC LIMIT 50 OFFSET ?`, ...p, (pagina - 1) * 50);
      return {
        total: resumen?.n ?? 0,
        pagina,
        suma: resumen?.s ?? 0,
        suma_texto: formatoDinero(resumen?.s ?? 0),
        itbms: resumen?.i ?? 0,
        filas: filas.map(gastoVista),
      };
    },
  }),
  accion({
    id: "gastos.ver",
    modulo: "gastos",
    titulo: "Ver un gasto",
    descripcion: "Un gasto con su proveedor y si tiene foto del recibo.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ id: z.string().min(3) }),
    ejecutar: async (ctx, e) => {
      const g = await exigirGasto(ctx, e.id);
      const prov = g.proveedor_id ? (await uno<{ nombre: string }>(ctx.db, "SELECT nombre FROM contactos WHERE id = ?", g.proveedor_id))?.nombre ?? null : null;
      return gastoVista({ ...g, proveedor: prov });
    },
  }),
  accion({
    id: "gastos.categorias",
    modulo: "gastos",
    titulo: "Categorías de gasto",
    descripcion: "Las categorías fijas en las que se registra un gasto.",
    roles: VEN,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (_ctx, _e, emp) => categoriasDe(emp.modo).map(([id, nombre]) => ({ id, nombre })),
  }),
  accion({
    id: "gastos.registrar",
    modulo: "gastos",
    titulo: "Registrar un gasto",
    descripcion:
      "Registra un gasto o una factura de proveedor (GAS-00001). subtotal = sin ITBMS; itbms = el del recibo (o con_itbms: true para calcular el 7 %). metodo «por_pagar» si aún se debe. La misma factura del mismo proveedor no entra dos veces.",
    roles: REGISTRAN,
    escribe: true,
    sinRepetir: 60,
    aprobacion: "gastos",
    resumen: (e) => `Registrar el gasto «${e.descripcion}» por ${formatoDinero(e.subtotal + (e.itbms ?? 0))}${e.itbms === undefined && e.con_itbms ? " + ITBMS" : ""}`,
    entrada: z.object({
      fecha: FECHA.optional().describe("Fecha del recibo. Por defecto, hoy."),
      categoria: z.enum(IDS_CATEGORIA),
      descripcion: z.string().trim().min(2).max(300),
      proveedor_id: z.string().min(3).optional().nullable(),
      factura_proveedor: z.string().trim().max(60).optional().describe("Número de la factura del proveedor."),
      subtotal: monto.describe("Monto SIN ITBMS, en dólares."),
      itbms: monto.optional().describe("ITBMS del recibo, en dólares."),
      con_itbms: z.boolean().optional().describe("true: calcula el 7 % si no se dio el ITBMS."),
      metodo: z.enum(METODOS_GASTO),
      archivo_id: z.string().optional().nullable(),
    }),
    ejecutar: async (ctx, e, emp) => {
      const fecha = e.fecha ?? hoyPanama(ctx.ahora);
      exigirPeriodoAbierto(emp, fecha);
      if (e.proveedor_id) await exigirProveedor(ctx, e.proveedor_id);
      const itbms = itbmsDe(e.subtotal, e.itbms, e.con_itbms);
      const total = e.subtotal + itbms;
      if (total <= 0) throw new ErrorUsuario("El gasto no puede ser de cero.");
      const gid = id("gas");
      const estado = e.metodo === "por_pagar" ? "por_pagar" : "pagado";
      await ctx.db.batch([
        subirContador(ctx.db, "gasto"),
        ctx.db
          .prepare(
            `INSERT INTO gastos (id, numero, proveedor_id, fecha, categoria, descripcion, factura_proveedor, subtotal, itbms, total, metodo, pagado_en, estado, archivo_id, registrado_por, creado_en, actualizado_en)
             VALUES (?, ${NUMERO_TOMADO}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(gid, "gasto", e.proveedor_id ?? null, fecha, e.categoria, e.descripcion, e.factura_proveedor ?? "", e.subtotal, itbms, total, e.metodo, estado === "pagado" ? fecha : null, estado, e.archivo_id ?? null, ctx.usuario.id, ctx.ahora, ctx.ahora),
        ...(e.archivo_id ? [ctx.db.prepare("UPDATE archivos SET entidad = 'gasto', entidad_id = ? WHERE id = ? AND entidad IS NULL").bind(gid, e.archivo_id)] : []),
        sentenciaBitacora(ctx, { entidad: "gasto", entidadId: gid, accion: "registrado", despues: { categoria: e.categoria, total, metodo: e.metodo } }),
      ]);
      return gastoVista(await exigirGasto(ctx, gid));
    },
  }),
  accion({
    id: "gastos.actualizar",
    modulo: "gastos",
    titulo: "Corregir un gasto",
    descripcion: "Corrige un gasto mientras su mes siga abierto. El cambio queda en la bitácora con lo de antes y lo de después.",
    roles: ["caja", "contador", "gerencia", "administrador"],
    escribe: true,
    aprobacion: "gastos",
    resumen: (e) => `Cambiar el gasto ${e.id}${e.subtotal !== undefined ? ` (subtotal ${formatoDinero(e.subtotal)})` : ""}${e.descripcion ? `: «${e.descripcion}»` : ""}`,
    entrada: z.object({
      id: z.string().min(3),
      fecha: FECHA.optional(),
      categoria: z.enum(IDS_CATEGORIA).optional(),
      descripcion: z.string().trim().min(2).max(300).optional(),
      proveedor_id: z.string().min(3).optional().nullable(),
      factura_proveedor: z.string().trim().max(60).optional(),
      subtotal: monto.optional(),
      itbms: monto.optional(),
      archivo_id: z.string().optional().nullable(),
    }),
    ejecutar: async (ctx, e, emp) => {
      const g = await exigirGasto(ctx, e.id);
      if (g.estado === "anulado") throw new ErrorUsuario("Ese gasto está anulado.", "bloqueado");
      if (g.categoria === "inventario" && (e.categoria || e.subtotal !== undefined || e.itbms !== undefined)) exigirNoEsDeCompra(g);
      exigirPeriodoAbierto(emp, g.fecha);
      if (e.fecha) exigirPeriodoAbierto(emp, e.fecha);
      if (e.proveedor_id) await exigirProveedor(ctx, e.proveedor_id);
      const subtotal = e.subtotal ?? g.subtotal;
      const itbms = e.itbms ?? (e.subtotal !== undefined && g.subtotal > 0 ? Math.round((g.itbms * subtotal) / g.subtotal) : g.itbms);
      const nuevo = {
        fecha: e.fecha ?? g.fecha,
        categoria: e.categoria ?? g.categoria,
        descripcion: e.descripcion ?? g.descripcion,
        proveedor_id: e.proveedor_id === undefined ? g.proveedor_id : e.proveedor_id,
        factura_proveedor: e.factura_proveedor ?? g.factura_proveedor,
        subtotal,
        itbms,
        total: subtotal + itbms,
        archivo_id: e.archivo_id === undefined ? g.archivo_id : e.archivo_id,
      };
      const d = diferencias(g as unknown as Record<string, unknown>, nuevo);
      if (!d) return gastoVista(g);
      await ctx.db.batch([
        ctx.db
          .prepare("UPDATE gastos SET fecha = ?, categoria = ?, descripcion = ?, proveedor_id = ?, factura_proveedor = ?, subtotal = ?, itbms = ?, total = ?, archivo_id = ?, actualizado_en = ? WHERE id = ?")
          .bind(nuevo.fecha, nuevo.categoria, nuevo.descripcion, nuevo.proveedor_id, nuevo.factura_proveedor, nuevo.subtotal, nuevo.itbms, nuevo.total, nuevo.archivo_id, ctx.ahora, g.id),
        ...(e.archivo_id ? [ctx.db.prepare("UPDATE archivos SET entidad = 'gasto', entidad_id = ? WHERE id = ? AND entidad IS NULL").bind(g.id, e.archivo_id)] : []),
        sentenciaBitacora(ctx, { entidad: "gasto", entidadId: g.id, accion: "corregido", antes: d.antes, despues: d.despues }),
      ]);
      return gastoVista(await exigirGasto(ctx, g.id));
    },
  }),
  accion({
    id: "gastos.pagar",
    modulo: "gastos",
    titulo: "Marcar un gasto como pagado",
    descripcion: "Un gasto que estaba por pagar (a crédito) ya se pagó: se anota la fecha y cómo.",
    roles: ["caja", "gerencia", "administrador"],
    escribe: true,
    aprobacion: "gastos",
    resumen: (e) => `Marcar pagado el gasto ${e.id} (${e.metodo})`,
    entrada: z.object({ id: z.string().min(3), fecha: FECHA.optional(), metodo: z.enum(["efectivo", "transferencia", "yappy", "tarjeta", "ach", "cheque", "otro"]) }),
    ejecutar: async (ctx, e, emp) => {
      const g = await exigirGasto(ctx, e.id);
      if (g.estado !== "por_pagar") throw new ErrorUsuario(g.estado === "pagado" ? "Ese gasto ya está pagado." : "Ese gasto está anulado.", "conflicto");
      const fecha = e.fecha ?? hoyPanama(ctx.ahora);
      exigirPeriodoAbierto(emp, fecha);
      await ctx.db.batch([
        ctx.db.prepare("UPDATE gastos SET estado = 'pagado', pagado_en = ?, metodo = ?, actualizado_en = ? WHERE id = ? AND estado = 'por_pagar'").bind(fecha, e.metodo, ctx.ahora, g.id),
        sentenciaBitacora(ctx, { entidad: "gasto", entidadId: g.id, accion: "pagado", despues: { fecha, metodo: e.metodo } }),
      ]);
      return gastoVista(await exigirGasto(ctx, g.id));
    },
  }),
  accion({
    id: "gastos.anular",
    modulo: "gastos",
    titulo: "Anular un gasto",
    descripcion: "Anula un gasto mal registrado. No se borra: queda anulado con su número y el motivo.",
    roles: ["contador", "gerencia", "administrador", "agente"],
    escribe: true,
    sensible: true,
    entrada: z.object({ id: z.string().min(3), motivo: z.string().trim().min(5).max(300) }),
    resumen: (e) => `Anular el gasto ${e.id}: ${e.motivo}`,
    ejecutar: async (ctx, e, emp) => {
      const g = await exigirGasto(ctx, e.id);
      if (g.estado === "anulado") throw new ErrorUsuario("Ese gasto ya está anulado.", "conflicto");
      exigirNoEsDeCompra(g);
      exigirPeriodoAbierto(emp, g.fecha);
      await ctx.db.batch([
        ctx.db.prepare("UPDATE gastos SET estado = 'anulado', motivo = ?, actualizado_en = ? WHERE id = ?").bind(e.motivo, ctx.ahora, g.id),
        sentenciaBitacora(ctx, { entidad: "gasto", entidadId: g.id, accion: "anulado", antes: { estado: g.estado, total: g.total }, despues: { estado: "anulado" }, motivo: e.motivo }),
      ]);
      return { id: g.id, estado: "anulado" };
    },
  }),
];
