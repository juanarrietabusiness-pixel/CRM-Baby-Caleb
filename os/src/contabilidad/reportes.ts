/**
 * Los reportes salen de los asientos, nunca de los documentos: así el
 * estado de resultados, el balance, el cuadre con el banco y los impuestos
 * dicen siempre lo mismo.
 */
import { todos, uno } from "../nucleo/db";
import { CUENTA, esDeudora, type Cuenta } from "./plan";

export interface SaldoCuenta extends Cuenta {
  debe: number;
  haber: number;
  saldo: number;
}

export const ultimoDia = (mes: string) => {
  const [a, m] = mes.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
};
export const diaAntes = (fecha: string) => new Date(Date.parse(`${fecha}T00:00:00Z`) - 86400_000).toISOString().slice(0, 10);

/** Saldos de todas las cuentas entre dos fechas (inclusive). Sin `desde`, desde el principio. */
export async function saldos(db: D1Database, hasta: string, desde = "0000-01-01"): Promise<SaldoCuenta[]> {
  const filas = await todos<Cuenta & { debe: number; haber: number }>(
    db,
    `SELECT c.codigo, c.nombre, c.tipo, c.grupo, c.orden, c.descripcion,
            COALESCE(SUM(l.debe), 0) AS debe, COALESCE(SUM(l.haber), 0) AS haber
     FROM cuentas c LEFT JOIN asiento_lineas l ON l.cuenta = c.codigo AND l.fecha >= ? AND l.fecha <= ?
     GROUP BY c.codigo ORDER BY c.orden`,
    desde,
    hasta,
  );
  return filas.map((f) => ({ ...f, saldo: esDeudora(f.tipo) ? f.debe - f.haber : f.haber - f.debe }));
}

const suma = (xs: { saldo: number }[]) => xs.reduce((s, x) => s + x.saldo, 0);

export interface EstadoResultados {
  desde: string;
  hasta: string;
  ingresos: SaldoCuenta[];
  ventas_netas: number;
  otros_ingresos: SaldoCuenta[];
  total_otros_ingresos: number;
  costos: SaldoCuenta[];
  total_costos: number;
  utilidad_bruta: number;
  gastos: SaldoCuenta[];
  total_gastos: number;
  utilidad: number;
}

export async function estadoResultados(db: D1Database, desde: string, hasta: string): Promise<EstadoResultados> {
  const s = await saldos(db, hasta, desde);
  const ingresos = s.filter((c) => c.grupo === "Ingresos");
  const otros = s.filter((c) => c.grupo === "Otros ingresos");
  const costos = s.filter((c) => c.tipo === "costo");
  const gastos = s.filter((c) => c.tipo === "gasto");
  const ventasNetas = suma(ingresos);
  const totalCostos = suma(costos);
  const totalGastos = suma(gastos);
  const totalOtros = suma(otros);
  return {
    desde,
    hasta,
    ingresos,
    ventas_netas: ventasNetas,
    otros_ingresos: otros,
    total_otros_ingresos: totalOtros,
    costos,
    total_costos: totalCostos,
    utilidad_bruta: ventasNetas - totalCostos,
    gastos,
    total_gastos: totalGastos,
    utilidad: ventasNetas + totalOtros - totalCostos - totalGastos,
  };
}

export interface BalanceGeneral {
  hasta: string;
  activos: SaldoCuenta[];
  total_activos: number;
  pasivos: SaldoCuenta[];
  total_pasivos: number;
  patrimonio: SaldoCuenta[];
  resultado_anios_anteriores: number;
  resultado_del_anio: number;
  total_patrimonio: number;
  /** activos − (pasivos + patrimonio): siempre 0 si la partida doble está bien. */
  diferencia: number;
}

export async function balanceGeneral(db: D1Database, hasta: string): Promise<BalanceGeneral> {
  const s = await saldos(db, hasta);
  const inicioAnio = `${hasta.slice(0, 4)}-01-01`;
  const resultadoTotal = suma(s.filter((c) => c.tipo === "ingreso")) - suma(s.filter((c) => c.tipo === "costo" || c.tipo === "gasto"));
  const delAnio = (await estadoResultados(db, inicioAnio, hasta)).utilidad;
  const activos = s.filter((c) => c.tipo === "activo");
  const pasivos = s.filter((c) => c.tipo === "pasivo");
  const patrimonio = s.filter((c) => c.tipo === "patrimonio");
  const totalPatrimonio = suma(patrimonio) + resultadoTotal;
  return {
    hasta,
    activos,
    total_activos: suma(activos),
    pasivos,
    total_pasivos: suma(pasivos),
    patrimonio,
    resultado_anios_anteriores: resultadoTotal - delAnio,
    resultado_del_anio: delAnio,
    total_patrimonio: totalPatrimonio,
    diferencia: suma(activos) - suma(pasivos) - totalPatrimonio,
  };
}

