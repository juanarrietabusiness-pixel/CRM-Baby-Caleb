/**
 * Numeración sin huecos.
 *
 * El número se toma en la MISMA transacción (db.batch) que guarda el
 * documento: primero se sube el contador y, en la sentencia siguiente, el
 * documento lee su número con una subconsulta. Si cualquiera de las dos falla,
 * D1 deshace las dos — el número no se gasta y no queda hueco. Y como el
 * UPDATE bloquea la base mientras dura la transacción, dos peticiones a la
 * vez nunca reciben el mismo número.
 */

/** Sentencia que sube el contador de la serie. Va PRIMERO en el batch. */
export function subirContador(db: D1Database, serie: string): D1PreparedStatement {
  return db.prepare("UPDATE secuencias SET siguiente = siguiente + 1 WHERE serie = ?").bind(serie);
}

/**
 * Expresión SQL que devuelve el número recién tomado (el anterior al
 * "siguiente" ya subido), con prefijo y relleno: ART-0001.
 * Úsela dentro del INSERT que va DESPUÉS de subirContador, pasando la serie
 * como parámetro en la posición del `?`.
 */
export const NUMERO_TOMADO =
  "(SELECT prefijo || printf('%0' || relleno || 'd', siguiente - 1) FROM secuencias WHERE serie = ?)";

/** Comprueba que la serie exista; si no, el INSERT dejaría el número en NULL. */
export async function existeSerie(db: D1Database, serie: string): Promise<boolean> {
  return (await db.prepare("SELECT 1 FROM secuencias WHERE serie = ?").bind(serie).first()) !== null;
}

export async function asegurarSerie(db: D1Database, serie: string, prefijo: string, relleno = 5): Promise<void> {
  await db.prepare("INSERT OR IGNORE INTO secuencias (serie, prefijo, relleno) VALUES (?, ?, ?)").bind(serie, prefijo, relleno).run();
}
