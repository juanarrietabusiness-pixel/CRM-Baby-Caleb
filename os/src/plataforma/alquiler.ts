import type { Env } from "../env";
import { SISTEMA, type Ctx } from "../nucleo/contexto";
import { hoyPanama, todos, uno } from "../nucleo/db";
import { sentenciaAviso } from "../nucleo/avisos";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { ErrorUsuario } from "../nucleo/errores";
import { leerEmpresa, moduloEncendido, type Empresa } from "../nucleo/empresa";
import { firmarEnlace } from "../seguridad/enlaces";
import { descifrar } from "../seguridad/cripto";
import { EMPRESAS, type EmpresaRegistrada } from "./empresas.gen";
import { buscarEmpresa, recursosDe } from "./tenencia";

/**
 * El alquiler del sistema: a quién se le factura, qué pasa si no paga, los
 * pedidos de ayuda que suben a la agencia y las altas de negocios nuevos.
 *
 * Aquí se cruza de una base a otra, así que las reglas son estrechas: de la
 * agencia al negocio solo viajan el estado de su servicio y la respuesta de
 * soporte; del negocio a la agencia, solo el pedido de ayuda que alguien escribió.
 */
const DIA = 86_400_000;
export type EstadoServicio = "activo" | "por_pagar" | "suspendido";

export interface AjustesAlquiler {
  /** Cada mes deja listos los borradores de las mensualidades. */
  facturar: boolean;
  /** El negocio ve en su panel que tiene una mensualidad vencida. */
  avisar: boolean;
  /** Pausar solo a quien pase los días de gracia. Apagado de fábrica. */
  suspender: boolean;
  dias_gracia: number | null;
}

type Guardado = Partial<AjustesAlquiler> & { github?: string; ia?: string };
export function ajustesAlquiler(e: Pick<Empresa, "ajustes">): AjustesAlquiler & { github_conectado: boolean; ia_conectada: boolean } {
  const a = (e.ajustes.alquiler ?? {}) as Guardado;
  return { facturar: a.facturar === true, avisar: a.avisar !== false, suspender: a.suspender === true && !!a.dias_gracia, dias_gracia: a.dias_gracia ?? null, github_conectado: !!a.github, ia_conectada: !!a.ia };
}

/** El contexto de otra empresa, para lo poco que se escribe en su base. */
export function ctxEn(ctx: Ctx, reg: EmpresaRegistrada): Ctx {
  const { db, r2 } = recursosDe(ctx.env, reg);
  const host = reg.hosts[0];
  return { env: ctx.env, empresa: reg, db, r2, usuario: SISTEMA, canal: "sistema", ahora: ctx.ahora, ...(host ? { origen: `https://${host}` } : {}) };
}

export const negociosAlquilados = () => EMPRESAS.filter((e) => !e.plataforma);
export const laAgencia = () => EMPRESAS.find((e) => e.plataforma) ?? null;

export function exigirNegocio(slug: string): EmpresaRegistrada {
  const e = buscarEmpresa(slug);
  if (!e || e.plataforma) throw new ErrorUsuario("Ese negocio no existe.", "no_encontrado");
  return e;
}

/** Que los avisos recién escritos suenen, sin frenar lo que se está haciendo. */
async function sonar(ctx: Ctx, ...donde: Ctx[]): Promise<void> {
  const { despacharAvisos } = await import("../acciones/conexiones");
  const p = Promise.all(donde.map((d) => despacharAvisos(d).catch(() => 0)));
  if (ctx.despues) ctx.despues(p);
  else await p;
}

// ── La mensualidad ────────────────────────────────────────────────────────
const fechaBonita = (f: string) => `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}`;

