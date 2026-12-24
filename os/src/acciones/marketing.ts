import { z } from "zod";
import { empresaPorHost } from "../plataforma/tenencia";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import { moduloEncendido, type Empresa } from "../nucleo/empresa";
import { hoyPanama, id as nuevoId, jsonSeguro, todos, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { NUMERO_TOMADO, subirContador } from "../nucleo/secuencias";
import { correoValido } from "../nucleo/formatos";
import { MANDAN, type Rol } from "../nucleo/roles";
import { cifrar, token } from "../seguridad/cripto";
import { credencialesDe, enviarTexto, type Canal } from "../canales/conectores";
import { puenteDe } from "../canales/puente";
import { ajustesCorreo, enviarCorreo } from "../canales/correo";
import { condicionesContactos, type FiltroContactos } from "./contactos";

const LEEN: readonly Rol[] = ["vendedor", "gerencia", "administrador", "agente"];
const HACEN: readonly Rol[] = ["gerencia", "administrador", "agente"];

export interface Campana {
  id: string;
  numero: string;
  nombre: string;
  canal: "whatsapp" | "correo";
  lista_id: string | null;
  asunto: string;
  mensaje: string;
  enlace_destino: string;
  enlace_codigo: string | null;
  enlace_corto: string;
  canal_id: string | null;
  estado: "borrador" | "enviando" | "terminada" | "cancelada";
  por_dia: number;
  total: number;
  enviados: number;
  fallidos: number;
  lanzada_en: number | null;
  creada_en: number;
}

export const NOMBRE_ESTADO_CAMPANA: Record<Campana["estado"], string> = { borrador: "Borrador", enviando: "Enviando", terminada: "Terminada", cancelada: "Cancelada" };

async function campanaDe(db: D1Database, cid: string): Promise<Campana> {
  const c = await uno<Campana>(db, "SELECT * FROM campanas WHERE id = ? OR numero = ?", cid, cid);
  if (!c) throw new ErrorUsuario("No encontré esa campaña.", "no_encontrado");
  return c;
}

/** El canal de WhatsApp por donde salen las difusiones: el QR primero (la API oficial exige plantillas). */
async function canalWhatsapp(db: D1Database, preferido: string | null): Promise<Canal | null> {
  if (preferido) {
    const c = await uno<Canal>(db, "SELECT * FROM canales WHERE id = ? AND activo = 1", preferido);
    if (c) return c;
  }
  return uno<Canal>(db, "SELECT * FROM canales WHERE tipo IN ('whatsapp_qr', 'whatsapp_api', 'prueba') AND activo = 1 ORDER BY CASE tipo WHEN 'whatsapp_qr' THEN 0 WHEN 'whatsapp_api' THEN 1 ELSE 2 END, creado_en LIMIT 1");
}

/** Quién recibe: los contactos de la lista CON permiso de contacto y con celular (WhatsApp) o correo. */
async function audiencia(db: D1Database, c: Pick<Campana, "lista_id" | "canal">): Promise<{ id: string; nombre: string; destino: string }[]> {
  let filtro: FiltroContactos = {};
  if (c.lista_id) {
    const l = await uno<{ filtro: string }>(db, "SELECT filtro FROM listas WHERE id = ? AND entidad = 'contactos'", c.lista_id);
    if (!l) throw new ErrorUsuario("Esa lista ya no existe.", "no_encontrado");
    filtro = jsonSeguro<FiltroContactos>(l.filtro, {});
  }
  const { where, params } = condicionesContactos({ ...filtro, filtro: filtro.filtro === "archivados" || filtro.filtro === "sin_permiso" ? "todos" : filtro.filtro });
  const campo = c.canal === "whatsapp" ? "c.celular" : "c.correo";
  const filas = await todos<{ id: string; nombre: string; destino: string | null }>(
    db,
    `SELECT c.id, c.nombre, ${campo} AS destino FROM contactos c ${where} AND c.permiso_contacto = 'si' AND ${campo} IS NOT NULL AND ${campo} <> '' LIMIT 5000`,
    ...params,
  );
  return filas.filter((f) => (c.canal === "correo" ? correoValido(f.destino ?? "") : !!f.destino)).map((f) => ({ id: f.id, nombre: f.nombre, destino: f.destino! }));
}

const primerNombre = (n: string) => n.trim().split(/\s+/)[0] ?? "";
export function personalizar(plantilla: string, nombre: string, enlace: string): string {
  return plantilla.replace(/\{nombre\}/gi, primerNombre(nombre)).replace(/\{enlace\}/gi, enlace);
}

const ENTRADA_CAMPANA = z.object({
  nombre: z.string().trim().min(3).max(80),
  canal: z.enum(["whatsapp", "correo"]),
  lista_id: z.string().optional(),
  asunto: z.string().trim().max(150).optional(),
  mensaje: z.string().trim().min(5).max(1500),
  enlace_destino: z.string().trim().url().max(500).optional().or(z.literal("")),
  por_dia: z.coerce.number().int().min(1).max(1000).optional(),
});

/**
 * Manda la tanda que toca de cada campaña en curso. Corre cada hora en el
 * horario del día: reparte el tope diario en unas 10 tandas, porque cientos de
 * mensajes de golpe por WhatsApp hacen que bloqueen el número.
 */
export async function enviarTandasCampanas(ctx: Ctx, emp: Empresa): Promise<{ enviados: number; fallidos: number }> {
  if (!moduloEncendido(emp, "marketing")) return { enviados: 0, fallidos: 0 };
  const hoy = hoyPanama(ctx.ahora);
  const inicioHoy = Date.parse(`${hoy}T05:00:00Z`);
  let enviados = 0;
  let fallidos = 0;
  for (const c of await todos<Campana>(ctx.db, "SELECT * FROM campanas WHERE estado = 'enviando' ORDER BY lanzada_en")) {
    const hechosHoy = (await uno<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM campanas_envios WHERE campana_id = ? AND enviado_en >= ?", c.id, inicioHoy))?.n ?? 0;
    const tanda = Math.min(Math.ceil(c.por_dia / 10), c.por_dia - hechosHoy);
    if (tanda <= 0) continue;
    const pendientes = await todos<{ id: string; destino: string; nombre: string }>(
      ctx.db,
      "SELECT e.id, e.destino, k.nombre FROM campanas_envios e JOIN contactos k ON k.id = e.contacto_id WHERE e.campana_id = ? AND e.estado = 'pendiente' AND k.permiso_contacto = 'si' ORDER BY e.id LIMIT ?",
      c.id,
      tanda,
    );
    const canal = c.canal === "whatsapp" ? await canalWhatsapp(ctx.db, c.canal_id) : null;
    const cred = canal ? await credencialesDe(canal, ctx.env.OS_MASTER_KEY) : {};
    for (const p of pendientes) {
      const texto = personalizar(c.mensaje, p.nombre, c.enlace_corto);
      let estado: "enviado" | "simulado" | "fallido";
      let error: string | null = null;
      if (c.canal === "whatsapp") {
        if (!canal) {
          estado = "fallido";
          error = "No hay un canal de WhatsApp conectado.";
        } else {
          const r = await enviarTexto(canal, cred, p.destino, texto, puenteDe(ctx.env, ctx.empresa.slug));
          estado = r.envio;
          error = r.error ?? null;
        }
      } else {
        const r = await enviarCorreo(ctx, emp, { para: p.destino, asunto: personalizar(c.asunto || c.nombre, p.nombre, c.enlace_corto), texto, entidad: "campana", entidadId: c.id });
        estado = r.estado;
        error = r.error ?? null;
      }
      await ctx.db.prepare("UPDATE campanas_envios SET estado = ?, error = ?, enviado_en = ? WHERE id = ?").bind(estado, error, Date.now(), p.id).run();
      if (estado === "fallido") fallidos++;
      else enviados++;
    }
    // Lo que quedó sin permiso desde que se lanzó (alguien pidió que no le escriban) se omite.
    await ctx.db.prepare("UPDATE campanas_envios SET estado = 'omitido', error = 'Ya no tiene permiso de contacto.' WHERE campana_id = ? AND estado = 'pendiente' AND contacto_id IN (SELECT id FROM contactos WHERE permiso_contacto <> 'si')").bind(c.id).run();
    const k = await uno<{ ok: number; mal: number; quedan: number }>(
      ctx.db,
      "SELECT SUM(estado IN ('enviado', 'simulado')) AS ok, SUM(estado = 'fallido') AS mal, SUM(estado = 'pendiente') AS quedan FROM campanas_envios WHERE campana_id = ?",
      c.id,
    );
    await ctx.db
      .prepare("UPDATE campanas SET enviados = ?, fallidos = ?, estado = CASE WHEN ? = 0 THEN 'terminada' ELSE estado END, actualizada_en = ? WHERE id = ? AND estado = 'enviando'")
      .bind(k?.ok ?? 0, k?.mal ?? 0, k?.quedan ?? 0, Date.now(), c.id)
      .run();
  }
  return { enviados, fallidos };
}

export const accionesMarketing = [
  // ── Correo (Ajustes) ──
  accion({
    id: "correo.ajustes",
    modulo: "ajustes",
    titulo: "Ver cómo sale el correo",
    descripcion: "El proveedor de correo (simulado o Resend), el remitente y si la llave está puesta (nunca la muestra). Lo usan los comprobantes de pago y las campañas.",
    roles: MANDAN,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => {
      const a = ajustesCorreo(emp);
      const ultimos = await todos(ctx.db, "SELECT para, asunto, estado, error, creado_en FROM correos ORDER BY creado_en DESC LIMIT 20");
      return { proveedor: a.proveedor, remitente: a.remitente, llave_puesta: !!a.llave, ultimos };
    },
  }),
  accion({
    id: "correo.guardar",
    modulo: "ajustes",
    titulo: "Configurar el correo",
    descripcion: "Pone el proveedor (simulado o resend), el remitente (un correo de su dominio verificado en Resend) y la llave de API de Resend. La llave se guarda cifrada.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({ proveedor: z.enum(["simulado", "resend"]), remitente: z.string().trim().max(120).optional(), llave: z.string().trim().max(200).optional(), quitar_llave: z.boolean().optional() }),
    ejecutar: async (ctx, e, emp) => {
      const a = ajustesCorreo(emp);
      const remitente = e.remitente ?? a.remitente;
      if (remitente && !correoValido(remitente)) throw new ErrorUsuario("El remitente tiene que ser un correo.", "invalido");
      const llave = e.quitar_llave ? null : e.llave ? await cifrar(e.llave, ctx.env.OS_MASTER_KEY) : a.llave;
      if (e.proveedor === "resend" && (!llave || !remitente)) throw new ErrorUsuario("Para Resend hacen falta el remitente y la llave.", "invalido");
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify({ ...emp.ajustes, correo: { proveedor: e.proveedor, remitente, llave } }), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "ajustes_correo", antes: { proveedor: a.proveedor, remitente: a.remitente }, despues: { proveedor: e.proveedor, remitente, llave: llave ? "(puesta)" : null } }),
      ]);
      return { proveedor: e.proveedor, remitente, llave_puesta: !!llave };
    },
  }),

  // ── Tablero ──
  accion({
    id: "marketing.tablero",
    modulo: "marketing",
    titulo: "Ver el tablero de marketing",
    descripcion: "Lo que más se movió en los últimos 30 días, los productos sin foto, cuántos contactos aceptan mensajes, las campañas recientes con sus clics y los eventos de compra para Meta.",
    roles: LEEN,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => {
      const desde = new Date(ctx.ahora - 30 * 86_400_000).toISOString().slice(0, 10);
      const mueve = await todos<{ id: string; nombre: string; cantidad: number; total: number }>(
        ctx.db,
        `SELECT a.id, a.nombre, SUM(l.cantidad) AS cantidad, SUM(l.total) AS total FROM lineas l
           JOIN facturas f ON f.id = l.documento_id JOIN articulos a ON a.id = l.articulo_id
         WHERE f.tipo = 'factura' AND f.estado = 'publicada' AND f.fecha >= ? GROUP BY a.id ORDER BY total DESC LIMIT 8`,
        desde,
      );
      const sinFoto = await todos<{ id: string; codigo: string | null; nombre: string }>(
        ctx.db,
        `SELECT a.id, a.codigo, a.nombre FROM articulos a WHERE a.activo = 1 AND a.tipo IN ('producto', 'kit')
           AND NOT EXISTS (SELECT 1 FROM archivos r WHERE r.entidad = 'articulo' AND r.entidad_id = a.id AND r.tipo_mime LIKE 'image/%')
         ORDER BY a.nombre COLLATE NOCASE LIMIT 50`,
      );
      const permiso = await uno<{ si: number; total: number }>(ctx.db, "SELECT SUM(permiso_contacto = 'si') AS si, COUNT(*) AS total FROM contactos WHERE archivado = 0");
      const campanas = await todos(ctx.db, "SELECT c.id, c.numero, c.nombre, c.canal, c.estado, c.total, c.enviados, c.fallidos, COALESCE(e.clics, 0) AS clics FROM campanas c LEFT JOIN enlaces e ON e.codigo = c.enlace_codigo ORDER BY c.creada_en DESC LIMIT 10");
      const meta = moduloEncendido(emp, "web")
        ? await uno<{ pendientes: number; enviados: number }>(ctx.db, "SELECT SUM(estado IN ('pendiente', 'fallido')) AS pendientes, SUM(estado IN ('enviado', 'simulado')) AS enviados FROM eventos_meta")
        : null;
      return { lo_que_se_mueve: mueve, sin_foto: sinFoto, contactos_con_permiso: permiso?.si ?? 0, contactos: permiso?.total ?? 0, campanas, meta };
    },
  }),

  // ── Campañas ──
  accion({
    id: "campanas.buscar",
    modulo: "marketing",
    titulo: "Ver las campañas",
    descripcion: "Las campañas (difusiones por WhatsApp y correos) con su estado, cuántos salieron y los clics de su enlace.",
    roles: LEEN,
    escribe: false,
    entrada: z.object({ estado: z.enum(["borrador", "enviando", "terminada", "cancelada"]).optional() }),
    ejecutar: async (ctx, e) =>
      todos(
        ctx.db,
        `SELECT c.*, COALESCE(k.clics, 0) AS clics, l.nombre AS lista FROM campanas c LEFT JOIN enlaces k ON k.codigo = c.enlace_codigo LEFT JOIN listas l ON l.id = c.lista_id
         ${e.estado ? "WHERE c.estado = ?" : ""} ORDER BY c.creada_en DESC LIMIT 100`,
        ...(e.estado ? [e.estado] : []),
      ),
  }),
  accion({
    id: "campanas.ver",
    modulo: "marketing",
    titulo: "Ver una campaña",
    descripcion: "La campaña con su mensaje, a cuántos llegaría (los de la lista con permiso de contacto), cómo va el envío y los clics.",
    roles: LEEN,
    escribe: false,
    entrada: z.object({ id: z.string() }),
    ejecutar: async (ctx, e) => {
      const c = await campanaDe(ctx.db, e.id);
      const estados = await todos<{ estado: string; n: number }>(ctx.db, "SELECT estado, COUNT(*) AS n FROM campanas_envios WHERE campana_id = ? GROUP BY estado", c.id);
      const clics = c.enlace_codigo ? ((await uno<{ clics: number }>(ctx.db, "SELECT clics FROM enlaces WHERE codigo = ?", c.enlace_codigo))?.clics ?? 0) : 0;
      const alcance = c.estado === "borrador" ? (await audiencia(ctx.db, c)).length : c.total;
      const errores = await todos(ctx.db, "SELECT e.destino, e.error, k.nombre FROM campanas_envios e JOIN contactos k ON k.id = e.contacto_id WHERE e.campana_id = ? AND e.estado = 'fallido' LIMIT 20", c.id);
      const muestra = personalizar(c.mensaje, "Ana", c.enlace_corto || (c.enlace_destino ? "(enlace corto)" : ""));
      return { ...c, alcance, estados, clics, errores, muestra };
    },
  }),
  accion({
    id: "campanas.crear",
    modulo: "marketing",
    titulo: "Preparar una campaña",
    descripcion: "Crea una campaña en borrador: canal whatsapp o correo, la lista de contactos (lista_id; sin lista = todos los que dieron permiso), el mensaje ({nombre} pone el primer nombre y {enlace} el enlace corto que cuenta clics) y cuántos mensajes por día (40 por defecto, para no arriesgar el número).",
    roles: HACEN,
    escribe: true,
    sinRepetir: 10,
    entrada: ENTRADA_CAMPANA,
    ejecutar: async (ctx, e) => {
      if (e.lista_id && !(await uno(ctx.db, "SELECT 1 FROM listas WHERE id = ? AND entidad = 'contactos'", e.lista_id))) throw new ErrorUsuario("Esa lista no existe.", "no_encontrado");
      if (e.canal === "correo" && !e.asunto) throw new ErrorUsuario("Un correo necesita asunto.", "invalido");
      if (/\{enlace\}/i.test(e.mensaje) && !e.enlace_destino) throw new ErrorUsuario("El mensaje usa {enlace}: diga a dónde lleva (enlace_destino).", "invalido");
      const cid = nuevoId("cam");
      await ctx.db.batch([
        subirContador(ctx.db, "campana"),
        ctx.db
          .prepare(`INSERT INTO campanas (id, numero, nombre, canal, lista_id, asunto, mensaje, enlace_destino, por_dia, creada_por, creada_en, actualizada_en) VALUES (?, ${NUMERO_TOMADO}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(cid, "campana", e.nombre, e.canal, e.lista_id ?? null, e.asunto ?? "", e.mensaje, e.enlace_destino ?? "", e.por_dia ?? 40, ctx.usuario.id, ctx.ahora, ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "campana", entidadId: cid, accion: "creada", despues: { nombre: e.nombre, canal: e.canal } }),
      ]);
      return campanaDe(ctx.db, cid);
    },
  }),
  accion({
    id: "campanas.actualizar",
    modulo: "marketing",
    titulo: "Cambiar una campaña en borrador",
    descripcion: "Cambia el nombre, la lista, el asunto, el mensaje, el enlace o el ritmo diario de una campaña que aún no sale.",
    roles: HACEN,
    escribe: true,
    entrada: ENTRADA_CAMPANA.partial().extend({ id: z.string() }),
    ejecutar: async (ctx, e) => {
      const c = await campanaDe(ctx.db, e.id);
      if (c.estado !== "borrador") throw new ErrorUsuario("La campaña ya salió: no se cambia.", "conflicto");
      const n = {
        nombre: e.nombre ?? c.nombre,
        canal: e.canal ?? c.canal,
        lista_id: e.lista_id === undefined ? c.lista_id : e.lista_id || null,
        asunto: e.asunto ?? c.asunto,
        mensaje: e.mensaje ?? c.mensaje,
        enlace_destino: e.enlace_destino ?? c.enlace_destino,
        por_dia: e.por_dia ?? c.por_dia,
      };
      if (n.canal === "correo" && !n.asunto) throw new ErrorUsuario("Un correo necesita asunto.", "invalido");
      await ctx.db.batch([
        ctx.db.prepare("UPDATE campanas SET nombre = ?, canal = ?, lista_id = ?, asunto = ?, mensaje = ?, enlace_destino = ?, por_dia = ?, actualizada_en = ? WHERE id = ? AND estado = 'borrador'").bind(n.nombre, n.canal, n.lista_id, n.asunto, n.mensaje, n.enlace_destino, n.por_dia, ctx.ahora, c.id),
        sentenciaBitacora(ctx, { entidad: "campana", entidadId: c.id, accion: "actualizada", despues: n }),
      ]);
      return campanaDe(ctx.db, c.id);
    },
  }),
  accion({
    id: "campanas.lanzar",
    modulo: "marketing",
    titulo: "Lanzar una campaña",
    descripcion: "Arma la lista de envío (solo contactos con permiso de contacto) y empieza a mandar de a poco, en tandas cada hora del día, hasta el tope diario. Pedido por MCP o el agente queda por confirmar.",
    roles: HACEN,
    escribe: true,
    sensible: true,
    entrada: z.object({ id: z.string() }),
    resumen: () => "Lanzar una campaña a una lista de contactos",
    ejecutar: async (ctx, e) => {
      const c = await campanaDe(ctx.db, e.id);
      if (c.estado !== "borrador") throw new ErrorUsuario("Esa campaña ya se lanzó.", "conflicto");
      const gente = await audiencia(ctx.db, c);
      if (!gente.length) throw new ErrorUsuario("Nadie en esa lista tiene permiso de contacto y el dato para recibirla.", "invalido");
      let canalId: string | null = null;
      if (c.canal === "whatsapp") {
        const k = await canalWhatsapp(ctx.db, null);
        if (!k) throw new ErrorUsuario("Conecte un WhatsApp en Ajustes › Conexiones antes de lanzar.", "invalido");
        canalId = k.id;
      }
      let codigo: string | null = null;
      let corto = "";
      if (c.enlace_destino) {
        if (!ctx.origen) throw new ErrorUsuario("No sé la dirección pública del sistema para armar el enlace corto.", "invalido");
        codigo = token(6).replace(/[^A-Za-z0-9]/g, "").slice(0, 8) || nuevoId("l").slice(2, 10);
        // Si el dominio ya elige la empresa (<empresa>crm.juancitoads.com), el enlace va directo; en workers.dev, con /e/<slug>.
        const directo = empresaPorHost(new URL(ctx.origen).host)?.slug === ctx.empresa.slug;
        corto = `${ctx.origen}${directo ? "" : `/e/${ctx.empresa.slug}`}/l/${codigo}`;
      }
      const st: D1PreparedStatement[] = [];
      if (codigo) st.push(ctx.db.prepare("INSERT INTO enlaces (codigo, destino, campana_id, creado_en) VALUES (?, ?, ?, ?)").bind(codigo, c.enlace_destino, c.id, ctx.ahora));
      for (const g of gente) st.push(ctx.db.prepare("INSERT OR IGNORE INTO campanas_envios (id, campana_id, contacto_id, destino) VALUES (?, ?, ?, ?)").bind(nuevoId("env"), c.id, g.id, g.destino));
      st.push(
        ctx.db
          .prepare("UPDATE campanas SET estado = 'enviando', total = ?, enlace_codigo = ?, enlace_corto = ?, canal_id = ?, lanzada_por = ?, lanzada_en = ?, actualizada_en = ? WHERE id = ? AND estado = 'borrador'")
          .bind(gente.length, codigo, corto, canalId, ctx.usuario.id, ctx.ahora, ctx.ahora, c.id),
        sentenciaBitacora(ctx, { entidad: "campana", entidadId: c.id, accion: "lanzada", despues: { contactos: gente.length, por_dia: c.por_dia } }),
      );
      for (let i = 0; i < st.length; i += 90) await ctx.db.batch(st.slice(i, i + 90));
      return campanaDe(ctx.db, c.id);
    },
  }),
  accion({
    id: "campanas.cancelar",
    modulo: "marketing",
    titulo: "Parar una campaña",
    descripcion: "Para una campaña que está saliendo: lo que falta ya no se manda.",
    roles: HACEN,
    escribe: true,
    entrada: z.object({ id: z.string(), motivo: z.string().trim().max(200).optional() }),
    ejecutar: async (ctx, e) => {
      const c = await campanaDe(ctx.db, e.id);
      if (c.estado === "terminada" || c.estado === "cancelada") throw new ErrorUsuario("Esa campaña ya terminó.", "conflicto");
      await ctx.db.batch([
        ctx.db.prepare("UPDATE campanas_envios SET estado = 'omitido', error = 'Campaña parada.' WHERE campana_id = ? AND estado = 'pendiente'").bind(c.id),
        ctx.db.prepare("UPDATE campanas SET estado = 'cancelada', actualizada_en = ? WHERE id = ?").bind(ctx.ahora, c.id),
        sentenciaBitacora(ctx, { entidad: "campana", entidadId: c.id, accion: "cancelada", motivo: e.motivo ?? null }),
      ]);
      return campanaDe(ctx.db, c.id);
    },
  }),
  accion({
    id: "campanas.mandar_tanda",
    modulo: "marketing",
    titulo: "Mandar ahora la tanda que toca",
    descripcion: "Manda ya la tanda de la hora de las campañas en curso (normalmente sale sola cada hora del día), sin pasar el tope diario.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => enviarTandasCampanas(ctx, emp),
  }),
];
