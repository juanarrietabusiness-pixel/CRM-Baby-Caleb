import { z } from "zod";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import { exigirPeriodoAbierto, type Empresa } from "../nucleo/empresa";
import { correr, hoyPanama, id as nuevoId, todos, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { formatoDinero } from "../nucleo/dinero";
import { sentenciaBitacora, diferencias } from "../nucleo/bitacora";
import { sentenciaAviso } from "../nucleo/avisos";
import { NUMERO_TOMADO, subirContador } from "../nucleo/secuencias";
import { FECHA, dineroEntrada } from "../nucleo/lineas";
import { correoValido, normalizarCelular } from "../nucleo/formatos";
import type { Rol } from "../nucleo/roles";
import {
  TASAS_INICIALES,
  calcularLinea,
  periodoDecimo,
  porcentaje,
  quincenaDe,
  vacacionesGanadas,
  type TasasNomina,
  type TramoIsr,
} from "../nomina/calculo";
import { enviarCorreo } from "../canales/correo";

const LEEN: readonly Rol[] = ["contador", "gerencia", "administrador", "agente"];
const HACEN: readonly Rol[] = ["contador", "gerencia", "administrador", "agente"];
const PERSONAS_NOMINA: readonly Rol[] = ["contador", "gerencia", "administrador"];

// ── Ajustes (las tasas, con su fuente) ─────────────────────────────────────
export interface AjustesNomina extends TasasNomina {
  confirmadas_por: string | null;
  confirmadas_en: number | null;
}

export function ajustesNomina(e: Pick<Empresa, "ajustes">): AjustesNomina {
  const a = (e.ajustes.nomina ?? {}) as Partial<AjustesNomina>;
  const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : d);
  const tramos = Array.isArray(a.isr_tramos) && a.isr_tramos.length ? (a.isr_tramos as TramoIsr[]) : TASAS_INICIALES.isr_tramos;
  return {
    css_empleado: num(a.css_empleado, TASAS_INICIALES.css_empleado),
    css_patrono: num(a.css_patrono, TASAS_INICIALES.css_patrono),
    se_empleado: num(a.se_empleado, TASAS_INICIALES.se_empleado),
    se_patrono: num(a.se_patrono, TASAS_INICIALES.se_patrono),
    css_decimo_empleado: num(a.css_decimo_empleado, TASAS_INICIALES.css_decimo_empleado),
    css_decimo_patrono: num(a.css_decimo_patrono, TASAS_INICIALES.css_decimo_patrono),
    riesgo: typeof a.riesgo === "number" && a.riesgo >= 0 ? Math.round(a.riesgo) : null,
    isr_tramos: tramos,
    fuentes: { ...TASAS_INICIALES.fuentes, ...(a.fuentes ?? {}) },
    confirmadas_por: typeof a.confirmadas_por === "string" ? a.confirmadas_por : null,
    confirmadas_en: typeof a.confirmadas_en === "number" ? a.confirmadas_en : null,
  };
}

function tasasDe(a: AjustesNomina): TasasNomina {
  const { confirmadas_por: _p, confirmadas_en: _e, ...t } = a;
  return t;
}

/** Lo que falta para poder aprobar una planilla (vacío = nada). */
export function pendientesNomina(a: AjustesNomina): string[] {
  const p: string[] = [];
  if (a.riesgo == null) p.push("La tasa de riesgos profesionales está PENDIENTE: escríbala como sale en su planilla de la CSS.");
  if (!a.confirmadas_por) p.push("Falta que Gerencia o el contador confirme las tasas (Nómina › Tasas).");
  return p;
}

const tasaBp = z
  .union([z.number(), z.string()])
  .transform((v, c) => {
    const n = typeof v === "number" ? v : Number(String(v).replace(",", ".").replace("%", "").trim());
    if (!Number.isFinite(n) || n < 0 || n > 50) {
      c.addIssue({ code: "custom", message: "La tasa va de 0 a 50 %." });
      return z.NEVER;
    }
    return Math.round(n * 100);
  });

// ── Empleados ─────────────────────────────────────────────────────────────
export interface Empleado {
  id: string;
  codigo: string;
  nombre: string;
  cedula: string;
  seguro_social: string;
  cargo: string;
  correo: string;
  celular: string | null;
  fecha_ingreso: string;
  fecha_salida: string | null;
  salario_mensual: number;
  forma_pago: string;
  cuenta_banco: string;
  activo: number;
  notas: string;
}

async function empleadoDe(db: D1Database, eid: string): Promise<Empleado> {
  const e = await uno<Empleado>(db, "SELECT * FROM empleados WHERE id = ? OR codigo = ?", eid, eid);
  if (!e) throw new ErrorUsuario("No encontré ese empleado.", "no_encontrado");
  return e;
}

/** Lo acumulado de un empleado: vacaciones, décimo por pagar y adelantos por descontar. */
export async function saldosEmpleado(db: D1Database, e: Pick<Empleado, "id" | "fecha_ingreso" | "fecha_salida">, hoy: string) {
  const vac = await uno<{ tomadas: number }>(
    db,
    "SELECT COALESCE(SUM(l.vacaciones_dias), 0) AS tomadas FROM planillas_lineas l JOIN planillas p ON p.id = l.planilla_id WHERE l.empleado_id = ? AND p.estado IN ('aprobada', 'pagada')",
    e.id,
  );
  const ganadas = vacacionesGanadas(e.fecha_ingreso, e.fecha_salida ?? hoy);
  const decimo = await decimoPendiente(db, e.id, "9999-12-31", null);
  const adel = await adelantosDisponibles(db, e.id, null);
  return {
    vacaciones_ganadas: ganadas,
    vacaciones_tomadas: vac?.tomadas ?? 0,
    vacaciones_saldo: Math.max(0, ganadas - (vac?.tomadas ?? 0)),
    decimo_acumulado: decimo,
    adelantos_saldo: adel.reduce((s, a) => s + a.saldo, 0),
  };
}

/** Décimo provisionado (planillas aprobadas hasta `hasta`) menos el ya pagado (sin contar `excluir`). */
async function decimoPendiente(db: D1Database, empleadoId: string, hasta: string, excluir: string | null): Promise<number> {
  const r = await uno<{ provisto: number; pagado: number }>(
    db,
    `SELECT
       (SELECT COALESCE(SUM(l.provision_decimo), 0) FROM planillas_lineas l JOIN planillas p ON p.id = l.planilla_id
         WHERE l.empleado_id = ?1 AND p.estado IN ('aprobada', 'pagada') AND p.hasta <= ?2) AS provisto,
       (SELECT COALESCE(SUM(l.decimo), 0) FROM planillas_lineas l JOIN planillas p ON p.id = l.planilla_id
         WHERE l.empleado_id = ?1 AND p.estado IN ('aprobada', 'pagada') AND p.id IS NOT ?3) AS pagado`,
    empleadoId,
    hasta,
    excluir,
  );
  return Math.max(0, (r?.provisto ?? 0) - (r?.pagado ?? 0));
}

interface AdelantoDisponible {
  id: string;
  numero: string;
  cuota: number;
  saldo: number;
}

