import type { Env } from "../env";
import type { EmpresaRegistrada } from "../plataforma/empresas.gen";
import { recursosDe } from "../plataforma/tenencia";
import { SISTEMA, type Ctx } from "../nucleo/contexto";
import { leerEmpresa, moduloEncendido } from "../nucleo/empresa";
import { ejecutarAccion } from "../acciones/ejecutar";
import { despacharAvisosTelegram } from "../acciones/conexiones";

/**
 * Lo que el bot hace solo cada madrugada: la revisión del día anterior (qué
 * no supo, qué frenó el revisor, cómo salió el banco de pruebas) y mandar por
 * Telegram los avisos que hayan quedado pendientes.
 */
export async function tareasDelBot(env: Env, reg: EmpresaRegistrada, ahora: number): Promise<void> {
  const { db, r2 } = recursosDe(env, reg);
  const e = await leerEmpresa(db);
  if (!e.instalada) return;
  const host = reg.hosts[0];
  const ctx: Ctx = { env, empresa: reg, db, r2, usuario: SISTEMA, canal: "sistema", ahora, ...(host ? { origen: `https://${host}` } : {}) };
  if (moduloEncendido(e, "conocimiento")) {
    const r = await ejecutarAccion(ctx, "revision.hacer", {});
    if (!r.ok) console.warn(`revisión del bot ${reg.slug}: ${r.mensaje}`);
  }
  await despacharAvisosTelegram(ctx);
}
