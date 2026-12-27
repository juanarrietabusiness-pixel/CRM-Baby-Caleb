import { jsonSeguro, uno } from "./db";
import { estaEncendido, modulosEncendidos, type Modo, type Modulo } from "./modulos";
import { ErrorUsuario } from "./errores";
import { cabeEnPlan } from "./plan";

export interface FilaEmpresa {
  nombre: string;
  ruc: string;
  dv: string;
  direccion: string;
  telefono: string;
  correo: string;
  logo_archivo: string | null;
  color_acento: string;
  itbms_tasa: number;
  moneda: string;
  zona_horaria: string;
  modo: Modo;
  modulos: string;
  ajustes: string;
  fecha_bloqueo: string | null;
  instalada: number;
  codigo_instalacion_hash: string | null;
  codigo_instalacion_vence: number | null;
  creada_en: number;
  actualizada_en: number;
  /** Cómo está su servicio con quien le alquila el sistema. */
  servicio: "activo" | "por_pagar" | "suspendido";
  servicio_texto: string;
  servicio_enlace: string | null;
  /** Lo que su plan incluye, en JSON (ver nucleo/plan). Vacío = sin límites. */
  plan: string;
}

/** En pausa por falta de pago: se puede ver y descargar todo, pero nada cambia ni contesta el bot. */
export const enPausa = (e: Pick<FilaEmpresa, "servicio">): boolean => e.servicio === "suspendido";

export interface Empresa extends Omit<FilaEmpresa, "modulos" | "ajustes"> {
  modulos: Record<string, boolean>;
  ajustes: Record<string, Record<string, unknown>>;
  encendidos: Modulo[];
}

export async function leerEmpresa(db: D1Database): Promise<Empresa> {
  const f = await uno<FilaEmpresa>(db, "SELECT * FROM empresa WHERE id = 1");
  if (!f) throw new Error("la base de esta empresa no tiene la fila de empresa (¿faltan migraciones?)");
  const modulos = jsonSeguro<Record<string, boolean>>(f.modulos, {});
  return {
    ...f,
    modulos,
    ajustes: jsonSeguro(f.ajustes, {}),
    encendidos: modulosEncendidos(modulos, f.modo).filter((m) => cabeEnPlan(f, m.id)),
  };
}

export function moduloEncendido(e: Empresa, id: string): boolean {
  return estaEncendido(id, e.modulos, e.modo) && cabeEnPlan(e, id);
}

export function exigirModulo(e: Empresa, id: string): void {
  if (!cabeEnPlan(e, id)) throw new ErrorUsuario("Su plan no incluye ese módulo. Hable con quien le alquila el sistema para agregarlo.", "apagado");
  if (!moduloEncendido(e, id)) throw new ErrorUsuario("Ese módulo está apagado en esta empresa. Se enciende en Ajustes.", "apagado");
}

/** ¿Se puede todavía tocar algo con esta fecha? (cierre de mes / fecha de bloqueo) */
export function periodoAbierto(e: Pick<Empresa, "fecha_bloqueo">, fecha: string): boolean {
  return !e.fecha_bloqueo || fecha > e.fecha_bloqueo;
}

export function exigirPeriodoAbierto(e: Pick<Empresa, "fecha_bloqueo">, fecha: string): void {
  if (!periodoAbierto(e, fecha)) {
    throw new ErrorUsuario(`El periodo hasta el ${e.fecha_bloqueo} está cerrado. Lo de esas fechas ya no se modifica.`, "bloqueado");
  }
}

function luz(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const canal = (c: number) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * canal((n >> 16) & 255) + 0.7152 * canal((n >> 8) & 255) + 0.0722 * canal(n & 255);
}
export const contraste = (a: string, b: string): number => { const [x, y] = [luz(a), luz(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05); };

/** El color de la empresa escrito como letra: se aclara (fondo oscuro) u oscurece (fondo claro) hasta leerse (4.5 a 1). */
export function acentoLegible(hex: string, fondo: string): string {
  const base = /^#[0-9a-f]{6}$/i.test(hex) ? hex : "#1E90FF";
  const hacia = luz(fondo) > 0.4 ? 0 : 255;
  const n = parseInt(base.slice(1), 16);
  const canales = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  let c = base;
  for (let i = 1; i <= 20 && contraste(c, fondo) < 4.5; i++) c = `#${canales.map((x) => Math.round(x + (hacia - x) * i * 0.05).toString(16).padStart(2, "0")).join("")}`;
  return c;
}

/** Texto blanco o azul marino sobre el color de acento, el que se lea mejor. */
export function textoSobre(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m || !m[1]) return "#050D1F";
  const n = parseInt(m[1], 16);
  const canal = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const L = 0.2126 * canal((n >> 16) & 255) + 0.7152 * canal((n >> 8) & 255) + 0.0722 * canal(n & 255);
  const contrasteNavy = (L + 0.05) / (0.0062 + 0.05);
  const contrasteBlanco = 1.05 / (L + 0.05);
  return contrasteNavy >= contrasteBlanco ? "#050D1F" : "#FFFFFF";
}
