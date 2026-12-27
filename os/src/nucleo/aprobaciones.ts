import type { Empresa } from "./empresa";
import type { Modo } from "./modulos";

/**
 * Aprobaciones que cada empresa decide.
 *
 * Lo sensible de siempre (publicar y anular facturas, cobros, pagos de
 * planilla, mensajes a clientes…) pide aprobación sin excepción cuando lo
 * pide una máquina: el agente, MCP o el asistente de Telegram. Estos grupos,
 * en cambio, los enciende o apaga cada empresa en Ajustes › Seguridad. Por
 * defecto piden aprobación: quitarla es una decisión explícita de una persona.
 *
 * Hecho por una persona en el panel, nada de esto pide aprobación.
 */
export const GRUPOS_APROBACION = [
  { id: "gastos", titulo: "Registrar, cambiar o pagar gastos", detalle: "Gastos nuevos, sus cambios, marcarlos pagados y registrar un cargo del banco como gasto." },
  { id: "nomina", titulo: "Salarios y empleados", detalle: "Dar de alta o cambiar un empleado (su salario), las tasas de la planilla y las líneas de una planilla." },
  { id: "igualas", titulo: "Igualas (contratos mensuales)", detalle: "Crear una iguala o cambiar su precio, su día o su estado." },
  { id: "modulos", titulo: "Encender o apagar módulos", detalle: "Prender o apagar un módulo y cambiar lo que vende la empresa." },
] as const;

/** Sin igualas no hay nada que aprobar de igualas. */
export const gruposDe = (modo: Modo) => GRUPOS_APROBACION.filter((g) => !(g.id === "igualas" && modo === "productos"));

export type GrupoAprobacion = (typeof GRUPOS_APROBACION)[number]["id"];

export type AjustesAprobacion = Record<GrupoAprobacion, boolean>;

/** Lo que pide cada grupo en esta empresa (lo que no se haya tocado, pide aprobación). */
export function ajustesAprobacion(e: Pick<Empresa, "ajustes">): AjustesAprobacion {
  const guardado = (e.ajustes.aprobaciones ?? {}) as Partial<Record<string, unknown>>;
  return Object.fromEntries(GRUPOS_APROBACION.map((g) => [g.id, guardado[g.id] !== false])) as AjustesAprobacion;
}

export function exigeAprobacion(e: Pick<Empresa, "ajustes">, grupo: GrupoAprobacion): boolean {
  return ajustesAprobacion(e)[grupo];
}
