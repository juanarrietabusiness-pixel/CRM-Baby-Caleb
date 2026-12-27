/**
 * Los módulos (apps) del sistema. Cada uno tiene un interruptor en la empresa:
 * apagado, desaparece del menú, del Inicio, de la API y de las herramientas
 * del agente. Sus datos se quedan donde estaban.
 *
 * `disponible` dice si el módulo ya está construido en esta versión. Los que
 * aún no, salen en Ajustes como "llega en la fase N" y no se pueden encender.
 */
import { cabeEnModo, decir, type Solo } from "./giro";

export type Modo = "productos" | "servicios" | "ambos";

export interface EntradaMenu {
  etiqueta: string;
  ruta: string;
  /** Solo en los negocios que venden esto. */
  solo?: Solo;
}

export interface Modulo {
  id: string;
  nombre: string;
  icono: string;
  descripcion: string;
  fase: 0 | 1 | 2 | 3 | 4;
  disponible: boolean;
  /** No se puede apagar (Inicio, Ajustes). */
  fijo?: boolean;
  /** Solo tiene sentido si el negocio vende productos (inventario, envíos). */
  requiereProductos?: boolean;
  porDefecto: boolean;
  menu: EntradaMenu[];
}

export const MODULOS: readonly Modulo[] = [
  { id: "inicio", nombre: "Inicio", icono: "house", descripcion: "Lo que hay que hacer hoy.", fase: 0, disponible: true, fijo: true, porDefecto: true, menu: [{ etiqueta: "Inicio", ruta: "/" }] },
  {
    id: "contactos", nombre: "Contactos", icono: "users", descripcion: "Clientes, proveedores y socios, con etiquetas y listas que se descargan.",
    fase: 0, disponible: true, porDefecto: true,
    menu: [
      { etiqueta: "Clientes", ruta: "/contactos?f=clientes" },
      { etiqueta: "Todos los contactos", ruta: "/contactos" },
      { etiqueta: "Proveedores", ruta: "/contactos?f=proveedores" },
      { etiqueta: "Listas guardadas", ruta: "/contactos/listas" },
    ],
  },
  {
    id: "articulos", nombre: "Productos y servicios", icono: "package", descripcion: "Lo que vende: productos, servicios, kits e igualas mensuales.",
    fase: 0, disponible: true, porDefecto: true,
    menu: [
      { etiqueta: "Todos", ruta: "/articulos" },
      { etiqueta: "Productos", ruta: "/articulos?tipo=producto", solo: "productos" },
      { etiqueta: "Servicios", ruta: "/articulos?tipo=servicio", solo: "servicios" },
      { etiqueta: "Igualas", ruta: "/articulos?tipo=iguala", solo: "servicios" },
    ],
  },
  {
    id: "ventas", nombre: "Ventas", icono: "handshake", descripcion: "Cotizaciones, ventas confirmadas, descuentos con tope e igualas mensuales.",
    fase: 1, disponible: true, porDefecto: true,
    menu: [
      { etiqueta: "Cotizaciones y ventas", ruta: "/ventas" },
      { etiqueta: "Abiertas", ruta: "/ventas?estado=abiertas" },
      { etiqueta: "Igualas", ruta: "/igualas", solo: "servicios" },
    ],
  },
  {
    id: "facturacion", nombre: "Facturación", icono: "receipt-text", descripcion: "Facturas, notas de crédito, cobros que confirma una persona y cuentas por cobrar.",
    fase: 1, disponible: true, porDefecto: true,
    menu: [
      { etiqueta: "Facturas", ruta: "/facturas" },
      { etiqueta: "Quién debe", ruta: "/facturas/por-cobrar" },
      { etiqueta: "Por cobrar", ruta: "/facturas?vista=por_cobrar" },
      { etiqueta: "Borradores", ruta: "/facturas?vista=borradores" },
      { etiqueta: "Pagos recibidos", ruta: "/cobros" },
      { etiqueta: "Notas de crédito", ruta: "/facturas?vista=notas_credito" },
            { etiqueta: "Recordar pagos", ruta: "/facturas/recordar" },
      { etiqueta: "Repetir", ruta: "/facturas/repetir" },
    ],
  },
  {
    id: "gastos", nombre: "Gastos", icono: "wallet", descripcion: "Facturas de proveedor y gastos, con foto del recibo y categorías fijas.",
    fase: 1, disponible: true, porDefecto: true,
    menu: [
      { etiqueta: "Gastos", ruta: "/gastos" },
      { etiqueta: "Por pagar", ruta: "/gastos?estado=por_pagar" },
    ],
  },
  {
    id: "crm", nombre: "Conversaciones", icono: "messages-square", descripcion: "Chatbot CRM: WhatsApp, Instagram y Facebook, oportunidades y vendedoras.",
    fase: 1, disponible: true, porDefecto: true,
    menu: [
      { etiqueta: "Chats", ruta: "/conversaciones" },
      { etiqueta: "Mías", ruta: "/conversaciones?vista=mias" },
      { etiqueta: "Sin asignar", ruta: "/conversaciones?vista=sin_asignar" },
      { etiqueta: "Oportunidades", ruta: "/oportunidades" },
      { etiqueta: "Mi bot", ruta: "/bot" },
      { etiqueta: "Probar el bot", ruta: "/conversaciones/probar" },
    ],
  },
  {
    id: "conocimiento", nombre: "Conocimiento", icono: "book-open", descripcion: "Lo que el bot sabe, en fichas que usted edita, con reglas duras y pruebas.",
    fase: 1, disponible: true, porDefecto: true,
    menu: [
      { etiqueta: "Fichas", ruta: "/conocimiento" },
      { etiqueta: "Sin respuesta", ruta: "/conocimiento/preguntas" },
      { etiqueta: "Reglas duras", ruta: "/conocimiento/reglas" },
      { etiqueta: "Banco de pruebas", ruta: "/conocimiento/banco" },
      { etiqueta: "Revisión diaria", ruta: "/conocimiento/revision" },
    ],
  },
  {
    id: "contabilidad", nombre: "Contabilidad", icono: "landmark", descripcion: "Se lleva sola: estados, banco y su cuadre, ITBMS y renta del año.",
    fase: 2, disponible: true, porDefecto: true,
    menu: [
      { etiqueta: "Resumen", ruta: "/contabilidad" },
      { etiqueta: "Movimientos del banco", ruta: "/contabilidad/banco" },
      { etiqueta: "Cuadre con el banco", ruta: "/contabilidad/cuadre" },
      { etiqueta: "Impuestos", ruta: "/contabilidad/impuestos" },
      { etiqueta: "Libro diario", ruta: "/contabilidad/asientos" },
      { etiqueta: "Cuentas", ruta: "/contabilidad/cuentas" },
    ],
  },
  {
    id: "estadisticas", nombre: "Estadísticas", icono: "chart-column", descripcion: "Ventas, cobros, gastos y utilidad por mes, lo que más se vende y quién compra.",
    fase: 2, disponible: true, porDefecto: true,
    menu: [{ etiqueta: "El año", ruta: "/estadisticas" }],
  },
  {
    id: "inventario", nombre: "Inventario", icono: "warehouse", descripcion: "Existencias por movimientos, conteos, mermas, bodegas y qué reponer.",
    fase: 3, disponible: true, requiereProductos: true, porDefecto: true,
    menu: [
      { etiqueta: "Existencias", ruta: "/inventario" },
      { etiqueta: "Qué reponer", ruta: "/inventario/reponer" },
      { etiqueta: "Movimientos", ruta: "/inventario/movimientos" },
      { etiqueta: "Bodegas y ajustes", ruta: "/inventario/bodegas" },
    ],
  },
  {
    id: "compras", nombre: "Compras", icono: "shopping-cart", descripcion: "Órdenes de compra a proveedores; al recibir, la mercancía entra al inventario con su costo.",
    fase: 3, disponible: true, requiereProductos: true, porDefecto: true,
    menu: [
      { etiqueta: "Órdenes de compra", ruta: "/compras" },
      { etiqueta: "Abiertas", ruta: "/compras?estado=abiertas" },
      { etiqueta: "Nueva orden", ruta: "/compras/nueva" },
    ],
  },
  {
    id: "envios", nombre: "Envíos", icono: "truck", descripcion: "Calculadora, zonas con su tarifa, repartidores y la ruta del día.",
    fase: 3, disponible: true, requiereProductos: true, porDefecto: true,
    menu: [
      { etiqueta: "Entregas", ruta: "/envios" },
      { etiqueta: "Ruta del día", ruta: "/envios/ruta" },
      { etiqueta: "Zonas y tarifas", ruta: "/envios/zonas" },
      { etiqueta: "Repartidores", ruta: "/envios/repartidores" },
    ],
  },
  {
    id: "web", nombre: "Tienda web", icono: "globe", descripcion: "Pedidos de la tienda en línea por API (bajan el inventario y crean la entrega) y eventos de compra para Meta.",
    fase: 3, disponible: true, porDefecto: false,
    menu: [
      { etiqueta: "Pedidos web", ruta: "/web" },
      { etiqueta: "Eventos a Meta", ruta: "/web/meta" },
      { etiqueta: "Llave y ajustes", ruta: "/web/ajustes" },
    ],
  },
  {
    id: "marketing", nombre: "Marketing", icono: "megaphone", descripcion: "Lo que se mueve, fotos que faltan, correos y difusiones por WhatsApp a sus listas, de a poco.",
    fase: 4, disponible: true, porDefecto: false,
    menu: [
      { etiqueta: "Tablero", ruta: "/marketing" },
      { etiqueta: "Campañas", ruta: "/marketing/campanas" },
      { etiqueta: "Nueva campaña", ruta: "/marketing/campanas/nueva" },
      { etiqueta: "Correo", ruta: "/marketing/correo" },
    ],
  },
  {
    id: "agente", nombre: "Agente", icono: "bot", descripcion: "Un asistente que usa los módulos encendidos con los permisos de quien le habla; lo sensible se aprueba por Telegram.",
    fase: 4, disponible: true, porDefecto: false,
    menu: [
      { etiqueta: "Hablar con el agente", ruta: "/agente" },
      { etiqueta: "Registro", ruta: "/agente/registro" },
      { etiqueta: "Consumo de IA", ruta: "/agente/consumo" },
    ],
  },
  {
    id: "nomina", nombre: "Nómina", icono: "id-card", descripcion: "Planillas quincenales de Panamá: CSS, seguro educativo, ISR, décimo, vacaciones, liquidaciones y adelantos.",
    fase: 4, disponible: true, porDefecto: false,
    menu: [
      { etiqueta: "Planillas", ruta: "/nomina" },
      { etiqueta: "Empleados", ruta: "/nomina/empleados" },
      { etiqueta: "Adelantos", ruta: "/nomina/adelantos" },
      { etiqueta: "Tasas", ruta: "/nomina/ajustes" },
    ],
  },
  {
    id: "socios", nombre: "Socios y puntos", icono: "award", descripcion: "Puntos por lo cobrado, canjes y el programa de vendedores que refieren ventas.",
    fase: 4, disponible: true, porDefecto: false,
    menu: [
      { etiqueta: "Socios", ruta: "/socios" },
      { etiqueta: "Programa", ruta: "/socios/ajustes" },
    ],
  },
  {
    id: "ajustes", nombre: "Ajustes", icono: "settings", descripcion: "Empresa, módulos, usuarios, seguridad y conexiones.", fase: 0, disponible: true, fijo: true, porDefecto: true,
    menu: [
      { etiqueta: "General", ruta: "/ajustes" },
      { etiqueta: "Usuarios", ruta: "/ajustes/usuarios" },
      { etiqueta: "Conexiones", ruta: "/ajustes/conexiones" },
      { etiqueta: "Factura electrónica", ruta: "/ajustes/factura-electronica" },
      { etiqueta: "Mi cuenta y llaves", ruta: "/ajustes/cuenta" },
      { etiqueta: "Por confirmar", ruta: "/ajustes/por-confirmar" },
      { etiqueta: "Bitácora", ruta: "/ajustes/bitacora" },
      { etiqueta: "Respaldos", ruta: "/ajustes/respaldos" },
      { etiqueta: "Soporte", ruta: "/soporte" },
    ],
  },
];

