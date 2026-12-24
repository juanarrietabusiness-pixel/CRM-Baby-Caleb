import { z } from "zod";
import { accion } from "./registro";
import { MANDAN, MANDAN_Y_AGENTE, TODOS } from "../nucleo/roles";
import { id, todos, uno } from "../nucleo/db";
import { diferencias, sentenciaBitacora } from "../nucleo/bitacora";
import { ErrorUsuario } from "../nucleo/errores";
import { aCentavos, formatoDinero } from "../nucleo/dinero";
import { NUMERO_TOMADO, subirContador } from "../nucleo/secuencias";
import type { Ctx } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import type { Modo } from "../nucleo/modulos";

export const TIPOS = ["producto", "servicio", "kit", "iguala"] as const;
export type TipoArticulo = (typeof TIPOS)[number];
export const NOMBRE_TIPO: Record<TipoArticulo, string> = { producto: "Producto", servicio: "Servicio", kit: "Kit", iguala: "Iguala mensual" };

/** Qué tipos tienen sentido en cada modo de la empresa. */
export function tiposDelModo(modo: Modo): TipoArticulo[] {
  if (modo === "productos") return ["producto", "kit"];
  if (modo === "servicios") return ["servicio", "iguala"];
  return [...TIPOS];
}

export interface Articulo {
  id: string;
  codigo: string | null;
  nombre: string;
  tipo: TipoArticulo;
  descripcion: string;
  precio: number;
  costo: number;
  impuesto: "itbms7" | "itbms10" | "itbms15" | "exento";
  lleva_inventario: number;
  unidad: string;
  codigo_barras: string | null;
  categoria: string;
  periodicidad: "mensual" | "trimestral" | "anual" | null;
  activo: number;
  creado_en: number;
  actualizado_en: number;
}

/** Acepta 25, "25", "25.50", "$1,250.00". */
const dinero = z
  .union([z.number(), z.string()])
  .transform((v, c) => {
    const n = aCentavos(v);
    if (n === null || n < 0) {
      c.addIssue({ code: "custom", message: "Escriba un monto como 25 o 25.50." });
      return z.NEVER;
    }
    return n;
  });

const campos = {
  nombre: z.string().trim().min(2).max(140),
  tipo: z.enum(TIPOS),
  descripcion: z.string().trim().max(2000).optional(),
  precio: dinero.describe("Precio SIN ITBMS, en dólares (p. ej. 25.50)."),
  costo: dinero.optional().describe("Costo, en dólares. No se le muestra al cliente."),
  impuesto: z.enum(["itbms7", "itbms10", "itbms15", "exento"]).optional(),
  lleva_inventario: z.boolean().optional(),
  unidad: z.string().trim().min(1).max(30).optional(),
  codigo_barras: z.string().trim().max(60).optional().nullable(),
  categoria: z.string().trim().max(60).optional(),
  periodicidad: z.enum(["mensual", "trimestral", "anual"]).optional().nullable(),
};

function validarTipo(e: Empresa, tipo: TipoArticulo): void {
  if (!tiposDelModo(e.modo).includes(tipo)) {
    const modo = e.modo === "servicios" ? "solo servicios" : "solo productos";
    throw new ErrorUsuario(`La empresa está en modo ${modo}: no admite artículos de tipo «${NOMBRE_TIPO[tipo]}». Se cambia en Ajustes.`);
  }
}

export async function verArticulo(db: D1Database, aid: string): Promise<Articulo | null> {
  return uno<Articulo>(db, "SELECT * FROM articulos WHERE id = ?", aid);
}

async function exigirArticulo(ctx: Ctx, aid: string): Promise<Articulo> {
  const a = await verArticulo(ctx.db, aid);
  if (!a) throw new ErrorUsuario("No encontré ese producto o servicio.", "no_encontrado");
  return a;
}

export const FILTRO_ARTICULOS = z.object({
  texto: z.string().trim().max(100).optional(),
  tipo: z.enum(TIPOS).optional(),
  inactivos: z.boolean().optional(),
  pagina: z.number().int().min(1).optional(),
  por_pagina: z.number().int().min(1).max(200).optional(),
});

