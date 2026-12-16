import { z } from "zod";
import type { Ctx } from "../nucleo/contexto";
import { id as nuevoId } from "../nucleo/db";
import { leerEmpresa, moduloEncendido, type Empresa } from "../nucleo/empresa";
import { ErrorUsuario } from "../nucleo/errores";
import { anotar } from "../nucleo/bitacora";
import { esSensible, type Accion } from "./registro";
import { CATALOGO } from "./catalogo";
import { frenoPuesto } from "./sistema";
import { despacharAvisosTelegram } from "./conexiones";
import { sentenciaAviso } from "../nucleo/avisos";
import { asentarPendientes } from "../contabilidad/motor";

export type Resultado<S = unknown> =
  | { ok: true; datos: S }
  | { ok: true; porConfirmar: { id: string; resumen: string } }
  | { ok: false; codigo: ErrorUsuario["codigo"] | "error"; mensaje: string; campos?: Record<string, string> };

/** 72 horas para aprobar algo sensible; después vence solo. */
export const VIGENCIA_CONFIRMACION_MS = 72 * 3600_000;

export function buscarAccion(id: string): Accion | undefined {
  return CATALOGO.find((a) => a.id === id);
}

/** ¿Puede esta persona (por este canal) ver y pedir esta acción? */
export function accionPermitida(a: Accion, ctx: Pick<Ctx, "usuario" | "canal">, e: Empresa): boolean {
  if (!a.roles.includes(ctx.usuario.rol)) return false;
  if (!moduloEncendido(e, a.modulo)) return false;
  if (a.disponibleSi && !a.disponibleSi(e)) return false;
  if (a.soloPanel && ctx.canal !== "panel" && !(a.tambienTelegram && ctx.canal === "telegram")) return false;
  return true;
}

export function accionesPara(ctx: Pick<Ctx, "usuario" | "canal">, e: Empresa): Accion[] {
  return CATALOGO.filter((a) => accionPermitida(a, ctx, e));
}

function camposDeZod(err: z.ZodError): Record<string, string> {
  const c: Record<string, string> = {};
  for (const i of err.issues) {
    const k = i.path.join(".") || "_";
    if (!c[k]) c[k] = traducir(i);
  }
  return c;
}

function traducir(i: z.core.$ZodIssue): string {
  if (i.code === "too_small") return "Falta este dato o es muy corto.";
  if (i.code === "too_big") return "Es demasiado largo.";
  if (i.code === "invalid_type") return i.input === undefined ? "Falta este dato." : "Este dato no tiene el formato correcto.";
  if (i.code === "invalid_value") return "Ese valor no es una de las opciones.";
  return i.message;
}

/**
 * La única puerta para hacer algo en el sistema.
 *
 * `confirmada`: la usa SOLO la aprobación de una persona (panel/Telegram)
 * para ejecutar algo sensible que antes quedó por confirmar.
 */
