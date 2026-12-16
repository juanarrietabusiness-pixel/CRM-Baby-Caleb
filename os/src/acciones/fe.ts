import { z } from "zod";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import { jsonSeguro, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { cifrar } from "../seguridad/cripto";
import { NOMBRE_PROVEEDOR_FE, PROVEEDORES_FE, ajustesFe, pacDe, type DocumentoFe } from "../fe/pac";
import { facturaCompleta, verFactura, type Factura } from "./facturacion";

/**
 * Manda al PAC una factura o nota de crédito ya publicada. Nunca deshace la
 * publicación: si el PAC no responde o la rechaza, el documento sigue siendo
 * un comprobante y se puede reintentar.
 */
export async function emitirFe(ctx: Ctx, emp: Empresa, f: Factura) {
  const a = ajustesFe(emp.ajustes.fe);
  const pac = pacDe(a);
  if (!pac) throw new ErrorUsuario("La factura electrónica está apagada (Ajustes › Factura electrónica). El documento sale como comprobante.", "apagado");
  if (f.estado !== "publicada") throw new ErrorUsuario("Solo se envía a la DGI un documento publicado.", "conflicto");
  if (f.cufe) throw new ErrorUsuario(`Ese documento ya tiene CUFE (${f.cufe}).`, "conflicto");
  const receptor = jsonSeguro<{ nombre?: string; ruc?: string | null; dv?: string | null }>(f.receptor, {});
  let referencia: string | null = null;
  if (f.tipo === "nota_credito" && f.factura_origen_id) {
    referencia = (await uno<{ cufe: string | null }>(ctx.db, "SELECT cufe FROM facturas WHERE id = ?", f.factura_origen_id))?.cufe ?? null;
  }
  const doc: DocumentoFe = {
    id: f.id,
    tipo: f.tipo,
    numero: f.numero ?? "",
    fecha: f.fecha,
    total: f.total,
    itbms: f.itbms,
    emisor: { ruc: emp.ruc, dv: emp.dv, nombre: emp.nombre },
    receptor: { nombre: receptor.nombre ?? "", ruc: receptor.ruc ?? null, dv: receptor.dv ?? null },
    referencia_cufe: referencia,
  };
  const r = await pac.emitir(doc);
  if (r.ok) {
    await ctx.db.batch([
      ctx.db
        .prepare("UPDATE facturas SET fe_estado = ?, cufe = ?, fe_detalle = ?, actualizada_en = ? WHERE id = ? AND cufe IS NULL")
        .bind(r.estado, r.cufe, JSON.stringify({ ...r.detalle, protocolo: r.protocolo }), ctx.ahora, f.id),
      sentenciaBitacora(ctx, { entidad: "factura", entidadId: f.id, accion: "fe_emitida", despues: { proveedor: pac.nombre, estado: r.estado, cufe: r.cufe } }),
    ]);
  } else {
    await ctx.db.batch([
      ctx.db
        .prepare("UPDATE facturas SET fe_estado = ?, fe_detalle = ?, actualizada_en = ? WHERE id = ? AND cufe IS NULL")
        .bind(r.estado, JSON.stringify({ proveedor: pac.nombre, mensaje: r.mensaje, intento: new Date(ctx.ahora).toISOString() }), ctx.ahora, f.id),
      sentenciaBitacora(ctx, { entidad: "factura", entidadId: f.id, accion: "fe_no_emitida", despues: { proveedor: pac.nombre, estado: r.estado, mensaje: r.mensaje } }),
    ]);
  }
  return { ok: r.ok, mensaje: r.ok ? (r.estado === "simulada" ? "CUFE simulado: sin validez ante la DGI." : "Autorizada por la DGI.") : r.mensaje, factura: await facturaCompleta(ctx.db, (await verFactura(ctx.db, f.id))!) };
}

/** Lo que se hace al publicar, si la empresa lo tiene en automático. Nunca falla la publicación. */
export async function emitirSiAutomatico(ctx: Ctx, emp: Empresa, fid: string): Promise<void> {
  const a = ajustesFe(emp.ajustes.fe);
  if (a.proveedor === "ninguno" || !a.automatico) return;
  const f = await verFactura(ctx.db, fid);
  if (!f || f.estado !== "publicada" || f.cufe) return;
  try {
    await emitirFe(ctx, emp, f);
  } catch (e) {
    console.warn(`factura electrónica de ${fid} no salió`, e);
  }
}

/** Al anular un documento con CUFE, se avisa al PAC. */
export async function anularFe(ctx: Ctx, emp: Empresa, fid: string, motivo: string): Promise<void> {
  const f = await verFactura(ctx.db, fid);
  if (!f?.cufe) return;
  const pac = pacDe(ajustesFe(emp.ajustes.fe));
  if (!pac) return;
  const r = await pac.anular({ id: f.id, tipo: f.tipo, numero: f.numero ?? "", fecha: f.fecha, total: f.total, itbms: f.itbms, emisor: { ruc: emp.ruc, dv: emp.dv, nombre: emp.nombre }, receptor: { nombre: "", ruc: null, dv: null }, cufe: f.cufe }, motivo).catch((e) => ({ ok: false, mensaje: String(e) }));
  const detalle = { ...jsonSeguro<Record<string, unknown>>(f.fe_detalle, {}), anulacion: { ok: r.ok, mensaje: r.mensaje, fecha: new Date(ctx.ahora).toISOString() } };
  await ctx.db.prepare("UPDATE facturas SET fe_detalle = ?, actualizada_en = ? WHERE id = ?").bind(JSON.stringify(detalle), ctx.ahora, f.id).run();
}

export function estadoFe(emp: Empresa) {
  const a = ajustesFe(emp.ajustes.fe);
  return {
    proveedor: a.proveedor,
    proveedor_texto: NOMBRE_PROVEEDOR_FE[a.proveedor],
    ambiente: a.ambiente,
    automatico: a.automatico,
    tiene_credenciales: !!a.credenciales,
    ruc_listo: !!emp.ruc && !!emp.dv,
    validez_fiscal: a.proveedor === "facturafacil" || a.proveedor === "thefactory",
    nota:
      a.proveedor === "ninguno"
        ? "Sin factura electrónica: cada documento sale como comprobante, con su número sin huecos."
        : a.proveedor === "simulado"
          ? "Simulado: cada documento recibe un CUFE que empieza con SIM. Sirve para probar; no tiene validez ante la DGI."
          : `Conector de ${NOMBRE_PROVEEDOR_FE[a.proveedor]}: listo para conectar en cuanto lleguen las credenciales y la documentación del PAC.`,
  };
}

export const accionesFe = [
  accion({
    id: "fe.estado",
    modulo: "facturacion",
    titulo: "Estado de la factura electrónica",
    descripcion: "Con qué PAC sale la factura electrónica (ninguno, simulado, Factura Fácil o The Factory HKA), en qué ambiente, si se envía sola al publicar y si faltan credenciales. Nunca devuelve las credenciales.",
    roles: ["caja", "contador", "gerencia", "administrador", "agente"],
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => {
      const pendientes = await uno<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM facturas WHERE estado = 'publicada' AND cufe IS NULL AND fe_estado IN ('sin_enviar', 'rechazada')");
      return { ...estadoFe(emp), sin_cufe: pendientes?.n ?? 0 };
    },
  }),
  accion({
    id: "fe.configurar",
    modulo: "facturacion",
    titulo: "Configurar la factura electrónica",
    descripcion:
      "Escoge el PAC (ninguno, simulado, facturafacil, thefactory), el ambiente (pruebas o produccion) y si se envía sola al publicar. Las credenciales del PAC (usuario, clave, token) solo se escriben en el panel, nunca por MCP.",
    roles: ["gerencia", "administrador"],
    escribe: true,
    entrada: z.object({
      proveedor: z.enum(PROVEEDORES_FE),
      ambiente: z.enum(["pruebas", "produccion"]).optional(),
      automatico: z.boolean().optional(),
      usuario: z.string().trim().max(200).optional(),
      clave: z.string().max(500).optional(),
      token: z.string().max(2000).optional(),
      quitar_credenciales: z.boolean().optional(),
    }),
    ejecutar: async (ctx, e, emp) => {
      const secretos = Object.fromEntries(Object.entries({ usuario: e.usuario, clave: e.clave, token: e.token }).filter(([, v]) => v !== undefined && v !== ""));
      if (Object.keys(secretos).length && ctx.canal !== "panel") throw new ErrorUsuario("Las credenciales del PAC se escriben solo en el panel (Ajustes › Factura electrónica), nunca por aquí.", "prohibido");
      const antes = ajustesFe(emp.ajustes.fe);
      if (e.proveedor !== "simulado" && e.proveedor !== "ninguno" && (e.ambiente ?? antes.ambiente) === "produccion" && !emp.ruc) {
        throw new ErrorUsuario("Para producción hace falta el RUC y DV de la empresa (Ajustes › General).");
      }
      let credenciales = antes.credenciales ?? null;
      if (e.quitar_credenciales) credenciales = null;
      else if (Object.keys(secretos).length) credenciales = await cifrar(JSON.stringify(secretos), ctx.env.OS_MASTER_KEY);
      const nuevo = { proveedor: e.proveedor, ambiente: e.ambiente ?? antes.ambiente, automatico: e.automatico ?? antes.automatico, credenciales };
      const ajustes = { ...emp.ajustes, fe: nuevo };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify(ajustes), ctx.ahora),
        sentenciaBitacora(ctx, {
          entidad: "empresa",
          entidadId: "1",
          accion: "factura_electronica",
          antes: { proveedor: antes.proveedor, ambiente: antes.ambiente, automatico: antes.automatico, credenciales: !!antes.credenciales },
          despues: { proveedor: nuevo.proveedor, ambiente: nuevo.ambiente, automatico: nuevo.automatico, credenciales: !!credenciales },
        }),
      ]);
      return estadoFe({ ...emp, ajustes });
    },
  }),
  accion({
    id: "facturas.emitir_fe",
    modulo: "facturacion",
    titulo: "Enviar a la DGI (factura electrónica)",
    descripcion: "Manda al PAC una factura o nota de crédito publicada que aún no tiene CUFE (o que fue rechazada) y guarda el CUFE que devuelve. Sin CUFE sigue siendo comprobante.",
    roles: ["caja", "gerencia", "administrador", "agente"],
    escribe: true,
    entrada: z.object({ id: z.string().min(3) }),
    ejecutar: async (ctx, e, emp) => {
      const f = await verFactura(ctx.db, e.id);
      if (!f) throw new ErrorUsuario("No encontré esa factura.", "no_encontrado");
      return emitirFe(ctx, emp, f);
    },
  }),
];
