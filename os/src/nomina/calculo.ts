/**
 * El cálculo de la planilla de Panamá. Funciones puras: entran montos en
 * centavos y tasas en puntos básicos (975 = 9.75 %), salen montos en centavos.
 *
 * NINGUNA TASA ESTÁ ESCRITA A OJO. Las de abajo vienen con su fuente y la
 * empresa las ve y las cambia en Nómina › Ajustes. Antes de aprobar la primera
 * planilla, Gerencia o el contador tienen que confirmarlas (con su contador),
 * y la tasa de riesgos profesionales —que depende de la actividad de cada
 * empresa— queda PENDIENTE hasta que la escriban.
 */

export interface TramoIsr {
  /** Hasta cuánto de renta anual (centavos); null = sin tope. */
  hasta: number | null;
  /** Tasa del tramo en puntos básicos, sobre el excedente del tramo anterior. */
  tasa: number;
}

export interface TasasNomina {
  css_empleado: number;
  css_patrono: number;
  se_empleado: number;
  se_patrono: number;
  css_decimo_empleado: number;
  css_decimo_patrono: number;
  /** Riesgos profesionales (patrono). Depende de la actividad: null = PENDIENTE. */
  riesgo: number | null;
  isr_tramos: TramoIsr[];
  fuentes: Record<string, string>;
}

export const TASAS_INICIALES: TasasNomina = {
  css_empleado: 975,
  css_patrono: 1325,
  se_empleado: 125,
  se_patrono: 150,
  css_decimo_empleado: 725,
  css_decimo_patrono: 1075,
  riesgo: null,
  isr_tramos: [
    { hasta: 1_100_000, tasa: 0 },
    { hasta: 5_000_000, tasa: 1500 },
    { hasta: null, tasa: 2500 },
  ],
  fuentes: {
    css: "Cuota obrera 9.75 % y patronal 13.25 % desde el 1-abr-2025 (Ley 462 del 18 de marzo de 2025). La patronal sube a 14.25 % el 1-mar-2027 y a 15.25 % el 1-mar-2029.",
    se: "Seguro educativo: 1.25 % el trabajador y 1.50 % el patrono; no se aplica al décimo tercer mes.",
    decimo: "CSS sobre el décimo tercer mes: 7.25 % el trabajador y 10.75 % el patrono. Se paga en tres partes: 15 de abril, 15 de agosto y 15 de diciembre.",
    isr: "ISR de asalariados (Código Fiscal, art. 700): hasta B/.11,000 al año exento; de 11,000 a 50,000, 15 % sobre el excedente; más de 50,000, B/.5,850 más 25 % sobre el excedente. Se proyecta el año con el décimo y se reparte en las 24 quincenas.",
    riesgo: "Riesgos profesionales: la tasa la fija la CSS según la actividad de la empresa. Escríbala tal como aparece en su planilla de la CSS (SIPE).",
    vacaciones: "Vacaciones: 30 días por cada 11 meses de trabajo continuo, a razón de un día por cada once días de trabajo (Código de Trabajo, art. 54).",
  },
};

export const porcentaje = (bp: number | null | undefined) => (bp == null ? "PENDIENTE" : `${(bp / 100).toFixed(2)} %`);
const aplicar = (base: number, bp: number) => Math.round((base * bp) / 10_000);

/** El impuesto del año para una renta anual (todo en centavos). */
export function impuestoAnual(renta: number, tramos: TramoIsr[]): number {
  let impuesto = 0;
  let piso = 0;
  for (const t of tramos) {
    const techo = t.hasta ?? Infinity;
    if (renta > piso) impuesto += ((Math.min(renta, techo) - piso) * t.tasa) / 10_000;
    if (renta <= techo) break;
    piso = techo;
  }
  return Math.round(impuesto);
}

/**
 * ISR de una quincena. El salario regular se proyecta al año (24 quincenas
 * más el décimo, que equivale a 2) y el impuesto del año se reparte en las 24
 * quincenas (el décimo no retiene). Lo extra de ESTA quincena (bono, horas
 * extra, vacaciones adelantadas) paga a la tasa marginal: la diferencia entre
 * el impuesto del año con y sin ese extra.
 */
export function isrQuincena(regular: number, extra: number, tramos: TramoIsr[]): number {
  const base = regular * 26;
  const delAno = impuestoAnual(base, tramos);
  const conExtra = impuestoAnual(base + extra, tramos);
  return Math.round(delAno / 24) + (conExtra - delAno);
}

export interface EntradaLinea {
  tipo: "quincenal" | "decimo" | "liquidacion";
  salario_mensual: number;
  dias: number;
  horas_extra: number;
  bono: number;
  vacaciones_dias: number;
  otros_ingresos: number;
  sin_cuotas: number;
  /** Décimo que toca pagar (planilla de décimo o liquidación), ya calculado. */
  decimo_pendiente: number;
  /** Lo que se puede descontar de adelantos (la suma de las cuotas). */
  adelantos_disponible: number;
  otras_deducciones: number;
}

