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
  /** El puente de WhatsApp por QR (os/puente-wa), por service binding. */
  PUENTE_WA?: Fetcher;
  /** La clave compartida con el puente. La pone su workflow; nadie la escribe. */
  PUENTE_WA_CLAVE?: string;
  /** La IA de Cloudflare: solo para escribir lo que dicen las notas de voz. */
  AI?: { run(modelo: string, entrada: Record<string, unknown>): Promise<unknown> };
  [binding: string]: unknown;
}
