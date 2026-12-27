import type { Ctx } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import { moduloEncendido } from "../nucleo/empresa";
import { id, todos, uno } from "../nucleo/db";
import { impuestoDe } from "../nucleo/dinero";
import { normalizarCelular } from "../nucleo/formatos";
import { sentenciaAviso } from "../nucleo/avisos";
import { exencionDelBot, motivoExencion } from "./exentos";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { descifrar } from "../seguridad/cripto";
import { frenoPuesto } from "../acciones/sistema";
import { type Canal, type Entrante, credencialesDe, enviarTexto } from "../canales/conectores";
import { CLASES, NOMBRE_ADJUNTO, claseDe, guardarAdjunto, soloEtiqueta } from "../canales/adjuntos";
import { puenteDe } from "../canales/puente";
import { buscarFichas, claveDe, palabrasDe, sinTildes } from "./conocimiento";
import { type ConfigCerebro, type DatoVivo, type EntradaCerebro, MODELO_POR_DEFECTO, type SalidaCerebro, esSaludo, pensar, responderSaludo } from "./cerebro";
import { type Revision, limpiarTrato, revisarRespuesta } from "./revisor";
import { sqlDelModo } from "../nucleo/giro";
import type { Modo } from "../nucleo/modulos";
import { anotarUso } from "../nucleo/ia";

/**
 * El motor de las conversaciones: lo que pasa cuando un cliente escribe.
 *
 *   guarda el mensaje → ¿le toca al bot? → junta conocimiento y datos vivos →
 *   piensa → la guardia revisa → manda (o pasa a una vendedora).
 *
 * El bot calla cuando: el módulo está apagado, el canal tiene el bot apagado,
 * el freno de emergencia está puesto, el contacto está exento del bot (por su
 * interruptor o por una etiqueta «sin bot»), una persona tomó la conversación
 * o escribió hace poco (desde el panel o desde el teléfono de la empresa).
 */

export interface AjustesBot {
  trato: "usted" | "tu";
  descripcion: string;
  /** Cómo se presenta cuando el cliente solo saluda. Vacío: la presentación de siempre. */
  saludo: string;
  horas_callado: number;
  /** Cuánto espera por si el cliente sigue escribiendo, para contestar una sola vez. */
  espera_seg: number;
  /** Si nadie atiende la conversación en estas horas, la retoma el bot cuando el cliente vuelva a escribir. 0: nunca. */
  horas_volver: number;
  proveedor: "simulado" | "anthropic";
  modelo: string;
  llave?: string;
}

export function ajustesBot(e: Empresa): AjustesBot {
  const a = (e.ajustes.bot ?? {}) as Partial<AjustesBot>;
  return {
    trato: a.trato === "tu" ? "tu" : "usted",
    descripcion: a.descripcion ?? "",
    saludo: a.saludo ?? "",
    horas_callado: a.horas_callado ?? 12,
    espera_seg: a.espera_seg ?? 6,
    horas_volver: a.horas_volver ?? 24,
    proveedor: a.proveedor === "anthropic" ? "anthropic" : "simulado",
    modelo: a.modelo || MODELO_POR_DEFECTO,
    ...(a.llave ? { llave: a.llave } : {}),
  };
}

export async function configCerebro(ctx: Pick<Ctx, "env">, e: Empresa): Promise<ConfigCerebro> {
  const a = ajustesBot(e);
  if (a.proveedor !== "anthropic" || !a.llave) return { proveedor: "simulado", modelo: a.modelo };
  try {
    return { proveedor: "anthropic", modelo: a.modelo, llave: await descifrar(a.llave, ctx.env.OS_MASTER_KEY) };
  } catch {
    return { proveedor: "simulado", modelo: a.modelo, fallo: "No se pudo leer la llave de la IA guardada. Póngala otra vez en Ajustes › Conexiones." };
  }
}

export interface Conversacion {
  id: string;
  canal_id: string;
  externo: string;
  contacto_id: string | null;
  nombre: string | null;
  estado: "abierta" | "cerrada";
  atiende: "bot" | "persona";
  asignada_a: string | null;
  bot_callado_hasta: number | null;
  motivo_persona: string | null;
  no_leidos: number;
  ultimo_texto: string | null;
  ultimo_en: number | null;
}

