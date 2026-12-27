import { z } from "zod";
import type { Ctx } from "../nucleo/contexto";
import { id as nuevoId } from "../nucleo/db";
import { enPausa, leerEmpresa, moduloEncendido, type Empresa } from "../nucleo/empresa";
import { ID_SOPORTE } from "../nucleo/plan";
import { ErrorUsuario } from "../nucleo/errores";
import { anotar } from "../nucleo/bitacora";
import { esSensible, type Accion } from "./registro";
import { CATALOGO } from "./catalogo";
import { frenoPuesto } from "./sistema";
import { despacharAvisos } from "./conexiones";
import { sentenciaAviso } from "../nucleo/avisos";
import { asentarPendientes, faltaAsentar } from "../contabilidad/motor";
import { sha256 } from "../seguridad/cripto";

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
export function accionPermitida(a: Accion, ctx: Pick<Ctx, "usuario" | "canal" | "empresa">, e: Empresa): boolean {
  if (!a.roles.includes(ctx.usuario.rol)) return false;
  if (!moduloEncendido(e, a.modulo)) return false;
  if (a.soloPlataforma && !ctx.empresa.plataforma) return false;
  if (a.disponibleSi && !a.disponibleSi(e)) return false;
  if (a.soloPanel && ctx.canal !== "panel" && !(a.tambienTelegram && ctx.canal === "telegram")) return false;
  return true;
}

