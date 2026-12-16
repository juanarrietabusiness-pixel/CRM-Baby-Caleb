import type { Env } from "../env";

/**
 * El puente de WhatsApp por código QR (`juancitoads-os-wa`, en os/puente-wa).
 *
 * Es otro Worker, y se le habla por SERVICE BINDING (`PUENTE_WA`): de Worker a
 * Worker en la misma cuenta, por la URL pública, Cloudflare responde 1042. La
 * clave (`PUENTE_WA_CLAVE`) la pone el workflow del puente en los dos Workers;
 * nadie la escribe ni la ve.
 *
 * Cada canal «WhatsApp (código QR)» es una LÍNEA del puente: `<slug>.<canal>`.
 * La línea la arma el OS, nunca la persona, así que una empresa no puede tocar
 * el WhatsApp de otra.
 */

export interface EstadoLinea {
  encendida: boolean;
  /** arrancando | esperando-qr | conectada | cerrada | desvinculada | apagada */
  conexion: string;
  conectado: boolean;
  vinculadoComo: string | null;
  ultimoError: string | null;
  latido?: { ultimoEn: string | null; vencido: boolean; reiniciosForzados: number; ultimaConexionVista: string | null };
  credenciales?: { vinculado: boolean; credsActualizadaEn: string | null };
}

export interface QrLinea {
  qr: string | null;
  edadMs?: number | null;
  estado?: string;
  ultimoError?: string | null;
}

export type RespuestaPuente<T> = { ok: true; datos: T } | { ok: false; error: string; status: number };

export interface Puente {
  linea(canalId: string): string;
  estado(canalId: string): Promise<RespuestaPuente<EstadoLinea>>;
  qr(canalId: string): Promise<RespuestaPuente<QrLinea>>;
  encender(canalId: string): Promise<RespuestaPuente<{ ok: boolean }>>;
  apagar(canalId: string): Promise<RespuestaPuente<{ ok: boolean }>>;
  reiniciar(canalId: string): Promise<RespuestaPuente<{ ok: boolean; mensaje?: string }>>;
  desvincular(canalId: string): Promise<RespuestaPuente<{ ok: boolean }>>;
  enviar(canalId: string, para: string, texto: string): Promise<RespuestaPuente<{ ok: boolean; id?: string | null }>>;
}

export const SIN_PUENTE = "El puente de WhatsApp (QR) todavía no está conectado a este sistema. Se conecta solo al desplegarlo; si persiste, avise a quien lo administra.";

/** La URL que va en la petición. El host da igual: el salto es por el binding. */
const BASE = "https://juancitoads-os-wa.internal";

export function lineaDe(slug: string, canalId: string): string {
  return `${slug}.${canalId}`;
}

export function puenteDe(env: Env, slug: string): Puente {
  const binding = env.PUENTE_WA as Fetcher | undefined;
  const clave = env.PUENTE_WA_CLAVE as string | undefined;

  async function pedir<T>(canalId: string, que: string, metodo: "GET" | "POST", cuerpo?: unknown): Promise<RespuestaPuente<T>> {
    if (!binding || !clave) return { ok: false, error: SIN_PUENTE, status: 503 };
    try {
      const r = await binding.fetch(`${BASE}/api/l/${encodeURIComponent(lineaDe(slug, canalId))}/${que}`, {
        method: metodo,
        headers: { authorization: `Bearer ${clave}`, ...(cuerpo ? { "content-type": "application/json" } : {}) },
        ...(cuerpo ? { body: JSON.stringify(cuerpo) } : {}),
      });
      const datos = (await r.json().catch(() => ({}))) as T & { error?: string };
      if (!r.ok) return { ok: false, error: (typeof datos.error === "string" && datos.error) || `El puente respondió ${r.status}.`, status: r.status };
      return { ok: true, datos };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message.slice(0, 200) : "No se pudo hablar con el puente.", status: 502 };
    }
  }

  return {
    linea: (canalId) => lineaDe(slug, canalId),
    estado: (canalId) => pedir(canalId, "estado", "GET"),
    qr: (canalId) => pedir(canalId, "qr", "GET"),
    encender: (canalId) => pedir(canalId, "encender", "POST"),
    apagar: (canalId) => pedir(canalId, "apagar", "POST"),
    reiniciar: (canalId) => pedir(canalId, "reiniciar", "POST"),
    desvincular: (canalId) => pedir(canalId, "desvincular", "POST"),
    enviar: (canalId, para, texto) => pedir(canalId, "enviar", "POST", { para, texto }),
  };
}

/** Comparación de tiempo constante para la clave que presenta el puente. */
export function claveDelPuenteValida(env: Env, autorizacion: string | null | undefined): boolean {
  const clave = env.PUENTE_WA_CLAVE as string | undefined;
  if (!clave || !autorizacion?.startsWith("Bearer ")) return false;
  const dada = autorizacion.slice(7);
  if (dada.length !== clave.length) return false;
  let d = 0;
  for (let i = 0; i < clave.length; i++) d |= clave.charCodeAt(i) ^ dada.charCodeAt(i);
  return d === 0;
}

/** `<slug>.<canal>` → sus partes, o null si no es una línea. */
export function partesDeLinea(linea: unknown): { slug: string; canalId: string } | null {
  if (typeof linea !== "string") return null;
  const m = linea.match(/^([a-z][a-z0-9-]{1,30})\.(can_[0-9a-z]{6,40})$/);
  return m ? { slug: m[1]!, canalId: m[2]! } : null;
}
