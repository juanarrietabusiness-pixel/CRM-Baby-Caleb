import type { Empresa } from "../nucleo/empresa";
import type { EntradaMenu, Modulo } from "../nucleo/modulos";
import type { Rol } from "../nucleo/roles";

/**
 * El menú: cinco entradas que cualquiera entiende (Inicio, Chats, Facturar,
 * Clientes, Mi dinero) y lo demás en «Más». Cada puesto ve solo lo que puede
 * abrir. En el menú sencillo, las cinco van con lo esencial y lo demás queda
 * guardado en «Ver todo».
 */
export interface Grupo {
  id: string;
  nombre: string;
  icono: string;
  /** Los módulos (pagina.activo) que encienden esta entrada. */
  activos: string[];
  entradas: EntradaMenu[];
}

/** Entradas de Ajustes que cada rol ve. */
const AJUSTES_POR_ROL: Record<string, Rol[]> = {
  "/ajustes": ["gerencia", "administrador"],
  "/ajustes/usuarios": ["gerencia", "administrador"],
  "/ajustes/conexiones": ["gerencia", "administrador"],
  "/ajustes/cuenta": ["vendedor", "caja", "contador", "gerencia", "administrador"],
  "/ajustes/por-confirmar": ["gerencia", "administrador"],
  "/ajustes/factura-electronica": ["gerencia", "administrador"],
  "/ajustes/bitacora": ["contador", "gerencia", "administrador"],
  "/ajustes/respaldos": ["administrador"],
};

/** Los módulos donde ese puesto no puede ver nada (sus acciones de lectura lo dicen; lo cuida una prueba). */
export const NO_VE: Record<Rol, readonly string[]> = {
  vendedor: ["contabilidad", "gastos", "estadisticas", "compras", "nomina"],
  caja: ["crm", "conocimiento", "estadisticas", "marketing", "nomina"],
  contador: ["crm", "conocimiento", "marketing", "socios"],
  gerencia: [],
  administrador: [],
  agente: [],
};

/** Pantallas sueltas que ese puesto no puede abrir dentro de un módulo que sí ve (las recorre una prueba). */
const NO_ABRE: Partial<Record<Rol, readonly string[]>> = {
  vendedor: ["/bot", "/web/meta", "/web/ajustes", "/marketing/campanas/nueva", "/marketing/correo", "/agente/registro", "/agente/consumo"],
  caja: ["/contabilidad", "/contabilidad/impuestos", "/contabilidad/asientos", "/contabilidad/cuentas", "/agente/registro", "/agente/consumo"],
  contador: ["/facturas/recordar", "/facturas/repetir", "/compras/nueva", "/agente/registro", "/agente/consumo"],
};

export function menuDe(m: Modulo, rol: Rol): EntradaMenu[] {
  if (NO_VE[rol].includes(m.id)) return [];
  if (m.id !== "ajustes") return m.menu.filter((e) => !NO_ABRE[rol]?.includes(e.ruta));
  return m.menu.filter((e) => AJUSTES_POR_ROL[e.ruta]?.includes(rol) ?? true);
}

/** ¿Ese puesto abre esa pantalla? Las de adentro siguen a la del menú que tienen encima. */
export function puedeAbrir(modulo: string, ruta: string, rol: Rol): boolean {
  if (NO_VE[rol].includes(modulo)) return false;
  const bajo = (r: string) => ruta === r || ruta.startsWith(`${r}/`);
  if (NO_ABRE[rol]?.some(bajo)) return false;
  const deAjustes = Object.keys(AJUSTES_POR_ROL).filter(bajo).sort((a, b) => b.length - a.length)[0];
  return !deAjustes || AJUSTES_POR_ROL[deAjustes]!.includes(rol);
}

/** Quien lleva los libros los necesita completos, escoja lo que escoja la empresa. */
export function menuSencillo(emp: Pick<Empresa, "ajustes">, rol: Rol, vista?: "facil" | "avanzado" | null): boolean {
  if (rol === "contador") return false;
  return vista ? vista === "facil" : emp.ajustes.menu?.estilo !== "completo";
}

/** El modo fácil es el mismo interruptor: esconde, nunca apaga. */
export const modoFacil = menuSencillo;

/** Lo esencial de cada una de las cinco (menú sencillo). */
const ESENCIAL = new Set(["/", "/conversaciones", "/facturas/nueva", "/facturas", "/facturas/por-cobrar", "/cobros", "/contactos?f=clientes", "/dinero", "/gastos"]);

export function armarMenu(emp: Empresa, rol: Rol, plataforma: boolean, vista?: "facil" | "avanzado" | null): { principales: Grupo[]; mas: Grupo[]; sencillo: boolean } {
  const sencillo = menuSencillo(emp, rol, vista);
  const mod = new Map(emp.encendidos.filter((m) => menuDe(m, rol).length).map((m) => [m.id, m]));
  const de = (id: string) => (mod.has(id) ? menuDe(mod.get(id)!, rol) : []);
  const usados = new Set<string>();
  const principales: Grupo[] = [];
  const poner = (id: string, nombre: string, icono: string, activos: string[], entradas: EntradaMenu[]) => {
    activos.forEach((a) => usados.add(a));
    principales.push({ id, nombre, icono, activos, entradas: sencillo ? entradas.filter((e) => ESENCIAL.has(e.ruta)) : entradas });
  };
  poner("inicio", "Inicio", "house", ["inicio"], [{ etiqueta: "Inicio", ruta: "/" }]);
  if (mod.has("crm")) poner("crm", "Chats", "messages-square", ["crm"], de("crm"));
  if (mod.has("facturacion")) poner("facturacion", "Facturar", "receipt-text", ["facturacion"], [...(rol === "contador" ? [] : [{ etiqueta: "Nueva factura", ruta: "/facturas/nueva" }]), ...de("facturacion")]);
  if (mod.has("contactos")) poner("contactos", "Clientes", "users", ["contactos"], de("contactos"));
  if (mod.has("contabilidad")) {
    poner("dinero", "Mi dinero", "hand-coins", ["dinero", "gastos", "estadisticas"], [{ etiqueta: "Mi dinero", ruta: "/dinero" }, ...de("gastos"), ...de("estadisticas").map((x) => ({ ...x, etiqueta: "Cómo va el año" }))]);
  }
  const mas: Grupo[] = [...mod.values()]
    .filter((m) => !usados.has(m.id))
    .map((m) => ({ id: m.id, nombre: m.nombre, icono: m.icono, activos: [m.id], entradas: menuDe(m, rol) }));
  if (plataforma && rol === "administrador") mas.unshift({ id: "plataforma", nombre: "Mis clientes del sistema", icono: "building-2", activos: ["plataforma"], entradas: [{ etiqueta: "Todos los negocios", ruta: "/mis-clientes" }, { etiqueta: "Nuevo negocio", ruta: "/mis-clientes/nuevo" }, { etiqueta: "Planes y cobro", ruta: "/mis-clientes/planes" }, { etiqueta: "Piden ayuda", ruta: "/mis-clientes/soporte" }] });
  return { principales, mas, sencillo };
}
