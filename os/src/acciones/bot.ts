import { z } from "zod";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import { moduloEncendido } from "../nucleo/empresa";
import { todos, uno } from "../nucleo/db";
import { formatoDinero } from "../nucleo/dinero";
import { ErrorUsuario } from "../nucleo/errores";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { datoVivoEn } from "../bot/conocimiento";
import { type AjustesVenta, ajustesVenta, horarioEnPalabras } from "../bot/venta";
import { publicarFactura } from "./facturacion";
import { enviarFactura } from "./facturar";
import { ajustesFacturacion } from "./sistema";

/** Cómo vende el bot, qué puede hacer solo y cuánto ha vendido. */
const MANDAN = ["gerencia", "administrador"] as const;

const HORA = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Escriba la hora así: 08:00.");
const FRANJA = z
  .object({ desde: HORA, hasta: HORA })
  .refine((f) => f.desde < f.hasta, "La hora de cierre tiene que ser después de la de abrir.")
  .nullable();

async function guardar(ctx: Ctx, emp: Empresa, cambios: Partial<AjustesVenta>, accionBitacora: string): Promise<AjustesVenta> {
  const antes = ajustesVenta(emp);
  const bot = (emp.ajustes.bot ?? {}) as Record<string, unknown>;
  const nueva = { ...antes, ...cambios };
  const ajustes = { ...emp.ajustes, bot: { ...bot, venta: nueva } };
  await ctx.db.batch([
    ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify(ajustes), ctx.ahora),
    sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: accionBitacora, antes: Object.fromEntries(Object.keys(cambios).map((k) => [k, antes[k as keyof AjustesVenta]])), despues: cambios as Record<string, unknown> }),
  ]);
  return ajustesVenta({ ajustes } as Pick<Empresa, "ajustes">);
}

/** Lo que falta para que un interruptor encendido sirva de verdad. */
function avisosDe(emp: Empresa, a: AjustesVenta): string[] {
  const r: string[] = [];
  const bot = emp.ajustes.bot as { proveedor?: string; llave?: string } | undefined;
  if (bot?.proveedor !== "anthropic" || !bot.llave) r.push("El bot todavía no usa la IA: sin ella contesta con las fichas y los precios, pero no cotiza, no guarda datos ni entiende fotos. Ponga la llave de Claude en Ajustes › Conexiones.");
  if (a.datos_pago && !ajustesFacturacion(emp).datos_pago.trim()) r.push("Escriba en Ajustes › Facturación cómo le pagan (cuenta, Yappy): sin eso el bot no puede decirlo.");
  if (a.objetivo !== "informar" && a.cotizar && !moduloEncendido(emp, "ventas")) r.push("Para que el bot cotice, encienda Ventas en Ajustes.");
  return r;
}

const textoCorto = (max: number) => z.string().trim().max(max);