export async function buscarArticulos(db: D1Database, f: z.infer<typeof FILTRO_ARTICULOS>, modo: Modo) {
  const cond = [f.inactivos ? "activo = 0" : "activo = 1"];
  const p: unknown[] = [];
  const tipos = tiposDelModo(modo);
  cond.push(`tipo IN (${tipos.map(() => "?").join(",")})`);
  p.push(...tipos);
  if (f.tipo) { cond.push("tipo = ?"); p.push(f.tipo); }
  if (f.texto) {
    const t = `%${f.texto.replace(/[%_]/g, "")}%`;
    cond.push("(nombre LIKE ? OR codigo LIKE ? OR codigo_barras = ? OR categoria LIKE ?)");
    p.push(t, t, f.texto, t);
  }
  const where = `WHERE ${cond.join(" AND ")}`;
  const porPagina = f.por_pagina ?? 50;
  const pagina = f.pagina ?? 1;
  const total = (await uno<{ n: number }>(db, `SELECT COUNT(*) AS n FROM articulos ${where}`, ...p))?.n ?? 0;
  const filas = await todos<Articulo>(db, `SELECT * FROM articulos ${where} ORDER BY nombre COLLATE NOCASE LIMIT ? OFFSET ?`, ...p, porPagina, (pagina - 1) * porPagina);
  return { total, pagina, por_pagina: porPagina, filas };
}

/** Lo que se le devuelve a quien pregunta: el costo solo a quien puede verlo. */
function paraQuien(ctx: Ctx, a: Articulo) {
  const veCosto = ctx.usuario.rol === "gerencia" || ctx.usuario.rol === "administrador" || ctx.usuario.rol === "contador";
  const { costo, ...resto } = a;
  return { ...resto, precio_texto: formatoDinero(a.precio), ...(veCosto ? { costo, costo_texto: formatoDinero(costo) } : {}) };
}