/** Hasta cuántos artículos se le muestran todos al bot. */
const CATALOGO_CORTO = 40;

/**
 * Datos vivos del catálogo: los artículos que la pregunta nombra (y los que
 * apuntan las fichas). Con Inventario encendido, «disponible» dice si hay en
 * la bodega principal — solo sí o no: al bot nunca le llega cuántos quedan.
 *
 * `resto` trae los demás artículos con precio si el catálogo es corto: sin
 * ellos el bot no puede sumar un plan con la pauta ni recomendar otro plan.
 */
export async function datosVivos(db: D1Database, pregunta: string, extraIds: string[] = [], conInventario = false, modo: Modo = "ambos"): Promise<{ datos: DatoVivo[]; resto: DatoVivo[] }> {
  const q = palabrasDe(pregunta);
  const existencia = conInventario
    ? `CASE WHEN tipo = 'producto' AND lleva_inventario = 1 THEN (SELECT COALESCE(SUM(m.cantidad), 0) FROM inventario_movimientos m JOIN bodegas b ON b.id = m.bodega_id WHERE m.articulo_id = articulos.id AND b.principal = 1) > 0 ELSE 1 END`
    : "1";
  const filas = await todos<{ id: string; nombre: string; tipo: string; precio: number; impuesto: string; activo: number; categoria: string; descripcion: string | null; hay: number }>(
    db,
    `SELECT id, nombre, tipo, precio, impuesto, activo, categoria, descripcion, ${existencia} AS hay FROM articulos WHERE activo = 1 AND ${sqlDelModo(modo)}`,
  );
  const texto = sinTildes(pregunta);
  const puntuadas = filas
    .map((a) => {
      const w = new Set(palabrasDe(`${a.nombre} ${a.categoria}`));
      let p = extraIds.includes(a.id) ? 10 : 0;
      if (texto.includes(sinTildes(a.nombre))) p += 5; // lo nombra completo
      for (const x of q) if (w.has(x) || [...w].some((y) => y.length > 4 && x.length > 4 && y.slice(0, 5) === x.slice(0, 5))) p += 1;
      return { a, p };
    })
    .filter((x) => x.p > 0)
    .sort((x, y) => y.p - x.p)
    .slice(0, 4);
  const vista = (a: (typeof filas)[number]): DatoVivo => ({
    articulo_id: a.id,
    nombre: a.nombre,
    tipo: a.tipo,
    precio: a.precio,
    con_impuesto: a.precio + impuestoDe(a.precio, a.impuesto),
    disponible: a.activo === 1 && a.hay === 1,
    ...(/\bprecio (es )?desde\b/i.test(a.descripcion ?? "") ? { desde: true } : {}),
  });
  const ya = new Set(puntuadas.map(({ a }) => a.id));
  return {
    datos: puntuadas.map(({ a }) => vista(a)),
    resto: filas.length <= CATALOGO_CORTO ? filas.filter((a) => !ya.has(a.id) && a.precio > 0).map(vista) : [],
  };
}

/** Reglas duras activas, por tipo. */
async function reglas(db: D1Database): Promise<{ nunca: string[]; pasar: string[]; siempre: string[] }> {
  const filas = await todos<{ tipo: string; texto: string }>(db, "SELECT tipo, texto FROM reglas_bot WHERE activa = 1");
  return {
    nunca: filas.filter((r) => r.tipo === "nunca_decir").map((r) => r.texto),
    pasar: filas.filter((r) => r.tipo === "pasar_a_persona").map((r) => r.texto),
    siempre: filas.filter((r) => r.tipo === "siempre").map((r) => r.texto),
  };
}

export interface Respuesta extends SalidaCerebro {
  bloqueada: string[];
  fichas: { id: string; titulo: string }[];
}

/**
 * Piensa la respuesta a un mensaje SIN mandarla. Lo usan el motor, el banco de
 * pruebas y «Probar el bot»: los tres ven exactamente lo mismo.
 */
