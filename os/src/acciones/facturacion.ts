import { z } from "zod";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import { exigirPeriodoAbierto, moduloEncendido } from "../nucleo/empresa";
import { hoyPanama, id, todos, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { aCentavos, formatoDinero } from "../nucleo/dinero";
import { sentenciaBitacora, sentenciaBitacoraSiCambio } from "../nucleo/bitacora";
import { sentenciaAtender, sentenciaAviso } from "../nucleo/avisos";
import type { Rol } from "../nucleo/roles";
import {
  FECHA,
  LINEA_ENTRADA,
  leerLineas,
  lineaVista,
  resolverLineas,
  sentenciasLineas,
  sumarDias,
  totalesDe,
  type Linea,
} from "../nucleo/lineas";
import { verContacto, type Contacto } from "./contactos";
import { batchConInventario, sentenciasDevolucion, sentenciasSalida } from "../inventario/existencias";

// ── Tipos ──────────────────────────────────────────────────────────────────
export type EstadoFactura = "borrador" | "publicada" | "anulada" | "descartada";

export interface Factura {
  id: string;
  tipo: "factura" | "nota_credito";
  numero: string | null;
  estado: EstadoFactura;
  contacto_id: string;
  fecha: string;
  vence: string;
  subtotal: number;
  descuento: number;
  itbms: number;
  total: number;
  pagado: number;
  acreditado: number;
  origen_tipo: string | null;
  origen_id: string | null;
  periodo: string | null;
  factura_origen_id: string | null;
  nota: string;
  receptor: string | null;
  fe_estado: "sin_enviar" | "enviada" | "autorizada" | "rechazada" | "simulada";
  cufe: string | null;
  fe_detalle: string | null;
  motivo: string | null;
  creada_por: string | null;
  publicada_por: string | null;
  publicada_en: number | null;
  anulada_por: string | null;
  anulada_en: number | null;
  creada_en: number;
  actualizada_en: number;
}

export interface Cobro {
  id: string;
  numero: string | null;
  factura_id: string;
  contacto_id: string;
  monto: number;
  metodo: Metodo;
  referencia: string;
  fecha: string;
  archivo_id: string | null;
  estado: "propuesto" | "validado" | "rechazado" | "anulado";
  propuesto_por: string | null;
  quien_propuso: string;
  canal: string;
  validado_por: string | null;
  quien_valido: string | null;
  validado_en: number | null;
  motivo: string | null;
  creado_en: number;
  actualizado_en: number;
}

export const METODOS = ["efectivo", "transferencia", "yappy", "tarjeta", "ach", "cheque", "otro"] as const;
export type Metodo = (typeof METODOS)[number];
export const NOMBRE_METODO: Record<Metodo, string> = {
  efectivo: "Efectivo",
  transferencia: "Transferencia",
  yappy: "Yappy",
  tarjeta: "Tarjeta",
  ach: "ACH",
  cheque: "Cheque",
  otro: "Otro",
};

/** Quienes validan un cobro (regla 6). */
export const VALIDAN: readonly Rol[] = ["caja", "gerencia", "administrador"];
export const CREAN: readonly Rol[] = ["vendedor", "caja", "gerencia", "administrador", "agente"];
export const PUBLICAN: readonly Rol[] = ["caja", "gerencia", "administrador", "agente"];
export const VEN: readonly Rol[] = ["vendedor", "caja", "contador", "gerencia", "administrador", "agente"];

/** Lo que falta por cobrar de una factura. */
export const saldoDe = (f: Pick<Factura, "total" | "pagado" | "acreditado">) => f.total - f.pagado - f.acreditado;

export type EstadoPago = "pagada" | "parcial" | "pendiente" | "vencida" | "na";
export function estadoPago(f: Factura, hoy: string): EstadoPago {
  if (f.estado !== "publicada" || f.tipo !== "factura") return "na";
  const s = saldoDe(f);
  if (s <= 0) return "pagada";
  if (f.vence < hoy) return "vencida";
  return f.pagado + f.acreditado > 0 ? "parcial" : "pendiente";
}

// ── Lectura ────────────────────────────────────────────────────────────────
export async function verFactura(db: D1Database, fid: string): Promise<Factura | null> {
  return uno<Factura>(db, "SELECT * FROM facturas WHERE id = ?", fid);
}

export async function exigirFactura(ctx: Ctx, fid: string): Promise<Factura> {
  const f = await verFactura(ctx.db, fid);
  if (!f) throw new ErrorUsuario("No encontré esa factura.", "no_encontrado");
  return f;
}

export async function exigirCliente(ctx: Ctx, cid: string): Promise<Contacto> {
  const c = await verContacto(ctx.db, cid);
  if (!c) throw new ErrorUsuario("No encontré ese contacto.", "no_encontrado");
  if (c.archivado) throw new ErrorUsuario(`${c.nombre} está archivado. Recupérelo antes de facturarle.`);
  return c;
}

export async function facturaCompleta(db: D1Database, f: Factura, hoy = hoyPanama()) {
  const [lineas, contacto, cobros, notas] = await Promise.all([
    leerLineas(db, f.id),
    uno<{ id: string; nombre: string; celular: string | null; correo: string | null; ruc: string | null; dv: string | null }>(
      db,
      "SELECT id, nombre, celular, correo, ruc, dv FROM contactos WHERE id = ?",
      f.contacto_id,
    ),
    todos<Cobro>(db, "SELECT * FROM cobros WHERE factura_id = ? ORDER BY creado_en", f.id),
    todos<Pick<Factura, "id" | "numero" | "total" | "fecha" | "estado" | "motivo">>(
      db,
      "SELECT id, numero, total, fecha, estado, motivo FROM facturas WHERE factura_origen_id = ? AND tipo = 'nota_credito' ORDER BY creada_en",
      f.id,
    ),
  ]);
  return {
    ...f,
    es_comprobante: !f.cufe,
    saldo: saldoDe(f),
    estado_pago: estadoPago(f, hoy),
    total_texto: formatoDinero(f.total),
    saldo_texto: formatoDinero(saldoDe(f)),
    contacto,
    lineas: lineas.map(lineaVista),
    cobros,
    notas_credito: notas,
  };
}
export type FacturaCompleta = Awaited<ReturnType<typeof facturaCompleta>>;

export const FILTRO_FACTURAS = z.object({
  vista: z.enum(["todas", "borradores", "por_cobrar", "vencidas", "pagadas", "anuladas", "notas_credito"]).optional()
    .describe("borradores · por_cobrar (publicadas con saldo) · vencidas · pagadas · anuladas · notas_credito"),
  contacto_id: z.string().optional(),
  texto: z.string().trim().max(100).optional().describe("Número de factura o nombre del cliente."),
  periodo: z.string().regex(/^\d{4}-\d{2}$/).optional().describe("Mes de la fecha de la factura (AAAA-MM)."),
  orden: z.enum(["recientes", "fecha", "-fecha", "vence", "-vence", "cliente", "-cliente", "total", "-total", "saldo", "-saldo", "numero", "-numero"]).optional()
    .describe("Por qué columna ordenar; con guion adelante, de mayor a menor. Por defecto, borradores primero y lo más reciente arriba."),
  pagina: z.number().int().min(1).optional(),
  por_pagina: z.number().int().min(1).max(200).optional(),
});

const COLUMNA_ORDEN: Record<string, string> = { fecha: "f.fecha", vence: "f.vence", cliente: "c.nombre COLLATE NOCASE", total: "f.total", saldo: "f.total - f.pagado - f.acreditado", numero: "f.numero" };
function ordenDe(o: string | undefined): string {
  const col = COLUMNA_ORDEN[(o ?? "").replace("-", "")];
  if (!col) return "CASE WHEN f.numero IS NULL THEN 0 ELSE 1 END, f.fecha DESC, f.numero DESC";
  return `${col}${o!.startsWith("-") ? " DESC" : ""}, f.fecha DESC, f.id`;
}

export async function buscarFacturas(db: D1Database, f: z.infer<typeof FILTRO_FACTURAS>) {
  const cond: string[] = [];
  const p: unknown[] = [];
  const hoy = hoyPanama();
  switch (f.vista ?? "todas") {
    case "borradores": cond.push("f.estado = 'borrador'"); break;
    case "por_cobrar": cond.push("f.estado = 'publicada' AND f.tipo = 'factura' AND f.total - f.pagado - f.acreditado > 0"); break;
    case "vencidas": cond.push("f.estado = 'publicada' AND f.tipo = 'factura' AND f.total - f.pagado - f.acreditado > 0 AND f.vence < ?"); p.push(hoy); break;
    case "pagadas": cond.push("f.estado = 'publicada' AND f.tipo = 'factura' AND f.total - f.pagado - f.acreditado <= 0"); break;
    case "anuladas": cond.push("f.estado IN ('anulada', 'descartada')"); break;
    case "notas_credito": cond.push("f.tipo = 'nota_credito'"); break;
    default: cond.push("f.estado <> 'descartada'");
  }
  if (f.vista !== "notas_credito" && f.vista !== "anuladas") cond.push("f.tipo = 'factura'");
  if (f.contacto_id) { cond.push("f.contacto_id = ?"); p.push(f.contacto_id); }
  if (f.periodo) { cond.push("substr(f.fecha, 1, 7) = ?"); p.push(f.periodo); }
  if (f.texto) {
    const t = `%${f.texto.replace(/[%_]/g, "")}%`;
    cond.push("(f.numero LIKE ? OR c.nombre LIKE ?)");
    p.push(t, t);
  }
  const where = `WHERE ${cond.join(" AND ")}`;
  const porPagina = f.por_pagina ?? 50;
  const pagina = f.pagina ?? 1;
  const total = (await uno<{ n: number }>(db, `SELECT COUNT(*) AS n FROM facturas f JOIN contactos c ON c.id = f.contacto_id ${where}`, ...p))?.n ?? 0;
  const filas = await todos<Factura & { cliente: string }>(
    db,
    `SELECT f.*, c.nombre AS cliente FROM facturas f JOIN contactos c ON c.id = f.contacto_id ${where}
     ORDER BY ${ordenDe(f.orden)} LIMIT ? OFFSET ?`,
    ...p,
    porPagina,
    (pagina - 1) * porPagina,
  );
  const suma = (await uno<{ s: number }>(db, `SELECT COALESCE(SUM(f.total - f.pagado - f.acreditado), 0) AS s FROM facturas f JOIN contactos c ON c.id = f.contacto_id ${where} AND f.estado = 'publicada' AND f.tipo = 'factura'`, ...p))?.s ?? 0;
  return {
    total,
    pagina,
    por_pagina: porPagina,
    saldo_total: suma,
    saldo_total_texto: formatoDinero(suma),
    filas: filas.map((x) => ({ ...x, saldo: saldoDe(x), estado_pago: estadoPago(x, hoy), total_texto: formatoDinero(x.total) })),
  };
}

// ── Escritura: piezas que también usan Ventas e Igualas ────────────────────
export interface NuevoBorrador {
  contacto_id: string;
  lineas: Linea[];
  fecha: string;
  vence: string;
  nota?: string;
  origen_tipo?: "venta" | "iguala";
  origen_id?: string;
  periodo?: string;
}

/** Las sentencias que crean un borrador (sin número: el número llega al publicar). */
export function sentenciasBorrador(ctx: Ctx, fid: string, b: NuevoBorrador): D1PreparedStatement[] {
  const t = totalesDe(b.lineas);
  return [
    ctx.db
      .prepare(
        `INSERT INTO facturas (id, tipo, estado, contacto_id, fecha, vence, subtotal, descuento, itbms, total, origen_tipo, origen_id, periodo, nota, creada_por, creada_en, actualizada_en)
         VALUES (?, 'factura', 'borrador', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(fid, b.contacto_id, b.fecha, b.vence, t.subtotal, t.descuento, t.itbms, t.total, b.origen_tipo ?? null, b.origen_id ?? null, b.periodo ?? null, b.nota ?? "", ctx.usuario.id, ctx.ahora, ctx.ahora),
    ...sentenciasLineas(ctx.db, b.lineas),
    sentenciaBitacora(ctx, { entidad: "factura", entidadId: fid, accion: "borrador", despues: { contacto_id: b.contacto_id, total: t.total, origen: b.origen_tipo ?? null, periodo: b.periodo ?? null } }),
  ];
}

function receptorDe(c: Contacto) {
  return JSON.stringify({ nombre: c.nombre, ruc: c.ruc, dv: c.dv, tipo_receptor: c.tipo_receptor, direccion: c.direccion, correo: c.correo, celular: c.celular });
}

/**
 * Publicar: toma el número (sin huecos) y congela el documento, todo en UNA
 * transacción. El contador solo sube si el documento sigue en borrador: dos
 * personas publicando a la vez no gastan dos números.
 */
function sentenciasPublicar(ctx: Ctx, fid: string, serie: "factura" | "nota_credito", receptor: string): D1PreparedStatement[] {
  return [
    ctx.db
      .prepare("UPDATE secuencias SET siguiente = siguiente + 1 WHERE serie = ? AND EXISTS (SELECT 1 FROM facturas WHERE id = ? AND estado = 'borrador')")
      .bind(serie, fid),
    ctx.db
      .prepare(
        `UPDATE facturas SET
           numero = (SELECT prefijo || printf('%0' || relleno || 'd', siguiente - 1) FROM secuencias WHERE serie = ?),
           estado = 'publicada', receptor = ?, publicada_por = ?, publicada_en = ?, actualizada_en = ?
         WHERE id = ? AND estado = 'borrador'`,
      )
      .bind(serie, receptor, ctx.usuario.id, ctx.ahora, ctx.ahora, fid),
  ];
}

export async function publicarFactura(ctx: Ctx, emp: Empresa, fid: string) {
  const f = await exigirFactura(ctx, fid);
  if (f.estado !== "borrador") throw new ErrorUsuario(`Esa factura ya está ${f.estado}${f.numero ? ` (${f.numero})` : ""}.`, "conflicto");
  if (f.total <= 0) throw new ErrorUsuario("Una factura en cero no se emite. Revise las líneas.");
  exigirPeriodoAbierto(emp, f.fecha);
  const c = await exigirCliente(ctx, f.contacto_id);
  // Una factura directa (sin venta detrás) saca la mercancía al publicarse; la de una venta ya salió al confirmar.
  const salida = !f.origen_tipo ? await sentenciasSalida(ctx, emp, await leerLineas(ctx.db, f.id), { tipo: "factura", id: f.id, numero: null }, f.fecha) : [];
  const r = await batchConInventario(ctx.db, [
    ...sentenciasPublicar(ctx, fid, "factura", receptorDe(c)),
    sentenciaBitacoraSiCambio(ctx, { entidad: "factura", entidadId: fid, accion: "publicada", despues: { total: f.total, contacto: c.nombre } }),
    ...(f.origen_tipo === "venta" && f.origen_id
      ? [ctx.db.prepare("UPDATE ventas SET estado = 'facturada', factura_id = ?, actualizada_en = ? WHERE id = ? AND EXISTS (SELECT 1 FROM facturas WHERE id = ? AND estado = 'publicada')").bind(fid, ctx.ahora, f.origen_id, fid)]
      : []),
    ...salida,
  ]);
  // Si la factura ya no era borrador (otra persona la publicó primero), no se tocó nada.
  if (!r[1]?.meta.changes) throw new ErrorUsuario("Otra persona emitió o cambió esa factura al mismo tiempo. Ábrala de nuevo.", "conflicto");
  const hecha = await exigirFactura(ctx, fid);
  return facturaCompleta(ctx.db, hecha);
}

function resumenFactura(f: { id: string }): string {
  return `Emitir la factura ${f.id}`;
}

const ENTRADA_BORRADOR = z.object({
  contacto_id: z.string().min(3).describe("El cliente (con_…)."),
  lineas: z.array(LINEA_ENTRADA).min(1).max(200),
  fecha: FECHA.optional().describe("Fecha de la factura (AAAA-MM-DD). Por defecto, hoy."),
  dias_credito: z.number().int().min(0).max(120).optional().describe("Días para pagar. Por defecto, los de Ajustes (15)."),
  nota: z.string().trim().max(1000).optional(),
});

export function diasCreditoDe(emp: Empresa): number {
  const d = Number((emp.ajustes.facturacion as { dias_credito?: number } | undefined)?.dias_credito);
  return Number.isInteger(d) && d >= 0 && d <= 120 ? d : 15;
}

export const accionesFacturacion = [
  accion({
    id: "facturas.buscar",
    modulo: "facturacion",
    titulo: "Buscar facturas",
    descripcion: "Lista facturas por vista (borradores, por cobrar, vencidas, pagadas, anuladas, notas de crédito), cliente, mes o número. Montos en centavos y como texto; saldo = total − cobrado − notas de crédito.",
    roles: VEN,
    escribe: false,
    entrada: FILTRO_FACTURAS,
    ejecutar: (ctx, e) => buscarFacturas(ctx.db, e),
  }),
  accion({
    id: "facturas.ver",
    modulo: "facturacion",
    titulo: "Ver una factura",
    descripcion: "Una factura con sus líneas, cobros y notas de crédito. es_comprobante = true mientras no tenga CUFE de la DGI.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ id: z.string().min(3) }),
    ejecutar: async (ctx, e) => facturaCompleta(ctx.db, await exigirFactura(ctx, e.id)),
  }),
  accion({
    id: "facturas.crear_borrador",
    modulo: "facturacion",
    titulo: "Crear factura (borrador)",
    descripcion: "Crea una factura en BORRADOR: se puede editar y no tiene número. Para que valga hay que publicarla (facturas.publicar). Precios SIN ITBMS.",
    roles: CREAN,
    escribe: true,
    sinRepetir: 20,
    entrada: ENTRADA_BORRADOR,
    ejecutar: async (ctx, e, emp) => {
      await exigirCliente(ctx, e.contacto_id);
      const fecha = e.fecha ?? hoyPanama(ctx.ahora);
      exigirPeriodoAbierto(emp, fecha);
      const fid = id("fac");
      const lineas = await resolverLineas(ctx.db, fid, e.lineas);
      await ctx.db.batch(sentenciasBorrador(ctx, fid, { contacto_id: e.contacto_id, lineas, fecha, vence: sumarDias(fecha, e.dias_credito ?? diasCreditoDe(emp)), ...(e.nota ? { nota: e.nota } : {}) }));
      return facturaCompleta(ctx.db, (await verFactura(ctx.db, fid))!);
    },
  }),
  accion({
    id: "facturas.actualizar_borrador",
    modulo: "facturacion",
    titulo: "Cambiar un borrador",
    descripcion: "Cambia cliente, fecha, días de crédito, nota o las líneas (las reemplaza todas) de una factura que sigue en borrador. Una publicada no se cambia: se corrige con nota de crédito.",
    roles: CREAN,
    escribe: true,
    entrada: z.object({
      id: z.string().min(3),
      contacto_id: z.string().min(3).optional(),
      lineas: z.array(LINEA_ENTRADA).min(1).max(200).optional(),
      fecha: FECHA.optional(),
      dias_credito: z.number().int().min(0).max(120).optional(),
      nota: z.string().trim().max(1000).optional(),
    }),
    ejecutar: async (ctx, e, emp) => {
      const f = await exigirFactura(ctx, e.id);
      if (f.estado !== "borrador") throw new ErrorUsuario("Esa factura ya no es borrador: se corrige con una nota de crédito.", "bloqueado");
      if (e.contacto_id) await exigirCliente(ctx, e.contacto_id);
      const fecha = e.fecha ?? f.fecha;
      exigirPeriodoAbierto(emp, fecha);
      const diasAntes = Math.round((Date.parse(f.vence) - Date.parse(f.fecha)) / 86_400_000);
      const vence = sumarDias(fecha, e.dias_credito ?? diasAntes);
      const lineas = e.lineas ? await resolverLineas(ctx.db, f.id, e.lineas) : await leerLineas(ctx.db, f.id);
      const t = totalesDe(lineas);
      await ctx.db.batch([
        ...(e.lineas ? [ctx.db.prepare("DELETE FROM lineas WHERE documento_id = ?").bind(f.id), ...sentenciasLineas(ctx.db, lineas)] : []),
        ctx.db
          .prepare("UPDATE facturas SET contacto_id = ?, fecha = ?, vence = ?, nota = ?, subtotal = ?, descuento = ?, itbms = ?, total = ?, actualizada_en = ? WHERE id = ? AND estado = 'borrador'")
          .bind(e.contacto_id ?? f.contacto_id, fecha, vence, e.nota ?? f.nota, t.subtotal, t.descuento, t.itbms, t.total, ctx.ahora, f.id),
        sentenciaBitacora(ctx, { entidad: "factura", entidadId: f.id, accion: "borrador_cambiado", antes: { total: f.total, fecha: f.fecha, contacto_id: f.contacto_id }, despues: { total: t.total, fecha, contacto_id: e.contacto_id ?? f.contacto_id } }),
      ]);
      return facturaCompleta(ctx.db, (await verFactura(ctx.db, f.id))!);
    },
  }),
  accion({
    id: "facturas.descartar_borrador",
    modulo: "facturacion",
    titulo: "Descartar un borrador",
    descripcion: "Descarta una factura que sigue en borrador (no tenía número). No se borra: queda descartada, con el motivo.",
    roles: CREAN,
    escribe: true,
    entrada: z.object({ id: z.string().min(3), motivo: z.string().trim().min(3).max(300) }),
    ejecutar: async (ctx, e) => {
      const f = await exigirFactura(ctx, e.id);
      if (f.estado !== "borrador") throw new ErrorUsuario("Solo se descarta un borrador. Una emitida se anula o se corrige con nota de crédito.", "bloqueado");
      await ctx.db.batch([
        ctx.db.prepare("UPDATE facturas SET estado = 'descartada', motivo = ?, actualizada_en = ? WHERE id = ? AND estado = 'borrador'").bind(e.motivo, ctx.ahora, f.id),
        sentenciaBitacora(ctx, { entidad: "factura", entidadId: f.id, accion: "descartada", motivo: e.motivo }),
      ]);
      return { id: f.id, estado: "descartada" };
    },
  }),
  accion({
    id: "facturas.publicar",
    modulo: "facturacion",
    titulo: "Emitir (publicar) una factura",
    descripcion: "Publica un borrador: recibe su número (FAC-000001, sin huecos) y queda CONGELADA. Lo sensible: si lo pide MCP o el agente, queda por confirmar hasta que una persona lo apruebe.",
    roles: PUBLICAN,
    escribe: true,
    sensible: true,
    entrada: z.object({ id: z.string().min(3) }),
    resumen: resumenFactura,
    resumenCon: async (ctx, e) => {
      const f = await uno<{ total: number; nombre: string }>(ctx.db, "SELECT f.total, c.nombre FROM facturas f JOIN contactos c ON c.id = f.contacto_id WHERE f.id = ?", e.id);
      return f ? `Emitir la factura de ${f.nombre} por ${formatoDinero(f.total)}` : resumenFactura(e);
    },
    ejecutar: async (ctx, e, emp) => {
      const f = await publicarFactura(ctx, emp, e.id);
      await (await import("./fe")).emitirSiAutomatico(ctx, emp, f.id);
      return facturaCompleta(ctx.db, (await verFactura(ctx.db, f.id))!);
    },
  }),
  accion({
    id: "facturas.publicar_lote",
    modulo: "facturacion",
    titulo: "Emitir (publicar) varias facturas",
    descripcion: "Publica de una vez varios borradores (p. ej. las igualas del mes). Cada una recibe su número en orden. Sensible: por MCP queda por confirmar.",
    roles: PUBLICAN,
    escribe: true,
    sensible: true,
    entrada: z.object({ ids: z.array(z.string().min(3)).min(1).max(200) }),
    resumen: (e) => `Emitir ${e.ids.length} factura${e.ids.length === 1 ? "" : "s"} en borrador`,
    ejecutar: async (ctx, e, emp) => {
      const hechas: { id: string; numero: string | null; total: number }[] = [];
      const fallidas: { id: string; motivo: string }[] = [];
      for (const fid of e.ids) {
        try {
          const f = await publicarFactura({ ...ctx, ahora: Date.now() }, emp, fid);
          await (await import("./fe")).emitirSiAutomatico({ ...ctx, ahora: Date.now() }, emp, f.id);
          hechas.push({ id: f.id, numero: f.numero, total: f.total });
        } catch (err) {
          fallidas.push({ id: fid, motivo: err instanceof Error ? err.message : String(err) });
        }
      }
      return { publicadas: hechas, fallidas };
    },
  }),
  accion({
    id: "facturas.anular",
    modulo: "facturacion",
    titulo: "Anular factura",
    descripcion: "Anula una factura publicada SIN cobros validados ni notas de crédito, dentro del periodo abierto. Queda con su número y el motivo; nada se borra. Si ya se cobró o tiene CUFE, se corrige con nota de crédito. Sensible.",
    roles: ["caja", "gerencia", "administrador", "agente"],
    escribe: true,
    sensible: true,
    entrada: z.object({ id: z.string().min(3), motivo: z.string().trim().min(5).max(300).describe("Por qué se anula (queda en la bitácora).") }),
    resumen: (e) => `Anular la factura ${e.id}: ${e.motivo}`,
    ejecutar: async (ctx, e, emp) => {
      const f = await exigirFactura(ctx, e.id);
      if (f.estado !== "publicada") throw new ErrorUsuario(f.estado === "borrador" ? "Un borrador se descarta, no se anula." : `Esa factura ya está ${f.estado}.`, "conflicto");
      if (f.tipo !== "factura") throw new ErrorUsuario("Una nota de crédito no se anula: emita una factura nueva.", "bloqueado");
      if (f.pagado > 0) throw new ErrorUsuario("Esa factura ya tiene pagos confirmados: corríjala con una nota de crédito.", "bloqueado");
      if (f.acreditado > 0) throw new ErrorUsuario("Esa factura ya tiene notas de crédito: corríjala con otra nota de crédito.", "bloqueado");
      if (f.cufe && f.fe_estado === "autorizada") throw new ErrorUsuario("Esa factura ya está autorizada por la DGI (tiene CUFE): se corrige con nota de crédito.", "bloqueado");
      exigirPeriodoAbierto(emp, f.fecha);
      const pendientes = await todos<{ id: string }>(ctx.db, "SELECT id FROM cobros WHERE factura_id = ? AND estado = 'propuesto'", f.id);
      const devolucion = !f.origen_tipo ? await sentenciasDevolucion(ctx, { tipo: "factura", id: f.id, numero: f.numero }, hoyPanama(ctx.ahora), `anulada: ${e.motivo}`) : [];
      await ctx.db.batch([
        ...devolucion,
        ctx.db
          .prepare("UPDATE facturas SET estado = 'anulada', motivo = ?, anulada_por = ?, anulada_en = ?, actualizada_en = ? WHERE id = ? AND estado = 'publicada' AND pagado = 0 AND acreditado = 0")
          .bind(e.motivo, ctx.usuario.id, ctx.ahora, ctx.ahora, f.id),
        ...pendientes.map((p) => ctx.db.prepare("UPDATE cobros SET estado = 'rechazado', motivo = 'La factura se anuló', actualizado_en = ? WHERE id = ? AND estado = 'propuesto'").bind(ctx.ahora, p.id)),
        ...pendientes.map((p) => sentenciaAtender(ctx, "cobro", p.id)),
        ...(f.origen_tipo === "venta" && f.origen_id
          ? [ctx.db.prepare("UPDATE ventas SET estado = 'confirmada', factura_id = NULL, actualizada_en = ? WHERE id = ? AND factura_id = ?").bind(ctx.ahora, f.origen_id, f.id)]
          : []),
        sentenciaBitacora(ctx, { entidad: "factura", entidadId: f.id, accion: "anulada", antes: { estado: "publicada", numero: f.numero, total: f.total }, despues: { estado: "anulada" }, motivo: e.motivo }),
      ]);
      const hecha = await exigirFactura(ctx, f.id);
      if (hecha.estado !== "anulada") throw new ErrorUsuario("No se pudo anular: la factura cambió al mismo tiempo. Ábrala de nuevo.", "conflicto");
      if (hecha.cufe) await (await import("./fe")).anularFe(ctx, emp, f.id, e.motivo);
      return facturaCompleta(ctx.db, (await verFactura(ctx.db, f.id))!);
    },
  }),
  accion({
    id: "facturas.nota_credito",
    modulo: "facturacion",
    titulo: "Emitir nota de crédito",
    descripcion:
      "Corrige una factura publicada con una nota de crédito (NC-000001), que se publica de una vez y baja su saldo. Sin líneas, devuelve la factura completa; con líneas, solo esas (precios SIN ITBMS). No puede pasar de lo que queda sin acreditar. Sensible.",
    roles: ["caja", "gerencia", "administrador", "agente"],
    escribe: true,
    sinRepetir: 60,
    sensible: true,
    entrada: z.object({
      factura_id: z.string().min(3),
      motivo: z.string().trim().min(5).max(300),
      lineas: z.array(LINEA_ENTRADA).min(1).max(200).optional().describe("Lo que se acredita. Sin líneas: la factura entera."),
    }),
    resumen: (e) => `Nota de crédito a ${e.factura_id}${e.lineas ? " (parcial)" : " (total)"}: ${e.motivo}`,
    ejecutar: async (ctx, e, emp) => {
      const f = await exigirFactura(ctx, e.factura_id);
      if (f.estado !== "publicada" || f.tipo !== "factura") throw new ErrorUsuario("Solo se acredita una factura emitida.", "bloqueado");
      const fecha = hoyPanama(ctx.ahora);
      exigirPeriodoAbierto(emp, fecha);
      const nid = id("fac");
      // Sin líneas se copian las de la factura tal cual (ya en milésimas, centavos y bp).
      const lineas = e.lineas
        ? await resolverLineas(ctx.db, nid, e.lineas)
        : (await leerLineas(ctx.db, f.id)).map((l, i) => ({ ...l, id: id("lin"), documento_id: nid, orden: i }));
      const t = totalesDe(lineas);
      if (t.total <= 0) throw new ErrorUsuario("La nota de crédito no puede ser de cero.");
      const disponible = f.total - f.acreditado;
      if (t.total > disponible) throw new ErrorUsuario(`La nota de crédito (${formatoDinero(t.total)}) pasa de lo que queda por acreditar en esa factura (${formatoDinero(disponible)}).`);
      const c = await exigirCliente(ctx, f.contacto_id);
      await ctx.db.batch([
        ctx.db
          .prepare(
            `INSERT INTO facturas (id, tipo, estado, contacto_id, fecha, vence, subtotal, descuento, itbms, total, factura_origen_id, nota, motivo, creada_por, creada_en, actualizada_en)
             VALUES (?, 'nota_credito', 'borrador', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(nid, f.contacto_id, fecha, fecha, t.subtotal, t.descuento, t.itbms, t.total, f.id, `Corrige la factura ${f.numero}`, e.motivo, ctx.usuario.id, ctx.ahora, ctx.ahora),
        ...sentenciasLineas(ctx.db, lineas),
        ...sentenciasPublicar(ctx, nid, "nota_credito", receptorDe(c)),
        ctx.db.prepare("UPDATE facturas SET acreditado = acreditado + ?, actualizada_en = ? WHERE id = ? AND acreditado + ? <= total").bind(t.total, ctx.ahora, f.id, t.total),
        sentenciaBitacora(ctx, { entidad: "factura", entidadId: nid, accion: "nota_credito", despues: { corrige: f.numero, total: t.total }, motivo: e.motivo }),
        sentenciaBitacora(ctx, { entidad: "factura", entidadId: f.id, accion: "acreditada", antes: { acreditado: f.acreditado }, despues: { acreditado: f.acreditado + t.total }, motivo: e.motivo }),
      ]);
      await (await import("./fe")).emitirSiAutomatico(ctx, emp, nid);
      return facturaCompleta(ctx.db, (await verFactura(ctx.db, nid))!);
    },
  }),
  accion({
    id: "facturas.por_cobrar",
    modulo: "facturacion",
    titulo: "Cuentas por cobrar",
    descripcion: "Lo que cada cliente debe: saldo pendiente, vencido y la factura más vieja sin pagar.",
    roles: VEN,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) => {
      const hoy = hoyPanama(ctx.ahora);
      const filas = await todos<{ contacto_id: string; cliente: string; facturas: number; saldo: number; vencido: number; mas_vieja: string }>(
        ctx.db,
        `SELECT f.contacto_id, c.nombre AS cliente, COUNT(*) AS facturas,
                SUM(f.total - f.pagado - f.acreditado) AS saldo,
                SUM(CASE WHEN f.vence < ? THEN f.total - f.pagado - f.acreditado ELSE 0 END) AS vencido,
                MIN(f.fecha) AS mas_vieja
         FROM facturas f JOIN contactos c ON c.id = f.contacto_id
         WHERE f.estado = 'publicada' AND f.tipo = 'factura' AND f.total - f.pagado - f.acreditado > 0
         GROUP BY f.contacto_id ORDER BY saldo DESC`,
        hoy,
      );
      const total = filas.reduce((s, f) => s + f.saldo, 0);
      const vencido = filas.reduce((s, f) => s + f.vencido, 0);
      return { total, total_texto: formatoDinero(total), vencido, vencido_texto: formatoDinero(vencido), clientes: filas.map((f) => ({ ...f, saldo_texto: formatoDinero(f.saldo) })) };
    },
  }),
];

