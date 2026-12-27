import { z } from "zod";
import { subirSoporte } from "../plataforma/alquiler";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import { moduloEncendido, type Empresa } from "../nucleo/empresa";
import { id as nuevoId, todos, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { sentenciaBitacora, diferencias } from "../nucleo/bitacora";
import { sentenciaAviso } from "../nucleo/avisos";
import { NUMERO_TOMADO, subirContador } from "../nucleo/secuencias";
import { MANDAN, type Rol } from "../nucleo/roles";

const LEEN: readonly Rol[] = ["vendedor", "caja", "gerencia", "administrador", "agente"];
const HACEN: readonly Rol[] = ["caja", "gerencia", "administrador", "agente"];

/**
 * El programa de socios. Cuántos puntos da cada dólar y cuánto vale un punto
 * lo decide la dueña: mientras no lo escriba, el programa está PENDIENTE y no
 * se reparte ni un punto (ninguna cifra a ojo).
 */
export interface AjustesSocios {
  /** Puntos por cada dólar cobrado (entero). null = PENDIENTE. */
  puntos_por_dolar: number | null;
  /** Lo que vale un punto al canjearlo, en centavos. null = PENDIENTE. */
  valor_punto: number | null;
  /** Puntos por cada dólar que gana quien refirió la venta. null = sin programa de vendedores. */
  referido_por_dolar: number | null;
  /** Si no es null, solo ganan puntos los contactos con esta etiqueta. */
  etiqueta: string | null;
}

export function ajustesSocios(e: Pick<Empresa, "ajustes">): AjustesSocios {
  const a = (e.ajustes.socios ?? {}) as Partial<AjustesSocios>;
  const ent = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null);
  return {
    puntos_por_dolar: ent(a.puntos_por_dolar),
    valor_punto: ent(a.valor_punto),
    referido_por_dolar: ent(a.referido_por_dolar),
    etiqueta: typeof a.etiqueta === "string" && a.etiqueta.trim() ? a.etiqueta.trim() : null,
  };
}

export function pendientesSocios(a: AjustesSocios): string[] {
  const p: string[] = [];
  if (a.puntos_por_dolar == null) p.push("Falta decir cuántos puntos da cada dólar cobrado.");
  if (a.valor_punto == null) p.push("Falta decir cuánto vale un punto al canjearlo.");
  return p;
}

export async function saldoPuntos(db: D1Database, contactoId: string): Promise<number> {
  return (await uno<{ s: number }>(db, "SELECT COALESCE(SUM(puntos), 0) AS s FROM puntos_movimientos WHERE contacto_id = ?", contactoId))?.s ?? 0;
}

/**
 * Reparte los puntos de las facturas ya cobradas del todo. Se puede correr
 * cuantas veces se quiera: el índice único (factura, tipo, contacto) impide
 * dar dos veces los puntos de la misma factura.
 */