export interface LineaCalculada {
  salario: number;
  vacaciones: number;
  decimo: number;
  bruto: number;
  css_empleado: number;
  se_empleado: number;
  isr: number;
  adelantos: number;
  otras_deducciones: number;
  neto: number;
  css_patrono: number;
  se_patrono: number;
  riesgo: number;
  provision_decimo: number;
}

/** Salario de los días trabajados de una quincena (15 días = medio mes). */
export const salarioDeDias = (mensual: number, dias: number) => Math.round((mensual / 30) * Math.min(Math.max(dias, 0), 31));
/** Pago de días de vacaciones (el día vale un treintavo del salario mensual). */
export const pagoVacaciones = (mensual: number, dias: number) => Math.round((mensual / 30) * Math.max(dias, 0));

export function calcularLinea(e: EntradaLinea, t: TasasNomina): LineaCalculada {
  if (e.tipo === "decimo") {
    const decimo = Math.max(0, e.decimo_pendiente);
    const css_empleado = aplicar(decimo, t.css_decimo_empleado);
    const disponible = decimo - css_empleado;
    const adelantos = Math.min(e.adelantos_disponible, Math.max(0, disponible));
    const otras = Math.min(e.otras_deducciones, Math.max(0, disponible - adelantos));
    return {
      salario: 0, vacaciones: 0, decimo, bruto: decimo, css_empleado, se_empleado: 0, isr: 0, adelantos, otras_deducciones: otras,
      neto: decimo - css_empleado - adelantos - otras,
      css_patrono: aplicar(decimo, t.css_decimo_patrono), se_patrono: 0, riesgo: 0, provision_decimo: 0,
    };
  }
  const salario = salarioDeDias(e.salario_mensual, e.dias);
  const vacaciones = pagoVacaciones(e.salario_mensual, e.vacaciones_dias);
  const conCuotas = salario + e.horas_extra + e.bono + vacaciones + e.otros_ingresos;
  // En una liquidación el décimo pendiente incluye el de esta misma línea.
  const provision_decimo = Math.round(conCuotas / 12);
  const decimo = e.tipo === "liquidacion" ? Math.max(0, e.decimo_pendiente) + provision_decimo : 0;
  const bruto = conCuotas + e.sin_cuotas + decimo;

  const css_empleado = aplicar(conCuotas, t.css_empleado) + aplicar(decimo, t.css_decimo_empleado);
  const se_empleado = aplicar(conCuotas, t.se_empleado);
  const regular = Math.min(salario, Math.round(e.salario_mensual / 2));
  const isr = conCuotas > 0 ? Math.max(0, isrQuincena(regular, conCuotas - regular, t.isr_tramos)) : 0;

  const disponible = bruto - css_empleado - se_empleado - isr;
  const adelantos = Math.min(e.adelantos_disponible, Math.max(0, disponible));
  const otras = Math.min(e.otras_deducciones, Math.max(0, disponible - adelantos));
  return {
    salario, vacaciones, decimo, bruto, css_empleado, se_empleado, isr, adelantos, otras_deducciones: otras,
    neto: bruto - css_empleado - se_empleado - isr - adelantos - otras,
    css_patrono: aplicar(conCuotas, t.css_patrono) + aplicar(decimo, t.css_decimo_patrono),
    se_patrono: aplicar(conCuotas, t.se_patrono),
    riesgo: t.riesgo == null ? 0 : aplicar(conCuotas, t.riesgo),
    provision_decimo,
  };
}

/** Días de vacaciones ganados desde el ingreso: un día por cada once de trabajo. */
export function vacacionesGanadas(fechaIngreso: string, hasta: string): number {
  const ms = Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${fechaIngreso}T00:00:00Z`);
  if (!Number.isFinite(ms) || ms < 0) return 0;
  // Días trabajados contando el primero y el último.
  return Math.floor((Math.round(ms / 86_400_000) + 1) / 11);
}

/** Las quincenas de un mes: del 1 al 15 y del 16 al último día. */
export function quincenaDe(fecha: string): { desde: string; hasta: string } {
  const [a, m, d] = fecha.split("-").map(Number) as [number, number, number];
  const mm = String(m).padStart(2, "0");
  if (d <= 15) return { desde: `${a}-${mm}-01`, hasta: `${a}-${mm}-15` };
  const ultimo = new Date(Date.UTC(a, m, 0)).getUTCDate();
  return { desde: `${a}-${mm}-16`, hasta: `${a}-${mm}-${String(ultimo).padStart(2, "0")}` };
}

/** Partida del décimo que termina en una fecha de pago: 15-abr, 15-ago o 15-dic. */
export function periodoDecimo(fechaPago: string): { desde: string; hasta: string } {
  const [a, m] = fechaPago.split("-").map(Number) as [number, number];
  if (m <= 4) return { desde: `${a - 1}-12-16`, hasta: `${a}-04-15` };
  if (m <= 8) return { desde: `${a}-04-16`, hasta: `${a}-08-15` };
  return { desde: `${a}-08-16`, hasta: `${a}-12-15` };
}
