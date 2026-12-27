import { z } from "zod";
import type { Ctx, Usuario } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import { moduloEncendido } from "../nucleo/empresa";
import { id, todos, uno } from "../nucleo/db";
import { formatoDinero } from "../nucleo/dinero";
import { resolverLineas, totalesDe } from "../nucleo/lineas";
import { sqlDelModo } from "../nucleo/giro";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { sentenciaAviso } from "../nucleo/avisos";
import { ajustesFacturacion } from "../acciones/sistema";
import { firmarEnlace } from "../seguridad/enlaces";
import { sinTildes } from "./conocimiento";

/**
 * EL BOT QUE VENDE: lo que el dueño le permite hacer y cómo lo hace.
 *
 *  · Los precios salen SIEMPRE del catálogo: el modelo dice qué y cuántos, y el
 *    código pone el precio, el impuesto y el total.
 *  · Las rebajas están APAGADAS de fábrica. Solo el dueño las enciende, con su
 *    tope y sus condiciones; una ficha de conocimiento no las enciende.
 *  · Nunca confirma un pago ni emite una factura: el comprobante queda
 *    propuesto y la factura espera el sí de una persona.
 *  · Los enlaces y los datos de pago los pega el código al final del mensaje:
 *    un número de cuenta no lo escribe un modelo.
 */

export type Objetivo = "informar" | "cotizar" | "vender";
export const OBJETIVOS: readonly (readonly [Objetivo, string])[] = [
  ["informar", "Informar y pasar el cliente a una persona"],
  ["cotizar", "Llevar al cliente hasta una cotización"],
  ["vender", "Cerrar la venta: cotizar, explicar cómo pagar y recibir el comprobante"],
];

export interface Franja {
  desde: string;
  hasta: string;
}
export interface AjustesVenta {
  nombre: string;
  personalidad: string;
  objetivo: Objetivo;
  preguntas: string[];
  cotizar: boolean;
  documentos: boolean;
  datos_pago: boolean;
  guardar_datos: boolean;
  entender_audios: boolean;
  entender_fotos: boolean;
  negociacion: { activa: boolean; tope: number; condiciones: string };
  horario: { activo: boolean; semana: Franja | null; sabado: Franja | null; domingo: Franja | null; mensaje: string };
  seguimiento: { activo: boolean; primero_horas: number; segundo_horas: number; mensaje: string };
}

export const SEGUIMIENTO_POR_DEFECTO = {
  usted: "Hola {nombre}. ¿Pudo ver la información que le mandé? Si le quedó alguna duda, con gusto le ayudo.",
  tu: "Hola {nombre}. ¿Pudiste ver la información que te mandé? Si te quedó alguna duda, con gusto te ayudo.",
} as const;

export function ajustesVenta(e: Pick<Empresa, "ajustes">): AjustesVenta {
  const a = ((e.ajustes.bot as { venta?: Partial<AjustesVenta> } | undefined)?.venta ?? {}) as Partial<AjustesVenta>;
  const si = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  return {
    nombre: a.nombre ?? "",
    personalidad: a.personalidad ?? "",
    objetivo: a.objetivo ?? "cotizar",
    preguntas: a.preguntas ?? [],
    cotizar: si(a.cotizar, true),
    documentos: si(a.documentos, true),
    datos_pago: si(a.datos_pago, true),
    guardar_datos: si(a.guardar_datos, true),
    entender_audios: si(a.entender_audios, true),
    entender_fotos: si(a.entender_fotos, true),
    // Nada de rebajas hasta que el dueño las encienda.
    negociacion: { activa: a.negociacion?.activa === true && (a.negociacion.tope ?? 0) > 0, tope: a.negociacion?.tope ?? 0, condiciones: a.negociacion?.condiciones ?? "" },
    horario: { activo: a.horario?.activo === true, semana: a.horario?.semana === undefined ? { desde: "08:00", hasta: "17:00" } : a.horario.semana, sabado: a.horario?.sabado ?? null, domingo: a.horario?.domingo ?? null, mensaje: a.horario?.mensaje ?? "" },
    seguimiento: { activo: a.seguimiento?.activo === true, primero_horas: a.seguimiento?.primero_horas ?? 20, segundo_horas: a.seguimiento?.segundo_horas ?? 0, mensaje: a.seguimiento?.mensaje ?? "" },
  };
}

