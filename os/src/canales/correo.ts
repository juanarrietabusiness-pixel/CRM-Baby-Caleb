import type { Ctx } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import { id as nuevoId } from "../nucleo/db";
import { correoValido } from "../nucleo/formatos";
import { descifrar } from "../seguridad/cripto";

/**
 * El correo que sale del sistema (comprobantes de pago, campañas).
 *
 * Como los canales de chat: arranca SIMULADO (se anota, no sale) hasta que la
 * empresa pone su proveedor en Ajustes › Correo. Hoy el proveedor es Resend
 * (resend.com): la llave va cifrada en la base y nunca se muestra.
 */
export interface AjustesCorreo {
  proveedor: "simulado" | "resend";
  remitente: string;
  llave: string | null;
}

export function ajustesCorreo(e: Pick<Empresa, "ajustes">): AjustesCorreo {
  const a = (e.ajustes.correo ?? {}) as Partial<AjustesCorreo>;
  return {
    proveedor: a.proveedor === "resend" ? "resend" : "simulado",
    remitente: typeof a.remitente === "string" ? a.remitente : "",
    llave: typeof a.llave === "string" && a.llave ? a.llave : null,
  };
}

export interface Correo {
  para: string;
  asunto: string;
  texto: string;
  entidad?: string;
  entidadId?: string;
}

export interface ResultadoCorreo {
  estado: "simulado" | "enviado" | "fallido";
  error?: string;
}

/** Manda (o simula) un correo y lo anota. Nunca lanza. */
export async function enviarCorreo(ctx: Ctx, emp: Pick<Empresa, "ajustes" | "nombre">, c: Correo): Promise<ResultadoCorreo> {
  const a = ajustesCorreo(emp);
  let r: ResultadoCorreo;
  if (!correoValido(c.para)) r = { estado: "fallido", error: "El correo de destino no es válido." };
  else if (a.proveedor === "simulado" || !a.llave || !a.remitente) r = { estado: "simulado" };
  else {
    try {
      const llave = await descifrar(a.llave, ctx.env.OS_MASTER_KEY);
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${llave}`, "content-type": "application/json" },
        body: JSON.stringify({ from: `${emp.nombre} <${a.remitente}>`, to: [c.para], subject: c.asunto, text: c.texto }),
      });
      if (res.ok) r = { estado: "enviado" };
      else {
        const d = (await res.json().catch(() => ({}))) as { message?: string };
        r = { estado: "fallido", error: d.message ?? `HTTP ${res.status}` };
      }
    } catch (err) {
      r = { estado: "fallido", error: err instanceof Error ? err.message.slice(0, 200) : "No se pudo conectar." };
    }
  }
  await ctx.db
    .prepare("INSERT INTO correos (id, para, asunto, entidad, entidad_id, estado, error, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(nuevoId("cor"), c.para.slice(0, 200), c.asunto.slice(0, 200), c.entidad ?? null, c.entidadId ?? null, r.estado, r.error ?? null, ctx.ahora)
    .run();
  return r;
}
