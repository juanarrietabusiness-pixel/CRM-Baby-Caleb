import type { Env } from "../env";
import type { Ctx } from "../nucleo/contexto";
import { hoyPanama, id as nuevoId, jsonSeguro, todos, uno } from "../nucleo/db";
import { sentenciaAviso } from "../nucleo/avisos";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { ErrorUsuario } from "../nucleo/errores";
import type { Empresa } from "../nucleo/empresa";
import { costoMicro } from "../nucleo/ia";
import { MODULOS, type Modo } from "../nucleo/modulos";
import { ID_SOPORTE, planDe, type LimitesPlan } from "../nucleo/plan";
import { descifrar, sha256, token } from "../seguridad/cripto";
import { ctxEn, laAgencia, negociosAlquilados } from "./alquiler";
import type { EmpresaRegistrada } from "./empresas.gen";
import { recursosDe } from "./tenencia";

/**
 * El panel de la agencia: lo que el plan le permite a cada negocio, la entrada
 * de Soporte (solo con el permiso del negocio y dejando registro), las
 * novedades, las plantillas y la IA que va por cuenta de la agencia.
 *
 * Igual que en el alquiler, lo que cruza es estrecho: al negocio viajan sus
 * límites, el pedido de permiso, la novedad y sus módulos; a la agencia vuelven
 * solo cuentas y estados, nunca un contacto, un monto ni un mensaje.
 */
const HORA = 3_600_000;
const DIA = 24 * HORA;

// ── Lo que el plan incluye ────────────────────────────────────────────────
export const MODULOS_DE_PLAN = MODULOS.filter((m) => m.disponible && !m.fijo);

export async function limitesDelPlan(db: D1Database, articuloId: string): Promise<LimitesPlan | null> {
  const f = await uno<{ nombre: string; modulos: string | null; usuarios: number | null; ia_incluida: number; ia_tope: number | null }>(
    db,
    "SELECT a.nombre, p.modulos, p.usuarios, p.ia_incluida, p.ia_tope FROM planes_alquiler p JOIN articulos a ON a.id = p.articulo_id WHERE p.articulo_id = ?",
    articuloId,
  );
  if (!f) return null;
  return planDe({ plan: JSON.stringify({ nombre: f.nombre, modulos: f.modulos ? jsonSeguro<string[] | null>(f.modulos, null) : null, usuarios: f.usuarios, ia_incluida: f.ia_incluida === 1, ia_tope: f.ia_tope }) });
}

/** Deja en un negocio lo que su plan incluye (o se lo quita con null). No hace nada si ya estaba igual. */
export async function ponerLimites(ctx: Ctx, reg: EmpresaRegistrada, limites: LimitesPlan | null): Promise<boolean> {
  const alla = ctxEn(ctx, reg);
  const nuevo = limites ? JSON.stringify(limites) : "";
  const antes = await uno<{ plan: string }>(alla.db, "SELECT plan FROM empresa WHERE id = 1");
  if (!antes || antes.plan === nuevo) return false;
  await alla.db.batch([
    alla.db.prepare("UPDATE empresa SET plan = ?, actualizada_en = ? WHERE id = 1").bind(nuevo, ctx.ahora),
    sentenciaBitacora(alla, { entidad: "empresa", entidadId: "1", accion: "plan", antes: { plan: planDe(antes)?.nombre ?? null }, despues: { plan: limites?.nombre ?? null, modulos: limites?.modulos ?? "todos", personas: limites?.usuarios ?? "sin tope", ia_incluida: limites?.ia_incluida ?? false } }),
  ]);
  return true;
}