// ── Cobros ─────────────────────────────────────────────────────────────────
async function exigirCobro(ctx: Ctx, cid: string): Promise<Cobro> {
  const c = await uno<Cobro>(ctx.db, "SELECT * FROM cobros WHERE id = ?", cid);
  if (!c) throw new ErrorUsuario("No encontré ese cobro.", "no_encontrado");
  return c;
}

function recalcularPagado(ctx: Ctx, fid: string): D1PreparedStatement {
  return ctx.db
    .prepare("UPDATE facturas SET pagado = (SELECT COALESCE(SUM(monto), 0) FROM cobros WHERE factura_id = ? AND estado = 'validado'), actualizada_en = ? WHERE id = ?")
    .bind(fid, ctx.ahora, fid);
}

/** El cobro cabe en lo que se debe EN ESE INSTANTE: dos cobros a la vez no pasan del saldo. */
const CABE = "EXISTS (SELECT 1 FROM facturas f WHERE f.id = cobros.factura_id AND f.estado = 'publicada' AND cobros.monto <= f.total - f.pagado - f.acreditado)";

function sentenciasValidar(ctx: Ctx, cobroId: string): D1PreparedStatement[] {
  return [
    ctx.db
      .prepare(`UPDATE secuencias SET siguiente = siguiente + 1 WHERE serie = 'cobro' AND EXISTS (SELECT 1 FROM cobros WHERE id = ? AND estado = 'propuesto' AND ${CABE})`)
      .bind(cobroId),
    ctx.db
      .prepare(
        `UPDATE cobros SET
           numero = (SELECT prefijo || printf('%0' || relleno || 'd', siguiente - 1) FROM secuencias WHERE serie = 'cobro'),
           estado = 'validado', validado_por = ?, quien_valido = ?, validado_en = ?, actualizado_en = ?
         WHERE id = ? AND estado = 'propuesto' AND ${CABE}`,
      )
      .bind(ctx.usuario.id, ctx.usuario.nombre, ctx.ahora, ctx.ahora, cobroId),
  ];
}