export async function acreditarPuntos(ctx: Ctx, emp: Empresa): Promise<number> {
  if (!moduloEncendido(emp, "socios")) return 0;
  const a = ajustesSocios(emp);
  if (a.puntos_por_dolar == null && a.referido_por_dolar == null) return 0;
  const facturas = await todos<{ id: string; numero: string; contacto_id: string; neto: number; referido_por: string | null; etiquetado: number }>(
    ctx.db,
    `SELECT f.id, f.numero, f.contacto_id, (f.total - f.acreditado) AS neto, v.referido_por,
            ${a.etiqueta ? "EXISTS (SELECT 1 FROM contacto_etiquetas ce JOIN etiquetas t ON t.id = ce.etiqueta_id WHERE ce.contacto_id = f.contacto_id AND t.nombre = ?)" : "1"} AS etiquetado
       FROM facturas f
       LEFT JOIN ventas v ON f.origen_tipo = 'venta' AND v.id = f.origen_id
      WHERE f.tipo = 'factura' AND f.estado = 'publicada' AND f.total > 0 AND f.pagado + f.acreditado >= f.total
        AND (NOT EXISTS (SELECT 1 FROM puntos_movimientos p WHERE p.factura_id = f.id AND p.tipo = 'compra')
             OR (v.referido_por IS NOT NULL AND NOT EXISTS (SELECT 1 FROM puntos_movimientos p WHERE p.factura_id = f.id AND p.tipo = 'referido')))
      LIMIT 200`,
    ...(a.etiqueta ? [a.etiqueta] : []),
  );
  const sent: D1PreparedStatement[] = [];
  for (const f of facturas) {
    const dolares = Math.floor(Math.max(0, f.neto) / 100);
    if (a.puntos_por_dolar && f.etiquetado && dolares * a.puntos_por_dolar > 0) {
      sent.push(
        ctx.db
          .prepare("INSERT OR IGNORE INTO puntos_movimientos (id, contacto_id, puntos, tipo, factura_id, motivo, creado_por, creado_en) VALUES (?, ?, ?, 'compra', ?, ?, NULL, ?)")
          .bind(nuevoId("pts"), f.contacto_id, dolares * a.puntos_por_dolar, f.id, `Factura ${f.numero} cobrada`, ctx.ahora),
      );
    }
    if (a.referido_por_dolar && f.referido_por && f.referido_por !== f.contacto_id && dolares * a.referido_por_dolar > 0) {
      sent.push(
        ctx.db
          .prepare("INSERT OR IGNORE INTO puntos_movimientos (id, contacto_id, puntos, tipo, factura_id, motivo, creado_por, creado_en) VALUES (?, ?, ?, 'referido', ?, ?, NULL, ?)")
          .bind(nuevoId("pts"), f.referido_por, dolares * a.referido_por_dolar, f.id, `Refirió la factura ${f.numero}`, ctx.ahora),
      );
    }
  }
  for (let i = 0; i < sent.length; i += 90) await ctx.db.batch(sent.slice(i, i + 90));
  return sent.length;
}

const contactoDe = async (db: D1Database, cid: string) => {
  const c = await uno<{ id: string; nombre: string }>(db, "SELECT id, nombre FROM contactos WHERE id = ?", cid);
  if (!c) throw new ErrorUsuario("No encontré ese contacto.", "no_encontrado");
  return c;
};

export interface Ticket {
  id: string;
  numero: string;
  asunto: string;
  detalle: string;
  pantalla: string;
  estado: "abierto" | "respondido" | "cerrado";
  respuesta: string;
  quien: string;
  creado_en: number;
  actualizado_en: number;
}

