import type { z } from "zod";
import type { Ctx } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import type { Rol } from "../nucleo/roles";
import { exigeAprobacion, type GrupoAprobacion } from "../nucleo/aprobaciones";

/**
 * Una ACCIÓN es lo único que cambia o consulta datos del negocio.
 *
 * El panel, el servidor MCP, el agente y (más adelante) Telegram llaman a la
 * MISMA acción. Por eso "no hay pantalla sin su herramienta MCP": la pantalla
 * es un formulario que llama a una acción, y cada acción ya es una
 * herramienta. Los permisos, el módulo encendido, la validación, la bitácora y
 * la confirmación de lo sensible viven aquí una sola vez (ejecutar.ts), no
 * repartidos por las puertas.
 */
export interface Accion<E extends z.ZodType = z.ZodType, S = unknown> {
  /** "contactos.crear" — en MCP se llama "contactos_crear". */
  id: string;
  /** El módulo que debe estar encendido. */
  modulo: string;
  titulo: string;
  /** Lo que lee el modelo del otro lado de MCP y la Guía. Claro y concreto. */
  descripcion: string;
  roles: readonly Rol[];
  /** true si cambia algo (las de solo lectura no van a la bitácora). */
  escribe: boolean;
  /**
   * Lo sensible (publicar factura, registrar pago, mandar mensaje a un
   * cliente, cambiar precios en bloque…): si lo pide MCP o el agente, NO se
   * hace — queda por confirmar hasta que una persona lo apruebe en el panel o
   * por Telegram. Hecho por una persona en el panel, se hace.
   */
  sensible?: boolean;
  /**
   * Como `sensible`, pero lo decide cada empresa en Ajustes › Seguridad
   * (por defecto pide aprobación). Ver nucleo/aprobaciones.ts.
   */
  aprobacion?: GrupoAprobacion;
  /** Solo desde el panel (crear llaves, aprobar lo sensible). Nunca por MCP. */
  soloPanel?: boolean;
  /** Con `soloPanel`: también lo puede hacer una persona desde su Telegram vinculado (los botones de aprobar). */
  tambienTelegram?: boolean;
  /**
   * Doble toque: si la misma persona manda lo mismo, con los mismos datos,
   * dentro de estos segundos, la segunda vez no se hace. Para lo que crea algo
   * nuevo cada vez (un cobro, un gasto, un mensaje).
   */
  sinRepetir?: number;
  /** true/false: si al terminar hay que pasar los asientos. Por defecto lo dice el módulo. */
  asienta?: boolean;
  /** Solo existe en la empresa que alquila el sistema (`plataforma` en empresas.json). */
  soloPlataforma?: boolean;
  /** Modo de la empresa en el que tiene sentido. */
  disponibleSi?: (e: Empresa) => boolean;
  entrada: E;
  /** Una línea para la lista de "por confirmar": qué se va a hacer. */
  resumen?: (entrada: z.infer<E>) => string;
  /** Lo mismo, pero leyendo la base: para que quien aprueba vea el nombre y el monto, no un código. */
  resumenCon?: (ctx: Ctx, entrada: z.infer<E>) => Promise<string>;
  ejecutar: (ctx: Ctx, entrada: z.infer<E>, empresa: Empresa) => Promise<S>;
}

export function accion<E extends z.ZodType, S>(a: Accion<E, S>): Accion<E, S> {
  return a;
}

export const nombreMcp = (id: string) => id.replace(/\./g, "_");

/** ¿Esta acción, pedida por una máquina, queda por confirmar en esta empresa? */
export function esSensible(a: Pick<Accion, "sensible" | "aprobacion">, e: Pick<Empresa, "ajustes">): boolean {
  return !!a.sensible || (!!a.aprobacion && exigeAprobacion(e, a.aprobacion));
}
