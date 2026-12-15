import type { Ctx } from "./contexto";
import { id, todos } from "./db";
import type { Rol } from "./roles";

/**
 * Avisos: lo que una persona tiene que mirar (un cobro por validar, algo por
 * confirmar). Salen en el Inicio y, cuando la empresa conecta su Telegram,
 * también llegan allá. Si no hay Telegram, el aviso queda igual en el panel.
 */
export interface Aviso {
  id: string;
  para_roles: string;
  tipo: string;
  texto: string;
  enlace: string | null;
  entidad: string | null;
  entidad_id: string | null;
  atendido: number;
  telegram: string;
  creado_en: number;
}

export function sentenciaAviso(
  ctx: Ctx,
  a: { para: readonly Rol[]; tipo: string; texto: string; enlace?: string; entidad?: string; entidadId?: string },
): D1PreparedStatement {
  return ctx.db
    .prepare(
      `INSERT INTO avisos (id, para_roles, tipo, texto, enlace, entidad, entidad_id, creado_en)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id("avi"), a.para.join(","), a.tipo, a.texto.slice(0, 500), a.enlace ?? null, a.entidad ?? null, a.entidadId ?? null, ctx.ahora);
}

/** Da por atendidos los avisos de algo (el cobro ya se validó o se rechazó). */
export function sentenciaAtender(ctx: Ctx, entidad: string, entidadId: string): D1PreparedStatement {
  return ctx.db.prepare("UPDATE avisos SET atendido = 1 WHERE entidad = ? AND entidad_id = ? AND atendido = 0").bind(entidad, entidadId);
}

export function avisosPara(db: D1Database, rol: Rol, limite = 20): Promise<Aviso[]> {
  return todos<Aviso>(
    db,
    "SELECT * FROM avisos WHERE atendido = 0 AND (',' || para_roles || ',') LIKE ? ORDER BY creado_en DESC LIMIT ?",
    `%,${rol},%`,
    limite,
  );
}