export async function ejecutarAccion(
  ctx: Ctx,
  idAccion: string,
  argumentos: unknown,
  opciones: { confirmada?: boolean; motivo?: string } = {},
): Promise<Resultado> {
  const a = buscarAccion(idAccion);
  if (!a) return { ok: false, codigo: "no_encontrado", mensaje: `No existe la acción ${idAccion}.` };

  const empresa = await leerEmpresa(ctx.db);
  if (!a.roles.includes(ctx.usuario.rol)) {
    return { ok: false, codigo: "prohibido", mensaje: "Su rol no permite hacer esto." };
  }
  if (!moduloEncendido(empresa, a.modulo)) {
    return { ok: false, codigo: "apagado", mensaje: "Ese módulo está apagado en esta empresa. Se enciende en Ajustes." };
  }
  if (a.disponibleSi && !a.disponibleSi(empresa)) {
    return { ok: false, codigo: "apagado", mensaje: "Esto no aplica con el modo actual de la empresa." };
  }
  if (a.soloPanel && ctx.canal !== "panel" && !(a.tambienTelegram && ctx.canal === "telegram") && !opciones.confirmada) {
    return { ok: false, codigo: "prohibido", mensaje: "Esto solo se puede hacer desde el panel, por una persona." };
  }

  // Freno de emergencia: con el freno puesto, el agente y MCP solo leen.
  // (Una persona en su Telegram vinculado no es una máquina: puede aprobar.)
  const esPersona = ctx.canal === "panel" || (ctx.canal === "telegram" && !!a.tambienTelegram);
  const pideMaquinaAntes = !esPersona || ctx.usuario.rol === "agente";
  if (a.escribe && pideMaquinaAntes && !opciones.confirmada && frenoPuesto(empresa)) {
    return { ok: false, codigo: "bloqueado", mensaje: "El freno de emergencia está puesto: por ahora nada se cambia desde aquí. Una persona lo quita en Ajustes." };
  }

  const p = a.entrada.safeParse(argumentos ?? {});
  if (!p.success) {
    const campos = camposDeZod(p.error);
    const primero = Object.entries(campos)[0];
    return { ok: false, codigo: "invalido", mensaje: primero ? `${primero[0]}: ${primero[1]}` : "Datos inválidos.", campos };
  }

  const pideMaquina = pideMaquinaAntes;
  if (esSensible(a, empresa) && pideMaquina && !opciones.confirmada) {
    const id = nuevoId("cnf");
    // Se guarda lo que se PIDIÓ, no lo ya transformado: al aprobarse vuelve a
    // pasar por la validación, y un monto ya en centavos se leería como dólares.
    const resumen = a.resumen ? a.resumen(p.data) : a.titulo;
    await ctx.db
      .prepare(
        `INSERT INTO acciones_por_confirmar (id, accion, argumentos, resumen, pedida_por, quien, canal, creada_en, vence_en)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, a.id, JSON.stringify(argumentos ?? {}), resumen, ctx.usuario.id, ctx.usuario.nombre, ctx.canal, ctx.ahora, ctx.ahora + VIGENCIA_CONFIRMACION_MS)
      .run();
    await anotar(ctx, { entidad: "por_confirmar", entidadId: id, accion: "pedida", despues: { accion: a.id, resumen } });
    // Le avisa a Gerencia; por Telegram le llega con los botones Aprobar / Rechazar.
    const por = ctx.canal === "agente" ? `el agente, para ${ctx.usuario.nombre}` : `${ctx.usuario.nombre} por ${ctx.canal.toUpperCase()}`;
    await sentenciaAviso(ctx, { para: ["gerencia", "administrador"], tipo: "por_confirmar", texto: `Por confirmar: ${resumen}. Lo pidió ${por}.`, enlace: "/ajustes/por-confirmar", entidad: "por_confirmar", entidadId: id }).run();
    await despacharAvisosTelegram(ctx).catch(() => 0);
    return { ok: true, porConfirmar: { id, resumen } };
  }

  try {
    const datos = await a.ejecutar(ctx, p.data, empresa);
    // Los avisos que dejó la acción salen también por Telegram (si la empresa lo conectó).
    if (a.escribe) {
      // La contabilidad se asienta sola con cada cambio (y cada noche, por si acaso).
      await asentarPendientes(ctx).catch((err) => console.error("contabilidad: la pasada falló", err));
      await despacharAvisosTelegram(ctx).catch(() => 0);
    }
    return { ok: true, datos };
  } catch (e) {
    if (e instanceof ErrorUsuario) return { ok: false, codigo: e.codigo, mensaje: e.message };
    const msg = e instanceof Error ? e.message : String(e);
    if (/UNIQUE constraint failed: contactos\.celular/.test(msg)) {
      return { ok: false, codigo: "conflicto", mensaje: "Ya hay un contacto con ese celular. Búsquelo antes de crear otro." };
    }
    if (/UNIQUE constraint failed: usuarios\.correo/.test(msg)) {
      return { ok: false, codigo: "conflicto", mensaje: "Ya hay un usuario con ese correo." };
    }
    if (/UNIQUE constraint failed/.test(msg)) {
      return { ok: false, codigo: "conflicto", mensaje: "Ya existe un registro con ese mismo dato único (código o código de barras)." };
    }
    console.error(`acción ${a.id} falló`, e);
    return { ok: false, codigo: "error", mensaje: "Algo falló al hacerlo. Ya quedó anotado; intente de nuevo." };
  }
}

/** Para una acción que debe existir y funcionar: devuelve los datos o lanza. */
export async function hacer<S>(ctx: Ctx, idAccion: string, argumentos: unknown, opciones: { confirmada?: boolean } = {}): Promise<S> {
  const r = await ejecutarAccion(ctx, idAccion, argumentos, opciones);
  if (!r.ok) throw new ErrorUsuario(r.mensaje, r.codigo === "error" ? "invalido" : r.codigo);
  if ("porConfirmar" in r) throw new ErrorUsuario(`Quedó por confirmar: ${r.porConfirmar.resumen}`, "conflicto");
  return r.datos as S;
}