export async function pensarRespuesta(ctx: Pick<Ctx, "env" | "db">, e: Empresa, pregunta: string, historial: { autor: string; texto: string }[] = []): Promise<Respuesta> {
  const a = ajustesBot(e);
  // El primer «Buen día» no lleva IA: se devuelve el saludo y se presenta, sin ofrecer nada.
  const saluda = esSaludo(pregunta);
  if (saluda && !historial.some((m) => m.autor !== "cliente")) {
    return { texto: responderSaludo({ empresa: e.nombre, trato: a.trato, pregunta, saludo: a.saludo }), pasar: false, sabia: true, bloqueada: [], fichas: [] };
  }
  const [fichas, r] = await Promise.all([saluda ? [] : buscarFichas(ctx.db, pregunta), reglas(ctx.db)]);
  const { datos, resto } = saluda ? { datos: [], resto: [] } : await datosVivos(ctx.db, pregunta, fichas.flatMap((f) => (f.articulo_id ? [f.articulo_id] : [])), moduloEncendido(e, "inventario"), e.modo);
  const entrada: EntradaCerebro = { empresa: e.nombre, modo: e.modo, descripcion: a.descripcion, trato: a.trato, historial, pregunta, fichas, datos, catalogo: resto, saludo: a.saludo, siempre: r.siempre, pasarSi: r.pasar };
  const articulos = [...datos, ...resto].filter((d) => d.precio > 0);
  const revisar = (texto: string): Revision =>
    revisarRespuesta(texto, {
      montosPermitidos: new Set(articulos.flatMap((d) => [d.precio, d.con_impuesto])),
      articulos,
      textosCliente: [...historial.filter((m) => m.autor === "cliente").map((m) => m.texto), pregunta],
      trato: a.trato,
      prohibidas: r.nunca,
    });
  const cfg = await configCerebro(ctx, e);
  const pensarLimpio = async (x: EntradaCerebro) => {
    const s = await pensar(x, cfg);
    if (s.uso) await anotarUso(ctx, "bot", s.uso).catch((err) => console.error("no se anotó el gasto de la IA", err));
    return { ...s, texto: limpiarTrato(s.texto) };
  };
  let salida = await pensarLimpio(entrada);
  let rev = revisar(salida.texto);
  // Una segunda oportunidad con el motivo a la vista. Con el cerebro simulado no: diría lo mismo.
  if (cfg.proveedor === "anthropic" && (!rev.ok || rev.redaccion.length)) {
    const nueva = await pensarLimpio({ ...entrada, correccion: { texto: salida.texto, motivos: [...rev.motivos, ...rev.redaccion] } });
    // Si ya había pedido una persona, corregir la redacción no lo deshace.
    const otra = salida.pasar && !nueva.pasar ? { ...nueva, pasar: true, ...(salida.motivo ? { motivo: salida.motivo } : {}) } : nueva;
    const revOtra = revisar(otra.texto);
    // Si solo era redacción y la segunda choca con la guardia, vale la primera.
    if (revOtra.ok || !rev.ok) [salida, rev] = [otra, revOtra];
  }
  const usadas = fichas.map((f) => ({ id: f.id, titulo: f.titulo }));
  if (rev.ok) return { ...salida, bloqueada: [], fichas: usadas };
  return {
    texto: "Déjeme confirmarlo con una persona del equipo para no darle un dato equivocado. Le escribe en breve.",
    pasar: true,
    motivo: `La guardia frenó la respuesta: ${rev.motivos.join(" ")}`,
    sabia: salida.sabia,
    bloqueada: rev.motivos,
    fichas: usadas,
    ...(salida.fallo ? { fallo: salida.fallo } : {}),
  };
}