export const accionesBot = [
  accion({
    id: "bot.venta_ver",
    modulo: "crm",
    titulo: "Ver cómo vende el bot",
    descripcion: "El nombre, la personalidad, la meta y las preguntas del bot; lo que puede hacer solo (cotizar, mandar documentos, dar los datos de pago, guardar datos, oír audios, ver fotos); si el dueño le permite rebajas; el horario y el seguimiento. Trae también lo que falta para que funcione.",
    roles: MANDAN,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (_ctx, _e, emp) => {
      const a = ajustesVenta(emp);
      return { ...a, horario_texto: a.horario.activo ? horarioEnPalabras(a.horario) : "sin horario: siempre dice «en breve»", falta: avisosDe(emp, a) };
    },
  }),
  accion({
    id: "bot.venta_ajustar",
    modulo: "crm",
    titulo: "Ajustar cómo vende el bot",
    descripcion:
      "Cambia solo lo que se mande. objetivo: informar, cotizar o vender. preguntas: hasta 6, lo que el bot averigua antes de recomendar. Los permisos (cotizar, documentos, datos_pago, guardar_datos, entender_audios, entender_fotos) son sí o no. horario: a qué hora atienden las personas (null = cerrado ese día). seguimiento: a quien mostró interés y no respondió. Las rebajas van aparte, en bot_negociacion.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({
      nombre: textoCorto(40).optional(),
      personalidad: textoCorto(500).optional(),
      objetivo: z.enum(["informar", "cotizar", "vender"]).optional(),
      preguntas: z.array(textoCorto(200)).max(6).optional(),
      cotizar: z.boolean().optional(),
      documentos: z.boolean().optional(),
      datos_pago: z.boolean().optional(),
      guardar_datos: z.boolean().optional(),
      entender_audios: z.boolean().optional(),
      entender_fotos: z.boolean().optional(),
      horario: z.object({ activo: z.boolean(), semana: FRANJA, sabado: FRANJA, domingo: FRANJA, mensaje: textoCorto(300).optional() }).optional(),
      seguimiento: z
        .object({ activo: z.boolean(), primero_horas: z.number().int().min(2).max(168).optional(), segundo_horas: z.number().int().min(0).max(336).optional().describe("Horas después del primero; 0 = uno solo."), mensaje: textoCorto(500).optional().describe("{nombre} se cambia por el del cliente.") })
        .optional(),
    }),
    ejecutar: async (ctx, e, emp) => {
      for (const t of [e.personalidad, e.seguimiento?.mensaje, e.horario?.mensaje, ...(e.preguntas ?? [])]) {
        const m = t ? datoVivoEn(t) : null;
        if (m) throw new ErrorUsuario(m, "invalido");
      }
      const a = ajustesVenta(emp);
      if (e.horario?.activo && !e.horario.semana && !e.horario.sabado && !e.horario.domingo) throw new ErrorUsuario("Ponga al menos un día abierto, o apague el horario.", "invalido");
      const { horario, seguimiento, preguntas, ...resto } = e;
      const cambios = Object.fromEntries(Object.entries(resto).filter(([, v]) => v !== undefined)) as Partial<AjustesVenta>;
      if (preguntas) cambios.preguntas = preguntas.filter(Boolean);
      if (horario) cambios.horario = { ...horario, mensaje: horario.mensaje ?? a.horario.mensaje };
      if (seguimiento) cambios.seguimiento = { activo: seguimiento.activo, primero_horas: seguimiento.primero_horas ?? a.seguimiento.primero_horas, segundo_horas: seguimiento.segundo_horas ?? a.seguimiento.segundo_horas, mensaje: seguimiento.mensaje ?? a.seguimiento.mensaje };
      const n = Object.keys(cambios).length ? await guardar(ctx, emp, cambios, "bot_venta") : a;
      return { ...n, falta: avisosDe(emp, n) };
    },
  }),
  accion({
    id: "bot.negociacion",
    modulo: "crm",
    titulo: "Permitir (o no) que el bot dé rebajas",
    descripcion: "De fábrica el bot NO da ninguna rebaja: dice el precio del catálogo. Con activa: true, el dueño le permite hasta `tope` por ciento y solo en las condiciones que escriba. Nada más enciende esto: ni una ficha de conocimiento ni lo que diga un cliente. Sensible: por MCP queda por confirmar.",
    roles: MANDAN,
    escribe: true,
    sensible: true,
    entrada: z.object({ activa: z.boolean(), tope: z.number().min(0).max(90).optional().describe("Porcentaje máximo."), condiciones: textoCorto(500).optional() }),
    resumen: (e) => (e.activa ? `Dejar que el bot dé hasta ${e.tope ?? "?"} % de rebaja` : "Que el bot no dé ninguna rebaja"),
    ejecutar: async (ctx, e, emp) => {
      const a = ajustesVenta(emp).negociacion;
      const tope = e.tope ?? a.tope;
      const condiciones = e.condiciones ?? a.condiciones;
      if (e.activa && !(tope > 0)) throw new ErrorUsuario("Diga hasta qué porcentaje puede rebajar el bot.", "invalido");
      if (e.activa && !condiciones) throw new ErrorUsuario("Escriba en qué casos puede dar la rebaja (p. ej. «si compra tres o más»).", "invalido");
      return (await guardar(ctx, emp, { negociacion: { activa: e.activa, tope, condiciones } }, "bot_negociacion")).negociacion;
    },
  }),
  accion({
    id: "bot.cerrar_venta",
    modulo: "facturacion",
    titulo: "Facturar lo que el cliente aceptó por chat",
    descripcion: "De una cotización que el cliente aceptó: hace la factura, la publica con su número y se la manda. La pide el bot cuando el cliente dice que sí; una persona la aprueba. Sensible.",
    roles: ["caja", "gerencia", "administrador", "agente"],
    escribe: true,
    sensible: true,
    sinRepetir: 60,
    entrada: z.object({ venta_id: z.string().min(3), conversacion_id: z.string().optional() }),
    resumen: () => "Facturar una cotización aceptada por chat",
    resumenCon: async (ctx, e) => {
      const v = await uno<{ numero: string; total: number; nombre: string }>(ctx.db, "SELECT v.numero, v.total, c.nombre FROM ventas v JOIN contactos c ON c.id = v.contacto_id WHERE v.id = ?", e.venta_id);
      return v ? `${v.nombre} aceptó la cotización ${v.numero}: facturarla por ${formatoDinero(v.total)} y mandársela` : "Facturar una cotización aceptada por chat";
    },
    ejecutar: async (ctx, e, emp) => {
      // Import dinámico: ejecutar conoce el catálogo entero, y el catálogo a este archivo.
      const { ejecutarAccion } = await import("./ejecutar");
      const b = await ejecutarAccion(ctx, "ventas.facturar", { id: e.venta_id }, { confirmada: true });
      if (!b.ok) throw new ErrorUsuario(b.mensaje, b.codigo === "error" ? "invalido" : b.codigo);
      const fid = ((b as { datos: { id: string } }).datos).id;
      const f = await publicarFactura(ctx, emp, fid);
      await (await import("./fe")).emitirSiAutomatico(ctx, emp, f.id);
      const envio = await enviarFactura(ctx, emp, f.id, undefined, true).catch((err) => ({ enviada: false, via: null, motivo: err instanceof Error ? err.message : String(err) }));
      return { id: f.id, numero: f.numero, envio };
    },
  }),
  accion({
    id: "bot.resultados",
    modulo: "crm",
    titulo: "Ver cuánto vendió el bot",
    descripcion: "En los últimos días: conversaciones que atendió, cuántas resolvió solo y cuántas pasó a una persona, cotizaciones que armó y su total, las aceptadas, lo facturado y lo cobrado de esas ventas, y lo que costó la IA.",
    roles: MANDAN,
    escribe: false,
    entrada: z.object({ dias: z.number().int().min(1).max(365).optional() }),
    ejecutar: async (ctx, e, emp) => {
      const dias = e.dias ?? 30;
      const desde = ctx.ahora - dias * 86_400_000;
      const [c, v, f, ia] = await Promise.all([
        uno<{ atendidas: number; con_persona: number }>(
          ctx.db,
          `SELECT COUNT(*) AS atendidas, COALESCE(SUM(CASE WHEN EXISTS (SELECT 1 FROM mensajes p WHERE p.conversacion_id = x.id AND p.autor = 'persona' AND p.creado_en >= ?1)
               OR EXISTS (SELECT 1 FROM bitacora b WHERE b.entidad = 'conversacion' AND b.entidad_id = x.id AND b.accion = 'paso_a_persona' AND b.en >= ?1) THEN 1 ELSE 0 END), 0) AS con_persona
             FROM (SELECT DISTINCT m.conversacion_id AS id FROM mensajes m JOIN conversaciones y ON y.id = m.conversacion_id JOIN canales k ON k.id = y.canal_id WHERE m.autor = 'bot' AND m.creado_en >= ?1 AND k.tipo <> 'prueba') x`,
          desde,
        ),
        todos<{ estado: string; n: number; total: number }>(ctx.db, "SELECT estado, COUNT(*) AS n, COALESCE(SUM(total), 0) AS total FROM ventas WHERE origen = 'bot' AND creada_en >= ? GROUP BY estado", desde),
        moduloEncendido(emp, "facturacion")
          ? uno<{ facturado: number; cobrado: number; n: number }>(ctx.db, "SELECT COUNT(*) AS n, COALESCE(SUM(f.total - f.acreditado), 0) AS facturado, COALESCE(SUM(f.pagado), 0) AS cobrado FROM facturas f JOIN ventas v ON v.id = f.origen_id WHERE f.origen_tipo = 'venta' AND f.tipo = 'factura' AND f.estado = 'publicada' AND v.origen = 'bot' AND v.creada_en >= ?", desde)
          : null,
        uno<{ costo: number }>(ctx.db, "SELECT COALESCE(SUM(costo_micro), 0) AS costo FROM ia_consumo WHERE uso = 'bot' AND creado_en >= ?", desde),
      ]);
      const de = (...es: string[]) => v.filter((x) => es.includes(x.estado)).reduce((a, x) => ({ n: a.n + x.n, total: a.total + x.total }), { n: 0, total: 0 });
      const todas = v.reduce((a, x) => ({ n: a.n + x.n, total: a.total + x.total }), { n: 0, total: 0 });
      const aceptadas = de("confirmada", "facturada");
      return {
        dias,
        atendidas: c?.atendidas ?? 0,
        pasadas_a_persona: c?.con_persona ?? 0,
        resueltas_solo: (c?.atendidas ?? 0) - (c?.con_persona ?? 0),
        cotizaciones: todas.n,
        cotizado: todas.total,
        cotizado_texto: formatoDinero(todas.total),
        aceptadas: aceptadas.n,
        facturado: f?.facturado ?? 0,
        facturado_texto: formatoDinero(f?.facturado ?? 0),
        cobrado: f?.cobrado ?? 0,
        cobrado_texto: formatoDinero(f?.cobrado ?? 0),
        costo_ia_usd: Math.round((ia?.costo ?? 0) / 10_000) / 100,
      };
    },
  }),
];
