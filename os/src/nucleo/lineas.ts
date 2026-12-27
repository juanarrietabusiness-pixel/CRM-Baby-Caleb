import { z } from "zod";
import { TASA_IMPUESTO, aCentavos, impuestoDe } from "./dinero";
import { id, todos } from "./db";
import { ErrorUsuario } from "./errores";

/**
 * Las líneas de una venta o de una factura, y sus totales. Un solo cálculo
 * para todo el sistema: la cotización, la factura y la nota de crédito suman
 * igual, centavo por centavo.
 *
 *   bruto      = cantidad × precio            (cantidad en milésimas)
 *   descuento  = bruto × descuento %
 *   base       = bruto − descuento
 *   itbms      = base × tasa                  (por línea, redondeado al centavo)
 *   total      = base + itbms
 */

export const IMPUESTOS = ["itbms7", "itbms10", "itbms15", "exento"] as const;
export type Impuesto = (typeof IMPUESTOS)[number];

export interface Linea {
  id: string;
  documento_id: string;
  orden: number;
  articulo_id: string | null;
  descripcion: string;
  cantidad: number;
  precio: number;
  descuento_bp: number;
  impuesto: Impuesto;
  base: number;
  itbms: number;
  total: number;
}

export interface Totales {
  subtotal: number; // suma de lo bruto
  descuento: number;
  itbms: number;
  total: number;
}

/** Cantidad: 1, "1.5", "2,5" → milésimas. */
export const cantidadMil = z
  .union([z.number(), z.string()])
  .transform((v, c) => {
    const n = typeof v === "number" ? v : Number(String(v).replace(",", ".").trim());
    if (!Number.isFinite(n) || n <= 0 || n > 1_000_000) {
      c.addIssue({ code: "custom", message: "La cantidad debe ser mayor que cero." });
      return z.NEVER;
    }
    return Math.round(n * 1000);
  });

/** Dinero en dólares (25, "25.50", "$1,250") → centavos. */
export const dineroEntrada = z
  .union([z.number(), z.string()])
  .transform((v, c) => {
    const n = aCentavos(v);
    if (n === null || n < 0) {
      c.addIssue({ code: "custom", message: "Escriba un monto como 25 o 25.50." });
      return z.NEVER;
    }
    return n;
  });

/** Porcentaje (10, "12.5") → puntos básicos. */
export const porcentajeBp = z
  .union([z.number(), z.string()])
  .transform((v, c) => {
    const n = typeof v === "number" ? v : Number(String(v).replace(",", ".").replace("%", "").trim() || "0");
    if (!Number.isFinite(n) || n < 0 || n > 100) {
      c.addIssue({ code: "custom", message: "El descuento va de 0 a 100 %." });
      return z.NEVER;
    }
    return Math.round(n * 100);
  });

/** Lo que entra por el panel o por MCP para una línea. */
export const LINEA_ENTRADA = z.object({
  articulo_id: z.string().min(3).optional().nullable().describe("El id del producto o servicio (art_…). Si se da, precio, impuesto y descripción salen de él cuando no se escriben."),
  descripcion: z.string().trim().max(500).optional().describe("Lo que se vende, como sale en el documento."),
  cantidad: cantidadMil.optional().describe("Cantidad (acepta decimales: 1.5 horas). Por defecto 1."),
  precio: dineroEntrada.optional().describe("Precio unitario SIN ITBMS, en dólares. Por defecto, el del artículo."),
  descuento: porcentajeBp.optional().describe("Descuento en % (10 = 10 %)."),
  impuesto: z.enum(IMPUESTOS).optional(),
  precio_con_itbms: z.boolean().optional().describe("true: el precio que se escribió YA trae el ITBMS adentro; el sistema lo separa."),
});
export type LineaEntrada = z.infer<typeof LINEA_ENTRADA>;

/** De un precio con el ITBMS adentro, la base (redondeada al centavo). */
export function sinItbms(precio: number, impuesto: Impuesto): number {
  return Math.round((precio * 10_000) / (10_000 + (TASA_IMPUESTO[impuesto] ?? 0)));
}

export function calcularLinea(cantidad: number, precio: number, descuentoBp: number, impuesto: Impuesto) {
  const bruto = Math.round((cantidad * precio) / 1000);
  const descuento = Math.round((bruto * descuentoBp) / 10_000);
  const base = bruto - descuento;
  const itbms = impuestoDe(base, impuesto);
  return { bruto, descuento, base, itbms, total: base + itbms };
}

export function totalesDe(lineas: Pick<Linea, "cantidad" | "precio" | "descuento_bp" | "impuesto">[]): Totales {
  const t: Totales = { subtotal: 0, descuento: 0, itbms: 0, total: 0 };
  for (const l of lineas) {
    const c = calcularLinea(l.cantidad, l.precio, l.descuento_bp, l.impuesto);
    t.subtotal += c.bruto;
    t.descuento += c.descuento;
    t.itbms += c.itbms;
    t.total += c.total;
  }
  return t;
}