async function validarCobro(ctx: Ctx, emp: Empresa, cobroId: string) {
  if (!VALIDAN.includes(ctx.usuario.rol)) throw new ErrorUsuario("Un pago lo confirma Caja, Gerencia o Administración.", "prohibido");
  const c = await exigirCobro(ctx, cobroId);
  if (c.estado !== "propuesto") throw new ErrorUsuario(`Ese cobro ya está ${c.estado}.`, "conflicto");
  const f = await exigirFactura(ctx, c.factura_id);
  if (f.estado !== "publicada") throw new ErrorUsuario("La factura de ese cobro ya no está emitida.", "conflicto");
  if (c.monto > saldoDe(f)) throw new ErrorUsuario(`El cobro (${formatoDinero(c.monto)}) pasa del saldo de la factura (${formatoDinero(saldoDe(f))}).`);
  exigirPeriodoAbierto(emp, c.fecha);
  const r = await ctx.db.batch([
    ...sentenciasValidar(ctx, c.id),
    sentenciaBitacoraSiCambio(ctx, { entidad: "cobro", entidadId: c.id, accion: "validado", despues: { factura: f.numero, monto: c.monto, metodo: c.metodo, referencia: c.referencia } }),
    recalcularPagado(ctx, f.id),
    sentenciaAtender(ctx, "cobro", c.id),
  ]);
  if (!r[1]?.meta.changes) throw new ErrorUsuario("Otra persona decidió ese cobro al mismo tiempo.", "conflicto");
  const hecho = await exigirCobro(ctx, c.id);
  return hecho;
}

