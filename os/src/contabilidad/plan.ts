/**
 * El catálogo de cuentas fijo (migración 0004) y las reglas que deciden en
 * qué cuenta cae cada cosa. Nadie escoge cuentas en el panel: una categoría
 * de gasto, un método de cobro o el tipo de artículo ya dicen la cuenta.
 */
export const CUENTA = {
  CAJA: "1101",
  BANCO: "1102",
  POR_COBRAR: "1110",
  ITBMS_PAGADO: "1120",
  INVENTARIO: "1130",
  POR_PAGAR: "2101",
  ITBMS_POR_PAGAR: "2110",
  RENTA_POR_PAGAR: "2120",
  CAPITAL: "3101",
  APORTES: "3102",
  UTILIDADES_RETENIDAS: "3201",
  VENTAS_PRODUCTOS: "4101",
  INGRESOS_SERVICIOS: "4102",
  DEVOLUCIONES: "4190",
  OTROS_INGRESOS: "4201",
  COSTO_MERCANCIA: "5101",
  MERMAS: "5102",
  OTROS_GASTOS: "6199",
  ADELANTOS: "1140",
  CUOTAS_POR_PAGAR: "2130",
  ISR_RETENIDO: "2135",
  SUELDOS_POR_PAGAR: "2140",
  DECIMO_POR_PAGAR: "2150",
  OTROS_PASIVOS: "2190",
  SUELDOS: "6201",
  CUOTAS_PATRONALES: "6202",
  DECIMO_GASTO: "6203",
  PRESTACIONES: "6204",
} as const;

export type TipoCuenta = "activo" | "pasivo" | "patrimonio" | "ingreso" | "costo" | "gasto";

export interface Cuenta {
  codigo: string;
  nombre: string;
  tipo: TipoCuenta;
  grupo: string;
  orden: number;
  descripcion: string;
}

/** Las cuentas de saldo deudor (activo, costo y gasto) suben con el debe. */
export const esDeudora = (t: TipoCuenta) => t === "activo" || t === "costo" || t === "gasto";

/** Categoría de gasto → cuenta. */
const CUENTA_GASTO: Record<string, string> = {
  alquiler: "6101",
  servicios_publicos: "6102",
  internet_telefono: "6103",
  honorarios: "6104",
  publicidad: "6105",
  software: "6106",
  transporte: "6107",
  comidas: "6108",
  materiales: "6109",
  mantenimiento: "6110",
  impuestos_tasas: "6111",
  bancarios: "6112",
  seguros: "6113",
  // Sin el módulo de inventario, la mercancía comprada va directo al costo.
  mercancia: CUENTA.COSTO_MERCANCIA,
  // Con inventario, la compra recibida (Compras) entra al inventario y pasa
  // al costo solo cuando se vende.
  inventario: CUENTA.INVENTARIO,
  otros: CUENTA.OTROS_GASTOS,
};
export const cuentaDeGasto = (categoria: string) => CUENTA_GASTO[categoria] ?? CUENTA.OTROS_GASTOS;

/** Método de pago → cuenta de dinero: el efectivo a Caja; lo demás pasa por el banco. */
export const cuentaDeDinero = (metodo: string) => (metodo === "efectivo" ? CUENTA.CAJA : CUENTA.BANCO);

/** Tipo de artículo → cuenta de ingreso. Sin artículo, según el modo de la empresa. */
export function cuentaDeIngreso(tipoArticulo: string | null, modo: string): string {
  if (tipoArticulo === "producto" || tipoArticulo === "kit") return CUENTA.VENTAS_PRODUCTOS;
  if (tipoArticulo === "servicio" || tipoArticulo === "iguala") return CUENTA.INGRESOS_SERVICIOS;
  return modo === "productos" ? CUENTA.VENTAS_PRODUCTOS : CUENTA.INGRESOS_SERVICIOS;
}

export const NOMBRE_ORIGEN: Record<string, string> = {
  factura: "Factura",
  nota_credito: "Nota de crédito",
  cobro: "Cobro",
  gasto: "Gasto",
  manual: "Asiento manual",
  saldo_inicial: "Saldo inicial",
  banco: "Banco",
  itbms: "Pago de ITBMS",
  inventario: "Inventario",
};
