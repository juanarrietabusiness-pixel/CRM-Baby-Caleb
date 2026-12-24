import { z } from "zod";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import { hoyPanama, id as nuevoId, todos, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { formatoDinero, impuestoDe } from "../nucleo/dinero";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { NUMERO_TOMADO, subirContador } from "../nucleo/secuencias";
import { celularBonito, normalizarCelular } from "../nucleo/formatos";
import { FECHA, IMPUESTOS, calcularLinea, dineroEntrada, leerLineas, sentenciasLineas, totalesDe, type Impuesto, type Linea } from "../nucleo/lineas";
import type { Rol } from "../nucleo/roles";

export type EstadoEntrega = "pendiente" | "en_ruta" | "entregada" | "fallida" | "cancelada";
export const NOMBRE_ESTADO_ENTREGA: Record<EstadoEntrega, string> = { pendiente: "Por despachar", en_ruta: "En ruta", entregada: "Entregada", fallida: "No se pudo entregar", cancelada: "Cancelada" };

export interface Zona {
  id: string;
  nombre: string;
  tarifa: number;
  impuesto: Impuesto;
  dias: string;
  activa: number;
  orden: number;
}

export interface Entrega {
  id: string;
  numero: string;
  venta_id: string | null;
  contacto_id: string;
  zona_id: string | null;
  repartidor_id: string | null;
  direccion: string;
  referencia: string;
  celular: string | null;
  fecha: string;
  estado: EstadoEntrega;
  orden_ruta: number;
  cobrar: number;
  nota: string;
  motivo: string | null;
  entregada_en: number | null;
  creada_por: string | null;
  creada_en: number;
  actualizada_en: number;
}

const OPERAN: readonly Rol[] = ["vendedor", "caja", "gerencia", "administrador", "agente"];
const VEN: readonly Rol[] = ["vendedor", "caja", "contador", "gerencia", "administrador", "agente"];
const MANDAN: readonly Rol[] = ["gerencia", "administrador"];

export function zonaVista(z: Zona) {
  const itbms = impuestoDe(z.tarifa, z.impuesto);
  return { ...z, tarifa_texto: formatoDinero(z.tarifa), itbms, con_itbms: z.tarifa + itbms, con_itbms_texto: formatoDinero(z.tarifa + itbms) };
}

async function exigirZona(ctx: Pick<Ctx, "db">, zid: string): Promise<Zona> {
  const z = await uno<Zona>(ctx.db, "SELECT * FROM zonas_envio WHERE id = ? OR nombre = ?", zid, zid);
  if (!z) throw new ErrorUsuario("No encontré esa zona de envío.", "no_encontrado");
  if (!z.activa) throw new ErrorUsuario(`La zona ${z.nombre} está apagada.`, "bloqueado");
  return z;
}

async function exigirEntrega(ctx: Ctx, eid: string): Promise<Entrega> {
  const e = await uno<Entrega>(ctx.db, "SELECT * FROM entregas WHERE id = ? OR numero = ?", eid, eid);
  if (!e) throw new ErrorUsuario("No encontré esa entrega.", "no_encontrado");
  return e;
}

export async function entregaCompleta(db: D1Database, e: Entrega) {
  const [contacto, zona, repartidor, venta] = await Promise.all([
    uno<{ id: string; nombre: string; celular: string | null }>(db, "SELECT id, nombre, celular FROM contactos WHERE id = ?", e.contacto_id),
    e.zona_id ? uno<Zona>(db, "SELECT * FROM zonas_envio WHERE id = ?", e.zona_id) : null,
    e.repartidor_id ? uno<{ id: string; nombre: string; celular: string | null }>(db, "SELECT id, nombre, celular FROM repartidores WHERE id = ?", e.repartidor_id) : null,
    e.venta_id ? uno<{ id: string; numero: string; total: number; estado: string }>(db, "SELECT id, numero, total, estado FROM ventas WHERE id = ?", e.venta_id) : null,
  ]);
  return {
    ...e,
    estado_texto: NOMBRE_ESTADO_ENTREGA[e.estado],
    cobrar_texto: formatoDinero(e.cobrar),
    celular_texto: celularBonito(e.celular ?? contacto?.celular ?? null),
    contacto,
    zona: zona ? zonaVista(zona) : null,
    repartidor,
    venta: venta ? { ...venta, total_texto: formatoDinero(venta.total) } : null,
  };
}
export type EntregaCompleta = Awaited<ReturnType<typeof entregaCompleta>>;

/** Las sentencias para crear una entrega (las usa también el pedido web, en su misma transacción). */
export function sentenciasEntrega(
  ctx: Pick<Ctx, "db" | "usuario" | "ahora">,
  eid: string,
  d: { venta_id?: string | null; contacto_id: string; zona_id?: string | null; direccion: string; referencia?: string; celular?: string | null; fecha: string; cobrar?: number; nota?: string },
): D1PreparedStatement[] {
  return [
    subirContador(ctx.db, "entrega"),
    ctx.db
      .prepare(
        `INSERT INTO entregas (id, numero, venta_id, contacto_id, zona_id, direccion, referencia, celular, fecha, estado, cobrar, nota, creada_por, creada_en, actualizada_en)
         VALUES (?, ${NUMERO_TOMADO}, ?, ?, ?, ?, ?, ?, ?, 'pendiente', ?, ?, ?, ?, ?)`,
      )
      .bind(eid, "entrega", d.venta_id ?? null, d.contacto_id, d.zona_id ?? null, d.direccion.slice(0, 500), (d.referencia ?? "").slice(0, 500), d.celular ?? null, d.fecha, d.cobrar ?? 0, (d.nota ?? "").slice(0, 1000), ctx.usuario.id, ctx.ahora, ctx.ahora),
  ];
}

/** La línea «Envío · zona» de una venta. Sin artículo: entra como servicio. */
export function lineaEnvio(z: Zona, documentoId: string, orden: number): Linea {
  const c = calcularLinea(1000, z.tarifa, 0, z.impuesto);
  return { id: nuevoId("lin"), documento_id: documentoId, orden, articulo_id: null, descripcion: `Envío · ${z.nombre}`, cantidad: 1000, precio: z.tarifa, descuento_bp: 0, impuesto: z.impuesto, base: c.base, itbms: c.itbms, total: c.total };
}

/** El mensaje de la ruta para mandarle al repartidor por WhatsApp (no se manda solo: lo comparte una persona). */
export function textoRuta(fecha: string, repartidor: string | null, filas: EntregaCompleta[]): string {
  const partes = filas.map((e, i) =>
    [
      `${i + 1}. ${e.numero} · ${e.contacto?.nombre ?? ""}`,
      e.celular_texto ? `   Tel: ${e.celular_texto}` : "",
      `   ${e.direccion}${e.referencia ? ` (${e.referencia})` : ""}`,
      e.cobrar ? `   Cobrar: ${e.cobrar_texto}` : "",
      e.nota ? `   Nota: ${e.nota}` : "",
    ].filter(Boolean).join("\n"),
  );
  const cobrar = filas.reduce((s, e) => s + e.cobrar, 0);
  return [`Ruta del ${fecha}${repartidor ? ` · ${repartidor}` : ""} (${filas.length} entrega${filas.length === 1 ? "" : "s"})`, ...partes, cobrar ? `Total a cobrar: ${formatoDinero(cobrar)}` : ""].filter(Boolean).join("\n\n");
}

export const accionesEnvios = [
  accion({
    id: "envios.zonas",
    modulo: "envios",
    titulo: "Ver zonas de envío",
    descripcion: "Las zonas de envío con su tarifa (sin y con ITBMS) y el tiempo de entrega. Las tarifas las pone la empresa.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ todas: z.boolean().optional().describe("true incluye las apagadas.") }),
    ejecutar: async (ctx, e) => {
      const filas = await todos<Zona>(ctx.db, `SELECT * FROM zonas_envio ${e.todas ? "" : "WHERE activa = 1"} ORDER BY orden, nombre COLLATE NOCASE`);
      return { filas: filas.map(zonaVista) };
    },
  }),
  accion({
    id: "envios.guardar_zona",
    modulo: "envios",
    titulo: "Crear o cambiar una zona de envío",
    descripcion: "Crea una zona (sin id) o cambia su nombre, tarifa SIN ITBMS (en dólares), impuesto, tiempo de entrega («mismo día», «24 a 48 h») o la apaga.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({
      id: z.string().optional(),
      nombre: z.string().trim().min(2).max(80).optional(),
      tarifa: dineroEntrada.optional(),
      impuesto: z.enum(IMPUESTOS).optional(),
      dias: z.string().trim().max(60).optional(),
      activa: z.boolean().optional(),
      orden: z.number().int().min(0).max(999).optional(),
    }),
    ejecutar: async (ctx, e) => {
      if (!e.id) {
        if (!e.nombre || e.tarifa === undefined) throw new ErrorUsuario("Escriba el nombre de la zona y su tarifa.");
        const zid = nuevoId("zon");
        await ctx.db.batch([
          ctx.db
            .prepare("INSERT INTO zonas_envio (id, nombre, tarifa, impuesto, dias, activa, orden, creada_en, actualizada_en) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)")
            .bind(zid, e.nombre, e.tarifa, e.impuesto ?? "itbms7", e.dias ?? "", e.orden ?? 0, ctx.ahora, ctx.ahora),
          sentenciaBitacora(ctx, { entidad: "zona_envio", entidadId: zid, accion: "creada", despues: { nombre: e.nombre, tarifa: e.tarifa } }),
        ]);
        return zonaVista((await uno<Zona>(ctx.db, "SELECT * FROM zonas_envio WHERE id = ?", zid))!);
      }
      const z0 = await uno<Zona>(ctx.db, "SELECT * FROM zonas_envio WHERE id = ?", e.id);
      if (!z0) throw new ErrorUsuario("No encontré esa zona.", "no_encontrado");
      const n = { nombre: e.nombre ?? z0.nombre, tarifa: e.tarifa ?? z0.tarifa, impuesto: e.impuesto ?? z0.impuesto, dias: e.dias ?? z0.dias, activa: e.activa === undefined ? z0.activa : e.activa ? 1 : 0, orden: e.orden ?? z0.orden };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE zonas_envio SET nombre = ?, tarifa = ?, impuesto = ?, dias = ?, activa = ?, orden = ?, actualizada_en = ? WHERE id = ?").bind(n.nombre, n.tarifa, n.impuesto, n.dias, n.activa, n.orden, ctx.ahora, z0.id),
        sentenciaBitacora(ctx, { entidad: "zona_envio", entidadId: z0.id, accion: "cambiada", antes: { nombre: z0.nombre, tarifa: z0.tarifa, activa: z0.activa }, despues: { nombre: n.nombre, tarifa: n.tarifa, activa: n.activa } }),
      ]);
      return zonaVista({ ...z0, ...n });
    },
  }),
  accion({
    id: "envios.cotizar",
    modulo: "envios",
    titulo: "Cuánto cuesta el envío",
    descripcion: "La calculadora: cuánto cuesta mandar a una zona (por id o nombre), sin y con ITBMS, y en cuánto llega. Si no se da zona, lista todas.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ zona: z.string().trim().max(80).optional().describe("Id (zon_…) o nombre de la zona.") }),
    ejecutar: async (ctx, e) => {
      if (e.zona) {
        const z1 = await uno<Zona>(ctx.db, "SELECT * FROM zonas_envio WHERE activa = 1 AND (id = ? OR nombre = ? OR nombre LIKE ?) ORDER BY orden LIMIT 1", e.zona, e.zona, `%${e.zona.replace(/[%_]/g, "")}%`);
        if (!z1) throw new ErrorUsuario(`No hay una zona de envío que se llame «${e.zona}». Vea las zonas con envios.zonas.`, "no_encontrado");
        return { zona: zonaVista(z1) };
      }
      return { zonas: (await todos<Zona>(ctx.db, "SELECT * FROM zonas_envio WHERE activa = 1 ORDER BY orden, nombre COLLATE NOCASE")).map(zonaVista) };
    },
  }),
  accion({
    id: "envios.repartidores",
    modulo: "envios",
    titulo: "Ver repartidores",
    descripcion: "Las personas que entregan (motorizados), con sus entregas pendientes de hoy.",
    roles: VEN,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) => {
      const hoy = hoyPanama(ctx.ahora);
      const filas = await todos<{ id: string; nombre: string; celular: string | null; activo: number; hoy: number }>(
        ctx.db,
        "SELECT r.*, (SELECT COUNT(*) FROM entregas e WHERE e.repartidor_id = r.id AND e.fecha = ? AND e.estado IN ('pendiente', 'en_ruta')) AS hoy FROM repartidores r ORDER BY r.activo DESC, r.nombre COLLATE NOCASE",
        hoy,
      );
      return { filas: filas.map((r) => ({ ...r, celular_texto: celularBonito(r.celular) })) };
    },
  }),
  accion({
    id: "envios.guardar_repartidor",
    modulo: "envios",
    titulo: "Crear o cambiar un repartidor",
    descripcion: "Crea un repartidor (sin id) o cambia su nombre, celular, o lo desactiva.",
    roles: ["caja", "gerencia", "administrador"],
    escribe: true,
    entrada: z.object({ id: z.string().optional(), nombre: z.string().trim().min(2).max(80).optional(), celular: z.string().trim().max(30).optional().nullable(), activo: z.boolean().optional() }),
    ejecutar: async (ctx, e) => {
      const cel = e.celular === undefined ? undefined : e.celular ? normalizarCelular(e.celular) : null;
      if (e.celular && !cel) throw new ErrorUsuario("Ese celular no parece un número.");
      if (!e.id) {
        if (!e.nombre) throw new ErrorUsuario("Escriba el nombre del repartidor.");
        const rid = nuevoId("rep");
        await ctx.db.batch([
          ctx.db.prepare("INSERT INTO repartidores (id, nombre, celular, activo, creado_en, actualizado_en) VALUES (?, ?, ?, 1, ?, ?)").bind(rid, e.nombre, cel ?? null, ctx.ahora, ctx.ahora),
          sentenciaBitacora(ctx, { entidad: "repartidor", entidadId: rid, accion: "creado", despues: { nombre: e.nombre } }),
        ]);
        return { id: rid, nombre: e.nombre, celular: cel ?? null };
      }
      const r = await uno<{ id: string; nombre: string; celular: string | null; activo: number }>(ctx.db, "SELECT * FROM repartidores WHERE id = ?", e.id);
      if (!r) throw new ErrorUsuario("No encontré ese repartidor.", "no_encontrado");
      const n = { nombre: e.nombre ?? r.nombre, celular: cel === undefined ? r.celular : cel, activo: e.activo === undefined ? r.activo : e.activo ? 1 : 0 };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE repartidores SET nombre = ?, celular = ?, activo = ?, actualizado_en = ? WHERE id = ?").bind(n.nombre, n.celular, n.activo, ctx.ahora, r.id),
        sentenciaBitacora(ctx, { entidad: "repartidor", entidadId: r.id, accion: "cambiado", antes: { nombre: r.nombre, activo: r.activo }, despues: { nombre: n.nombre, activo: n.activo } }),
      ]);
      return { id: r.id, ...n };
    },
  }),
  accion({
    id: "envios.buscar",
    modulo: "envios",
    titulo: "Buscar entregas",
    descripcion: "Las entregas por estado (pendiente, en_ruta, entregada, fallida, cancelada o abiertas), fecha (AAAA-MM-DD), repartidor o texto (número, cliente, dirección).",
    roles: VEN,
    escribe: false,
    entrada: z.object({ estado: z.enum(["pendiente", "en_ruta", "entregada", "fallida", "cancelada", "abiertas"]).optional(), fecha: FECHA.optional(), repartidor_id: z.string().optional(), texto: z.string().trim().max(100).optional(), pagina: z.number().int().min(1).optional() }),
    ejecutar: async (ctx, e) => {
      const cond: string[] = [];
      const p: unknown[] = [];
      if (e.estado === "abiertas") cond.push("e.estado IN ('pendiente', 'en_ruta', 'fallida')");
      else if (e.estado) { cond.push("e.estado = ?"); p.push(e.estado); }
      if (e.fecha) { cond.push("e.fecha = ?"); p.push(e.fecha); }
      if (e.repartidor_id) { cond.push("e.repartidor_id = ?"); p.push(e.repartidor_id); }
      if (e.texto) {
        const t = `%${e.texto.replace(/[%_]/g, "")}%`;
        cond.push("(e.numero LIKE ? OR c.nombre LIKE ? OR e.direccion LIKE ?)");
        p.push(t, t, t);
      }
      const where = cond.length ? `WHERE ${cond.join(" AND ")}` : "";
      const pagina = e.pagina ?? 1;
      const total = (await uno<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM entregas e JOIN contactos c ON c.id = e.contacto_id ${where}`, ...p))?.n ?? 0;
      const filas = await todos<Entrega & { cliente: string; zona: string | null; repartidor: string | null }>(
        ctx.db,
        `SELECT e.*, c.nombre AS cliente, z.nombre AS zona, r.nombre AS repartidor FROM entregas e
         JOIN contactos c ON c.id = e.contacto_id LEFT JOIN zonas_envio z ON z.id = e.zona_id LEFT JOIN repartidores r ON r.id = e.repartidor_id
         ${where} ORDER BY e.fecha DESC, e.orden_ruta, e.creada_en DESC LIMIT 50 OFFSET ?`,
        ...p,
        (pagina - 1) * 50,
      );
      return { total, pagina, filas: filas.map((x) => ({ ...x, estado_texto: NOMBRE_ESTADO_ENTREGA[x.estado], cobrar_texto: formatoDinero(x.cobrar) })) };
    },
  }),
  accion({
    id: "envios.ver",
    modulo: "envios",
    titulo: "Ver una entrega",
    descripcion: "Una entrega con su cliente, dirección, zona, repartidor, lo que hay que cobrar y la venta de la que sale.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ id: z.string().min(3) }),
    ejecutar: async (ctx, e) => entregaCompleta(ctx.db, await exigirEntrega(ctx, e.id)),
  }),
  accion({
    id: "envios.crear",
    modulo: "envios",
    titulo: "Crear una entrega",
    descripcion:
      "Crea una entrega (EN-00001) para una venta (venta_id) o para un contacto. Dirección obligatoria; zona, fecha (por defecto hoy), celular de quien recibe y lo que se cobra al entregar (si el cliente paga contra entrega). Una venta tiene una sola entrega activa.",
    roles: OPERAN,
    escribe: true,
    sinRepetir: 20,
    entrada: z.object({
      venta_id: z.string().min(3).optional(),
      contacto_id: z.string().min(3).optional(),
      zona_id: z.string().optional().nullable(),
      direccion: z.string().trim().min(5).max(500),
      referencia: z.string().trim().max(500).optional(),
      celular: z.string().trim().max(30).optional(),
      fecha: FECHA.optional(),
      cobrar: dineroEntrada.optional().describe("Lo que cobra el repartidor al entregar, en dólares. 0 si ya está pagado."),
      nota: z.string().trim().max(1000).optional(),
    }),
    ejecutar: async (ctx, e) => {
      let contacto = e.contacto_id;
      if (e.venta_id) {
        const v = await uno<{ id: string; contacto_id: string; estado: string }>(ctx.db, "SELECT id, contacto_id, estado FROM ventas WHERE id = ? OR numero = ?", e.venta_id, e.venta_id);
        if (!v) throw new ErrorUsuario("No encontré esa venta.", "no_encontrado");
        if (v.estado === "cancelada") throw new ErrorUsuario("Esa venta está cancelada.", "conflicto");
        const ya = await uno<{ numero: string }>(ctx.db, "SELECT numero FROM entregas WHERE venta_id = ? AND estado <> 'cancelada'", v.id);
        if (ya) throw new ErrorUsuario(`Esa venta ya tiene la entrega ${ya.numero}.`, "conflicto");
        contacto = v.contacto_id;
        e.venta_id = v.id;
      }
      if (!contacto) throw new ErrorUsuario("Diga para qué venta o para qué contacto es la entrega.");
      if (!(await uno(ctx.db, "SELECT id FROM contactos WHERE id = ?", contacto))) throw new ErrorUsuario("No encontré ese contacto.", "no_encontrado");
      const zona = e.zona_id ? await exigirZona(ctx, e.zona_id) : null;
      const cel = e.celular ? normalizarCelular(e.celular) : null;
      if (e.celular && !cel) throw new ErrorUsuario("Ese celular no parece un número.");
      const eid = nuevoId("ent");
      await ctx.db.batch([
        ...sentenciasEntrega(ctx, eid, { venta_id: e.venta_id ?? null, contacto_id: contacto, zona_id: zona?.id ?? null, direccion: e.direccion, referencia: e.referencia ?? "", celular: cel, fecha: e.fecha ?? hoyPanama(ctx.ahora), cobrar: e.cobrar ?? 0, nota: e.nota ?? "" }),
        sentenciaBitacora(ctx, { entidad: "entrega", entidadId: eid, accion: "creada", despues: { venta_id: e.venta_id ?? null, zona: zona?.nombre ?? null } }),
      ]);
      return entregaCompleta(ctx.db, await exigirEntrega(ctx, eid));
    },
  }),
  accion({
    id: "envios.asignar",
    modulo: "envios",
    titulo: "Asignar repartidor",
    descripcion: "Le da una entrega a un repartidor, para una fecha y en un lugar de la ruta (orden: 1 = la primera).",
    roles: ["caja", "gerencia", "administrador", "agente"],
    escribe: true,
    entrada: z.object({ id: z.string().min(3), repartidor_id: z.string().min(3).nullable(), fecha: FECHA.optional(), orden: z.number().int().min(0).max(999).optional() }),
    ejecutar: async (ctx, e) => {
      const en = await exigirEntrega(ctx, e.id);
      if (en.estado === "entregada" || en.estado === "cancelada") throw new ErrorUsuario(`Esa entrega ya está ${NOMBRE_ESTADO_ENTREGA[en.estado].toLowerCase()}.`, "conflicto");
      if (e.repartidor_id && !(await uno(ctx.db, "SELECT id FROM repartidores WHERE id = ? AND activo = 1", e.repartidor_id))) throw new ErrorUsuario("Ese repartidor no existe o está desactivado.", "no_encontrado");
      await ctx.db.batch([
        ctx.db.prepare("UPDATE entregas SET repartidor_id = ?, fecha = ?, orden_ruta = ?, actualizada_en = ? WHERE id = ?").bind(e.repartidor_id, e.fecha ?? en.fecha, e.orden ?? en.orden_ruta, ctx.ahora, en.id),
        sentenciaBitacora(ctx, { entidad: "entrega", entidadId: en.id, accion: "asignada", antes: { repartidor_id: en.repartidor_id, fecha: en.fecha }, despues: { repartidor_id: e.repartidor_id, fecha: e.fecha ?? en.fecha } }),
      ]);
      return entregaCompleta(ctx.db, await exigirEntrega(ctx, en.id));
    },
  }),
  accion({
    id: "envios.cambiar_estado",
    modulo: "envios",
    titulo: "Cambiar el estado de una entrega",
    descripcion: "Mueve una entrega: en_ruta (salió), entregada, fallida (no se pudo: con motivo, se puede reprogramar), pendiente (reprogramar una fallida) o cancelada (con motivo).",
    roles: OPERAN,
    escribe: true,
    entrada: z.object({ id: z.string().min(3), estado: z.enum(["pendiente", "en_ruta", "entregada", "fallida", "cancelada"]), motivo: z.string().trim().min(3).max(300).optional(), fecha: FECHA.optional().describe("Para reprogramar: la nueva fecha.") }),
    ejecutar: async (ctx, e) => {
      const en = await exigirEntrega(ctx, e.id);
      const permitido: Record<EstadoEntrega, EstadoEntrega[]> = {
        pendiente: ["fallida", "en_ruta"],
        en_ruta: ["pendiente"],
        entregada: ["pendiente", "en_ruta"],
        fallida: ["pendiente", "en_ruta"],
        cancelada: ["pendiente", "en_ruta", "fallida"],
      };
      if (!permitido[e.estado].includes(en.estado)) throw new ErrorUsuario(`Una entrega «${NOMBRE_ESTADO_ENTREGA[en.estado].toLowerCase()}» no pasa a «${NOMBRE_ESTADO_ENTREGA[e.estado].toLowerCase()}».`, "conflicto");
      if ((e.estado === "fallida" || e.estado === "cancelada") && !e.motivo) throw new ErrorUsuario("Escriba qué pasó.");
      await ctx.db.batch([
        ctx.db
          .prepare("UPDATE entregas SET estado = ?, motivo = ?, fecha = ?, entregada_en = ?, actualizada_en = ? WHERE id = ?")
          .bind(e.estado, e.motivo ?? en.motivo, e.fecha ?? en.fecha, e.estado === "entregada" ? ctx.ahora : null, ctx.ahora, en.id),
        sentenciaBitacora(ctx, { entidad: "entrega", entidadId: en.id, accion: e.estado, antes: { estado: en.estado }, despues: { estado: e.estado }, ...(e.motivo ? { motivo: e.motivo } : {}) }),
      ]);
      return entregaCompleta(ctx.db, await exigirEntrega(ctx, en.id));
    },
  }),
  accion({
    id: "envios.ruta",
    modulo: "envios",
    titulo: "Ruta del día",
    descripcion: "Las entregas de un día (por defecto hoy) de un repartidor o de todos, en orden, con lo que hay que cobrar y el texto listo para mandarle al repartidor por WhatsApp.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ fecha: FECHA.optional(), repartidor_id: z.string().optional() }),
    ejecutar: async (ctx, e) => {
      const fecha = e.fecha ?? hoyPanama(ctx.ahora);
      const ids = await todos<Entrega>(
        ctx.db,
        `SELECT * FROM entregas WHERE fecha = ? AND estado IN ('pendiente', 'en_ruta') ${e.repartidor_id ? "AND repartidor_id = ?" : ""} ORDER BY repartidor_id, orden_ruta, creada_en`,
        fecha,
        ...(e.repartidor_id ? [e.repartidor_id] : []),
      );
      const filas = await Promise.all(ids.map((x) => entregaCompleta(ctx.db, x)));
      const rep = e.repartidor_id ? await uno<{ nombre: string; celular: string | null }>(ctx.db, "SELECT nombre, celular FROM repartidores WHERE id = ?", e.repartidor_id) : null;
      const texto = textoRuta(fecha, rep?.nombre ?? null, filas);
      const cobrar = filas.reduce((s, x) => s + x.cobrar, 0);
      return {
        fecha,
        repartidor: rep?.nombre ?? null,
        filas,
        cobrar,
        cobrar_texto: formatoDinero(cobrar),
        texto,
        whatsapp: `https://wa.me/${rep?.celular ?? ""}?text=${encodeURIComponent(texto)}`,
      };
    },
  }),
  accion({
    id: "envios.cargar_en_venta",
    modulo: "envios",
    titulo: "Poner el envío en una cotización",
    descripcion: "Agrega a una cotización (aún no confirmada) la línea «Envío · zona» con la tarifa de la zona. Si ya tenía un envío, lo cambia.",
    roles: OPERAN,
    escribe: true,
    entrada: z.object({ venta_id: z.string().min(3), zona_id: z.string().min(2) }),
    ejecutar: async (ctx, e) => {
      const v = await uno<{ id: string; estado: string; vendedor_id: string | null; total: number }>(ctx.db, "SELECT id, estado, vendedor_id, total FROM ventas WHERE id = ? OR numero = ?", e.venta_id, e.venta_id);
      if (!v) throw new ErrorUsuario("No encontré esa venta.", "no_encontrado");
      if (ctx.usuario.rol === "vendedor" && v.vendedor_id && v.vendedor_id !== ctx.usuario.id) throw new ErrorUsuario("Esa venta es de otra persona.", "prohibido");
      if (v.estado !== "cotizacion" && v.estado !== "enviada") throw new ErrorUsuario("El envío se pone mientras es cotización.", "bloqueado");
      const zona = await exigirZona(ctx, e.zona_id);
      const otras = (await leerLineas(ctx.db, v.id)).filter((l) => !(l.articulo_id === null && l.descripcion.startsWith("Envío · ")));
      const lineas = [...otras.map((l, i) => ({ ...l, id: nuevoId("lin"), orden: i })), lineaEnvio(zona, v.id, otras.length)];
      const t = totalesDe(lineas);
      await ctx.db.batch([
        ctx.db.prepare("DELETE FROM lineas WHERE documento_id = ?").bind(v.id),
        ...sentenciasLineas(ctx.db, lineas),
        ctx.db.prepare("UPDATE ventas SET subtotal = ?, descuento = ?, itbms = ?, total = ?, actualizada_en = ? WHERE id = ?").bind(t.subtotal, t.descuento, t.itbms, t.total, ctx.ahora, v.id),
        sentenciaBitacora(ctx, { entidad: "venta", entidadId: v.id, accion: "envio", antes: { total: v.total }, despues: { total: t.total, zona: zona.nombre } }),
      ]);
      return { venta_id: v.id, zona: zonaVista(zona), total: t.total, total_texto: formatoDinero(t.total) };
    },
  }),
];
