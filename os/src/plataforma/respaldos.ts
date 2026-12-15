import type { Env } from "../env";
import type { EmpresaRegistrada } from "./empresas.gen";
import { recursosDe } from "./tenencia";
import { hoyPanama, id, todos } from "../nucleo/db";

/**
 * Respaldo diario de la base de cada empresa, en el bucket RESPALDOS.
 *
 * Además del respaldo propio, Cloudflare guarda 30 días de "Time Travel" de
 * cada D1 (se restaura a cualquier minuto con `wrangler d1 time-travel`). Este
 * respaldo es el segundo cinturón: un archivo que se puede bajar, leer y
 * restaurar en otra base, y que se COMPRUEBA leyéndolo de vuelta cada vez.
 */
export const DIAS_DE_RESPALDO = 30;
const PAGINA = 500;
/** Tablas internas que no se respaldan ni se restauran. */
const EXCLUIDAS = /^(sqlite_|_cf_|d1_migrations$)/;

export interface Volcado {
  formato: "juancitoads-os/respaldo@1";
  empresa: string;
  creado_en: number;
  tablas: Record<string, Record<string, unknown>[]>;
}

export async function volcar(db: D1Database, slug: string, ahora: number): Promise<Volcado> {
  const nombres = await todos<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name");
  const tablas: Volcado["tablas"] = {};
  for (const { name } of nombres) {
    if (EXCLUIDAS.test(name)) continue;
    const filas: Record<string, unknown>[] = [];
    for (let off = 0; ; off += PAGINA) {
      const lote = await todos<Record<string, unknown>>(db, `SELECT * FROM "${name}" ORDER BY rowid LIMIT ? OFFSET ?`, PAGINA, off);
      filas.push(...lote);
      if (lote.length < PAGINA) break;
    }
    tablas[name] = filas;
  }
  return { formato: "juancitoads-os/respaldo@1", empresa: slug, creado_en: ahora, tablas };
}

/** Orden de restauración: las tablas a las que otras apuntan, primero. */
const PRIMERO = ["empresa", "usuarios", "etiquetas", "contactos", "articulos"];

/**
 * Restaura un volcado en una base con el MISMO esquema (migraciones al día).
 * Reemplaza fila por fila; la bitácora solo recibe inserciones, que es lo
 * único que sus triggers permiten.
 */
export async function restaurar(db: D1Database, v: Volcado): Promise<{ tablas: number; filas: number }> {
  if (v.formato !== "juancitoads-os/respaldo@1") throw new Error("ese archivo no es un respaldo de Juancito Ads OS");
  const nombres = Object.keys(v.tablas).sort((a, b) => {
    const ia = PRIMERO.indexOf(a), ib = PRIMERO.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
  });
  let filas = 0;
  for (const t of nombres) {
    const rows = v.tablas[t] ?? [];
    if (!rows.length) continue;
    const verbo = t === "bitacora" ? "INSERT OR IGNORE" : "INSERT OR REPLACE";
    for (let i = 0; i < rows.length; i += 50) {
      const lote = rows.slice(i, i + 50).map((r) => {
        const cols = Object.keys(r);
        return db.prepare(`${verbo} INTO "${t}" (${cols.map((c) => `"${c}"`).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).bind(...cols.map((c) => r[c] ?? null));
      });
      await db.batch(lote);
      filas += lote.length;
    }
  }
  return { tablas: nombres.length, filas };
}

async function comprimir(texto: string): Promise<ArrayBuffer> {
  const s = new Blob([texto]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(s).arrayBuffer();
}

async function descomprimir(datos: ReadableStream): Promise<string> {
  return new Response(datos.pipeThrough(new DecompressionStream("gzip"))).text();
}

export interface InfoRespaldo {
  id: string;
  clave_r2: string;
  tablas: number;
  filas: number;
  bytes: number;
  verificado: boolean;
  detalle: string;
}

export async function hacerRespaldo(env: Env, e: EmpresaRegistrada, ahora: number): Promise<InfoRespaldo> {
  const { db } = recursosDe(env, e);
  const v = await volcar(db, e.slug, ahora);
  const clave = `${e.slug}/${hoyPanama(ahora)}/${ahora}.json.gz`;
  const cuerpo = await comprimir(JSON.stringify(v));
  await env.RESPALDOS.put(clave, cuerpo, { httpMetadata: { contentType: "application/gzip" }, customMetadata: { empresa: e.slug } });

  // La prueba: leerlo de vuelta y contar que esté todo.
  let verificado = false;
  let detalle = "";
  const tablas = Object.keys(v.tablas).length;
  const filas = Object.values(v.tablas).reduce((s, x) => s + x.length, 0);
  try {
    const obj = await env.RESPALDOS.get(clave);
    if (!obj) throw new Error("no aparece en el bucket");
    const leido = JSON.parse(await descomprimir(obj.body)) as Volcado;
    const filasLeidas = Object.values(leido.tablas).reduce((s, x) => s + x.length, 0);
    verificado = filasLeidas === filas && Object.keys(leido.tablas).length === tablas;
    detalle = verificado ? "Se leyó de vuelta completo." : `Se leyeron ${filasLeidas} de ${filas} filas.`;
  } catch (err) {
    detalle = `No se pudo leer de vuelta: ${err instanceof Error ? err.message : String(err)}`;
  }

  const rid = id("bak");
  await db
    .prepare("INSERT INTO respaldos (id, clave_r2, tablas, filas, bytes, verificado, detalle, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(rid, clave, tablas, filas, cuerpo.byteLength, verificado ? 1 : 0, detalle, ahora)
    .run();
  await podar(env, db, e.slug, ahora);
  return { id: rid, clave_r2: clave, tablas, filas, bytes: cuerpo.byteLength, verificado, detalle };
}

/** Borra los respaldos de más de 30 días (los respaldos no son libros: caducan). */
async function podar(env: Env, db: D1Database, slug: string, ahora: number): Promise<void> {
  const limite = ahora - DIAS_DE_RESPALDO * 86_400_000;
  const viejos = await todos<{ id: string; clave_r2: string }>(db, "SELECT id, clave_r2 FROM respaldos WHERE creado_en < ?", limite);
  if (!viejos.length) return;
  await env.RESPALDOS.delete(viejos.map((v) => v.clave_r2));
  await db.batch(viejos.map((v) => db.prepare("DELETE FROM respaldos WHERE id = ?").bind(v.id)));
  void slug;
}

export async function leerRespaldo(env: Env, clave: string): Promise<Volcado | null> {
  const obj = await env.RESPALDOS.get(clave);
  if (!obj) return null;
  return JSON.parse(await descomprimir(obj.body)) as Volcado;
}

export function listarRespaldos(db: D1Database) {
  return todos<InfoRespaldo & { creado_en: number }>(db, "SELECT * FROM respaldos ORDER BY creado_en DESC LIMIT 60");
}
