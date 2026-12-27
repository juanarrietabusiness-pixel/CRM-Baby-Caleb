import type { Modo } from "../nucleo/modulos";
import type { TipoFicha } from "./conocimiento";

/**
 * La entrevista: lo que una vendedora nueva preguntaría el primer día, según a
 * qué se dedica el negocio. Cada respuesta se vuelve una ficha en borrador, con
 * las palabras del dueño: aquí no se inventa ni se completa nada.
 */
export interface PreguntaGuia {
  id: string;
  pregunta: string;
  ejemplo: string;
  tipo: TipoFicha;
  titulo: string;
  palabras: string;
}

export const RUBROS = [
  ["tienda", "Tienda o venta de productos", "productos"],
  ["comida", "Restaurante o comida", "productos"],
  ["citas", "Salón, clínica o algo con citas", "servicios"],
  ["taller", "Taller, reparación o servicio a domicilio", "servicios"],
  ["profesional", "Agencia, consultoría o servicio profesional", "servicios"],
  ["otro", "Otro", "ambos"],
] as const;
export type Rubro = (typeof RUBROS)[number][0];
export const esRubro = (x: unknown): x is Rubro => RUBROS.some(([r]) => r === x);
export const rubrosDe = (modo: Modo): [string, string][] => RUBROS.filter(([, , m]) => modo === "ambos" || m === "ambos" || m === modo).map(([r, t]) => [r, t]);

const p = (id: string, tipo: TipoFicha, titulo: string, pregunta: string, ejemplo: string, palabras: string): PreguntaGuia => ({ id, tipo, titulo, pregunta, ejemplo, palabras });

const INICIO = [
  p("quienes", "empresa", "Quiénes somos", "¿Qué hace su negocio y a quién le sirve?", "Somos… Ayudamos a…", "quienes son, que hacen, a que se dedican, que venden, que ofrecen"),
  p("donde", "empresa", "Dónde estamos y en qué horario", "¿Dónde están y en qué horario atienden?", "En… Atendemos de lunes a… Si solo atienden en línea, dígalo.", "donde estan, ubicacion, direccion, horario, a que hora abren, cierran, sabado, domingo"),
  p("diferencia", "empresa", "Por qué escogernos", "¿Por qué le compran a usted y no a otro?", "Lo que sus clientes más le agradecen.", "por que ustedes, diferencia, ventajas, experiencia, confianza"),
];
const FINAL = [
  p("pagos", "politica", "Formas de pago", "¿Cómo le pueden pagar y cuándo se paga?", "Yappy, transferencia… Se paga al… Sin poner montos.", "como pago, forma de pago, yappy, transferencia, tarjeta, efectivo, cuotas, abono"),
  p("garantia", "politica", "Cambios, garantía y cancelaciones", "¿Qué pasa si algo sale mal o el cliente se arrepiente?", "Cambios, garantía, devoluciones o cancelaciones: qué aceptan y en cuántos días.", "cambio, devolucion, garantia, cancelar, reembolso, reclamo"),
  p("frecuente", "pregunta", "Lo que más preguntan", "¿Qué es lo que más le preguntan, y qué contesta usted?", "Escríbalo como lo contesta por WhatsApp.", ""),
];
const PROPIAS: Record<Rubro, PreguntaGuia[]> = {
  tienda: [
    p("envios", "politica", "Envíos y retiro", "¿Hacen envíos? ¿A dónde, cuánto tardan y se puede retirar?", "Enviamos a… Tarda… El costo del envío lo confirma…", "envio, entrega, delivery, a domicilio, retirar, cuanto tarda, provincia, interior"),
    p("escoger", "pregunta", "Cómo escoger", "¿Cómo se escoge bien lo que vende? (talla, medida, modelo)", "Para saber la talla…", "talla, medida, modelo, cual me sirve, tamaño, diferencia entre"),
    p("pedido", "proceso", "Cómo hacer un pedido", "¿Cómo se hace un pedido, paso a paso?", "Primero… después…", "como compro, hacer pedido, apartar, separar, por mayor"),
  ],
  comida: [
    p("pedido", "proceso", "Cómo pedir", "¿Cómo se pide y cuánto tarda en estar listo?", "Por aquí mismo: nos dice… Tarda…", "pedir, ordenar, cuanto tarda, para llevar, domicilio, delivery"),
    p("menu", "pregunta", "Opciones y alérgenos", "¿Qué opciones tienen para dietas o alergias?", "Vegetariano, sin gluten… Si no pueden garantizarlo, dígalo.", "vegetariano, vegano, alergia, gluten, picante, ingredientes"),
    p("reservas", "proceso", "Reservas y eventos", "¿Reciben reservas o pedidos para eventos? ¿Con cuánta anticipación?", "Sí, con… de anticipación.", "reservar, mesa, evento, cumpleaños, catering, encargo"),
  ],
  citas: [
    p("cita", "proceso", "Cómo sacar una cita", "¿Cómo se saca una cita y qué hay que decirle?", "Nos dice el servicio, el día y… Una persona confirma la hora.", "cita, agendar, reservar, turno, disponibilidad, hora"),
    p("tarde", "politica", "Si llega tarde o no puede venir", "¿Qué pasa si el cliente llega tarde o cancela?", "Avise con… de anticipación.", "cancelar cita, cambiar cita, llegar tarde, reprogramar"),
    p("preparar", "pregunta", "Cómo prepararse", "¿Qué debe saber o hacer el cliente antes de venir?", "Venga con… Dura…", "que llevo, como me preparo, cuanto dura, antes de la cita"),
  ],
  taller: [
    p("diagnostico", "proceso", "Cómo es la revisión", "¿Cómo revisan y cómo le dicen al cliente qué tiene?", "Lo trae o vamos… Primero se revisa…", "revision, diagnostico, revisar, presupuesto, que tiene"),
    p("tiempo", "pregunta", "Cuánto tardamos", "¿Cuánto tarda normalmente un trabajo?", "Depende de… Casi siempre…", "cuanto tarda, tiempo, para cuando, urgente, mismo dia"),
    p("zona", "politica", "A dónde vamos", "¿Van a donde el cliente? ¿A qué zonas?", "Vamos a… Fuera de ahí…", "a domicilio, zona, van a mi casa, area, provincia"),
  ],
  profesional: [
    p("proceso", "proceso", "Cómo trabajamos", "¿Cómo es trabajar con ustedes, desde el primer mensaje hasta la entrega?", "Primero conversamos… después…", "como trabajan, proceso, pasos, empezar, como es"),
    p("tiempo", "pregunta", "En cuánto tiempo", "¿En cuánto tiempo entregan o se ven resultados?", "Lo normal es… Depende de…", "cuanto tarda, tiempo, entrega, resultados, cuando"),
    p("necesitan", "pregunta", "Qué necesitamos de usted", "¿Qué le piden al cliente para empezar?", "Sus datos, acceso a…", "que necesitan, requisitos, para empezar, que les doy"),
  ],
  otro: [
    p("proceso", "proceso", "Cómo se compra", "¿Cómo le compran, paso a paso?", "Primero… después…", "como compro, como funciona, pasos, contratar"),
    p("tiempo", "pregunta", "Cuánto tarda", "¿Cuánto tarda lo que usted entrega?", "Lo normal es…", "cuanto tarda, tiempo, entrega, cuando"),
  ],
};
export const preguntasDe = (r: Rubro): PreguntaGuia[] => [...INICIO, ...PROPIAS[r], ...FINAL];
