/**
 * Lo que el Worker recibe de Cloudflare.
 *
 * Las bases y buckets de cada empresa no se pueden escribir aquí con nombre
 * fijo: llegan como DB_<SLUG> y ARCHIVOS_<SLUG> (ver wrangler.toml, que se
 * genera de empresas.json). Por eso el índice abierto al final.
 */
export interface Env {
  ASSETS: Fetcher;
  RESPALDOS: R2Bucket;
  /** Llave maestra para cifrar secretos y firmar. La crea el despliegue la
   *  primera vez (wrangler secret put) y nunca sale de Cloudflare. */
  OS_MASTER_KEY?: string;
  OS_VERSION?: string;
  [binding: string]: unknown;
}
