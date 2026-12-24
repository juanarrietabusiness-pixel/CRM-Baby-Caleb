import type { Ctx } from "../nucleo/contexto";
import type { Canal, Credenciales, Entrante } from "./conectores";

/**
 * Lo que mandan los clientes además de texto: la foto de un comprobante, una
 * nota de voz, un PDF. Se guarda en el R2 de la empresa para verlo u oírlo en
 * el mismo chat. Los enlaces de Meta vencen en minutos: se baja al llegar.
 */
const GRAPH = "https://graph.facebook.com/v21.0";
export const MAX_ADJUNTO = 12 * 1024 * 1024;

export const CLASES = { imagen: "una foto", audio: "una nota de voz", video: "un video", documento: "un documento", sticker: "un sticker", archivo: "un archivo" } as const;
export type Clase = keyof typeof CLASES;
/** Lo que se ve en la bandeja cuando solo mandó un archivo. */
export const NOMBRE_ADJUNTO: Record<Clase, string> = { imagen: "📷 Foto", audio: "🎤 Nota de voz", video: "🎬 Video", documento: "📄 Documento", sticker: "Sticker", archivo: "📎 Archivo" };
/** El texto es solo la etiqueta del archivo (el cliente no escribió nada). */
export const soloEtiqueta = (texto: string) => /^\[\w+\]$/.test(texto) || Object.values(NOMBRE_ADJUNTO).includes(texto);

/** Cada canal le dice distinto a lo mismo (image, imagen, voice…). */
export function claseDe(adjunto: string | null | undefined): Clase {
  const a = (adjunto ?? "").toLowerCase();
  if (/^(image|imagen)/.test(a)) return "imagen";
  if (/^(audio|voice|ptt)/.test(a)) return "audio";
  if (/^video/.test(a)) return "video";
  if (/^(document|file)/.test(a)) return "documento";
  if (/^sticker/.test(a)) return "sticker";
  return "archivo";
}

/** Solo lo que un navegador muestra sin ejecutar nada. Lo demás se guarda como archivo para bajar. */
const SEGUROS = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/heic", "audio/ogg", "audio/mpeg", "audio/mp4", "audio/aac", "audio/amr", "audio/webm", "audio/wav", "video/mp4", "video/3gpp", "application/pdf"]);
export const tipoSeguro = (mime: string): string => {
  const m = mime.split(";")[0]!.trim().toLowerCase();
  return SEGUROS.has(m) ? m : "application/octet-stream";
};

/** De dónde deja Meta bajar un archivo de Messenger o Instagram. A ningún otro sitio se va. */
const HOSTS_META = /(^|\.)(fbcdn\.net|fbsbx\.com|cdninstagram\.com|facebook\.com)$/i;

async function bajar(url: string, token?: string): Promise<{ mime: string; datos: ArrayBuffer } | null> {
  const u = new URL(url);
  if (u.protocol !== "https:" || !HOSTS_META.test(u.hostname)) return null;
  const r = await fetch(u, token ? { headers: { authorization: `Bearer ${token}` } } : {});
  if (!r.ok || Number(r.headers.get("content-length") ?? 0) > MAX_ADJUNTO) return null;
  return { mime: r.headers.get("content-type") ?? "", datos: await r.arrayBuffer() };
}

/** Los bytes del adjunto, vengan como vengan. null si no se pudo: el mensaje igual queda. */
export async function traerAdjunto(canal: Canal, cred: Credenciales, m: Entrante): Promise<{ mime: string; datos: ArrayBuffer } | null> {
  const a = m.archivo;
  if (!a) return null;
  if ("base64" in a) {
    if (a.base64.length > (MAX_ADJUNTO * 4) / 3 + 8) return null;
    return { mime: a.mime, datos: Uint8Array.from(atob(a.base64), (x) => x.charCodeAt(0)).buffer as ArrayBuffer };
  }
  if ("url" in a) return bajar(a.url);
  if (canal.modo !== "real" || !cred.token || !/^\d{5,40}$/.test(a.media_id)) return null;
  const r = await fetch(`${GRAPH}/${a.media_id}`, { headers: { authorization: `Bearer ${cred.token}` } });
  const d = (await r.json().catch(() => ({}))) as { url?: string; mime_type?: string };
  if (!r.ok || !d.url) return null;
  const b = await bajar(d.url, cred.token);
  return b ? { mime: d.mime_type ?? b.mime, datos: b.datos } : null;
}

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "audio/ogg": "ogg", "audio/mpeg": "mp3", "audio/mp4": "m4a", "video/mp4": "mp4", "application/pdf": "pdf" };

/** Baja el adjunto, lo guarda en el R2 y lo une al mensaje. Nunca lanza. */
export async function guardarAdjunto(ctx: Ctx, canal: Canal, cred: Credenciales, m: Entrante, mensajeId: string): Promise<string | null> {
  try {
    const x = await traerAdjunto(canal, cred, m);
    if (!x || !x.datos.byteLength || x.datos.byteLength > MAX_ADJUNTO) return null;
    const mime = tipoSeguro(x.mime);
    const aid = `arc_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const clave = `chat/${aid}`;
    await ctx.r2.put(clave, x.datos, { httpMetadata: { contentType: mime } });
    const nombre = (m.archivo?.nombre ?? "").replace(/[^\p{L}\p{N}._ -]+/gu, "_").slice(0, 100) || `${claseDe(m.adjunto)}.${EXT[mime] ?? "bin"}`;
    await ctx.db.batch([
      ctx.db.prepare("INSERT INTO archivos (id, entidad, entidad_id, nombre, tipo_mime, tamano, clave_r2, subido_por, creado_en) VALUES (?, 'mensaje', ?, ?, ?, ?, ?, 'cliente', ?)").bind(aid, mensajeId, nombre, mime, x.datos.byteLength, clave, ctx.ahora),
      ctx.db.prepare("UPDATE mensajes SET archivo_id = ? WHERE id = ?").bind(aid, mensajeId),
    ]);
    return aid;
  } catch (err) {
    console.error("adjunto: no se pudo guardar", canal.tipo, err instanceof Error ? err.message : String(err));
    return null;
  }
}