export const accionesSocios = [
  accion({
    id: "socios.ajustes",
    modulo: "socios",
    titulo: "Ver el programa de puntos",
    descripcion: "Cuántos puntos da cada dólar cobrado, cuánto vale un punto, los puntos de quien refiere una venta y lo que falta decidir.",
    roles: LEEN,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (_ctx, _e, emp) => {
      const a = ajustesSocios(emp);
      return { ...a, pendientes: pendientesSocios(a) };
    },
  }),
  accion({
    id: "socios.guardar_ajustes",
    modulo: "socios",
    titulo: "Cambiar el programa de puntos",
    descripcion: "Fija los números del programa, que decide la dueña: puntos_por_dolar (entero), valor_punto en dólares (lo que vale un punto al canjear), referido_por_dolar (puntos para quien refiere; vacío = sin programa de vendedores) y etiqueta (solo ganan los contactos con esa etiqueta; vacío = todos los clientes).",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({
      puntos_por_dolar: z.coerce.number().int().min(0).max(1000).optional(),
      valor_punto: z.coerce.number().min(0).max(1000).optional(),
      referido_por_dolar: z.coerce.number().int().min(0).max(1000).optional(),
      etiqueta: z.string().trim().max(40).optional(),
    }),
    ejecutar: async (ctx, e, emp) => {
      const antes = ajustesSocios(emp);
      const nuevo: AjustesSocios = {
        puntos_por_dolar: e.puntos_por_dolar === undefined ? antes.puntos_por_dolar : e.puntos_por_dolar || null,
        valor_punto: e.valor_punto === undefined ? antes.valor_punto : Math.round(e.valor_punto * 100) || null,
        referido_por_dolar: e.referido_por_dolar === undefined ? antes.referido_por_dolar : e.referido_por_dolar || null,
        etiqueta: e.etiqueta === undefined ? antes.etiqueta : e.etiqueta || null,
      };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify({ ...emp.ajustes, socios: nuevo }), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "ajustes_socios", ...(diferencias(antes as unknown as Record<string, unknown>, nuevo as unknown as Record<string, unknown>) ?? {}) }),
      ]);
      return { ...nuevo, pendientes: pendientesSocios(nuevo) };
    },
  }),
  accion({
    id: "socios.buscar",
    modulo: "socios",
    titulo: "Socios con puntos",
    descripcion: "Los contactos que tienen puntos, de mayor a menor saldo.",
    roles: LEEN,
    escribe: false,
    entrada: z.object({ q: z.string().trim().max(80).optional() }),
    ejecutar: async (ctx, e) => {
      const filas = await todos<{ id: string; nombre: string; celular: string | null; saldo: number; ganados: number; canjeados: number }>(
        ctx.db,
        `SELECT c.id, c.nombre, c.celular, SUM(p.puntos) AS saldo,
                SUM(CASE WHEN p.puntos > 0 THEN p.puntos ELSE 0 END) AS ganados,
                -SUM(CASE WHEN p.tipo = 'canje' THEN p.puntos ELSE 0 END) AS canjeados
           FROM puntos_movimientos p JOIN contactos c ON c.id = p.contacto_id
          ${e.q ? "WHERE c.nombre LIKE ? OR c.celular LIKE ?" : ""}
          GROUP BY c.id ORDER BY saldo DESC LIMIT 200`,
        ...(e.q ? [`%${e.q}%`, `%${e.q}%`] : []),
      );
      return { socios: filas };
    },
  }),
  accion({
    id: "socios.saldo",
    modulo: "socios",
    titulo: "Puntos de un contacto",
    descripcion: "El saldo de puntos de un contacto, lo que vale en dinero y sus últimos movimientos.",
    roles: LEEN,
    escribe: false,
    entrada: z.object({ contacto_id: z.string() }),
    ejecutar: async (ctx, e, emp) => {
      const c = await contactoDe(ctx.db, e.contacto_id);
      const saldo = await saldoPuntos(ctx.db, c.id);
      const a = ajustesSocios(emp);
      const movimientos = await todos(ctx.db, "SELECT puntos, tipo, motivo, factura_id, creado_en FROM puntos_movimientos WHERE contacto_id = ? ORDER BY creado_en DESC LIMIT 50", c.id);
      return { contacto: c, saldo, valor: a.valor_punto == null ? null : saldo * a.valor_punto, movimientos };
    },
  }),
  accion({
    id: "socios.canjear",
    modulo: "socios",
    titulo: "Canjear puntos",
    descripcion: "Descuenta puntos del saldo de un contacto por un canje (un regalo o un descuento). Nunca deja el saldo en negativo.",
    roles: HACEN,
    escribe: true,
    sinRepetir: 20,
    sensible: true,
    entrada: z.object({ contacto_id: z.string(), puntos: z.coerce.number().int().min(1), motivo: z.string().trim().min(3).max(200) }),
    resumen: (e) => `Canjear ${e.puntos} puntos: ${e.motivo}`,
    ejecutar: async (ctx, e) => {
      const c = await contactoDe(ctx.db, e.contacto_id);
      const saldo = await saldoPuntos(ctx.db, c.id);
      if (e.puntos > saldo) throw new ErrorUsuario(`${c.nombre} tiene ${saldo} puntos; no alcanza para canjear ${e.puntos}.`, "invalido");
      const mid = nuevoId("pts");
      await ctx.db.batch([
        ctx.db.prepare("INSERT INTO puntos_movimientos (id, contacto_id, puntos, tipo, motivo, creado_por, creado_en) VALUES (?, ?, ?, 'canje', ?, ?, ?)").bind(mid, c.id, -e.puntos, e.motivo, ctx.usuario.id, ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "contacto", entidadId: c.id, accion: "canje_puntos", despues: { puntos: -e.puntos, motivo: e.motivo } }),
      ]);
      return { saldo: saldo - e.puntos };
    },
  }),
  accion({
    id: "socios.ajustar",
    modulo: "socios",
    titulo: "Ajustar puntos a mano",
    descripcion: "Suma o resta puntos a un contacto con un motivo (una corrección, un regalo). Los movimientos no se borran: lo que se corrige es con otro ajuste.",
    roles: MANDAN,
    escribe: true,
    sinRepetir: 20,
    sensible: true,
    entrada: z.object({ contacto_id: z.string(), puntos: z.coerce.number().int().refine((n) => n !== 0, "Escriba un número distinto de cero."), motivo: z.string().trim().min(3).max(200) }),
    resumen: (e) => `Ajustar ${e.puntos > 0 ? "+" : ""}${e.puntos} puntos: ${e.motivo}`,
    ejecutar: async (ctx, e) => {
      const c = await contactoDe(ctx.db, e.contacto_id);
      const saldo = await saldoPuntos(ctx.db, c.id);
      if (saldo + e.puntos < 0) throw new ErrorUsuario(`El saldo quedaría en negativo (${saldo + e.puntos}).`, "invalido");
      await ctx.db.batch([
        ctx.db.prepare("INSERT INTO puntos_movimientos (id, contacto_id, puntos, tipo, motivo, creado_por, creado_en) VALUES (?, ?, ?, 'ajuste', ?, ?, ?)").bind(nuevoId("pts"), c.id, e.puntos, e.motivo, ctx.usuario.id, ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "contacto", entidadId: c.id, accion: "ajuste_puntos", despues: { puntos: e.puntos, motivo: e.motivo } }),
      ]);
      return { saldo: saldo + e.puntos };
    },
  }),
  accion({
    id: "socios.acreditar",
    modulo: "socios",
    titulo: "Repartir los puntos de lo cobrado",
    descripcion: "Da los puntos de las facturas ya cobradas del todo (y a quien refirió la venta). Corre sola cada noche; nunca da dos veces los de la misma factura.",
    roles: HACEN,
    escribe: true,
    sinRepetir: 20,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => ({ movimientos: await acreditarPuntos(ctx, emp) }),
  }),
  accion({
    id: "ventas.poner_referido",
    modulo: "socios",
    titulo: "Decir quién refirió una venta",
    descripcion: "Anota el contacto (vendedor externo o socio) que refirió la venta: gana sus puntos cuando la factura se cobre.",
    roles: HACEN,
    escribe: true,
    entrada: z.object({ venta_id: z.string(), contacto_id: z.string().nullable() }),
    ejecutar: async (ctx, e) => {
      const v = await uno<{ id: string; numero: string; contacto_id: string; referido_por: string | null }>(ctx.db, "SELECT id, numero, contacto_id, referido_por FROM ventas WHERE id = ? OR numero = ?", e.venta_id, e.venta_id);
      if (!v) throw new ErrorUsuario("No encontré esa venta.", "no_encontrado");
      if (e.contacto_id) {
        await contactoDe(ctx.db, e.contacto_id);
        if (e.contacto_id === v.contacto_id) throw new ErrorUsuario("El cliente no puede referirse a sí mismo.", "invalido");
      }
      await ctx.db.batch([
        ctx.db.prepare("UPDATE ventas SET referido_por = ? WHERE id = ?").bind(e.contacto_id, v.id),
        sentenciaBitacora(ctx, { entidad: "venta", entidadId: v.id, accion: "referido", antes: { referido_por: v.referido_por }, despues: { referido_por: e.contacto_id } }),
      ]);
      return { venta: v.numero, referido_por: e.contacto_id };
    },
  }),
];