/** Adelantos con saldo (lo descontado por planillas aprobadas ya cuenta; `excluir` = la planilla en borrador). */
async function adelantosDisponibles(db: D1Database, empleadoId: string, excluir: string | null): Promise<AdelantoDisponible[]> {
  return todos<AdelantoDisponible>(
    db,
    `SELECT a.id, a.numero, a.cuota,
            a.monto - COALESCE((SELECT SUM(b.monto) FROM adelantos_abonos b JOIN planillas p ON p.id = b.planilla_id
                                 WHERE b.adelanto_id = a.id AND p.estado IN ('aprobada', 'pagada') AND p.id IS NOT ?), 0) AS saldo
     FROM adelantos a WHERE a.empleado_id = ? AND a.estado = 'activo' ORDER BY a.fecha, a.creado_en`,
    excluir,
    empleadoId,
  ).then((xs) => xs.filter((x) => x.saldo > 0));
}

const EMPLEADO_ENTRADA = z.object({
  nombre: z.string().trim().min(3).max(120),
  cedula: z.string().trim().max(30).optional(),
  seguro_social: z.string().trim().max(30).optional(),
  cargo: z.string().trim().max(80).optional(),
  correo: z.string().trim().max(120).optional(),
  celular: z.string().trim().max(30).optional(),
  fecha_ingreso: FECHA,
  salario_mensual: dineroEntrada,
  forma_pago: z.enum(["transferencia", "efectivo", "cheque"]).optional(),
  cuenta_banco: z.string().trim().max(60).optional(),
  notas: z.string().trim().max(500).optional(),
});

function limpiarEmpleado<T extends { correo?: string; celular?: string }>(e: T) {
  if (e.correo && !correoValido(e.correo)) throw new ErrorUsuario("Ese correo no parece válido.", "invalido");
  const celular = e.celular ? normalizarCelular(e.celular) : null;
  if (e.celular && !celular) throw new ErrorUsuario("Ese celular no parece válido.", "invalido");
  return { correo: e.correo?.toLowerCase() ?? "", celular };
}

// ── Planillas ─────────────────────────────────────────────────────────────
export interface Planilla {
  id: string;
  numero: string | null;
  tipo: "quincenal" | "decimo" | "liquidacion";
  desde: string;
  hasta: string;
  fecha_pago: string;
  estado: "borrador" | "aprobada" | "pagada" | "anulada";
  tasas: string;
  notas: string;
  bruto: number;
  deducciones: number;
  neto: number;
  patronal: number;
  provision_decimo: number;
  metodo_pago: string | null;
  aprobada_en: number | null;
  fecha_pagada: string | null;
  anulada_motivo: string | null;
  creada_en: number;
}

export interface LineaPlanilla {
  id: string;
  planilla_id: string;
  empleado_id: string;
  nombre: string;
  codigo: string;
  correo: string;
  salario_mensual: number;
  salario: number;
  dias: number;
  horas_extra: number;
  bono: number;
  bono_motivo: string;
  vacaciones_dias: number;
  vacaciones: number;
  otros_ingresos: number;
  sin_cuotas: number;
  sin_cuotas_motivo: string;
  decimo: number;
  bruto: number;
  css_empleado: number;
  se_empleado: number;
  isr: number;
  adelantos: number;
  otras_deducciones: number;
  otras_motivo: string;
  neto: number;
  css_patrono: number;
  se_patrono: number;
  riesgo: number;
  provision_decimo: number;
  comprobante_enviado: number;
}

export const NOMBRE_PLANILLA: Record<Planilla["tipo"], string> = { quincenal: "Quincena", decimo: "Décimo tercer mes", liquidacion: "Liquidación" };
export const NOMBRE_ESTADO_PLANILLA: Record<Planilla["estado"], string> = { borrador: "Borrador", aprobada: "Aprobada", pagada: "Pagada", anulada: "Anulada" };

async function planillaDe(db: D1Database, pid: string): Promise<Planilla> {
  const p = await uno<Planilla>(db, "SELECT * FROM planillas WHERE id = ? OR numero = ?", pid, pid);
  if (!p) throw new ErrorUsuario("No encontré esa planilla.", "no_encontrado");
  return p;
}

export function lineasDe(db: D1Database, pid: string): Promise<LineaPlanilla[]> {
  return todos<LineaPlanilla>(
    db,
    `SELECT l.*, e.nombre, e.codigo, e.correo, e.salario_mensual FROM planillas_lineas l JOIN empleados e ON e.id = l.empleado_id
     WHERE l.planilla_id = ? ORDER BY e.nombre COLLATE NOCASE`,
    pid,
  );
}

const diasEntre = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;

/** Recalcula una planilla en borrador con las tasas de hoy: líneas, abonos a adelantos y totales. */
export async function recalcularPlanilla(ctx: Ctx, emp: Empresa, pid: string): Promise<Planilla> {
  const p = await planillaDe(ctx.db, pid);
  if (p.estado !== "borrador") throw new ErrorUsuario("Solo se recalcula una planilla en borrador.", "conflicto");
  const a = ajustesNomina(emp);
  const tasas = tasasDe(a);
  const lineas = await lineasDe(ctx.db, p.id);
  const st: D1PreparedStatement[] = [ctx.db.prepare("DELETE FROM adelantos_abonos WHERE planilla_id = ?").bind(p.id)];
  const tot = { bruto: 0, deducciones: 0, neto: 0, patronal: 0, provision: 0 };
  for (const l of lineas) {
    const decimo = p.tipo === "quincenal" ? 0 : await decimoPendiente(ctx.db, l.empleado_id, p.tipo === "decimo" ? p.hasta : "9999-12-31", p.id);
    const adel = await adelantosDisponibles(ctx.db, l.empleado_id, p.id);
    const r = calcularLinea(
      {
        tipo: p.tipo,
        salario_mensual: l.salario_mensual,
        dias: l.dias,
        horas_extra: l.horas_extra,
        bono: l.bono,
        vacaciones_dias: l.vacaciones_dias,
        otros_ingresos: l.otros_ingresos,
        sin_cuotas: l.sin_cuotas,
        decimo_pendiente: decimo,
        adelantos_disponible: adel.reduce((s, x) => s + Math.min(x.cuota, x.saldo), 0) + (p.tipo === "liquidacion" ? adel.reduce((s, x) => s + Math.max(0, x.saldo - x.cuota), 0) : 0),
        otras_deducciones: l.otras_deducciones,
      },
      tasas,
    );
    // Reparte lo descontado entre los adelantos, del más viejo al más nuevo.
    let resto = r.adelantos;
    for (const x of adel) {
      if (resto <= 0) break;
      const tope = p.tipo === "liquidacion" ? x.saldo : Math.min(x.cuota, x.saldo);
      const m = Math.min(resto, tope);
      st.push(ctx.db.prepare("INSERT INTO adelantos_abonos (id, adelanto_id, planilla_id, monto) VALUES (?, ?, ?, ?)").bind(nuevoId("abo"), x.id, p.id, m));
      resto -= m;
    }
    st.push(
      ctx.db
        .prepare(
          `UPDATE planillas_lineas SET salario = ?, vacaciones = ?, decimo = ?, bruto = ?, css_empleado = ?, se_empleado = ?, isr = ?, adelantos = ?,
             otras_deducciones = ?, neto = ?, css_patrono = ?, se_patrono = ?, riesgo = ?, provision_decimo = ? WHERE id = ?`,
        )
        .bind(r.salario, r.vacaciones, r.decimo, r.bruto, r.css_empleado, r.se_empleado, r.isr, r.adelantos, r.otras_deducciones, r.neto, r.css_patrono, r.se_patrono, r.riesgo, r.provision_decimo, l.id),
    );
    tot.bruto += r.bruto;
    tot.deducciones += r.css_empleado + r.se_empleado + r.isr + r.adelantos + r.otras_deducciones;
    tot.neto += r.neto;
    tot.patronal += r.css_patrono + r.se_patrono + r.riesgo;
    tot.provision += r.provision_decimo;
  }
  st.push(
    ctx.db
      .prepare("UPDATE planillas SET tasas = ?, bruto = ?, deducciones = ?, neto = ?, patronal = ?, provision_decimo = ?, actualizada_en = ? WHERE id = ? AND estado = 'borrador'")
      .bind(JSON.stringify(tasas), tot.bruto, tot.deducciones, tot.neto, tot.patronal, tot.provision, ctx.ahora, p.id),
  );
  await ctx.db.batch(st);
  return planillaDe(ctx.db, p.id);
}

