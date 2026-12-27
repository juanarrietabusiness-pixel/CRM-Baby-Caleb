import { z } from "zod";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import { exigirPeriodoAbierto } from "../nucleo/empresa";
import { hoyPanama, id as nuevoId, todos, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { formatoDinero } from "../nucleo/dinero";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { FECHA, cantidadMil, cantidadTexto, dineroEntrada } from "../nucleo/lineas";
import type { Rol } from "../nucleo/roles";
import {
  NOMBRE_OPERACION,
  ajustesInventario,
  batchConInventario,
  bodegaPrincipal,
  existenciasDe,
  sentenciasOperacion,
  valorDe,
  type TipoOperacion,
} from "../inventario/existencias";
import { CUENTA } from "../contabilidad/plan";

const VEN: readonly Rol[] = ["vendedor", "caja", "contador", "gerencia", "administrador", "agente"];
const MANDAN: readonly Rol[] = ["gerencia", "administrador", "agente"];
/** El costo es de la dueña: el vendedor ve cuánto hay, no cuánto costó. */
const veCosto = (ctx: Ctx) => ctx.usuario.rol !== "vendedor";

interface ArticuloStock {
  id: string;
  codigo: string | null;
  nombre: string;
  categoria: string;
  unidad: string;
  costo: number;
  precio: number;
  stock_minimo: number;
  activo: number;
}

async function exigirProducto(ctx: Ctx, aid: string): Promise<ArticuloStock> {
  const a = await uno<ArticuloStock & { tipo: string; lleva_inventario: number }>(
    ctx.db,
    "SELECT id, codigo, nombre, categoria, unidad, costo, precio, stock_minimo, activo, tipo, lleva_inventario FROM articulos WHERE id = ? OR codigo = ?",
    aid,
    aid,
  );
  if (!a) throw new ErrorUsuario("No encontré ese producto.", "no_encontrado");
  if (a.tipo !== "producto" || !a.lleva_inventario) throw new ErrorUsuario(`«${a.nombre}» no lleva inventario. Márquelo «lleva inventario» en Productos (solo los productos lo llevan).`);
  return a;
}

async function exigirBodega(ctx: Ctx, bid: string | undefined): Promise<{ id: string; nombre: string }> {
  const id = bid ?? (await bodegaPrincipal(ctx.db));
  const b = await uno<{ id: string; nombre: string; activa: number }>(ctx.db, "SELECT id, nombre, activa FROM bodegas WHERE id = ?", id);
  if (!b) throw new ErrorUsuario("No encontré esa bodega.", "no_encontrado");
  if (!b.activa) throw new ErrorUsuario(`La bodega ${b.nombre} está desactivada.`, "bloqueado");
  return b;
}

function vistaArticulo(ctx: Ctx, a: ArticuloStock, existencia: number) {
  const base = {
    id: a.id,
    codigo: a.codigo,
    nombre: a.nombre,
    categoria: a.categoria,
    unidad: a.unidad,
    existencia,
    existencia_texto: cantidadTexto(existencia),
    minimo: a.stock_minimo,
    minimo_texto: cantidadTexto(a.stock_minimo),
    bajo_minimo: a.stock_minimo > 0 && existencia <= a.stock_minimo,
    agotado: existencia <= 0,
  };
  if (!veCosto(ctx)) return base;
  const valor = Math.max(0, valorDe(existencia, a.costo));
  return { ...base, costo: a.costo, costo_texto: formatoDinero(a.costo), valor, valor_texto: formatoDinero(valor) };
}

/** Una operación ya hecha, con sus movimientos. */
export async function verOperacion(ctx: Ctx, oid: string) {
  const o = await uno<{ id: string; numero: string; fecha: string; tipo: TipoOperacion; origen_tipo: string | null; origen_id: string | null; motivo: string; quien: string; creado_en: number }>(
    ctx.db,
    "SELECT id, numero, fecha, tipo, origen_tipo, origen_id, motivo, quien, creado_en FROM inventario_operaciones WHERE id = ? OR numero = ?",
    oid,
    oid,
  );
  if (!o) throw new ErrorUsuario("No encontré esa operación de inventario.", "no_encontrado");
  const movs = await todos<{ articulo_id: string; nombre: string; codigo: string | null; bodega: string; cantidad: number; costo_unitario: number; valor: number }>(
    ctx.db,
    `SELECT m.articulo_id, a.nombre, a.codigo, b.nombre AS bodega, m.cantidad, m.costo_unitario, m.valor
     FROM inventario_movimientos m JOIN articulos a ON a.id = m.articulo_id JOIN bodegas b ON b.id = m.bodega_id
     WHERE m.operacion_id = ? ORDER BY a.nombre COLLATE NOCASE`,
    o.id,
  );
  const asiento = await uno<{ id: string; numero: string }>(ctx.db, "SELECT id, numero FROM asientos WHERE origen_tipo = 'inventario' AND origen_id = ? AND tipo = 'asiento' AND revertido = 0", o.id);
  const ve = veCosto(ctx);
  return {
    ...o,
    tipo_texto: NOMBRE_OPERACION[o.tipo],
    enlace_origen: o.origen_tipo === "venta" ? `/ventas/${o.origen_id}` : o.origen_tipo === "factura" ? `/facturas/${o.origen_id}` : o.origen_tipo === "compra" ? `/compras/${o.origen_id}` : null,
    asiento: ve ? asiento : null,
    movimientos: movs.map((m) => ({
      articulo_id: m.articulo_id,
      nombre: m.nombre,
      codigo: m.codigo,
      bodega: m.bodega,
      cantidad: m.cantidad,
      cantidad_texto: `${m.cantidad > 0 ? "+" : "−"}${cantidadTexto(Math.abs(m.cantidad))}`,
      ...(ve ? { costo_unitario: m.costo_unitario, valor: m.valor, valor_texto: formatoDinero(m.valor) } : {}),
    })),
  };
}

const MOTIVO = z.string().trim().min(3).max(300);

export const accionesInventario = [
  accion({
    id: "inventario.existencias",
    modulo: "inventario",
    titulo: "Ver existencias",
    descripcion:
      "Cuánto hay de cada producto que lleva inventario (en todas las bodegas o en una), con su mínimo. filtro: bajo_minimo (llegó al mínimo) o agotados. A un vendedor no se le muestra el costo.",
    roles: VEN,
    escribe: false,
    entrada: z.object({
      texto: z.string().trim().max(100).optional(),
      bodega_id: z.string().optional(),
      filtro: z.enum(["todos", "bajo_minimo", "agotados"]).optional(),
      pagina: z.number().int().min(1).optional(),
    }),
    ejecutar: async (ctx, e) => {
      const cond = ["a.tipo = 'producto'", "a.lleva_inventario = 1", "a.activo = 1"];
      const p: unknown[] = [];
      if (e.texto) {
        const t = `%${e.texto.replace(/[%_]/g, "")}%`;
        cond.push("(a.nombre LIKE ? OR a.codigo LIKE ? OR a.codigo_barras LIKE ? OR a.categoria LIKE ?)");
        p.push(t, t, t, t);
      }
      const sumaBodega = e.bodega_id ? "AND m.bodega_id = ?" : "";
      const filtro = e.filtro === "bajo_minimo" ? "WHERE existencia <= stock_minimo AND stock_minimo > 0" : e.filtro === "agotados" ? "WHERE existencia <= 0" : "";
      const sql = `SELECT * FROM (
          SELECT a.id, a.codigo, a.nombre, a.categoria, a.unidad, a.costo, a.precio, a.stock_minimo, a.activo,
                 (SELECT COALESCE(SUM(m.cantidad), 0) FROM inventario_movimientos m WHERE m.articulo_id = a.id ${sumaBodega}) AS existencia
          FROM articulos a WHERE ${cond.join(" AND ")}) ${filtro}`;
      const params = [...(e.bodega_id ? [e.bodega_id] : []), ...p];
      const total = (await uno<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM (${sql})`, ...params))?.n ?? 0;
      const pagina = e.pagina ?? 1;
      const filas = await todos<ArticuloStock & { existencia: number }>(ctx.db, `${sql} ORDER BY nombre COLLATE NOCASE LIMIT 50 OFFSET ?`, ...params, (pagina - 1) * 50);
      return { total, pagina, filas: filas.map((a) => vistaArticulo(ctx, a, a.existencia)) };
    },
  }),
  accion({
    id: "inventario.kardex",
    modulo: "inventario",
    titulo: "Kardex de un producto",
    descripcion: "Todo lo que entró y salió de un producto (por código o id), con el saldo después de cada movimiento: ventas, compras, conteos, mermas y traslados. Nada de esto se edita ni se borra.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ articulo_id: z.string().min(2).describe("El id (art_…) o el código del producto."), bodega_id: z.string().optional(), limite: z.number().int().min(1).max(500).optional() }),
    ejecutar: async (ctx, e) => {
      const a = await exigirProducto(ctx, e.articulo_id);
      const filas = await todos<{ operacion_id: string; numero: string; fecha: string; tipo: TipoOperacion; motivo: string; quien: string; bodega: string; cantidad: number; costo_unitario: number; valor: number; creado_en: number }>(
        ctx.db,
        `SELECT o.id AS operacion_id, o.numero, o.fecha, o.tipo, o.motivo, o.quien, b.nombre AS bodega, m.cantidad, m.costo_unitario, m.valor, m.creado_en
         FROM inventario_movimientos m JOIN inventario_operaciones o ON o.id = m.operacion_id JOIN bodegas b ON b.id = m.bodega_id
         WHERE m.articulo_id = ? ${e.bodega_id ? "AND m.bodega_id = ?" : ""} ORDER BY m.creado_en, m.id`,
        a.id,
        ...(e.bodega_id ? [e.bodega_id] : []),
      );
      let saldo = 0;
      const ve = veCosto(ctx);
      const conSaldo = filas.map((f) => {
        saldo += f.cantidad;
        return {
          operacion_id: f.operacion_id,
          numero: f.numero,
          fecha: f.fecha,
          tipo: f.tipo,
          tipo_texto: NOMBRE_OPERACION[f.tipo],
          motivo: f.motivo,
          quien: f.quien,
          bodega: f.bodega,
          cantidad: f.cantidad,
          cantidad_texto: `${f.cantidad > 0 ? "+" : "−"}${cantidadTexto(Math.abs(f.cantidad))}`,
          saldo,
          saldo_texto: cantidadTexto(saldo),
          ...(ve ? { costo_unitario: f.costo_unitario, valor: f.valor } : {}),
        };
      });
      const limite = e.limite ?? 200;
      return { articulo: vistaArticulo(ctx, a, saldo), movimientos: conSaldo.slice(-limite).reverse(), total: conSaldo.length };
    },
  }),
  accion({
    id: "inventario.operaciones",
    modulo: "inventario",
    titulo: "Ver los movimientos del inventario",
    descripcion: "Cada entrada y salida del inventario, de la más nueva a la más vieja. El detalle de una: inventario.operacion.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ pagina: z.number().int().min(1).optional() }),
    ejecutar: async (ctx, e) => {
      const pagina = e.pagina ?? 1;
      const total = (await uno<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM inventario_operaciones"))?.n ?? 0;
      const filas = await todos<{ id: string; numero: string; fecha: string; tipo: TipoOperacion; motivo: string; quien: string; n: number }>(
        ctx.db,
        `SELECT o.id, o.numero, o.fecha, o.tipo, o.motivo, o.quien, (SELECT COUNT(*) FROM inventario_movimientos m WHERE m.operacion_id = o.id) AS n
         FROM inventario_operaciones o ORDER BY o.creado_en DESC LIMIT 50 OFFSET ?`,
        (pagina - 1) * 50,
      );
      return { total, pagina, por_pagina: 50, filas: filas.map((o) => ({ ...o, tipo_texto: NOMBRE_OPERACION[o.tipo] ?? o.tipo })) };
    },
  }),
  accion({
    id: "inventario.operacion",
    modulo: "inventario",
    titulo: "Ver una operación de inventario",
    descripcion: "Una operación del kardex (INV-000001): qué productos movió, de qué bodega, por qué y quién, y su asiento contable.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ id: z.string().min(3) }),
    ejecutar: async (ctx, e) => verOperacion(ctx, e.id),
  }),
  accion({
    id: "inventario.contar",
    modulo: "inventario",
    titulo: "Ajustar por conteo",
    descripcion:
      "Se contó un producto en una bodega: se escribe lo que HAY (no la diferencia) y el sistema deja el ajuste en el kardex y en la contabilidad (mermas y ajustes). Sensible: por MCP o el agente queda por confirmar.",
    roles: MANDAN,
    escribe: true,
    sensible: true,
    entrada: z.object({
      articulo_id: z.string().min(2),
      contado: z.union([z.number(), z.string()]).transform((v, c) => {
        const n = typeof v === "number" ? v : Number(String(v).replace(",", ".").trim());
        if (!Number.isFinite(n) || n < 0 || n > 1_000_000) {
          c.addIssue({ code: "custom", message: "Escriba cuánto hay (0 o más)." });
          return z.NEVER;
        }
        return Math.round(n * 1000);
      }).describe("Lo que hay después de contar (acepta decimales)."),
      bodega_id: z.string().optional(),
      motivo: MOTIVO.optional(),
    }),
    resumen: (e) => `Dejar ${e.articulo_id} en ${String(e.contado)} por conteo`,
    ejecutar: async (ctx, e, emp) => {
      const a = await exigirProducto(ctx, e.articulo_id);
      const b = await exigirBodega(ctx, e.bodega_id);
      const fecha = hoyPanama(ctx.ahora);
      exigirPeriodoAbierto(emp, fecha);
      const hay = (await existenciasDe(ctx.db, [a.id], b.id)).get(a.id) ?? 0;
      const dif = e.contado - hay;
      if (!dif) return { sin_cambio: true, mensaje: `El conteo coincide: hay ${cantidadTexto(hay)}.`, articulo: vistaArticulo(ctx, a, hay) };
      const op = sentenciasOperacion(ctx, { fecha, tipo: "ajuste", motivo: e.motivo ?? `Conteo: había ${cantidadTexto(hay)}, hay ${cantidadTexto(e.contado)}` }, [
        { articulo_id: a.id, bodega_id: b.id, cantidad: dif, costo_unitario: a.costo, permite_negativo: true },
      ]);
      await batchConInventario(ctx.db, [
        ...op.sentencias,
        sentenciaBitacora(ctx, { entidad: "inventario", entidadId: op.id, accion: "conteo", antes: { existencia: hay }, despues: { existencia: e.contado, articulo: a.nombre, bodega: b.nombre }, ...(e.motivo ? { motivo: e.motivo } : {}) }),
      ]);
      return verOperacion(ctx, op.id);
    },
  }),
  accion({
    id: "inventario.merma",
    modulo: "inventario",
    titulo: "Registrar merma",
    descripcion: "Saca del inventario lo que se dañó, venció o se perdió (cantidad y motivo). Va a la cuenta de mermas, no al costo de venta. Sensible: por MCP o el agente queda por confirmar.",
    roles: MANDAN,
    escribe: true,
    sinRepetir: 20,
    sensible: true,
    entrada: z.object({ articulo_id: z.string().min(2), cantidad: cantidadMil, bodega_id: z.string().optional(), motivo: MOTIVO }),
    resumen: (e) => `Merma de ${String(e.cantidad)} de ${e.articulo_id}: ${e.motivo}`,
    ejecutar: async (ctx, e, emp) => {
      const a = await exigirProducto(ctx, e.articulo_id);
      const b = await exigirBodega(ctx, e.bodega_id);
      const fecha = hoyPanama(ctx.ahora);
      exigirPeriodoAbierto(emp, fecha);
      const negativo = ajustesInventario(emp).permitir_negativo;
      const hay = (await existenciasDe(ctx.db, [a.id], b.id)).get(a.id) ?? 0;
      if (!negativo && e.cantidad > hay) throw new ErrorUsuario(`No hay tanto: de ${a.nombre} hay ${cantidadTexto(Math.max(0, hay))} en ${b.nombre}.`, "conflicto");
      const op = sentenciasOperacion(ctx, { fecha, tipo: "merma", motivo: e.motivo }, [{ articulo_id: a.id, bodega_id: b.id, cantidad: -e.cantidad, costo_unitario: a.costo, permite_negativo: negativo }]);
      await batchConInventario(ctx.db, [
        ...op.sentencias,
        sentenciaBitacora(ctx, { entidad: "inventario", entidadId: op.id, accion: "merma", despues: { articulo: a.nombre, cantidad: e.cantidad, bodega: b.nombre }, motivo: e.motivo }),
      ]);
      return verOperacion(ctx, op.id);
    },
  }),
  accion({
    id: "inventario.inicial",
    modulo: "inventario",
    titulo: "Cargar inventario inicial",
    descripcion:
      "Lo que ya había antes de empezar a usar el sistema: cantidad y costo unitario (SIN ITBMS). Entra al inventario contra los aportes del dueño. Solo una vez por producto y bodega; después se corrige con un conteo. Sensible.",
    roles: MANDAN,
    escribe: true,
    sensible: true,
    entrada: z.object({ articulo_id: z.string().min(2), cantidad: cantidadMil, costo: dineroEntrada.optional().describe("Costo unitario SIN ITBMS, en dólares. Por defecto, el del producto."), bodega_id: z.string().optional() }),
    resumen: (e) => `Inventario inicial de ${e.articulo_id}: ${String(e.cantidad)}`,
    ejecutar: async (ctx, e, emp) => {
      const a = await exigirProducto(ctx, e.articulo_id);
      const b = await exigirBodega(ctx, e.bodega_id);
      const fecha = hoyPanama(ctx.ahora);
      exigirPeriodoAbierto(emp, fecha);
      const ya = await uno<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM inventario_movimientos WHERE articulo_id = ? AND bodega_id = ?", a.id, b.id);
      if (ya?.n) throw new ErrorUsuario(`${a.nombre} ya tiene movimientos en ${b.nombre}. Para corregir, haga un conteo.`, "conflicto");
      const costo = e.costo ?? a.costo;
      if (!costo) throw new ErrorUsuario(`Escriba el costo unitario de ${a.nombre}: sin costo, el inventario valdría cero en los libros.`);
      const op = sentenciasOperacion(ctx, { fecha, tipo: "inicial", motivo: "Inventario inicial" }, [{ articulo_id: a.id, bodega_id: b.id, cantidad: e.cantidad, costo_unitario: costo }]);
      const otras = await uno<{ n: number }>(ctx.db, "SELECT COALESCE(SUM(cantidad), 0) AS n FROM inventario_movimientos WHERE articulo_id = ?", a.id);
      await batchConInventario(ctx.db, [
        ...op.sentencias,
        // El costo promedio: si es lo primero que entra del producto, manda este costo.
        ...((otras?.n ?? 0) <= 0 ? [ctx.db.prepare("UPDATE articulos SET costo = ?, actualizado_en = ? WHERE id = ?").bind(costo, ctx.ahora, a.id)] : []),
        sentenciaBitacora(ctx, { entidad: "inventario", entidadId: op.id, accion: "inicial", despues: { articulo: a.nombre, cantidad: e.cantidad, costo, bodega: b.nombre } }),
      ]);
      return verOperacion(ctx, op.id);
    },
  }),
  accion({
    id: "inventario.trasladar",
    modulo: "inventario",
    titulo: "Trasladar entre bodegas",
    descripcion: "Pasa mercancía de una bodega a otra. No cambia el valor del inventario ni la contabilidad; queda en el kardex de las dos.",
    roles: ["caja", "gerencia", "administrador", "agente"],
    escribe: true,
    sinRepetir: 20,
    entrada: z.object({ articulo_id: z.string().min(2), cantidad: cantidadMil, de: z.string().min(3).describe("Bodega de donde sale (bod_…)."), a: z.string().min(3).describe("Bodega a donde llega."), motivo: z.string().trim().max(300).optional() }),
    ejecutar: async (ctx, e, emp) => {
      if (e.de === e.a) throw new ErrorUsuario("La bodega de salida y la de llegada son la misma.");
      const a = await exigirProducto(ctx, e.articulo_id);
      const de = await exigirBodega(ctx, e.de);
      const hacia = await exigirBodega(ctx, e.a);
      const fecha = hoyPanama(ctx.ahora);
      exigirPeriodoAbierto(emp, fecha);
      const hay = (await existenciasDe(ctx.db, [a.id], de.id)).get(a.id) ?? 0;
      if (e.cantidad > hay) throw new ErrorUsuario(`En ${de.nombre} hay ${cantidadTexto(Math.max(0, hay))} de ${a.nombre}.`, "conflicto");
      const op = sentenciasOperacion(ctx, { fecha, tipo: "traslado", motivo: e.motivo ?? `${de.nombre} → ${hacia.nombre}` }, [
        { articulo_id: a.id, bodega_id: de.id, cantidad: -e.cantidad, costo_unitario: a.costo },
        { articulo_id: a.id, bodega_id: hacia.id, cantidad: e.cantidad, costo_unitario: a.costo },
      ]);
      await batchConInventario(ctx.db, [
        ...op.sentencias,
        sentenciaBitacora(ctx, { entidad: "inventario", entidadId: op.id, accion: "traslado", despues: { articulo: a.nombre, cantidad: e.cantidad, de: de.nombre, a: hacia.nombre } }),
      ]);
      return verOperacion(ctx, op.id);
    },
  }),
  accion({
    id: "inventario.minimo",
    modulo: "inventario",
    titulo: "Poner el mínimo de un producto",
    descripcion: "La cantidad a la que un producto entra en «qué reponer». 0 = sin mínimo.",
    roles: ["caja", "gerencia", "administrador", "agente"],
    escribe: true,
    entrada: z.object({
      articulo_id: z.string().min(2),
      minimo: z.union([z.number(), z.string()]).transform((v, c) => {
        const n = typeof v === "number" ? v : Number(String(v).replace(",", ".").trim() || "0");
        if (!Number.isFinite(n) || n < 0 || n > 1_000_000) {
          c.addIssue({ code: "custom", message: "Escriba un mínimo de 0 o más." });
          return z.NEVER;
        }
        return Math.round(n * 1000);
      }),
    }),
    ejecutar: async (ctx, e) => {
      const a = await exigirProducto(ctx, e.articulo_id);
      if (a.stock_minimo === e.minimo) return { id: a.id, minimo: e.minimo, minimo_texto: cantidadTexto(e.minimo) };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE articulos SET stock_minimo = ?, actualizado_en = ? WHERE id = ?").bind(e.minimo, ctx.ahora, a.id),
        sentenciaBitacora(ctx, { entidad: "articulo", entidadId: a.id, accion: "minimo", antes: { minimo: a.stock_minimo }, despues: { minimo: e.minimo } }),
      ]);
      return { id: a.id, minimo: e.minimo, minimo_texto: cantidadTexto(e.minimo) };
    },
  }),
  accion({
    id: "inventario.reponer",
    modulo: "inventario",
    titulo: "Qué reponer",
    descripcion: "Los productos que llegaron a su mínimo (o se agotaron), con lo que falta para volver al mínimo, lo vendido en los últimos 90 días y el último proveedor que lo vendió.",
    roles: VEN,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) => {
      const desde = hoyPanama(ctx.ahora - 90 * 86_400_000);
      const filas = await todos<ArticuloStock & { existencia: number; vendido: number; proveedor: string | null; proveedor_id: string | null }>(
        ctx.db,
        `SELECT * FROM (
           SELECT a.id, a.codigo, a.nombre, a.categoria, a.unidad, a.costo, a.precio, a.stock_minimo, a.activo,
             (SELECT COALESCE(SUM(m.cantidad), 0) FROM inventario_movimientos m WHERE m.articulo_id = a.id) AS existencia,
             (SELECT COALESCE(-SUM(m.cantidad), 0) FROM inventario_movimientos m JOIN inventario_operaciones o ON o.id = m.operacion_id
                WHERE m.articulo_id = a.id AND o.tipo IN ('salida_venta', 'devolucion_venta') AND o.fecha >= ?) AS vendido,
             (SELECT c.nombre FROM lineas l JOIN compras k ON k.id = l.documento_id JOIN contactos c ON c.id = k.proveedor_id
                WHERE l.articulo_id = a.id AND k.estado = 'recibida' ORDER BY k.recibida_en DESC LIMIT 1) AS proveedor,
             (SELECT k.proveedor_id FROM lineas l JOIN compras k ON k.id = l.documento_id
                WHERE l.articulo_id = a.id AND k.estado = 'recibida' ORDER BY k.recibida_en DESC LIMIT 1) AS proveedor_id
           FROM articulos a WHERE a.tipo = 'producto' AND a.lleva_inventario = 1 AND a.activo = 1)
         WHERE (stock_minimo > 0 AND existencia <= stock_minimo) OR existencia <= 0
         ORDER BY existencia - stock_minimo, nombre COLLATE NOCASE LIMIT 300`,
        desde,
      );
      return {
        filas: filas.map((a) => ({
          ...vistaArticulo(ctx, a, a.existencia),
          falta: Math.max(0, a.stock_minimo - a.existencia),
          falta_texto: cantidadTexto(Math.max(0, a.stock_minimo - a.existencia)),
          vendido_90: a.vendido,
          vendido_90_texto: cantidadTexto(Math.max(0, a.vendido)),
          proveedor: a.proveedor,
          proveedor_id: a.proveedor_id,
        })),
      };
    },
  }),
  accion({
    id: "inventario.valor",
    modulo: "inventario",
    titulo: "Valor del inventario",
    descripcion: "Cuánto vale lo que hay (cantidad × costo promedio), por categoría, y si cuadra con la cuenta de inventario de la contabilidad.",
    roles: ["contador", "gerencia", "administrador", "agente"],
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) => {
      const filas = await todos<{ categoria: string; valor: number; productos: number }>(
        ctx.db,
        `SELECT a.categoria, SUM(m.valor) AS valor, COUNT(DISTINCT a.id) AS productos
         FROM inventario_movimientos m JOIN articulos a ON a.id = m.articulo_id GROUP BY a.categoria ORDER BY valor DESC`,
      );
      const total = filas.reduce((s, f) => s + f.valor, 0);
      const libros = (await uno<{ s: number }>(ctx.db, "SELECT COALESCE(SUM(debe - haber), 0) AS s FROM asiento_lineas WHERE cuenta = ?", CUENTA.INVENTARIO))?.s ?? 0;
      return {
        total,
        total_texto: formatoDinero(total),
        libros,
        libros_texto: formatoDinero(libros),
        diferencia: libros - total,
        cuadra: libros === total,
        nota: libros === total ? "El kardex y la contabilidad dicen lo mismo." : "El kardex y la cuenta de inventario no dicen lo mismo: puede faltar «Poner al día» la contabilidad, o hay un asiento manual en la cuenta 1130.",
        categorias: filas.map((f) => ({ categoria: f.categoria || "Sin categoría", valor: f.valor, valor_texto: formatoDinero(f.valor), productos: f.productos })),
      };
    },
  }),
  accion({
    id: "inventario.bodegas",
    modulo: "inventario",
    titulo: "Ver bodegas",
    descripcion: "Las bodegas (la principal es de donde salen las ventas) con cuántos productos tienen.",
    roles: VEN,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => {
      const filas = await todos<{ id: string; nombre: string; principal: number; activa: number; productos: number }>(
        ctx.db,
        `SELECT b.id, b.nombre, b.principal, b.activa,
           (SELECT COUNT(*) FROM (SELECT articulo_id FROM inventario_movimientos m WHERE m.bodega_id = b.id GROUP BY articulo_id HAVING SUM(cantidad) > 0)) AS productos
         FROM bodegas b ORDER BY b.principal DESC, b.nombre COLLATE NOCASE`,
      );
      return { filas, ajustes: ajustesInventario(emp) };
    },
  }),
  accion({
    id: "inventario.guardar_bodega",
    modulo: "inventario",
    titulo: "Crear o cambiar una bodega",
    descripcion: "Crea una bodega (sin id) o cambia su nombre, la hace principal o la desactiva. Una bodega con mercancía no se desactiva: primero se traslada.",
    roles: ["gerencia", "administrador"],
    escribe: true,
    entrada: z.object({ id: z.string().optional(), nombre: z.string().trim().min(2).max(60).optional(), principal: z.boolean().optional(), activa: z.boolean().optional() }),
    ejecutar: async (ctx, e) => {
      if (!e.id) {
        if (!e.nombre) throw new ErrorUsuario("Escriba el nombre de la bodega.");
        const bid = nuevoId("bod");
        await ctx.db.batch([
          ctx.db.prepare("INSERT INTO bodegas (id, nombre, principal, activa, creada_en) VALUES (?, ?, 0, 1, ?)").bind(bid, e.nombre, ctx.ahora),
          sentenciaBitacora(ctx, { entidad: "bodega", entidadId: bid, accion: "creada", despues: { nombre: e.nombre } }),
        ]);
        return { id: bid, nombre: e.nombre };
      }
      const b = await uno<{ id: string; nombre: string; principal: number; activa: number }>(ctx.db, "SELECT id, nombre, principal, activa FROM bodegas WHERE id = ?", e.id);
      if (!b) throw new ErrorUsuario("No encontré esa bodega.", "no_encontrado");
      if (e.activa === false) {
        if (b.principal) throw new ErrorUsuario("La bodega principal no se desactiva. Haga principal a otra primero.", "bloqueado");
        const con = await uno<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM (SELECT articulo_id FROM inventario_movimientos WHERE bodega_id = ? GROUP BY articulo_id HAVING SUM(cantidad) <> 0)", b.id);
        if (con?.n) throw new ErrorUsuario(`${b.nombre} todavía tiene mercancía. Trasládela antes de desactivarla.`, "bloqueado");
      }
      const st: D1PreparedStatement[] = [];
      if (e.principal && !b.principal) {
        st.push(ctx.db.prepare("UPDATE bodegas SET principal = 0 WHERE principal = 1"));
        st.push(ctx.db.prepare("UPDATE bodegas SET principal = 1, activa = 1 WHERE id = ?").bind(b.id));
      }
      st.push(ctx.db.prepare("UPDATE bodegas SET nombre = ?, activa = ? WHERE id = ?").bind(e.nombre ?? b.nombre, e.activa === undefined ? b.activa : e.activa ? 1 : 0, b.id));
      st.push(sentenciaBitacora(ctx, { entidad: "bodega", entidadId: b.id, accion: "cambiada", antes: { nombre: b.nombre, principal: b.principal, activa: b.activa }, despues: { nombre: e.nombre ?? b.nombre, principal: e.principal ?? !!b.principal, activa: e.activa ?? !!b.activa } }));
      await ctx.db.batch(st);
      return { id: b.id, nombre: e.nombre ?? b.nombre };
    },
  }),
  accion({
    id: "inventario.ajustes",
    modulo: "inventario",
    titulo: "Ajustes del inventario",
    descripcion: "permitir_negativo: si es true, se puede vender aunque el sistema diga que no hay (la existencia queda en negativo hasta que llegue la compra). Por defecto, no se vende lo que no hay.",
    roles: ["gerencia", "administrador"],
    escribe: true,
    entrada: z.object({ permitir_negativo: z.boolean() }),
    ejecutar: async (ctx, e, emp) => {
      const antes = ajustesInventario(emp);
      const ajustes = { ...emp.ajustes, inventario: { ...(emp.ajustes.inventario ?? {}), permitir_negativo: e.permitir_negativo } };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify(ajustes), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "ajustes_inventario", antes, despues: { permitir_negativo: e.permitir_negativo } }),
      ]);
      return { permitir_negativo: e.permitir_negativo };
    },
  }),
];