/** Deja el servicio de un negocio en un estado. No hace nada si ya estaba así. */
export async function ponerServicio(ctx: Ctx, reg: EmpresaRegistrada, s: { estado: EstadoServicio; texto: string; enlace?: string | null; ref?: string | null; manual?: boolean }): Promise<boolean> {
  const alla = ctxEn(ctx, reg);
  const antes = await uno<{ nombre: string; servicio: EstadoServicio; servicio_texto: string; servicio_manual: number }>(alla.db, "SELECT nombre, servicio, servicio_texto, servicio_manual FROM empresa WHERE id = 1");
  if (!antes || (antes.servicio === s.estado && antes.servicio_texto === s.texto && !!antes.servicio_manual === !!s.manual)) return false;
  const cambia = antes.servicio !== s.estado;
  const nombre = antes.nombre || reg.slug;
  const sent = [
    alla.db.prepare("UPDATE empresa SET servicio = ?, servicio_texto = ?, servicio_enlace = ?, servicio_ref = ?, servicio_manual = ?, servicio_desde = CASE WHEN servicio = ? THEN servicio_desde ELSE ? END WHERE id = 1")
      .bind(s.estado, s.texto, s.enlace ?? null, s.ref ?? null, s.manual ? 1 : 0, s.estado, ctx.ahora),
  ];
  if (cambia) {
    const dicho = s.estado === "activo" ? "Su servicio está al día. Gracias." : s.texto;
    sent.push(sentenciaAviso(alla, { para: ["administrador"], tipo: "servicio", texto: dicho, enlace: "/", entidad: "servicio", entidadId: "1" }));
    sent.push(sentenciaBitacora(alla, { entidad: "empresa", entidadId: "1", accion: "servicio", antes: { servicio: antes.servicio }, despues: { servicio: s.estado } }));
  }
  await alla.db.batch(sent);
  if (cambia) {
    const que = s.estado === "suspendido" ? "quedó en pausa por falta de pago" : s.estado === "activo" && antes.servicio === "suspendido" ? "volvió a estar activo" : null;
    await ctx.db.batch([
      ...(que && !s.manual ? [sentenciaAviso(ctx, { para: ["administrador"], tipo: "servicio", texto: `${nombre} ${que}.`, enlace: "/mis-clientes", entidad: "cliente_del_sistema", entidadId: reg.slug })] : []),
      sentenciaBitacora(ctx, { entidad: "cliente_del_sistema", entidadId: reg.slug, accion: `servicio ${s.estado.replace("_", " ")}`, antes: { servicio: antes.servicio }, despues: { servicio: s.estado } }),
    ]);
    await sonar(ctx, alla, ctx);
  }
  return cambia;
}

/** La mensualidad vencida más vieja de cada negocio. Solo mira las de SU plan: otra deuda con la agencia no lo pausa. */
async function vencidas(ctx: Ctx): Promise<Map<string, { id: string; vence: string }>> {
  const filas = await todos<{ slug: string; id: string; vence: string }>(
    ctx.db,
    `SELECT x.slug, f.id, f.vence FROM igualas_del_sistema x JOIN facturas f ON f.origen_tipo = 'iguala' AND f.origen_id = x.iguala_id
      WHERE f.estado = 'publicada' AND f.tipo = 'factura' AND f.total - f.pagado - f.acreditado > 0 AND f.vence < ? ORDER BY f.vence DESC, f.id`,
    hoyPanama(ctx.ahora),
  );
  return new Map(filas.map((f) => [f.slug, f]));
}

/**
 * Pone al día el servicio de cada negocio según lo que deba. Corre cada hora y
 * después de cada movimiento de dinero en la agencia: quien paga vuelve solo.
 * Lo que pausó una persona, solo una persona lo reactiva.
 */
export async function cuidarAlquiler(ctx: Ctx): Promise<number> {
  if (!ctx.empresa.plataforma) return 0;
  const aj = ajustesAlquiler(await leerEmpresa(ctx.db));
  const deben = await vencidas(ctx);
  let n = 0;
  for (const reg of negociosAlquilados()) {
    try {
      const f = await uno<{ servicio: EstadoServicio; servicio_manual: number }>(recursosDe(ctx.env, reg).db, "SELECT servicio, servicio_manual FROM empresa WHERE id = 1");
      if (!f || f.servicio_manual) continue;
      const v = deben.get(reg.slug);
      if (!v && f.servicio === "activo") continue;
      const dias = v ? Math.floor((Date.parse(hoyPanama(ctx.ahora)) - Date.parse(v.vence)) / DIA) : 0;
      const estado: EstadoServicio = !v ? "activo" : aj.suspender && dias > aj.dias_gracia! ? "suspendido" : aj.avisar ? "por_pagar" : "activo";
      const host = ctx.empresa.hosts[0];
      const enlace = v && estado !== "activo" && host ? `https://${host}/doc/${ctx.empresa.slug}/${await firmarEnlace(ctx.env.OS_MASTER_KEY, ctx.empresa.slug, "fac", v.id)}` : null;
      const desde = v ? fechaBonita(v.vence) : "";
      const texto = estado === "suspendido"
        ? `Su servicio está en pausa: tiene una mensualidad vencida desde el ${desde}. Puede ver y descargar todo; al pagarla vuelve solo.`
        : estado === "por_pagar"
          ? `Tiene una mensualidad del sistema vencida desde el ${desde}.${aj.suspender ? ` Si no se paga antes del ${fechaBonita(new Date(Date.parse(v!.vence) + (aj.dias_gracia! + 1) * DIA).toISOString().slice(0, 10))}, el servicio se pone en pausa.` : ""}`
          : "";
      if (await ponerServicio(ctx, reg, { estado, texto, enlace, ref: estado === "activo" ? null : v!.id })) n++;
    } catch (err) {
      console.error(`alquiler: no se pudo revisar ${reg.slug}`, err);
    }
  }
  return n;
}

