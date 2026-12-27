import { z } from "zod";
import { accion } from "./registro";
import { ADMIN, MANDAN, TODOS } from "../nucleo/roles";
import { id as nuevoId, todos, uno } from "../nucleo/db";
import { sentenciaAtender } from "../nucleo/avisos";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { ErrorUsuario } from "../nucleo/errores";
import { ID_SOPORTE, planDe } from "../nucleo/plan";
import { cerrarTodas } from "../seguridad/sesiones";
import { entradasDe, iaDelMes, type Novedad } from "../plataforma/agencia";
import { personasActivas } from "./administracion";

/**
 * Lo que el negocio decide y ve de quien le alquila el sistema: si Soporte
 * puede entrar (y hasta cuándo), qué hizo adentro, lo que su plan incluye y
 * las novedades. Soporte nunca entra sin este permiso, y todo queda anotado.
 */
const HORA = 3_600_000;

export const accionesEntradaSoporte = [
  accion({
    id: "soporte.entradas",
    modulo: "ajustes",
    titulo: "Ver los permisos de entrada de Soporte",
    descripcion: "Cada vez que Soporte (quien le alquila el sistema) pidió entrar a ayudar: el motivo, si se permitió, hasta cuándo, cuántas veces entró y cuándo terminó. Lo que hizo adentro está en la bitácora a nombre de «Soporte».",
    roles: MANDAN,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) => ({ entradas: await entradasDe(ctx.db, ctx.ahora, 20) }),
  }),
  accion({
    id: "soporte.permitir_entrada",
    modulo: "ajustes",
    titulo: "Permitir que Soporte entre a ayudar",
    descripcion: "Deja que Soporte entre al sistema por un rato (1, 4, 24 o 72 horas). Con id, responde a un pedido; sin id, da el permiso de una vez. Soporte no puede tocar usuarios, llaves ni la seguridad, y lo sensible que pida queda por confirmar. Se puede terminar antes con soporte.terminar_entrada. Sensible.",
    roles: ADMIN,
    escribe: true,
    sensible: true,
    entrada: z.object({ id: z.string().min(3).optional(), horas: z.union([z.literal(1), z.literal(4), z.literal(24), z.literal(72)]).describe("Por cuántas horas: 1, 4, 24 o 72.") }),
    resumen: (e) => `Permitir que Soporte entre por ${e.horas} ${e.horas === 1 ? "hora" : "horas"}`,
    ejecutar: async (ctx, e) => {
      if (ctx.empresa.plataforma) throw new ErrorUsuario("Esta es la empresa que da el soporte: no hay a quién dejar entrar.", "invalido");
      const vence = ctx.ahora + e.horas * HORA;
      let eid = e.id;
      if (eid) {
        const r = await ctx.db.prepare("UPDATE soporte_entradas SET estado = 'permitida', resuelta_por = ?, resuelta_en = ?, vence_en = ? WHERE id = ? AND estado = 'pedida'").bind(ctx.usuario.nombre, ctx.ahora, vence, eid).run();
        if (!r.meta.changes) throw new ErrorUsuario("Ese pedido ya se respondió.", "conflicto");
      } else {
        eid = nuevoId("sen");
        await ctx.db.prepare("INSERT INTO soporte_entradas (id, motivo, pedida_por, estado, pedida_en, resuelta_por, resuelta_en, vence_en) VALUES (?, ?, ?, 'permitida', ?, ?, ?, ?)")
          .bind(eid, "Permiso dado por el negocio.", "", ctx.ahora, ctx.usuario.nombre, ctx.ahora, vence).run();
      }
      await ctx.db.batch([
        sentenciaAtender(ctx, "soporte_entrada", eid),
        sentenciaBitacora(ctx, { entidad: "soporte_entrada", entidadId: eid, accion: "permitida", despues: { horas: e.horas, hasta: vence } }),
      ]);
      return { id: eid, estado: "permitida", vence_en: vence };
    },
  }),
  accion({
    id: "soporte.negar_entrada",
    modulo: "ajustes",
    titulo: "No dejar entrar a Soporte",
    descripcion: "Responde que no a un pedido de entrada de Soporte.",
    roles: ADMIN,
    escribe: true,
    entrada: z.object({ id: z.string().min(3) }),
    ejecutar: async (ctx, e) => {
      const r = await ctx.db.prepare("UPDATE soporte_entradas SET estado = 'negada', resuelta_por = ?, resuelta_en = ? WHERE id = ? AND estado = 'pedida'").bind(ctx.usuario.nombre, ctx.ahora, e.id).run();
      if (!r.meta.changes) throw new ErrorUsuario("Ese pedido ya se respondió.", "conflicto");
      await ctx.db.batch([sentenciaAtender(ctx, "soporte_entrada", e.id), sentenciaBitacora(ctx, { entidad: "soporte_entrada", entidadId: e.id, accion: "negada" })]);
      return { id: e.id, estado: "negada" };
    },
  }),
  accion({
    id: "soporte.terminar_entrada",
    modulo: "ajustes",
    titulo: "Sacar a Soporte ahora",
    descripcion: "Termina el permiso de entrada de Soporte y cierra su sesión al instante, aunque no haya vencido.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({}),
    ejecutar: async (ctx) => {
      const r = await ctx.db.prepare("UPDATE soporte_entradas SET estado = 'terminada', terminada_en = ?, pase_hash = NULL WHERE estado = 'permitida'").bind(ctx.ahora).run();
      await cerrarTodas(ctx.db, ID_SOPORTE);
      await sentenciaBitacora(ctx, { entidad: "soporte_entrada", entidadId: "todas", accion: "terminada", despues: { permisos: r.meta.changes } }).run();
      return { terminadas: r.meta.changes };
    },
  }),
  accion({
    id: "plan.ver",
    modulo: "ajustes",
    titulo: "Ver lo que incluye su plan",
    descripcion: "Lo que el plan del sistema incluye para este negocio: módulos, cuántas personas pueden entrar (y cuántas hay) y si trae la IA incluida, con lo usado y el tope del mes. Sin plan, no hay límites.",
    roles: MANDAN,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => {
      const p = planDe(emp);
      const personas = await personasActivas(ctx.db);
      if (!p) return { plan: null, personas };
      const usado = p.ia_incluida ? await iaDelMes(ctx.db, ctx.ahora) : 0;
      const propia = !!(emp.ajustes.bot as { llave?: string } | undefined)?.llave;
      return {
        plan: p.nombre,
        modulos: p.modulos ?? "todos",
        personas,
        personas_tope: p.usuarios,
        ia_incluida: p.ia_incluida,
        ...(p.ia_incluida ? { ia_usa_su_llave: propia, ia_usado_texto: `$${(usado / 1_000_000).toFixed(2)}`, ia_tope_texto: `$${((p.ia_tope ?? 0) / 100).toFixed(2)}`, ia_agotada: usado >= (p.ia_tope ?? 0) * 10_000 } : {}),
      };
    },
  }),
  accion({
    id: "novedades.listar",
    modulo: "inicio",
    titulo: "Ver las novedades del sistema",
    descripcion: "Lo nuevo del sistema, contado por quien lo alquila: mejoras, cambios y avisos.",
    roles: TODOS,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) => ({ novedades: await todos<Omit<Novedad, "por" | "negocios">>(ctx.db, "SELECT id, titulo, texto, enlace, publicada_en FROM novedades ORDER BY publicada_en DESC LIMIT 30") }),
  }),
];

/** ¿Hay un pedido de Soporte esperando respuesta? */
export const pedidoPendiente = (db: D1Database) => uno<{ id: string; motivo: string; pedida_por: string }>(db, "SELECT id, motivo, pedida_por FROM soporte_entradas WHERE estado = 'pedida' ORDER BY pedida_en DESC LIMIT 1");