/** La vendedora con menos conversaciones abiertas a su cargo (de las que reciben). */
export async function vendedoraDeTurno(db: D1Database): Promise<{ id: string; nombre: string; telegram_chat_id: string | null } | null> {
  return uno(
    db,
    `SELECT u.id, u.nombre, u.telegram_chat_id FROM usuarios u
     WHERE u.rol = 'vendedor' AND u.activo = 1 AND u.recibe_conversaciones = 1
     ORDER BY (SELECT COUNT(*) FROM conversaciones c WHERE c.asignada_a = u.id AND c.estado = 'abierta' AND c.atiende = 'persona'), u.creado_en
     LIMIT 1`,
  );
}

/** Busca o crea el contacto de quien escribe. Por WhatsApp, el celular es la llave. */
async function contactoDe(ctx: Ctx, canal: Canal, m: Entrante): Promise<string> {
  const celular = canal.tipo.startsWith("whatsapp") ? normalizarCelular(m.externo) : null;
  if (celular) {
    const c = await uno<{ id: string }>(ctx.db, "SELECT id FROM contactos WHERE celular = ?", celular);
    if (c) return c.id;
  }
  const cid = id("con");
  const nombre = (m.nombre ?? "").trim() || (celular ? `Cliente ${celular.slice(-4)}` : `Cliente de ${canal.nombre}`);
  await ctx.db
    .prepare("INSERT INTO contactos (id, nombre, nombre_confirmado, celular, es_cliente, origen, creado_por, creado_en, actualizado_en) VALUES (?, ?, 0, ?, 0, ?, 'sistema', ?, ?)")
    .bind(cid, nombre.slice(0, 120), celular, canal.tipo, ctx.ahora, ctx.ahora)
    .run();
  return cid;
}

export interface Resultado {
  conversacion_id: string;
  duplicado?: boolean;
  respondio?: string;
  paso_a_persona?: string;
  calla?: string;
}

/** Guarda un mensaje saliente y lo manda por el canal. */
export async function mandar(
  ctx: Ctx,
  canal: Canal,
  conv: Pick<Conversacion, "id" | "externo">,
  texto: string,
  autor: "bot" | "persona" | "sistema",
): Promise<{ id: string; envio: string; error?: string }> {
  const mid = id("msj");
  // Siempre después de lo último de la conversación: la respuesta no puede quedar antes de la pregunta.
  const ultimo = await uno<{ en: number | null }>(ctx.db, "SELECT MAX(creado_en) AS en FROM mensajes WHERE conversacion_id = ?", conv.id);
  const en = Math.max(ctx.ahora, Date.now(), (ultimo?.en ?? 0) + 1);
  await ctx.db
    .prepare("INSERT INTO mensajes (id, conversacion_id, direccion, autor, usuario_id, texto, envio, creado_en) VALUES (?, ?, 'saliente', ?, ?, ?, 'pendiente', ?)")
    .bind(mid, conv.id, autor, autor === "persona" ? ctx.usuario.id : null, texto, en)
    .run();
  const r = await enviarTexto(canal, await credencialesDe(canal, ctx.env.OS_MASTER_KEY), conv.externo, texto, puenteDe(ctx.env, ctx.empresa.slug));
  await ctx.db.batch([
    ctx.db.prepare("UPDATE mensajes SET envio = ?, externo_id = ?, error = ? WHERE id = ?").bind(r.envio, r.externo_id ?? null, r.error ?? null, mid),
    ctx.db.prepare("UPDATE conversaciones SET ultimo_texto = ?, ultimo_en = ?, actualizado_en = ? WHERE id = ?").bind(texto.slice(0, 200), en, ctx.ahora, conv.id),
    ...(r.envio === "fallido" ? [ctx.db.prepare("UPDATE canales SET ultimo_error = ?, actualizado_en = ? WHERE id = ?").bind(r.error ?? "falló el envío", ctx.ahora, canal.id)] : []),
  ]);
  return { id: mid, envio: r.envio, ...(r.error ? { error: r.error } : {}) };
}

