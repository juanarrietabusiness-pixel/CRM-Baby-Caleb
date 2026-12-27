import { correr, uno } from "../nucleo/db";
import type { Usuario } from "../nucleo/contexto";
import { sha256, token } from "./cripto";

export const COOKIE_SESION = "os_sesion";
/** Cierre por inactividad (por defecto). Se cambia en Ajustes › Seguridad. */
export const INACTIVIDAD_MIN = 30;
/** Ninguna sesión dura más de esto, aunque se use sin parar. */
export const DURACION_MAXIMA_MS = 12 * 3600_000;

export interface Sesion {
  id: string;
  usuario: Usuario;
  dosfaPendiente: boolean;
  /** Entró con una contraseña temporal: antes de nada, pone la suya. */
  debeCambiarClave: boolean;
  tema: Tema;
  vista: Vista;
}

export type Tema = "oscuro" | "claro" | "equipo";
/** Lo que escogió la persona. null: lo que tenga puesto el negocio. */
export type Vista = "facil" | "avanzado" | null;

export async function crearSesion(
  db: D1Database,
  usuarioId: string,
  o: { ip?: string | null; navegador?: string | null; dosfaPendiente: boolean; ahora: number },
): Promise<string> {
  const t = token(32);
  await correr(
    db,
    `INSERT INTO sesiones (id, usuario_id, creada_en, ultima_actividad, vence_en, dosfa_pendiente, ip, navegador)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    await sha256(t),
    usuarioId,
    o.ahora,
    o.ahora,
    o.ahora + DURACION_MAXIMA_MS,
    o.dosfaPendiente ? 1 : 0,
    o.ip ?? null,
    (o.navegador ?? "").slice(0, 200),
  );
  return t;
}

interface FilaSesion {
  id: string;
  ultima_actividad: number;
  vence_en: number;
  dosfa_pendiente: number;
  revocada: number;
  u_id: string;
  nombre: string;
  correo: string;
  rol: Usuario["rol"];
  activo: number;
  debe_cambiar_clave: number;
  tema: Tema;
  vista: Vista;
}

/** `tocar = false`: la lee sin contarla como actividad (lo que la pantalla pide sola). */
export async function leerSesion(db: D1Database, t: string | null, ahora: number, inactividadMin: number | undefined | Promise<number | undefined> = INACTIVIDAD_MIN, tocar = true): Promise<Sesion | null> {
  if (!t || t.length < 20) return null;
  const id = await sha256(t);
  const f = await uno<FilaSesion>(
    db,
    `SELECT s.id, s.ultima_actividad, s.vence_en, s.dosfa_pendiente, s.revocada,
            u.id AS u_id, u.nombre, u.correo, u.rol, u.activo, u.debe_cambiar_clave, u.tema, u.vista
       FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id WHERE s.id = ?`,
    id,
  );
  if (!f || f.revocada || !f.activo) return null;
  const inactiva = ahora - f.ultima_actividad > ((await inactividadMin) ?? INACTIVIDAD_MIN) * 60_000;
  if (inactiva || ahora > f.vence_en) {
    await correr(db, "UPDATE sesiones SET revocada = 1 WHERE id = ?", id);
    return null;
  }
  // No se escribe en cada clic: con una vez por minuto basta para la inactividad.
  if (tocar && ahora - f.ultima_actividad > 60_000) {
    await correr(db, "UPDATE sesiones SET ultima_actividad = ? WHERE id = ?", ahora, id);
  }
  return { id, dosfaPendiente: f.dosfa_pendiente === 1, debeCambiarClave: f.debe_cambiar_clave === 1, tema: f.tema, vista: f.vista ?? null, usuario: { id: f.u_id, nombre: f.nombre, correo: f.correo, rol: f.rol } };
}

export async function completarDosfa(db: D1Database, sesionId: string): Promise<void> {
  await correr(db, "UPDATE sesiones SET dosfa_pendiente = 0 WHERE id = ?", sesionId);
}

export async function cerrarSesion(db: D1Database, sesionId: string): Promise<void> {
  await correr(db, "UPDATE sesiones SET revocada = 1 WHERE id = ?", sesionId);
}

/** Fuera de todas partes: sus sesiones y sus equipos recordados. */
export async function cerrarTodas(db: D1Database, usuarioId: string): Promise<void> {
  await db.batch([
    db.prepare("UPDATE sesiones SET revocada = 1 WHERE usuario_id = ?").bind(usuarioId),
    db.prepare("UPDATE equipos_recordados SET olvidado = 1 WHERE usuario_id = ?").bind(usuarioId),
  ]);
}

// ── «Recordar este equipo 30 días» ─────────────────────────────────────────
/** La cookie del equipo: solo ahorra el código de 6 dígitos, nunca la contraseña. */
export const COOKIE_EQUIPO = "os_equipo";
export const DIAS_EQUIPO = 30;

/** «iPhone · Safari»: para reconocerlo en la lista. */
export function nombreEquipo(ua: string | null): string {
  const u = ua ?? "";
  const donde = /iPhone/.test(u) ? "iPhone" : /iPad/.test(u) ? "iPad" : /Android/.test(u) ? "Android" : /Windows/.test(u) ? "Windows" : /Mac OS X/.test(u) ? "Mac" : /Linux/.test(u) ? "Linux" : "Equipo";
  const con = /Edg\//.test(u) ? "Edge" : /OPR\//.test(u) ? "Opera" : /Firefox\/|FxiOS/.test(u) ? "Firefox" : /Chrome\/|CriOS/.test(u) ? "Chrome" : /Safari\//.test(u) ? "Safari" : "";
  return con ? `${donde} · ${con}` : donde;
}

export async function recordarEquipo(db: D1Database, usuarioId: string, navegador: string | null, ahora: number): Promise<string> {
  const t = token(32);
  await correr(
    db,
    "INSERT INTO equipos_recordados (id, usuario_id, nombre, creado_en, usado_en, vence_en) VALUES (?, ?, ?, ?, ?, ?)",
    await sha256(t), usuarioId, nombreEquipo(navegador), ahora, ahora, ahora + DIAS_EQUIPO * 86_400_000,
  );
  return t;
}

/** ¿Este equipo es de los que ESTA persona pidió recordar, y sigue vigente? */
export async function equipoRecordado(db: D1Database, t: string | null, usuarioId: string, ahora: number): Promise<boolean> {
  if (!t || t.length < 20) return false;
  const r = await db.prepare("UPDATE equipos_recordados SET usado_en = ? WHERE id = ? AND usuario_id = ? AND olvidado = 0 AND vence_en > ?").bind(ahora, await sha256(t), usuarioId, ahora).run();
  return r.meta.changes > 0;
}

export function cookieEquipo(t: string, segura: boolean): string {
  return `${COOKIE_EQUIPO}=${t}; Path=/ingresar; HttpOnly; SameSite=Lax; Max-Age=${DIAS_EQUIPO * 86_400}${segura ? "; Secure" : ""}`;
}

export function cookieSesion(t: string, segura: boolean): string {
  return `${COOKIE_SESION}=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DURACION_MAXIMA_MS / 1000}${segura ? "; Secure" : ""}`;
}

export function cookieBorrar(nombre: string, segura: boolean): string {
  return `${nombre}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${segura ? "; Secure" : ""}`;
}
