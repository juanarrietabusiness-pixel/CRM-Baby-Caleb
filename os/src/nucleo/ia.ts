import type { Ctx } from "./contexto";
import { id } from "./db";

/** Precio de lista por millón de tokens [entrada, salida], en dólares. Fuente: página de precios de Anthropic. */
const PRECIOS: Record<string, [number, number]> = {
  "claude-opus-5-5": [4, 20],
  "claude-sonnet-5-5": [2, 10],
  "claude-haiku-5-5": [0.1, 0.5],
};
/** Costo en millonésimas de dólar ($/MTok × tokens = µ$). */
export function costoMicro(modelo: string, entrada: number, salida: number): number {
  const p = PRECIOS[modelo];
  return p ? Math.round(entrada * p[0] + salida * p[1]) : 0;
}

export interface UsoIa {
  modelo: string;
  entrada: number;
  salida: number;
}

/** Cada llamada a la IA queda anotada: quién la usó, cuántos tokens y cuánto costó. */
export async function anotarUso(ctx: Pick<Ctx, "db"> & Partial<Pick<Ctx, "usuario">>, uso: "agente" | "bot", u: UsoIa): Promise<void> {
  await ctx.db
    .prepare("INSERT INTO ia_consumo (id, uso, modelo, tokens_entrada, tokens_salida, costo_micro, usuario_id, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id("iac"), uso, u.modelo, u.entrada, u.salida, costoMicro(u.modelo, u.entrada, u.salida), ctx.usuario?.id ?? null, Date.now())
    .run();
}