/** El mensaje de seguimiento con el nombre, o sin él si no se sabe de verdad. */
export function textoSeguimiento(a: AjustesVenta, trato: "usted" | "tu", nombre: string | null): string {
  const plantilla = a.seguimiento.mensaje.trim() || SEGUIMIENTO_POR_DEFECTO[trato];
  const primero = nombre?.trim().split(/\s+/)[0] ?? "";
  return plantilla.replace(/[ ,]*\{nombre\}/g, primero ? ` ${primero}` : "").trim();
}

// ── Horario (hora de Panamá, UTC-5 todo el año) ───────────────────────────
const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const enPanama = (ms: number) => new Date(ms - 5 * 3600_000);
const minutos = (h: string) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3, 5));
const franjaDe = (h: AjustesVenta["horario"], dia: number): Franja | null => (dia === 0 ? h.domingo : dia === 6 ? h.sabado : h.semana);

export function abierto(h: AjustesVenta["horario"], ahora: number): boolean {
  if (!h.activo) return true;
  const d = enPanama(ahora);
  const f = franjaDe(h, d.getUTCDay());
  const m = d.getUTCHours() * 60 + d.getUTCMinutes();
  return !!f && m >= minutos(f.desde) && m < minutos(f.hasta);
}

export function horaBonita(h: string): string {
  const [hh, mm] = [Number(h.slice(0, 2)), h.slice(3, 5)];
  return `${hh % 12 || 12}:${mm} ${hh < 12 ? "a. m." : "p. m."}`;
}

/** «hoy a las 8:00 a. m.», «mañana a las…», «el lunes a las…». null si no abre nunca. */
export function proximaApertura(h: AjustesVenta["horario"], ahora: number): string | null {
  const d = enPanama(ahora);
  const m = d.getUTCHours() * 60 + d.getUTCMinutes();
  for (let i = 0; i <= 7; i++) {
    const dia = (d.getUTCDay() + i) % 7;
    const f = franjaDe(h, dia);
    if (!f || (i === 0 && m >= minutos(f.desde))) continue;
    return `${i === 0 ? "hoy" : i === 1 ? "mañana" : `el ${DIAS[dia]}`} a las ${horaBonita(f.desde)}`;
  }
  return null;
}

export function horarioEnPalabras(h: AjustesVenta["horario"]): string {
  const f = (x: Franja | null) => (x ? `de ${horaBonita(x.desde)} a ${horaBonita(x.hasta)}` : "cerrado");
  return `lunes a viernes ${f(h.semana)}; sábado ${f(h.sabado)}; domingo ${f(h.domingo)}`;
}

/** Fuera de horario nadie «le escribe en breve»: se dice cuándo. */
export function conHorario(texto: string, a: AjustesVenta, ahora: number, trato: "usted" | "tu" = "usted"): string {
  if (abierto(a.horario, ahora)) return texto;
  const cuando = proximaApertura(a.horario, ahora);
  const dicho = cuando ? texto.replace(/\b(le|te) escribe en breve\.?/gi, `$1 escribe ${cuando}`) : texto;
  const extra = a.horario.mensaje.trim();
  return extra ? `${dicho}\n\n${extra}` : dicho === texto && cuando ? `${texto}\n\nAhora estamos fuera de horario: ${trato === "tu" ? "te" : "le"} atendemos ${cuando}.` : dicho;
}

// ── Las herramientas ───────────────────────────────────────────────────────
/** El bot como usuario: solo lo que el rol «agente» puede, y lo sensible queda por confirmar. */
export const USUARIO_BOT: Usuario = { id: "bot", nombre: "El bot", correo: "", rol: "agente" };

export interface DefHerramienta {
  name: string;
  description: string;
  input_schema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
}

export interface CajaHerramientas {
  defs: DefHerramienta[];
  correr: (nombre: string, args: unknown) => Promise<string>;
  /** Montos que el código calculó o leyó en este turno: el bot los puede decir. */
  montos: Set<number>;
  /** Lo que el código pega al final del mensaje (enlaces, datos de pago). */
  anexos: string[];
  /** Lo que hizo, para la bitácora y para «Probar el bot». */
  hechos: string[];
  /** Cuando el mensaje ya salió. */
  alMandar: D1PreparedStatement[];
}

export interface Quien {
  conversacion_id: string;
  contacto_id: string;
}

interface VentaViva {
  id: string;
  numero: string;
  total: number;
  estado: string;
  origen: string;
}
interface FacturaViva {
  id: string;
  numero: string;
  total: number;
  saldo: number;
}

