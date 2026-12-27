import { correr, uno } from "../nucleo/db";
import type { Rol } from "../nucleo/roles";
import { EXIGEN_2FA } from "../nucleo/roles";
import { verificarClave } from "./cripto";

/** Tras 5 contraseñas malas seguidas, la cuenta espera 15 minutos. */
export const MAX_INTENTOS = 5;
export const BLOQUEO_MS = 15 * 60_000;
/** Y una misma dirección IP no puede fallar más de 20 veces en 15 minutos. */
export const MAX_FALLOS_IP = 20;

export type Evento = "ingreso" | "fallo" | "bloqueo" | "bloqueo_ip" | "salida" | "dosfa_ok" | "dosfa_fallo" | "equipo_recordado" | "codigo_respaldo" | "llave_mcp" | "instalacion" | "soporte";

export async function registrarAcceso(
  db: D1Database,
  e: { evento: Evento; usuarioId?: string | null; correo?: string | null; ip?: string | null; navegador?: string | null; ahora: number },
): Promise<void> {
  await correr(
    db,
    "INSERT INTO accesos (usuario_id, correo, evento, ip, navegador, en) VALUES (?, ?, ?, ?, ?, ?)",
    e.usuarioId ?? null,
    e.correo ?? null,
    e.evento,
    e.ip ?? null,
    (e.navegador ?? "").slice(0, 200),
    e.ahora,
  );
}

interface FilaUsuario {
  id: string;
  nombre: string;
  correo: string;
  rol: Rol;
  clave_hash: string | null;
  activo: number;
  totp_activo: number;
  intentos_fallidos: number;
  bloqueado_hasta: number | null;
}

export type ResultadoIngreso =
  | { ok: true; usuarioId: string; necesita2fa: boolean; debeActivar2fa: boolean }
  | { ok: false; mensaje: string };

const GENERICO = "Correo o contraseña incorrectos.";

export async function ingresar(
  db: D1Database,
  datos: { correo: string; clave: string; ip: string | null; navegador: string | null; ahora: number },
): Promise<ResultadoIngreso> {
  const { ahora, ip } = datos;
  const correo = datos.correo.trim().toLowerCase();

  if (ip) {
    const f = await uno<{ n: number }>(
      db,
      "SELECT COUNT(*) AS n FROM accesos WHERE ip = ? AND evento IN ('fallo', 'dosfa_fallo') AND en > ?",
      ip,
      ahora - BLOQUEO_MS,
    );
    if ((f?.n ?? 0) >= MAX_FALLOS_IP) {
      await registrarAcceso(db, { evento: "bloqueo_ip", correo, ip, navegador: datos.navegador, ahora });
      return { ok: false, mensaje: "Demasiados intentos desde esta conexión. Espere 15 minutos." };
    }
  }

  const u = await uno<FilaUsuario>(db, "SELECT * FROM usuarios WHERE correo = ?", correo);
  if (!u || !u.activo || u.rol === "agente" || !u.clave_hash) {
    await registrarAcceso(db, { evento: "fallo", correo, ip, navegador: datos.navegador, ahora });
    return { ok: false, mensaje: GENERICO };
  }
  if (u.bloqueado_hasta && u.bloqueado_hasta > ahora) {
    const min = Math.ceil((u.bloqueado_hasta - ahora) / 60_000);
    return { ok: false, mensaje: `La cuenta está en pausa por intentos fallidos. Intente en ${min} minuto${min === 1 ? "" : "s"}.` };
  }

  if (!(await verificarClave(datos.clave, u.clave_hash))) {
    const intentos = u.intentos_fallidos + 1;
    const bloquea = intentos >= MAX_INTENTOS;
    await correr(
      db,
      "UPDATE usuarios SET intentos_fallidos = ?, bloqueado_hasta = ? WHERE id = ?",
      bloquea ? 0 : intentos,
      bloquea ? ahora + BLOQUEO_MS : null,
      u.id,
    );
    await registrarAcceso(db, { evento: bloquea ? "bloqueo" : "fallo", usuarioId: u.id, correo, ip, navegador: datos.navegador, ahora });
    return { ok: false, mensaje: bloquea ? "Demasiados intentos. La cuenta queda en pausa 15 minutos." : GENERICO };
  }

  await correr(db, "UPDATE usuarios SET intentos_fallidos = 0, bloqueado_hasta = NULL, ultimo_acceso = ? WHERE id = ?", ahora, u.id);
  const exige = (EXIGEN_2FA as readonly string[]).includes(u.rol);
  return { ok: true, usuarioId: u.id, necesita2fa: u.totp_activo === 1, debeActivar2fa: exige && u.totp_activo !== 1 };
}
