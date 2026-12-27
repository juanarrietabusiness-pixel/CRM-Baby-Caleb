import type { Ctx } from "../nucleo/contexto";
import { iaIncluida } from "../plataforma/agencia";
import type { Empresa } from "../nucleo/empresa";
import { enPausa, moduloEncendido } from "../nucleo/empresa";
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
import { type Quien, abierto, ajustesVenta, conHorario, herramientasDeVenta, resumenCliente, textoSeguimiento } from "./venta";
import { aBase64, transcribir } from "./oido";
import { type ConfigCerebro, type DatoVivo, type EntradaCerebro, MODELO_POR_DEFECTO, type SalidaCerebro, esSaludo, loVeLaIa, pensar, responderSaludo } from "./cerebro";
import { type Revision, limpiarTrato, porcentajesEn, revisarRespuesta } from "./revisor";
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

export async function configCerebro(ctx: Pick<Ctx, "env"> & Partial<Pick<Ctx, "db" | "ahora">>, e: Empresa): Promise<ConfigCerebro> {
  const a = ajustesBot(e);
  if (a.proveedor !== "anthropic" || !a.llave) {
    // Sin llave propia: si su plan trae la IA, va por cuenta de quien le alquila, hasta el tope del mes.
    const inc = ctx.db ? await iaIncluida({ env: ctx.env, db: ctx.db, ...(ctx.ahora ? { ahora: ctx.ahora } : {}) }, e, a.modelo).catch(() => null) : null;
    if (inc?.llave) return { proveedor: "anthropic", modelo: a.modelo, llave: inc.llave };
    return { proveedor: "simulado", modelo: a.modelo, ...(inc?.fallo ? { fallo: inc.fallo } : {}) };
  }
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
  /** Lo que hizo (o haría, en un ensayo): cotizar, guardar datos… */
  hechos: string[];
  /** Lo que se deja anotado cuando el mensaje ya salió. */
  alMandar: D1PreparedStatement[];
}

export interface OpcionesPensar {
  /** Quién escribe. Sin esto es un ensayo: calcula igual, pero no guarda ni manda nada. */
  quien?: Quien;
  /** La foto o el PDF que mandó, si la IA lo puede ver. */
  archivo?: { id: string; mime: string; base64: string };
}

/**
 * Piensa la respuesta a un mensaje SIN mandarla. Lo usan el motor, el banco de
 * pruebas y «Probar el bot»: los tres ven exactamente lo mismo.
 */