const ultimaVenta = (db: D1Database, cid: string) =>
  uno<VentaViva>(db, "SELECT id, numero, total, estado, origen FROM ventas WHERE contacto_id = ? AND estado IN ('cotizacion', 'enviada') ORDER BY creada_en DESC LIMIT 1", cid);
const facturasVivas = (db: D1Database, cid: string) =>
  todos<FacturaViva>(db, "SELECT id, numero, total, total - pagado - acreditado AS saldo FROM facturas WHERE contacto_id = ? AND estado = 'publicada' AND tipo = 'factura' ORDER BY (total - pagado - acreditado > 0) DESC, fecha DESC LIMIT 5", cid);

/** Lo que el bot sabe de quien le escribe: solo lo suyo. */
export async function resumenCliente(db: D1Database, q: Quien, e: Empresa): Promise<{ texto: string; montos: number[] }> {
  const c = await uno<{ nombre: string; nombre_confirmado: number; correo: string | null }>(db, "SELECT nombre, nombre_confirmado, correo FROM contactos WHERE id = ?", q.contacto_id);
  const v = moduloEncendido(e, "ventas") ? await ultimaVenta(db, q.contacto_id) : null;
  const fs = moduloEncendido(e, "facturacion") ? (await facturasVivas(db, q.contacto_id)).filter((f) => f.saldo > 0) : [];
  const partes = [
    c?.nombre_confirmado ? `Nombre: ${c.nombre}` : "Nombre: no confirmado",
    `Correo: ${c?.correo ? "ya lo tenemos" : "no lo tenemos"}`,
    ...(v ? [`Cotización abierta: ${v.numero} por ${formatoDinero(v.total)}`] : []),
    ...fs.map((f) => `Factura ${f.numero}: saldo ${formatoDinero(f.saldo)} de ${formatoDinero(f.total)}`),
  ];
  return { texto: partes.join("\n"), montos: [...(v ? [v.total] : []), ...fs.flatMap((f) => [f.saldo, f.total])] };
}

const ORDEN = ["nueva", "calificada", "propuesta", "negociacion"] as const;

/** Crea la oportunidad si no hay una abierta, o la adelanta. Nunca la devuelve a una etapa anterior ni la cierra. */
export async function adelantarOportunidad(ctx: Ctx, q: Quien, etapa: (typeof ORDEN)[number], o: { titulo?: string; valor?: number; venta_id?: string } = {}): Promise<void> {
  const a = await uno<{ id: string; etapa: string }>(ctx.db, "SELECT id, etapa FROM oportunidades WHERE contacto_id = ? AND etapa NOT IN ('ganada', 'perdida') ORDER BY creado_en DESC LIMIT 1", q.contacto_id);
  if (!a) {
    const oid = id("opo");
    await ctx.db.batch([
      ctx.db
        .prepare("INSERT INTO oportunidades (id, contacto_id, conversacion_id, titulo, etapa, valor, venta_id, origen, creado_por, creado_en, actualizado_en) VALUES (?, ?, ?, ?, ?, ?, ?, 'bot', 'bot', ?, ?)")
        .bind(oid, q.contacto_id, q.conversacion_id, (o.titulo ?? "Interés por chat").slice(0, 160), etapa, o.valor ?? 0, o.venta_id ?? null, ctx.ahora, ctx.ahora),
      sentenciaBitacora(ctx, { entidad: "oportunidad", entidadId: oid, accion: "creada", despues: { etapa } }),
    ]);
    return;
  }
  const sube = ORDEN.indexOf(etapa) > ORDEN.indexOf(a.etapa as (typeof ORDEN)[number]);
  if (!sube && o.valor === undefined && !o.venta_id) return;
  await ctx.db.batch([
    ctx.db.prepare("UPDATE oportunidades SET etapa = ?, valor = COALESCE(?, valor), venta_id = COALESCE(?, venta_id), actualizado_en = ? WHERE id = ?").bind(sube ? etapa : a.etapa, o.valor ?? null, o.venta_id ?? null, ctx.ahora, a.id),
    ...(sube ? [sentenciaBitacora(ctx, { entidad: "oportunidad", entidadId: a.id, accion: "etapa", antes: { etapa: a.etapa }, despues: { etapa } })] : []),
  ]);
}