/** Soporte: lo que el negocio le pide a la agencia. Es de todas las empresas, no se apaga. */
export const accionesSoporte = [
  accion({
    id: "soporte.buscar",
    modulo: "ajustes",
    titulo: "Pedidos de ayuda",
    descripcion: "Los pedidos de ayuda (soporte) y su estado.",
    roles: ["vendedor", "caja", "contador", "gerencia", "administrador", "agente"],
    escribe: false,
    entrada: z.object({ estado: z.enum(["abierto", "respondido", "cerrado", "todos"]).optional() }),
    ejecutar: async (ctx, e) => {
      const est = e.estado && e.estado !== "todos" ? e.estado : null;
      return { tickets: await todos<Ticket>(ctx.db, `SELECT * FROM soporte_tickets ${est ? "WHERE estado = ?" : ""} ORDER BY creado_en DESC LIMIT 100`, ...(est ? [est] : [])) };
    },
  }),
  accion({
    id: "soporte.crear",
    modulo: "ajustes",
    titulo: "Pedir ayuda",
    descripcion: "Abre un pedido de ayuda: qué pasó y en qué pantalla. Le llega a Administración y a quien le alquila el sistema.",
    roles: ["vendedor", "caja", "contador", "gerencia", "administrador", "agente"],
    escribe: true,
    sinRepetir: 10,
    entrada: z.object({ asunto: z.string().trim().min(3).max(120), detalle: z.string().trim().max(3000).optional(), pantalla: z.string().trim().max(200).optional() }),
    ejecutar: async (ctx, e, emp) => {
      const tid = nuevoId("sop");
      await ctx.db.batch([
        subirContador(ctx.db, "soporte"),
        ctx.db
          .prepare(`INSERT INTO soporte_tickets (id, numero, asunto, detalle, pantalla, creado_por, quien, creado_en, actualizado_en, enviado) VALUES (?, ${NUMERO_TOMADO}, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(tid, "soporte", e.asunto, e.detalle ?? "", e.pantalla ?? "", ctx.usuario.id, ctx.usuario.nombre, ctx.ahora, ctx.ahora, ctx.empresa.plataforma ? 1 : 0),
        sentenciaAviso(ctx, { para: ["administrador"], tipo: "soporte", texto: `Pedido de ayuda de ${ctx.usuario.nombre}: ${e.asunto}`, enlace: "/soporte", entidad: "soporte", entidadId: tid }),
      ]);
      // Si ahora no se puede, sube solo en la próxima hora.
      await subirSoporte(ctx, emp.nombre).catch((err) => console.warn(`soporte ${ctx.empresa.slug}: ${String(err)}`));
      const t = await uno<Ticket>(ctx.db, "SELECT * FROM soporte_tickets WHERE id = ?", tid);
      return t!;
    },
  }),
  accion({
    id: "soporte.responder",
    modulo: "ajustes",
    titulo: "Responder un pedido de ayuda",
    descripcion: "Responde (y si se quiere, cierra) un pedido de ayuda. A quien lo pidió le llega un aviso.",
    roles: MANDAN,
    escribe: true,
    sinRepetir: 5,
    entrada: z.object({ ticket_id: z.string(), respuesta: z.string().trim().min(2).max(3000), cerrar: z.boolean().optional() }),
    ejecutar: async (ctx, e, emp) => {
      const t = await uno<Ticket & { creado_por: string | null }>(ctx.db, "SELECT * FROM soporte_tickets WHERE id = ? OR numero = ?", e.ticket_id, e.ticket_id);
      if (!t) throw new ErrorUsuario("No encontré ese pedido de ayuda.", "no_encontrado");
      if (t.estado === "cerrado") throw new ErrorUsuario("Ese pedido ya está cerrado.", "invalido");
      const estado = e.cerrar ? "cerrado" : "respondido";
      const sent: D1PreparedStatement[] = [
        ctx.db.prepare("UPDATE soporte_tickets SET respuesta = ?, estado = ?, actualizado_en = ?, enviado = ? WHERE id = ?").bind(e.respuesta, estado, ctx.ahora, ctx.empresa.plataforma ? 1 : 0, t.id),
        sentenciaBitacora(ctx, { entidad: "soporte", entidadId: t.id, accion: "respuesta", despues: { estado } }),
      ];
      const quien = t.creado_por ? await uno<{ rol: Rol }>(ctx.db, "SELECT rol FROM usuarios WHERE id = ?", t.creado_por) : null;
      if (quien) sent.push(sentenciaAviso(ctx, { para: [quien.rol], tipo: "soporte", texto: `Respondieron su pedido ${t.numero}: ${e.respuesta.slice(0, 120)}`, enlace: "/soporte", entidad: "soporte", entidadId: t.id }));
      await ctx.db.batch(sent);
      await subirSoporte(ctx, emp.nombre).catch((err) => console.warn(`soporte ${ctx.empresa.slug}: ${String(err)}`));
      return { numero: t.numero, estado };
    },
  }),
];
