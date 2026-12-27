import type { Ctx } from "../nucleo/contexto";

/** Whisper en la cuenta de Cloudflare del sistema: la llave de la IA del negocio no recibe audio. */
const MODELO = "@cf/openai/whisper-large-v3-turbo";
const MAX_AUDIO = 6 * 1024 * 1024;

export function aBase64(datos: ArrayBuffer): string {
  return Buffer.from(datos).toString("base64");
}

/** Escribe lo que dice una nota de voz y lo deja junto al mensaje. null si no se pudo: la oye una persona. */
export async function transcribir(ctx: Pick<Ctx, "env" | "db" | "r2">, archivoId: string, mensajeId: string): Promise<string | null> {
  if (!ctx.env.AI) return null;
  try {
    const a = await ctx.db.prepare("SELECT clave_r2, tamano FROM archivos WHERE id = ?").bind(archivoId).first<{ clave_r2: string; tamano: number }>();
    if (!a || a.tamano > MAX_AUDIO) return null;
    const o = await ctx.r2.get(a.clave_r2);
    if (!o) return null;
    const r = (await ctx.env.AI.run(MODELO, { audio: aBase64(await o.arrayBuffer()), language: "es", vad_filter: true })) as { text?: string };
    const texto = (r.text ?? "").trim().slice(0, 3000);
    if (!texto) return null;
    await ctx.db.prepare("UPDATE mensajes SET transcripcion = ? WHERE id = ?").bind(texto, mensajeId).run();
    return texto;
  } catch (err) {
    console.error("nota de voz: no se pudo escribir", err instanceof Error ? err.message : String(err));
    return null;
  }
}
