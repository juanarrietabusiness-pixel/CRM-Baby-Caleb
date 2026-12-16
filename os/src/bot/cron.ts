import type { Env } from "../env";
import type { EmpresaRegistrada } from "../plataforma/empresas.gen";
import { recursosDe } from "../plataforma/tenencia";
import { SISTEMA, type Ctx } from "../nucleo/contexto";
import { leerEmpresa, moduloEncendido } from "../nucleo/empresa";
import { ejecutarAccion } from "../acciones/ejecutar";
import { despacharAvisosTelegram } from "../acciones/conexiones";
import { asentarPendientes } from "../contabilidad/motor";
import { enviarEventosMeta } from "../web/meta";

/**
 * Lo que el sistema hace solo cada madrugada: poner la contabilidad al día, la revisión del día anterior (qué
 * no supo, qué frenó el revisor, cómo salió el banco de pruebas) y mandar por
 * Telegram los avisos que hayan quedado pendientes.
 */
export async function tareasDelBot(env: Env, reg: EmpresaRegistrada, ahora: number): Promise<void> {
  const { db, r2 } = recursosDe(env, reg);
  const e = await leerEmpresa(db);
  if (!e.instalada) return;
  const host = reg.hosts[0];
  const ctx: Ctx = { env, empresa: reg, db, r2, usuario: SISTEMA, canal: "sistema", ahora, ...(host ? { origen: `https://${host}` } : {}) };
  // La pasada completa de la contabilidad: lo que se haya escapado durante el día.
  const pasada = await asentarPendientes(ctx, { completo: true }).catch((err) => ({ errores: [String(err)] }));
  if (pasada.errores.length) console.warn(`contabilidad ${reg.slug}: ${pasada.errores.slice(0, 3).join(" · ")}`);
  if (moduloEncendido(e, "conocimiento")) {
    const r = await ejecutarAccion(ctx, "revision.hacer", {});
    if (!r.ok) console.warn(`revisión del bot ${reg.slug}: ${r.mensaje}`);
  }
  // Los eventos de compra que no salieron a Meta (sin red, token vencido) se reintentan cada noche.
  if (moduloEncendido(e, "web")) {
    const m = await enviarEventosMeta(ctx, e, 100).catch((err) => ({ enviados: 0, simulados: 0, errores: 1, error: String(err) }));
    if (m.errores) console.warn(`meta ${reg.slug}: ${m.errores} evento(s) no salieron`);
  }
  await despacharAvisosTelegram(ctx);
}