/** Balance de comprobación: el debe y el haber de todo, que tienen que dar igual. */
export async function comprobacion(db: D1Database, hasta: string) {
  const t = await uno<{ debe: number; haber: number }>(db, "SELECT COALESCE(SUM(debe), 0) AS debe, COALESCE(SUM(haber), 0) AS haber FROM asiento_lineas WHERE fecha <= ?", hasta);
  return { debe: t?.debe ?? 0, haber: t?.haber ?? 0, cuadra: (t?.debe ?? 0) === (t?.haber ?? 0) };
}

// ── El cuadre del mes con el banco ─────────────────────────────────────────
export interface Cuadre {
  mes: string;
  desde: string;
  hasta: string;
  utilidad: number;
  /** De la utilidad al cambio en caja y banco: lo que explica la diferencia. */
  puente: { utilidad: number; itbms: number; por_cobrar: number; por_pagar: number; otros: number; cambio_dinero: number };
  caja: { inicio: number; fin: number };
  banco: { inicio: number; entradas: number; salidas: number; fin: number };
  extracto: { movimientos: number; entradas: number; salidas: number; neto: number; pendientes: number; conciliados: number; ignorados: number; neto_conciliado: number };
  pendientes: { id: string; fecha: string; descripcion: string; monto: number }[];
  en_transito: { linea_id: string; fecha: string; numero: string; concepto: string; monto: number }[];
  saldo_extracto: number | null;
  diferencia_extracto: number | null;
  cuadra: boolean;
  motivos: string[];
}

export async function cuadreBanco(db: D1Database, mes: string, saldoExtracto: number | null = null): Promise<Cuadre> {
  const desde = `${mes}-01`;
  const hasta = ultimoDia(mes);
  const delMes = await saldos(db, hasta, desde);
  const neto = (codigo: string) => {
    const c = delMes.find((x) => x.codigo === codigo);
    return c ? c.debe - c.haber : 0;
  };
  const er = await estadoResultados(db, desde, hasta);
  const cambioDinero = neto(CUENTA.CAJA) + neto(CUENTA.BANCO);
  const itbms = 0 - (neto(CUENTA.ITBMS_PAGADO) + neto(CUENTA.ITBMS_POR_PAGAR));
  const porCobrar = 0 - neto(CUENTA.POR_COBRAR);
  const porPagar = 0 - neto(CUENTA.POR_PAGAR);
  const otros = cambioDinero - er.utilidad - itbms - porCobrar - porPagar;

  const antes = await saldos(db, diaAntes(desde));
  const saldoDe = (xs: SaldoCuenta[], c: string) => xs.find((x) => x.codigo === c)?.saldo ?? 0;
  const bancoMes = delMes.find((x) => x.codigo === CUENTA.BANCO)!;
  const bancoInicio = saldoDe(antes, CUENTA.BANCO);
  const bancoFin = bancoInicio + bancoMes.debe - bancoMes.haber;
  const cajaInicio = saldoDe(antes, CUENTA.CAJA);
  const cajaFin = cajaInicio + neto(CUENTA.CAJA);

  const ext = await uno<{ n: number; entradas: number; salidas: number; pend: number; conc: number; ign: number; neto_conc: number }>(
    db,
    `SELECT COUNT(*) AS n,
            COALESCE(SUM(CASE WHEN monto > 0 AND estado <> 'ignorado' THEN monto END), 0) AS entradas,
            COALESCE(SUM(CASE WHEN monto < 0 AND estado <> 'ignorado' THEN -monto END), 0) AS salidas,
            COUNT(*) FILTER (WHERE estado = 'pendiente') AS pend,
            COUNT(*) FILTER (WHERE estado = 'conciliado') AS conc,
            COUNT(*) FILTER (WHERE estado = 'ignorado') AS ign,
            COALESCE(SUM(CASE WHEN estado = 'conciliado' THEN monto END), 0) AS neto_conc
     FROM banco_movimientos WHERE fecha >= ? AND fecha <= ?`,
    desde,
    hasta,
  );
  const pendientes = await todos<{ id: string; fecha: string; descripcion: string; monto: number }>(
    db,
    "SELECT id, fecha, descripcion, monto FROM banco_movimientos WHERE estado = 'pendiente' AND fecha >= ? AND fecha <= ? ORDER BY fecha",
    desde,
    hasta,
  );
  const enTransito = await todos<{ linea_id: string; fecha: string; numero: string; concepto: string; monto: number }>(
    db,
    `SELECT l.id AS linea_id, l.fecha, a.numero, a.concepto, l.debe - l.haber AS monto
     FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
     WHERE l.cuenta = '1102' AND a.tipo = 'asiento' AND a.revertido = 0 AND l.fecha >= ? AND l.fecha <= ?
       AND NOT EXISTS (SELECT 1 FROM banco_movimientos b WHERE b.linea_id = l.id)
       AND NOT EXISTS (SELECT 1 FROM banco_lineas b WHERE b.linea_id = l.id)
     ORDER BY l.fecha`,
    desde,
    hasta,
  );
  const motivos: string[] = [];
  if (!ext?.n) motivos.push("No se ha cargado el extracto del banco de este mes.");
  if (pendientes.length) motivos.push(`${pendientes.length} movimiento${pendientes.length === 1 ? "" : "s"} del banco sin conciliar.`);
  if (enTransito.length) motivos.push(`${enTransito.length} partida${enTransito.length === 1 ? "" : "s"} de los libros que no aparece${enTransito.length === 1 ? "" : "n"} en el banco.`);
  const difExtracto = saldoExtracto === null ? null : saldoExtracto - bancoFin;
  if (difExtracto) motivos.push("El saldo que dice el banco no es igual al de los libros.");
  return {
    mes,
    desde,
    hasta,
    utilidad: er.utilidad,
    puente: { utilidad: er.utilidad, itbms, por_cobrar: porCobrar, por_pagar: porPagar, otros, cambio_dinero: cambioDinero },
    caja: { inicio: cajaInicio, fin: cajaFin },
    banco: { inicio: bancoInicio, entradas: bancoMes.debe, salidas: bancoMes.haber, fin: bancoFin },
    extracto: {
      movimientos: ext?.n ?? 0,
      entradas: ext?.entradas ?? 0,
      salidas: ext?.salidas ?? 0,
      neto: (ext?.entradas ?? 0) - (ext?.salidas ?? 0),
      pendientes: ext?.pend ?? 0,
      conciliados: ext?.conc ?? 0,
      ignorados: ext?.ign ?? 0,
      neto_conciliado: ext?.neto_conc ?? 0,
    },
    pendientes,
    en_transito: enTransito,
    saldo_extracto: saldoExtracto,
    diferencia_extracto: difExtracto,
    cuadra: motivos.length === 0,
    motivos,
  };
}