/** Al cambiar un plan, todos los negocios que lo tienen quedan con lo nuevo. */
export async function sincronizarPlan(ctx: Ctx, articuloId: string): Promise<number> {
  const limites = await limitesDelPlan(ctx.db, articuloId);
  const slugs = await todos<{ slug: string }>(ctx.db, "SELECT DISTINCT x.slug FROM igualas_del_sistema x JOIN igualas i ON i.id = x.iguala_id WHERE i.articulo_id = ? AND i.estado = 'activa'", articuloId);
  let n = 0;
  for (const { slug } of slugs) {
    const reg = negociosAlquilados().find((e) => e.slug === slug);
    if (!reg) continue;
    try {
      if (await ponerLimites(ctx, reg, limites)) n++;
    } catch (err) {
      console.error(`plan: no se pudo dejar en ${slug}`, err);
    }
  }
  return n;
}

// ── La IA que va por cuenta de la agencia ─────────────────────────────────
let memoIa: { en: number; sobre: string | null } | null = null;
/** Para las pruebas y para cuando se cambia la llave. */
export const olvidarLlaveIa = (): void => { memoIa = null; };

async function sobreDeLaAgencia(env: Env): Promise<string | null> {
  if (memoIa && Date.now() - memoIa.en < 60_000) return memoIa.sobre;
  const agencia = laAgencia();
  let sobre: string | null = null;
  if (agencia) {
    const f = await uno<{ ia: string | null }>(recursosDe(env, agencia).db, "SELECT json_extract(ajustes, '$.alquiler.ia') AS ia FROM empresa WHERE id = 1").catch(() => null);
    sobre = f?.ia ?? null;
  }
  memoIa = { en: Date.now(), sobre };
  return sobre;
}

const inicioDelMes = (ahora: number): number => Date.parse(`${hoyPanama(ahora).slice(0, 7)}-01T00:00:00-05:00`);

/** Lo gastado en IA en lo que va del mes, en millonésimas de dólar. */
export async function iaDelMes(db: D1Database, ahora: number): Promise<number> {
  return (await uno<{ n: number }>(db, "SELECT COALESCE(SUM(costo_micro), 0) AS n FROM ia_consumo WHERE creado_en >= ?", inicioDelMes(ahora)))?.n ?? 0;
}

export interface IaIncluida {
  /** La llave, si todavía le queda del mes. */
  llave?: string;
  agotada: boolean;
  usado_micro: number;
  tope_micro: number;
  /** Por qué no se puede usar, en palabras. */
  fallo?: string;
}

/**
 * ¿Este negocio usa la IA de la agencia? Solo si su plan la incluye, la agencia
 * puso su llave, el modelo tiene precio conocido (sin precio no hay cómo
 * contar el tope) y no ha pasado el tope del mes.
 */
export async function iaIncluida(ctx: { env: Env; db: D1Database; ahora?: number }, e: Pick<Empresa, "plan">, modelo: string): Promise<IaIncluida | null> {
  const p = planDe(e);
  if (!p?.ia_incluida || !p.ia_tope) return null;
  const tope = p.ia_tope * 10_000;
  const usado = await iaDelMes(ctx.db, ctx.ahora ?? Date.now());
  const base = { agotada: usado >= tope, usado_micro: usado, tope_micro: tope };
  if (base.agotada) return { ...base, fallo: "Se acabó la IA incluida en su plan por este mes. Vuelve el día 1, o puede poner su propia llave en Ajustes › Conexiones." };
  if (!costoMicro(modelo, 1_000_000, 1_000_000)) return { ...base, fallo: "La IA incluida en su plan no cubre ese modelo. Escoja otro en Ajustes › Conexiones." };
  const sobre = await sobreDeLaAgencia(ctx.env);
  if (!sobre) return { ...base, fallo: "Su plan incluye la IA, pero quien le alquila el sistema todavía no la ha conectado." };
  try {
    return { ...base, llave: await descifrar(sobre, ctx.env.OS_MASTER_KEY) };
  } catch {
    return { ...base, fallo: "No se pudo leer la llave de la IA incluida. Avise a quien le alquila el sistema." };
  }
}