/**
 * ¿Cuadra la planilla? Revisa cada línea (bruto = sus partes; neto = bruto −
 * descuentos), que los totales sean la suma de las líneas y, si está
 * aprobada, que su asiento cuadre y diga lo mismo que la planilla.
 */
export async function cuadrePlanilla(db: D1Database, pid: string) {
  const p = await planillaDe(db, pid);
  const lineas = await lineasDe(db, p.id);
  const problemas: string[] = [];
  const suma = { bruto: 0, deducciones: 0, neto: 0, patronal: 0, provision: 0, cuotas: 0, isr: 0 };
  for (const l of lineas) {
    const partes = l.salario + l.horas_extra + l.bono + l.vacaciones + l.otros_ingresos + l.sin_cuotas + l.decimo;
    const desc = l.css_empleado + l.se_empleado + l.isr + l.adelantos + l.otras_deducciones;
    if (partes !== l.bruto) problemas.push(`${l.nombre}: el bruto (${formatoDinero(l.bruto)}) no es la suma de sus partes (${formatoDinero(partes)}).`);
    if (l.bruto - desc !== l.neto) problemas.push(`${l.nombre}: el neto no es el bruto menos los descuentos.`);
    if (l.neto < 0) problemas.push(`${l.nombre}: el neto quedó negativo.`);
    suma.bruto += l.bruto;
    suma.deducciones += desc;
    suma.neto += l.neto;
    suma.patronal += l.css_patrono + l.se_patrono + l.riesgo;
    suma.provision += l.provision_decimo;
    suma.cuotas += l.css_empleado + l.se_empleado + l.css_patrono + l.se_patrono + l.riesgo;
    suma.isr += l.isr;
  }
  for (const k of ["bruto", "deducciones", "neto", "patronal"] as const) {
    if (suma[k] !== p[k]) problemas.push(`El total ${k} de la planilla (${formatoDinero(p[k])}) no es la suma de sus líneas (${formatoDinero(suma[k])}).`);
  }
  let asiento: { debe: number; haber: number; sueldos_por_pagar: number; cuotas: number; isr: number } | null = null;
  if (p.estado === "aprobada" || p.estado === "pagada") {
    const a = await uno<{ id: string }>(db, "SELECT id FROM asientos WHERE origen_tipo = 'planilla' AND origen_id = ? AND evento = 'planilla' AND tipo = 'asiento' AND revertido = 0 ORDER BY version DESC LIMIT 1", p.id);
    if (!a) problemas.push("La planilla está aprobada pero aún no tiene su asiento.");
    else {
      const r = await uno<{ debe: number; haber: number; spp: number; cuotas: number; isr: number }>(
        db,
        `SELECT SUM(debe) AS debe, SUM(haber) AS haber,
                SUM(CASE WHEN cuenta = '2140' THEN haber - debe ELSE 0 END) AS spp,
                SUM(CASE WHEN cuenta = '2130' THEN haber - debe ELSE 0 END) AS cuotas,
                SUM(CASE WHEN cuenta = '2135' THEN haber - debe ELSE 0 END) AS isr
         FROM asiento_lineas WHERE asiento_id = ?`,
        a.id,
      );
      asiento = { debe: r?.debe ?? 0, haber: r?.haber ?? 0, sueldos_por_pagar: r?.spp ?? 0, cuotas: r?.cuotas ?? 0, isr: r?.isr ?? 0 };
      if (asiento.debe !== asiento.haber) problemas.push("El asiento de la planilla no cuadra.");
      if (asiento.sueldos_por_pagar !== suma.neto) problemas.push("Los sueldos por pagar del asiento no son el neto de la planilla.");
      if (asiento.cuotas !== suma.cuotas) problemas.push("Las cuotas por pagar del asiento no son las de la planilla.");
      if (asiento.isr !== suma.isr) problemas.push("El ISR retenido del asiento no es el de la planilla.");
    }
  }
  return { cuadra: problemas.length === 0, problemas, totales: suma, asiento };
}

const LINEA_CAMBIOS = z.object({
  planilla_id: z.string(),
  empleado_id: z.string(),
  dias: z.coerce.number().int().min(0).max(31).optional(),
  horas_extra: dineroEntrada.optional(),
  bono: dineroEntrada.optional(),
  bono_motivo: z.string().trim().max(200).optional(),
  vacaciones_dias: z.coerce.number().int().min(0).max(60).optional(),
  otros_ingresos: dineroEntrada.optional(),
  sin_cuotas: dineroEntrada.optional(),
  sin_cuotas_motivo: z.string().trim().max(200).optional(),
  otras_deducciones: dineroEntrada.optional(),
  otras_motivo: z.string().trim().max(200).optional(),
});

function textoComprobante(empresa: string, p: Planilla, l: LineaPlanilla): string {
  const fila = (t: string, v: number) => (v ? `${t}: ${formatoDinero(v)}\n` : "");
  return [
    `${empresa}`,
    `Comprobante de pago · ${NOMBRE_PLANILLA[p.tipo]} ${p.numero ?? ""} (${p.desde} al ${p.hasta})`,
    `${l.nombre} (${l.codigo})`,
    "",
    "Ingresos",
    fila(`Salario (${l.dias} días)`, l.salario) + fila("Horas extra", l.horas_extra) + fila(`Bono${l.bono_motivo ? ` (${l.bono_motivo})` : ""}`, l.bono) +
      fila(`Vacaciones (${l.vacaciones_dias} días)`, l.vacaciones) + fila("Otros ingresos", l.otros_ingresos) + fila(`Otros${l.sin_cuotas_motivo ? ` (${l.sin_cuotas_motivo})` : ""}`, l.sin_cuotas) +
      fila("Décimo tercer mes", l.decimo) + `Total bruto: ${formatoDinero(l.bruto)}`,
    "",
    "Descuentos",
    fila("Seguro Social", l.css_empleado) + fila("Seguro educativo", l.se_empleado) + fila("Impuesto sobre la renta", l.isr) + fila("Adelantos", l.adelantos) +
      fila(`Otros${l.otras_motivo ? ` (${l.otras_motivo})` : ""}`, l.otras_deducciones) + `Total descuentos: ${formatoDinero(l.bruto - l.neto)}`,
    "",
    `NETO A RECIBIR: ${formatoDinero(l.neto)}`,
  ].join("\n");
}

