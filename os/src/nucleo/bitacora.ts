import type { Ctx } from "./contexto";
import { todos } from "./db";

/**
 * La bitácora: quién, cuándo, por dónde, qué había antes y qué quedó.
 * Solo se agrega — la base lo impide con triggers (0001_nucleo.sql).
 */
export interface Asiento {
  entidad: string;
  entidadId?: string | null;
  accion: string;
  antes?: unknown;
  despues?: unknown;
  motivo?: string | null;
}

export function sentenciaBitacora(ctx: Ctx, a: Asiento): D1PreparedStatement {
  return ctx.db
    .prepare(
      `INSERT INTO bitacora (en, usuario_id, quien, canal, entidad, entidad_id, accion, antes, despues, motivo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      ctx.ahora,
      ctx.usuario.id,
      ctx.usuario.nombre || ctx.usuario.correo || "Sistema",
      ctx.canal,
      a.entidad,
      a.entidadId ?? null,
      a.accion,
      a.antes === undefined ? null : JSON.stringify(a.antes),
      a.despues === undefined ? null : JSON.stringify(a.despues),
      a.motivo ?? null,
    );
}

/**
 * La misma anotación, pero solo si la sentencia ANTERIOR del batch cambió
 * alguna fila (changes() > 0). Así, si dos personas publican a la vez, solo
 * queda anotada la que de verdad publicó.
 */
export function sentenciaBitacoraSiCambio(ctx: Ctx, a: Asiento): D1PreparedStatement {
  return ctx.db
    .prepare(
      `INSERT INTO bitacora (en, usuario_id, quien, canal, entidad, entidad_id, accion, antes, despues, motivo)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() > 0`,
    )
    .bind(
      ctx.ahora,
      ctx.usuario.id,
      ctx.usuario.nombre || ctx.usuario.correo || "Sistema",
      ctx.canal,
      a.entidad,
      a.entidadId ?? null,
      a.accion,
      a.antes === undefined ? null : JSON.stringify(a.antes),
      a.despues === undefined ? null : JSON.stringify(a.despues),
      a.motivo ?? null,
    );
}

export async function anotar(ctx: Ctx, a: Asiento): Promise<void> {
  await sentenciaBitacora(ctx, a).run();
}

export interface FilaBitacora {
  id: number;
  en: number;
  quien: string;
  canal: string;
  entidad: string;
  entidad_id: string | null;
  accion: string;
  antes: string | null;
  despues: string | null;
  motivo: string | null;
}

export function leerBitacora(db: D1Database, filtro: { entidad?: string; entidadId?: string; limite?: number; antesDe?: number }) {
  const cond: string[] = [];
  const p: unknown[] = [];
  if (filtro.entidad) { cond.push("entidad = ?"); p.push(filtro.entidad); }
  if (filtro.entidadId) { cond.push("entidad_id = ?"); p.push(filtro.entidadId); }
  if (filtro.antesDe) { cond.push("id < ?"); p.push(filtro.antesDe); }
  const where = cond.length ? `WHERE ${cond.join(" AND ")}` : "";
  return todos<FilaBitacora>(db, `SELECT * FROM bitacora ${where} ORDER BY id DESC LIMIT ?`, ...p, Math.min(filtro.limite ?? 50, 200));
}

/** Lo que cambió entre dos versiones de una fila, para no guardar la ficha entera. */
export function diferencias<T extends Record<string, unknown>>(antes: T, despues: Partial<T>): { antes: Partial<T>; despues: Partial<T> } | null {
  const a: Partial<T> = {};
  const d: Partial<T> = {};
  for (const k of Object.keys(despues) as (keyof T)[]) {
    if (despues[k] === undefined) continue;
    if (JSON.stringify(antes[k]) !== JSON.stringify(despues[k])) {
      a[k] = antes[k];
      d[k] = despues[k];
    }
  }
  return Object.keys(d).length ? { antes: a, despues: d } : null;
}