/** Pasa la conversación a una persona: la asigna, avisa y, si hay interés de compra, abre una oportunidad. */
export async function pasarAPersona(ctx: Ctx, conv: Conversacion, motivo: string, interes: boolean): Promise<string> {
  const v = conv.asignada_a ? await uno<{ id: string; nombre: string; telegram_chat_id: string | null }>(ctx.db, "SELECT id, nombre, telegram_chat_id FROM usuarios WHERE id = ? AND activo = 1", conv.asignada_a) : await vendedoraDeTurno(ctx.db);
  const quien = v ? v.nombre : "nadie (no hay vendedoras que reciban)";
  const st: D1PreparedStatement[] = [
    ctx.db.prepare("UPDATE conversaciones SET atiende = 'persona', motivo_persona = ?, asignada_a = ?, actualizado_en = ? WHERE id = ?").bind(motivo.slice(0, 300), v?.id ?? null, ctx.ahora, conv.id),
    ctx.db
      .prepare("INSERT INTO mensajes (id, conversacion_id, direccion, autor, texto, envio, creado_en) VALUES (?, ?, 'saliente', 'sistema', ?, 'interno', MAX(?, COALESCE((SELECT MAX(creado_en) FROM mensajes WHERE conversacion_id = ?), 0) + 1))")
      .bind(id("msj"), conv.id, `Pasó a una persona (${quien}). Motivo: ${motivo}`.slice(0, 500), ctx.ahora, conv.id),
    sentenciaAviso(ctx, {
      para: v ? ["vendedor", "gerencia"] : ["gerencia", "administrador"],
      tipo: "conversacion",
      texto: `${conv.nombre ?? "Un cliente"} necesita una persona${v ? ` — le toca a ${v.nombre}` : ""}: ${motivo}`,
      enlace: `/conversaciones/${conv.id}`,
      entidad: "conversacion",
      entidadId: conv.id,
    }),
    sentenciaBitacora(ctx, { entidad: "conversacion", entidadId: conv.id, accion: "paso_a_persona", motivo: motivo.slice(0, 300), despues: { asignada_a: v?.id ?? null } }),
  ];
  if (interes && conv.contacto_id) {
    const abierta = await uno(ctx.db, "SELECT id FROM oportunidades WHERE contacto_id = ? AND etapa NOT IN ('ganada', 'perdida')", conv.contacto_id);
    if (!abierta) {
      st.push(
        ctx.db
          .prepare("INSERT INTO oportunidades (id, contacto_id, conversacion_id, titulo, etapa, vendedor_id, origen, creado_por, creado_en, actualizado_en) VALUES (?, ?, ?, ?, 'nueva', ?, 'bot', 'sistema', ?, ?)")
          .bind(id("opo"), conv.contacto_id, conv.id, `Interés por chat: ${(conv.ultimo_texto ?? "").slice(0, 80) || "consulta"}`, v?.id ?? null, ctx.ahora, ctx.ahora),
      );
    }
  }
  await ctx.db.batch(st);
  return quien;
}

const INTERES = /\b(precio|cu[aá]nto|cuesta|comprar|quiero|cotiza|cotizaci[oó]n|pedido|pedir|disponible|tienen|plan|paquete|contratar|servicio)\b/i;

/** La foto o el audio se baja después de contestarle al canal: el bot no espera por eso. */
async function bajarAdjunto(ctx: Ctx, canal: Canal, m: Entrante, mensajeId: string): Promise<void> {
  if (!m.archivo) return;
  const bajando = credencialesDe(canal, ctx.env.OS_MASTER_KEY).then((cred) => guardarAdjunto(ctx, canal, cred, m, mensajeId));
  if (ctx.despues) ctx.despues(bajando);
  else await bajando;
}

/** ¿Hay una persona a cargo ahora mismo, o escribió hace poco? */
async function tomadaPorPersona(ctx: Ctx, cid: string): Promise<boolean> {
  const c = await uno<{ atiende: string; hasta: number | null }>(ctx.db, "SELECT atiende, bot_callado_hasta AS hasta FROM conversaciones WHERE id = ?", cid);
  return c?.atiende === "persona" || (c?.hasta ?? 0) > ctx.ahora;
}

/**
 * ¿La conversación está con una persona que ya no la atiende? Cuenta desde lo
 * último que hizo alguien: escribir, tomarla, asignarla o recibirla del bot.
 */
