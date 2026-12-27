import type { Modo } from "./modulos";

/**
 * El giro del negocio manda en todo: qué se ve y con qué palabras.
 *
 * Quien vende solo productos no lee «servicio» ni «iguala»; quien vende solo
 * servicios no lee «producto», «existencias» ni «entrega». Los textos del
 * sistema se escriben una vez, para «ambos», y pasan por `decir`.
 * Nunca se le pasa lo que escribió una persona: solo textos del sistema.
 */
export type Solo = "productos" | "servicios";

/** ¿Esto (una entrada de menú, una tarea, una acción) existe en este giro? */
export const cabeEnModo = (solo: Solo | undefined, modo: Modo): boolean => !solo || modo === "ambos" || modo === solo;

export const TIPOS = ["producto", "servicio", "kit", "iguala"] as const;
export type TipoArticulo = (typeof TIPOS)[number];

/** Qué tipos de artículo tienen sentido en cada giro. */
export function tiposDelModo(modo: Modo): TipoArticulo[] {
  if (modo === "productos") return ["producto", "kit"];
  if (modo === "servicios") return ["servicio", "iguala"];
  return [...TIPOS];
}

/** El mismo filtro para una consulta: lo que ya no se vende no se ofrece en ningún lado. */
export const sqlDelModo = (modo: Modo, columna = "tipo"): string => `${columna} IN (${tiposDelModo(modo).map((t) => `'${t}'`).join(", ")})`;

const FRASES: [RegExp, string, string][] = [
  // [lo que dice en «ambos», en productos, en servicios]
  [/productos, servicios, kits (o|e) igualas( mensuales)?/g, "productos y kits", "servicios e igualas mensuales"],
  [/productos, servicios o ambos/g, "productos, servicios o ambos", "productos, servicios o ambos"],
  [/productos (y|o) servicios/g, "productos", "servicios"],
  [/Productos (y|o) servicios/g, "Productos", "Servicios"],
  [/producto o servicio/g, "producto", "servicio"],
  [/Producto o servicio/g, "Producto", "Servicio"],
  [/precios y productos/g, "precios y productos", "precios y servicios"],
  [/contactos y productos/g, "contactos y productos", "contactos y servicios"],
  [/contactos, productos/g, "contactos, productos", "contactos, servicios"],
  [/Nombre, código, código de barras o categoría/g, "Nombre, código, código de barras o categoría", "Nombre, código o categoría"],
  [/nombre, código, código de barras o categoría/g, "nombre, código, código de barras o categoría", "nombre, código o categoría"],
  [/precios, existencias/g, "precios, existencias", "precios"],
  [/precios ni existencias/g, "precios ni existencias", "precios"],
  [/Los precios y la disponibilidad salen únicamente/g, "Los precios y la disponibilidad salen únicamente", "Los precios salen únicamente"],
  [/, descuentos con tope e igualas mensuales/g, " y descuentos con tope", ", descuentos con tope e igualas mensuales"],
  [/ \(p\. ej\. las igualas del mes\)/g, "", " (p. ej. las igualas del mes)"],
  [/ Las igualas no salen: esas se facturan en Ventas › Igualas\./g, "", " Las igualas no salen: esas se facturan en Ventas › Igualas."],
  [/sin emitir, entregas, cuentas/g, "sin emitir, entregas, cuentas", "sin emitir, cuentas"],
  [/ \(el cliente dijo que sí: saca del inventario los productos que lo llevan, y no confirma si no alcanza\)/g, " (el cliente dijo que sí: saca del inventario los productos que lo llevan, y no confirma si no alcanza)", " (el cliente dijo que sí)"],
  [/\(con motivo; si estaba confirmada, la mercancía vuelve\)/g, "(con motivo; si estaba confirmada, la mercancía vuelve)", "(con motivo)"],
  [/gastos, salarios y empleados, igualas, módulos/g, "gastos, salarios y empleados, módulos", "gastos, salarios y empleados, igualas, módulos"],
  [/\(gastos, nomina, igualas, modulos\)/g, "(gastos, nomina, modulos)", "(gastos, nomina, igualas, modulos)"],
  [/ En modo «solo servicios» no se admiten productos y viceversa\./g, "", ""],
  [/\(empresa, servicio, producto, política/g, "(empresa, producto, política", "(empresa, servicio, política"],
  [/ · itbms · inventario\./g, " · itbms · inventario.", " · itbms."],
  [/ crea solo su entrega en Envíos/g, " crea solo su entrega en Envíos", " crea solo su entrega (no aplica en este negocio)"],
  [/, saca el inventario, crea la entrega,/g, ", saca el inventario, crea la entrega,", ","],
  [/, los productos sin foto,/g, ", los productos sin foto,", ","],
  [/, 409 si no alcanza el inventario \(no queda nada a medias\)/g, ", 409 si no alcanza el inventario (no queda nada a medias)", ""],
  [/producto, servicio, kit o iguala mensual/g, "producto o kit", "servicio o iguala mensual"],
  [/\(gastos, salarios, igualas, módulos\)/g, "(gastos, salarios, módulos)", "(gastos, salarios, igualas, módulos)"],
];

/** El mismo texto del sistema, con las palabras de este negocio. */
export function decir(modo: Modo, texto: string): string {
  if (modo === "ambos") return texto;
  let s = texto;
  for (const [de, productos, servicios] of FRASES) s = s.replace(de, modo === "productos" ? productos : servicios);
  return s;
}

/** Ejemplos y pistas de los formularios. */
export interface Ejemplos {
  vendido: string;
  categoria: string;
  unidad: string;
  ficha: string;
  fichaContenido: string;
  fichaPalabras: string;
}
export function ejemplosDe(modo: Modo): Ejemplos {
  return modo === "productos"
    ? { vendido: "p. ej. Caja de tornillos", categoria: "p. ej. Herramientas", unidad: "unidad, caja, par…", ficha: "p. ej. Garantía de los taladros", fichaContenido: "Para qué sirve, medidas o tallas, garantía, cómo se cuida…", fichaPalabras: "taladro, garantía, se dañó, repuesto" }
    : { vendido: "p. ej. Mensualidad de redes", categoria: "p. ej. Redes sociales", unidad: "hora, mes, proyecto…", ficha: "p. ej. Plan mensual de redes sociales", fichaContenido: "Qué incluye, para quién es, cómo se contrata, qué no incluye…", fichaPalabras: "redes, community manager, manejo de instagram" };
}

/** Para las máquinas (bot, asistente, MCP): qué vende y qué no debe nombrar. */
export function loQueVende(modo: Modo): string {
  return modo === "productos"
    ? "Este negocio vende solo productos: no hable de servicios ni de igualas mensuales."
    : modo === "servicios"
      ? "Este negocio vende solo servicios: no hable de inventario, existencias, compras de mercancía ni envíos."
      : "Este negocio vende productos y servicios.";
}