export function accionesPara(ctx: Pick<Ctx, "usuario" | "canal" | "empresa">, e: Empresa): Accion[] {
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

/** Lo que la cuenta de Soporte no puede hacer aunque entre con permiso. */
const VEDADO_A_SOPORTE = /^(usuarios\.|llaves\.|cuenta\.(?!ver$|vista$|apariencia$)|seguridad\.|aprobaciones\.ajustar$|por_confirmar\.(?!listar$)|soporte\.(permitir|negar)_entrada$|oauth\.)/;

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

  if (a.soloPlataforma && !ctx.empresa.plataforma) return { ok: false, codigo: "no_encontrado", mensaje: `No existe la acción ${idAccion}.` };

  const empresa = ctx.leida ?? (await leerEmpresa(ctx.db));
  if (!a.roles.includes(ctx.usuario.rol)) {
    return { ok: false, codigo: "prohibido", mensaje: "Su rol no permite hacer esto." };
  }
  // Soporte entra a ayudar, no a mandar: no toca personas, llaves, la seguridad ni sus propios permisos.
  const esSoporte = ctx.usuario.id === ID_SOPORTE;
  if (esSoporte && VEDADO_A_SOPORTE.test(a.id)) {
    return { ok: false, codigo: "prohibido", mensaje: "Eso lo hace una persona del negocio, no Soporte." };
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

  // En pausa por falta de pago: se ve y se descarga todo; lo único que se puede hacer es pedir ayuda y cuidar la cuenta.
  if (a.escribe && enPausa(empresa) && !ctx.empresa.plataforma && !SIGUE_EN_PAUSA.test(a.id)) {
    return { ok: false, codigo: "bloqueado", mensaje: `${empresa.servicio_texto || "Su servicio está en pausa."} Por ahora no se puede cambiar nada. Si necesita algo, escriba en Ajustes › Soporte.` };
  }

  // Freno de emergencia: con el freno puesto, el agente y MCP solo leen.
  // (Una persona en su Telegram vinculado no es una máquina: puede aprobar.)
  const esPersona = ctx.canal === "panel" || (ctx.canal === "telegram" && !!a.tambienTelegram);
  // Lo sensible que pida Soporte queda por confirmar: lo aprueba una persona del negocio.
  const pideMaquinaAntes = !esPersona || ctx.usuario.rol === "agente" || esSoporte;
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
    const resumen = (a.resumenCon ? await a.resumenCon(ctx, p.data).catch(() => null) : null) ?? (a.resumen ? a.resumen(p.data) : a.titulo);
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
    await despacharAvisos(ctx).catch(() => 0);
    return { ok: true, porConfirmar: { id, resumen } };
  }

  // El candado del doble toque: la segunda orden igual no pasa de aquí.
  const huella = a.sinRepetir ? await huellaDeOrden(ctx, a.id, argumentos) : null;
  if (huella && !(await tomarTurno(ctx, huella, a))) {
    return { ok: false, codigo: "conflicto", mensaje: `Eso mismo se acaba de hacer hace un momento, así que no lo repetí. Si de verdad es otro igual, espere ${a.sinRepetir! >= 60 ? "un minuto" : `${a.sinRepetir} segundos`} y vuelva a hacerlo.` };
  }

  try {
    // La contabilidad se lee siempre al día, aunque la última pasada siga corriendo.
    if (!a.escribe && LEE_LIBROS.has(a.modulo) && (await faltaAsentar(ctx.db))) await asentarPendientes(ctx).catch((err) => console.error("contabilidad: la pasada falló", err));
    if (a.escribe) ctx.leida = undefined;
    const datos = await a.ejecutar(ctx, p.data, empresa);
    // Lo aprobado corre dentro de otra acción (la que aprueba): el cierre lo hace esa, una sola vez.
    if (a.escribe && !opciones.confirmada) {
      const cierre = cerrar(ctx, a.asienta ?? !SIN_LIBROS.has(a.modulo));
      if (ctx.despues) ctx.despues(cierre);
      else await cierre;
    }
    return { ok: true, datos };
  } catch (e) {
    // No se hizo: el candado se suelta para que pueda corregir y volver a mandar.
    if (huella) await ctx.db.prepare("DELETE FROM ordenes_recientes WHERE huella = ?").bind(huella).run().catch(() => null);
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

const SIGUE_EN_PAUSA = /^(soporte\.|cuenta\.|llaves\.revocar$|respaldos\.|avisos\.|usuarios\.activar$)/;

/** Módulos que no mueven dinero: después de ellos no hay asientos que pasar. */
const SIN_LIBROS = new Set(["inicio", "contactos", "crm", "conocimiento", "marketing", "agente", "articulos", "estadisticas", "ajustes"]);
const LEE_LIBROS = new Set(["contabilidad", "estadisticas"]);

/** Lo que va después de contestar: los asientos (si tocó dinero) y los avisos por Telegram. */
async function cerrar(ctx: Ctx, asienta: boolean): Promise<void> {
  // Se asienta solo con cada cambio (y cada noche, completo, por si acaso).
  if (asienta) await asentarPendientes(ctx).catch((err) => console.error("contabilidad: la pasada falló", err));
  // En la agencia, un pago recibido reactiva solo al negocio que estaba en pausa.
  if (asienta && ctx.empresa.plataforma) await (await import("../plataforma/alquiler")).cuidarAlquiler(ctx).catch((err) => console.error("alquiler: la revisión falló", err));
  await despacharAvisos(ctx).catch(() => 0);
}

const huellaDeOrden = (ctx: Ctx, accion: string, args: unknown) => sha256(`${ctx.usuario.id}|${accion}|${JSON.stringify(args ?? {})}`);

/** true si esta orden no se hizo hace un momento. Un solo INSERT: vale también si llegan dos a la vez. */
async function tomarTurno(ctx: Ctx, huella: string, a: Accion): Promise<boolean> {
  const r = await ctx.db
    .prepare(
      `INSERT INTO ordenes_recientes (huella, accion, en) VALUES (?, ?, ?)
       ON CONFLICT (huella) DO UPDATE SET en = excluded.en WHERE excluded.en - ordenes_recientes.en >= ?`,
    )
    .bind(huella, a.id, ctx.ahora, a.sinRepetir! * 1000)
    .run();
  return (r.meta.changes ?? 0) > 0;
}

/** Para una acción que debe existir y funcionar: devuelve los datos o lanza. */
export async function hacer<S>(ctx: Ctx, idAccion: string, argumentos: unknown, opciones: { confirmada?: boolean } = {}): Promise<S> {
  const r = await ejecutarAccion(ctx, idAccion, argumentos, opciones);
  if (!r.ok) throw new ErrorUsuario(r.mensaje, r.codigo === "error" ? "invalido" : r.codigo);
  if ("porConfirmar" in r) throw new ErrorUsuario(`Quedó por confirmar: ${r.porConfirmar.resumen}`, "conflicto");
  return r.datos as S;
}