async function seQuedoSola(ctx: Ctx, e: Empresa, conv: Conversacion): Promise<boolean> {
  const horas = ajustesBot(e).horas_volver;
  if (!horas) return false;
  const u = await uno<{ en: number | null }>(
    ctx.db,
    `SELECT MAX(en) AS en FROM (
       SELECT MAX(creado_en) AS en FROM mensajes WHERE conversacion_id = ?1 AND autor IN ('persona', 'sistema')
       UNION ALL SELECT MAX(en) FROM bitacora WHERE entidad = 'conversacion' AND entidad_id = ?1)`,
    conv.id,
  );
  return !!u?.en && u.en < ctx.ahora - horas * 3600_000;
}

/** La IA falló: se avisa al dueño, una vez cada seis horas (no una por mensaje). */
export async function avisarFalloIa(ctx: Ctx, fallo: string): Promise<void> {
  console.error("bot: la IA falló", fallo);
  const hace = await uno(ctx.db, "SELECT id FROM avisos WHERE tipo = 'ia_fallo' AND creado_en > ?", ctx.ahora - 6 * 3600_000);
  if (hace) return;
  await ctx.db.batch([
    sentenciaAviso(ctx, { para: ["gerencia", "administrador"], tipo: "ia_fallo", texto: `El bot está contestando sin IA: ${fallo} Mientras tanto usa las fichas tal cual y pasa a una persona lo que no sabe.`, enlace: "/ajustes/conexiones#t-bot", entidad: "bot", entidadId: "ia" }),
  ]);
}