// ── La entrada de Soporte ─────────────────────────────────────────────────
export interface EntradaSoporte {
  id: string;
  motivo: string;
  pedida_por: string;
  estado: "pedida" | "permitida" | "negada" | "terminada";
  pedida_en: number;
  resuelta_por: string | null;
  resuelta_en: number | null;
  vence_en: number | null;
  veces: number;
  ultima_entrada_en: number | null;
  terminada_en: number | null;
  /** Permitida y todavía dentro del plazo. */
  vigente: boolean;
}
const CAMPOS_ENTRADA = "id, motivo, pedida_por, estado, pedida_en, resuelta_por, resuelta_en, vence_en, veces, ultima_entrada_en, terminada_en";

export async function entradasDe(db: D1Database, ahora: number, limite = 10): Promise<EntradaSoporte[]> {
  const filas = await todos<Omit<EntradaSoporte, "vigente">>(db, `SELECT ${CAMPOS_ENTRADA} FROM soporte_entradas ORDER BY pedida_en DESC LIMIT ?`, limite);
  return filas.map((f) => ({ ...f, vigente: f.estado === "permitida" && (f.vence_en ?? 0) > ahora }));
}

/** La agencia pide permiso: queda a la vista del negocio, que decide. */
export async function pedirEntrada(ctx: Ctx, reg: EmpresaRegistrada, motivo: string): Promise<{ id: string; ya_permitida: boolean }> {
  const alla = ctxEn(ctx, reg);
  const hay = (await entradasDe(alla.db, ctx.ahora, 5)).find((x) => x.vigente || x.estado === "pedida");
  if (hay?.vigente) return { id: hay.id, ya_permitida: true };
  if (hay) throw new ErrorUsuario("Ya hay un pedido esperando su respuesta. El negocio lo ve en Ajustes › Soporte.", "conflicto");
  const eid = nuevoId("sen");
  await alla.db.batch([
    alla.db.prepare("INSERT INTO soporte_entradas (id, motivo, pedida_por, pedida_en) VALUES (?, ?, ?, ?)").bind(eid, motivo, ctx.usuario.nombre, ctx.ahora),
    sentenciaAviso(alla, { para: ["administrador"], tipo: "soporte", texto: `Soporte pide permiso para entrar a su sistema a ayudarle: ${motivo}`, enlace: "/soporte#entrada", entidad: "soporte_entrada", entidadId: eid }),
    sentenciaBitacora(alla, { entidad: "soporte_entrada", entidadId: eid, accion: "pedida", despues: { por: ctx.usuario.nombre, motivo } }),
  ]);
  await sentenciaBitacora(ctx, { entidad: "cliente_del_sistema", entidadId: reg.slug, accion: "pidió entrar como soporte", despues: { motivo } }).run();
  return { id: eid, ya_permitida: false };
}

/** Un pase de un solo uso (dos minutos) para entrar con el permiso vigente. */
export async function paseDeEntrada(ctx: Ctx, reg: EmpresaRegistrada): Promise<string> {
  const alla = ctxEn(ctx, reg);
  const e = (await entradasDe(alla.db, ctx.ahora, 5)).find((x) => x.vigente);
  if (!e) throw new ErrorUsuario("Ese negocio no ha dado permiso para entrar (o ya venció). Pídaselo primero.", "prohibido");
  const pase = token(32);
  await alla.db.prepare("UPDATE soporte_entradas SET pase_hash = ?, pase_vence = ? WHERE id = ?").bind(await sha256(pase), ctx.ahora + 2 * 60_000, e.id).run();
  await sentenciaBitacora(ctx, { entidad: "cliente_del_sistema", entidadId: reg.slug, accion: "entró como soporte", despues: { permiso: e.id } }).run();
  const host = reg.hosts[0] ?? `${reg.slug}crm.juancitoads.com`;
  return `https://${host}/soporte/entrar?pase=${pase}`;
}

// ── Uso y errores ─────────────────────────────────────────────────────────
export interface UsoNegocio {
  slug: string;
  nombre: string;
  plan: LimitesPlan | null;
  personas: number;
  facturas_mes: number;
  conversaciones_mes: number;
  respuestas_del_bot_mes: number;
  ia_mes_micro: number;
  ia_mes_texto: string;
  ia_propia: boolean;
  errores_7_dias: number;
  errores: { en: number; metodo: string; ruta: string; mensaje: string }[];
  entradas: EntradaSoporte[];
}

