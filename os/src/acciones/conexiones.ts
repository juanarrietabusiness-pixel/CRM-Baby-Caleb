import { z } from "zod";
import { accion } from "./registro";
import type { Ctx, Usuario } from "../nucleo/contexto";
import { leerEmpresa, moduloEncendido } from "../nucleo/empresa";
import { esRol } from "../nucleo/roles";
import { ejecutarAccion } from "./ejecutar";
import { conversar } from "../agente/motor";
import { id, todos, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { cifrar, token } from "../seguridad/cripto";
import {
  CAMPOS_CANAL,
  type Canal,
  NOMBRE_CANAL,
  TIPOS_CANAL,
  type TipoCanal,
  credencialesDe,
  enviarConBotones,
  enviarTexto,
  nuevoSecretoWebhook,
  responderBoton,
  probarCanal,
  registrarWebhookTelegram,
} from "../canales/conectores";
import { MODELOS, MODELO_POR_DEFECTO, responderSaludo } from "../bot/cerebro";
import { datoVivoEn } from "../bot/conocimiento";
import { ajustesBot, procesarEntrante } from "../bot/motor";
import { CRM } from "./conversaciones";
import { despacharAvisosPush } from "./avisos-equipo";
import { puenteDe } from "../canales/puente";
import { MANDAN, MANDAN_Y_AGENTE } from "../nucleo/roles";


/** Vuelve a decirle a Telegram adónde y QUÉ mandar (mensajes y botones). Sirve para los bots conectados antes de que hubiera botones. */
export async function renovarTelegram(ctx: Ctx, k: Canal): Promise<void> {
  if (k.tipo !== "telegram" || k.modo !== "real" || !k.activo || !ctx.origen?.startsWith("https://")) return;
  const cred = await credencialesDe(k, ctx.env.OS_MASTER_KEY);
  if (!cred.token) return;
  const w = await registrarWebhookTelegram(cred.token, `${ctx.origen}/w/${ctx.empresa.slug}/${k.secreto}`);
  if (!w.ok) await ctx.db.prepare("UPDATE canales SET ultimo_error = ? WHERE id = ?").bind(w.detalle.slice(0, 300), k.id).run();
}

/** La vista de un canal: nunca devuelve credenciales, solo qué campos están puestos. */
async function vistaCanal(ctx: Ctx, k: Canal) {
  const cred = await credencialesDe(k, ctx.env.OS_MASTER_KEY);
  const campos = CAMPOS_CANAL[k.tipo].map((c) => ({ ...c, puesto: !!cred[c.id], valor: c.secreto ? undefined : cred[c.id] ?? "" }));
  return {
    id: k.id,
    tipo: k.tipo,
    tipo_texto: NOMBRE_CANAL[k.tipo],
    nombre: k.nombre,
    modo: k.modo,
    activo: k.activo,
    bot_activo: k.bot_activo,
    ultimo_evento_en: k.ultimo_evento_en,
    ultimo_error: k.ultimo_error,
    webhook: ctx.origen ? `${ctx.origen}/w/${ctx.empresa.slug}/${k.secreto}` : `/w/${ctx.empresa.slug}/${k.secreto}`,
    token_verificacion: k.secreto,
    campos,
  };
}

async function canalQr(ctx: Ctx, cid: string): Promise<Canal> {
  const k = await verCanal(ctx, cid);
  if (k.tipo !== "whatsapp_qr") throw new ErrorUsuario("Ese canal no es de WhatsApp por código QR.", "invalido");
  return k;
}

async function verCanal(ctx: Ctx, cid: string): Promise<Canal> {
  const k = await uno<Canal>(ctx.db, "SELECT * FROM canales WHERE id = ?", cid);
  if (!k) throw new ErrorUsuario("No encontré ese canal.", "no_encontrado");
  return k;
}

/** Los avisos pendientes salen a los teléfonos con los avisos encendidos y a los Telegram vinculados. Devuelve los que salieron por Telegram. */
export async function despacharAvisos(ctx: Ctx): Promise<number> {
  const [n] = await Promise.all([despacharAvisosTelegram(ctx), despacharAvisosPush(ctx).catch((err) => (console.warn(`avisos al teléfono ${ctx.empresa.slug}: ${String(err)}`), 0))]);
  return n;
}

async function despacharAvisosTelegram(ctx: Ctx): Promise<number> {
  const bot = await uno<Canal>(ctx.db, "SELECT * FROM canales WHERE tipo = 'telegram' AND activo = 1 ORDER BY creado_en LIMIT 1");
  const pendientes = await todos<{ id: string; para_roles: string; texto: string; enlace: string | null; tipo: string; entidad_id: string | null }>(ctx.db, "SELECT id, para_roles, texto, enlace, tipo, entidad_id FROM avisos WHERE telegram = 'pendiente' ORDER BY creado_en LIMIT 20");
  if (!pendientes.length) return 0;
  if (!bot) {
    await ctx.db.prepare("UPDATE avisos SET telegram = 'sin_configurar' WHERE telegram = 'pendiente'").run();
    return 0;
  }
  const cred = await credencialesDe(bot, ctx.env.OS_MASTER_KEY);
  const personas = await todos<{ rol: string; telegram_chat_id: string }>(ctx.db, "SELECT rol, telegram_chat_id FROM usuarios WHERE activo = 1 AND telegram_chat_id IS NOT NULL");
  const esperando = pendientes.some((a) => a.tipo === "por_confirmar") ? ((await uno<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM acciones_por_confirmar WHERE estado = 'pendiente' AND vence_en > ?", ctx.ahora))?.n ?? 0) : 0;
  let enviados = 0;
  for (const a of pendientes) {
    const roles = a.para_roles.split(",");
    const para = personas.filter((p) => roles.includes(p.rol));
    if (!para.length) {
      await ctx.db.prepare("UPDATE avisos SET telegram = 'no_aplica' WHERE id = ?").bind(a.id).run();
      continue;
    }
    let ok = false;
    for (const p of para) {
      const texto = `${a.texto}${a.enlace && ctx.origen ? `\n${ctx.origen}${a.enlace}` : ""}`;
      // Lo que espera aprobación llega con sus botones: se decide desde Telegram con un toque.
      const r =
        a.tipo === "por_confirmar" && a.entidad_id
          ? await enviarConBotones(bot, cred, p.telegram_chat_id, texto, [
              { texto: "✅ Aprobar", datos: `cnf:${a.entidad_id}:si` },
              { texto: "❌ Rechazar", datos: `cnf:${a.entidad_id}:no` },
              ...(esperando > 1 ? [{ texto: `📋 Ver las ${esperando}`, datos: "cnf:ver" }] : []),
            ])
          : await enviarTexto(bot, cred, p.telegram_chat_id, texto);
      ok ||= r.envio !== "fallido";
    }
    await ctx.db.prepare("UPDATE avisos SET telegram = ? WHERE id = ?").bind(ok ? "enviado" : "fallido", a.id).run();
    if (ok) enviados++;
  }
  return enviados;
}

/**
 * Lo que llega al bot de Telegram del equipo:
 *  · «/start CÓDIGO» vincula a la persona;
 *  · el toque de Aprobar / Rechazar decide lo que esperaba confirmación;
 *  · cualquier otro texto de una persona vinculada se lo pasa al agente (si está encendido).
 */
export async function telegramDelEquipo(ctx: Ctx, bot: Canal, chat: string, texto: string, boton?: { id: string; datos: string }): Promise<string> {
  const cred = await credencialesDe(bot, ctx.env.OS_MASTER_KEY);
  if (boton?.datos === "cnf:ver" || (!boton && /^\/pendientes\b/i.test(texto.trim()))) {
    const l = await listaPorAprobar(ctx, chat);
    if (boton) await responderBoton(bot, cred, boton.id, "Aquí va la lista.");
    if (l.lote) await enviarConBotones(bot, cred, chat, l.texto, [{ texto: `✅ Aprobar las ${l.n}`, datos: l.lote }]);
    else await enviarTexto(bot, cred, chat, l.texto);
    return l.texto;
  }
  if (boton) {
    const respuesta = await decidirDesdeTelegram(ctx, chat, boton.datos);
    await responderBoton(bot, cred, boton.id, respuesta);
    await enviarTexto(bot, cred, chat, respuesta);
    return respuesta;
  }
  const m = /^\/start\s+([A-Za-z0-9_-]{6,40})/.exec(texto.trim());
  let respuesta: string;
  if (m) {
    const u = await uno<{ id: string; nombre: string }>(ctx.db, "SELECT id, nombre FROM usuarios WHERE telegram_codigo = ? AND telegram_codigo_vence > ? AND activo = 1", m[1], ctx.ahora);
    if (u) {
      await ctx.db.batch([
        ctx.db.prepare("UPDATE usuarios SET telegram_chat_id = ?, telegram_codigo = NULL, telegram_codigo_vence = NULL, actualizado_en = ? WHERE id = ?").bind(chat, ctx.ahora, u.id),
        sentenciaBitacora({ ...ctx, usuario: { id: u.id, nombre: u.nombre, correo: "", rol: "vendedor" } }, { entidad: "usuario", entidadId: u.id, accion: "telegram_vinculado" }),
      ]);
      respuesta = `Listo, ${u.nombre}. Desde ahora le llegan aquí los avisos del sistema.`;
    } else respuesta = "Ese código no sirve o ya venció. Genere uno nuevo en Ajustes › Mi cuenta.";
  } else {
    const u = await personaDeTelegram(ctx.db, chat);
    const emp = await leerEmpresa(ctx.db);
    if (u && moduloEncendido(emp, "agente") && !texto.trim().startsWith("/")) {
      // El hilo de Telegram de la persona sigue mientras no pasen 12 horas.
      const hilo = await uno<{ id: string }>(ctx.db, "SELECT id FROM agente_hilos WHERE usuario_id = ? AND canal = 'telegram' AND actualizado_en > ? ORDER BY actualizado_en DESC LIMIT 1", u.id, ctx.ahora - 12 * 3600_000);
      const r = await conversar({ ...ctx, usuario: u, canal: "telegram" }, emp, { texto: texto.slice(0, 4000), canal: "telegram", ...(hilo ? { hilo_id: hilo.id } : {}) });
      respuesta = r.texto;
    } else {
      respuesta = u ? "Por aquí le llegan los avisos y lo que espera su aprobación." : "Para recibir avisos, vincule su cuenta desde Ajustes › Mi cuenta › Telegram.";
    }
  }
  await enviarTexto(bot, cred, chat, respuesta);
  return respuesta;
}

async function personaDeTelegram(db: D1Database, chat: string): Promise<Usuario | null> {
  const u = await uno<Usuario & { activo: number }>(db, "SELECT id, nombre, correo, rol, activo FROM usuarios WHERE telegram_chat_id = ? AND activo = 1", chat);
  if (!u || !esRol(u.rol) || u.rol === "agente") return null;
  return { id: u.id, nombre: u.nombre, correo: u.correo, rol: u.rol };
}

const POR_LISTA = 25;

/** Lo que espera aprobación, para verlo entero antes de aprobarlo de una vez. */
async function listaPorAprobar(ctx: Ctx, chat: string): Promise<{ texto: string; n: number; lote?: string }> {
  const u = await personaDeTelegram(ctx.db, chat);
  if (!u || !(MANDAN as readonly string[]).includes(u.rol)) return { texto: "Lo que espera aprobación lo ve Gerencia o Administración, con su Telegram vinculado.", n: 0 };
  const ps = await todos<{ id: string; resumen: string; quien: string; creada_en: number }>(ctx.db, "SELECT id, resumen, quien, creada_en FROM acciones_por_confirmar WHERE estado = 'pendiente' AND vence_en > ? ORDER BY creada_en, id LIMIT ?", ctx.ahora, POR_LISTA + 1);
  if (!ps.length) return { texto: "No hay nada esperando su aprobación.", n: 0 };
  const caben = ps.slice(0, POR_LISTA);
  const texto = `Esperan su aprobación:\n${caben.map((p, i) => `${i + 1}. ${p.resumen.slice(0, 120)}`).join("\n")}${ps.length > POR_LISTA ? "\n…y hay más: cuando apruebe estas, le muestro las que siguen." : ""}`;
  // El botón lleva la última de la lista: solo se aprueba lo que se mostró, no lo que llegue después.
  return { texto, n: caben.length, lote: `cnf:lote:${caben[caben.length - 1]!.id}` };
}

/** El toque de un botón «cnf:<id>:si|no»: lo decide la persona vinculada, con su rol (solo Gerencia y Administración). */
export async function decidirDesdeTelegram(ctx: Ctx, chat: string, datos: string): Promise<string> {
  const m = /^cnf:([a-z0-9_]+):(si|no)$/.exec(datos);
  const lote = /^cnf:lote:([a-z0-9_]+)$/.exec(datos);
  if (!m && !lote) return "No entendí ese botón.";
  const u = await personaDeTelegram(ctx.db, chat);
  if (!u) return "Este Telegram no está vinculado a ninguna persona activa.";
  if (lote) {
    const ids = await todos<{ id: string }>(
      ctx.db,
      `SELECT p.id FROM acciones_por_confirmar p, (SELECT creada_en, id FROM acciones_por_confirmar WHERE id = ?) u
       WHERE p.estado = 'pendiente' AND p.vence_en > ? AND (p.creada_en < u.creada_en OR (p.creada_en = u.creada_en AND p.id <= u.id)) ORDER BY p.creada_en, p.id LIMIT ?`,
      lote[1], ctx.ahora, POR_LISTA,
    );
    if (!ids.length) return "Esas ya estaban decididas.";
    const v = await ejecutarAccion({ ...ctx, usuario: u, canal: "telegram" }, "por_confirmar.decidir_varias", { ids: ids.map((x) => x.id), aprobar: true });
    if (!v.ok) return `No se pudo: ${v.mensaje}`;
    const x = (v as { datos: { decididas: number; fallidas: { mensaje: string }[] } }).datos;
    return `✅ Aprobadas y hechas: ${x.decididas}.${x.fallidas.length ? `\n⚠️ No se pudieron: ${x.fallidas.length}. ${x.fallidas.map((f) => f.mensaje).join(" ").slice(0, 600)}` : ""}`;
  }
  const r = await ejecutarAccion({ ...ctx, usuario: u, canal: "telegram" }, "por_confirmar.decidir", { id: m![1], aprobar: m![2] === "si" });
  if (!r.ok) return `No se pudo: ${r.mensaje}`;
  const d = (r as { datos?: { estado?: string } }).datos;
  return d?.estado === "aprobada" ? "✅ Aprobado y hecho." : "❌ Rechazado. No se hizo nada.";
}

/** Guarda los datos, el nombre y el modo de un canal. Los tokens (campos) solo llegan del panel. */
async function configurarCanal(ctx: Ctx, e: { id: string; nombre?: string; modo?: "simulado" | "real"; campos?: Record<string, string> }) {
  const k = await verCanal(ctx, e.id);
  const cred = await credencialesDe(k, ctx.env.OS_MASTER_KEY);
  const permitidos = new Set(CAMPOS_CANAL[k.tipo].map((c) => c.id));
  const cambiados: string[] = [];
  for (const [campo, valor] of Object.entries(e.campos ?? {})) {
    if (!permitidos.has(campo)) continue;
    const v = valor.trim();
    if (!v) continue;
    if (cred[campo] !== v) cambiados.push(campo);
    cred[campo] = v;
  }
  const modo = e.modo ?? k.modo;
  if (modo === "real") {
    const faltan = CAMPOS_CANAL[k.tipo].filter((c) => !cred[c.id] && c.id !== "app_secret").map((c) => c.etiqueta);
    if (faltan.length) throw new ErrorUsuario(`Para pasarlo a real faltan: ${faltan.join(", ")}.`, "invalido");
  }
  const ident = cred.phone_number_id ?? cred.page_id ?? cred.ig_id ?? null;
  await ctx.db.batch([
    ctx.db.prepare("UPDATE canales SET nombre = ?, modo = ?, identificador = ?, credenciales = ?, ultimo_error = NULL, actualizado_en = ? WHERE id = ?").bind(e.nombre ?? k.nombre, modo, ident, Object.keys(cred).length ? await cifrar(JSON.stringify(cred), ctx.env.OS_MASTER_KEY) : null, ctx.ahora, k.id),
    sentenciaBitacora(ctx, { entidad: "canal", entidadId: k.id, accion: "configurado", antes: { modo: k.modo }, despues: { modo, campos_cambiados: cambiados } }),
  ]);
  // El WhatsApp por QR: pasarlo a real enciende su línea en el puente (y
  // empieza a mostrar el QR); volverlo a simulado la apaga sin desvincular.
  if (k.tipo === "whatsapp_qr" && modo !== k.modo) {
    const p = puenteDe(ctx.env, ctx.empresa.slug);
    const r = modo === "real" ? await p.encender(k.id) : await p.apagar(k.id);
    if (!r.ok) await ctx.db.prepare("UPDATE canales SET ultimo_error = ? WHERE id = ?").bind(r.error.slice(0, 300), k.id).run();
    return { id: k.id, modo, ...(modo === "real" ? { whatsapp: r.ok ? "Línea encendida: abra «Escanear el QR»." : r.error } : {}) };
  }
  // El bot de Telegram se engancha solo: no hay que tocar nada en Telegram.
  if (k.tipo === "telegram" && modo === "real" && cred.token && ctx.origen?.startsWith("https://")) {
    const w = await registrarWebhookTelegram(cred.token, `${ctx.origen}/w/${ctx.empresa.slug}/${k.secreto}`);
    if (!w.ok) await ctx.db.prepare("UPDATE canales SET ultimo_error = ? WHERE id = ?").bind(w.detalle.slice(0, 300), k.id).run();
    return { id: k.id, modo, telegram: w.detalle };
  }
  return { id: k.id, modo };
}

export const accionesConexiones = [
  accion({
    id: "canales.listar",
    modulo: "ajustes",
    titulo: "Ver las conexiones (WhatsApp, Instagram, Facebook, Telegram)",
    descripcion: "Lista los canales conectados: tipo, modo (simulado o real), si el bot contesta ahí, último evento y último error. Nunca muestra tokens.",
    roles: MANDAN,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) => {
      const filas = await todos<Canal>(ctx.db, "SELECT * FROM canales ORDER BY creado_en");
      return { canales: await Promise.all(filas.map((k) => vistaCanal(ctx, k))), tipos: TIPOS_CANAL.map(([id, nombre]) => ({ id, nombre, campos: CAMPOS_CANAL[id] })) };
    },
  }),
  accion({
    id: "canales.crear",
    modulo: "ajustes",
    titulo: "Conectar un canal",
    descripcion: "Agrega un canal (whatsapp_api, whatsapp_qr, instagram, facebook, telegram o prueba). Empieza en modo simulado: no sale a internet hasta pasarlo a real. Los tokens se escriben solo en el panel.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({ tipo: z.enum(TIPOS_CANAL.map((t) => t[0]) as [TipoCanal, ...TipoCanal[]]), nombre: z.string().trim().min(2).max(80).optional() }),
    ejecutar: async (ctx, e) => {
      if (e.tipo === "telegram" && (await uno(ctx.db, "SELECT id FROM canales WHERE tipo = 'telegram'"))) throw new ErrorUsuario("Ya hay un Telegram del equipo conectado.", "conflicto");
      const cid = id("can");
      await ctx.db.batch([
        ctx.db.prepare("INSERT INTO canales (id, tipo, nombre, modo, bot_activo, secreto, creado_en, actualizado_en) VALUES (?, ?, ?, 'simulado', ?, ?, ?, ?)").bind(cid, e.tipo, e.nombre ?? NOMBRE_CANAL[e.tipo], e.tipo === "telegram" ? 0 : 1, nuevoSecretoWebhook(), ctx.ahora, ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "canal", entidadId: cid, accion: "creado", despues: { tipo: e.tipo } }),
      ]);
      return { id: cid };
    },
  }),
  accion({
    id: "canales.configurar",
    modulo: "ajustes",
    titulo: "Configurar un canal (datos, tokens y modo)",
    descripcion: "Guarda los datos del canal (los secretos se cifran; un campo vacío deja el valor anterior), el nombre y el modo: simulado (no sale a internet) o real. Solo en el panel.",
    roles: MANDAN,
    escribe: true,
    soloPanel: true,
    entrada: z.object({ id: z.string(), nombre: z.string().trim().min(2).max(80).optional(), modo: z.enum(["simulado", "real"]).optional(), campos: z.record(z.string(), z.string().max(2000)).optional() }),
    ejecutar: (ctx, e) => configurarCanal(ctx, e),
  }),
  accion({
    id: "canales.modo",
    modulo: "ajustes",
    titulo: "Cambiar el nombre o el modo de un canal",
    descripcion: "Le cambia el nombre a un canal o lo pasa a simulado (no sale a internet) o a real (le escribe a los clientes). Los tokens no van aquí: se escriben solo en el panel, y sin ellos no pasa a real.",
    roles: MANDAN,
    escribe: true,
    sensible: true,
    entrada: z.object({ id: z.string(), nombre: z.string().trim().min(2).max(80).optional(), modo: z.enum(["simulado", "real"]).optional() }),
    resumenCon: async (ctx, e) => `Canal «${(await verCanal(ctx, e.id)).nombre}»: ${[e.modo ? `pasar a ${e.modo}` : "", e.nombre ? `llamarlo «${e.nombre}»` : ""].filter(Boolean).join(" y ") || "sin cambios"}`,
    ejecutar: (ctx, e) => configurarCanal(ctx, e),
  }),
  accion({
    id: "canales.probar",
    modulo: "ajustes",
    titulo: "Probar la conexión de un canal",
    descripcion: "Comprueba con Meta, Telegram o el puente QR que los datos del canal sirven. No le manda nada a ningún cliente.",
    roles: MANDAN,
    escribe: false,
    entrada: z.object({ id: z.string() }),
    ejecutar: async (ctx, e) => {
      const k = await verCanal(ctx, e.id);
      const r = await probarCanal(k, await credencialesDe(k, ctx.env.OS_MASTER_KEY), puenteDe(ctx.env, ctx.empresa.slug));
      await ctx.db.prepare("UPDATE canales SET ultimo_error = ? WHERE id = ?").bind(r.ok ? null : r.detalle.slice(0, 300), k.id).run();
      if (r.ok) await renovarTelegram(ctx, k);
      return r;
    },
  }),
  accion({
    id: "canales.qr_estado",
    modulo: "ajustes",
    titulo: "Ver el WhatsApp por QR (estado y código para escanear)",
    descripcion: "Del canal «WhatsApp (código QR)»: si está conectado y con qué número, si el puente late, y el código QR vigente (imagen data:) cuando falta escanearlo. No cambia nada.",
    roles: MANDAN,
    escribe: false,
    entrada: z.object({ id: z.string() }),
    ejecutar: async (ctx, e) => {
      const k = await canalQr(ctx, e.id);
      if (k.modo !== "real" || !k.activo) return { canal: k.id, modo: k.modo, activo: !!k.activo, estado: null, qr: null, mensaje: k.modo !== "real" ? "El canal está en modo simulado: enciéndalo para ver el QR." : "El canal está apagado." };
      const p = puenteDe(ctx.env, ctx.empresa.slug);
      const est = await p.estado(k.id);
      if (!est.ok) return { canal: k.id, modo: k.modo, activo: true, estado: null, qr: null, mensaje: est.error };
      const necesitaQr = !est.datos.conectado;
      const qr = necesitaQr ? await p.qr(k.id) : null;
      return { canal: k.id, modo: k.modo, activo: true, estado: est.datos, qr: qr?.ok ? qr.datos : null, mensaje: null };
    },
  }),
  accion({
    id: "canales.qr_encender",
    modulo: "ajustes",
    titulo: "Encender el WhatsApp por QR (para escanear el código)",
    descripcion: "Pasa el canal «WhatsApp (código QR)» a real y enciende su línea en el puente: a los pocos segundos aparece el código QR para escanear con el teléfono (WhatsApp › Dispositivos vinculados › Vincular un dispositivo). Si ya estaba vinculado, reconecta sin QR.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({ id: z.string() }),
    ejecutar: async (ctx, e) => {
      const k = await canalQr(ctx, e.id);
      if (k.modo !== "real" || !k.activo) {
        await ctx.db.batch([
          ctx.db.prepare("UPDATE canales SET modo = 'real', activo = 1, ultimo_error = NULL, actualizado_en = ? WHERE id = ?").bind(ctx.ahora, k.id),
          sentenciaBitacora(ctx, { entidad: "canal", entidadId: k.id, accion: "configurado", antes: { modo: k.modo, activo: k.activo }, despues: { modo: "real", activo: 1 } }),
        ]);
      }
      const r = await puenteDe(ctx.env, ctx.empresa.slug).encender(k.id);
      if (!r.ok) {
        await ctx.db.prepare("UPDATE canales SET ultimo_error = ? WHERE id = ?").bind(r.error.slice(0, 300), k.id).run();
        throw new ErrorUsuario(r.error, "invalido");
      }
      return { id: k.id, encendida: true, siguiente: "Abra «Escanear el QR» y escanéelo desde el teléfono del negocio." };
    },
  }),
  accion({
    id: "canales.qr_reiniciar",
    modulo: "ajustes",
    titulo: "Reiniciar la conexión del WhatsApp por QR",
    descripcion: "Destruye y levanta de nuevo el contenedor que sostiene el WhatsApp. Las credenciales viven aparte: vuelve en menos de un minuto SIN pedir QR. Para cuando no contesta.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({ id: z.string() }),
    ejecutar: async (ctx, e) => {
      const k = await canalQr(ctx, e.id);
      const r = await puenteDe(ctx.env, ctx.empresa.slug).reiniciar(k.id);
      if (!r.ok) throw new ErrorUsuario(r.error, "invalido");
      await sentenciaBitacora(ctx, { entidad: "canal", entidadId: k.id, accion: "whatsapp_reiniciado" }).run();
      return { id: k.id, mensaje: r.datos.mensaje ?? "Reiniciado. Vuelve en menos de un minuto." };
    },
  }),
  accion({
    id: "canales.qr_desvincular",
    modulo: "ajustes",
    titulo: "Desvincular el número del WhatsApp por QR",
    descripcion: "Cierra la sesión de WhatsApp en el puente y borra sus credenciales: para volver a usarlo hay que escanear un QR nuevo (sirve para cambiar de número). Las conversaciones se quedan.",
    roles: MANDAN,
    escribe: true,
    sensible: true,
    entrada: z.object({ id: z.string() }),
    resumen: () => "Desvincular el número de WhatsApp (habrá que escanear un QR nuevo)",
    ejecutar: async (ctx, e) => {
      const k = await canalQr(ctx, e.id);
      const r = await puenteDe(ctx.env, ctx.empresa.slug).desvincular(k.id);
      if (!r.ok) throw new ErrorUsuario(r.error, "invalido");
      await sentenciaBitacora(ctx, { entidad: "canal", entidadId: k.id, accion: "whatsapp_desvinculado" }).run();
      return { id: k.id, desvinculado: true };
    },
  }),
  accion({
    id: "canales.bot",
    modulo: "ajustes",
    titulo: "Encender o apagar el bot en un canal",
    descripcion: "Con el bot apagado en un canal, los mensajes llegan a Conversaciones pero el bot no contesta: los atiende una persona.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({ id: z.string(), encendido: z.boolean() }),
    ejecutar: async (ctx, e) => {
      const k = await verCanal(ctx, e.id);
      await ctx.db.batch([
        ctx.db.prepare("UPDATE canales SET bot_activo = ?, actualizado_en = ? WHERE id = ?").bind(e.encendido ? 1 : 0, ctx.ahora, k.id),
        sentenciaBitacora(ctx, { entidad: "canal", entidadId: k.id, accion: e.encendido ? "bot_encendido" : "bot_apagado" }),
      ]);
      return { id: k.id, bot_activo: e.encendido };
    },
  }),
  accion({
    id: "canales.desactivar",
    modulo: "ajustes",
    titulo: "Desconectar o reconectar un canal",
    descripcion: "Un canal desconectado ignora lo que llega. Sus conversaciones se quedan.",
    roles: MANDAN,
    escribe: true,
    sensible: true,
    entrada: z.object({ id: z.string(), activo: z.boolean() }),
    resumenCon: async (ctx, e) => `${e.activo ? "Reconectar" : "Desconectar"} el canal «${(await verCanal(ctx, e.id)).nombre}»`,
    ejecutar: async (ctx, e) => {
      const k = await verCanal(ctx, e.id);
      await ctx.db.batch([
        ctx.db.prepare("UPDATE canales SET activo = ?, actualizado_en = ? WHERE id = ?").bind(e.activo ? 1 : 0, ctx.ahora, k.id),
        sentenciaBitacora(ctx, { entidad: "canal", entidadId: k.id, accion: e.activo ? "reconectado" : "desconectado" }),
      ]);
      // Apagar el WhatsApp por QR apaga su contenedor (deja de costar) SIN
      // desvincular: al encenderlo vuelve sin QR.
      if (k.tipo === "whatsapp_qr" && k.modo === "real") {
        const p = puenteDe(ctx.env, ctx.empresa.slug);
        await (e.activo ? p.encender(k.id) : p.apagar(k.id));
      }
      return { id: k.id, activo: e.activo };
    },
  }),
  accion({
    id: "canales.simular_mensaje",
    modulo: "crm",
    titulo: "Simular que un cliente escribe",
    descripcion: "Hace llegar un mensaje por un canal de prueba o simulado, como si lo escribiera un cliente (de: un número o nombre). El bot contesta igual que con un cliente real, pero nada sale a internet.",
    roles: CRM,
    escribe: true,
    entrada: z.object({ canal_id: z.string().optional(), de: z.string().trim().min(1).max(40), nombre: z.string().trim().max(80).optional(), texto: z.string().trim().min(1).max(2000) }),
    ejecutar: async (ctx, e, emp) => {
      let k = e.canal_id ? await verCanal(ctx, e.canal_id) : await uno<Canal>(ctx.db, "SELECT * FROM canales WHERE tipo = 'prueba' ORDER BY creado_en LIMIT 1");
      if (!k) {
        const cid = id("can");
        await ctx.db.prepare("INSERT INTO canales (id, tipo, nombre, modo, secreto, creado_en, actualizado_en) VALUES (?, 'prueba', 'Canal de prueba', 'simulado', ?, ?, ?)").bind(cid, nuevoSecretoWebhook(), ctx.ahora, ctx.ahora).run();
        k = (await uno<Canal>(ctx.db, "SELECT * FROM canales WHERE id = ?", cid))!;
      }
      if (k.modo !== "simulado" && k.tipo !== "prueba") throw new ErrorUsuario("Solo se simula en un canal de prueba o en modo simulado.", "invalido");
      const r = await procesarEntrante(ctx, emp, k, { externo: e.de, texto: e.texto, ...(e.nombre ? { nombre: e.nombre } : {}), externo_id: `sim-${token(8)}` });
      return r;
    },
  }),
  accion({
    id: "bot.saludo",
    modulo: "crm",
    titulo: "Ver o cambiar el saludo del bot",
    descripcion: "Cómo se presenta el bot cuando un cliente nuevo solo saluda («Buen día»). El saludo se devuelve solo; aquí va la presentación y la primera pregunta, sin precios ni ofertas. Sin `saludo`, solo lo muestra; con texto vacío vuelve al de siempre.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({ saludo: z.string().trim().max(300).optional() }),
    ejecutar: async (ctx, e, emp) => {
      const a = ajustesBot(emp);
      const saludo = e.saludo ?? a.saludo;
      if (e.saludo !== undefined && e.saludo !== a.saludo) {
        const m = datoVivoEn(e.saludo);
        if (m) throw new ErrorUsuario(m, "invalido");
        await ctx.db.batch([
          ctx.db.prepare("UPDATE empresa SET ajustes = json_set(ajustes, '$.bot', json_patch(COALESCE(json_extract(ajustes, '$.bot'), '{}'), json_object('saludo', ?))), actualizada_en = ? WHERE id = 1").bind(e.saludo, ctx.ahora),
          sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "saludo_bot", antes: { saludo: a.saludo }, despues: { saludo: e.saludo } }),
        ]);
      }
      return { saludo, por_defecto: !saludo, ejemplo: responderSaludo({ empresa: emp.nombre, trato: a.trato, pregunta: "Buen día", saludo }) };
    },
  }),
  accion({
    id: "bot.ver",
    modulo: "crm",
    titulo: "Ver cómo está configurado el bot",
    descripcion: "Todo lo del bot en un vistazo: trato, descripción, saludo, tiempos, cerebro (simulado o Claude), modelo, y si la llave está puesta (nunca la muestra).",
    roles: MANDAN_Y_AGENTE,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (_ctx, _e, emp) => {
      const { llave, ...a } = ajustesBot(emp);
      return { ...a, llave_puesta: !!llave, modelos: MODELOS.map(([id, nombre]) => ({ id, nombre })) };
    },
  }),
  accion({
    id: "bot.cerebro",
    modulo: "crm",
    titulo: "Cambiar el cerebro del bot",
    descripcion: "Pasa el bot a simulado (sin IA ni costo) o a anthropic (Claude), y escoge el modelo. La llave de la IA se escribe solo en el panel: sin ella no se puede pasar a Claude.",
    roles: MANDAN,
    escribe: true,
    sensible: true,
    entrada: z.object({ proveedor: z.enum(["simulado", "anthropic"]).optional(), modelo: z.enum(MODELOS.map((m) => m[0]) as [string, ...string[]]).optional() }),
    resumen: (e) => `Cerebro del bot: ${[e.proveedor === "anthropic" ? "usar Claude" : e.proveedor ? "simulado, sin IA" : "", e.modelo ? `modelo ${e.modelo}` : ""].filter(Boolean).join(", ") || "sin cambios"}`,
    ejecutar: async (ctx, e, emp) => {
      const { proveedor, modelo, llave } = ajustesBot(emp);
      const nuevo = { proveedor: e.proveedor ?? proveedor, modelo: e.modelo ?? modelo };
      if (nuevo.proveedor === "anthropic" && !llave) throw new ErrorUsuario("Para usar Claude falta la llave de la IA: una persona la escribe en Ajustes › Bot.", "invalido");
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = json_set(ajustes, '$.bot', json_patch(COALESCE(json_extract(ajustes, '$.bot'), '{}'), ?)), actualizada_en = ? WHERE id = 1").bind(JSON.stringify(nuevo), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "bot_cerebro", antes: { proveedor, modelo }, despues: nuevo }),
      ]);
      return nuevo;
    },
  }),
  accion({
    id: "bot.ajustes",
    modulo: "crm",
    titulo: "Ajustes del bot (trato, descripción, cerebro)",
    descripcion: "Trato (usted o tú), descripción del negocio para el bot, horas que el bot calla cuando una persona escribe, y el cerebro: simulado (sin IA ni costo) o anthropic (Claude, con la llave de la empresa). La llave solo se escribe en el panel y se guarda cifrada; al ponerla, el cerebro pasa a Claude, y al quitarla vuelve a simulado.",
    roles: MANDAN,
    escribe: true,
    soloPanel: true,
    entrada: z.object({
      trato: z.enum(["usted", "tu"]).optional(),
      descripcion: z.string().trim().max(600).optional(),
      saludo: z.string().trim().max(300).optional(),
      horas_callado: z.number().int().min(1).max(168).optional(),
      proveedor: z.enum(["simulado", "anthropic"]).optional(),
      modelo: z.enum(MODELOS.map((m) => m[0]) as [string, ...string[]]).optional(),
      llave: z.string().trim().max(300).optional(),
      quitar_llave: z.boolean().optional(),
    }),
    ejecutar: async (ctx, e, emp) => {
      for (const t of [e.descripcion, e.saludo]) {
        const m = t ? datoVivoEn(t) : null;
        if (m) throw new ErrorUsuario(m, "invalido");
      }
      const a = ajustesBot(emp);
      const nuevo: Record<string, unknown> = {
        ...(emp.ajustes.bot as Record<string, unknown> | undefined),
        trato: e.trato ?? a.trato,
        descripcion: e.descripcion ?? a.descripcion,
        saludo: e.saludo ?? a.saludo,
        horas_callado: e.horas_callado ?? a.horas_callado,
        // Pegar una llave nueva es pedir Claude: sin esto la llave quedaba
        // guardada con el cerebro en «simulado» y el bot no usaba la IA.
        proveedor: e.llave && !e.quitar_llave ? "anthropic" : (e.proveedor ?? a.proveedor),
        modelo: e.modelo ?? a.modelo ?? MODELO_POR_DEFECTO,
      };
      if (e.quitar_llave && nuevo.proveedor === "anthropic") nuevo.proveedor = "simulado";
      if (e.quitar_llave) delete nuevo.llave;
      else if (e.llave) nuevo.llave = await cifrar(e.llave, ctx.env.OS_MASTER_KEY);
      else if (a.llave) nuevo.llave = a.llave;
      if (nuevo.proveedor === "anthropic" && !nuevo.llave) throw new ErrorUsuario("Para usar Claude hace falta la llave de API de Anthropic.", "invalido");
      const ajustes = { ...emp.ajustes, bot: nuevo };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify(ajustes), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "ajustes_bot", antes: { ...a, llave: a.llave ? "(puesta)" : null }, despues: { ...nuevo, llave: nuevo.llave ? "(puesta)" : null } }),
      ]);
      return { proveedor: nuevo.proveedor, modelo: nuevo.modelo, llave_puesta: !!nuevo.llave };
    },
  }),
  accion({
    id: "bot.presentar",
    modulo: "crm",
    titulo: "Trato, descripción y saludo del bot",
    descripcion: "Cómo trata el bot al cliente (usted o tu), qué es el negocio en una o dos frases y cómo se presenta. Sin datos, dice cómo está. Sin precios ni ofertas.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({ trato: z.enum(["usted", "tu"]).optional(), descripcion: z.string().trim().max(600).optional(), saludo: z.string().trim().max(300).optional() }),
    ejecutar: async (ctx, e, emp) => {
      for (const t of [e.descripcion, e.saludo]) {
        const m = t ? datoVivoEn(t) : null;
        if (m) throw new ErrorUsuario(m, "invalido");
      }
      const { trato, descripcion, saludo } = ajustesBot(emp);
      const antes = { trato, descripcion, saludo };
      const cambios = Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined));
      if (!Object.keys(cambios).length) return antes;
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = json_set(ajustes, '$.bot', json_patch(COALESCE(json_extract(ajustes, '$.bot'), '{}'), ?)), actualizada_en = ? WHERE id = 1").bind(JSON.stringify(cambios), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "bot_presentar", antes, despues: { ...antes, ...cambios } }),
      ]);
      return { ...antes, ...cambios };
    },
  }),
  accion({
    id: "bot.atencion",
    modulo: "crm",
    titulo: "Ajustar cómo atiende el bot",
    descripcion:
      "Los tiempos del bot: espera_seg (cuántos segundos espera por si el cliente sigue escribiendo, para contestar una sola vez; 0 a 15), horas_volver (si nadie atiende la conversación en esas horas, la retoma el bot cuando el cliente vuelve a escribir; 0 = nunca) y horas_callado (cuánto calla cuando escribe una persona). Sin datos, solo dice cómo está.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({ espera_seg: z.number().int().min(0).max(15).optional(), horas_volver: z.number().int().min(0).max(168).optional(), horas_callado: z.number().int().min(1).max(168).optional() }),
    ejecutar: async (ctx, e, emp) => {
      const ver = (a: ReturnType<typeof ajustesBot>) => ({ espera_seg: a.espera_seg, horas_volver: a.horas_volver, horas_callado: a.horas_callado });
      const antes = ver(ajustesBot(emp));
      const cambios = Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined));
      if (!Object.keys(cambios).length) return antes;
      const ajustes = { ...emp.ajustes, bot: { ...(emp.ajustes.bot as Record<string, unknown> | undefined), ...cambios } };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify(ajustes), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "bot_atencion", antes, despues: { ...antes, ...cambios } }),
      ]);
      return { ...antes, ...cambios };
    },
  }),
  accion({
    id: "usuarios.recibe_conversaciones",
    modulo: "crm",
    titulo: "Decidir qué vendedoras reciben conversaciones",
    descripcion: "Cuando el bot pasa una conversación a una persona, la reparte entre las vendedoras que reciben (a la que tenga menos abiertas).",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({ usuario_id: z.string(), recibe: z.boolean() }),
    ejecutar: async (ctx, e) => {
      const r = await ctx.db.prepare("UPDATE usuarios SET recibe_conversaciones = ?, actualizado_en = ? WHERE id = ? AND rol = 'vendedor'").bind(e.recibe ? 1 : 0, ctx.ahora, e.usuario_id).run();
      if (!r.meta.changes) throw new ErrorUsuario("Esa persona no es vendedora.", "no_encontrado");
      return { usuario_id: e.usuario_id, recibe: e.recibe };
    },
  }),
  accion({
    id: "telegram.codigo",
    modulo: "ajustes",
    titulo: "Vincular mi Telegram para recibir avisos",
    descripcion: "Genera un código de un solo uso (vale 30 minutos) para escribirle al bot de Telegram del equipo: /start CÓDIGO.",
    roles: ["vendedor", "caja", "contador", "gerencia", "administrador"],
    escribe: true,
    soloPanel: true,
    entrada: z.object({}),
    ejecutar: async (ctx) => {
      const bot = await uno<Canal>(ctx.db, "SELECT * FROM canales WHERE tipo = 'telegram' AND activo = 1 LIMIT 1");
      if (!bot) throw new ErrorUsuario("La empresa aún no conectó su bot de Telegram (Ajustes › Conexiones).", "invalido");
      const codigo = token(9);
      await ctx.db.prepare("UPDATE usuarios SET telegram_codigo = ?, telegram_codigo_vence = ? WHERE id = ?").bind(codigo, ctx.ahora + 30 * 60_000, ctx.usuario.id).run();
      return { codigo, instrucciones: `Abra el bot de Telegram de la empresa y escríbale: /start ${codigo}` };
    },
  }),
];