const COTIZAR = z.object({
  lineas: z.array(z.object({ articulo: z.string().trim().min(2).max(200), cantidad: z.number().positive().max(10_000).optional(), descuento: z.number().min(0).max(100).optional() })).min(1).max(20),
});
const DOCUMENTO = z.object({ cual: z.enum(["cotizacion", "factura"]) });
const DATOS = z.object({
  nombre: z.string().trim().min(2).max(120).optional(),
  correo: z.string().trim().email().max(160).optional(),
  direccion: z.string().trim().min(4).max(300).optional(),
  ruc: z.string().trim().min(3).max(40).optional(),
  nota: z.string().trim().min(3).max(600).optional(),
});
const METODOS_BOT = ["yappy", "transferencia", "ach", "tarjeta", "cheque", "efectivo", "otro"] as const;
const COMPROBANTE = z.object({ monto: z.number().positive().max(1_000_000), metodo: z.string().max(30).optional(), referencia: z.string().trim().max(80).optional(), fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });

interface ArticuloCat {
  id: string;
  nombre: string;
  tipo: string;
  precio: number;
  descripcion: string | null;
  lleva_inventario: number;
}

/** El artículo que el modelo nombró: exacto, o el único que lo contiene. */
function buscarArticulo(cat: ArticuloCat[], nombre: string): ArticuloCat | string[] {
  const q = sinTildes(nombre).trim();
  const exacto = cat.find((a) => sinTildes(a.nombre).trim() === q);
  if (exacto) return exacto;
  const parecidos = cat.filter((a) => sinTildes(a.nombre).includes(q) || q.includes(sinTildes(a.nombre)));
  return parecidos.length === 1 ? parecidos[0]! : parecidos.slice(0, 6).map((a) => a.nombre);
}

/**
 * Las herramientas de este turno. Con `ensayo` («Probar el bot», el banco de
 * pruebas) calcula igual, pero no guarda ni manda nada.
 */
