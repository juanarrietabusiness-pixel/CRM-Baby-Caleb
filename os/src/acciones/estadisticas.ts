import { z } from "zod";
import { accion } from "./registro";
import { hoyPanama, todos, uno } from "../nucleo/db";
import { nombreCategoria } from "./gastos";

const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/**
 * Las cifras del negocio de un año. Ventas sin ITBMS (lo que es del negocio);
 * la utilidad sale de la contabilidad, para que diga lo mismo que el estado
 * de resultados.
 */
export async function resumenEstadisticas(db: D1Database, anio: string, hoy: string) {
  const desde = `${anio}-01-01`;
  const hasta = `${anio}-12-31`;
  const porMes = <T extends { mes: string }>(filas: T[], campo: keyof T) => {
    const m = new Map(filas.map((f) => [f.mes, Number(f[campo]) || 0]));
    return MESES.map((_, i) => m.get(`${anio}-${String(i + 1).padStart(2, "0")}`) ?? 0);
  };
  const [ventas, cobros, gastos, resultado, clientes, articulos, categorias, envejecimiento, dias, crm, conv] = await Promise.all([
    todos<{ mes: string; base: number; n: number }>(
      db,
      `SELECT substr(f.fecha, 1, 7) AS mes, SUM(CASE WHEN f.tipo = 'factura' THEN f.total - f.itbms ELSE -(f.total - f.itbms) END) AS base,
              COUNT(*) FILTER (WHERE f.tipo = 'factura') AS n
       FROM facturas f WHERE f.estado = 'publicada' AND f.fecha >= ? AND f.fecha <= ? GROUP BY mes`,
      desde, hasta,
    ),
    todos<{ mes: string; monto: number }>(db, "SELECT substr(fecha, 1, 7) AS mes, SUM(monto) AS monto FROM cobros WHERE estado = 'validado' AND fecha >= ? AND fecha <= ? GROUP BY mes", desde, hasta),
    todos<{ mes: string; monto: number }>(db, "SELECT substr(fecha, 1, 7) AS mes, SUM(subtotal) AS monto FROM gastos WHERE estado <> 'anulado' AND fecha >= ? AND fecha <= ? GROUP BY mes", desde, hasta),
    todos<{ mes: string; utilidad: number }>(
      db,
      `SELECT substr(l.fecha, 1, 7) AS mes,
              SUM(CASE WHEN c.tipo = 'ingreso' THEN l.haber - l.debe WHEN c.tipo IN ('costo', 'gasto') THEN l.haber - l.debe ELSE 0 END) AS utilidad
       FROM asiento_lineas l JOIN cuentas c ON c.codigo = l.cuenta
       WHERE l.fecha >= ? AND l.fecha <= ? GROUP BY mes`,
      desde, hasta,
    ),
    todos<{ contacto_id: string; nombre: string; base: number; facturas: number }>(
      db,
      `SELECT f.contacto_id, c.nombre, SUM(CASE WHEN f.tipo = 'factura' THEN f.total - f.itbms ELSE -(f.total - f.itbms) END) AS base, COUNT(*) FILTER (WHERE f.tipo = 'factura') AS facturas
       FROM facturas f JOIN contactos c ON c.id = f.contacto_id
       WHERE f.estado = 'publicada' AND f.fecha >= ? AND f.fecha <= ? GROUP BY f.contacto_id ORDER BY base DESC LIMIT 10`,
      desde, hasta,
    ),
    todos<{ articulo_id: string | null; nombre: string; base: number; cantidad: number }>(
      db,
      `SELECT l.articulo_id, COALESCE(a.nombre, l.descripcion) AS nombre,
              SUM(CASE WHEN f.tipo = 'factura' THEN l.base ELSE -l.base END) AS base,
              SUM(CASE WHEN f.tipo = 'factura' THEN l.cantidad ELSE -l.cantidad END) AS cantidad
       FROM lineas l JOIN facturas f ON f.id = l.documento_id LEFT JOIN articulos a ON a.id = l.articulo_id
       WHERE f.estado = 'publicada' AND f.fecha >= ? AND f.fecha <= ?
       GROUP BY COALESCE(l.articulo_id, l.descripcion) ORDER BY base DESC LIMIT 10`,
      desde, hasta,
    ),
    todos<{ categoria: string; monto: number }>(db, "SELECT categoria, SUM(subtotal) AS monto FROM gastos WHERE estado <> 'anulado' AND fecha >= ? AND fecha <= ? GROUP BY categoria ORDER BY monto DESC", desde, hasta),
    uno<{ corriente: number; d30: number; d60: number; d90: number }>(
      db,
      `SELECT COALESCE(SUM(CASE WHEN julianday(?) - julianday(vence) <= 0 THEN saldo END), 0) AS corriente,
              COALESCE(SUM(CASE WHEN julianday(?) - julianday(vence) BETWEEN 1 AND 30 THEN saldo END), 0) AS d30,
              COALESCE(SUM(CASE WHEN julianday(?) - julianday(vence) BETWEEN 31 AND 60 THEN saldo END), 0) AS d60,
              COALESCE(SUM(CASE WHEN julianday(?) - julianday(vence) > 60 THEN saldo END), 0) AS d90
       FROM (SELECT vence, total - pagado - acreditado AS saldo FROM facturas WHERE estado = 'publicada' AND tipo = 'factura' AND total - pagado - acreditado > 0)`,
      hoy, hoy, hoy, hoy,
    ),
    todos<{ fecha: string; base: number }>(
      db,
      `SELECT fecha, SUM(CASE WHEN tipo = 'factura' THEN total - itbms ELSE -(total - itbms) END) AS base FROM facturas
       WHERE estado = 'publicada' AND fecha > date(?, '-30 day') AND fecha <= ? GROUP BY fecha ORDER BY fecha`,
      hoy, hoy,
    ),
    uno<{ abiertas: number; ganadas: number; perdidas: number; valor_ganado: number; valor_abierto: number }>(
      db,
      `SELECT COUNT(*) FILTER (WHERE etapa NOT IN ('ganada', 'perdida')) AS abiertas,
              COUNT(*) FILTER (WHERE etapa = 'ganada') AS ganadas,
              COUNT(*) FILTER (WHERE etapa = 'perdida') AS perdidas,
              COALESCE(SUM(CASE WHEN etapa = 'ganada' THEN valor END), 0) AS valor_ganado,
              COALESCE(SUM(CASE WHEN etapa NOT IN ('ganada', 'perdida') THEN valor END), 0) AS valor_abierto
       FROM oportunidades WHERE creado_en >= ? AND creado_en < ?`,
      Date.parse(`${desde}T05:00:00Z`), Date.parse(`${Number(anio) + 1}-01-01T05:00:00Z`),
    ),
    uno<{ total: number; con_persona: number }>(
      db,
      "SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE atiende = 'persona' OR asignada_a IS NOT NULL) AS con_persona FROM conversaciones WHERE creado_en >= ? AND creado_en < ?",
      Date.parse(`${desde}T05:00:00Z`), Date.parse(`${Number(anio) + 1}-01-01T05:00:00Z`),
    ).catch(() => ({ total: 0, con_persona: 0 })),
  ]);
  const vMes = porMes(ventas, "base");
  const cMes = porMes(cobros, "monto");
  const gMes = porMes(gastos, "monto");
  const uMes = porMes(resultado, "utilidad");
  const totalVentas = vMes.reduce((s, x) => s + x, 0);
  const totalFacturas = ventas.reduce((s, v) => s + (v.n || 0), 0);
  return {
    anio,
    meses: MESES.map((m, i) => ({ mes: `${anio}-${String(i + 1).padStart(2, "0")}`, etiqueta: m, ventas: vMes[i]!, cobrado: cMes[i]!, gastos: gMes[i]!, utilidad: uMes[i]! })),
    totales: {
      ventas: totalVentas,
      cobrado: cMes.reduce((s, x) => s + x, 0),
      gastos: gMes.reduce((s, x) => s + x, 0),
      utilidad: uMes.reduce((s, x) => s + x, 0),
      facturas: totalFacturas,
      ticket_promedio: totalFacturas ? Math.round(totalVentas / totalFacturas) : 0,
    },
    clientes,
    articulos: articulos.map((a) => ({ ...a, cantidad: a.cantidad / 1000 })),
    gastos_por_categoria: categorias.map((c) => ({ ...c, nombre: nombreCategoria(c.categoria) })),
    por_cobrar: envejecimiento ?? { corriente: 0, d30: 0, d60: 0, d90: 0 },
    ultimos_30_dias: dias,
    crm: { ...(crm ?? { abiertas: 0, ganadas: 0, perdidas: 0, valor_ganado: 0, valor_abierto: 0 }), conversaciones: conv?.total ?? 0, atendidas_por_persona: conv?.con_persona ?? 0 },
  };
}

export const accionesEstadisticas = [
  accion({
    id: "estadisticas.resumen",
    modulo: "estadisticas",
    titulo: "Estadísticas del año",
    descripcion:
      "Las cifras de un año: ventas (sin ITBMS), cobrado, gastos y utilidad mes por mes; los 10 clientes y artículos que más venden; gastos por categoría; antigüedad de lo que se debe; ventas de los últimos 30 días y el embudo del CRM. Montos en centavos.",
    roles: ["contador", "gerencia", "administrador", "agente"],
    escribe: false,
    entrada: z.object({ anio: z.string().regex(/^\d{4}$/).optional() }),
    ejecutar: async (ctx, e) => resumenEstadisticas(ctx.db, e.anio ?? hoyPanama(ctx.ahora).slice(0, 4), hoyPanama(ctx.ahora)),
  }),
];
