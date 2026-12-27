import type { Env } from "../env";
import type { EmpresaRegistrada } from "../plataforma/empresas.gen";
import { recursosDe } from "../plataforma/tenencia";
import { SISTEMA, type Ctx } from "../nucleo/contexto";
import { enPausa, leerEmpresa, moduloEncendido } from "../nucleo/empresa";
import { ejecutarAccion } from "../acciones/ejecutar";
import { despacharAvisos, renovarTelegram } from "../acciones/conexiones";
import type { Canal } from "../canales/conectores";
import { todos } from "../nucleo/db";
import { contestarLoQueQuedo, darSeguimiento } from "./motor";
import { asentarPendientes } from "../contabilidad/motor";
import { enviarEventosMeta } from "../web/meta";
import { enviarTandasCampanas } from "../acciones/marketing";
import { proponerRecordatorios } from "../acciones/facturar";
import { cuidarAlquiler, facturarMensualidades, revisarAltas, subirSoporte } from "../plataforma/alquiler";
import { acreditarPuntos } from "../acciones/socios";

/** El cron de cada hora (UTC): de 8 a. m. a 6 p. m. en Panamá (13–23 UTC). Debe coincidir con wrangler.toml. */
export const CRON_HORA = "41 13-23 * * *";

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
  // El candado del doble toque solo mira los últimos segundos: lo viejo se barre.
  await db.prepare("DELETE FROM ordenes_recientes WHERE en < ?").bind(ahora - 86_400_000).run().catch(() => null);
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
  // Los puntos de lo que se cobró en el día.
  if (moduloEncendido(e, "socios")) {
    const n = await acreditarPuntos(ctx, e).catch((err) => (console.warn(`puntos ${reg.slug}: ${String(err)}`), 0));
    if (n) console.log(`puntos ${reg.slug}: ${n} movimiento(s)`);
  }
  for (const k of await todos<Canal>(db, "SELECT * FROM canales WHERE tipo = 'telegram' AND modo = 'real' AND activo = 1")) await renovarTelegram(ctx, k).catch(() => undefined);
  await despacharAvisos(ctx);
}

/**
 * Lo que corre cada hora del día: la tanda que toca de cada campaña (de a
 * poco, para que no bloqueen el número) y los avisos de Telegram pendientes.
 */
export async function tareasDeCadaHora(env: Env, reg: EmpresaRegistrada, ahora: number): Promise<{ enviados: number; fallidos: number }> {
  const { db, r2 } = recursosDe(env, reg);
  const e = await leerEmpresa(db);
  if (!e.instalada) return { enviados: 0, fallidos: 0 };
  const host = reg.hosts[0];
  const ctx: Ctx = { env, empresa: reg, db, r2, usuario: SISTEMA, canal: "sistema", ahora, ...(host ? { origen: `https://${host}` } : {}) };
  const alquiler = async (que: string, p: Promise<unknown>) => void (await p.catch((err) => console.warn(`${que} ${reg.slug}: ${String(err)}`)));
  if (reg.plataforma) {
    if (new Date(ahora).getUTCHours() === 13) await alquiler("mensualidades", facturarMensualidades(ctx, e));
    await alquiler("altas", revisarAltas(ctx, e));
    await alquiler("alquiler", cuidarAlquiler(ctx));
  } else await alquiler("soporte", subirSoporte(ctx, e.nombre));
  // En pausa por falta de pago: ni el bot ni las campañas le escriben a nadie.
  if (enPausa(e)) {
    await despacharAvisos(ctx);
    return { enviados: 0, fallidos: 0 };
  }
  if (moduloEncendido(e, "crm")) {
    await contestarLoQueQuedo(ctx, e).catch((err) => console.warn(`sin contestar ${reg.slug}: ${String(err)}`));
    await darSeguimiento(ctx, e).catch((err) => console.warn(`seguimiento ${reg.slug}: ${String(err)}`));
  }
  const r = await enviarTandasCampanas(ctx, e);
  // La primera pasada del día (8:41 a. m. en Panamá): los recordatorios de lo vencido, listos para que una persona los apruebe.
  if (new Date(ahora).getUTCHours() === 13 && moduloEncendido(e, "facturacion")) {
    await proponerRecordatorios(ctx, e).catch((err) => console.warn(`recordatorios ${reg.slug}: ${String(err)}`));
  }
  await despacharAvisos(ctx);
  return r;
}
