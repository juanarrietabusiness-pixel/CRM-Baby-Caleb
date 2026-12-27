import { z } from "zod";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import { exigirPeriodoAbierto } from "../nucleo/empresa";
import { hoyPanama, id, todos, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { formatoDinero } from "../nucleo/dinero";
import { normalizarCelular } from "../nucleo/formatos";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { FECHA, LINEA_ENTRADA, PERIODO, leerLineas, lineaVista, resolverLineas, sumarDias, totalesDe, type LineaEntrada } from "../nucleo/lineas";
import { firmarEnlace } from "../seguridad/enlaces";
import type { Canal } from "../canales/conectores";
import { ajustesCorreo, enviarCorreo } from "../canales/correo";
import { ajustesBot, mandar } from "../bot/motor";
import { ajustesFacturacion } from "./sistema";
import type { Contacto } from "./contactos";
import { sinTildes } from "../bot/conocimiento";
import {
  CREAN,
  PUBLICAN,
  VEN,
  diasCreditoDe,
  exigirCliente,
  exigirFactura,
  facturaCompleta,
  publicarFactura,
  saldoDe,
  sentenciasBorrador,
  verFactura,
  type Factura,
} from "./facturacion";

/**
 * Facturar sin pensar: la factura rápida (a quién, qué, cuánto), repetir las
 * del mes pasado, mandarlas al cliente y recordar lo vencido.
 *
 * Todo pasa por las mismas piezas de facturacion.ts: aquí no se calcula ni se
 * numera nada distinto.
 */

// ── Mandarle algo a un cliente por donde se pueda ──────────────────────────
export type Via = "chat" | "correo" | "enlace";
export interface Envio {
  /** true si ya salió. Con «enlace» falta que una persona toque enviar en su WhatsApp. */
  enviada: boolean;
  via: Via | null;
  canal?: string;
  /** El canal o el correo están en modo de prueba: se anotó, pero no salió. */
  simulado?: boolean;
  /** WhatsApp con el mensaje ya escrito, para mandarlo a mano. */
  whatsapp?: string;
  motivo?: string;
}

const enlaceWhatsapp = (celular: string, texto: string) => `https://wa.me/${celular}?text=${encodeURIComponent(texto)}`;

interface ConversacionDe { id: string; externo: string; canal_id: string; modo: string; nombre: string }

/** La conversación más reciente del cliente en un canal encendido (el de Telegram es del equipo, no de clientes). */
function conversacionDe(db: D1Database, contactoId: string): Promise<ConversacionDe | null> {
  return uno<ConversacionDe>(
    db,
    `SELECT v.id, v.externo, v.canal_id, k.modo, k.nombre FROM conversaciones v JOIN canales k ON k.id = v.canal_id
      WHERE v.contacto_id = ? AND k.activo = 1 AND k.tipo NOT IN ('telegram', 'prueba')
      ORDER BY k.modo = 'real' DESC, COALESCE(v.ultimo_en, 0) DESC LIMIT 1`,
    contactoId,
  );
}

type Destino = Pick<Contacto, "id" | "nombre" | "celular" | "correo">;

/**
 * Primero el chat (si ya hay conversación), luego el correo (si está
 * conectado) y, si no hay ninguno, WhatsApp con el mensaje escrito para que
 * la persona solo toque enviar.
 */
async function mandarA(ctx: Ctx, emp: Empresa, c: Destino, texto: string, asunto: string, entidad: { tipo: string; id: string }, sigueElBot = false): Promise<Envio> {
  const whatsapp = c.celular ? enlaceWhatsapp(c.celular, texto) : undefined;
  let motivo = "";
  const v = await conversacionDe(ctx.db, c.id);
  if (v) {
    const canal = await uno<Canal>(ctx.db, "SELECT * FROM canales WHERE id = ?", v.canal_id);
    const r = await mandar(ctx, canal!, v, texto, sigueElBot || ctx.usuario.rol === "agente" || ctx.canal === "sistema" ? "bot" : "persona");
    if (r.envio !== "fallido") {
      // Si el cliente contesta a esto, contesta una persona. Menos cuando la venta la lleva el bot: él recibe el comprobante.
      if (!sigueElBot) await ctx.db.prepare("UPDATE conversaciones SET bot_callado_hasta = MAX(COALESCE(bot_callado_hasta, 0), ?) WHERE id = ?").bind(ctx.ahora + ajustesBot(emp).horas_callado * 3600_000, v.id).run();
      const simulado = r.envio === "simulado";
      return { enviada: true, via: "chat", canal: v.nombre, ...(simulado ? { simulado, ...(whatsapp ? { whatsapp } : {}) } : {}) };
    }
    motivo = `No salió por ${v.nombre}: ${r.error ?? "el canal no respondió"}.`;
  }
  if (c.correo && ajustesCorreo(emp).proveedor === "resend") {
    const r = await enviarCorreo(ctx, emp, { para: c.correo, asunto, texto, entidad: entidad.tipo, entidadId: entidad.id });
    if (r.estado === "enviado") return { enviada: true, via: "correo" };
    motivo = `${motivo} No salió por correo: ${r.error ?? "falló"}.`.trim();
  }
  if (whatsapp) return { enviada: false, via: "enlace", whatsapp, ...(motivo ? { motivo } : {}) };
  return { enviada: false, via: null, motivo: motivo || `${c.nombre} no tiene celular ni un chat abierto. Agréguele el celular en su ficha.` };
}

async function enlaceDe(ctx: Ctx, fid: string): Promise<string> {
  const origen = ctx.origen ?? (ctx.empresa.hosts[0] ? `https://${ctx.empresa.hosts[0]}` : null);
  if (!origen) throw new ErrorUsuario("No sé la dirección pública del sistema para armar el enlace.", "invalido");
  return `${origen}/doc/${ctx.empresa.slug}/${await firmarEnlace(ctx.env.OS_MASTER_KEY, ctx.empresa.slug, "fac", fid)}`;
}

const fechaBonita = (f: string) => `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}`;

/** El mensaje con que se manda una factura. */
export async function textoFactura(ctx: Ctx, f: Pick<Factura, "id" | "numero" | "total" | "pagado" | "acreditado" | "vence">, c: { nombre: string }, mensaje?: string): Promise<string> {
  const saldo = saldoDe(f);
  const intro = mensaje?.replace(/\{nombre\}/g, c.nombre.trim()) ?? `Hola, ${c.nombre.trim()}. Le comparto su cuenta ${f.numero} por ${formatoDinero(f.total)}${saldo < f.total && saldo > 0 ? ` (saldo ${formatoDinero(saldo)})` : ""}.${saldo > 0 ? ` Vence el ${fechaBonita(f.vence)}.` : ""}`;
  return `${intro}\n${await enlaceDe(ctx, f.id)}`;
}

/** WhatsApp con la factura ya escrita, para mandarla a mano (si el cliente tiene celular). */
export async function whatsappFactura(ctx: Ctx, f: Pick<Factura, "id" | "numero" | "total" | "pagado" | "acreditado" | "vence">, c: { nombre: string; celular: string | null }): Promise<string | null> {
  return c.celular ? enlaceWhatsapp(c.celular, await textoFactura(ctx, f, c)) : null;
}

/** Manda una factura publicada. No lanza si no hay por dónde: lo dice. */
export async function enviarFactura(ctx: Ctx, emp: Empresa, fid: string, mensaje?: string, sigueElBot = false): Promise<Envio & { id: string; numero: string | null; cliente: string }> {
  const f = await exigirFactura(ctx, fid);
  const c = await uno<Contacto>(ctx.db, "SELECT * FROM contactos WHERE id = ?", f.contacto_id);
  const quien = { id: f.id, numero: f.numero, cliente: c?.nombre ?? "" };
  if (f.estado !== "publicada") return { ...quien, enviada: false, via: null, motivo: "Todavía es borrador o está anulada: solo se manda una factura publicada." };
  const r = await mandarA(ctx, emp, c!, await textoFactura(ctx, f, c!, mensaje), `${emp.nombre}: ${f.numero}`, { tipo: "factura", id: f.id }, sigueElBot);
  await sentenciaBitacora(ctx, { entidad: "factura", entidadId: f.id, accion: r.enviada ? "enviada" : "envio_preparado", despues: { via: r.via, ...(r.motivo ? { motivo: r.motivo } : {}) } }).run();
  return { ...quien, ...r };
}

// ── Recordatorios ──────────────────────────────────────────────────────────
export interface PorRecordar {
  contacto_id: string;
  cliente: string;
  celular: string | null;
  correo: string | null;
  saldo: number;
  saldo_texto: string;
  facturas: { id: string; numero: string; saldo: number; saldo_texto: string; vence: string; dias: number }[];
  ultimo_recordatorio: number | null;
  /** Por dónde le llegaría. */
  via: Via | null;
}

type FilaVencida = Factura & { cliente: string; celular: string | null; correo: string | null; ultimo: number | null };

/** Lo vencido (o las facturas que se pidan), junto por cliente: a cada uno se le escribe UNA vez. */
async function porRecordar(ctx: Ctx, emp: Empresa, o: { ids?: string[] | undefined; contactos?: string[] | undefined } = {}): Promise<PorRecordar[]> {
  const hoy = hoyPanama(ctx.ahora);
  const marcas = (n: number) => Array.from({ length: n }, () => "?").join(",");
  const cond = o.ids?.length ? `AND f.id IN (${marcas(o.ids.length)})` : `AND f.vence < ?${o.contactos?.length ? ` AND f.contacto_id IN (${marcas(o.contactos.length)})` : ""}`;
  const filas = await todos<FilaVencida>(
    ctx.db,
    `SELECT f.*, c.nombre AS cliente, c.celular, c.correo, (SELECT MAX(r.creado_en) FROM recordatorios r WHERE r.contacto_id = c.id) AS ultimo
       FROM facturas f JOIN contactos c ON c.id = f.contacto_id
      WHERE f.estado = 'publicada' AND f.tipo = 'factura' AND f.total - f.pagado - f.acreditado > 0 ${cond}
      ORDER BY f.vence, f.numero LIMIT 300`,
    ...(o.ids?.length ? o.ids : [hoy, ...(o.contactos ?? [])]),
  );
  const m = new Map<string, PorRecordar>();
  for (const f of filas) {
    const saldo = saldoDe(f);
    const p = m.get(f.contacto_id) ?? { contacto_id: f.contacto_id, cliente: f.cliente, celular: f.celular, correo: f.correo, saldo: 0, saldo_texto: "", facturas: [], ultimo_recordatorio: f.ultimo, via: null };
    p.saldo += saldo;
    p.facturas.push({ id: f.id, numero: f.numero ?? "", saldo, saldo_texto: formatoDinero(saldo), vence: f.vence, dias: Math.round((Date.parse(hoy) - Date.parse(f.vence)) / 86_400_000) });
    m.set(f.contacto_id, p);
  }
  const conCorreo = ajustesCorreo(emp).proveedor === "resend";
  const lista = [...m.values()].sort((a, b) => b.saldo - a.saldo);
  const conChat = new Set(
    lista.length
      ? (await todos<{ contacto_id: string }>(ctx.db, "SELECT DISTINCT v.contacto_id FROM conversaciones v JOIN canales k ON k.id = v.canal_id WHERE v.contacto_id IS NOT NULL AND k.activo = 1 AND k.modo = 'real' AND k.tipo NOT IN ('telegram', 'prueba')")).map((x) => x.contacto_id)
      : [],
  );
  for (const p of lista) {
    p.saldo_texto = formatoDinero(p.saldo);
    p.via = conChat.has(p.contacto_id) ? "chat" : p.correo && conCorreo ? "correo" : p.celular ? "enlace" : null;
  }
  return lista;
}

export const INTRO_RECORDATORIO = "Hola, {nombre}. Le escribimos para recordarle, con mucho gusto, lo que tiene pendiente:";

/** El mensaje completo: saludo, cada factura con su enlace, el total y cómo pagar. */
export async function textoRecordatorio(ctx: Ctx, emp: Empresa, p: PorRecordar, intro?: string): Promise<string> {
  const lineas = await Promise.all(p.facturas.map(async (f) => `• ${f.numero}: ${f.saldo_texto}, ${f.dias > 0 ? `venció el ${fechaBonita(f.vence)}` : `vence el ${fechaBonita(f.vence)}`}\n  ${await enlaceDe(ctx, f.id)}`));
  const pago = ajustesFacturacion(emp).datos_pago.trim();
  return [
    (intro?.trim() || INTRO_RECORDATORIO).replace(/\{nombre\}/g, p.cliente.trim()),
    lineas.join("\n"),
    ...(p.facturas.length > 1 ? [`Total: ${p.saldo_texto}`] : []),
    ...(pago ? [`Puede pagar así:\n${pago}`] : []),
    "Si ya pagó, mándenos el comprobante por aquí. ¡Gracias!",
  ].join("\n\n");
}

const DIA = 86_400_000;

/**
 * Cada mañana: prepara los recordatorios de lo vencido y los deja por
 * confirmar. No manda nada. Solo los que saldrían solos al aprobarlos (chat o
 * correo conectado): los demás los hace una persona desde «Recordar».
 */
export async function proponerRecordatorios(ctx: Ctx, emp: Empresa): Promise<number> {
  const a = ajustesFacturacion(emp);
  if (!a.recordar) return 0;
  const desde = ctx.ahora - a.recordar_cada * DIA;
  const lista = (await porRecordar(ctx, emp)).filter((p) => (p.via === "chat" || p.via === "correo") && (p.ultimo_recordatorio ?? 0) < desde);
  if (!lista.length) return 0;
  // Lo que ya se propuso (se aprobara o se rechazara) no se vuelve a proponer hasta que pasen esos días.
  const ya = (await todos<{ argumentos: string }>(ctx.db, "SELECT argumentos FROM acciones_por_confirmar WHERE accion = 'facturas.recordar' AND creada_en >= ?", desde)).map((x) => x.argumentos).join(" ");
  const { ejecutarAccion } = await import("./ejecutar");
  let n = 0;
  for (const p of lista) {
    if (ya.includes(p.contacto_id) || n >= 20) continue;
    const r = await ejecutarAccion(ctx, "facturas.recordar", { contactos: [p.contacto_id] });
    if (r.ok) n++;
  }
  return n;
}

// ── La factura rápida ──────────────────────────────────────────────────────
const CLIENTE_NUEVO = z.object({
  nombre: z.string().trim().min(2).max(160).describe("El nombre real, como va en la factura."),
  celular: z.string().trim().max(40).optional(),
  correo: z.string().trim().max(200).optional(),
  ruc: z.string().trim().max(60).optional(),
  dv: z.string().trim().max(6).optional(),
});

const RAPIDA = z.object({
  contacto_id: z.string().min(3).optional().describe("El cliente (con_…), si ya existe."),
  cliente_nuevo: CLIENTE_NUEVO.optional().describe("Los datos del cliente, si todavía no existe: se crea."),
  lineas: z.array(LINEA_ENTRADA).min(1).max(200),
  fecha: FECHA.optional(),
  dias_credito: z.number().int().min(0).max(120).optional().describe("Días para pagar. Por defecto, los de Ajustes."),
  nota: z.string().trim().max(1000).optional(),
  enviar: z.boolean().optional().describe("true: además se la manda al cliente (chat, correo, o WhatsApp listo para enviar)."),
  mensaje: z.string().trim().max(600).optional().describe("Texto con que se manda. {nombre} se cambia por el del cliente."),
});

/** El cliente de la factura: el escogido, o uno nuevo (sin crear dos veces el mismo). */
async function clienteDeRapida(ctx: Ctx, e: z.infer<typeof RAPIDA>): Promise<string> {
  if (e.contacto_id) return (await exigirCliente(ctx, e.contacto_id)).id;
  if (!e.cliente_nuevo) throw new ErrorUsuario("Falta el cliente: escójalo de la lista o escriba los datos del nuevo.");
  const n = e.cliente_nuevo;
  const cel = normalizarCelular(n.celular ?? "");
  if (cel) {
    const ya = await uno<{ id: string; nombre: string; archivado: number }>(ctx.db, "SELECT id, nombre, archivado FROM contactos WHERE celular = ?", cel);
    if (ya && !ya.archivado && sinTildes(ya.nombre) === sinTildes(n.nombre)) return ya.id;
    if (ya) throw new ErrorUsuario(`Ese celular ya es de «${ya.nombre}»${ya.archivado ? " (archivado)" : ""}. Escójalo de la lista en vez de crear otro.`, "conflicto");
  }
  const { hacer } = await import("./ejecutar");
  const c = await hacer<{ id: string }>(ctx, "contactos.crear", { ...n, es_cliente: true, nombre_confirmado: true }, { confirmada: true });
  return c.id;
}

const totalDe = async (db: D1Database, ls: LineaEntrada[]) => totalesDe(await resolverLineas(db, "vista", ls)).total;

export const accionesFacturar = [
  accion({
    id: "facturas.calcular",
    modulo: "facturacion",
    titulo: "Calcular una factura sin guardarla",
    descripcion: "Con las mismas líneas de una factura, devuelve subtotal, descuento, ITBMS y total exactos. No guarda nada: sirve para confirmar el monto antes de facturar.",
    roles: VEN,
    escribe: false,
    entrada: z.object({ lineas: z.array(LINEA_ENTRADA).min(1).max(200) }),
    ejecutar: async (ctx, e) => {
      const lineas = await resolverLineas(ctx.db, "vista", e.lineas);
      const t = totalesDe(lineas);
      return { ...t, total_texto: formatoDinero(t.total), lineas: lineas.map(lineaVista) };
    },
  }),
  accion({
    id: "facturas.rapida",
    modulo: "facturacion",
    titulo: "Facturar de una vez",
    descripcion:
      "La factura en un paso: a quién (cliente existente o nuevo), qué y cuánto. La publica con su número y, con enviar: true, se la manda al cliente. Use precio_con_itbms: true en la línea si el precio que le dieron ya trae el ITBMS. Sensible: por MCP queda por confirmar.",
    roles: PUBLICAN,
    escribe: true,
    sensible: true,
    sinRepetir: 30,
    entrada: RAPIDA,
    resumen: (e) => `Facturar${e.enviar ? " y enviar" : ""} a ${e.cliente_nuevo?.nombre ?? "un cliente"}`,
    resumenCon: async (ctx, e) => {
      const c = e.contacto_id ? await uno<{ nombre: string }>(ctx.db, "SELECT nombre FROM contactos WHERE id = ?", e.contacto_id) : null;
      return `Facturar${e.enviar ? " y enviar" : ""} ${formatoDinero(await totalDe(ctx.db, e.lineas))} a ${c?.nombre ?? `${e.cliente_nuevo?.nombre ?? "?"} (cliente nuevo)`}`;
    },
    ejecutar: async (ctx, e, emp) => {
      const fecha = e.fecha ?? hoyPanama(ctx.ahora);
      exigirPeriodoAbierto(emp, fecha);
      const fid = id("fac");
      // Las líneas primero: si algo falta, no queda un cliente creado a medias.
      const lineas = await resolverLineas(ctx.db, fid, e.lineas);
      if (totalesDe(lineas).total <= 0) throw new ErrorUsuario("Falta el monto: una factura no puede ser de cero.");
      const cid = await clienteDeRapida(ctx, e);
      await ctx.db.batch([
        ...sentenciasBorrador(ctx, fid, { contacto_id: cid, lineas, fecha, vence: sumarDias(fecha, e.dias_credito ?? diasCreditoDe(emp)), ...(e.nota ? { nota: e.nota } : {}) }),
        // A quien se le factura es cliente.
        ctx.db.prepare("UPDATE contactos SET es_cliente = 1, actualizado_en = ? WHERE id = ? AND es_cliente = 0 AND nombre_confirmado = 1").bind(ctx.ahora, cid),
      ]);
      try {
        await publicarFactura(ctx, emp, fid);
      } catch (err) {
        // No quedó publicada: el borrador se descarta para que al reintentar no haya dos.
        await ctx.db.prepare("UPDATE facturas SET estado = 'descartada', motivo = 'No se pudo publicar en la factura rápida', actualizada_en = ? WHERE id = ? AND estado = 'borrador'").bind(ctx.ahora, fid).run();
        throw err;
      }
      await (await import("./fe")).emitirSiAutomatico(ctx, emp, fid);
      const envio = e.enviar ? await enviarFactura(ctx, emp, fid, e.mensaje).catch((err): Envio => ({ enviada: false, via: null, motivo: err instanceof Error ? err.message : String(err) })) : null;
      return { ...(await facturaCompleta(ctx.db, (await verFactura(ctx.db, fid))!)), envio };
    },
  }),
  accion({
    id: "facturas.enviar",
    modulo: "facturacion",
    titulo: "Mandarle la factura al cliente",
    descripcion:
      "Le manda a cada cliente el enlace para ver e imprimir su factura publicada: por el chat que ya tiene con él o por correo; si no hay ninguno, devuelve un enlace de WhatsApp con el mensaje escrito para que una persona lo envíe. Sensible.",
    roles: CREAN,
    escribe: true,
    sensible: true,
    sinRepetir: 15,
    asienta: false,
    entrada: z.object({ ids: z.array(z.string().min(3)).min(1).max(50), mensaje: z.string().trim().max(600).optional().describe("{nombre} se cambia por el del cliente.") }),
    resumen: (e) => `Mandar ${e.ids.length === 1 ? "una factura" : `${e.ids.length} facturas`} al cliente`,
    resumenCon: async (ctx, e) => {
      const fs = await todos<{ numero: string | null; nombre: string }>(ctx.db, `SELECT f.numero, c.nombre FROM facturas f JOIN contactos c ON c.id = f.contacto_id WHERE f.id IN (${e.ids.map(() => "?").join(",")}) LIMIT 4`, ...e.ids);
      return `Mandar ${fs.slice(0, 3).map((f) => `${f.numero ?? "un borrador"} a ${f.nombre}`).join(", ")}${e.ids.length > 3 ? ` y ${e.ids.length - 3} más` : ""}`;
    },
    ejecutar: async (ctx, e, emp) => {
      const r = [];
      for (const fid of e.ids) r.push(await enviarFactura({ ...ctx, ahora: Date.now() }, emp, fid, e.mensaje));
      return { enviadas: r.filter((x) => x.enviada), por_enviar: r.filter((x) => !x.enviada) };
    },
  }),
  accion({
    id: "facturas.para_repetir",
    modulo: "facturacion",
    titulo: "Ver qué se facturó un mes, para repetirlo",
    descripcion: "Las facturas publicadas de un mes (por defecto, el pasado) que se pueden repetir en este. Las igualas no salen: esas se facturan en Ventas › Igualas. ya_este_mes dice si a ese cliente ya se le facturó lo mismo este mes.",
    roles: CREAN,
    escribe: false,
    entrada: z.object({ periodo: PERIODO.optional().describe("El mes que se quiere repetir (AAAA-MM).") }),
    ejecutar: async (ctx, e) => {
      const hoy = hoyPanama(ctx.ahora);
      const mes = hoy.slice(0, 7);
      const periodo = e.periodo ?? sumarDias(`${mes}-01`, -1).slice(0, 7);
      const filas = await todos<{ id: string; numero: string; cliente: string; contacto_id: string; fecha: string; total: number; que: string; ya: number }>(
        ctx.db,
        `SELECT f.id, f.numero, c.nombre AS cliente, f.contacto_id, f.fecha, f.total,
                COALESCE((SELECT group_concat(descripcion, ', ') FROM (SELECT descripcion FROM lineas WHERE documento_id = f.id ORDER BY orden LIMIT 3)), '') AS que,
                EXISTS (SELECT 1 FROM facturas g WHERE g.contacto_id = f.contacto_id AND g.tipo = 'factura' AND g.estado IN ('borrador', 'publicada') AND g.total = f.total AND substr(g.fecha, 1, 7) = ? AND g.id <> f.id) AS ya
           FROM facturas f JOIN contactos c ON c.id = f.contacto_id
          WHERE f.estado = 'publicada' AND f.tipo = 'factura' AND COALESCE(f.origen_tipo, '') <> 'iguala' AND c.archivado = 0 AND substr(f.fecha, 1, 7) = ?
          ORDER BY c.nombre COLLATE NOCASE, f.fecha LIMIT 200`,
        mes,
        periodo,
      );
      return { periodo, filas: filas.map(({ ya, ...f }) => ({ ...f, total_texto: formatoDinero(f.total), ya_este_mes: ya === 1 })) };
    },
  }),
  accion({
    id: "facturas.repetir",
    modulo: "facturacion",
    titulo: "Repetir facturas",
    descripcion: "Crea un BORRADOR igual a cada factura que se le diga (mismo cliente, líneas y precios), con la fecha de hoy. Después se revisan y se publican juntas (facturas.publicar_lote).",
    roles: CREAN,
    escribe: true,
    sinRepetir: 30,
    entrada: z.object({ ids: z.array(z.string().min(3)).min(1).max(100), fecha: FECHA.optional() }),
    ejecutar: async (ctx, e, emp) => {
      const fecha = e.fecha ?? hoyPanama(ctx.ahora);
      exigirPeriodoAbierto(emp, fecha);
      const creadas: { id: string; cliente: string; total: number; total_texto: string }[] = [];
      const fallidas: { id: string; motivo: string }[] = [];
      for (const viejo of e.ids) {
        try {
          const f = await exigirFactura(ctx, viejo);
          if (f.tipo !== "factura") throw new ErrorUsuario("Una nota de crédito no se repite.");
          const c = await exigirCliente(ctx, f.contacto_id);
          const fid = id("fac");
          const lineas = (await leerLineas(ctx.db, f.id)).map((l) => ({ ...l, id: id("lin"), documento_id: fid }));
          const dias = Math.max(0, Math.min(120, Math.round((Date.parse(f.vence) - Date.parse(f.fecha)) / DIA)));
          await ctx.db.batch(sentenciasBorrador(ctx, fid, { contacto_id: c.id, lineas, fecha, vence: sumarDias(fecha, dias), ...(f.nota ? { nota: f.nota } : {}) }));
          const total = totalesDe(lineas).total;
          creadas.push({ id: fid, cliente: c.nombre, total, total_texto: formatoDinero(total) });
        } catch (err) {
          fallidas.push({ id: viejo, motivo: err instanceof Error ? err.message : String(err) });
        }
      }
      if (!creadas.length) throw new ErrorUsuario(fallidas[0]?.motivo ?? "No se pudo repetir ninguna.");
      return { creadas, fallidas };
    },
  }),
  accion({
    id: "facturas.por_recordar",
    modulo: "facturacion",
    titulo: "Ver a quién toca recordarle un pago",
    descripcion: "Los clientes con facturas vencidas, juntas por cliente, con cuándo se les recordó por última vez, por dónde les llegaría y el mensaje exacto que recibirían.",
    roles: CREAN,
    escribe: false,
    entrada: z.object({ ids: z.array(z.string().min(3)).max(100).optional().describe("Solo estas facturas (aunque no hayan vencido)."), contactos: z.array(z.string().min(3)).max(100).optional(), mensaje: z.string().trim().max(600).optional() }),
    ejecutar: async (ctx, e, emp) => {
      const lista = await porRecordar(ctx, emp, e);
      return { clientes: await Promise.all(lista.map(async (p) => ({ ...p, texto: await textoRecordatorio(ctx, emp, p, e.mensaje) }))) };
    },
  }),
  accion({
    id: "facturas.recordar",
    modulo: "facturacion",
    titulo: "Recordarle el pago a un cliente",
    descripcion:
      "Le escribe a cada cliente UN mensaje con lo que debe, el enlace de cada factura y cómo pagar (vea el texto antes con facturas.por_recordar). Indique facturas (ids) o clientes (contactos: todo lo vencido de ellos). Por chat o correo; si no hay, devuelve WhatsApp listo para enviar. Sensible.",
    roles: CREAN,
    escribe: true,
    sensible: true,
    sinRepetir: 30,
    asienta: false,
    entrada: z
      .object({ ids: z.array(z.string().min(3)).max(100).optional(), contactos: z.array(z.string().min(3)).max(100).optional(), mensaje: z.string().trim().max(600).optional().describe("Cómo empieza el mensaje. {nombre} se cambia por el del cliente.") })
      .refine((x) => !!x.ids?.length !== !!x.contactos?.length, "Indique facturas o clientes (uno de los dos)."),
    resumen: () => "Recordar un pago",
    resumenCon: async (ctx, e) => {
      const { leerEmpresa } = await import("../nucleo/empresa");
      const l = await porRecordar(ctx, ctx.leida ?? (await leerEmpresa(ctx.db)), e);
      return `Recordarle el pago a ${l.slice(0, 3).map((p) => `${p.cliente} (${p.saldo_texto}${p.facturas[0]!.dias > 0 ? `, venció hace ${p.facturas[0]!.dias} día${p.facturas[0]!.dias === 1 ? "" : "s"}` : ""})`).join(", ")}${l.length > 3 ? ` y ${l.length - 3} más` : ""}`;
    },
    ejecutar: async (ctx, e, emp) => {
      const lista = await porRecordar(ctx, emp, e);
      if (!lista.length) throw new ErrorUsuario("Nada que recordar: ya no deben, o esas facturas no están emitidas.", "conflicto");
      const r: (Envio & { contacto_id: string; cliente: string; saldo_texto: string })[] = [];
      for (const p of lista) {
        const cx = { ...ctx, ahora: Date.now() };
        const envio = await mandarA(cx, emp, { id: p.contacto_id, nombre: p.cliente, celular: p.celular, correo: p.correo }, await textoRecordatorio(cx, emp, p, e.mensaje), `${emp.nombre}: recordatorio de pago`, { tipo: "contacto", id: p.contacto_id });
        if (envio.via) {
          await ctx.db.batch(
            p.facturas.flatMap((f) => [
              ctx.db.prepare("INSERT INTO recordatorios (id, factura_id, contacto_id, via, saldo, quien, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(id("rcd"), f.id, p.contacto_id, envio.via, f.saldo, ctx.usuario.nombre, cx.ahora),
              sentenciaBitacora(cx, { entidad: "factura", entidadId: f.id, accion: "recordatorio", despues: { via: envio.via, saldo: f.saldo } }),
            ]),
          );
        }
        r.push({ contacto_id: p.contacto_id, cliente: p.cliente, saldo_texto: p.saldo_texto, ...envio });
      }
      return { enviados: r.filter((x) => x.enviada), por_enviar: r.filter((x) => !x.enviada) };
    },
  }),
];