export function herramientasDeVenta(ctx: Ctx, e: Empresa, q: Quien | null, o: { ensayo: boolean; comprobante?: string }): CajaHerramientas {
  const a = ajustesVenta(e);
  const conVentas = moduloEncendido(e, "ventas") && a.objetivo !== "informar";
  const conFacturas = moduloEncendido(e, "facturacion");
  const pago = ajustesFacturacion(e).datos_pago.trim();
  const bot: Ctx = { ...ctx, usuario: USUARIO_BOT, canal: "agente" };
  const caja: CajaHerramientas = { defs: [], correr: async () => "", montos: new Set(), anexos: [], hechos: [], alMandar: [] };
  const anexar = (t: string) => { if (!caja.anexos.includes(t)) caja.anexos.push(t); };
  // Import dinámico: las acciones importan al motor del bot, y el motor a este archivo.
  const correrAccion = async (accion: string, args: unknown) => (await import("../acciones/ejecutar")).ejecutarAccion({ ...bot, ahora: Date.now(), leida: undefined }, accion, args);
  const enlace = async (tipo: "ven" | "fac", doc: string) => `${ctx.origen ?? ""}/doc/${ctx.empresa.slug}/${await firmarEnlace(ctx.env.OS_MASTER_KEY, ctx.empresa.slug, tipo, doc)}`;
  let hecha: string | null = null;

  const manejos: Record<string, (args: unknown) => Promise<string>> = {};
  const agregar = (def: DefHerramienta, f: (args: unknown) => Promise<string>) => { caja.defs.push(def); manejos[def.name] = f; };

  if (conVentas && a.cotizar) {
    agregar(
      {
        name: "cotizar",
        description: `Arma la cotización formal con los precios del catálogo y le deja el enlace al cliente. Úsela cuando ya sabe qué quiere y cuántos, y el cliente pide la cotización o dice que le interesa comprarlo. Devuelve el total. El enlace se agrega solo al final de su mensaje: no lo escriba usted.${a.negociacion.activa ? ` «descuento» es un porcentaje de 0 a ${a.negociacion.tope}, solo si se cumplen las condiciones del dueño.` : ""}`,
        input_schema: {
          type: "object",
          properties: {
            lineas: {
              type: "array",
              items: {
                type: "object",
                properties: { articulo: { type: "string", description: "El nombre tal como sale en <datos_vivos>." }, cantidad: { type: "number" }, ...(a.negociacion.activa ? { descuento: { type: "number", description: `Porcentaje, máximo ${a.negociacion.tope}.` } } : {}) },
                required: ["articulo"],
              },
            },
          },
          required: ["lineas"],
        },
      },
      async (args) => {
        const p = COTIZAR.safeParse(args);
        if (!p.success) return "ERROR: faltan los artículos o las cantidades.";
        const cat = await todos<ArticuloCat>(ctx.db, `SELECT id, nombre, tipo, precio, descripcion, lleva_inventario FROM articulos WHERE activo = 1 AND ${sqlDelModo(e.modo)}`);
        const lineas: { articulo_id: string; cantidad: number; descuento: number }[] = [];
        for (const l of p.data.lineas) {
          const x = buscarArticulo(cat, l.articulo);
          if (Array.isArray(x)) return `ERROR: «${l.articulo}» no es un artículo del catálogo.${x.length ? ` ¿Cuál de estos?: ${x.join("; ")}. Pregúntele al cliente.` : ""}`;
          if (!x.precio || /\bprecio (es )?desde\b/i.test(x.descripcion ?? "")) return `ERROR: «${x.nombre}» se cotiza a la medida: eso lo hace una persona. Pase la conversación.`;
          const descuento = l.descuento ?? 0;
          if (descuento > 0 && !a.negociacion.activa) return "ERROR: no hay descuentos autorizados. Cotice al precio del catálogo y no mencione rebajas.";
          if (descuento > a.negociacion.tope) return `ERROR: el descuento máximo autorizado es ${a.negociacion.tope} %.`;
          const cantidad = l.cantidad ?? 1;
          if (x.tipo === "producto" && x.lleva_inventario && moduloEncendido(e, "inventario")) {
            const hay = (await uno<{ n: number }>(ctx.db, "SELECT COALESCE(SUM(m.cantidad), 0) AS n FROM inventario_movimientos m JOIN bodegas b ON b.id = m.bodega_id WHERE m.articulo_id = ? AND b.principal = 1", x.id))?.n ?? 0;
            if (hay < cantidad * 1000) return `ERROR: no hay suficiente de «${x.nombre}» para esa cantidad. Dígaselo sin decir cuántos quedan y ofrezca que una persona le avise.`;
          }
          lineas.push({ articulo_id: x.id, cantidad, descuento });
        }
        if (o.ensayo || !q) {
          const t = totalesDe(await resolverLineas(ctx.db, "ensayo", lineas.map((l) => ({ articulo_id: l.articulo_id, cantidad: l.cantidad * 1000, descuento: Math.round(l.descuento * 100) }))));
          for (const n of [t.total, t.subtotal, t.subtotal - t.descuento, t.itbms, t.descuento]) if (n) caja.montos.add(n);
          caja.hechos.push(`Armaría una cotización por ${formatoDinero(t.total)}.`);
          anexar("[Aquí va el enlace de la cotización]");
          return `Cotización lista por ${formatoDinero(t.total)} en total. El enlace se agrega solo.`;
        }
        // Si ya le cotizó y no la ha aceptado, se cambia esa: no se le llena el chat de cotizaciones.
        const previa = hecha ? { id: hecha } : await uno<{ id: string }>(ctx.db, "SELECT id FROM ventas WHERE contacto_id = ? AND estado IN ('cotizacion', 'enviada') AND origen = 'bot' AND creada_en > ? ORDER BY creada_en DESC LIMIT 1", q.contacto_id, ctx.ahora - 7 * 86_400_000);
        const r = previa ? await correrAccion("ventas.actualizar", { id: previa.id, lineas }) : await correrAccion("ventas.crear", { contacto_id: q.contacto_id, lineas });
        if (!r.ok || "porConfirmar" in r) return `ERROR: ${r.ok ? "quedó por confirmar" : r.mensaje} Pase la conversación a una persona.`;
        const v = r.datos as { id: string; numero: string; total: number; subtotal: number; descuento: number; itbms: number };
        hecha = v.id;
        await ctx.db.prepare("UPDATE ventas SET origen = 'bot' WHERE id = ?").bind(v.id).run();
        await adelantarOportunidad(bot, q, "propuesta", { titulo: `Cotización ${v.numero}`, valor: v.total, venta_id: v.id });
        for (const n of [v.total, v.subtotal, v.subtotal - v.descuento, v.itbms, v.descuento]) if (n) caja.montos.add(n);
        caja.hechos.push(`${previa ? "Cambió" : "Armó"} la cotización ${v.numero} por ${formatoDinero(v.total)}.`);
        const texto = `Cotización ${v.numero}: ${await enlace("ven", v.id)}`;
        anexar(texto);
        caja.alMandar.push(ctx.db.prepare("UPDATE ventas SET estado = 'enviada', actualizada_en = ? WHERE id = ? AND estado = 'cotizacion'").bind(ctx.ahora, v.id));
        return `Cotización ${v.numero} lista por ${formatoDinero(v.total)} en total${v.itbms ? ` (incluye ${formatoDinero(v.itbms)} de impuesto)` : ""}. El enlace se agrega solo al final de su mensaje.`;
      },
    );
    agregar(
      { name: "aceptar_cotizacion", description: "El cliente dijo claramente que SÍ acepta su cotización abierta. La deja lista para que una persona emita la factura.", input_schema: { type: "object", properties: {} } },
      async () => {
        if (o.ensayo || !q) { caja.hechos.push("Marcaría la cotización como aceptada y pediría la factura."); return "Aceptada. Una persona emite la factura y se la manda."; }
        const v = await ultimaVenta(ctx.db, q.contacto_id);
        if (!v) return "ERROR: el cliente no tiene una cotización abierta. Cotice primero.";
        const ya = await uno(ctx.db, "SELECT id FROM acciones_por_confirmar WHERE accion = 'bot.cerrar_venta' AND estado = 'pendiente' AND json_extract(argumentos, '$.venta_id') = ?", v.id);
        if (!ya) {
          if (conFacturas) {
            const r = await correrAccion("bot.cerrar_venta", { venta_id: v.id, conversacion_id: q.conversacion_id });
            if (!r.ok) return `ERROR: ${r.mensaje} Pase la conversación a una persona.`;
          } else {
            await sentenciaAviso(bot, { para: ["vendedor", "gerencia", "administrador"], tipo: "conversacion", texto: `Aceptaron la cotización ${v.numero} por ${formatoDinero(v.total)}.`, enlace: `/ventas/${v.id}`, entidad: "venta", entidadId: v.id }).run();
          }
          await adelantarOportunidad(bot, q, "negociacion", { venta_id: v.id });
          caja.hechos.push(`El cliente aceptó la cotización ${v.numero}.`);
        }
        caja.montos.add(v.total);
        return `Aceptada la ${v.numero} por ${formatoDinero(v.total)}. Una persona emite la factura y se la manda por aquí.${pago && a.datos_pago ? " Ahora dele los datos de pago con datos_de_pago." : ""} No diga que ya está facturada.`;
      },
    );
  }

  if (a.documentos && (conFacturas || moduloEncendido(e, "ventas"))) {
    agregar(
      { name: "enviar_documento", description: "Le deja al cliente el enlace de SU última cotización o de SU factura (la que debe o la más reciente). El enlace se agrega solo al final.", input_schema: { type: "object", properties: { cual: { type: "string", enum: ["cotizacion", "factura"] } }, required: ["cual"] } },
      async (args) => {
        const p = DOCUMENTO.safeParse(args);
        if (!p.success) return "ERROR: diga cotizacion o factura.";
        if (o.ensayo || !q) { caja.hechos.push(`Mandaría la ${p.data.cual === "factura" ? "factura" : "cotización"} del cliente.`); anexar("[Aquí va el enlace del documento]"); return "Listo, el enlace se agrega solo."; }
        if (p.data.cual === "cotizacion") {
          const v = await ultimaVenta(ctx.db, q.contacto_id);
          if (!v) return "ERROR: no tiene una cotización abierta.";
          caja.montos.add(v.total);
          anexar(`Cotización ${v.numero}: ${await enlace("ven", v.id)}`);
          caja.alMandar.push(ctx.db.prepare("UPDATE ventas SET estado = 'enviada', actualizada_en = ? WHERE id = ? AND estado = 'cotizacion'").bind(ctx.ahora, v.id));
          caja.hechos.push(`Mandó la cotización ${v.numero}.`);
          return `Cotización ${v.numero} por ${formatoDinero(v.total)}. El enlace se agrega solo.`;
        }
        const f = conFacturas ? (await facturasVivas(ctx.db, q.contacto_id))[0] : undefined;
        if (!f) return "ERROR: no tiene facturas emitidas.";
        caja.montos.add(f.total).add(f.saldo);
        anexar(`Factura ${f.numero}: ${await enlace("fac", f.id)}`);
        caja.hechos.push(`Mandó la factura ${f.numero}.`);
        return `Factura ${f.numero} por ${formatoDinero(f.total)}${f.saldo > 0 ? `, saldo ${formatoDinero(f.saldo)}` : ", ya está pagada"}. El enlace se agrega solo.`;
      },
    );
  }

  if (a.datos_pago && conFacturas && pago) {
    agregar(
      { name: "datos_de_pago", description: "Le da al cliente cómo pagar (cuenta, Yappy…). Los datos se agregan solos al final de su mensaje: no los escriba usted. Pídale que mande el comprobante por aquí.", input_schema: { type: "object", properties: {} } },
      async () => { anexar(pago); caja.hechos.push("Dio los datos de pago."); return "Los datos de pago se agregan solos al final de su mensaje. Pida el comprobante."; },
    );
  }

  if (a.guardar_datos) {
    agregar(
      {
        name: "guardar_datos",
        description: "Guarda en la ficha del cliente lo que él mismo dijo: su nombre, correo, dirección, RUC, o en «nota» lo que contó de su necesidad (respuestas a sus preguntas). Úsela en cuanto lo diga, sin anunciarlo.",
        input_schema: { type: "object", properties: { nombre: { type: "string" }, correo: { type: "string" }, direccion: { type: "string" }, ruc: { type: "string" }, nota: { type: "string", description: "En una o dos frases, qué necesita, para cuándo, su presupuesto…" } } },
      },
      async (args) => {
        const p = DATOS.safeParse(args);
        if (!p.success) return "ERROR: algún dato no tiene el formato correcto (revise el correo). Pídalo otra vez.";
        const d = p.data;
        if (o.ensayo || !q) { caja.hechos.push(`Guardaría: ${Object.keys(d).join(", ")}.`); return "Guardado."; }
        const c = await uno<{ nombre_confirmado: number; correo: string | null; direccion: string | null; ruc: string | null }>(ctx.db, "SELECT nombre_confirmado, correo, direccion, ruc FROM contactos WHERE id = ?", q.contacto_id);
        if (!c) return "ERROR: no encontré la ficha del cliente.";
        // Solo llena lo vacío: lo que ya puso una persona no lo cambia un chat.
        const cambios: Record<string, unknown> = {
          ...(d.nombre && !c.nombre_confirmado ? { nombre: d.nombre, nombre_confirmado: true } : {}),
          ...(d.correo && !c.correo ? { correo: d.correo } : {}),
          ...(d.direccion && !c.direccion ? { direccion: d.direccion } : {}),
          ...(d.ruc && !c.ruc ? { ruc: d.ruc } : {}),
        };
        const sobra = [d.correo && c.correo && c.correo !== d.correo ? `correo ${d.correo}` : "", d.direccion && c.direccion && c.direccion !== d.direccion ? `dirección ${d.direccion}` : ""].filter(Boolean);
        if (Object.keys(cambios).length) {
          const r = await correrAccion("contactos.actualizar", { id: q.contacto_id, ...cambios });
          if (!r.ok) return `ERROR: ${r.mensaje}`;
        }
        const nota = [d.nota, sobra.length ? `Dijo otros datos (no se cambiaron): ${sobra.join(", ")}` : ""].filter(Boolean).join(" · ");
        if (nota) {
          await correrAccion("notas.agregar", { entidad: "contacto", entidad_id: q.contacto_id, texto: `Por chat: ${nota}` });
          await adelantarOportunidad(bot, q, "calificada", d.nota ? { titulo: d.nota.slice(0, 80) } : {});
        }
        caja.hechos.push("Guardó datos del cliente.");
        return "Guardado. No hace falta que se lo anuncie.";
      },
    );
  }

  if (o.comprobante !== undefined && conFacturas) {
    agregar(
      {
        name: "registrar_comprobante",
        description: "La foto o el PDF de este mensaje es un comprobante de pago (transferencia, Yappy, depósito): registra lo que se lee en él para que una persona lo confirme. Nunca confirma el pago.",
        input_schema: { type: "object", properties: { monto: { type: "number", description: "En dólares, tal como se lee." }, metodo: { type: "string", enum: [...METODOS_BOT] }, referencia: { type: "string", description: "Número de confirmación." }, fecha: { type: "string", description: "AAAA-MM-DD, si se lee." } }, required: ["monto"] },
      },
      async (args) => {
        const p = COMPROBANTE.safeParse(args);
        if (!p.success) return "ERROR: no se lee el monto. Dígale que una persona lo revisa y pase la conversación.";
        const cent = Math.round(p.data.monto * 100);
        caja.montos.add(cent);
        if (o.ensayo || !q) { caja.hechos.push(`Dejaría un cobro de ${formatoDinero(cent)} por confirmar.`); return "Queda por confirmar por una persona."; }
        const conSaldo = (await facturasVivas(ctx.db, q.contacto_id)).filter((f) => f.saldo > 0);
        const f = conSaldo.find((x) => x.saldo === cent) ?? (conSaldo.length === 1 && conSaldo[0]!.saldo >= cent ? conSaldo[0] : undefined);
        const metodo = METODOS_BOT.includes(p.data.metodo as (typeof METODOS_BOT)[number]) ? p.data.metodo : "transferencia";
        if (f) {
          const r = await correrAccion("cobros.registrar", { factura_id: f.id, monto: cent / 100, metodo, ...(p.data.referencia ? { referencia: p.data.referencia } : {}), ...(p.data.fecha ? { fecha: p.data.fecha } : {}), ...(o.comprobante ? { archivo_id: o.comprobante } : {}), solo_proponer: true });
          if (r.ok) {
            caja.hechos.push(`Dejó un cobro de ${formatoDinero(cent)} por confirmar en la factura ${f.numero}.`);
            return `Anotado para la factura ${f.numero}. Diga: «Recibimos su comprobante; una persona lo revisa y le avisa». No diga que el pago está confirmado.`;
          }
        }
        await sentenciaAviso(bot, { para: ["caja", "gerencia", "administrador"], tipo: "conversacion", texto: `Mandaron por chat un comprobante de ${formatoDinero(cent)} y no hay una factura clara para él. Revíselo en el chat.`, enlace: `/conversaciones/${q.conversacion_id}`, entidad: "conversacion", entidadId: q.conversacion_id }).run();
        caja.hechos.push(`Avisó de un comprobante de ${formatoDinero(cent)} sin factura.`);
        return "Una persona ya fue avisada. Diga: «Recibimos su comprobante; una persona lo revisa y le avisa». No diga que el pago está confirmado.";
      },
    );
  }

  caja.correr = async (nombre, args) => {
    const f = manejos[nombre];
    if (!f) return `ERROR: no existe la herramienta «${nombre}».`;
    try {
      return await f(args);
    } catch (err) {
      console.error(`bot: la herramienta ${nombre} falló`, err);
      return "ERROR: algo falló al hacerlo. Dígale al cliente que una persona le ayuda y pase la conversación.";
    }
  };
  return caja;
}