export const FILTRO_COBROS = z.object({
  estado: z.enum(["propuesto", "validado", "rechazado", "anulado"]).optional().describe("propuesto = espera que una persona lo valide."),
  factura_id: z.string().optional(),
  pagina: z.number().int().min(1).optional(),
});

export const accionesCobros = [
  accion({
    id: "cobros.buscar",
    modulo: "facturacion",
    titulo: "Buscar cobros",
    descripcion: "Lista cobros por estado (propuesto, validado, rechazado, anulado) o por factura.",
    roles: VEN,
    escribe: false,
    entrada: FILTRO_COBROS,
    ejecutar: async (ctx, e) => {
      const cond: string[] = [];
      const p: unknown[] = [];
      if (e.estado) { cond.push("k.estado = ?"); p.push(e.estado); }
      if (e.factura_id) { cond.push("k.factura_id = ?"); p.push(e.factura_id); }
      const where = cond.length ? `WHERE ${cond.join(" AND ")}` : "";
      const pagina = e.pagina ?? 1;
      const filas = await todos<Cobro & { cliente: string; factura_numero: string | null }>(
        ctx.db,
        `SELECT k.*, c.nombre AS cliente, f.numero AS factura_numero FROM cobros k
         JOIN contactos c ON c.id = k.contacto_id JOIN facturas f ON f.id = k.factura_id
         ${where} ORDER BY k.creado_en DESC LIMIT 50 OFFSET ?`,
        ...p,
        (pagina - 1) * 50,
      );
      return { pagina, filas: filas.map((k) => ({ ...k, monto_texto: formatoDinero(k.monto) })) };
    },
  }),
  accion({
    id: "cobros.registrar",
    modulo: "facturacion",
    titulo: "Registrar un cobro",
    descripcion:
      "Registra que el cliente pagó una factura. Lo que registra el vendedor, el bot o el agente queda PROPUESTO y le llega a Caja/Gerencia para validarlo (regla 6); si lo registra Caja, Gerencia o Administración desde el panel, queda validado de una vez. La misma referencia de transferencia no se acepta dos veces.",
    roles: CREAN,
    escribe: true,
    sinRepetir: 60,
    entrada: z.object({
      factura_id: z.string().min(3),
      monto: z.union([z.number(), z.string()]).describe("En dólares (p. ej. 535 o 535.00)."),
      metodo: z.enum(METODOS),
      referencia: z.string().trim().max(80).optional().describe("Número de la transferencia, Yappy o cheque."),
      fecha: FECHA.optional().describe("Cuándo pagó. Por defecto, hoy."),
      archivo_id: z.string().optional().describe("La foto o el PDF del comprobante (de archivos_subir, o el archivo_id de un mensaje de conversaciones_ver)."),
      solo_proponer: z.boolean().optional().describe("Caja/Gerencia: true para dejarlo propuesto en vez de validarlo ya."),
    }),
    ejecutar: async (ctx, e, emp) => {
      const monto = aCentavos(e.monto);
      if (monto === null || monto <= 0) throw new ErrorUsuario("Escriba el monto como 535 o 535.00.");
      const f = await exigirFactura(ctx, e.factura_id);
      if (f.estado !== "publicada" || f.tipo !== "factura") throw new ErrorUsuario("Solo se cobra una factura emitida.", "bloqueado");
      const saldo = saldoDe(f);
      if (saldo <= 0) throw new ErrorUsuario(`La factura ${f.numero} ya está pagada.`, "conflicto");
      if (monto > saldo) throw new ErrorUsuario(`El cobro (${formatoDinero(monto)}) pasa del saldo de la factura (${formatoDinero(saldo)}).`);
      const fecha = e.fecha ?? hoyPanama(ctx.ahora);
      exigirPeriodoAbierto(emp, fecha);
      if (e.archivo_id && !(await uno(ctx.db, "SELECT id FROM archivos WHERE id = ?", e.archivo_id))) throw new ErrorUsuario("No encontré ese comprobante. Súbalo de nuevo.", "invalido");
      const kid = id("cob");
      const validarYa = ctx.canal === "panel" && VALIDAN.includes(ctx.usuario.rol) && !e.solo_proponer;
      const cliente = (await uno<{ nombre: string }>(ctx.db, "SELECT nombre FROM contactos WHERE id = ?", f.contacto_id))?.nombre ?? "";
      const hecho = await ctx.db.batch([
        ctx.db
          .prepare(
            `INSERT INTO cobros (id, factura_id, contacto_id, monto, metodo, referencia, fecha, archivo_id, estado, propuesto_por, quien_propuso, canal, creado_en, actualizado_en)
             SELECT ?, id, ?, ?, ?, ?, ?, ?, 'propuesto', ?, ?, ?, ?, ? FROM facturas WHERE id = ? AND estado = 'publicada' AND total - pagado - acreditado >= ?`,
          )
          .bind(kid, f.contacto_id, monto, e.metodo, e.referencia ?? "", fecha, e.archivo_id ?? null, ctx.usuario.id, ctx.usuario.nombre, ctx.canal, ctx.ahora, ctx.ahora, f.id, monto),
        sentenciaBitacoraSiCambio(ctx, { entidad: "cobro", entidadId: kid, accion: "propuesto", despues: { factura: f.numero, monto, metodo: e.metodo, referencia: e.referencia ?? "" } }),
        ...(validarYa
          ? [
              ...sentenciasValidar(ctx, kid),
              sentenciaBitacoraSiCambio(ctx, { entidad: "cobro", entidadId: kid, accion: "validado", despues: { factura: f.numero, monto } }),
              recalcularPagado(ctx, f.id),
            ]
          : [
              sentenciaAviso(ctx, {
                para: VALIDAN,
                tipo: "cobro_por_validar",
                texto: `${ctx.usuario.nombre} registró un cobro de ${formatoDinero(monto)} (${NOMBRE_METODO[e.metodo]}${e.referencia ? ` ${e.referencia}` : ""}) de ${cliente} a la factura ${f.numero}. Falta validarlo.`,
                enlace: "/cobros?estado=propuesto",
                entidad: "cobro",
                entidadId: kid,
              }),
            ]),
      ]);
      if (!hecho[0]?.meta.changes) await sentenciaAtender(ctx, "cobro", kid).run();
      if (!hecho[0]?.meta.changes) throw new ErrorUsuario("Esa factura se acaba de cobrar: el saldo ya no alcanza para este cobro.", "conflicto");
      const k = await exigirCobro(ctx, kid);
      return { ...k, monto_texto: formatoDinero(k.monto), mensaje: k.estado === "validado" ? `Pago confirmado (${k.numero}).` : "Pago anotado. Falta que Caja o Gerencia lo confirme." };
    },
  }),
  accion({
    id: "cobros.validar",
    modulo: "facturacion",
    titulo: "Confirmar (validar) un pago",
    descripcion: "Una persona de Caja, Gerencia o Administración confirma que el dinero llegó. Recibe su número de recibo (REC-000001) y baja el saldo de la factura. Solo desde el panel (o Telegram): ni MCP ni el agente validan cobros.",
    roles: VALIDAN,
    escribe: true,
    soloPanel: true,
    entrada: z.object({ id: z.string().min(3) }),
    ejecutar: async (ctx, e, emp) => {
      const k = await validarCobro(ctx, emp, e.id);
      return { ...k, monto_texto: formatoDinero(k.monto) };
    },
  }),
  accion({
    id: "cobros.validar_lote",
    modulo: "facturacion",
    titulo: "Confirmar (validar) varios pagos",
    descripcion: "Una persona de Caja, Gerencia o Administración confirma de una vez que el dinero de varios cobros llegó. Cada uno recibe su recibo. Solo desde el panel: ni MCP ni el agente validan cobros.",
    roles: VALIDAN,
    escribe: true,
    soloPanel: true,
    entrada: z.object({ ids: z.array(z.string().min(3)).min(1).max(100) }),
    ejecutar: async (ctx, e, emp) => {
      const validados: { id: string; numero: string | null; monto: number }[] = [];
      const fallidos: { id: string; motivo: string }[] = [];
      for (const cid of e.ids) {
        try {
          const k = await validarCobro({ ...ctx, ahora: Date.now() }, emp, cid);
          validados.push({ id: k.id, numero: k.numero, monto: k.monto });
        } catch (err) {
          fallidos.push({ id: cid, motivo: err instanceof Error ? err.message : String(err) });
        }
      }
      return { validados, fallidos };
    },
  }),
  accion({
    id: "cobros.rechazar",
    modulo: "facturacion",
    titulo: "Rechazar un cobro",
    descripcion: "El dinero no llegó o no corresponde: el cobro propuesto queda rechazado con el motivo. La factura sigue debiendo.",
    roles: VALIDAN,
    escribe: true,
    entrada: z.object({ id: z.string().min(3), motivo: z.string().trim().min(3).max(300) }),
    ejecutar: async (ctx, e) => {
      const k = await exigirCobro(ctx, e.id);
      if (k.estado !== "propuesto") throw new ErrorUsuario(`Ese cobro ya está ${k.estado}.`, "conflicto");
      await ctx.db.batch([
        ctx.db.prepare("UPDATE cobros SET estado = 'rechazado', motivo = ?, validado_por = ?, quien_valido = ?, validado_en = ?, actualizado_en = ? WHERE id = ? AND estado = 'propuesto'")
          .bind(e.motivo, ctx.usuario.id, ctx.usuario.nombre, ctx.ahora, ctx.ahora, k.id),
        sentenciaAtender(ctx, "cobro", k.id),
        sentenciaBitacora(ctx, { entidad: "cobro", entidadId: k.id, accion: "rechazado", motivo: e.motivo }),
      ]);
      return { id: k.id, estado: "rechazado" };
    },
  }),
  accion({
    id: "cobros.anular",
    modulo: "facturacion",
    titulo: "Anular un cobro validado",
    descripcion: "Deshace un cobro ya validado (p. ej. el cheque rebotó). Queda anulado con su número y el motivo; la factura vuelve a deber. Sensible.",
    roles: ["gerencia", "administrador", "agente"],
    escribe: true,
    sensible: true,
    entrada: z.object({ id: z.string().min(3), motivo: z.string().trim().min(5).max(300) }),
    resumen: (e) => `Anular el cobro ${e.id}: ${e.motivo}`,
    ejecutar: async (ctx, e, emp) => {
      const k = await exigirCobro(ctx, e.id);
      if (k.estado !== "validado") throw new ErrorUsuario("Solo se anula un pago confirmado. Uno por confirmar se rechaza.", "conflicto");
      exigirPeriodoAbierto(emp, k.fecha);
      await ctx.db.batch([
        ctx.db.prepare("UPDATE cobros SET estado = 'anulado', motivo = ?, actualizado_en = ? WHERE id = ? AND estado = 'validado'").bind(e.motivo, ctx.ahora, k.id),
        recalcularPagado(ctx, k.factura_id),
        sentenciaBitacora(ctx, { entidad: "cobro", entidadId: k.id, accion: "anulado", antes: { estado: "validado", monto: k.monto }, despues: { estado: "anulado" }, motivo: e.motivo }),
      ]);
      return { id: k.id, estado: "anulado" };
    },
  }),
];

/** Para Telegram más adelante: validar con la misma regla que el panel. */
export { validarCobro };
export const facturacionEncendida = (emp: Empresa) => moduloEncendido(emp, "facturacion");