/** Lo que pasa cuando llega un mensaje de un cliente. */
export async function procesarEntrante(ctx: Ctx, e: Empresa, canal: Canal, m: Entrante, o: { hayMas?: boolean } = {}): Promise<Resultado> {
  // 1. La conversación (una por canal y cliente).
  let conv = await uno<Conversacion>(ctx.db, "SELECT * FROM conversaciones WHERE canal_id = ? AND externo = ?", canal.id, m.externo);
  if (!conv) {
    const cid = await contactoDe(ctx, canal, m);
    const nid = id("cnv");
    await ctx.db
      .prepare("INSERT OR IGNORE INTO conversaciones (id, canal_id, externo, contacto_id, nombre, creado_en, actualizado_en) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(nid, canal.id, m.externo, cid, (m.nombre ?? "").slice(0, 120) || null, ctx.ahora, ctx.ahora)
      .run();
    conv = (await uno<Conversacion>(ctx.db, "SELECT * FROM conversaciones WHERE canal_id = ? AND externo = ?", canal.id, m.externo))!;
  }

  // 2. Lo escribió la empresa desde su teléfono o la app: es una persona; el bot calla.
  if (m.desdeLaEmpresa) {
    const eid = id("msj");
    const dicho = m.texto || (m.adjunto ? NOMBRE_ADJUNTO[claseDe(m.adjunto)] : "");
    const r = await ctx.db.batch([
      ctx.db.prepare("INSERT OR IGNORE INTO mensajes (id, conversacion_id, direccion, autor, texto, adjunto, externo_id, envio, creado_en) VALUES (?, ?, 'saliente', 'persona', ?, ?, ?, 'enviado', ?)").bind(eid, conv.id, dicho, m.adjunto ?? null, m.externo_id ?? null, ctx.ahora),
    ]);
    if ((r[0]?.meta.changes ?? 0) > 0) {
      await bajarAdjunto(ctx, canal, m, eid);
      const horas = ajustesBot(e).horas_callado;
      await ctx.db.prepare("UPDATE conversaciones SET bot_callado_hasta = ?, ultimo_texto = ?, ultimo_en = ?, actualizado_en = ? WHERE id = ?").bind(ctx.ahora + horas * 3600_000, dicho.slice(0, 200), ctx.ahora, ctx.ahora, conv.id).run();
    }
    return { conversacion_id: conv.id, calla: "Escribió la empresa desde su teléfono." };
  }

  // 3. El mensaje del cliente (si Meta lo reenvía, no se duplica).
  const texto = m.texto || (m.adjunto ? NOMBRE_ADJUNTO[claseDe(m.adjunto)] : "");
  const mid = id("msj");
  const ins = await ctx.db
    .prepare("INSERT OR IGNORE INTO mensajes (id, conversacion_id, direccion, autor, texto, adjunto, externo_id, envio, creado_en) VALUES (?, ?, 'entrante', 'cliente', ?, ?, ?, 'recibido', ?)")
    .bind(mid, conv.id, texto, m.adjunto ?? null, m.externo_id || null, ctx.ahora)
    .run();
  if (!ins.meta.changes) return { conversacion_id: conv.id, duplicado: true };
  await ctx.db.batch([
    ctx.db.prepare("UPDATE conversaciones SET no_leidos = no_leidos + 1, ultimo_texto = ?, ultimo_en = ?, ultimo_cliente_en = ?, estado = 'abierta', nombre = COALESCE(nombre, ?), actualizado_en = ? WHERE id = ?").bind(texto.slice(0, 200), ctx.ahora, ctx.ahora, m.nombre ?? null, ctx.ahora, conv.id),
    ctx.db.prepare("UPDATE canales SET ultimo_evento_en = ? WHERE id = ?").bind(ctx.ahora, canal.id),
  ]);
  conv = { ...conv, ultimo_texto: texto, estado: "abierta" };
  await bajarAdjunto(ctx, canal, m, mid);

  // 4. ¿Le toca al bot?
  if (conv.atiende === "persona" && (await seQuedoSola(ctx, e, conv))) {
    await ctx.db.batch([
      ctx.db.prepare("UPDATE conversaciones SET atiende = 'bot', asignada_a = NULL, bot_callado_hasta = NULL, motivo_persona = NULL, actualizado_en = ? WHERE id = ?").bind(ctx.ahora, conv.id),
      sentenciaBitacora(ctx, { entidad: "conversacion", entidadId: conv.id, accion: "vuelve_al_bot", motivo: "Nadie la atendió en el tiempo puesto en los ajustes del bot." }),
    ]);
    conv = { ...conv, atiende: "bot", asignada_a: null, bot_callado_hasta: null, motivo_persona: null };
  }
  const exento = motivoExencion(await exencionDelBot(ctx.db, conv.contacto_id));
  const calla =
    !moduloEncendido(e, "crm") ? "El módulo de conversaciones está apagado."
    : !canal.bot_activo ? "El bot está apagado en este canal."
    : frenoPuesto(e) ? "Freno de emergencia puesto."
    : exento ? exento
    : conv.atiende === "persona" ? "La atiende una persona."
    : conv.bot_callado_hasta && conv.bot_callado_hasta > ctx.ahora ? "Una persona escribió hace poco."
    : null;
  if (calla) {
    // Un aviso por tanda (el primer mensaje sin leer), no uno por mensaje.
    // El contacto exento sin nadie asignado avisa también a Gerencia y a la
    // administración: si no, nadie se enteraría de que escribió.
    const avisa = conv.no_leidos === 0 && (exento ? true : conv.atiende === "persona" && !!conv.asignada_a);
    if (avisa) {
      const nombre = conv.nombre ?? "Un cliente";
      await ctx.db.batch([
        sentenciaAviso(ctx, {
          para: conv.asignada_a ? ["vendedor"] : ["vendedor", "gerencia", "administrador"],
          tipo: "conversacion",
          texto: exento ? `${nombre} escribió (el bot no le contesta): ${texto.slice(0, 120)}` : `${nombre} volvió a escribir: ${texto.slice(0, 120)}`,
          enlace: `/conversaciones/${conv.id}`,
          entidad: "conversacion",
          entidadId: conv.id,
        }),
      ]);
    }
    return { conversacion_id: conv.id, calla };
  }
  if (m.adjunto && !m.texto && claseDe(m.adjunto) === "sticker") return { conversacion_id: conv.id, calla: "Solo mandó un sticker." };
  if (m.adjunto && !m.texto) {
    const quien = await pasarAPersona(ctx, conv, `Mandó ${CLASES[claseDe(m.adjunto)]} (una persona tiene que verlo).`, false);
    await mandar(ctx, canal, conv, "Gracias, lo recibimos. Una persona del equipo lo revisa y le escribe en breve.", "bot");
    return { conversacion_id: conv.id, paso_a_persona: quien };
  }

  // 5. Los mensajes seguidos se contestan juntos: el bot espera un momento y
  // solo responde quien llegó de último, con todo lo que el cliente escribió.
  if (o.hayMas) return { conversacion_id: conv.id, calla: "El cliente siguió escribiendo: se contesta todo junto." };
  const espera = ctx.agrupar ? ajustesBot(e).espera_seg : 0;
  if (espera > 0) {
    await new Promise((listo) => setTimeout(listo, espera * 1000));
    const ultimo = await uno<{ id: string }>(ctx.db, "SELECT id FROM mensajes WHERE conversacion_id = ? AND autor = 'cliente' ORDER BY creado_en DESC, rowid DESC LIMIT 1", conv.id);
    if (ultimo && ultimo.id !== mid) return { conversacion_id: conv.id, calla: "El cliente siguió escribiendo: se contesta todo junto." };
    if (await tomadaPorPersona(ctx, conv.id)) return { conversacion_id: conv.id, calla: "La tomó una persona." };
  }

  // 6. Pensar, revisar y mandar.
  const previos = (
    await todos<{ autor: string; texto: string }>(ctx.db, "SELECT autor, texto FROM mensajes WHERE conversacion_id = ? AND autor IN ('cliente', 'bot', 'persona') ORDER BY creado_en DESC, rowid DESC LIMIT 20", conv.id)
  ).reverse();
  // Lo que el cliente escribió desde la última respuesta es UNA pregunta.
  let corte = previos.length - 1;
  while (corte > 0 && previos[corte - 1]!.autor === "cliente") corte--;
  const juntos = previos.slice(corte).map((x) => x.texto).filter((x) => !soloEtiqueta(x));
  const pregunta = (juntos.length ? juntos.join("\n") : texto).slice(-2000);
  const r = await pensarRespuesta(ctx, e, pregunta, previos.slice(Math.max(0, corte - 12), corte));
  if (r.fallo) await avisarFalloIa(ctx, r.fallo);
  // Pensar toma unos segundos: si mientras tanto contestó una persona, manda ella.
  if (await tomadaPorPersona(ctx, conv.id)) return { conversacion_id: conv.id, calla: "La tomó una persona." };
  if (!r.sabia) await anotarPregunta(ctx, conv.id, pregunta);
  if (r.bloqueada.length) await ctx.db.batch([sentenciaBitacora(ctx, { entidad: "conversacion", entidadId: conv.id, accion: "guardia_freno", motivo: r.bloqueada.join(" ").slice(0, 500) })]);
  await mandar(ctx, canal, conv, r.texto, "bot");
  if (r.pasar) {
    const quien = await pasarAPersona(ctx, conv, r.motivo ?? "El bot pidió ayuda.", INTERES.test(pregunta));
    return { conversacion_id: conv.id, respondio: r.texto, paso_a_persona: quien };
  }
  return { conversacion_id: conv.id, respondio: r.texto };
}

/** Lo que el bot no supo: se agrupa por pregunta y se cuenta. */
export async function anotarPregunta(ctx: Pick<Ctx, "db" | "ahora">, conversacionId: string | null, pregunta: string): Promise<void> {
  const clave = claveDe(pregunta);
  if (!clave || sinTildes(pregunta).trim().length < 4) return;
  await ctx.db
    .prepare(
      `INSERT INTO preguntas_sin_respuesta (id, conversacion_id, pregunta, clave, creado_en, actualizado_en) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (clave) WHERE estado = 'pendiente' DO UPDATE SET veces = veces + 1, actualizado_en = excluded.actualizado_en`,
    )
    .bind(id("psr"), conversacionId, pregunta.slice(0, 500), clave, ctx.ahora, ctx.ahora)
    .run();
}