/** Cómo vende: lo que va en las instrucciones del bot. `tiene` son las herramientas que hay. */
export function instruccionesDeVenta(a: AjustesVenta, tiene: Set<string>, marca: string): string[] {
  const pasar = [
    "no sabe la respuesta",
    "pide hablar con alguien",
    ...(tiene.has("datos_de_pago") ? [] : ["pregunta cómo pagar"]),
    ...(tiene.has("cotizar") ? [] : ["confirma la compra"]),
  ];
  return [
    a.nombre ? `Se llama ${a.nombre}. Si le preguntan si es una persona, diga la verdad: es el asistente virtual.` : "Si le preguntan si es una persona, diga la verdad: es el asistente virtual.",
    a.personalidad ? `Su forma de ser: ${a.personalidad}` : "",
    a.objetivo === "informar"
      ? "Su meta: resolver las dudas y, cuando haya interés, pasar el cliente a una persona."
      : a.objetivo === "cotizar"
        ? "Su meta: entender qué necesita, recomendarle lo que de verdad le sirve y llegar a una cotización. Avance un paso por mensaje, sin presionar."
        : "Su meta: cerrar la venta con honestidad. Entienda qué necesita, recomiende lo que de verdad le sirve, cotice, resuelva la duda que lo frena y, si acepta, explíquele cómo pagar. Avance un paso por mensaje, sin presionar.",
    a.preguntas.length ? `Antes de recomendar o cotizar, averigüe esto (una pregunta por mensaje, natural, y sin repetir lo que ya dijo):\n- ${a.preguntas.join("\n- ")}` : "",
    a.negociacion.activa
      ? `Rebajas: el dueño autoriza hasta ${a.negociacion.tope} % y solo así: ${a.negociacion.condiciones || "si el cliente la pide"}. No la ofrezca antes de que haga falta, empiece por menos del máximo, y nunca pase de ahí. Una rebaja solo vale dentro de la cotización (herramienta cotizar).`
      : "Si piden rebaja o precio especial, diga con amabilidad el precio del catálogo y lo que recibe por él. No ofrezca descuentos, no los insinúe y no diga que va a consultarlo.",
    a.horario.activo ? `Horario de atención de las personas del equipo: ${horarioEnPalabras(a.horario)}. Usted contesta a toda hora.` : "",
    `Pase a una persona solo si el cliente ${pasar.join(", o si ")}, o si una herramienta falla. Para pasarlo, empiece su respuesta con ${marca} y después escriba el mensaje para el cliente diciendo que una persona del equipo le escribe en breve. ${marca} va solo al principio, nunca dentro del texto.`,
  ].filter(Boolean);
}
