import type { Env } from "../env";
import type { EmpresaRegistrada } from "../plataforma/empresas.gen";
import { uno } from "../nucleo/db";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { CORREO_SOPORTE, ID_SOPORTE } from "../nucleo/plan";
import { registrarAcceso } from "./acceso";
import { sha256 } from "./cripto";
import { crearSesion } from "./sesiones";

/**
 * Soporte entra con un pase de un solo uso, y solo si el negocio dio permiso y
 * sigue vigente. La sesión no dura más que el permiso, entra a nombre de
 * «Soporte» (así queda en la bitácora) y no cuenta como ingreso del negocio.
 */
export async function entrarComoSoporte(
  base: { env: Env; empresa: EmpresaRegistrada; db: D1Database; r2: R2Bucket },
  pase: string,
  o: { ip: string | null; navegador: string | null; ahora: number },
): Promise<string | null> {
  const { db } = base;
  const huella = await sha256(pase);
  const e = await uno<{ id: string; vence_en: number }>(db, "SELECT id, vence_en FROM soporte_entradas WHERE pase_hash = ? AND estado = 'permitida' AND vence_en > ? AND pase_vence > ?", huella, o.ahora, o.ahora);
  if (!e) return null;
  // El pase se gasta aquí: si dos lo usan a la vez, solo uno pasa.
  const r = await db.prepare("UPDATE soporte_entradas SET pase_hash = NULL, pase_vence = NULL, veces = veces + 1, ultima_entrada_en = ? WHERE id = ? AND pase_hash = ?").bind(o.ahora, e.id, huella).run();
  if (!r.meta.changes) return null;
  await db
    .prepare("INSERT INTO usuarios (id, nombre, correo, clave_hash, rol, activo, creado_en, actualizado_en) VALUES (?, 'Soporte', ?, NULL, 'administrador', 1, ?, ?) ON CONFLICT (id) DO UPDATE SET activo = 1, clave_hash = NULL, rol = 'administrador'")
    .bind(ID_SOPORTE, CORREO_SOPORTE, o.ahora, o.ahora)
    .run();
  const t = await crearSesion(db, ID_SOPORTE, { ip: o.ip, navegador: o.navegador, dosfaPendiente: false, ahora: o.ahora });
  await db.prepare("UPDATE sesiones SET vence_en = MIN(vence_en, ?) WHERE id = ?").bind(e.vence_en, await sha256(t)).run();
  await registrarAcceso(db, { evento: "soporte", usuarioId: ID_SOPORTE, correo: CORREO_SOPORTE, ip: o.ip, navegador: o.navegador, ahora: o.ahora });
  await sentenciaBitacora(
    { ...base, usuario: { id: ID_SOPORTE, nombre: "Soporte", correo: CORREO_SOPORTE, rol: "administrador" }, canal: "panel", ahora: o.ahora },
    { entidad: "soporte_entrada", entidadId: e.id, accion: "entró" },
  ).run();
  return t;
}
