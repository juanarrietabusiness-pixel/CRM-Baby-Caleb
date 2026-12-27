import { z } from "zod";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import { leerEmpresa } from "../nucleo/empresa";
import { bytesDeBase64, type Adjunto } from "../nucleo/adjuntos";
import { ErrorUsuario } from "../nucleo/errores";
import { MANDAN } from "../nucleo/roles";
import { uno } from "../nucleo/db";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { paletaDeArchivo, paletaDePixeles } from "../nucleo/paleta";
import { firmarEnlace } from "../seguridad/enlaces";
import { pdfCotizacion, pdfFactura } from "../ui/pdf";
import { VEN, exigirFactura, facturaCompleta } from "./facturacion";
import { ventaCompleta, type Venta } from "./ventas";
import { sentenciaPaleta } from "./marca";
import { verArchivo, type FilaArchivo } from "./archivos";
import { CRM, verConversacion } from "./conversaciones";

/** Los documentos y archivos que se pueden bajar: por pantalla, por MCP y por el agente. */

async function enlacePublico(ctx: Ctx, tipo: "fac" | "ven", id: string): Promise<string | null> {
  const origen = ctx.origen ?? (ctx.empresa.hosts[0] ? `https://${ctx.empresa.hosts[0]}` : null);
  return origen ? `${origen}/doc/${ctx.empresa.slug}/${await firmarEnlace(ctx.env.OS_MASTER_KEY, ctx.empresa.slug, tipo, id)}` : null;
}

async function bajar(ctx: Ctx, a: FilaArchivo): Promise<{ nombre: string; tipo: string; tamano: number; adjunto: Adjunto }> {
  const o = await ctx.r2.get(a.clave_r2);
  if (!o) throw new ErrorUsuario("Ese archivo ya no está guardado.", "no_encontrado");
  return { nombre: a.nombre, tipo: a.tipo_mime, tamano: a.tamano, adjunto: { nombre: a.nombre, tipo: a.tipo_mime, datos: new Uint8Array(await o.arrayBuffer()) } };
}

/** Quién puede ver un respaldo suelto. Lo que mandó un cliente por chat, solo quien manda o quien valida el cobro al que se unió. */
export async function puedeVerArchivo(ctx: Ctx, a: FilaArchivo): Promise<boolean> {
  const rol = ctx.usuario.rol;
  if (rol === "vendedor") return false;
  if (a.entidad !== "mensaje" || rol === "gerencia" || rol === "administrador") return true;
  return !!(await uno(ctx.db, "SELECT 1 AS si FROM cobros WHERE archivo_id = ?", a.id));
}

const TIPOS_LOGO = ["image/png", "image/jpeg", "image/svg+xml", "image/webp"];

/**
 * Guarda el logo y, junto con él, sus colores (la propuesta para el panel).
 * Los colores salen de los píxeles que redujo el navegador; sin ellos, el
 * servidor lee el PNG o el SVG. No cambia el color del panel: eso lo decide
 * la persona.
 */