// ── ITBMS del mes ──────────────────────────────────────────────────────────
export interface ItbmsMes {
  periodo: string;
  ventas: { impuesto: string; base: number; itbms: number }[];
  ventas_gravadas: number;
  ventas_exentas: number;
  debito: number;
  credito: number;
  a_pagar: number;
  pagado: { asiento_id: string; numero: string; fecha: string } | null;
}

export async function itbmsMes(db: D1Database, periodo: string): Promise<ItbmsMes> {
  const desde = `${periodo}-01`;
  const hasta = ultimoDia(periodo);
  const ventas = await todos<{ impuesto: string; base: number; itbms: number }>(
    db,
    `SELECT l.impuesto,
            SUM(CASE WHEN f.tipo = 'factura' THEN l.base ELSE -l.base END) AS base,
            SUM(CASE WHEN f.tipo = 'factura' THEN l.itbms ELSE -l.itbms END) AS itbms
     FROM lineas l JOIN facturas f ON f.id = l.documento_id
     WHERE f.estado = 'publicada' AND f.fecha >= ? AND f.fecha <= ?
     GROUP BY l.impuesto ORDER BY l.impuesto`,
    desde,
    hasta,
  );
  const mov = async (cuenta: string) =>
    (await uno<{ d: number; h: number }>(
      db,
      `SELECT COALESCE(SUM(l.debe), 0) AS d, COALESCE(SUM(l.haber), 0) AS h FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
       WHERE l.cuenta = ? AND l.fecha >= ? AND l.fecha <= ? AND a.origen_tipo <> 'itbms'`,
      cuenta,
      desde,
      hasta,
    )) ?? { d: 0, h: 0 };
  const d = await mov(CUENTA.ITBMS_POR_PAGAR);
  const c = await mov(CUENTA.ITBMS_PAGADO);
  const pagado = await uno<{ asiento_id: string; numero: string; fecha: string }>(
    db,
    "SELECT id AS asiento_id, numero, fecha FROM asientos WHERE origen_tipo = 'itbms' AND origen_id = ? AND tipo = 'asiento' AND revertido = 0",
    periodo,
  );
  const debito = d.h - d.d;
  const credito = c.d - c.h;
  return {
    periodo,
    ventas,
    ventas_gravadas: ventas.filter((v) => v.impuesto !== "exento").reduce((s, v) => s + v.base, 0),
    ventas_exentas: ventas.filter((v) => v.impuesto === "exento").reduce((s, v) => s + v.base, 0),
    debito,
    credito,
    a_pagar: debito - credito,
    pagado,
  };
}