export function moduloPorId(id: string): Modulo | undefined {
  return MODULOS.find((m) => m.id === id);
}

/** En servicios, estas dos hablan de inventario y entregas: se cuentan de otra forma. */
const EN_SERVICIOS: Record<string, string> = {
  web: "Compras hechas en su página, por API, y eventos de compra para Meta.",
  marketing: "Lo que se mueve, correos y difusiones por WhatsApp a sus listas, de a poco.",
};

/** Los módulos que existen para este giro, con sus palabras y solo sus entradas de menú. */
export function modulosDe(modo: Modo): Modulo[] {
  return MODULOS.filter((m) => !(m.requiereProductos && modo === "servicios")).map((m) => ({
    ...m,
    nombre: decir(modo, m.nombre),
    descripcion: (modo === "servicios" && EN_SERVICIOS[m.id]) || decir(modo, m.descripcion),
    menu: m.menu.filter((e) => cabeEnModo(e.solo, modo)),
  }));
}

/** ¿Está encendido este módulo en esta empresa? */
export function estaEncendido(id: string, interruptores: Record<string, boolean>, modo: Modo): boolean {
  const m = moduloPorId(id);
  if (!m || !m.disponible) return false;
  if (m.fijo) return true;
  if (m.requiereProductos && modo === "servicios") return false;
  return interruptores[id] ?? m.porDefecto;
}

export function modulosEncendidos(interruptores: Record<string, boolean>, modo: Modo): Modulo[] {
  return modulosDe(modo).filter((m) => estaEncendido(m.id, interruptores, modo));
}
