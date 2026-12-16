import { uno } from "../nucleo/db";

/**
 * Contactos exentos del bot: el bot nunca les contesta. Dos caminos, y basta
 * uno: el interruptor del contacto, o una etiqueta marcada «sin bot» (vale para
 * todos los que la lleven, también los que se etiqueten después).
 */
export interface Exencion {
  exento: boolean;
  sin_bot: boolean;
  etiquetas: string[];
}

const NINGUNA: Exencion = { exento: false, sin_bot: false, etiquetas: [] };

export async function exencionDelBot(db: D1Database, contactoId: string | null | undefined): Promise<Exencion> {
  if (!contactoId) return NINGUNA;
  const f = await uno<{ sin_bot: number; etq: string | null }>(
    db,
    `SELECT c.sin_bot,
            (SELECT group_concat(e.nombre, '|') FROM contacto_etiquetas ce JOIN etiquetas e ON e.id = ce.etiqueta_id
              WHERE ce.contacto_id = c.id AND e.sin_bot = 1) AS etq
       FROM contactos c WHERE c.id = ?`,
    contactoId,
  );
  if (!f) return NINGUNA;
  const etiquetas = (f.etq ?? "").split("|").filter(Boolean).sort((a, b) => a.localeCompare(b, "es"));
  return { exento: f.sin_bot === 1 || etiquetas.length > 0, sin_bot: f.sin_bot === 1, etiquetas };
}

/** El porqué, en palabras de la dueña; null si el bot sí le contesta. */
export function motivoExencion(x: Exencion): string | null {
  if (x.sin_bot) return "El bot nunca le contesta a este contacto.";
  if (x.etiquetas.length) return `El bot no le contesta: tiene la etiqueta «${x.etiquetas[0]}».`;
  return null;
}
