/**
 * El inventario por movimientos.
 *
 * La existencia de un producto es la SUMA de sus movimientos; nadie la escribe.
 * Aquí viven las piezas que usan las ventas, las facturas, las compras y la
 * tienda web para mover mercancía dentro de su MISMA transacción: si no alcanza,
 * la venta entera no se guarda (y la base lo vuelve a revisar con un trigger).
 */
import type { Ctx } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import { moduloEncendido } from "../nucleo/empresa";
import { id as nuevoId, todos, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { NUMERO_TOMADO, subirContador } from "../nucleo/secuencias";
import { cantidadTexto } from "../nucleo/lineas";

export type TipoOperacion = "inicial" | "entrada_compra" | "salida_venta" | "devolucion_venta" | "ajuste" | "merma" | "traslado";

export const NOMBRE_OPERACION: Record<TipoOperacion, string> = {
  inicial: "Inventario inicial",
  entrada_compra: "Entrada por compra",
  salida_venta: "Salida por venta",
  devolucion_venta: "Devolución de venta",
  ajuste: "Ajuste por conteo",
  merma: "Merma",
  traslado: "Traslado entre bodegas",
};

export const BODEGA_PRINCIPAL = "bod_principal";

export interface AjustesInventario {
  permitir_negativo: boolean;
}

export function ajustesInventario(e: Empresa): AjustesInventario {
  const a = (e.ajustes.inventario ?? {}) as Partial<AjustesInventario>;
  return { permitir_negativo: a.permitir_negativo === true };
}

/** ¿Se lleva inventario en esta empresa? (módulo encendido; en modo servicios nunca). */
export const llevaInventario = (e: Empresa) => moduloEncendido(e, "inventario");

export async function bodegaPrincipal(db: D1Database): Promise<string> {
  return (await uno<{ id: string }>(db, "SELECT id FROM bodegas WHERE principal = 1"))?.id ?? BODEGA_PRINCIPAL;
}

/** Existencia (milésimas) de varios artículos en una bodega, o en todas si no se dice. */
export async function existenciasDe(db: D1Database, articulos: string[], bodega?: string): Promise<Map<string, number>> {
  const m = new Map<string, number>();
  if (!articulos.length) return m;
  for (let i = 0; i < articulos.length; i += 90) {
    const parte = articulos.slice(i, i + 90);
    const filas = await todos<{ articulo_id: string; n: number }>(
      db,
      `SELECT articulo_id, COALESCE(SUM(cantidad), 0) AS n FROM inventario_movimientos
       WHERE articulo_id IN (${parte.map(() => "?").join(",")})${bodega ? " AND bodega_id = ?" : ""} GROUP BY articulo_id`,
      ...parte,
      ...(bodega ? [bodega] : []),
    );
    for (const f of filas) m.set(f.articulo_id, f.n);
  }
  return m;
}

export interface Movimiento {
  articulo_id: string;
  bodega_id: string;
  /** Milésimas, con signo: entra (+) o sale (−). */
  cantidad: number;
  costo_unitario: number;
  /** Centavos con el signo de la cantidad. Si no se da, sale de cantidad × costo. */
  valor?: number;
  permite_negativo?: boolean;
}

export const valorDe = (cantidad: number, costo: number) => Math.round((cantidad * costo) / 1000);

export interface NuevaOperacion {
  id?: string;
  fecha: string;
  tipo: TipoOperacion;
  origen_tipo?: string | null;
  origen_id?: string | null;
  motivo?: string;
}

/**
 * Las sentencias que guardan una operación con sus movimientos. Van dentro del
 * batch de quien la pide (la venta, la compra…), así todo pasa o nada pasa.
 */
export function sentenciasOperacion(ctx: Pick<Ctx, "db" | "usuario" | "ahora">, op: NuevaOperacion, movs: Movimiento[]) {
  const oid = op.id ?? nuevoId("inv");
  const st: D1PreparedStatement[] = [
    subirContador(ctx.db, "inventario"),
    ctx.db
      .prepare(
        `INSERT INTO inventario_operaciones (id, numero, fecha, tipo, origen_tipo, origen_id, motivo, creado_por, quien, creado_en)
         VALUES (?, ${NUMERO_TOMADO}, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(oid, "inventario", op.fecha, op.tipo, op.origen_tipo ?? null, op.origen_id ?? null, (op.motivo ?? "").slice(0, 300), ctx.usuario.id, ctx.usuario.nombre, ctx.ahora),
    ...movs.map((m) =>
      ctx.db
        .prepare(
          `INSERT INTO inventario_movimientos (id, operacion_id, articulo_id, bodega_id, cantidad, costo_unitario, valor, permite_negativo, creado_en)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(nuevoId("mov"), oid, m.articulo_id, m.bodega_id, m.cantidad, Math.max(0, Math.round(m.costo_unitario)), m.valor ?? valorDe(m.cantidad, m.costo_unitario), m.permite_negativo ? 1 : 0, ctx.ahora),
    ),
  ];
  return { id: oid, sentencias: st };
}

/** El error de la base cuando algo no alcanza, en palabras. */
export function esSinExistencia(e: unknown): boolean {
  return /SIN_EXISTENCIA/.test(e instanceof Error ? e.message : String(e));
}

/** Corre un batch que mueve inventario: si la base dice que no alcanza, lo dice en palabras. */
export async function batchConInventario(db: D1Database, st: D1PreparedStatement[]) {
  try {
    return await db.batch(st);
  } catch (e) {
    if (esSinExistencia(e)) throw new ErrorUsuario("No alcanza el inventario: otra venta se llevó la mercancía al mismo tiempo. Revise las existencias.", "conflicto");
    if (/UNIQUE constraint failed: inventario_operaciones/.test(String(e))) throw new ErrorUsuario("Otra persona movió ese documento al mismo tiempo. Ábralo de nuevo.", "conflicto");
    throw e;
  }
}

interface LineaQueSale {
  articulo_id: string | null;
  cantidad: number;
  descripcion?: string;
}

interface ArticuloInventario {
  id: string;
  nombre: string;
  costo: number;
  tipo: string;
  lleva_inventario: number;
}

async function articulosConInventario(db: D1Database, ids: string[]): Promise<Map<string, ArticuloInventario>> {
  const m = new Map<string, ArticuloInventario>();
  for (let i = 0; i < ids.length; i += 90) {
    const parte = ids.slice(i, i + 90);
    const filas = await todos<ArticuloInventario>(db, `SELECT id, nombre, costo, tipo, lleva_inventario FROM articulos WHERE id IN (${parte.map(() => "?").join(",")})`, ...parte);
    for (const f of filas) if (f.lleva_inventario && f.tipo === "producto") m.set(f.id, f);
  }
  return m;
}

/** Junta las cantidades por artículo (dos líneas del mismo producto suman). */
function porArticulo(lineas: LineaQueSale[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const l of lineas) if (l.articulo_id) m.set(l.articulo_id, (m.get(l.articulo_id) ?? 0) + l.cantidad);
  return m;
}

/**
 * Lo que tiene que salir del inventario por una venta (o una factura directa):
 * revisa que alcance y devuelve las sentencias para el MISMO batch. Si la
 * empresa no lleva inventario o ninguna línea es de un producto con
 * inventario, no devuelve nada.
 */
export async function sentenciasSalida(
  ctx: Pick<Ctx, "db" | "usuario" | "ahora">,
  emp: Empresa,
  lineas: LineaQueSale[],
  origen: { tipo: "venta" | "factura"; id: string; numero?: string | null },
  fecha: string,
): Promise<D1PreparedStatement[]> {
  if (!llevaInventario(emp)) return [];
  const cantidades = porArticulo(lineas);
  if (!cantidades.size) return [];
  const arts = await articulosConInventario(ctx.db, [...cantidades.keys()]);
  if (!arts.size) return [];
  const ya = await uno<{ id: string }>(ctx.db, "SELECT id FROM inventario_operaciones WHERE tipo = 'salida_venta' AND origen_tipo = ? AND origen_id = ?", origen.tipo, origen.id);
  if (ya) return [];
  const bodega = await bodegaPrincipal(ctx.db);
  const negativo = ajustesInventario(emp).permitir_negativo;
  if (!negativo) {
    const hay = await existenciasDe(ctx.db, [...arts.keys()], bodega);
    const faltan = [...arts.values()]
      .filter((a) => (hay.get(a.id) ?? 0) < cantidades.get(a.id)!)
      .map((a) => `${a.nombre} (hay ${cantidadTexto(Math.max(0, hay.get(a.id) ?? 0))}, pide ${cantidadTexto(cantidades.get(a.id)!)})`);
    if (faltan.length) throw new ErrorUsuario(`No alcanza el inventario: ${faltan.join("; ")}.`, "conflicto");
  }
  const movs: Movimiento[] = [...arts.values()].map((a) => ({
    articulo_id: a.id,
    bodega_id: bodega,
    cantidad: -cantidades.get(a.id)!,
    costo_unitario: a.costo,
    permite_negativo: negativo,
  }));
  return sentenciasOperacion(ctx, { fecha, tipo: "salida_venta", origen_tipo: origen.tipo, origen_id: origen.id, motivo: origen.numero ? `${origen.tipo === "venta" ? "Venta" : "Factura"} ${origen.numero}` : "" }, movs).sentencias;
}

/**
 * Devuelve al inventario lo que salió por una venta o factura (se canceló o se
 * anuló). Con el MISMO costo con que salió, para que la contabilidad cuadre.
 */
export async function sentenciasDevolucion(
  ctx: Pick<Ctx, "db" | "usuario" | "ahora">,
  origen: { tipo: "venta" | "factura"; id: string; numero?: string | null },
  fecha: string,
  motivo: string,
): Promise<D1PreparedStatement[]> {
  const salida = await uno<{ id: string }>(ctx.db, "SELECT id FROM inventario_operaciones WHERE tipo = 'salida_venta' AND origen_tipo = ? AND origen_id = ?", origen.tipo, origen.id);
  if (!salida) return [];
  const ya = await uno<{ id: string }>(ctx.db, "SELECT id FROM inventario_operaciones WHERE tipo = 'devolucion_venta' AND origen_tipo = ? AND origen_id = ?", origen.tipo, origen.id);
  if (ya) return [];
  const movs = await todos<{ articulo_id: string; bodega_id: string; cantidad: number; costo_unitario: number; valor: number }>(
    ctx.db,
    "SELECT articulo_id, bodega_id, cantidad, costo_unitario, valor FROM inventario_movimientos WHERE operacion_id = ?",
    salida.id,
  );
  if (!movs.length) return [];
  return sentenciasOperacion(
    ctx,
    { fecha, tipo: "devolucion_venta", origen_tipo: origen.tipo, origen_id: origen.id, motivo: `${origen.numero ?? ""} ${motivo}`.trim() },
    movs.map((m) => ({ articulo_id: m.articulo_id, bodega_id: m.bodega_id, cantidad: -m.cantidad, costo_unitario: m.costo_unitario, valor: -m.valor, permite_negativo: true })),
  ).sentencias;
}

/**
 * Costo promedio ponderado después de una entrada: lo que había (a su costo)
 * más lo que entra (a lo que costó), entre el total. Si no había nada (o había
 * negativo), manda el costo de la entrada.
 */
export function costoPromedio(antes: { cantidad: number; costo: number }, entra: { cantidad: number; valor: number }): number {
  if (entra.cantidad <= 0) return antes.costo;
  if (antes.cantidad <= 0) return Math.round((entra.valor * 1000) / entra.cantidad);
  const valorAntes = valorDe(antes.cantidad, antes.costo);
  return Math.round(((valorAntes + entra.valor) * 1000) / (antes.cantidad + entra.cantidad));
}

/** Reparte `extra` centavos entre partes proporcionales a `pesos`, sin perder ni un centavo (mayor residuo). */
export function repartir(extra: number, pesos: number[]): number[] {
  const total = pesos.reduce((s, p) => s + p, 0);
  if (!total || !extra) return pesos.map(() => 0);
  const crudo = pesos.map((p) => (extra * p) / total);
  const base = crudo.map((x) => Math.floor(x));
  let falta = extra - base.reduce((s, x) => s + x, 0);
  const orden = crudo.map((x, i) => ({ i, r: x - Math.floor(x) })).sort((a, b) => b.r - a.r || a.i - b.i);
  for (let k = 0; falta > 0 && k < orden.length; k++, falta--) base[orden[k]!.i]! += 1;
  return base;
}