export async function pensarRespuesta(ctx: Ctx, e: Empresa, pregunta: string, historial: { autor: string; texto: string }[] = [], o: OpcionesPensar = {}): Promise<Respuesta> {
  const a = ajustesBot(e);
  const venta = ajustesVenta(e);
  // El primer «Buen día» no lleva IA: se devuelve el saludo y se presenta, sin ofrecer nada.
  const saluda = esSaludo(pregunta);
  if (saluda && !historial.some((m) => m.autor !== "cliente")) {
    return { texto: responderSaludo({ empresa: e.nombre, trato: a.trato, pregunta, saludo: a.saludo }), pasar: false, sabia: true, bloqueada: [], fichas: [], hechos: [], alMandar: [] };
  }
  const [fichas, r] = await Promise.all([saluda ? [] : buscarFichas(ctx.db, pregunta), reglas(ctx.db)]);
  const { datos, resto } = saluda ? { datos: [], resto: [] } : await datosVivos(ctx.db, pregunta, fichas.flatMap((f) => (f.articulo_id ? [f.articulo_id] : [])), moduloEncendido(e, "inventario"), e.modo);
  const cliente = o.quien ? await resumenCliente(ctx.db, o.quien, e) : null;
  const caja = herramientasDeVenta(ctx, e, o.quien ?? null, { ensayo: !o.quien, ...(o.archivo ? { comprobante: o.archivo.id } : {}) });
  const entrada: EntradaCerebro = { empresa: e.nombre, modo: e.modo, descripcion: a.descripcion, trato: a.trato, historial, pregunta, fichas, datos, catalogo: resto, saludo: a.saludo, siempre: r.siempre, pasarSi: r.pasar, venta, caja, ...(cliente ? { cliente: cliente.texto } : {}), ...(o.archivo ? { archivo: o.archivo } : {}) };
  const articulos = [...datos, ...resto].filter((d) => d.precio > 0);
  const revisar = (texto: string): Revision =>
    revisarRespuesta(texto, {
      montosPermitidos: new Set(articulos.flatMap((d) => [d.precio, d.con_impuesto])),
      // Lo que calculó el código (la cotización) o ya está en la cuenta del cliente.
      montosSeguros: new Set([...caja.montos, ...(cliente?.montos ?? [])]),
      // Una promoción que el dueño publicó en su conocimiento se puede contar; otra rebaja, no.
      descuentos: { tope: venta.negociacion.activa ? venta.negociacion.tope : 0, publicados: porcentajesEn(fichas.map((f) => f.contenido).join("\n")) },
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
  if (rev.ok) return { ...salida, texto: [salida.texto, ...caja.anexos].join("\n\n"), bloqueada: [], fichas: usadas, hechos: caja.hechos, alMandar: caja.alMandar };
  return {
    texto: "Déjeme confirmarlo con una persona del equipo para no darle un dato equivocado. Le escribe en breve.",
    pasar: true,
    motivo: `La guardia frenó la respuesta: ${rev.motivos.join(" ")}`,
    sabia: salida.sabia,
    bloqueada: rev.motivos,
    fichas: usadas,
    hechos: caja.hechos,
    alMandar: [],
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

interface Oido {
  archivo_id: string | null;
  /** Lo que dice la nota de voz. */
  dicho: string | null;
}

/**
 * La foto o el audio se baja mientras se le contesta al canal; una nota de voz
 * además se escribe. Nunca lanza. El bot lo espera solo si le toca contestar.
 */
function bajarAdjunto(ctx: Ctx, e: Empresa, canal: Canal, m: Entrante, mensajeId: string): Promise<Oido> {
  if (!m.archivo) return Promise.resolve({ archivo_id: null, dicho: null });
  const bajando = credencialesDe(canal, ctx.env.OS_MASTER_KEY)
    .then((cred) => guardarAdjunto(ctx, canal, cred, m, mensajeId))
    .then(async (aid): Promise<Oido> => ({ archivo_id: aid, dicho: aid && claseDe(m.adjunto) === "audio" && ajustesVenta(e).entender_audios ? await transcribir(ctx, aid, mensajeId) : null }))
    .catch((): Oido => ({ archivo_id: null, dicho: null }));
  ctx.despues?.(bajando);
  return bajando;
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

/** Por qué el bot no contesta en esta conversación, o null si le toca. */
async function porQueCalla(ctx: Ctx, e: Empresa, canal: Canal, conv: Conversacion): Promise<{ calla: string | null; exento: string | null }> {
  const exento = motivoExencion(await exencionDelBot(ctx.db, conv.contacto_id));
  const calla =
    !moduloEncendido(e, "crm") ? "El módulo de conversaciones está apagado."
    : !canal.bot_activo ? "El bot está apagado en este canal."
    : enPausa(e) ? "El servicio está en pausa."
    : frenoPuesto(e) ? "Freno de emergencia puesto."
    : exento ? exento
    : conv.atiende === "persona" ? "La atiende una persona."
    : conv.bot_callado_hasta && conv.bot_callado_hasta > ctx.ahora ? "Una persona escribió hace poco."
    : null;
  return { calla, exento };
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
      const bajando = bajarAdjunto(ctx, e, canal, m, eid);
      if (!ctx.despues) await bajando;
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
    ctx.db.prepare("UPDATE conversaciones SET no_leidos = no_leidos + 1, ultimo_texto = ?, ultimo_en = ?, ultimo_cliente_en = ?, seguimientos = 0, estado = 'abierta', nombre = COALESCE(nombre, ?), actualizado_en = ? WHERE id = ?").bind(texto.slice(0, 200), ctx.ahora, ctx.ahora, m.nombre ?? null, ctx.ahora, conv.id),
    ctx.db.prepare("UPDATE canales SET ultimo_evento_en = ? WHERE id = ?").bind(ctx.ahora, canal.id),
  ]);
  conv = { ...conv, ultimo_texto: texto, estado: "abierta" };
  const oyendo = bajarAdjunto(ctx, e, canal, m, mid);
  if (!ctx.despues) await oyendo;

  // 4. ¿Le toca al bot?
  if (conv.atiende === "persona" && (await seQuedoSola(ctx, e, conv))) {
    await ctx.db.batch([
      ctx.db.prepare("UPDATE conversaciones SET atiende = 'bot', asignada_a = NULL, bot_callado_hasta = NULL, motivo_persona = NULL, actualizado_en = ? WHERE id = ?").bind(ctx.ahora, conv.id),
      sentenciaBitacora(ctx, { entidad: "conversacion", entidadId: conv.id, accion: "vuelve_al_bot", motivo: "Nadie la atendió en el tiempo puesto en los ajustes del bot." }),
    ]);
    conv = { ...conv, atiende: "bot", asignada_a: null, bot_callado_hasta: null, motivo_persona: null };
  }
  const { calla, exento } = await porQueCalla(ctx, e, canal, conv);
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
    const clase = claseDe(m.adjunto);
    const venta = ajustesVenta(e);
    // Lo que el bot no puede oír ni ver, lo atiende una persona.
    const entiende =
      clase === "audio" ? venta.entender_audios && !!(await oyendo).dicho
      : clase === "imagen" || clase === "documento" ? venta.entender_fotos && (await configCerebro(ctx, e)).proveedor === "anthropic" && !!(await archivoVisible(ctx, (await oyendo).archivo_id))
      : false;
    if (!entiende) {
      const quien = await pasarAPersona(ctx, conv, `Mandó ${CLASES[clase]} (una persona tiene que verlo).`, false);
      const tu = ajustesBot(e).trato === "tu";
      await mandar(ctx, canal, conv, conHorario(`Gracias, lo recibimos. Una persona del equipo lo revisa y ${tu ? "te" : "le"} escribe en breve.`, venta, ctx.ahora, ajustesBot(e).trato), "bot");
      return { conversacion_id: conv.id, paso_a_persona: quien };
    }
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

  return contestar(ctx, e, canal, conv, texto);
}

/** El archivo que la IA puede ver (foto o PDF, no muy pesado). */
async function archivoVisible(ctx: Ctx, aid: string | null): Promise<{ id: string; mime: string; clave: string } | null> {
  if (!aid) return null;
  const a = await uno<{ id: string; mime: string; tamano: number; clave: string }>(ctx.db, "SELECT id, tipo_mime AS mime, tamano, clave_r2 AS clave FROM archivos WHERE id = ?", aid);
  return a && loVeLaIa(a.mime, a.tamano) ? a : null;
}

/** 6. Pensar, revisar y mandar: contesta todo lo que el cliente escribió desde la última respuesta. */
async function contestar(ctx: Ctx, e: Empresa, canal: Canal, conv: Conversacion, texto: string): Promise<Resultado> {
  const previos = (
    await todos<{ autor: string; texto: string; archivo_id: string | null }>(ctx.db, "SELECT autor, COALESCE(transcripcion, texto) AS texto, archivo_id FROM mensajes WHERE conversacion_id = ? AND autor IN ('cliente', 'bot', 'persona') ORDER BY creado_en DESC, rowid DESC LIMIT 20", conv.id)
  ).reverse();
  // Lo que el cliente escribió desde la última respuesta es UNA pregunta.
  let corte = previos.length - 1;
  while (corte > 0 && previos[corte - 1]!.autor === "cliente") corte--;
  const suyos = previos.slice(corte);
  const juntos = suyos.map((x) => x.texto).filter((x) => !soloEtiqueta(x));
  const pregunta = (juntos.length ? juntos.join("\n") : texto).slice(-2000);
  const venta = ajustesVenta(e);
  const mandado = suyos.map((x) => x.archivo_id).filter(Boolean).at(-1) ?? null;
  const visible = mandado && venta.entender_fotos && (await configCerebro(ctx, e)).proveedor === "anthropic" ? await archivoVisible(ctx, mandado) : null;
  const objeto = visible ? await ctx.r2.get(visible.clave) : null;
  const r = await pensarRespuesta(ctx, e, pregunta, previos.slice(Math.max(0, corte - 12), corte), {
    ...(conv.contacto_id ? { quien: { conversacion_id: conv.id, contacto_id: conv.contacto_id } } : {}),
    ...(visible && objeto ? { archivo: { id: visible.id, mime: visible.mime, base64: aBase64(await objeto.arrayBuffer()) } } : {}),
  });
  if (r.fallo) await avisarFalloIa(ctx, r.fallo);
  // Pensar toma unos segundos: si mientras tanto contestó una persona, manda ella.
  if (await tomadaPorPersona(ctx, conv.id)) return { conversacion_id: conv.id, calla: "La tomó una persona." };
  if (!r.sabia) await anotarPregunta(ctx, conv.id, pregunta);
  const notas = [
    ...(r.bloqueada.length ? [sentenciaBitacora(ctx, { entidad: "conversacion", entidadId: conv.id, accion: "guardia_freno", motivo: r.bloqueada.join(" ").slice(0, 500) })] : []),
    ...(r.hechos.length ? [sentenciaBitacora(ctx, { entidad: "conversacion", entidadId: conv.id, accion: "bot_hizo", motivo: r.hechos.join(" ").slice(0, 500) })] : []),
  ];
  if (notas.length) await ctx.db.batch(notas);
  const dicho = r.pasar ? conHorario(r.texto, venta, ctx.ahora, ajustesBot(e).trato) : r.texto;
  const salio = await mandar(ctx, canal, conv, dicho, "bot");
  if (r.alMandar.length && salio.envio !== "fallido") await ctx.db.batch(r.alMandar);
  if (r.pasar) {
    const quien = await pasarAPersona(ctx, conv, r.motivo ?? "El bot pidió ayuda.", INTERES.test(pregunta));
    return { conversacion_id: conv.id, respondio: dicho, paso_a_persona: quien };
  }
  return { conversacion_id: conv.id, respondio: dicho };
}

/**
 * La red de seguridad: si algo se cortó a mitad (el servidor, la IA), el
 * cliente quedó sin respuesta y nadie lo supo. Cada hora se contestan.
 */
export async function contestarLoQueQuedo(ctx: Ctx, e: Empresa): Promise<number> {
  const sueltas = await todos<Conversacion>(
    ctx.db,
    `SELECT v.* FROM conversaciones v JOIN canales k ON k.id = v.canal_id
      WHERE v.estado = 'abierta' AND v.atiende = 'bot' AND k.activo = 1 AND k.bot_activo = 1 AND k.tipo <> 'prueba'
        AND v.ultimo_cliente_en BETWEEN ? AND ?
        AND (SELECT m.autor || COALESCE(m.adjunto, '') FROM mensajes m WHERE m.conversacion_id = v.id AND m.autor IN ('cliente', 'bot', 'persona') ORDER BY m.creado_en DESC, m.rowid DESC LIMIT 1) LIKE 'cliente%'
        AND (SELECT COALESCE(m.adjunto, '') FROM mensajes m WHERE m.conversacion_id = v.id AND m.autor = 'cliente' ORDER BY m.creado_en DESC, m.rowid DESC LIMIT 1) NOT LIKE 'sticker%'
      LIMIT 10`,
    ctx.ahora - 3 * 3600_000,
    ctx.ahora - 3 * 60_000,
  );
  let n = 0;
  for (const conv of sueltas) {
    const canal = await uno<Canal>(ctx.db, "SELECT * FROM canales WHERE id = ?", conv.canal_id);
    if (!canal || (await porQueCalla(ctx, e, canal, conv)).calla) continue;
    try {
      await contestar({ ...ctx, ahora: Date.now() }, e, canal, conv, conv.ultimo_texto ?? "");
      n++;
    } catch (err) {
      console.error("bot: no se pudo contestar lo que quedó", err);
    }
  }
  return n;
}

const MAX_SEGUIMIENTOS = 20;
const HORAS_META = 23;

/**
 * A quien mostró interés y no respondió: uno o dos mensajes, con lo que
 * escribió el dueño. Nunca a quien ya compró, a quien atiende una persona, ni
 * fuera de las 24 horas que da Meta para escribir libre.
 */
export async function darSeguimiento(ctx: Ctx, e: Empresa): Promise<number> {
  const v = ajustesVenta(e);
  if (!v.seguimiento.activo || !moduloEncendido(e, "crm") || enPausa(e) || frenoPuesto(e) || !abierto(v.horario, ctx.ahora)) return 0;
  const h = 3600_000;
  const filas = await todos<Conversacion & { seguimientos: number; tipo: string }>(
    ctx.db,
    `SELECT v.*, k.tipo FROM conversaciones v JOIN canales k ON k.id = v.canal_id
      WHERE v.estado = 'abierta' AND v.atiende = 'bot' AND k.activo = 1 AND k.bot_activo = 1 AND k.tipo NOT IN ('prueba', 'telegram')
        AND v.contacto_id IS NOT NULL AND v.ultimo_cliente_en IS NOT NULL
        AND ((v.seguimientos = 0 AND v.ultimo_en < ?1) OR (v.seguimientos = 1 AND ?2 > 0 AND v.seguimiento_en < ?3))
        AND v.ultimo_cliente_en > ?4
        AND (k.tipo = 'whatsapp_qr' OR v.ultimo_cliente_en > ?5)
        AND (SELECT m.autor FROM mensajes m WHERE m.conversacion_id = v.id AND m.autor IN ('cliente', 'bot', 'persona') ORDER BY m.creado_en DESC, m.rowid DESC LIMIT 1) = 'bot'
        AND (EXISTS (SELECT 1 FROM oportunidades o WHERE o.contacto_id = v.contacto_id AND o.etapa NOT IN ('ganada', 'perdida'))
          OR EXISTS (SELECT 1 FROM ventas x WHERE x.contacto_id = v.contacto_id AND x.estado IN ('cotizacion', 'enviada')))
        AND NOT EXISTS (SELECT 1 FROM facturas f WHERE f.contacto_id = v.contacto_id AND f.estado = 'publicada' AND f.creada_en > v.ultimo_cliente_en - 86400000)
      ORDER BY v.ultimo_en LIMIT ?6`,
    ctx.ahora - v.seguimiento.primero_horas * h,
    v.seguimiento.segundo_horas,
    ctx.ahora - v.seguimiento.segundo_horas * h,
    ctx.ahora - 15 * 24 * h,
    ctx.ahora - HORAS_META * h,
    MAX_SEGUIMIENTOS,
  );
  let n = 0;
  for (const conv of filas) {
    const canal = await uno<Canal>(ctx.db, "SELECT * FROM canales WHERE id = ?", conv.canal_id);
    if (!canal || (await porQueCalla(ctx, e, canal, conv)).calla) continue;
    // Primero se anota: si dos pasadas coinciden, solo una lo manda.
    const mio = await ctx.db.prepare("UPDATE conversaciones SET seguimientos = seguimientos + 1, seguimiento_en = ? WHERE id = ? AND seguimientos = ?").bind(ctx.ahora, conv.id, conv.seguimientos).run();
    if (!mio.meta.changes) continue;
    const c = await uno<{ nombre: string; ok: number }>(ctx.db, "SELECT nombre, nombre_confirmado AS ok FROM contactos WHERE id = ?", conv.contacto_id);
    const texto = textoSeguimiento(v, ajustesBot(e).trato, c?.ok ? c.nombre : null);
    const r = await mandar(ctx, canal, conv, texto, "bot").catch(() => null);
    if (r && r.envio !== "fallido") n++;
  }
  return n;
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