interface ArticuloParaLinea {
  id: string;
  nombre: string;
  descripcion: string;
  precio: number;
  impuesto: Impuesto;
  activo: number;
}

/**
 * Completa las líneas pedidas con los datos de sus artículos y las deja listas
 * para guardar. Lanza un error claro si falta algo.
 */
export async function resolverLineas(db: D1Database, documentoId: string, entrada: LineaEntrada[]): Promise<Linea[]> {
  if (!entrada.length) throw new ErrorUsuario("Agregue al menos una línea.");
  if (entrada.length > 200) throw new ErrorUsuario("Son demasiadas líneas para un documento (máximo 200).");
  const ids = [...new Set(entrada.map((l) => l.articulo_id).filter((x): x is string => !!x))];
  const arts = new Map<string, ArticuloParaLinea>();
  if (ids.length) {
    const filas = await todos<ArticuloParaLinea>(db, `SELECT id, nombre, descripcion, precio, impuesto, activo FROM articulos WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids);
    for (const f of filas) arts.set(f.id, f);
  }
  // Lo escrito a mano sin decir el impuesto lleva el que la empresa puso por defecto.
  const suelto = entrada.some((l) => !l.impuesto && !l.articulo_id)
    ? ((await db.prepare("SELECT json_extract(ajustes, '$.facturacion.impuesto') AS i FROM empresa WHERE id = 1").first<{ i: Impuesto | null }>())?.i ?? "itbms7")
    : "itbms7";
  return entrada.map((l, i) => {
    const a = l.articulo_id ? arts.get(l.articulo_id) : undefined;
    if (l.articulo_id && !a) throw new ErrorUsuario(`Línea ${i + 1}: no encontré ese producto o servicio.`, "no_encontrado");
    if (a && !a.activo) throw new ErrorUsuario(`Línea ${i + 1}: «${a.nombre}» está archivado.`);
    const descripcion = (l.descripcion?.trim() || (a ? a.nombre + (a.descripcion ? ` — ${a.descripcion}` : "") : "")).slice(0, 500);
    if (!descripcion) throw new ErrorUsuario(`Línea ${i + 1}: escriba qué se vende o escoja un producto o servicio.`);
    const impuesto = l.impuesto ?? a?.impuesto ?? suelto;
    const escrito = l.precio ?? a?.precio;
    if (escrito === undefined) throw new ErrorUsuario(`Línea ${i + 1}: falta el precio.`);
    // El precio del catálogo va siempre sin ITBMS: solo se separa el que se escribió.
    const precio = l.precio_con_itbms && l.precio !== undefined ? sinItbms(l.precio, impuesto) : escrito;
    const cantidad = l.cantidad ?? 1000;
    const descuento_bp = l.descuento ?? 0;
    const c = calcularLinea(cantidad, precio, descuento_bp, impuesto);
    return {
      id: id("lin"),
      documento_id: documentoId,
      orden: i,
      articulo_id: a?.id ?? null,
      descripcion,
      cantidad,
      precio,
      descuento_bp,
      impuesto,
      base: c.base,
      itbms: c.itbms,
      total: c.total,
    };
  });
}

export function sentenciasLineas(db: D1Database, lineas: Linea[]): D1PreparedStatement[] {
  return lineas.map((l) =>
    db
      .prepare(
        `INSERT INTO lineas (id, documento_id, orden, articulo_id, descripcion, cantidad, precio, descuento_bp, impuesto, base, itbms, total)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(l.id, l.documento_id, l.orden, l.articulo_id, l.descripcion, l.cantidad, l.precio, l.descuento_bp, l.impuesto, l.base, l.itbms, l.total),
  );
}

export function leerLineas(db: D1Database, documentoId: string): Promise<Linea[]> {
  return todos<Linea>(db, "SELECT * FROM lineas WHERE documento_id = ? ORDER BY orden", documentoId);
}

/** 1500 → "1.5" */
export function cantidadTexto(mil: number): string {
  return mil % 1000 === 0 ? String(mil / 1000) : String(mil / 1000);
}

/** Lo que una línea le devuelve a quien la pidió (con textos para leer). */
export function lineaVista(l: Linea) {
  return { ...l, cantidad_texto: cantidadTexto(l.cantidad), descuento_pct: l.descuento_bp / 100 };
}

/** Suma días a una fecha YYYY-MM-DD. */
export function sumarDias(fecha: string, dias: number): string {
  const d = new Date(`${fecha}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

export const FECHA = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use el formato AAAA-MM-DD.");
export const PERIODO = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use el formato AAAA-MM.");