export const accionesArticulos = [
  accion({
    id: "articulos.buscar",
    modulo: "articulos",
    titulo: "Buscar productos y servicios",
    descripcion: "Busca productos, servicios, kits o igualas por nombre, código, código de barras o categoría. Los precios van SIN ITBMS, en centavos (precio) y como texto (precio_texto).",
    roles: TODOS,
    escribe: false,
    entrada: FILTRO_ARTICULOS,
    ejecutar: async (ctx, e, emp) => {
      const r = await buscarArticulos(ctx.db, e, emp.modo);
      return { ...r, filas: r.filas.map((a) => paraQuien(ctx, a)) };
    },
  }),
  accion({
    id: "articulos.ver",
    modulo: "articulos",
    titulo: "Ver un producto o servicio",
    descripcion: "La ficha de un producto o servicio por su id.",
    roles: TODOS,
    escribe: false,
    entrada: z.object({ id: z.string().min(3) }),
    ejecutar: async (ctx, e) => paraQuien(ctx, await exigirArticulo(ctx, e.id)),
  }),
  accion({
    id: "articulos.crear",
    modulo: "articulos",
    titulo: "Crear producto o servicio",
    descripcion:
      "Crea un producto, servicio, kit o iguala mensual. El precio va SIN ITBMS. Recibe su código solo (ART-0001). En modo «solo servicios» no se admiten productos y viceversa.",
    roles: MANDAN_Y_AGENTE,
    escribe: true,
    sinRepetir: 10,
    entrada: z.object(campos),
    ejecutar: async (ctx, e, emp) => {
      validarTipo(emp, e.tipo);
      const aid = id("art");
      const esServicio = e.tipo === "servicio" || e.tipo === "iguala";
      const fila = {
        nombre: e.nombre,
        tipo: e.tipo,
        descripcion: e.descripcion ?? "",
        precio: e.precio,
        costo: e.costo ?? 0,
        impuesto: e.impuesto ?? "itbms7",
        lleva_inventario: esServicio ? 0 : e.lleva_inventario === false ? 0 : 1,
        unidad: e.unidad ?? (esServicio ? "servicio" : "unidad"),
        codigo_barras: e.codigo_barras || null,
        categoria: e.categoria ?? "",
        periodicidad: e.tipo === "iguala" ? (e.periodicidad ?? "mensual") : null,
      };
      await ctx.db.batch([
        subirContador(ctx.db, "articulo"),
        ctx.db
          .prepare(
            `INSERT INTO articulos (id, codigo, nombre, tipo, descripcion, precio, costo, impuesto, lleva_inventario, unidad,
                                    codigo_barras, categoria, periodicidad, creado_en, actualizado_en)
             VALUES (?, ${NUMERO_TOMADO}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            aid, "articulo", fila.nombre, fila.tipo, fila.descripcion, fila.precio, fila.costo, fila.impuesto, fila.lleva_inventario,
            fila.unidad, fila.codigo_barras, fila.categoria, fila.periodicidad, ctx.ahora, ctx.ahora,
          ),
        sentenciaBitacora(ctx, { entidad: "articulo", entidadId: aid, accion: "creado", despues: fila }),
      ]);
      return paraQuien(ctx, await exigirArticulo(ctx, aid));
    },
  }),
  accion({
    id: "articulos.actualizar",
    modulo: "articulos",
    titulo: "Actualizar producto o servicio",
    descripcion: "Cambia datos de un producto o servicio (solo los campos enviados). El precio va SIN ITBMS.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({
      id: z.string().min(3),
      ...Object.fromEntries(Object.entries(campos).map(([k, v]) => [k, (v as z.ZodType).optional()])),
    }) as z.ZodType<{ id: string } & Partial<{ [K in keyof typeof campos]: z.infer<(typeof campos)[K]> }>>,
    ejecutar: async (ctx, e, emp) => {
      const antes = await exigirArticulo(ctx, e.id);
      if (e.tipo) validarTipo(emp, e.tipo);
      const nuevo: Partial<Articulo> = {
        nombre: e.nombre,
        tipo: e.tipo,
        descripcion: e.descripcion,
        precio: e.precio,
        costo: e.costo,
        impuesto: e.impuesto,
        lleva_inventario: e.lleva_inventario === undefined ? undefined : e.lleva_inventario ? 1 : 0,
        unidad: e.unidad,
        codigo_barras: e.codigo_barras === undefined ? undefined : e.codigo_barras || null,
        categoria: e.categoria,
        periodicidad: e.periodicidad,
      };
      const dif = diferencias(antes as unknown as Record<string, unknown>, nuevo as Record<string, unknown>);
      if (dif) {
        const sets = Object.keys(dif.despues).map((k) => `${k} = ?`);
        await ctx.db.batch([
          ctx.db.prepare(`UPDATE articulos SET ${sets.join(", ")}, actualizado_en = ? WHERE id = ?`).bind(...Object.values(dif.despues), ctx.ahora, e.id),
          sentenciaBitacora(ctx, { entidad: "articulo", entidadId: e.id, accion: "actualizado", antes: dif.antes, despues: dif.despues }),
        ]);
      }
      return paraQuien(ctx, await exigirArticulo(ctx, e.id));
    },
  }),
  accion({
    id: "articulos.archivar",
    modulo: "articulos",
    titulo: "Archivar o reactivar producto o servicio",
    descripcion: "Deja de ofrecer (activo: false) o vuelve a ofrecer (activo: true) un producto o servicio. Nada se borra.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({ id: z.string().min(3), activo: z.boolean() }),
    ejecutar: async (ctx, e) => {
      const antes = await exigirArticulo(ctx, e.id);
      if ((antes.activo === 1) === e.activo) return paraQuien(ctx, antes);
      await ctx.db.batch([
        ctx.db.prepare("UPDATE articulos SET activo = ?, actualizado_en = ? WHERE id = ?").bind(e.activo ? 1 : 0, ctx.ahora, e.id),
        sentenciaBitacora(ctx, { entidad: "articulo", entidadId: e.id, accion: e.activo ? "reactivado" : "archivado" }),
      ]);
      return paraQuien(ctx, await exigirArticulo(ctx, e.id));
    },
  }),
  accion({
    id: "articulos.precios_en_bloque",
    modulo: "articulos",
    titulo: "Cambiar precios en bloque",
    descripcion:
      "Cambia el precio (SIN ITBMS) de varios productos o servicios a la vez. Es SENSIBLE: pedido por MCP o por el agente queda por confirmar hasta que Gerencia lo apruebe.",
    roles: MANDAN_Y_AGENTE,
    escribe: true,
    sensible: true,
    entrada: z.object({ cambios: z.array(z.object({ id: z.string().min(3), precio: dinero })).min(1).max(500) }),
    resumen: (e) => `Cambiar el precio de ${e.cambios.length} artículo${e.cambios.length === 1 ? "" : "s"}`,
    ejecutar: async (ctx, e) => {
      const sentencias: D1PreparedStatement[] = [];
      const hechos: { id: string; antes: number; despues: number }[] = [];
      for (const c of e.cambios) {
        const a = await exigirArticulo(ctx, c.id);
        if (a.precio === c.precio) continue;
        sentencias.push(ctx.db.prepare("UPDATE articulos SET precio = ?, actualizado_en = ? WHERE id = ?").bind(c.precio, ctx.ahora, c.id));
        sentencias.push(sentenciaBitacora(ctx, { entidad: "articulo", entidadId: c.id, accion: "precio", antes: { precio: a.precio }, despues: { precio: c.precio } }));
        hechos.push({ id: c.id, antes: a.precio, despues: c.precio });
      }
      if (sentencias.length) await ctx.db.batch(sentencias);
      return { cambiados: hechos.length, detalle: hechos };
    },
  }),
];