// ── Renta del año (estimado) ───────────────────────────────────────────────
/**
 * Impuesto sobre la renta de Panamá. Fuente: Código Fiscal de Panamá,
 * art. 699 (personas jurídicas: 25 % de la renta neta gravable; con ingresos
 * gravables de más de B/. 1 500 000, lo mayor entre eso y el 25 % del 4.67 %
 * de los ingresos — el CAIR) y art. 700 (personas naturales: 0 % hasta
 * B/. 11 000; 15 % sobre el excedente hasta B/. 50 000; B/. 5 850 más 25 %
 * sobre el excedente de B/. 50 000), según la Ley 8 de 2010.
 *
 * Es un ESTIMADO con lo que está en el sistema: no incluye deducciones
 * personales, arrastre de pérdidas, gastos no deducibles ni créditos. La
 * declaración la revisa y la presenta el contador.
 */
export const RENTA = {
  juridica: { tasa_bp: 2500, cair_umbral: 150_000_000, cair_presuncion_bp: 467 },
  natural: { exento_hasta: 1_100_000, tramo1_hasta: 5_000_000, tramo1_bp: 1500, tramo2_fijo: 585_000, tramo2_bp: 2500 },
} as const;
export const FUENTE_RENTA = "Código Fiscal de Panamá, arts. 699 y 700 (Ley 8 de 2010)";

export type Contribuyente = "juridica" | "natural";

export interface Renta {
  anio: string;
  contribuyente: Contribuyente;
  ingresos: number;
  costos_gastos: number;
  renta_neta: number;
  impuesto: number;
  metodo: string;
  detalle: string[];
  fuente: string;
  hasta: string;
}

const pct = (centavos: number, bp: number) => Math.round((centavos * bp) / 10_000);

export function calcularRenta(contribuyente: Contribuyente, ingresos: number, costosGastos: number) {
  const rentaNeta = Math.max(0, ingresos - costosGastos);
  const detalle: string[] = [];
  if (contribuyente === "juridica") {
    const normal = pct(rentaNeta, RENTA.juridica.tasa_bp);
    detalle.push("Persona jurídica: 25 % de la renta neta gravable.");
    if (ingresos > RENTA.juridica.cair_umbral) {
      const cair = pct(pct(ingresos, RENTA.juridica.cair_presuncion_bp), RENTA.juridica.tasa_bp);
      detalle.push("Ingresos de más de B/. 1 500 000: se compara con el CAIR (25 % del 4.67 % de los ingresos) y se toma el mayor.");
      return cair > normal ? { renta_neta: rentaNeta, impuesto: cair, metodo: "CAIR", detalle } : { renta_neta: rentaNeta, impuesto: normal, metodo: "Tradicional", detalle };
    }
    return { renta_neta: rentaNeta, impuesto: normal, metodo: "Tradicional", detalle };
  }
  const n = RENTA.natural;
  let impuesto = 0;
  if (rentaNeta <= n.exento_hasta) detalle.push("Persona natural: hasta B/. 11 000 no paga.");
  else if (rentaNeta <= n.tramo1_hasta) {
    impuesto = pct(rentaNeta - n.exento_hasta, n.tramo1_bp);
    detalle.push("Persona natural: 15 % sobre lo que pasa de B/. 11 000.");
  } else {
    impuesto = n.tramo2_fijo + pct(rentaNeta - n.tramo1_hasta, n.tramo2_bp);
    detalle.push("Persona natural: B/. 5 850 más 25 % sobre lo que pasa de B/. 50 000.");
  }
  return { renta_neta: rentaNeta, impuesto, metodo: "Tabla de personas naturales", detalle };
}

export async function rentaAnio(db: D1Database, anio: string, contribuyente: Contribuyente, hoy: string): Promise<Renta> {
  const finAnio = `${anio}-12-31`;
  // Todo lo asentado del año; «hasta» dice hasta qué día va corrido si el año no ha terminado.
  const er = await estadoResultados(db, `${anio}-01-01`, finAnio);
  const hasta = hoy >= `${anio}-01-01` && hoy < finAnio ? hoy : finAnio;
  const ingresos = er.ventas_netas + er.total_otros_ingresos;
  const costosGastos = er.total_costos + er.total_gastos;
  const r = calcularRenta(contribuyente, ingresos, costosGastos);
  return { anio, contribuyente, ingresos, costos_gastos: costosGastos, ...r, fuente: FUENTE_RENTA, hasta };
}
