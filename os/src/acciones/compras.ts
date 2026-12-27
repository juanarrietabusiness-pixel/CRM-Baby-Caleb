import { z } from "zod";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import { exigirPeriodoAbierto, moduloEncendido } from "../nucleo/empresa";
import { hoyPanama, id as nuevoId, todos, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { formatoDinero } from "../nucleo/dinero";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { NUMERO_TOMADO, subirContador } from "../nucleo/secuencias";
import { FECHA, IMPUESTOS, calcularLinea, cantidadMil, cantidadTexto, dineroEntrada, leerLineas, lineaVista, porcentajeBp, sentenciasLineas, totalesDe, type Linea } from "../nucleo/lineas";
import type { Rol } from "../nucleo/roles";
import { batchConInventario, costoPromedio, existenciasDe, repartir, sentenciasOperacion, type Movimiento } from "../inventario/existencias";

export type EstadoCompra = "borrador" | "enviada" | "recibida" | "cancelada";
export const NOMBRE_ESTADO_COMPRA: Record<EstadoCompra, string> = { borrador: "Borrador", enviada: "Pedida al proveedor", recibida: "Recibida", cancelada: "Cancelada" };

export interface Compra {
  id: string;
  numero: string;
  proveedor_id: string;
  estado: EstadoCompra;
  fecha: string;
  esperada: string | null;
  bodega_id: string;
  subtotal: number;
  descuento: number;
  itbms: number;
  total: number;
  nota: string;
  factura_proveedor: string;
  gasto_id: string | null;
  operacion_id: string | null;
  recibida_en: string | null;
  motivo: string | null;
  creada_por: string | null;
  creada_en: number;
  actualizada_en: number;
}

const VEN: readonly Rol[] = ["caja", "contador", "gerencia", "administrador", "agente"];
const COMPRAN: readonly Rol[] = ["caja", "gerencia", "administrador", "agente"];

/** Una línea de compra: el precio es lo que COBRA el proveedor por unidad, sin ITBMS. */
export const LINEA_COMPRA = z.object({
  articulo_id: z.string().min(2).optional().nullable().describe("El producto (art_… o su código). Sin producto, la línea es un costo de traerlo (flete, aduana) y se reparte en el costo de lo que llega."),
  descripcion: z.string().trim().max(300).optional(),
  cantidad: cantidadMil.optional().describe("Por defecto 1."),
  costo: dineroEntrada.optional().describe("Costo unitario SIN ITBMS, en dólares, como lo cobra el proveedor. Por defecto, el último costo del producto."),
  descuento: porcentajeBp.optional(),
  impuesto: z.enum(IMPUESTOS).optional().describe("El ITBMS que cobra el proveedor. Por defecto 7 %."),
});
export type LineaCompra = z.infer<typeof LINEA_COMPRA>;

async function exigirCompra(ctx: Ctx, cid: string): Promise<Compra> {
  const c = await uno<Compra>(ctx.db, "SELECT * FROM compras WHERE id = ? OR numero = ?", cid, cid);
  if (!c) throw new ErrorUsuario("No encontré esa compra.", "no_encontrado");
  return c;
}

async function exigirProveedor(ctx: Ctx, pid: string) {
  const p = await uno<{ id: string; nombre: string; archivado: number }>(ctx.db, "SELECT id, nombre, archivado FROM contactos WHERE id = ?", pid);
  if (!p) throw new ErrorUsuario("No encontré ese proveedor.", "no_encontrado");
  if (p.archivado) throw new ErrorUsuario(`${p.nombre} está archivado.`);
  return p;
}

async function resolverLineasCompra(ctx: Ctx, documentoId: string, entrada: LineaCompra[]): Promise<Linea[]> {
  if (!entrada.length) throw new ErrorUsuario("Agregue al menos una línea.");
  if (entrada.length > 200) throw new ErrorUsuario("Son demasiadas líneas (máximo 200).");
  const out: Linea[] = [];
  let conProducto = 0;
  for (const [i, l] of entrada.entries()) {
    let articulo: { id: string; nombre: string; tipo: string; lleva_inventario: number; activo: number; costo: number } | null = null;
    if (l.articulo_id) {
      articulo = await uno(ctx.db, "SELECT id, nombre, tipo, lleva_inventario, activo, costo FROM articulos WHERE id = ? OR codigo = ?", l.articulo_id, l.articulo_id);
      if (!articulo) throw new ErrorUsuario(`Línea ${i + 1}: no encontré ese producto.`, "no_encontrado");
      if (articulo.tipo !== "producto" || !articulo.lleva_inventario) throw new ErrorUsuario(`Línea ${i + 1}: «${articulo.nombre}» no lleva inventario. Lo que no se guarda en bodega se registra como gasto.`);
      conProducto++;
    }
    const descripcion = (l.descripcion || articulo?.nombre || "").trim();
    if (!descripcion) throw new ErrorUsuario(`Línea ${i + 1}: escriba qué es (p. ej. «Flete»).`);
    const cantidad = l.cantidad ?? 1000;
    const impuesto = l.impuesto ?? "itbms7";
    const costo = l.costo ?? articulo?.costo;
    if (costo === undefined || (articulo && !costo && l.costo === undefined)) throw new ErrorUsuario(`Línea ${i + 1}: escriba el costo unitario sin ITBMS.`);
    const c = calcularLinea(cantidad, costo, l.descuento ?? 0, impuesto);
    out.push({ id: nuevoId("lin"), documento_id: documentoId, orden: i, articulo_id: articulo?.id ?? null, descripcion, cantidad, precio: costo, descuento_bp: l.descuento ?? 0, impuesto, base: c.base, itbms: c.itbms, total: c.total });
  }
  if (!conProducto) throw new ErrorUsuario("Una compra lleva al menos un producto con inventario. Un gasto sin mercancía se registra en Gastos.");
  return out;
}

export async function compraCompleta(db: D1Database, k: Compra) {
  const [lineas, proveedor, bodega] = await Promise.all([
    leerLineas(db, k.id),
    uno<{ id: string; nombre: string; celular: string | null; correo: string | null }>(db, "SELECT id, nombre, celular, correo FROM contactos WHERE id = ?", k.proveedor_id),
    uno<{ nombre: string }>(db, "SELECT nombre FROM bodegas WHERE id = ?", k.bodega_id),
  ]);
  const gasto = k.gasto_id ? await uno<{ id: string; numero: string; estado: string }>(db, "SELECT id, numero, estado FROM gastos WHERE id = ?", k.gasto_id) : null;
  const operacion = k.operacion_id ? await uno<{ id: string; numero: string }>(db, "SELECT id, numero FROM inventario_operaciones WHERE id = ?", k.operacion_id) : null;
  return { ...k, estado_texto: NOMBRE_ESTADO_COMPRA[k.estado], total_texto: formatoDinero(k.total), proveedor, bodega: bodega?.nombre ?? "", gasto, operacion, lineas: lineas.map(lineaVista) };
}
export type CompraCompleta = Awaited<ReturnType<typeof compraCompleta>>;

/**
 * Lo que entra al inventario por cada producto de la compra: su base más su
 * parte de los costos sin producto (flete…), repartida por valor. La suma da
 * EXACTO el subtotal de la compra, así el gasto y el kardex dicen lo mismo.
 */
export function costoDeEntrada(lineas: Pick<Linea, "articulo_id" | "base" | "cantidad">[]): { articulo_id: string; cantidad: number; valor: number }[] {
  const productos = lineas.filter((l) => l.articulo_id);
  const extra = lineas.filter((l) => !l.articulo_id).reduce((s, l) => s + l.base, 0);
  const pesos = productos.map((l) => l.base);
  if (extra > 0 && pesos.reduce((s, p) => s + p, 0) === 0) throw new ErrorUsuario("Ponga el costo de los productos: sin él no hay cómo repartir el flete.");
  const partes = repartir(extra, pesos);
  // Dos líneas del mismo producto se juntan.
  const m = new Map<string, { articulo_id: string; cantidad: number; valor: number }>();
  productos.forEach((l, i) => {
    const ya = m.get(l.articulo_id!) ?? { articulo_id: l.articulo_id!, cantidad: 0, valor: 0 };
    ya.cantidad += l.cantidad;
    ya.valor += l.base + partes[i]!;
    m.set(l.articulo_id!, ya);
  });
  return [...m.values()];
}

const ENTRADA_COMPRA = {
  proveedor_id: z.string().min(3).describe("El proveedor (con_…)."),
  lineas: z.array(LINEA_COMPRA).min(1).max(200),
  fecha: FECHA.optional(),
  esperada: FECHA.optional().nullable().describe("Cuándo debería llegar."),
  bodega_id: z.string().optional().describe("A qué bodega llega. Por defecto, la principal."),
  nota: z.string().trim().max(1000).optional(),
};

export const accionesCompras = [
  accion({
    id: "compras.buscar",
    modulo: "compras",
    titulo: "Buscar compras",
    descripcion: "Las órdenes de compra a proveedores por estado (borrador, enviada, recibida, cancelada o abiertas), proveedor o número.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ estado: z.enum(["borrador", "enviada", "recibida", "cancelada", "abiertas"]).optional(), proveedor_id: z.string().optional(), texto: z.string().trim().max(100).optional(), pagina: z.number().int().min(1).optional() }),
    ejecutar: async (ctx, e) => {
      const cond: string[] = [];
      const p: unknown[] = [];
      if (e.estado === "abiertas") cond.push("k.estado IN ('borrador', 'enviada')");
      else if (e.estado) { cond.push("k.estado = ?"); p.push(e.estado); }
      if (e.proveedor_id) { cond.push("k.proveedor_id = ?"); p.push(e.proveedor_id); }
      if (e.texto) {
        const t = `%${e.texto.replace(/[%_]/g, "")}%`;
        cond.push("(k.numero LIKE ? OR c.nombre LIKE ? OR k.factura_proveedor LIKE ?)");
        p.push(t, t, t);
      }
      const where = cond.length ? `WHERE ${cond.join(" AND ")}` : "";
      const pagina = e.pagina ?? 1;
      const total = (await uno<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM compras k JOIN contactos c ON c.id = k.proveedor_id ${where}`, ...p))?.n ?? 0;
      const filas = await todos<Compra & { proveedor: string }>(ctx.db, `SELECT k.*, c.nombre AS proveedor FROM compras k JOIN contactos c ON c.id = k.proveedor_id ${where} ORDER BY k.creada_en DESC LIMIT 50 OFFSET ?`, ...p, (pagina - 1) * 50);
      return { total, pagina, filas: filas.map((k) => ({ ...k, estado_texto: NOMBRE_ESTADO_COMPRA[k.estado], total_texto: formatoDinero(k.total) })) };
    },
  }),
  accion({
    id: "compras.ver",
    modulo: "compras",
    titulo: "Ver una compra",
    descripcion: "Una orden de compra con sus líneas, su proveedor, a qué bodega llega y, si ya se recibió, su gasto y su entrada de inventario.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ id: z.string().min(3) }),
    ejecutar: async (ctx, e, emp) => {
      const k = await compraCompleta(ctx.db, await exigirCompra(ctx, e.id));
      const texto = textoParaProveedor(emp, k);
      return { ...k, texto_para_proveedor: texto, whatsapp: k.proveedor?.celular ? `https://wa.me/${k.proveedor.celular}?text=${encodeURIComponent(texto)}` : null };
    },
  }),
  accion({
    id: "compras.crear",
    modulo: "compras",
    titulo: "Crear orden de compra",
    descripcion:
      "Crea una orden de compra (OC-00001) en borrador. Cada línea: producto, cantidad y costo unitario SIN ITBMS. Una línea sin producto (flete, aduana) se reparte en el costo de lo que llega. Nada entra al inventario hasta recibirla.",
    roles: COMPRAN,
    escribe: true,
    sinRepetir: 20,
    entrada: z.object(ENTRADA_COMPRA),
    ejecutar: async (ctx, e) => {
      await exigirProveedor(ctx, e.proveedor_id);
      const bodega = e.bodega_id ?? "bod_principal";
      if (!(await uno(ctx.db, "SELECT id FROM bodegas WHERE id = ? AND activa = 1", bodega))) throw new ErrorUsuario("Esa bodega no existe o está desactivada.");
      const kid = nuevoId("oc");
      const lineas = await resolverLineasCompra(ctx, kid, e.lineas);
      const t = totalesDe(lineas);
      await ctx.db.batch([
        subirContador(ctx.db, "compra"),
        ctx.db
          .prepare(
            `INSERT INTO compras (id, numero, proveedor_id, estado, fecha, esperada, bodega_id, subtotal, descuento, itbms, total, nota, creada_por, creada_en, actualizada_en)
             VALUES (?, ${NUMERO_TOMADO}, ?, 'borrador', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(kid, "compra", e.proveedor_id, e.fecha ?? hoyPanama(ctx.ahora), e.esperada ?? null, bodega, t.subtotal, t.descuento, t.itbms, t.total, e.nota ?? "", ctx.usuario.id, ctx.ahora, ctx.ahora),
        ...sentenciasLineas(ctx.db, lineas),
        sentenciaBitacora(ctx, { entidad: "compra", entidadId: kid, accion: "creada", despues: { proveedor_id: e.proveedor_id, total: t.total } }),
      ]);
      return compraCompleta(ctx.db, await exigirCompra(ctx, kid));
    },
  }),
  accion({
    id: "compras.actualizar",
    modulo: "compras",
    titulo: "Cambiar una orden de compra",
    descripcion: "Cambia el proveedor, las líneas (las reemplaza todas), la fecha esperada, la bodega o la nota de una compra que aún no se recibe.",
    roles: COMPRAN,
    escribe: true,
    entrada: z.object({ id: z.string().min(3), ...ENTRADA_COMPRA, proveedor_id: z.string().min(3).optional(), lineas: z.array(LINEA_COMPRA).min(1).max(200).optional() }),
    ejecutar: async (ctx, e) => {
      const k = await exigirCompra(ctx, e.id);
      if (k.estado !== "borrador" && k.estado !== "enviada") throw new ErrorUsuario(`Una compra ${NOMBRE_ESTADO_COMPRA[k.estado].toLowerCase()} ya no cambia.`, "bloqueado");
      if (e.proveedor_id) await exigirProveedor(ctx, e.proveedor_id);
      if (e.bodega_id && !(await uno(ctx.db, "SELECT id FROM bodegas WHERE id = ? AND activa = 1", e.bodega_id))) throw new ErrorUsuario("Esa bodega no existe o está desactivada.");
      const lineas = e.lineas ? await resolverLineasCompra(ctx, k.id, e.lineas) : await leerLineas(ctx.db, k.id);
      const t = totalesDe(lineas);
      await ctx.db.batch([
        ...(e.lineas ? [ctx.db.prepare("DELETE FROM lineas WHERE documento_id = ?").bind(k.id), ...sentenciasLineas(ctx.db, lineas)] : []),
        ctx.db
          .prepare("UPDATE compras SET proveedor_id = ?, fecha = ?, esperada = ?, bodega_id = ?, nota = ?, subtotal = ?, descuento = ?, itbms = ?, total = ?, actualizada_en = ? WHERE id = ? AND estado IN ('borrador', 'enviada')")
          .bind(e.proveedor_id ?? k.proveedor_id, e.fecha ?? k.fecha, e.esperada === undefined ? k.esperada : e.esperada, e.bodega_id ?? k.bodega_id, e.nota ?? k.nota, t.subtotal, t.descuento, t.itbms, t.total, ctx.ahora, k.id),
        sentenciaBitacora(ctx, { entidad: "compra", entidadId: k.id, accion: "cambiada", antes: { total: k.total }, despues: { total: t.total } }),
      ]);
      return compraCompleta(ctx.db, await exigirCompra(ctx, k.id));
    },
  }),
  accion({
    id: "compras.marcar_enviada",
    modulo: "compras",
    titulo: "Marcar la compra como pedida",
    descripcion: "La orden ya se le mandó al proveedor (sigue pudiéndose cambiar hasta recibirla).",
    roles: COMPRAN,
    escribe: true,
    entrada: z.object({ id: z.string().min(3) }),
    ejecutar: async (ctx, e) => {
      const k = await exigirCompra(ctx, e.id);
      if (k.estado !== "borrador") throw new ErrorUsuario(`Esa compra está ${NOMBRE_ESTADO_COMPRA[k.estado].toLowerCase()}.`, "conflicto");
      await ctx.db.batch([
        ctx.db.prepare("UPDATE compras SET estado = 'enviada', actualizada_en = ? WHERE id = ? AND estado = 'borrador'").bind(ctx.ahora, k.id),
        sentenciaBitacora(ctx, { entidad: "compra", entidadId: k.id, accion: "enviada" }),
      ]);
      return compraCompleta(ctx.db, await exigirCompra(ctx, k.id));
    },
  }),
  accion({
    id: "compras.recibir",
    modulo: "compras",
    titulo: "Recibir una compra",
    descripcion:
      "Llegó la mercancía: entra al inventario (con el flete repartido en su costo y el costo promedio al día) y se registra el gasto del proveedor (por pagar, o pagado si se dice cómo). Todo en una sola transacción; después la compra ya no cambia.",
    roles: COMPRAN,
    escribe: true,
    entrada: z.object({
      id: z.string().min(3),
      fecha: FECHA.optional().describe("Cuándo llegó. Por defecto, hoy."),
      factura_proveedor: z.string().trim().max(60).optional().describe("El número de la factura del proveedor."),
      metodo: z.enum(["por_pagar", "efectivo", "transferencia", "yappy", "tarjeta", "ach", "cheque", "otro"]).optional().describe("Cómo se pagó. Por defecto, por pagar (a crédito)."),
    }),
    ejecutar: async (ctx, e, emp) => {
      if (!moduloEncendido(emp, "inventario")) throw new ErrorUsuario("Encienda Inventario en Ajustes para recibir mercancía.", "apagado");
      const k = await exigirCompra(ctx, e.id);
      if (k.estado !== "borrador" && k.estado !== "enviada") throw new ErrorUsuario(`Esa compra ya está ${NOMBRE_ESTADO_COMPRA[k.estado].toLowerCase()}.`, "conflicto");
      const fecha = e.fecha ?? hoyPanama(ctx.ahora);
      exigirPeriodoAbierto(emp, fecha);
      const lineas = await leerLineas(ctx.db, k.id);
      const entradas = costoDeEntrada(lineas);
      const base = lineas.reduce((s, l) => s + l.base, 0);
      const itbms = lineas.reduce((s, l) => s + l.itbms, 0);
      // Costo promedio: lo que había, a su costo, más lo que entra.
      const ids = entradas.map((x) => x.articulo_id);
      const hay = await existenciasDe(ctx.db, ids);
      const costos = new Map((await todos<{ id: string; costo: number }>(ctx.db, `SELECT id, costo FROM articulos WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids)).map((a) => [a.id, a.costo]));
      const movs: Movimiento[] = entradas.map((x) => ({ articulo_id: x.articulo_id, bodega_id: k.bodega_id, cantidad: x.cantidad, costo_unitario: Math.round((x.valor * 1000) / x.cantidad), valor: x.valor }));
      const proveedor = await exigirProveedor(ctx, k.proveedor_id);
      const op = sentenciasOperacion(ctx, { fecha, tipo: "entrada_compra", origen_tipo: "compra", origen_id: k.id, motivo: `Compra ${k.numero} · ${proveedor.nombre}` }, movs);
      const gid = nuevoId("gas");
      const metodo = e.metodo ?? "por_pagar";
      const estadoGasto = metodo === "por_pagar" ? "por_pagar" : "pagado";
      await batchConInventario(ctx.db, [
        ...op.sentencias,
        ...entradas.map((x) =>
          ctx.db
            .prepare("UPDATE articulos SET costo = ?, actualizado_en = ? WHERE id = ?")
            .bind(costoPromedio({ cantidad: hay.get(x.articulo_id) ?? 0, costo: costos.get(x.articulo_id) ?? 0 }, { cantidad: x.cantidad, valor: x.valor }), ctx.ahora, x.articulo_id),
        ),
        subirContador(ctx.db, "gasto"),
        ctx.db
          .prepare(
            `INSERT INTO gastos (id, numero, proveedor_id, fecha, categoria, descripcion, factura_proveedor, subtotal, itbms, total, metodo, pagado_en, estado, registrado_por, creado_en, actualizado_en)
             VALUES (?, ${NUMERO_TOMADO}, ?, ?, 'inventario', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(gid, "gasto", k.proveedor_id, fecha, `Compra ${k.numero} · ${proveedor.nombre}`, e.factura_proveedor ?? k.factura_proveedor, base, itbms, base + itbms, metodo, estadoGasto === "pagado" ? fecha : null, estadoGasto, ctx.usuario.id, ctx.ahora, ctx.ahora),
        ctx.db
          .prepare("UPDATE compras SET estado = 'recibida', recibida_en = ?, factura_proveedor = ?, gasto_id = ?, operacion_id = ?, actualizada_en = ? WHERE id = ? AND estado IN ('borrador', 'enviada')")
          .bind(fecha, e.factura_proveedor ?? k.factura_proveedor, gid, op.id, ctx.ahora, k.id),
        sentenciaBitacora(ctx, { entidad: "compra", entidadId: k.id, accion: "recibida", despues: { fecha, gasto_id: gid, operacion_id: op.id, total: base + itbms, productos: entradas.length } }),
      ]);
      return compraCompleta(ctx.db, await exigirCompra(ctx, k.id));
    },
  }),
  accion({
    id: "compras.cancelar",
    modulo: "compras",
    titulo: "Cancelar una orden de compra",
    descripcion: "Cancela una compra que aún no se recibe, con motivo. No se borra.",
    roles: COMPRAN,
    escribe: true,
    entrada: z.object({ id: z.string().min(3), motivo: z.string().trim().min(3).max(300) }),
    ejecutar: async (ctx, e) => {
      const k = await exigirCompra(ctx, e.id);
      if (k.estado !== "borrador" && k.estado !== "enviada") throw new ErrorUsuario(`Esa compra ya está ${NOMBRE_ESTADO_COMPRA[k.estado].toLowerCase()}.`, "conflicto");
      await ctx.db.batch([
        ctx.db.prepare("UPDATE compras SET estado = 'cancelada', motivo = ?, actualizada_en = ? WHERE id = ? AND estado IN ('borrador', 'enviada')").bind(e.motivo, ctx.ahora, k.id),
        sentenciaBitacora(ctx, { entidad: "compra", entidadId: k.id, accion: "cancelada", motivo: e.motivo }),
      ]);
      return compraCompleta(ctx.db, await exigirCompra(ctx, k.id));
    },
  }),
];

/** El texto para mandarle la orden al proveedor por WhatsApp (lo arma el panel; no manda nada solo). */
export function textoParaProveedor(emp: Pick<Empresa, "nombre">, k: CompraCompleta): string {
  const filas = k.lineas.filter((l) => l.articulo_id).map((l) => `• ${cantidadTexto(l.cantidad)} × ${l.descripcion}`);
  return [`Hola, le escribe ${emp.nombre || "nuestra empresa"}. Le pedimos (orden ${k.numero}):`, ...filas, k.esperada ? `La necesitamos para el ${k.esperada}.` : "", "Gracias."].filter(Boolean).join("\n");
}