/** Una vez al día: los borradores de las mensualidades del mes, para que una persona los revise y publique. */
export async function facturarMensualidades(ctx: Ctx, e: Empresa): Promise<number> {
  if (!ctx.empresa.plataforma || !ajustesAlquiler(e).facturar || !moduloEncendido(e, "facturacion")) return 0;
  const ids = (await todos<{ id: string }>(ctx.db, "SELECT i.id FROM igualas_del_sistema x JOIN igualas i ON i.id = x.iguala_id WHERE i.estado = 'activa'")).map((x) => x.id);
  if (!ids.length) return 0;
  const { ejecutarAccion } = await import("../acciones/ejecutar");
  const r = await ejecutarAccion(ctx, "igualas.facturar_mes", { periodo: hoyPanama(ctx.ahora).slice(0, 7), solo: ids });
  if (!r.ok || !("datos" in r)) {
    console.warn(`mensualidades: ${r.ok ? "" : r.mensaje}`);
    return 0;
  }
  const { creadas } = r.datos as { creadas: unknown[] };
  if (creadas.length) await sentenciaAviso(ctx, { para: ["administrador"], tipo: "alquiler", texto: `${creadas.length === 1 ? "Una mensualidad del sistema está lista" : `${creadas.length} mensualidades del sistema están listas`}: revíselas y publíquelas.`, enlace: "/facturas?vista=borradores" }).run();
  return creadas.length;
}

// ── Soporte ───────────────────────────────────────────────────────────────
interface Pedido { id: string; numero: string; asunto: string; detalle: string; pantalla: string; quien: string; estado: string; respuesta: string; creado_en: number; actualizado_en: number }

/** Sube a la agencia los pedidos de ayuda que falten. Si no se puede, quedan para la próxima hora. */
export async function subirSoporte(ctx: Ctx, nombre: string): Promise<number> {
  const agencia = laAgencia();
  if (ctx.empresa.plataforma || !agencia) return 0;
  const faltan = await todos<Pedido>(ctx.db, "SELECT * FROM soporte_tickets WHERE enviado = 0 ORDER BY creado_en LIMIT 20");
  if (!faltan.length) return 0;
  const alla = ctxEn(ctx, agencia);
  const negocio = nombre || ctx.empresa.slug;
  for (const t of faltan) {
    const sid = `${ctx.empresa.slug}:${t.id}`;
    const ya = await uno(alla.db, "SELECT 1 FROM soporte_de_clientes WHERE id = ?", sid);
    await alla.db.batch([
      alla.db.prepare(`INSERT INTO soporte_de_clientes (id, slug, negocio, ticket_id, numero, asunto, detalle, pantalla, quien, estado, respuesta, creado_en, actualizado_en)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET estado = excluded.estado, respuesta = excluded.respuesta, actualizado_en = excluded.actualizado_en`)
        .bind(sid, ctx.empresa.slug, negocio, t.id, t.numero, t.asunto, t.detalle, t.pantalla, t.quien, t.estado, t.respuesta, t.creado_en, t.actualizado_en),
      ...(ya || t.estado === "cerrado" ? [] : [sentenciaAviso(alla, { para: ["administrador"], tipo: "soporte", texto: `${negocio} pide ayuda: ${t.asunto}`, enlace: "/mis-clientes/soporte", entidad: "soporte_de_clientes", entidadId: sid })]),
    ]);
    await ctx.db.prepare("UPDATE soporte_tickets SET enviado = 1 WHERE id = ? AND actualizado_en = ?").bind(t.id, t.actualizado_en).run();
  }
  await sonar(ctx, alla);
  return faltan.length;
}

// ── Alta de un negocio ────────────────────────────────────────────────────
const REPO = "juanarrietabusiness-pixel/CRM-Baby-Caleb";
const FLUJO = `https://api.github.com/repos/${REPO}/actions/workflows/os-nueva-empresa.yml`;