export const accionesNomina = [
  // ── Ajustes ──
  accion({
    id: "nomina.ajustes",
    modulo: "nomina",
    titulo: "Ver las tasas de la nómina",
    descripcion: "Las tasas con que se calcula la planilla (CSS, seguro educativo, décimo, riesgos profesionales y tramos del ISR), cada una con su fuente, y lo que falta para poder aprobar.",
    roles: LEEN,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (_ctx, _e, emp) => {
      const a = ajustesNomina(emp);
      return { ...a, pendientes: pendientesNomina(a), texto: { css_empleado: porcentaje(a.css_empleado), css_patrono: porcentaje(a.css_patrono), riesgo: porcentaje(a.riesgo) } };
    },
  }),
  accion({
    id: "nomina.guardar_ajustes",
    modulo: "nomina",
    titulo: "Cambiar las tasas de la nómina",
    descripcion: "Cambia las tasas en porcentaje (9.75 = 9.75 %): css_empleado, css_patrono, se_empleado, se_patrono, css_decimo_empleado, css_decimo_patrono y riesgo (riesgos profesionales, según su planilla de la CSS). Al cambiar una tasa hay que volver a confirmarlas.",
    roles: PERSONAS_NOMINA,
    escribe: true,
    aprobacion: "nomina",
    resumen: () => "Cambiar las tasas y ajustes de la planilla",
    entrada: z.object({
      css_empleado: tasaBp.optional(),
      css_patrono: tasaBp.optional(),
      se_empleado: tasaBp.optional(),
      se_patrono: tasaBp.optional(),
      css_decimo_empleado: tasaBp.optional(),
      css_decimo_patrono: tasaBp.optional(),
      riesgo: tasaBp.optional(),
      fuente_riesgo: z.string().trim().max(200).optional(),
    }),
    ejecutar: async (ctx, e, emp) => {
      const a = ajustesNomina(emp);
      const { fuente_riesgo, ...tasas } = e;
      const nuevo: AjustesNomina = { ...a, ...Object.fromEntries(Object.entries(tasas).filter(([, v]) => v !== undefined)) };
      if (fuente_riesgo) nuevo.fuentes = { ...nuevo.fuentes, riesgo: fuente_riesgo };
      const cambio = (["css_empleado", "css_patrono", "se_empleado", "se_patrono", "css_decimo_empleado", "css_decimo_patrono", "riesgo"] as const).some((k) => nuevo[k] !== a[k]);
      if (cambio) {
        nuevo.confirmadas_por = null;
        nuevo.confirmadas_en = null;
      }
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify({ ...emp.ajustes, nomina: nuevo }), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "ajustes_nomina", ...(diferencias(a as unknown as Record<string, unknown>, nuevo as unknown as Record<string, unknown>) ?? {}) }),
      ]);
      return { ...nuevo, pendientes: pendientesNomina(nuevo) };
    },
  }),
  accion({
    id: "nomina.confirmar_tasas",
    modulo: "nomina",
    titulo: "Confirmar las tasas de la nómina",
    descripcion: "Deja constancia de que una persona revisó las tasas con su contador. Sin esto no se aprueba ninguna planilla. Solo desde el panel.",
    roles: PERSONAS_NOMINA,
    escribe: true,
    soloPanel: true,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => {
      const a = ajustesNomina(emp);
      if (a.riesgo == null) throw new ErrorUsuario("Primero escriba la tasa de riesgos profesionales.", "invalido");
      const nuevo = { ...a, confirmadas_por: ctx.usuario.nombre, confirmadas_en: ctx.ahora };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify({ ...emp.ajustes, nomina: nuevo }), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "tasas_nomina_confirmadas", despues: tasasDe(nuevo) as unknown as Record<string, unknown> }),
      ]);
      return { confirmadas_por: nuevo.confirmadas_por };
    },
  }),

  // ── Empleados ──
  accion({
    id: "empleados.buscar",
    modulo: "nomina",
    titulo: "Buscar empleados",
    descripcion: "Lista los empleados (activos, o todos con incluir_bajas) con su cargo y salario mensual.",
    roles: LEEN,
    escribe: false,
    entrada: z.object({ texto: z.string().trim().max(80).optional(), incluir_bajas: z.boolean().optional() }),
    ejecutar: async (ctx, e) => {
      const cond = [e.incluir_bajas ? "1 = 1" : "activo = 1"];
      const params: unknown[] = [];
      if (e.texto) {
        cond.push("(nombre LIKE ? OR codigo LIKE ? OR cedula LIKE ? OR cargo LIKE ?)");
        const t = `%${e.texto}%`;
        params.push(t, t, t, t);
      }
      return todos<Empleado>(ctx.db, `SELECT * FROM empleados WHERE ${cond.join(" AND ")} ORDER BY activo DESC, nombre COLLATE NOCASE LIMIT 300`, ...params);
    },
  }),
  accion({
    id: "empleados.ver",
    modulo: "nomina",
    titulo: "Ver un empleado",
    descripcion: "La ficha del empleado con sus días de vacaciones (ganados, tomados y saldo), el décimo acumulado, lo que debe de adelantos y sus últimas planillas.",
    roles: LEEN,
    escribe: false,
    entrada: z.object({ id: z.string() }),
    ejecutar: async (ctx, e) => {
      const emp = await empleadoDe(ctx.db, e.id);
      const saldos = await saldosEmpleado(ctx.db, emp, hoyPanama(ctx.ahora));
      const planillas = await todos(
        ctx.db,
        `SELECT p.id, p.numero, p.tipo, p.desde, p.hasta, p.estado, l.bruto, l.neto FROM planillas_lineas l JOIN planillas p ON p.id = l.planilla_id
         WHERE l.empleado_id = ? ORDER BY p.hasta DESC LIMIT 24`,
        emp.id,
      );
      const adelantos = await todos(ctx.db, "SELECT * FROM adelantos WHERE empleado_id = ? ORDER BY fecha DESC LIMIT 20", emp.id);
      return { ...emp, saldos, planillas, adelantos };
    },
  }),
  accion({
    id: "empleados.crear",
    modulo: "nomina",
    titulo: "Agregar un empleado",
    descripcion: "Da de alta un empleado con su fecha de ingreso y salario mensual (en dólares). El código EMP- lo pone el sistema.",
    roles: HACEN,
    escribe: true,
    sinRepetir: 10,
    aprobacion: "nomina",
    resumen: (e) => `Dar de alta a ${e.nombre} con salario de ${formatoDinero(e.salario_mensual)} al mes`,
    entrada: EMPLEADO_ENTRADA,
    ejecutar: async (ctx, e) => {
      const { correo, celular } = limpiarEmpleado(e);
      const eid = nuevoId("emp");
      await ctx.db.batch([
        subirContador(ctx.db, "empleado"),
        ctx.db
          .prepare(
            `INSERT INTO empleados (id, codigo, nombre, cedula, seguro_social, cargo, correo, celular, fecha_ingreso, salario_mensual, forma_pago, cuenta_banco, notas, creado_en, actualizado_en)
             VALUES (?, ${NUMERO_TOMADO}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(eid, "empleado", e.nombre, e.cedula ?? "", e.seguro_social ?? "", e.cargo ?? "", correo, celular, e.fecha_ingreso, e.salario_mensual, e.forma_pago ?? "transferencia", e.cuenta_banco ?? "", e.notas ?? "", ctx.ahora, ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empleado", entidadId: eid, accion: "creado", despues: { nombre: e.nombre, salario_mensual: e.salario_mensual, fecha_ingreso: e.fecha_ingreso } }),
      ]);
      return empleadoDe(ctx.db, eid);
    },
  }),
  accion({
    id: "empleados.actualizar",
    modulo: "nomina",
    titulo: "Cambiar los datos de un empleado",
    descripcion: "Cambia datos del empleado (cargo, salario, correo, cuenta…). Un cambio de salario cuenta para las planillas que se calculen después.",
    roles: HACEN,
    escribe: true,
    aprobacion: "nomina",
    resumen: (e) => `Cambiar al empleado ${e.nombre ?? e.id}${e.salario_mensual !== undefined ? `: salario a ${formatoDinero(e.salario_mensual)} al mes` : ""}`,
    entrada: EMPLEADO_ENTRADA.partial().extend({ id: z.string() }),
    ejecutar: async (ctx, e) => {
      const antes = await empleadoDe(ctx.db, e.id);
      const { correo, celular } = limpiarEmpleado(e);
      const despues: Partial<Empleado> = {
        nombre: e.nombre ?? antes.nombre,
        cedula: e.cedula ?? antes.cedula,
        seguro_social: e.seguro_social ?? antes.seguro_social,
        cargo: e.cargo ?? antes.cargo,
        correo: e.correo !== undefined ? correo : antes.correo,
        celular: e.celular !== undefined ? celular : antes.celular,
        fecha_ingreso: e.fecha_ingreso ?? antes.fecha_ingreso,
        salario_mensual: e.salario_mensual ?? antes.salario_mensual,
        forma_pago: e.forma_pago ?? antes.forma_pago,
        cuenta_banco: e.cuenta_banco ?? antes.cuenta_banco,
        notas: e.notas ?? antes.notas,
      };
      const dif = diferencias(antes as unknown as Record<string, unknown>, despues as Record<string, unknown>);
      if (!dif) return antes;
      await ctx.db.batch([
        ctx.db
          .prepare("UPDATE empleados SET nombre = ?, cedula = ?, seguro_social = ?, cargo = ?, correo = ?, celular = ?, fecha_ingreso = ?, salario_mensual = ?, forma_pago = ?, cuenta_banco = ?, notas = ?, actualizado_en = ? WHERE id = ?")
          .bind(despues.nombre, despues.cedula, despues.seguro_social, despues.cargo, despues.correo, despues.celular, despues.fecha_ingreso, despues.salario_mensual, despues.forma_pago, despues.cuenta_banco, despues.notas, ctx.ahora, antes.id),
        sentenciaBitacora(ctx, { entidad: "empleado", entidadId: antes.id, accion: "actualizado", ...dif }),
      ]);
      return empleadoDe(ctx.db, antes.id);
    },
  }),

  // ── Adelantos ──
  accion({
    id: "adelantos.buscar",
    modulo: "nomina",
    titulo: "Ver adelantos y préstamos",
    descripcion: "Los adelantos a empleados con lo que falta por descontar.",
    roles: LEEN,
    escribe: false,
    entrada: z.object({ empleado_id: z.string().optional() }),
    ejecutar: async (ctx, e) => {
      return todos(
        ctx.db,
        `SELECT a.*, e.nombre AS empleado,
           a.monto - COALESCE((SELECT SUM(b.monto) FROM adelantos_abonos b JOIN planillas p ON p.id = b.planilla_id WHERE b.adelanto_id = a.id AND p.estado IN ('aprobada', 'pagada')), 0) AS saldo
         FROM adelantos a JOIN empleados e ON e.id = a.empleado_id ${e.empleado_id ? "WHERE a.empleado_id = ?" : ""} ORDER BY a.fecha DESC LIMIT 200`,
        ...(e.empleado_id ? [e.empleado_id] : []),
      );
    },
  }),
  accion({
    id: "adelantos.crear",
    modulo: "nomina",
    titulo: "Dar un adelanto o préstamo a un empleado",
    descripcion: "Registra dinero entregado a un empleado (sale de caja o banco) y la cuota que se le descuenta en cada planilla hasta saldarlo. Pedido por MCP o el agente queda por confirmar.",
    roles: HACEN,
    escribe: true,
    sinRepetir: 60,
    sensible: true,
    entrada: z.object({
      empleado_id: z.string(),
      monto: dineroEntrada,
      cuota: dineroEntrada,
      fecha: FECHA.optional(),
      metodo: z.enum(["efectivo", "transferencia", "yappy", "ach", "cheque"]).optional(),
      motivo: z.string().trim().max(200).optional(),
    }),
    resumen: (e) => `Adelanto de $${e.monto} a un empleado (cuota $${e.cuota})`,
    ejecutar: async (ctx, e, emp) => {
      const em = await empleadoDe(ctx.db, e.empleado_id);
      if (!em.activo) throw new ErrorUsuario("Ese empleado está de baja.", "invalido");
      if (e.monto <= 0 || e.cuota <= 0) throw new ErrorUsuario("El monto y la cuota tienen que ser mayores que cero.", "invalido");
      if (e.cuota > e.monto) throw new ErrorUsuario("La cuota no puede ser mayor que el monto.", "invalido");
      const fecha = e.fecha ?? hoyPanama(ctx.ahora);
      exigirPeriodoAbierto(emp, fecha);
      const aid = nuevoId("ade");
      await ctx.db.batch([
        subirContador(ctx.db, "adelanto"),
        ctx.db
          .prepare(`INSERT INTO adelantos (id, numero, empleado_id, fecha, monto, cuota, metodo, motivo, creado_por, creado_en, actualizado_en) VALUES (?, ${NUMERO_TOMADO}, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(aid, "adelanto", em.id, fecha, e.monto, e.cuota, e.metodo ?? "transferencia", e.motivo ?? "", ctx.usuario.id, ctx.ahora, ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "adelanto", entidadId: aid, accion: "creado", despues: { empleado: em.nombre, monto: e.monto, cuota: e.cuota } }),
      ]);
      return uno(ctx.db, "SELECT * FROM adelantos WHERE id = ?", aid);
    },
  }),
  accion({
    id: "adelantos.anular",
    modulo: "nomina",
    titulo: "Anular un adelanto",
    descripcion: "Anula un adelanto registrado por error (con motivo). No se puede si ya se descontó en una planilla aprobada.",
    roles: PERSONAS_NOMINA,
    escribe: true,
    entrada: z.object({ id: z.string(), motivo: z.string().trim().min(3).max(300) }),
    ejecutar: async (ctx, e, emp) => {
      const a = await uno<{ id: string; numero: string; estado: string; fecha: string }>(ctx.db, "SELECT id, numero, estado, fecha FROM adelantos WHERE id = ? OR numero = ?", e.id, e.id);
      if (!a) throw new ErrorUsuario("No encontré ese adelanto.", "no_encontrado");
      if (a.estado !== "activo") throw new ErrorUsuario("Ese adelanto ya está anulado.", "conflicto");
      exigirPeriodoAbierto(emp, a.fecha);
      const usado = await uno(ctx.db, "SELECT 1 FROM adelantos_abonos b JOIN planillas p ON p.id = b.planilla_id WHERE b.adelanto_id = ? AND p.estado IN ('aprobada', 'pagada')", a.id);
      if (usado) throw new ErrorUsuario("Ya se descontó en una planilla aprobada: no se anula.", "conflicto");
      await ctx.db.batch([
        ctx.db.prepare("DELETE FROM adelantos_abonos WHERE adelanto_id = ?").bind(a.id),
        ctx.db.prepare("UPDATE adelantos SET estado = 'anulado', anulado_motivo = ?, actualizado_en = ? WHERE id = ?").bind(e.motivo, ctx.ahora, a.id),
        sentenciaBitacora(ctx, { entidad: "adelanto", entidadId: a.id, accion: "anulado", motivo: e.motivo }),
      ]);
      return { id: a.id, estado: "anulado" };
    },
  }),

  // ── Planillas ──
  accion({
    id: "planillas.buscar",
    modulo: "nomina",
    titulo: "Ver las planillas",
    descripcion: "Las planillas (quincenas, décimo y liquidaciones) con su estado y totales.",
    roles: LEEN,
    escribe: false,
    entrada: z.object({ estado: z.enum(["borrador", "aprobada", "pagada", "anulada"]).optional(), tipo: z.enum(["quincenal", "decimo", "liquidacion"]).optional() }),
    ejecutar: async (ctx, e) => {
      const cond = ["1 = 1"];
      const params: unknown[] = [];
      if (e.estado) {
        cond.push("estado = ?");
        params.push(e.estado);
      }
      if (e.tipo) {
        cond.push("tipo = ?");
        params.push(e.tipo);
      }
      return todos<Planilla>(ctx.db, `SELECT p.*, (SELECT COUNT(*) FROM planillas_lineas l WHERE l.planilla_id = p.id) AS empleados FROM planillas p WHERE ${cond.join(" AND ")} ORDER BY hasta DESC, creada_en DESC LIMIT 100`, ...params);
    },
  }),
  accion({
    id: "planillas.ver",
    modulo: "nomina",
    titulo: "Ver una planilla",
    descripcion: "La planilla con cada empleado (ingresos, descuentos, neto y cuotas patronales) y si cuadra.",
    roles: LEEN,
    escribe: false,
    entrada: z.object({ id: z.string() }),
    ejecutar: async (ctx, e) => {
      const p = await planillaDe(ctx.db, e.id);
      return { ...p, lineas: await lineasDe(ctx.db, p.id), cuadre: await cuadrePlanilla(ctx.db, p.id) };
    },
  }),
  accion({
    id: "planillas.crear",
    modulo: "nomina",
    titulo: "Preparar una planilla",
    descripcion: "Arma una planilla en borrador, ya calculada: tipo quincenal (la quincena de la fecha dada, con todos los empleados activos), decimo (la partida del décimo que se paga en la fecha dada: 15-abr, 15-ago o 15-dic) o liquidacion (de un empleado que sale: empleado_id y fecha = último día).",
    roles: HACEN,
    escribe: true,
    sinRepetir: 20,
    entrada: z.object({ tipo: z.enum(["quincenal", "decimo", "liquidacion"]), fecha: FECHA.optional(), empleado_id: z.string().optional(), fecha_pago: FECHA.optional() }),
    ejecutar: async (ctx, e, emp) => {
      const fecha = e.fecha ?? hoyPanama(ctx.ahora);
      let desde: string;
      let hasta: string;
      let empleados: Empleado[];
      if (e.tipo === "quincenal") {
        ({ desde, hasta } = quincenaDe(fecha));
        const ya = await uno<{ numero: string | null }>(ctx.db, "SELECT numero FROM planillas WHERE tipo = 'quincenal' AND desde = ? AND estado <> 'anulada'", desde);
        if (ya) throw new ErrorUsuario(`Ya hay una planilla de esa quincena (${ya.numero ?? "en borrador"}).`, "conflicto");
        empleados = await todos<Empleado>(ctx.db, "SELECT * FROM empleados WHERE activo = 1 AND fecha_ingreso <= ? ORDER BY nombre", hasta);
      } else if (e.tipo === "decimo") {
        ({ desde, hasta } = periodoDecimo(fecha));
        const ya = await uno<{ numero: string | null }>(ctx.db, "SELECT numero FROM planillas WHERE tipo = 'decimo' AND desde = ? AND estado <> 'anulada'", desde);
        if (ya) throw new ErrorUsuario(`Ya hay una planilla de esa partida del décimo (${ya.numero ?? "en borrador"}).`, "conflicto");
        empleados = [];
        for (const x of await todos<Empleado>(ctx.db, "SELECT * FROM empleados ORDER BY nombre")) {
          if ((await decimoPendiente(ctx.db, x.id, hasta, null)) > 0) empleados.push(x);
        }
      } else {
        if (!e.empleado_id) throw new ErrorUsuario("Diga qué empleado sale (empleado_id).", "invalido");
        const x = await empleadoDe(ctx.db, e.empleado_id);
        if (!x.activo) throw new ErrorUsuario("Ese empleado ya está de baja.", "conflicto");
        desde = quincenaDe(fecha).desde;
        hasta = fecha;
        if (hasta < x.fecha_ingreso) throw new ErrorUsuario("La fecha de salida es antes del ingreso.", "invalido");
        const ya = await uno(ctx.db, "SELECT 1 FROM planillas p JOIN planillas_lineas l ON l.planilla_id = p.id WHERE p.tipo = 'liquidacion' AND l.empleado_id = ? AND p.estado <> 'anulada'", x.id);
        if (ya) throw new ErrorUsuario("Ese empleado ya tiene una liquidación.", "conflicto");
        empleados = [x];
      }
      if (!empleados.length) throw new ErrorUsuario(e.tipo === "decimo" ? "Nadie tiene décimo acumulado en esa partida (¿hay quincenas aprobadas?)." : "No hay empleados activos para esa fecha.", "invalido");
      exigirPeriodoAbierto(emp, hasta);
      const pid = nuevoId("pla");
      const st: D1PreparedStatement[] = [
        ctx.db
          .prepare("INSERT INTO planillas (id, tipo, desde, hasta, fecha_pago, creada_por, creada_en, actualizada_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(pid, e.tipo, desde, hasta, e.fecha_pago ?? hasta, ctx.usuario.id, ctx.ahora, ctx.ahora),
      ];
      for (const x of empleados) {
        let dias = 0;
        let vacaciones = 0;
        if (e.tipo === "quincenal") dias = Math.min(15, diasEntre(x.fecha_ingreso > desde ? x.fecha_ingreso : desde, hasta));
        if (e.tipo === "liquidacion") {
          dias = Math.min(15, diasEntre(x.fecha_ingreso > desde ? x.fecha_ingreso : desde, hasta));
          vacaciones = (await saldosEmpleado(ctx.db, { ...x, fecha_salida: hasta }, hasta)).vacaciones_saldo;
        }
        st.push(ctx.db.prepare("INSERT INTO planillas_lineas (id, planilla_id, empleado_id, dias, vacaciones_dias) VALUES (?, ?, ?, ?, ?)").bind(nuevoId("pll"), pid, x.id, dias, vacaciones));
      }
      st.push(sentenciaBitacora(ctx, { entidad: "planilla", entidadId: pid, accion: "creada", despues: { tipo: e.tipo, desde, hasta, empleados: empleados.length } }));
      await ctx.db.batch(st);
      const p = await recalcularPlanilla(ctx, emp, pid);
      return { ...p, lineas: await lineasDe(ctx.db, pid) };
    },
  }),
  accion({
    id: "planillas.editar_linea",
    modulo: "nomina",
    titulo: "Cambiar la línea de un empleado en una planilla",
    descripcion: "En una planilla en borrador: días trabajados, horas extra, bono (con motivo), días de vacaciones pagados, otros ingresos, montos sin cuotas (prima, indemnización, con motivo) u otras deducciones (con motivo). Montos en dólares. Recalcula todo.",
    roles: HACEN,
    escribe: true,
    aprobacion: "nomina",
    resumen: (e) => `Cambiar la línea del empleado ${e.empleado_id} en la planilla ${e.planilla_id}${e.bono ? ` (bono ${formatoDinero(e.bono)})` : ""}`,
    entrada: LINEA_CAMBIOS,
    ejecutar: async (ctx, e, emp) => {
      const p = await planillaDe(ctx.db, e.planilla_id);
      if (p.estado !== "borrador") throw new ErrorUsuario("La planilla ya está aprobada: no se cambia.", "conflicto");
      const l = await uno<LineaPlanilla>(ctx.db, "SELECT * FROM planillas_lineas WHERE planilla_id = ? AND empleado_id = ?", p.id, e.empleado_id);
      if (!l) throw new ErrorUsuario("Ese empleado no está en esta planilla.", "no_encontrado");
      if ((e.bono ?? l.bono) > 0 && !(e.bono_motivo ?? l.bono_motivo)) throw new ErrorUsuario("Diga el motivo del bono (por ejemplo, la meta alcanzada).", "invalido");
      if ((e.sin_cuotas ?? l.sin_cuotas) > 0 && !(e.sin_cuotas_motivo ?? l.sin_cuotas_motivo)) throw new ErrorUsuario("Diga qué es el monto sin cuotas (prima de antigüedad, indemnización…).", "invalido");
      if ((e.otras_deducciones ?? l.otras_deducciones) > 0 && !(e.otras_motivo ?? l.otras_motivo)) throw new ErrorUsuario("Diga el motivo de la deducción.", "invalido");
      const n = {
        dias: e.dias ?? l.dias,
        horas_extra: e.horas_extra ?? l.horas_extra,
        bono: e.bono ?? l.bono,
        bono_motivo: e.bono_motivo ?? l.bono_motivo,
        vacaciones_dias: e.vacaciones_dias ?? l.vacaciones_dias,
        otros_ingresos: e.otros_ingresos ?? l.otros_ingresos,
        sin_cuotas: e.sin_cuotas ?? l.sin_cuotas,
        sin_cuotas_motivo: e.sin_cuotas_motivo ?? l.sin_cuotas_motivo,
        otras_deducciones: e.otras_deducciones ?? l.otras_deducciones,
        otras_motivo: e.otras_motivo ?? l.otras_motivo,
      };
      if (p.tipo === "decimo" && (n.dias || n.horas_extra || n.bono || n.vacaciones_dias || n.otros_ingresos || n.sin_cuotas)) {
        throw new ErrorUsuario("En la planilla del décimo solo se cambian otras deducciones.", "invalido");
      }
      await ctx.db.batch([
        ctx.db
          .prepare("UPDATE planillas_lineas SET dias = ?, horas_extra = ?, bono = ?, bono_motivo = ?, vacaciones_dias = ?, otros_ingresos = ?, sin_cuotas = ?, sin_cuotas_motivo = ?, otras_deducciones = ?, otras_motivo = ? WHERE id = ?")
          .bind(n.dias, n.horas_extra, n.bono, n.bono_motivo, n.vacaciones_dias, n.otros_ingresos, n.sin_cuotas, n.sin_cuotas_motivo, n.otras_deducciones, n.otras_motivo, l.id),
        sentenciaBitacora(ctx, { entidad: "planilla", entidadId: p.id, accion: "linea_cambiada", ...(diferencias(l as unknown as Record<string, unknown>, n) ?? {}) }),
      ]);
      await recalcularPlanilla(ctx, emp, p.id);
      return uno(ctx.db, "SELECT * FROM planillas_lineas WHERE id = ?", l.id);
    },
  }),
  accion({
    id: "planillas.recalcular",
    modulo: "nomina",
    titulo: "Recalcular una planilla en borrador",
    descripcion: "Vuelve a calcular la planilla con los salarios, adelantos y tasas de hoy.",
    roles: HACEN,
    escribe: true,
    entrada: z.object({ id: z.string() }),
    ejecutar: async (ctx, e, emp) => recalcularPlanilla(ctx, emp, e.id),
  }),
  accion({
    id: "planillas.descartar",
    modulo: "nomina",
    titulo: "Descartar una planilla en borrador",
    descripcion: "Borra una planilla que nunca se aprobó.",
    roles: HACEN,
    escribe: true,
    entrada: z.object({ id: z.string() }),
    ejecutar: async (ctx, e) => {
      const p = await planillaDe(ctx.db, e.id);
      if (p.estado !== "borrador") throw new ErrorUsuario("Solo se descarta un borrador; una aprobada se anula con motivo.", "conflicto");
      await ctx.db.batch([
        ctx.db.prepare("DELETE FROM adelantos_abonos WHERE planilla_id = ?").bind(p.id),
        ctx.db.prepare("DELETE FROM planillas_lineas WHERE planilla_id = ?").bind(p.id),
        ctx.db.prepare("DELETE FROM planillas WHERE id = ? AND estado = 'borrador'").bind(p.id),
        sentenciaBitacora(ctx, { entidad: "planilla", entidadId: p.id, accion: "descartada" }),
      ]);
      return { id: p.id, descartada: true };
    },
  }),
  accion({
    id: "planillas.aprobar",
    modulo: "nomina",
    titulo: "Aprobar una planilla",
    descripcion: "Aprueba en un paso: recalcula, le da número (PL-), la congela, la asienta en la contabilidad y avisa a Caja para pagarla. Pedido por MCP o el agente queda por confirmar.",
    roles: HACEN,
    escribe: true,
    sensible: true,
    entrada: z.object({ id: z.string() }),
    resumen: () => "Aprobar una planilla",
    ejecutar: async (ctx, e, emp) => {
      const a = ajustesNomina(emp);
      const falta = pendientesNomina(a);
      if (falta.length) throw new ErrorUsuario(falta.join(" "), "invalido");
      let p = await planillaDe(ctx.db, e.id);
      if (p.estado !== "borrador") throw new ErrorUsuario(`Esa planilla ya está ${NOMBRE_ESTADO_PLANILLA[p.estado].toLowerCase()}.`, "conflicto");
      exigirPeriodoAbierto(emp, p.hasta);
      p = await recalcularPlanilla(ctx, emp, p.id);
      const c = await cuadrePlanilla(ctx.db, p.id);
      if (!c.cuadra) throw new ErrorUsuario(`La planilla no cuadra: ${c.problemas.join(" ")}`, "conflicto");
      if (p.bruto <= 0) throw new ErrorUsuario("La planilla está en cero.", "invalido");
      const st: D1PreparedStatement[] = [
        subirContador(ctx.db, "planilla"),
        ctx.db
          .prepare(`UPDATE planillas SET numero = ${NUMERO_TOMADO}, estado = 'aprobada', aprobada_por = ?, aprobada_en = ?, actualizada_en = ? WHERE id = ? AND estado = 'borrador'`)
          .bind("planilla", ctx.usuario.id, ctx.ahora, ctx.ahora, p.id),
        sentenciaBitacora(ctx, { entidad: "planilla", entidadId: p.id, accion: "aprobada", despues: { bruto: p.bruto, neto: p.neto, patronal: p.patronal } }),
        sentenciaAviso(ctx, { para: ["caja", "gerencia"], tipo: "planilla", texto: `${NOMBRE_PLANILLA[p.tipo]} del ${p.desde} al ${p.hasta} aprobada: pagar ${formatoDinero(p.neto)} neto.`, enlace: `/nomina/planillas/${p.id}`, entidad: "planilla", entidadId: p.id }),
      ];
      if (p.tipo === "liquidacion") {
        const l = (await lineasDe(ctx.db, p.id))[0];
        if (l) st.push(ctx.db.prepare("UPDATE empleados SET activo = 0, fecha_salida = ?, actualizado_en = ? WHERE id = ?").bind(p.hasta, ctx.ahora, l.empleado_id));
      }
      await ctx.db.batch(st);
      return planillaDe(ctx.db, p.id);
    },
  }),
  accion({
    id: "planillas.pagar",
    modulo: "nomina",
    titulo: "Marcar una planilla como pagada",
    descripcion: "Registra que el neto de una planilla aprobada ya se pagó (método y fecha). Asienta la salida del banco o la caja. Pedido por MCP o el agente queda por confirmar.",
    roles: ["caja", "contador", "gerencia", "administrador", "agente"],
    escribe: true,
    sinRepetir: 20,
    sensible: true,
    entrada: z.object({ id: z.string(), metodo: z.enum(["efectivo", "transferencia", "ach", "cheque"]).optional(), fecha: FECHA.optional() }),
    resumen: (e) => `Marcar pagada una planilla (${e.metodo ?? "transferencia"})`,
    ejecutar: async (ctx, e, emp) => {
      const p = await planillaDe(ctx.db, e.id);
      if (p.estado !== "aprobada") throw new ErrorUsuario(p.estado === "pagada" ? "Esa planilla ya está pagada." : "Primero hay que aprobarla.", "conflicto");
      const fecha = e.fecha ?? hoyPanama(ctx.ahora);
      exigirPeriodoAbierto(emp, fecha);
      if (fecha < p.desde) throw new ErrorUsuario("La fecha de pago es antes de la planilla.", "invalido");
      await ctx.db.batch([
        ctx.db.prepare("UPDATE planillas SET estado = 'pagada', metodo_pago = ?, fecha_pagada = ?, pagada_en = ?, actualizada_en = ? WHERE id = ? AND estado = 'aprobada'").bind(e.metodo ?? "transferencia", fecha, ctx.ahora, ctx.ahora, p.id),
        ctx.db.prepare("UPDATE avisos SET atendido = 1 WHERE entidad = 'planilla' AND entidad_id = ? AND atendido = 0").bind(p.id),
        sentenciaBitacora(ctx, { entidad: "planilla", entidadId: p.id, accion: "pagada", despues: { metodo: e.metodo ?? "transferencia", fecha, neto: p.neto } }),
      ]);
      return planillaDe(ctx.db, p.id);
    },
  }),
  accion({
    id: "planillas.anular",
    modulo: "nomina",
    titulo: "Anular una planilla aprobada",
    descripcion: "Anula una planilla aprobada que aún no se paga (con motivo). Revierte su asiento y libera lo descontado de adelantos. Una planilla pagada no se anula: se corrige en la siguiente.",
    roles: PERSONAS_NOMINA,
    escribe: true,
    entrada: z.object({ id: z.string(), motivo: z.string().trim().min(3).max(300) }),
    ejecutar: async (ctx, e, emp) => {
      const p = await planillaDe(ctx.db, e.id);
      if (p.estado === "borrador") throw new ErrorUsuario("Un borrador no se anula: se descarta.", "conflicto");
      if (p.estado === "pagada") throw new ErrorUsuario("Una planilla pagada no se anula: corrija en la siguiente con otros ingresos o deducciones.", "conflicto");
      if (p.estado === "anulada") throw new ErrorUsuario("Ya está anulada.", "conflicto");
      exigirPeriodoAbierto(emp, p.hasta);
      if (p.tipo === "quincenal" && (await uno(ctx.db, "SELECT 1 FROM planillas WHERE tipo IN ('decimo', 'liquidacion') AND estado IN ('aprobada', 'pagada') AND hasta >= ?", p.hasta))) {
        throw new ErrorUsuario("Ya se pagó un décimo o una liquidación que cuenta esta quincena: no se anula.", "conflicto");
      }
      const st: D1PreparedStatement[] = [
        ctx.db.prepare("UPDATE planillas SET estado = 'anulada', anulada_motivo = ?, actualizada_en = ? WHERE id = ?").bind(e.motivo, ctx.ahora, p.id),
        ctx.db.prepare("UPDATE avisos SET atendido = 1 WHERE entidad = 'planilla' AND entidad_id = ? AND atendido = 0").bind(p.id),
        sentenciaBitacora(ctx, { entidad: "planilla", entidadId: p.id, accion: "anulada", motivo: e.motivo }),
      ];
      if (p.tipo === "liquidacion") {
        const l = (await lineasDe(ctx.db, p.id))[0];
        if (l) st.push(ctx.db.prepare("UPDATE empleados SET activo = 1, fecha_salida = NULL, actualizado_en = ? WHERE id = ?").bind(ctx.ahora, l.empleado_id));
      }
      await ctx.db.batch(st);
      return planillaDe(ctx.db, p.id);
    },
  }),
  accion({
    id: "planillas.cuadre",
    modulo: "nomina",
    titulo: "Revisar si una planilla cuadra",
    descripcion: "Comprueba cada línea, los totales y el asiento de la planilla, y dice qué no cuadra.",
    roles: LEEN,
    escribe: false,
    entrada: z.object({ id: z.string() }),
    ejecutar: async (ctx, e) => cuadrePlanilla(ctx.db, e.id),
  }),
  accion({
    id: "planillas.comprobante",
    modulo: "nomina",
    titulo: "Ver el comprobante de pago de un empleado",
    descripcion: "El texto del comprobante (ingresos, descuentos y neto) de un empleado en una planilla aprobada.",
    roles: LEEN,
    escribe: false,
    entrada: z.object({ planilla_id: z.string(), empleado_id: z.string() }),
    ejecutar: async (ctx, e, emp) => {
      const p = await planillaDe(ctx.db, e.planilla_id);
      const l = (await lineasDe(ctx.db, p.id)).find((x) => x.empleado_id === e.empleado_id || x.codigo === e.empleado_id);
      if (!l) throw new ErrorUsuario("Ese empleado no está en esta planilla.", "no_encontrado");
      return { texto: textoComprobante(emp.nombre, p, l) };
    },
  }),
  accion({
    id: "planillas.enviar_comprobantes",
    modulo: "nomina",
    titulo: "Mandar los comprobantes de pago por correo",
    descripcion: "Le manda a cada empleado de una planilla aprobada su comprobante por correo (a quien tenga correo). Pedido por MCP o el agente queda por confirmar.",
    roles: HACEN,
    escribe: true,
    sensible: true,
    entrada: z.object({ id: z.string() }),
    resumen: () => "Mandar por correo los comprobantes de una planilla",
    ejecutar: async (ctx, e, emp) => {
      const p = await planillaDe(ctx.db, e.id);
      if (p.estado !== "aprobada" && p.estado !== "pagada") throw new ErrorUsuario("Primero hay que aprobar la planilla.", "conflicto");
      let enviados = 0;
      let sinCorreo = 0;
      let fallidos = 0;
      for (const l of await lineasDe(ctx.db, p.id)) {
        if (!l.correo) {
          sinCorreo++;
          continue;
        }
        const r = await enviarCorreo(ctx, emp, { para: l.correo, asunto: `Comprobante de pago ${p.numero} · ${emp.nombre}`, texto: textoComprobante(emp.nombre, p, l), entidad: "planilla", entidadId: p.id });
        if (r.estado === "fallido") fallidos++;
        else {
          enviados++;
          await correr(ctx.db, "UPDATE planillas_lineas SET comprobante_enviado = 1 WHERE id = ?", l.id);
        }
      }
      return { enviados, sin_correo: sinCorreo, fallidos };
    },
  }),
];
