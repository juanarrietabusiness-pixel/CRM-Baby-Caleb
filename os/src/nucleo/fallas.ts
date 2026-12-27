/**
 * Las fallas del sistema quedan anotadas en la base del negocio para que quien
 * lo alquila las vea. Solo dónde y qué clase de falla: lo que venga entre
 * comillas y los números largos se tachan, por si traían un dato del negocio.
 */
export function limpiarFalla(err: unknown): string {
  const e = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return e.replace(/(["'`«]).*?(["'`»])/g, "«…»").replace(/\d{4,}/g, "#").replace(/\s+/g, " ").slice(0, 200);
}

/** La ruta sin los identificadores: /facturas/fac_ab12 → /facturas/:id */
export const rutaSinIds = (ruta: string): string => ruta.split("?")[0]!.replace(/\/[a-z]{2,5}_[A-Za-z0-9]+/g, "/:id").replace(/\/[A-Za-z0-9_-]{16,}/g, "/:id").slice(0, 120);

export async function anotarFalla(db: D1Database, metodo: string, ruta: string, err: unknown, ahora = Date.now()): Promise<void> {
  await db.prepare("INSERT INTO errores_del_sistema (en, metodo, ruta, mensaje) VALUES (?, ?, ?, ?)").bind(ahora, metodo.slice(0, 8), rutaSinIds(ruta), limpiarFalla(err)).run();
}