async function github(env: Env, e: Empresa, ruta: string, cuerpo?: unknown): Promise<Response> {
  const sobre = ((e.ajustes.alquiler ?? {}) as Guardado).github;
  if (!sobre) throw new ErrorUsuario("Falta la llave de GitHub: se pone una sola vez en Mis clientes › Planes y cobro.", "invalido");
  return fetch(`${FLUJO}${ruta}`, {
    method: cuerpo ? "POST" : "GET",
    headers: { authorization: `Bearer ${await descifrar(sobre, env.OS_MASTER_KEY)}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "juancito-ads-os", ...(cuerpo ? { "content-type": "application/json" } : {}) },
    ...(cuerpo ? { body: JSON.stringify(cuerpo) } : {}),
    signal: AbortSignal.timeout(15_000),
  });
}

/** Arranca la creación (base, archivos, dirección y despliegue). El nombre del negocio NO viaja: el registro de GitHub es público. */
export async function pedirAlta(env: Env, e: Empresa, slug: string, modo: string): Promise<void> {
  const r = await github(env, e, "/dispatches", { ref: "main", inputs: { slug, que: "crear", modo } }).catch((err) => {
    if (err instanceof ErrorUsuario) throw err;
    throw new ErrorUsuario("No se pudo hablar con GitHub. Intente de nuevo en un momento.", "invalido");
  });
  if (r.ok) return;
  throw new ErrorUsuario(
    r.status === 401 ? "La llave de GitHub ya no sirve. Ponga una nueva en Mis clientes › Planes y cobro."
    : r.status === 403 || r.status === 404 ? "La llave de GitHub no tiene permiso: tiene que permitir «Actions: Read and write» en el repositorio del sistema."
    : `GitHub no aceptó la orden (${r.status}).`,
    "invalido",
  );
}

export interface Alta { slug: string; nombre: string; modo: string; contacto_id: string | null; articulo_id: string | null; plantilla_id?: string | null; estado: "creando" | "lista" | "fallo"; detalle: string; creada_en: number }

/** Mira cómo van las altas: la que ya existe se deja con su nombre y su plan; la que falló, se dice. */
export async function revisarAltas(ctx: Ctx, e: Empresa): Promise<number> {
  const altas = await todos<Alta>(ctx.db, "SELECT * FROM altas_de_negocio WHERE estado = 'creando'");
  const { ejecutarAccion } = await import("../acciones/ejecutar");
  let n = 0;
  for (const a of altas) {
    const cerrar = async (estado: "lista" | "fallo", detalle: string, texto: string) => {
      const r = await ctx.db.prepare("UPDATE altas_de_negocio SET estado = ?, detalle = ?, actualizada_en = ? WHERE slug = ? AND estado = 'creando'").bind(estado, detalle, ctx.ahora, a.slug).run();
      if (!r.meta.changes) return;
      n++;
      await sentenciaAviso(ctx, { para: ["administrador"], tipo: "alquiler", texto, enlace: "/mis-clientes", entidad: "cliente_del_sistema", entidadId: a.slug }).run();
    };
    const reg = buscarEmpresa(a.slug);
    if (reg) {
      const { db } = recursosDe(ctx.env, reg);
      await db.prepare("UPDATE empresa SET nombre = CASE WHEN nombre = '' THEN ? ELSE nombre END, modo = ? WHERE id = 1 AND instalada = 0").bind(a.nombre, a.modo).run();
      let detalle = "";
      if (a.plantilla_id) {
        const { aplicarPlantilla, plantillasDe } = await import("./agencia");
        const pl = (await plantillasDe(ctx.db)).find((x) => x.id === a.plantilla_id);
        if (pl) await aplicarPlantilla(ctx, reg, pl).catch((err) => { detalle = `Quedó creado, pero no se le pudo poner la plantilla: ${err instanceof Error ? err.message : err}`; });
      }
      if (a.contacto_id) {
        const r = await ejecutarAccion({ ...ctx, canal: "sistema" }, a.articulo_id ? "plataforma.poner_plan" : "plataforma.a_quien_cobrar", { slug: a.slug, contacto_id: a.contacto_id, ...(a.articulo_id ? { articulo_id: a.articulo_id } : {}) }, { confirmada: true });
        if (!r.ok) detalle = `${detalle ? `${detalle} ` : ""}Quedó creado, pero no se le pudo poner el plan: ${r.mensaje}`;
      }
      await cerrar("lista", detalle, `${a.nombre} ya está listo: mándele su enlace para crear la cuenta.`);
      continue;
    }
    const pasaron = ctx.ahora - a.creada_en;
    if (pasaron < 60_000) continue;
    const r = await github(ctx.env, e, `/runs?event=workflow_dispatch&per_page=20&created=${encodeURIComponent(`>=${new Date(a.creada_en - 30_000).toISOString().slice(0, 19)}Z`)}`).catch(() => null);
    const corridas = r?.ok ? ((await r.json()) as { workflow_runs?: { status: string; conclusion: string | null; created_at: string }[] }).workflow_runs ?? [] : [];
    const la = corridas.sort((x, y) => x.created_at.localeCompare(y.created_at))[0];
    if (la?.status === "completed" && la.conclusion !== "success") await cerrar("fallo", "La creación se detuvo a mitad. Se puede volver a intentar: no se pierde nada.", `No se pudo crear ${a.nombre}.`);
    else if (pasaron > 45 * 60_000) await cerrar("fallo", "Pasaron 45 minutos y no terminó. Se puede volver a intentar.", `La creación de ${a.nombre} no terminó.`);
  }
  if (n) await sonar(ctx, ctx);
  return n;
}
