import { z } from "zod";
import { exencionDelBot } from "../bot/exentos";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import { id, todos, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { aCentavos, formatoDinero } from "../nucleo/dinero";
import { sentenciaAtender } from "../nucleo/avisos";
import { diferencias, sentenciaBitacora } from "../nucleo/bitacora";
import type { Rol } from "../nucleo/roles";
import { type Canal, NOMBRE_CANAL } from "../canales/conectores";
import { type Conversacion, ajustesBot, mandar, pensarRespuesta } from "../bot/motor";
import { firmarEnlace } from "../seguridad/enlaces";
import { datoVivoEn } from "../bot/conocimiento";

/** Lo que debe el cliente, a la mano mientras se conversa con él. */
export interface CuentaCliente {
  saldo: number;
  saldo_texto: string;
  facturas: { id: string; numero: string; total: number; saldo: number; saldo_texto: string; vence: string | null }[];
}

async function cuentaDe(ctx: Ctx, contactoId: string | null): Promise<CuentaCliente> {
  const filas = contactoId
    ? await todos<{ id: string; numero: string; total: number; saldo: number; vence: string | null }>(
        ctx.db,
        "SELECT id, numero, total, total - pagado - acreditado AS saldo, vence FROM facturas WHERE contacto_id = ? AND estado = 'publicada' AND tipo = 'factura' AND total - pagado - acreditado > 0 ORDER BY fecha, numero LIMIT 50",
        contactoId,
      )
    : [];
  const saldo = filas.reduce((s, f) => s + f.saldo, 0);
  return { saldo, saldo_texto: formatoDinero(saldo), facturas: filas.map((f) => ({ ...f, saldo_texto: formatoDinero(f.saldo) })) };
}

/** Quién trabaja las conversaciones. Caja y Contabilidad no las ven. */
export const CRM: readonly Rol[] = ["vendedor", "gerencia", "administrador", "agente"];
const MANDAN: readonly Rol[] = ["gerencia", "administrador"];

const veTodo = (ctx: Ctx) => ctx.usuario.rol !== "vendedor";

/** Un vendedor ve las suyas y las que no son de nadie. */
export async function verConversacion(ctx: Ctx, cid: string): Promise<Conversacion & { canal_tipo: Canal["tipo"]; canal_nombre: string }> {
  const c = await uno<Conversacion & { canal_tipo: Canal["tipo"]; canal_nombre: string }>(
    ctx.db,
    "SELECT v.*, k.tipo AS canal_tipo, k.nombre AS canal_nombre FROM conversaciones v JOIN canales k ON k.id = v.canal_id WHERE v.id = ?",
    cid,
  );
  if (!c) throw new ErrorUsuario("No encontré esa conversación.", "no_encontrado");
  if (!veTodo(ctx) && c.asignada_a && c.asignada_a !== ctx.usuario.id) throw new ErrorUsuario("Esa conversación la atiende otra persona.", "prohibido");
  return c;
}

async function canalDe(ctx: Ctx, canalId: string): Promise<Canal> {
  const k = await uno<Canal>(ctx.db, "SELECT * FROM canales WHERE id = ?", canalId);
  if (!k) throw new ErrorUsuario("El canal de esa conversación ya no existe.", "no_encontrado");
  return k;
}

export interface FilaConversacion {
  id: string;
  nombre: string | null;
  contacto: string | null;
  canal_tipo: Canal["tipo"];
  canal_nombre: string;
  estado: string;
  atiende: string;
  asignada: string | null;
  asignada_a: string | null;
  no_leidos: number;
  ultimo_texto: string | null;
  ultimo_en: number | null;
}

export const VISTAS_CONVERSACION = ["abiertas", "mias", "sin_asignar", "bot", "persona", "cerradas", "todas"] as const;

const ESTADOS_OPO = ["nueva", "calificada", "propuesta", "negociacion", "ganada", "perdida"] as const;
export const NOMBRE_ETAPA: Record<(typeof ESTADOS_OPO)[number], string> = {
  nueva: "Nueva",
  calificada: "Calificada",
  propuesta: "Propuesta enviada",
  negociacion: "Negociación",
  ganada: "Ganada",
  perdida: "Perdida",
};
export type Etapa = (typeof ESTADOS_OPO)[number];

export interface Oportunidad {
  id: string;
  contacto_id: string;
  conversacion_id: string | null;
  titulo: string;
  etapa: Etapa;
  valor: number;
  vendedor_id: string | null;
  venta_id: string | null;
  origen: string;
  motivo_perdida: string | null;
  cerrada_en: number | null;
  creado_en: number;
  actualizado_en: number;
}

async function verOportunidad(ctx: Ctx, oid: string): Promise<Oportunidad> {
  const o = await uno<Oportunidad>(ctx.db, "SELECT * FROM oportunidades WHERE id = ?", oid);
  if (!o) throw new ErrorUsuario("No encontré esa oportunidad.", "no_encontrado");
  if (!veTodo(ctx) && o.vendedor_id && o.vendedor_id !== ctx.usuario.id) throw new ErrorUsuario("Esa oportunidad es de otra vendedora.", "prohibido");
  return o;
}

export const accionesConversaciones = [
  accion({
    id: "conversaciones.buscar",
    modulo: "crm",
    titulo: "Buscar conversaciones",
    descripcion: "Lista las conversaciones de WhatsApp, Instagram y Facebook. Vistas: abiertas, mias, sin_asignar, bot (las atiende el bot), persona (las atiende una persona), cerradas, todas. Un vendedor ve las suyas y las sin asignar.",
    roles: CRM,
    escribe: false,
    entrada: z.object({ vista: z.enum(VISTAS_CONVERSACION).optional(), texto: z.string().trim().max(100).optional(), pagina: z.number().int().min(1).optional() }),
    ejecutar: async (ctx, e) => {
      const donde: string[] = [];
      const p: unknown[] = [];
      const vista = e.vista ?? "abiertas";
      if (vista !== "todas" && vista !== "cerradas") donde.push("v.estado = 'abierta'");
      if (vista === "cerradas") donde.push("v.estado = 'cerrada'");
      if (vista === "mias") { donde.push("v.asignada_a = ?"); p.push(ctx.usuario.id); }
      if (vista === "sin_asignar") donde.push("v.asignada_a IS NULL AND v.atiende = 'persona'");
      if (vista === "bot") donde.push("v.atiende = 'bot'");
      if (vista === "persona") donde.push("v.atiende = 'persona'");
      if (!veTodo(ctx)) { donde.push("(v.asignada_a IS NULL OR v.asignada_a = ?)"); p.push(ctx.usuario.id); }
      if (e.texto) { donde.push("(v.nombre LIKE ? OR c.nombre LIKE ? OR v.externo LIKE ? OR v.ultimo_texto LIKE ?)"); const t = `%${e.texto}%`; p.push(t, t, t, t); }
      const pag = e.pagina ?? 1;
      const filas = await todos<FilaConversacion>(
        ctx.db,
        `SELECT v.id, v.nombre, c.nombre AS contacto, k.tipo AS canal_tipo, k.nombre AS canal_nombre, v.estado, v.atiende, u.nombre AS asignada, v.asignada_a, v.no_leidos, v.ultimo_texto, v.ultimo_en
         FROM conversaciones v JOIN canales k ON k.id = v.canal_id LEFT JOIN contactos c ON c.id = v.contacto_id LEFT JOIN usuarios u ON u.id = v.asignada_a
         ${donde.length ? `WHERE ${donde.join(" AND ")}` : ""} ORDER BY v.ultimo_en DESC LIMIT 51 OFFSET ?`,
        ...p,
        (pag - 1) * 50,
      );
      return { filas: filas.slice(0, 50), hay_mas: filas.length > 50, pagina: pag };
    },
  }),
  accion({
    id: "conversaciones.ver",
    modulo: "crm",
    titulo: "Ver una conversación",
    descripcion: "Trae la conversación con sus últimos mensajes (cliente, bot, persona y notas del sistema), el contacto, sus oportunidades abiertas y si el contacto está exento del bot (exencion: por su interruptor o por una etiqueta «sin bot»), lo que debe (cuenta) y las preguntas que el bot no supo ahí (sin_respuesta). Un mensaje con foto o comprobante trae archivo_id: sirve para cobros_registrar. Al verla en el panel se marca como leída.",
    roles: CRM,
    escribe: false,
    entrada: z.object({ id: z.string(), mensajes: z.number().int().min(1).max(200).optional() }),
    ejecutar: async (ctx, e) => {
      const c = await verConversacion(ctx, e.id);
      const [mensajes, contacto, oportunidades, asignada, cuenta, sinRespuesta] = await Promise.all([
        todos<{ id: string; direccion: string; autor: string; quien: string | null; texto: string; transcripcion: string | null; adjunto: string | null; archivo_id: string | null; archivo_mime: string | null; archivo_nombre: string | null; envio: string; error: string | null; creado_en: number }>(
          ctx.db,
          `SELECT id, direccion, autor, quien, texto, transcripcion, adjunto, archivo_id, archivo_mime, archivo_nombre, envio, error, creado_en FROM (SELECT m.rowid AS orden, m.id, m.direccion, m.autor, u.nombre AS quien, m.texto, m.transcripcion, m.adjunto, m.archivo_id, a.tipo_mime AS archivo_mime, a.nombre AS archivo_nombre, m.envio, m.error, m.creado_en FROM mensajes m LEFT JOIN usuarios u ON u.id = m.usuario_id LEFT JOIN archivos a ON a.id = m.archivo_id
           WHERE m.conversacion_id = ? ORDER BY m.creado_en DESC, m.rowid DESC LIMIT ?) ORDER BY creado_en, orden`,
          c.id,
          e.mensajes ?? 80,
        ),
        c.contacto_id ? uno<{ id: string; nombre: string; celular: string | null; correo: string | null; es_cliente: number }>(ctx.db, "SELECT id, nombre, celular, correo, es_cliente FROM contactos WHERE id = ?", c.contacto_id) : null,
        c.contacto_id ? todos<Oportunidad>(ctx.db, "SELECT * FROM oportunidades WHERE contacto_id = ? AND etapa NOT IN ('ganada', 'perdida') ORDER BY creado_en DESC", c.contacto_id) : [],
        c.asignada_a ? uno<{ nombre: string }>(ctx.db, "SELECT nombre FROM usuarios WHERE id = ?", c.asignada_a) : null,
        cuentaDe(ctx, c.contacto_id),
        todos<{ id: string; pregunta: string }>(ctx.db, "SELECT id, pregunta FROM preguntas_sin_respuesta WHERE conversacion_id = ? AND estado = 'pendiente' ORDER BY actualizado_en DESC LIMIT 3", c.id),
      ]);
      if (ctx.canal === "panel" && c.no_leidos && !ctx.mirando) await ctx.db.prepare("UPDATE conversaciones SET no_leidos = 0 WHERE id = ?").bind(c.id).run();
      const exencion = await exencionDelBot(ctx.db, c.contacto_id);
      return { ...c, canal_texto: NOMBRE_CANAL[c.canal_tipo], asignada: asignada?.nombre ?? null, contacto, oportunidades, mensajes, bot_callado: !!(c.bot_callado_hasta && c.bot_callado_hasta > ctx.ahora), exencion, cuenta, sin_respuesta: sinRespuesta };
    },
  }),
  accion({
    id: "conversaciones.responder",
    modulo: "crm",
    titulo: "Responderle a un cliente",
    descripcion: "Manda un mensaje al cliente por su canal. Una persona que responde toma la conversación: el bot calla ahí. Pedido por MCP o el agente queda por confirmar hasta que una persona lo apruebe.",
    roles: CRM,
    escribe: true,
    sinRepetir: 5,
    sensible: true,
    entrada: z.object({ id: z.string(), texto: z.string().trim().min(1, "Escriba el mensaje.").max(4000) }),
    resumen: (e) => `Mandar al cliente: «${e.texto.slice(0, 80)}»`,
    ejecutar: async (ctx, e, emp) => {
      const c = await verConversacion(ctx, e.id);
      if (c.estado === "cerrada") await ctx.db.prepare("UPDATE conversaciones SET estado = 'abierta' WHERE id = ?").bind(c.id).run();
      const canal = await canalDe(ctx, c.canal_id);
      const persona = ctx.usuario.rol !== "agente";
      const r = await mandar(ctx, canal, c, e.texto, persona ? "persona" : "bot");
      if (persona) {
        const horas = ajustesBot(emp).horas_callado;
        await ctx.db.batch([
          ctx.db.prepare("UPDATE conversaciones SET atiende = 'persona', asignada_a = COALESCE(asignada_a, ?), bot_callado_hasta = ?, no_leidos = 0, actualizado_en = ? WHERE id = ?").bind(ctx.usuario.id, ctx.ahora + horas * 3600_000, ctx.ahora, c.id),
          sentenciaAtender(ctx, "conversacion", c.id),
        ]);
      }
      if (r.envio === "fallido") throw new ErrorUsuario(`No salió: ${r.error ?? "el canal no respondió"}. Quedó guardado en la conversación.`, "conflicto");
      return { mensaje_id: r.id, envio: r.envio };
    },
  }),
  accion({
    id: "conversaciones.tomar",
    modulo: "crm",
    titulo: "Tomar una conversación",
    descripcion: "La persona toma la conversación: queda a su cargo y el bot deja de contestar ahí hasta que la devuelva.",
    roles: ["vendedor", "gerencia", "administrador"],
    escribe: true,
    entrada: z.object({ id: z.string() }),
    ejecutar: async (ctx, e) => {
      const c = await verConversacion(ctx, e.id);
      await ctx.db.batch([
        ctx.db.prepare("UPDATE conversaciones SET atiende = 'persona', asignada_a = ?, motivo_persona = COALESCE(motivo_persona, 'La tomó una persona.'), actualizado_en = ? WHERE id = ?").bind(ctx.usuario.id, ctx.ahora, c.id),
        sentenciaAtender(ctx, "conversacion", c.id),
        sentenciaBitacora(ctx, { entidad: "conversacion", entidadId: c.id, accion: "tomada", antes: { asignada_a: c.asignada_a, atiende: c.atiende }, despues: { asignada_a: ctx.usuario.id, atiende: "persona" } }),
      ]);
      return { id: c.id };
    },
  }),
  accion({
    id: "conversaciones.devolver_al_bot",
    modulo: "crm",
    titulo: "Devolver la conversación al bot",
    descripcion: "El bot vuelve a contestar en esa conversación (queda sin persona asignada).",
    roles: ["vendedor", "gerencia", "administrador"],
    escribe: true,
    entrada: z.object({ id: z.string() }),
    ejecutar: async (ctx, e) => {
      const c = await verConversacion(ctx, e.id);
      await ctx.db.batch([
        ctx.db.prepare("UPDATE conversaciones SET atiende = 'bot', asignada_a = NULL, bot_callado_hasta = NULL, motivo_persona = NULL, actualizado_en = ? WHERE id = ?").bind(ctx.ahora, c.id),
        ctx.db.prepare("INSERT INTO mensajes (id, conversacion_id, direccion, autor, usuario_id, texto, envio, creado_en) VALUES (?, ?, 'saliente', 'sistema', ?, ?, 'interno', ?)").bind(id("msj"), c.id, ctx.usuario.id, `${ctx.usuario.nombre} devolvió la conversación al bot.`, ctx.ahora),
        sentenciaAtender(ctx, "conversacion", c.id),
        sentenciaBitacora(ctx, { entidad: "conversacion", entidadId: c.id, accion: "devuelta_al_bot" }),
      ]);
      return { id: c.id };
    },
  }),
  accion({
    id: "conversaciones.asignar",
    modulo: "crm",
    titulo: "Asignar una conversación a una vendedora",
    descripcion: "Pone la conversación a cargo de una persona (usuario_id). El bot deja de contestar ahí.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({ id: z.string(), usuario_id: z.string() }),
    ejecutar: async (ctx, e) => {
      const c = await verConversacion(ctx, e.id);
      const u = await uno<{ id: string; nombre: string }>(ctx.db, "SELECT id, nombre FROM usuarios WHERE id = ? AND activo = 1 AND rol IN ('vendedor', 'gerencia', 'administrador')", e.usuario_id);
      if (!u) throw new ErrorUsuario("Esa persona no existe, está desactivada o no atiende clientes.", "invalido");
      await ctx.db.batch([
        ctx.db.prepare("UPDATE conversaciones SET atiende = 'persona', asignada_a = ?, actualizado_en = ? WHERE id = ?").bind(u.id, ctx.ahora, c.id),
        ctx.db.prepare("INSERT INTO mensajes (id, conversacion_id, direccion, autor, usuario_id, texto, envio, creado_en) VALUES (?, ?, 'saliente', 'sistema', ?, ?, 'interno', ?)").bind(id("msj"), c.id, ctx.usuario.id, `${ctx.usuario.nombre} se la asignó a ${u.nombre}.`, ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "conversacion", entidadId: c.id, accion: "asignada", antes: { asignada_a: c.asignada_a }, despues: { asignada_a: u.id } }),
      ]);
      return { id: c.id, asignada: u.nombre };
    },
  }),
  accion({
    id: "conversaciones.cerrar",
    modulo: "crm",
    titulo: "Cerrar una conversación",
    descripcion: "La da por terminada. Si el cliente vuelve a escribir, se reabre sola y la atiende el bot.",
    roles: CRM,
    escribe: true,
    entrada: z.object({ id: z.string() }),
    ejecutar: async (ctx, e) => {
      const c = await verConversacion(ctx, e.id);
      await ctx.db.batch([
        ctx.db.prepare("UPDATE conversaciones SET estado = 'cerrada', atiende = 'bot', asignada_a = NULL, bot_callado_hasta = NULL, no_leidos = 0, actualizado_en = ? WHERE id = ?").bind(ctx.ahora, c.id),
        sentenciaAtender(ctx, "conversacion", c.id),
        sentenciaBitacora(ctx, { entidad: "conversacion", entidadId: c.id, accion: "cerrada" }),
      ]);
      return { id: c.id };
    },
  }),
  accion({
    id: "conversaciones.enviar_documento",
    modulo: "crm",
    titulo: "Mandar una cotización o factura por el chat",
    descripcion: "Le manda al cliente, por su conversación, un enlace para ver e imprimir su cotización (venta_id) o su factura publicada (factura_id). Pedido por MCP o el agente queda por confirmar.",
    roles: CRM,
    escribe: true,
    sinRepetir: 15,
    sensible: true,
    entrada: z.object({ id: z.string(), venta_id: z.string().optional(), factura_id: z.string().optional(), mensaje: z.string().trim().max(500).optional() }).refine((x) => !!x.venta_id !== !!x.factura_id, "Indique la cotización o la factura (una de las dos)."),
    resumen: (e) => `Mandar por chat ${e.venta_id ? "la cotización" : "la factura"}`,
    ejecutar: async (ctx, e, emp) => {
      const c = await verConversacion(ctx, e.id);
      let token: string;
      let texto: string;
      if (e.venta_id) {
        const v = await uno<{ id: string; numero: string; total: number; contacto_id: string; estado: string }>(ctx.db, "SELECT id, numero, total, contacto_id, estado FROM ventas WHERE id = ?", e.venta_id);
        if (!v) throw new ErrorUsuario("No encontré esa cotización.", "no_encontrado");
        if (v.contacto_id !== c.contacto_id) throw new ErrorUsuario("Esa cotización es de otro cliente.", "invalido");
        if (v.estado === "cancelada") throw new ErrorUsuario("Esa cotización está cancelada.", "invalido");
        token = await firmarEnlace(ctx.env.OS_MASTER_KEY, ctx.empresa.slug, "ven", v.id);
        texto = `${e.mensaje ? `${e.mensaje}\n\n` : ""}Su cotización ${v.numero} por ${formatoDinero(v.total)}:`;
      } else {
        const f = await uno<{ id: string; numero: string | null; total: number; contacto_id: string; estado: string; pagado: number }>(ctx.db, "SELECT id, numero, total, contacto_id, estado, pagado FROM facturas WHERE id = ?", e.factura_id!);
        if (!f) throw new ErrorUsuario("No encontré esa factura.", "no_encontrado");
        if (f.contacto_id !== c.contacto_id) throw new ErrorUsuario("Esa factura es de otro cliente.", "invalido");
        if (f.estado !== "publicada") throw new ErrorUsuario("Solo se manda una factura emitida.", "invalido");
        token = await firmarEnlace(ctx.env.OS_MASTER_KEY, ctx.empresa.slug, "fac", f.id);
        texto = `${e.mensaje ? `${e.mensaje}\n\n` : ""}Su documento ${f.numero} por ${formatoDinero(f.total)}${f.pagado < f.total ? `, saldo ${formatoDinero(f.total - f.pagado)}` : ""}:`;
      }
      if (!ctx.origen) throw new ErrorUsuario("No sé la dirección pública del sistema para armar el enlace.", "invalido");
      const enlace = `${ctx.origen}/doc/${ctx.empresa.slug}/${token}`;
      const canal = await canalDe(ctx, c.canal_id);
      const r = await mandar(ctx, canal, c, `${texto}\n${enlace}`, ctx.usuario.rol === "agente" ? "bot" : "persona");
      if (e.venta_id) await ctx.db.prepare("UPDATE ventas SET estado = 'enviada', actualizada_en = ? WHERE id = ? AND estado = 'cotizacion'").bind(ctx.ahora, e.venta_id).run();
      if (ctx.usuario.rol !== "agente") {
        await ctx.db.prepare("UPDATE conversaciones SET atiende = 'persona', asignada_a = COALESCE(asignada_a, ?), bot_callado_hasta = ? WHERE id = ?").bind(ctx.usuario.id, ctx.ahora + ajustesBot(emp).horas_callado * 3600_000, c.id).run();
      }
      if (r.envio === "fallido") throw new ErrorUsuario(`No salió: ${r.error ?? "el canal no respondió"}.`, "conflicto");
      return { enlace, envio: r.envio };
    },
  }),
  accion({
    id: "conversaciones.novedades",
    modulo: "crm",
    titulo: "Ver si hay mensajes sin leer",
    descripcion: "Cuántas conversaciones abiertas tienen mensajes sin leer y cuál es la más reciente. Lo usa el panel para el número de la pestaña, el sonido y los avisos.",
    roles: CRM,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) => {
      const mias = veTodo(ctx) ? "" : "AND (v.asignada_a IS NULL OR v.asignada_a = ?)";
      const f = await uno<{ n: number; id: string | null; nombre: string | null; texto: string | null; en: number | null }>(
        ctx.db,
        `SELECT COUNT(*) AS n, v.id, COALESCE(c.nombre, v.nombre) AS nombre, v.ultimo_texto AS texto, MAX(v.ultimo_cliente_en) AS en
           FROM conversaciones v LEFT JOIN contactos c ON c.id = v.contacto_id WHERE v.estado = 'abierta' AND v.no_leidos > 0 ${mias}`,
        ...(veTodo(ctx) ? [] : [ctx.usuario.id]),
      );
      return { sin_leer: f?.n ?? 0, ultima: f?.id ? { id: f.id, nombre: f.nombre ?? "Un cliente", texto: (f.texto ?? "").slice(0, 120), en: f.en ?? 0 } : null };
    },
  }),
  accion({
    id: "respuestas.listar",
    modulo: "crm",
    titulo: "Ver las respuestas rápidas",
    descripcion: "Los textos guardados para contestar con un toque en el chat. {nombre} se cambia por el nombre del cliente.",
    roles: CRM,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) => ({ filas: await todos<{ id: string; titulo: string; texto: string }>(ctx.db, "SELECT id, titulo, texto FROM respuestas_rapidas ORDER BY titulo COLLATE NOCASE LIMIT 60") }),
  }),
  accion({
    id: "respuestas.guardar",
    modulo: "crm",
    titulo: "Guardar una respuesta rápida",
    descripcion: "Crea o cambia (con id) un texto para contestar con un toque. Puede llevar {nombre}. Sin precios escritos: cambian y el texto se queda viejo.",
    roles: CRM,
    escribe: true,
    entrada: z.object({ id: z.string().optional(), titulo: z.string().trim().min(2, "Póngale un nombre corto.").max(40), texto: z.string().trim().min(2, "Escriba el texto.").max(1500) }),
    ejecutar: async (ctx, e) => {
      const m = datoVivoEn(e.texto);
      if (m) throw new ErrorUsuario(m, "invalido");
      const otra = await uno<{ id: string }>(ctx.db, "SELECT id FROM respuestas_rapidas WHERE titulo = ? COLLATE NOCASE", e.titulo);
      if (otra && otra.id !== e.id) throw new ErrorUsuario("Ya hay una respuesta con ese nombre.", "conflicto");
      if (e.id && !(await uno(ctx.db, "SELECT id FROM respuestas_rapidas WHERE id = ?", e.id))) throw new ErrorUsuario("No encontré esa respuesta.", "no_encontrado");
      const rid = e.id ?? id("rrp");
      await ctx.db.batch([
        e.id
          ? ctx.db.prepare("UPDATE respuestas_rapidas SET titulo = ?, texto = ?, actualizado_en = ? WHERE id = ?").bind(e.titulo, e.texto, ctx.ahora, rid)
          : ctx.db.prepare("INSERT INTO respuestas_rapidas (id, titulo, texto, creado_por, creado_en, actualizado_en) VALUES (?, ?, ?, ?, ?, ?)").bind(rid, e.titulo, e.texto, ctx.usuario.nombre, ctx.ahora, ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "respuesta_rapida", entidadId: rid, accion: e.id ? "actualizada" : "creada", despues: { titulo: e.titulo } }),
      ]);
      return { id: rid };
    },
  }),
  accion({
    id: "respuestas.borrar",
    modulo: "crm",
    titulo: "Borrar una respuesta rápida",
    descripcion: "Quita un texto de las respuestas rápidas. No cambia lo que ya se mandó.",
    roles: CRM,
    escribe: true,
    entrada: z.object({ id: z.string() }),
    ejecutar: async (ctx, e) => {
      const r = await uno<{ titulo: string; texto: string }>(ctx.db, "SELECT titulo, texto FROM respuestas_rapidas WHERE id = ?", e.id);
      if (!r) throw new ErrorUsuario("No encontré esa respuesta.", "no_encontrado");
      await ctx.db.batch([
        ctx.db.prepare("DELETE FROM respuestas_rapidas WHERE id = ?").bind(e.id),
        sentenciaBitacora(ctx, { entidad: "respuesta_rapida", entidadId: e.id, accion: "borrada", antes: r }),
      ]);
      return { id: e.id };
    },
  }),
  accion({
    id: "bot.probar",
    modulo: "crm",
    titulo: "Probar el bot",
    descripcion: "Le hace una pregunta al bot como si fuera un cliente y devuelve lo que contestaría, lo que haría (cotizar, guardar datos…), las fichas que usó y si la guardia lo frenó. No manda nada a nadie.",
    roles: CRM,
    escribe: false,
    entrada: z.object({ pregunta: z.string().trim().min(1).max(1000) }),
    ejecutar: async (ctx, e, emp) => {
      const r = await pensarRespuesta(ctx, emp, e.pregunta);
      return { respuesta: r.texto, pasaria_a_persona: r.pasar, motivo: r.motivo ?? null, sabia: r.sabia, guardia: r.bloqueada, fichas: r.fichas, haria: r.hechos };
    },
  }),
];

