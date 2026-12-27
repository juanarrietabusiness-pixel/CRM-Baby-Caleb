import { jsonSeguro } from "./db";
import { MODULOS } from "./modulos";

/**
 * Lo que el plan de un negocio incluye. Lo pone quien alquila el sistema; el
 * negocio solo lo lee. Sin plan (o en la propia agencia) no hay límites.
 */
export interface LimitesPlan {
  nombre: string;
  /** Los módulos que incluye. null = todos. */
  modulos: string[] | null;
  /** Cuántas personas pueden entrar. null = sin tope. */
  usuarios: number | null;
  /** La IA va por cuenta de quien alquila, hasta el tope del mes (en centavos). */
  ia_incluida: boolean;
  ia_tope: number | null;
}

export function planDe(e: { plan?: string | null }): LimitesPlan | null {
  if (!e.plan) return null;
  const p = jsonSeguro<Partial<LimitesPlan> | null>(e.plan, null);
  if (!p || typeof p !== "object") return null;
  return {
    nombre: String(p.nombre ?? ""),
    modulos: Array.isArray(p.modulos) ? p.modulos.map(String) : null,
    usuarios: typeof p.usuarios === "number" && p.usuarios > 0 ? Math.floor(p.usuarios) : null,
    ia_incluida: p.ia_incluida === true && typeof p.ia_tope === "number" && p.ia_tope > 0,
    ia_tope: typeof p.ia_tope === "number" && p.ia_tope > 0 ? Math.round(p.ia_tope) : null,
  };
}

/** ¿Su plan deja usar este módulo? Los fijos (Inicio, Ajustes) siempre. */
export function cabeEnPlan(e: { plan?: string | null }, modulo: string): boolean {
  const p = planDe(e);
  if (!p?.modulos) return true;
  return !!MODULOS.find((m) => m.id === modulo)?.fijo || p.modulos.includes(modulo);
}

/** La cuenta con la que entra Soporte: no es una persona del negocio ni cuenta para su plan. */
export const ID_SOPORTE = "usr_soporte";
export const CORREO_SOPORTE = "soporte@sistema.invalid";
