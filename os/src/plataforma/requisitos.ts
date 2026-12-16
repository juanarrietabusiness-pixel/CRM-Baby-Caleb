/**
 * Lo que se necesita para poner a andar una empresa nueva. Sale en el último
 * paso del asistente y en el README del paquete de copia. Sin datos de nadie:
 * solo qué hace falta, quién lo consigue y cuánto cuesta (aproximado, USD).
 */
export interface Requisito {
  n: number;
  titulo: string;
  detalle: string;
  quien: string;
  costo?: string;
  icono: string;
}

export const REQUISITOS: readonly Requisito[] = [
  { n: 1, icono: "building-2", titulo: "Datos fiscales", quien: "El dueño", detalle: "Nombre legal, RUC y DV, dirección y teléfono. Van en cotizaciones y facturas." },
  { n: 2, icono: "image", titulo: "Logo y color", quien: "El dueño", detalle: "Logo en PNG o SVG (fondo transparente) y el color principal de la marca." },
  { n: 3, icono: "users", titulo: "Quién usa el sistema", quien: "El dueño", detalle: "Nombre, correo y puesto de cada persona (Vendedor, Caja, Contador, Gerencia, Administrador)." },
  { n: 4, icono: "smartphone", titulo: "App de verificación", quien: "Gerencia y Administrador", costo: "gratis", detalle: "Google Authenticator, Microsoft Authenticator o 1Password en el teléfono, para el código de 6 dígitos." },
  { n: 5, icono: "package", titulo: "Lista de productos o servicios", quien: "El dueño", detalle: "Nombre, precio sin ITBMS y si lleva ITBMS. Se cargan aquí o por MCP." },
  { n: 6, icono: "users", titulo: "Lista de clientes (opcional)", quien: "El dueño", detalle: "Si ya tiene clientes en Excel: nombre, celular, correo, RUC." },
  { n: 7, icono: "cloud", titulo: "Cuenta de Cloudflare", quien: "La agencia", costo: "≈ $0 a $5/mes", detalle: "Donde vive el sistema. Una base de datos propia por empresa." },
  { n: 8, icono: "globe", titulo: "Subdominio", quien: "La agencia", detalle: "Lo pone el sistema solo al desplegar: empresacrm.juancitoads.com." },
  { n: 9, icono: "messages-square", titulo: "WhatsApp, Instagram y Facebook", quien: "El dueño (inicia sesión)", costo: "API oficial: por conversación", detalle: "Llega en la fase 1. WhatsApp por QR (alterno) o por la API oficial de Meta." },
  { n: 10, icono: "receipt-text", titulo: "Factura electrónica (PAC)", quien: "El dueño firma con el PAC", costo: "según el PAC", detalle: "Llega en la fase 2. Contrato con Factura Fácil u otro PAC autorizado por la DGI." },
  { n: 11, icono: "brain", titulo: "Llave de IA", quien: "El dueño", costo: "≈ $1 a $10/mes", detalle: "Llega con el chatbot (fase 1) y el agente (fase 4). La llave es del negocio." },
  { n: 12, icono: "send", titulo: "Telegram para avisos", quien: "Gerencia", costo: "gratis", detalle: "Para recibir avisos de cobros y aprobaciones en el teléfono." },
];
