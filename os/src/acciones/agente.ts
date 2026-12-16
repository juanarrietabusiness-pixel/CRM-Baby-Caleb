import { z } from "zod";
import { accion } from "./registro";
import { todos, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { MANDAN, PERSONAS } from "../nucleo/roles";
import { conversar } from "../agente/motor";

export const accionesAgente = [
  accion({
    id: "agente.conversar",
    modulo: "agente",
    titulo: "Pedirle algo al agente",
    descripcion: "Le escribe al asistente interno, que trabaja con las herramientas que su rol permite. Lo sensible que haga queda por confirmar. Solo desde el panel (o el Telegram del equipo).",
    roles: PERSONAS,
    escribe: true,
    soloPanel: true,
    entrada: z.object({ texto: z.string().trim().min(1).max(4000), hilo_id: z.string().optional() }),
    ejecutar: async (ctx, e, emp) => conversar(ctx, emp, { texto: e.texto, ...(e.hilo_id ? { hilo_id: e.hilo_id } : {}), canal: "panel" }),
  }),
  accion({
    id: "agente.hilos",
    modulo: "agente",
    titulo: "Mis conversaciones con el agente",
    descripcion: "Las últimas conversaciones de la persona con el agente.",
    roles: PERSONAS,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) =>
      todos(ctx.db, "SELECT id, titulo, canal, creado_en, actualizado_en FROM agente_hilos WHERE usuario_id = ? ORDER BY actualizado_en DESC LIMIT 30", ctx.usuario.id),
  }),
  accion({
    id: "agente.ver_hilo",
    modulo: "agente",
    titulo: "Ver una conversación con el agente",
    descripcion: "Los mensajes de una conversación con el agente, con cada herramienta que usó y su resultado. Gerencia ve las de todos.",
    roles: PERSONAS,
    escribe: false,
    entrada: z.object({ id: z.string() }),
    ejecutar: async (ctx, e) => {
      const h = await uno<{ id: string; usuario_id: string; titulo: string }>(ctx.db, "SELECT id, usuario_id, titulo FROM agente_hilos WHERE id = ?", e.id);
      if (!h || (h.usuario_id !== ctx.usuario.id && !MANDAN.includes(ctx.usuario.rol))) throw new ErrorUsuario("No encontré esa conversación.", "no_encontrado");
      const mensajes = await todos(ctx.db, "SELECT autor, texto, herramienta, argumentos, resultado, creado_en FROM agente_mensajes WHERE hilo_id = ? ORDER BY creado_en", h.id);
      return { ...h, mensajes };
    },
  }),
  accion({
    id: "agente.registro",
    modulo: "agente",
    titulo: "Registro de lo que hizo el agente",
    descripcion: "Las últimas herramientas que corrió el agente, quién se lo pidió y cómo terminó (incluye lo que quedó por confirmar).",
    roles: MANDAN,
    escribe: false,
    entrada: z.object({ limite: z.coerce.number().int().min(1).max(200).optional() }),
    ejecutar: async (ctx, e) =>
      todos(
        ctx.db,
        `SELECT m.herramienta, m.argumentos, m.resultado, m.creado_en, h.id AS hilo_id, u.nombre AS persona
         FROM agente_mensajes m JOIN agente_hilos h ON h.id = m.hilo_id LEFT JOIN usuarios u ON u.id = h.usuario_id
         WHERE m.autor = 'herramienta' ORDER BY m.creado_en DESC LIMIT ?`,
        e.limite ?? 50,
      ),
  }),
  accion({
    id: "ia.consumo",
    modulo: "agente",
    titulo: "Ver el consumo de IA",
    descripcion: "Tokens y costo estimado de la IA (agente y bot) por mes y por modelo, con los precios de lista de Anthropic.",
    roles: MANDAN,
    escribe: false,
    entrada: z.object({ meses: z.coerce.number().int().min(1).max(24).optional() }),
    ejecutar: async (ctx, e) => {
      const desde = ctx.ahora - (e.meses ?? 6) * 31 * 86_400_000;
      const filas = await todos<{ mes: string; uso: string; modelo: string; llamadas: number; entrada: number; salida: number; costo_micro: number }>(
        ctx.db,
        `SELECT strftime('%Y-%m', creado_en / 1000 - 18000, 'unixepoch') AS mes, uso, modelo, COUNT(*) AS llamadas,
                SUM(tokens_entrada) AS entrada, SUM(tokens_salida) AS salida, SUM(costo_micro) AS costo_micro
         FROM ia_consumo WHERE creado_en >= ? GROUP BY mes, uso, modelo ORDER BY mes DESC, costo_micro DESC`,
        desde,
      );
      return { filas, total_micro: filas.reduce((s, f) => s + f.costo_micro, 0) };
    },
  }),
];