const dolares = (micro: number): string => `$${(micro / 1_000_000).toFixed(2)}`;

/** Cuánto usa un negocio y qué le ha fallado: solo cuentas, nunca contenido. */
export async function usoDe(env: Env, reg: EmpresaRegistrada, ahora: number): Promise<UsoNegocio> {
  const { db } = recursosDe(env, reg);
  const mes = inicioDelMes(ahora);
  const r = await db.batch<Record<string, unknown>>([
    db.prepare("SELECT nombre, plan, json_extract(ajustes, '$.bot.llave') IS NOT NULL AS ia_propia FROM empresa WHERE id = 1"),
    db.prepare("SELECT COUNT(*) AS n FROM usuarios WHERE activo = 1 AND rol <> 'agente' AND id <> ?").bind(ID_SOPORTE),
    db.prepare("SELECT COUNT(*) AS n FROM facturas WHERE estado = 'publicada' AND creada_en >= ?").bind(mes),
    db.prepare("SELECT COUNT(*) AS n FROM conversaciones WHERE ultimo_en >= ?").bind(mes),
    db.prepare("SELECT COUNT(*) AS n FROM ia_consumo WHERE uso = 'bot' AND creado_en >= ?").bind(mes),
    db.prepare("SELECT COALESCE(SUM(costo_micro), 0) AS n FROM ia_consumo WHERE creado_en >= ?").bind(mes),
    db.prepare("SELECT COUNT(*) AS n FROM errores_del_sistema WHERE en >= ?").bind(ahora - 7 * DIA),
    db.prepare("SELECT en, metodo, ruta, mensaje FROM errores_del_sistema ORDER BY id DESC LIMIT 10"),
  ]);
  const n = (i: number) => Number(r[i]!.results[0]?.n ?? 0);
  const emp = r[0]!.results[0] ?? {};
  return {
    slug: reg.slug,
    nombre: String(emp.nombre || reg.slug),
    plan: planDe({ plan: String(emp.plan ?? "") }),
    personas: n(1),
    facturas_mes: n(2),
    conversaciones_mes: n(3),
    respuestas_del_bot_mes: n(4),
    ia_mes_micro: n(5),
    ia_mes_texto: dolares(n(5)),
    ia_propia: emp.ia_propia === 1,
    errores_7_dias: n(6),
    errores: r[7]!.results as UsoNegocio["errores"],
    entradas: await entradasDe(db, ahora, 5),
  };
}

// ── Novedades ─────────────────────────────────────────────────────────────
export interface Novedad { id: string; titulo: string; texto: string; enlace: string | null; publicada_en: number; por: string; negocios: number }

