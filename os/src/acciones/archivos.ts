import { z } from "zod";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import { ErrorUsuario } from "../nucleo/errores";
import { uno } from "../nucleo/db";

/** Lo que se puede subir como respaldo de un gasto o un cobro: fotos y PDF. */
export const TIPOS_RESPALDO = ["image/jpeg", "image/png", "image/webp", "image/heic", "application/pdf"];
export const MAX_RESPALDO = 5_000_000;

/** Guarda un archivo en el R2 de la empresa y lo anota. Devuelve su id. */
export async function guardarArchivo(ctx: Ctx, o: { nombre: string; tipo: string; datos: ArrayBuffer; carpeta: string }): Promise<string> {
  if (!TIPOS_RESPALDO.includes(o.tipo)) throw new ErrorUsuario("Suba una foto (JPG, PNG, WEBP, HEIC) o un PDF.");
  if (o.datos.byteLength > MAX_RESPALDO) throw new ErrorUsuario("El archivo pesa más de 5 MB.");
  if (o.datos.byteLength === 0) throw new ErrorUsuario("El archivo está vacío.");
  const aid = `arc_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const clave = `${o.carpeta}/${aid}`;
  await ctx.r2.put(clave, o.datos, { httpMetadata: { contentType: o.tipo } });
  await ctx.db
    .prepare("INSERT INTO archivos (id, nombre, tipo_mime, tamano, clave_r2, subido_por, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(aid, o.nombre.slice(0, 120) || "archivo", o.tipo, o.datos.byteLength, clave, ctx.usuario.id, ctx.ahora)
    .run();
  return aid;
}

export interface FilaArchivo {
  id: string;
  entidad: string | null;
  entidad_id: string | null;
  nombre: string;
  tipo_mime: string;
  tamano: number;
  clave_r2: string;
}

export const verArchivo = (db: D1Database, aid: string) => uno<FilaArchivo>(db, "SELECT * FROM archivos WHERE id = ?", aid);

export const accionesArchivos = [
  accion({
    id: "archivos.subir",
    modulo: "inicio",
    titulo: "Subir un respaldo (foto o PDF)",
    descripcion: "Sube la foto de un recibo o un comprobante (JPG, PNG, WEBP, HEIC o PDF; hasta 5 MB) en base64. Devuelve archivo_id para usarlo en gastos.registrar.",
    roles: ["vendedor", "caja", "contador", "gerencia", "administrador", "agente"],
    escribe: true,
    entrada: z.object({
      nombre: z.string().trim().min(1).max(120),
      tipo_mime: z.string().min(3).max(60),
      base64: z.string().min(4).max(7_000_000),
    }),
    ejecutar: async (ctx, e) => {
      let bytes: Uint8Array;
      try {
        const bin = atob(e.base64.replace(/^data:[^,]+,/, ""));
        bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
      } catch {
        throw new ErrorUsuario("El contenido no es base64 válido.");
      }
      const aid = await guardarArchivo(ctx, { nombre: e.nombre, tipo: e.tipo_mime, datos: bytes.buffer as ArrayBuffer, carpeta: "respaldos" });
      return { archivo_id: aid };
    },
  }),
];