export async function guardarLogo(ctx: Ctx, emp: Empresa, l: { nombre: string; tipo: string; bytes: Uint8Array; pixeles?: Uint8Array | null }): Promise<string> {
  if (!TIPOS_LOGO.includes(l.tipo)) throw new ErrorUsuario("El logo debe ser PNG, JPG, SVG o WEBP.");
  if (!l.bytes.length) throw new ErrorUsuario("El archivo está vacío.");
  if (l.bytes.length > 1_000_000) throw new ErrorUsuario("El logo pesa más de 1 MB.");
  const aid = `arc_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const clave = `marca/${aid}`;
  await ctx.r2.put(clave, l.bytes, { httpMetadata: { contentType: l.tipo } });
  const paleta = l.pixeles ? paletaDePixeles(l.pixeles) : await paletaDeArchivo(l.bytes, l.tipo).catch(() => null);
  await ctx.db.batch([
    ...(paleta ? [sentenciaPaleta(ctx, emp, aid, paleta)] : []),
    ctx.db.prepare("INSERT INTO archivos (id, entidad, entidad_id, nombre, tipo_mime, tamano, clave_r2, subido_por, creado_en) VALUES (?, 'empresa', '1', ?, ?, ?, ?, ?, ?)").bind(aid, l.nombre.slice(0, 120), l.tipo, l.bytes.length, clave, ctx.usuario.id, ctx.ahora),
    ctx.db.prepare("UPDATE empresa SET logo_archivo = ?, actualizada_en = ? WHERE id = 1").bind(aid, ctx.ahora),
    sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "logo", despues: { archivo: aid } }),
  ]);
  return aid;
}

const ID = z.object({ id: z.string().min(3) });

export const accionesDocumentos = [
  accion({
    id: "facturas.pdf",
    modulo: "facturacion",
    titulo: "Descargar una factura en PDF",
    descripcion: "El PDF de una factura o nota de crédito ya emitida, y el enlace para mandárselo al cliente. No le escribe a nadie.",
    roles: VEN,
    escribe: false,
    entrada: ID,
    ejecutar: async (ctx, e, emp) => {
      const f = await exigirFactura(ctx, e.id);
      if (f.estado === "borrador" || f.estado === "descartada") throw new ErrorUsuario("Un borrador no tiene PDF: primero hay que emitir la factura.", "conflicto");
      const nombre = `${f.tipo === "nota_credito" ? "Nota-de-credito" : "Factura"}-${f.numero ?? f.id}.pdf`;
      return { nombre, enlace: await enlacePublico(ctx, "fac", f.id), adjunto: { nombre, tipo: "application/pdf", datos: await pdfFactura(emp, await facturaCompleta(ctx.db, f), ctx.db, ctx.r2) } satisfies Adjunto };
    },
  }),
  accion({
    id: "ventas.pdf",
    modulo: "ventas",
    titulo: "Descargar una cotización en PDF",
    descripcion: "El PDF de una cotización o venta, y el enlace para mandárselo al cliente. No le escribe a nadie.",
    roles: VEN,
    escribe: false,
    entrada: ID,
    ejecutar: async (ctx, e, emp) => {
      const v = await uno<Venta>(ctx.db, "SELECT * FROM ventas WHERE id = ? OR numero = ?", e.id, e.id);
      if (!v) throw new ErrorUsuario("No encontré esa venta.", "no_encontrado");
      const nombre = `${v.estado === "cotizacion" || v.estado === "enviada" ? "Cotizacion" : "Pedido"}-${v.numero}.pdf`;
      return { nombre, enlace: await enlacePublico(ctx, "ven", v.id), adjunto: { nombre, tipo: "application/pdf", datos: await pdfCotizacion(emp, await ventaCompleta(ctx.db, v), ctx.db, ctx.r2) } satisfies Adjunto };
    },
  }),
  accion({
    id: "archivos.ver",
    modulo: "inicio",
    titulo: "Ver un archivo guardado",
    descripcion: "Devuelve la foto o el PDF de un recibo o comprobante (archivo_id de un gasto o un cobro). Lo que mandó un cliente por chat se ve con conversaciones.archivo.",
    roles: ["caja", "contador", "gerencia", "administrador", "agente"],
    escribe: false,
    entrada: ID,
    ejecutar: async (ctx, e) => {
      const a = await verArchivo(ctx.db, e.id);
      if (!a || !(await puedeVerArchivo(ctx, a))) throw new ErrorUsuario("No encontré ese archivo.", "no_encontrado");
      return bajar(ctx, a);
    },
  }),
  accion({
    id: "conversaciones.archivo",
    modulo: "crm",
    titulo: "Ver una foto o un audio del chat",
    descripcion: "Devuelve la foto, el audio o el documento que viajó en una conversación (archivo_id de un mensaje de conversaciones.ver).",
    roles: CRM,
    escribe: false,
    entrada: z.object({ conversacion_id: z.string().min(3), archivo_id: z.string().min(3) }),
    ejecutar: async (ctx, e) => {
      const k = await verConversacion(ctx, e.conversacion_id);
      const suyo = await uno(ctx.db, "SELECT 1 AS si FROM mensajes WHERE conversacion_id = ? AND archivo_id = ? LIMIT 1", k.id, e.archivo_id);
      const a = suyo ? await verArchivo(ctx.db, e.archivo_id) : null;
      if (!a) throw new ErrorUsuario("Ese archivo no es de esta conversación.", "no_encontrado");
      return bajar(ctx, a);
    },
  }),
  accion({
    id: "marca.poner_logo",
    modulo: "ajustes",
    titulo: "Poner el logo de la empresa",
    descripcion: "Cambia el logo (PNG, JPG, SVG o WEBP; hasta 1 MB) en base64. Saca sus colores y los propone, sin cambiar el color del panel.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({ nombre: z.string().trim().min(1).max(120), tipo_mime: z.enum(TIPOS_LOGO as [string, ...string[]]), base64: z.string().min(4).max(1_400_000) }),
    ejecutar: async (ctx, e) => {
      const logo_archivo = await guardarLogo(ctx, await leerEmpresa(ctx.db), { nombre: e.nombre, tipo: e.tipo_mime, bytes: bytesDeBase64(e.base64) });
      return { logo_archivo, nota: "Los colores del logo se ven con marca.colores_del_logo." };
    },
  }),
];