/** Cuenta lo nuevo en cada negocio (o solo en los que se digan) y deja el aviso. */
export async function publicarNovedad(ctx: Ctx, n: { titulo: string; texto: string; enlace?: string }, solo?: string[]): Promise<Novedad> {
  const nid = nuevoId("nov");
  let llego = 0;
  for (const reg of negociosAlquilados().filter((e) => !solo?.length || solo.includes(e.slug))) {
    try {
      const alla = ctxEn(ctx, reg);
      const f = await uno<{ instalada: number }>(alla.db, "SELECT instalada FROM empresa WHERE id = 1");
      if (!f?.instalada) continue;
      await alla.db.batch([
        alla.db.prepare("INSERT OR IGNORE INTO novedades (id, titulo, texto, enlace, publicada_en) VALUES (?, ?, ?, ?, ?)").bind(nid, n.titulo, n.texto, n.enlace ?? null, ctx.ahora),
        sentenciaAviso(alla, { para: ["administrador", "gerencia"], tipo: "novedad", texto: `Novedad del sistema: ${n.titulo}`, enlace: "/novedades", entidad: "novedad", entidadId: nid }),
      ]);
      llego++;
    } catch (err) {
      console.error(`novedad: no llegó a ${reg.slug}`, err);
    }
  }
  await ctx.db.batch([
    ctx.db.prepare("INSERT INTO novedades (id, titulo, texto, enlace, publicada_en, por, negocios) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(nid, n.titulo, n.texto, n.enlace ?? null, ctx.ahora, ctx.usuario.nombre, llego),
    sentenciaBitacora(ctx, { entidad: "novedad", entidadId: nid, accion: "publicada", despues: { titulo: n.titulo, negocios: llego } }),
  ]);
  return { id: nid, titulo: n.titulo, texto: n.texto, enlace: n.enlace ?? null, publicada_en: ctx.ahora, por: ctx.usuario.nombre, negocios: llego };
}

// ── Plantillas por tipo de negocio ────────────────────────────────────────
export interface Plantilla { id: string; nombre: string; descripcion: string; modo: Modo; modulos: string[]; de_fabrica: boolean }

const BASE = ["contactos", "articulos", "ventas", "facturacion", "gastos", "crm", "conocimiento"];
/** Tres puntos de partida. Las propias se guardan en la agencia y se pueden cambiar. */
export const PLANTILLAS_DE_FABRICA: readonly Plantilla[] = [
  { id: "fab_tienda", nombre: "Tienda", descripcion: "Vende productos: catálogo, existencias, facturas y chat.", modo: "productos", modulos: [...BASE, "inventario"], de_fabrica: true },
  { id: "fab_servicios", nombre: "Servicios", descripcion: "Vende su trabajo: cotizaciones, facturas, igualas y chat.", modo: "servicios", modulos: BASE, de_fabrica: true },
  { id: "fab_completo", nombre: "Negocio completo", descripcion: "Productos y servicios, con contabilidad y estadísticas.", modo: "ambos", modulos: [...BASE, "inventario", "compras", "contabilidad", "estadisticas"], de_fabrica: true },
];

export async function plantillasDe(db: D1Database): Promise<Plantilla[]> {
  const propias = await todos<{ id: string; nombre: string; descripcion: string; modo: Modo; modulos: string }>(db, "SELECT id, nombre, descripcion, modo, modulos FROM plantillas_de_negocio WHERE activa = 1 ORDER BY nombre");
  return [...propias.map((p) => ({ ...p, modulos: jsonSeguro<string[]>(p.modulos, []), de_fabrica: false })), ...PLANTILLAS_DE_FABRICA];
}

/** Deja un negocio con los módulos de la plantilla. El giro solo se toca si todavía nadie creó la cuenta. */
export async function aplicarPlantilla(ctx: Ctx, reg: EmpresaRegistrada, p: Plantilla): Promise<{ modo_cambiado: boolean }> {
  const alla = ctxEn(ctx, reg);
  const f = await uno<{ instalada: number; modo: Modo }>(alla.db, "SELECT instalada, modo FROM empresa WHERE id = 1");
  if (!f) throw new ErrorUsuario("Ese negocio todavía no tiene su base lista.", "no_encontrado");
  const modulos = Object.fromEntries(MODULOS_DE_PLAN.map((m) => [m.id, p.modulos.includes(m.id)]));
  const cambiaModo = !f.instalada && f.modo !== p.modo;
  await alla.db.batch([
    alla.db.prepare(`UPDATE empresa SET modulos = ?, ${cambiaModo ? "modo = ?, " : ""}actualizada_en = ? WHERE id = 1`).bind(...[JSON.stringify(modulos), ...(cambiaModo ? [p.modo] : []), ctx.ahora]),
    sentenciaBitacora(alla, { entidad: "empresa", entidadId: "1", accion: "plantilla", despues: { plantilla: p.nombre, modulos: p.modulos } }),
  ]);
  await sentenciaBitacora(ctx, { entidad: "cliente_del_sistema", entidadId: reg.slug, accion: "plantilla puesta", despues: { plantilla: p.nombre } }).run();
  return { modo_cambiado: cambiaModo };
}