// ── Oportunidades ───────────────────────────────────────────────────────────
export const accionesOportunidades = [
  accion({
    id: "oportunidades.buscar",
    modulo: "crm",
    titulo: "Buscar oportunidades",
    descripcion: "Lista oportunidades de venta por etapa (nueva, calificada, propuesta, negociacion, ganada, perdida o abiertas). Un vendedor ve las suyas y las sin dueña.",
    roles: CRM,
    escribe: false,
    entrada: z.object({ etapa: z.enum([...ESTADOS_OPO, "abiertas"]).optional(), contacto_id: z.string().optional(), vendedor_id: z.string().optional() }),
    ejecutar: async (ctx, e) => {
      const donde: string[] = [];
      const p: unknown[] = [];
      if (e.etapa === "abiertas" || !e.etapa) donde.push("o.etapa NOT IN ('ganada', 'perdida')");
      else { donde.push("o.etapa = ?"); p.push(e.etapa); }
      if (e.contacto_id) { donde.push("o.contacto_id = ?"); p.push(e.contacto_id); }
      if (e.vendedor_id) { donde.push("o.vendedor_id = ?"); p.push(e.vendedor_id); }
      if (!veTodo(ctx)) { donde.push("(o.vendedor_id IS NULL OR o.vendedor_id = ?)"); p.push(ctx.usuario.id); }
      const filas = await todos<Oportunidad & { cliente: string; vendedora: string | null }>(
        ctx.db,
        `SELECT o.*, c.nombre AS cliente, u.nombre AS vendedora FROM oportunidades o JOIN contactos c ON c.id = o.contacto_id LEFT JOIN usuarios u ON u.id = o.vendedor_id
         WHERE ${donde.join(" AND ")} ORDER BY o.actualizado_en DESC LIMIT 300`,
        ...p,
      );
      return { filas: filas.map((o) => ({ ...o, valor_texto: formatoDinero(o.valor), etapa_texto: NOMBRE_ETAPA[o.etapa] })) };
    },
  }),
  accion({
    id: "oportunidades.ver",
    modulo: "crm",
    titulo: "Ver una oportunidad",
    descripcion: "Trae una oportunidad con su cliente, su vendedora, su valor y su etapa.",
    roles: CRM,
    escribe: false,
    entrada: z.object({ id: z.string() }),
    ejecutar: async (ctx, e) => {
      const o = await verOportunidad(ctx, e.id);
      const [cliente, vendedora] = await Promise.all([
        uno<{ nombre: string }>(ctx.db, "SELECT nombre FROM contactos WHERE id = ?", o.contacto_id),
        o.vendedor_id ? uno<{ nombre: string }>(ctx.db, "SELECT nombre FROM usuarios WHERE id = ?", o.vendedor_id) : null,
      ]);
      return { ...o, cliente: cliente?.nombre ?? "", vendedora: vendedora?.nombre ?? null, valor_texto: formatoDinero(o.valor), etapa_texto: NOMBRE_ETAPA[o.etapa] };
    },
  }),
  accion({
    id: "oportunidades.crear",
    modulo: "crm",
    titulo: "Crear una oportunidad",
    descripcion: "Abre una oportunidad de venta para un contacto: título, valor estimado (sin ITBMS, en dólares) y vendedora.",
    roles: CRM,
    escribe: true,
    sinRepetir: 10,
    entrada: z.object({
      contacto_id: z.string(),
      titulo: z.string().trim().min(2, "Escriba de qué se trata.").max(160),
      valor: z.union([z.string(), z.number()]).optional(),
      vendedor_id: z.string().optional(),
      conversacion_id: z.string().optional(),
    }),
    ejecutar: async (ctx, e) => {
      const c = await uno<{ id: string }>(ctx.db, "SELECT id FROM contactos WHERE id = ?", e.contacto_id);
      if (!c) throw new ErrorUsuario("No encontré ese contacto.", "invalido");
      const valor = e.valor === undefined || e.valor === "" ? 0 : aCentavos(e.valor);
      if (valor === null || valor < 0) throw new ErrorUsuario("El valor no es un monto válido.", "invalido");
      const vendedor = ctx.usuario.rol === "vendedor" ? ctx.usuario.id : e.vendedor_id ?? null;
      const oid = id("opo");
      await ctx.db.batch([
        ctx.db.prepare("INSERT INTO oportunidades (id, contacto_id, conversacion_id, titulo, valor, vendedor_id, origen, creado_por, creado_en, actualizado_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(oid, c.id, e.conversacion_id ?? null, e.titulo, valor, vendedor, ctx.canal, ctx.usuario.id, ctx.ahora, ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "oportunidad", entidadId: oid, accion: "creada", despues: { titulo: e.titulo, valor } }),
      ]);
      return { id: oid };
    },
  }),
  accion({
    id: "oportunidades.actualizar",
    modulo: "crm",
    titulo: "Mover o editar una oportunidad",
    descripcion: "Cambia etapa (nueva, calificada, propuesta, negociacion), título, valor, vendedora o la cotización ligada. Para cerrarla use ganar o perder.",
    roles: CRM,
    escribe: true,
    entrada: z.object({
      id: z.string(),
      etapa: z.enum(["nueva", "calificada", "propuesta", "negociacion"]).optional(),
      titulo: z.string().trim().min(2).max(160).optional(),
      valor: z.union([z.string(), z.number()]).optional(),
      vendedor_id: z.string().nullable().optional(),
      venta_id: z.string().nullable().optional(),
    }),
    ejecutar: async (ctx, e) => {
      const o = await verOportunidad(ctx, e.id);
      if (o.etapa === "ganada" || o.etapa === "perdida") throw new ErrorUsuario("Esa oportunidad ya está cerrada.", "invalido");
      const cambios: Partial<Oportunidad> = {};
      if (e.etapa) cambios.etapa = e.etapa;
      if (e.titulo) cambios.titulo = e.titulo;
      if (e.valor !== undefined) {
        const v = e.valor === "" ? 0 : aCentavos(e.valor);
        if (v === null || v < 0) throw new ErrorUsuario("El valor no es un monto válido.", "invalido");
        cambios.valor = v;
      }
      if (e.vendedor_id !== undefined && ctx.usuario.rol !== "vendedor") cambios.vendedor_id = e.vendedor_id;
      if (e.venta_id !== undefined) {
        if (e.venta_id) {
          const v = await uno<{ contacto_id: string; total: number }>(ctx.db, "SELECT contacto_id, total FROM ventas WHERE id = ?", e.venta_id);
          if (!v || v.contacto_id !== o.contacto_id) throw new ErrorUsuario("Esa cotización no es de este cliente.", "invalido");
          if (cambios.valor === undefined && !o.valor) cambios.valor = v.total;
        }
        cambios.venta_id = e.venta_id;
      }
      const d = diferencias(o as unknown as Record<string, unknown>, cambios as Record<string, unknown>);
      if (!d) return { id: o.id, sin_cambios: true };
      const campos = Object.keys(d.despues);
      await ctx.db.batch([
        ctx.db.prepare(`UPDATE oportunidades SET ${campos.map((k) => `${k} = ?`).join(", ")}, actualizado_en = ? WHERE id = ?`).bind(...campos.map((k) => (d.despues as Record<string, unknown>)[k]), ctx.ahora, o.id),
        sentenciaBitacora(ctx, { entidad: "oportunidad", entidadId: o.id, accion: "actualizada", antes: d.antes, despues: d.despues }),
      ]);
      return { id: o.id };
    },
  }),
  accion({
    id: "oportunidades.ganar",
    modulo: "crm",
    titulo: "Marcar una oportunidad como ganada",
    descripcion: "La cierra como ganada. Puede ligar la venta (venta_id) que la cerró.",
    roles: ["vendedor", "gerencia", "administrador"],
    escribe: true,
    entrada: z.object({ id: z.string(), venta_id: z.string().optional() }),
    ejecutar: async (ctx, e) => {
      const o = await verOportunidad(ctx, e.id);
      if (o.etapa === "ganada" || o.etapa === "perdida") throw new ErrorUsuario("Esa oportunidad ya está cerrada.", "invalido");
      await ctx.db.batch([
        ctx.db.prepare("UPDATE oportunidades SET etapa = 'ganada', venta_id = COALESCE(?, venta_id), cerrada_en = ?, actualizado_en = ? WHERE id = ?").bind(e.venta_id ?? null, ctx.ahora, ctx.ahora, o.id),
        sentenciaBitacora(ctx, { entidad: "oportunidad", entidadId: o.id, accion: "ganada" }),
      ]);
      return { id: o.id };
    },
  }),
  accion({
    id: "oportunidades.perder",
    modulo: "crm",
    titulo: "Marcar una oportunidad como perdida",
    descripcion: "La cierra como perdida, con el motivo (precio, no contestó, compró en otro lado…). No se borra.",
    roles: ["vendedor", "gerencia", "administrador"],
    escribe: true,
    entrada: z.object({ id: z.string(), motivo: z.string().trim().min(3, "Escriba el motivo.").max(300) }),
    ejecutar: async (ctx, e) => {
      const o = await verOportunidad(ctx, e.id);
      if (o.etapa === "ganada" || o.etapa === "perdida") throw new ErrorUsuario("Esa oportunidad ya está cerrada.", "invalido");
      await ctx.db.batch([
        ctx.db.prepare("UPDATE oportunidades SET etapa = 'perdida', motivo_perdida = ?, cerrada_en = ?, actualizado_en = ? WHERE id = ?").bind(e.motivo, ctx.ahora, ctx.ahora, o.id),
        sentenciaBitacora(ctx, { entidad: "oportunidad", entidadId: o.id, accion: "perdida", motivo: e.motivo }),
      ]);
      return { id: o.id };
    },
  }),
];
