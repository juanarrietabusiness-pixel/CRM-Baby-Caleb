import type { Empresa } from "../nucleo/empresa";
import { moduloEncendido } from "../nucleo/empresa";
import type { Rol } from "../nucleo/roles";

/**
 * La Guía: buscar una tarea con sus propias palabras y que le diga dónde se
 * hace. Cada tarea apunta a una pantalla (ruta) y a la herramienta de MCP que
 * hace lo mismo.
 */
export interface Tarea {
  titulo: string;
  como: string;
  ruta: string;
  modulo: string;
  herramienta?: string;
  palabras: string;
  /** Roles para los que es de lo más usado ("En su puesto lo que más se usa"). */
  frecuentePara?: Rol[];
  roles?: Rol[];
}

export const TAREAS: readonly Tarea[] = [
  { titulo: "Crear un cliente", como: "Contactos › Nuevo. Escriba el nombre real y marque «Es cliente».", ruta: "/contactos/nuevo?cliente=1", modulo: "contactos", herramienta: "contactos_crear", palabras: "cliente nuevo agregar registrar persona comprador alta", frecuentePara: ["vendedor", "caja", "gerencia"] },
  { titulo: "Crear un proveedor", como: "Contactos › Nuevo y marque «Es proveedor».", ruta: "/contactos/nuevo?proveedor=1", modulo: "contactos", herramienta: "contactos_crear", palabras: "proveedor suplidor nuevo compras", frecuentePara: ["contador"] },
  { titulo: "Buscar un contacto", como: "Ctrl K y escriba el nombre, el celular o el RUC.", ruta: "/contactos", modulo: "contactos", herramienta: "contactos_buscar", palabras: "buscar encontrar cliente celular telefono ruc", frecuentePara: ["vendedor", "caja"] },
  { titulo: "Etiquetar contactos", como: "Abra el contacto y escriba sus etiquetas (separadas por coma).", ruta: "/contactos", modulo: "contactos", herramienta: "contactos_actualizar", palabras: "etiqueta grupo segmentar clasificar vip" },
  { titulo: "Guardar una lista de contactos", como: "Filtre en Contactos y toque «Guardar como lista».", ruta: "/contactos/listas", modulo: "contactos", herramienta: "listas_guardar", palabras: "lista guardar segmento filtro audiencia" },
  { titulo: "Descargar contactos en Excel", como: "En Contactos, toque «Descargar» (CSV que abre en Excel).", ruta: "/contactos", modulo: "contactos", herramienta: "contactos_exportar", palabras: "descargar exportar excel csv bajar lista", frecuentePara: ["gerencia", "contador"] },
  { titulo: "Crear un producto", como: "Productos y servicios › Nuevo, tipo Producto. El precio va sin ITBMS.", ruta: "/articulos/nuevo?tipo=producto", modulo: "articulos", herramienta: "articulos_crear", palabras: "producto nuevo articulo catalogo precio agregar", frecuentePara: ["gerencia", "administrador"] },
  { titulo: "Crear un servicio", como: "Productos y servicios › Nuevo, tipo Servicio.", ruta: "/articulos/nuevo?tipo=servicio", modulo: "articulos", herramienta: "articulos_crear", palabras: "servicio nuevo tarifa honorarios", frecuentePara: ["gerencia", "administrador"] },
  { titulo: "Crear una iguala mensual", como: "Productos y servicios › Nuevo, tipo Iguala mensual.", ruta: "/articulos/nuevo?tipo=iguala", modulo: "articulos", herramienta: "articulos_crear", palabras: "iguala mensual suscripcion fee recurrente retainer" },
  { titulo: "Cambiar un precio", como: "Abra el producto o servicio y cambie el precio (sin ITBMS).", ruta: "/articulos", modulo: "articulos", herramienta: "articulos_actualizar", palabras: "precio cambiar subir bajar tarifa" },
  { titulo: "Encender o apagar un módulo", como: "Ajustes › elija el módulo en la columna › interruptor de arriba.", ruta: "/ajustes", modulo: "ajustes", herramienta: "modulos_cambiar", palabras: "modulo apagar encender activar desactivar app ocultar", roles: ["administrador"], frecuentePara: ["administrador"] },
  { titulo: "Cambiar a productos, servicios o ambos", como: "Ajustes › General › Modo de la empresa.", ruta: "/ajustes", modulo: "ajustes", herramienta: "empresa_cambiar_modo", palabras: "modo productos servicios ambos tipo negocio", roles: ["administrador"] },
  { titulo: "Cambiar logo y colores", como: "Ajustes › General › Marca.", ruta: "/ajustes", modulo: "ajustes", herramienta: "empresa_actualizar", palabras: "logo color marca colores imagen", roles: ["gerencia", "administrador"] },
  { titulo: "Datos de la empresa (RUC y DV)", como: "Ajustes › General › Datos de la empresa.", ruta: "/ajustes", modulo: "ajustes", herramienta: "empresa_actualizar", palabras: "ruc dv nombre direccion telefono correo empresa datos fiscales", roles: ["gerencia", "administrador"] },
  { titulo: "Agregar un usuario", como: "Ajustes › Usuarios › Nuevo, con su rol.", ruta: "/ajustes/usuarios", modulo: "ajustes", herramienta: "usuarios_crear", palabras: "usuario empleado vendedora acceso cuenta rol permiso nuevo", roles: ["administrador"], frecuentePara: ["administrador"] },
  { titulo: "Activar la verificación en dos pasos", como: "Ajustes › Mi cuenta › Verificación en dos pasos.", ruta: "/ajustes/cuenta", modulo: "ajustes", palabras: "2fa dos pasos seguridad codigo autenticador google", frecuentePara: ["gerencia", "administrador"] },
  { titulo: "Conectar Claude u otra IA (MCP)", como: "Ajustes › Mi cuenta y llaves › Crear llave. Copie la URL de MCP y la llave.", ruta: "/ajustes/cuenta", modulo: "ajustes", herramienta: "llaves_crear", palabras: "mcp claude ia llave api conectar agente integracion" },
  { titulo: "Aprobar lo que pidió la IA", como: "Ajustes › Por confirmar.", ruta: "/ajustes/por-confirmar", modulo: "ajustes", herramienta: "por_confirmar_listar", palabras: "aprobar confirmar pendiente ia agente sensible autorizar", roles: ["gerencia", "administrador"], frecuentePara: ["gerencia"] },
  { titulo: "Ver quién cambió algo", como: "Ajustes › Bitácora (o el botón Bitácora de cada ficha).", ruta: "/ajustes/bitacora", modulo: "ajustes", herramienta: "bitacora_ver", palabras: "bitacora historial quien cambio auditoria registro", roles: ["contador", "gerencia", "administrador"], frecuentePara: ["contador"] },
  { titulo: "Respaldar la información", como: "Ajustes › Respaldos › Respaldar ahora. Se respalda solo cada día.", ruta: "/ajustes/respaldos", modulo: "ajustes", herramienta: "respaldos_hacer", palabras: "respaldo backup copia seguridad restaurar", roles: ["administrador"] },
  { titulo: "Hacer una cotización", como: "Ventas › Nueva cotización. Escoja el cliente y agregue las líneas.", ruta: "/ventas/nueva", modulo: "ventas", herramienta: "ventas_crear", palabras: "cotizacion presupuesto proforma venta nueva oferta", frecuentePara: ["vendedor"] },
  { titulo: "Pasar una cotización a factura", como: "Abra la venta confirmada y toque «Facturar». Queda en borrador.", ruta: "/ventas", modulo: "ventas", herramienta: "ventas_facturar", palabras: "facturar venta cotizacion convertir pasar factura" },
  { titulo: "Dar de alta la iguala de un cliente", como: "Ventas › Igualas › Nueva: cliente, servicio y desde qué mes.", ruta: "/igualas/nueva", modulo: "ventas", herramienta: "igualas_crear", palabras: "iguala mensual cliente fee recurrente retainer alta contrato", roles: ["gerencia", "administrador"] },
  { titulo: "Facturar las igualas del mes", como: "Ventas › Igualas › Facturar un mes. Salen en borrador; revíselas y publíquelas juntas.", ruta: "/igualas", modulo: "ventas", herramienta: "igualas_facturar_mes", palabras: "facturar igualas mes mensual lote todas recurrente", frecuentePara: ["gerencia"] },
  { titulo: "Hacer una factura", como: "Facturación › Nueva. Se guarda en borrador hasta que la publique.", ruta: "/facturas/nueva", modulo: "facturacion", herramienta: "facturas_crear_borrador", palabras: "factura nueva emitir comprobante cobrar", frecuentePara: ["caja", "gerencia"] },
  { titulo: "Publicar una factura", como: "Abra el borrador y toque «Publicar». Recibe su número y ya no cambia.", ruta: "/facturas?vista=borradores", modulo: "facturacion", herramienta: "facturas_publicar", palabras: "publicar emitir numerar confirmar factura" },
  { titulo: "Corregir una factura publicada", como: "Abra la factura › Nota de crédito (por todo o por un monto). Si nadie la ha pagado, también se puede anular con motivo.", ruta: "/facturas", modulo: "facturacion", herramienta: "facturas_nota_credito", palabras: "corregir error nota credito anular devolver cambiar factura publicada", roles: ["caja", "contador", "gerencia", "administrador"] },
  { titulo: "Registrar un pago de un cliente", como: "Facturación › Por cobrar › abra la factura › Registrar cobro.", ruta: "/facturas?vista=por_cobrar", modulo: "facturacion", herramienta: "cobros_registrar", palabras: "pago cobro abono registrar recibo transferencia yappy efectivo", frecuentePara: ["vendedor", "caja"] },
  { titulo: "Validar un cobro", como: "Facturación › Cobros › Por validar. Valide solo si el dinero ya está en la cuenta.", ruta: "/cobros", modulo: "facturacion", herramienta: "cobros_validar", palabras: "validar aprobar cobro pago confirmar dinero llego", roles: ["caja", "gerencia", "administrador"], frecuentePara: ["caja"] },
  { titulo: "Ver quién debe", como: "Facturación › Quién debe: saldo por cliente y por antigüedad.", ruta: "/facturas/por-cobrar", modulo: "facturacion", herramienta: "facturas_por_cobrar", palabras: "deuda debe cobrar saldo pendiente cartera vencido", frecuentePara: ["gerencia", "caja"] },
  { titulo: "Imprimir o mandar una factura en PDF", como: "Abra la factura › Imprimir (en el teléfono: Compartir › Guardar como PDF).", ruta: "/facturas", modulo: "facturacion", palabras: "imprimir pdf descargar enviar factura documento" },
  { titulo: "Registrar un gasto", como: "Gastos › Nuevo. Adjunte la foto del recibo.", ruta: "/gastos/nuevo", modulo: "gastos", herramienta: "gastos_registrar", palabras: "gasto compra recibo pago proveedor factura proveedor egreso", frecuentePara: ["contador", "caja"] },
  { titulo: "Cerrar un mes", como: "Ajustes › General › Cierre de mes. Después nadie cambia nada de esas fechas.", ruta: "/ajustes", modulo: "ajustes", herramienta: "periodo_cerrar", palabras: "cierre mes cerrar periodo bloquear fecha contabilidad", roles: ["contador", "gerencia", "administrador"], frecuentePara: ["contador"] },
  { titulo: "Frenar la IA de golpe", como: "Ajustes › General › Freno de emergencia. La IA y el bot dejan de escribir hasta que lo suelte.", ruta: "/ajustes", modulo: "ajustes", herramienta: "sistema_freno", palabras: "freno emergencia parar detener ia agente bot apagar", roles: ["gerencia", "administrador"] },
  { titulo: "Anotar una llamada o una tarea", como: "En la ficha, abajo: escriba en el hilo y elija Nota, Llamada o Tarea.", ruta: "/contactos", modulo: "contactos", herramienta: "notas_agregar", palabras: "nota llamada tarea recordatorio actividad seguimiento", frecuentePara: ["vendedor"] },
  { titulo: "Ver y contestar las conversaciones", como: "Conversaciones. Si usted responde, el bot se calla en esa conversación.", ruta: "/conversaciones", modulo: "crm", herramienta: "conversaciones_buscar", palabras: "chat whatsapp instagram facebook mensajes clientes responder contestar bandeja", frecuentePara: ["vendedor", "gerencia"] },
  { titulo: "Tomar una conversación del bot", como: "Abra la conversación › «Tomarla yo». Para devolverla, «Devolver al bot».", ruta: "/conversaciones?vista=bot", modulo: "crm", herramienta: "conversaciones_tomar", palabras: "tomar atender quitar bot humano persona devolver" },
  { titulo: "Asignar una conversación a una vendedora", como: "Abra la conversación › Asignar.", ruta: "/conversaciones?vista=sin_asignar", modulo: "crm", herramienta: "conversaciones_asignar", palabras: "asignar repartir vendedora pasar conversacion", roles: ["gerencia", "administrador"] },
  { titulo: "Mandar una cotización o factura por el chat", como: "Abra la conversación › Mandar un documento. Le llega un enlace para verla e imprimirla.", ruta: "/conversaciones", modulo: "crm", herramienta: "conversaciones_enviar_documento", palabras: "mandar enviar cotizacion factura chat whatsapp enlace pdf" },
  { titulo: "Ver las oportunidades de venta", como: "Conversaciones › Oportunidades. Muévalas de etapa y ciérrelas como ganadas o perdidas.", ruta: "/oportunidades", modulo: "crm", herramienta: "oportunidades_buscar", palabras: "oportunidad prospecto lead embudo pipeline negociacion ganada perdida", frecuentePara: ["vendedor"] },
  { titulo: "Probar el bot", como: "Conversaciones › Probar el bot. No le llega nada a ningún cliente.", ruta: "/conversaciones/probar", modulo: "crm", herramienta: "bot_probar", palabras: "probar bot ensayar que contesta simular" },
  { titulo: "Enseñarle algo al bot", como: "Conocimiento › Nueva ficha. Sin precios: esos salen del catálogo.", ruta: "/conocimiento/nueva", modulo: "conocimiento", herramienta: "conocimiento_crear", palabras: "ensenar bot ficha conocimiento informacion saber responder preguntas frecuentes", roles: ["gerencia", "administrador"] },
  { titulo: "Contestar lo que el bot no supo", como: "Conocimiento › Sin respuesta › Responder: se crea una ficha y el bot ya sabe.", ruta: "/conocimiento/preguntas", modulo: "conocimiento", herramienta: "preguntas_listar", palabras: "no supo sin respuesta preguntas pendientes bot", frecuentePara: ["gerencia"] },
  { titulo: "Poner una regla que el bot no se salta", como: "Conocimiento › Reglas duras.", ruta: "/conocimiento/reglas", modulo: "conocimiento", herramienta: "reglas_listar", palabras: "regla prohibido nunca decir siempre pasar persona", roles: ["gerencia", "administrador"] },
  { titulo: "Correr el banco de pruebas del bot", como: "Conocimiento › Banco de pruebas › Correr.", ruta: "/conocimiento/banco", modulo: "conocimiento", herramienta: "banco_correr", palabras: "banco pruebas test revisar bot fallas" },
  { titulo: "Conectar WhatsApp, Instagram o Facebook", como: "Ajustes › Conexiones › Agregar un canal. Empieza simulado; con los datos de Meta, páselo a real.", ruta: "/ajustes/conexiones", modulo: "ajustes", herramienta: "canales_listar", palabras: "conectar whatsapp instagram facebook meta canal qr api webhook token", roles: ["gerencia", "administrador"] },
  { titulo: "Cambiar el trato o el cerebro del bot", como: "Ajustes › Conexiones › El bot: trato, descripción y la llave de Claude.", ruta: "/ajustes/conexiones", modulo: "crm", herramienta: "bot_ajustes", palabras: "bot trato usted tu claude anthropic llave cerebro ia modelo", roles: ["gerencia", "administrador"] },
  { titulo: "Recibir los avisos en Telegram", como: "Ajustes › Mi cuenta › Vincular mi Telegram.", ruta: "/ajustes/cuenta#telegram", modulo: "ajustes", herramienta: "telegram_codigo", palabras: "telegram avisos notificaciones celular vincular" },
  { titulo: "Ver la utilidad del mes", como: "Contabilidad › Resumen: estado de resultados y balance, que se llevan solos.", ruta: "/contabilidad", modulo: "contabilidad", herramienta: "contabilidad_estado_resultados", palabras: "utilidad ganancia perdida estado resultados pyg p&l balance cuanto gane", roles: ["contador", "gerencia", "administrador"], frecuentePara: ["gerencia", "contador"] },
  { titulo: "Cargar el extracto del banco", como: "Contabilidad › Banco › Cargar el extracto (el CSV de la banca en línea). Lo que tiene pareja se concilia solo.", ruta: "/contabilidad/banco", modulo: "contabilidad", herramienta: "banco_importar", palabras: "banco extracto estado de cuenta csv cargar subir conciliar", roles: ["caja", "contador", "gerencia", "administrador"], frecuentePara: ["contador", "caja"] },
  { titulo: "Conciliar un movimiento del banco", como: "Contabilidad › Banco › Pendientes › ábralo y escoja su pareja, regístrelo como gasto o contra otra cuenta.", ruta: "/contabilidad/banco?estado=pendiente", modulo: "contabilidad", herramienta: "banco_conciliar", palabras: "conciliar conciliacion banco movimiento pendiente comision cargo", roles: ["caja", "contador", "gerencia", "administrador"] },
  { titulo: "¿La utilidad cuadra con el banco?", como: "Contabilidad › Cuadre con el banco: de la utilidad al cambio en el banco, línea por línea.", ruta: "/contabilidad/cuadre", modulo: "contabilidad", herramienta: "banco_cuadre", palabras: "cuadre cuadrar banco utilidad diferencia flujo efectivo dinero", roles: ["caja", "contador", "gerencia", "administrador"] },
  { titulo: "Ver el ITBMS a pagar", como: "Contabilidad › Impuestos: débito, crédito y lo que se paga a la DGI cada mes.", ruta: "/contabilidad/impuestos", modulo: "contabilidad", herramienta: "impuestos_itbms", palabras: "itbms impuesto dgi declarar pagar 7 debito credito fiscal", roles: ["contador", "gerencia", "administrador"], frecuentePara: ["contador"] },
  { titulo: "Registrar el pago del ITBMS", como: "Contabilidad › Impuestos › en el mes, «Registrar pago».", ruta: "/contabilidad/impuestos", modulo: "contabilidad", herramienta: "impuestos_pagar_itbms", palabras: "pagar itbms dgi pago impuesto", roles: ["contador", "gerencia", "administrador"] },
  { titulo: "Estimar la renta del año", como: "Contabilidad › Impuestos › Estimado de renta (persona jurídica o natural).", ruta: "/contabilidad/impuestos", modulo: "contabilidad", herramienta: "impuestos_renta", palabras: "renta declaracion impuesto sobre la renta isr anual dgi", roles: ["contador", "gerencia", "administrador"] },
  { titulo: "Hacer un asiento a mano", como: "Contabilidad › Libro diario › Asiento manual (saldo inicial, aporte, préstamo…). Tiene que cuadrar.", ruta: "/contabilidad/asientos/nuevo", modulo: "contabilidad", herramienta: "contabilidad_asiento_manual", palabras: "asiento manual diario partida doble saldo inicial capital aporte prestamo", roles: ["contador", "gerencia", "administrador"] },
  { titulo: "Ver el mayor de una cuenta", como: "Contabilidad › Cuentas › toque la cuenta.", ruta: "/contabilidad/cuentas", modulo: "contabilidad", herramienta: "contabilidad_mayor", palabras: "mayor cuenta catalogo saldo movimientos libro", roles: ["contador", "gerencia", "administrador"] },
  { titulo: "Ver las estadísticas del año", como: "Estadísticas: ventas, cobros, gastos y utilidad mes por mes, y quién más compra.", ruta: "/estadisticas", modulo: "estadisticas", herramienta: "estadisticas_resumen", palabras: "estadisticas graficas ventas año mes reporte tendencia mejores clientes", roles: ["contador", "gerencia", "administrador"], frecuentePara: ["gerencia"] },
  { titulo: "Ver cuánto hay de un producto", como: "Inventario › Existencias. Toque el producto para ver su kardex (todo lo que entró y salió).", ruta: "/inventario", modulo: "inventario", herramienta: "inventario_existencias", palabras: "existencia stock inventario cuanto hay quedan kardex bodega", frecuentePara: ["vendedor", "caja"] },
  { titulo: "Cargar el inventario inicial", como: "Inventario › el producto › Inventario inicial: cuántos hay y lo que costó cada uno sin ITBMS.", ruta: "/inventario", modulo: "inventario", herramienta: "inventario_inicial", palabras: "inventario inicial cargar existencias empezar arranque saldo", roles: ["gerencia", "administrador"] },
  { titulo: "Contar el inventario", como: "Inventario › el producto › Conteo: escriba lo que HAY; el sistema hace el ajuste.", ruta: "/inventario", modulo: "inventario", herramienta: "inventario_contar", palabras: "conteo contar ajustar inventario fisico diferencia cuadrar stock", roles: ["gerencia", "administrador"] },
  { titulo: "Registrar una merma", como: "Inventario › el producto › Merma: cuántos y qué pasó (dañado, vencido, perdido).", ruta: "/inventario", modulo: "inventario", herramienta: "inventario_merma", palabras: "merma dañado roto vencido perdido robo baja sacar inventario", roles: ["gerencia", "administrador"] },
  { titulo: "Ver qué reponer", como: "Inventario › Qué reponer: lo que llegó al mínimo, lo que falta y lo vendido en 90 días.", ruta: "/inventario/reponer", modulo: "inventario", herramienta: "inventario_reponer", palabras: "reponer reabastecer agotado minimo pedir comprar faltante", frecuentePara: ["gerencia", "caja"] },
  { titulo: "Pedirle mercancía a un proveedor", como: "Compras › Nueva orden: el proveedor, los productos, el costo sin ITBMS y el flete si hay.", ruta: "/compras/nueva", modulo: "compras", herramienta: "compras_crear", palabras: "orden compra pedido proveedor comprar mercancia surtir", roles: ["caja", "gerencia", "administrador"] },
  { titulo: "Recibir una compra", como: "Compras › la orden › Llegó la mercancía. Entra al inventario con su costo y queda el gasto del proveedor.", ruta: "/compras?estado=abiertas", modulo: "compras", herramienta: "compras_recibir", palabras: "recibir llego mercancia compra entrada bodega costo flete", roles: ["caja", "gerencia", "administrador"], frecuentePara: ["caja"] },
  { titulo: "Crear una entrega", como: "En la venta, toque «Crear entrega» (o Envíos › Nueva entrega).", ruta: "/envios/nueva", modulo: "envios", herramienta: "envios_crear", palabras: "entrega envio delivery despachar direccion mandar pedido", frecuentePara: ["vendedor", "caja"] },
  { titulo: "Mandar la ruta al repartidor", como: "Envíos › Ruta del día: escoja el repartidor y toque «Mandar la ruta por WhatsApp».", ruta: "/envios/ruta", modulo: "envios", herramienta: "envios_ruta", palabras: "ruta repartidor motorizado whatsapp entregas hoy reparto", frecuentePara: ["caja"] },
  { titulo: "Cobrar el envío en una cotización", como: "En la cotización, sección Envío: escoja la zona y toque «Poner el envío».", ruta: "/ventas?estado=abiertas", modulo: "envios", herramienta: "envios_cargar_en_venta", palabras: "cobrar envio delivery cotizacion tarifa zona costo envio" },
  { titulo: "Cambiar las tarifas de envío", como: "Envíos › Zonas y tarifas.", ruta: "/envios/zonas", modulo: "envios", herramienta: "envios_guardar_zona", palabras: "tarifa envio zona precio delivery cuanto cuesta calculadora", roles: ["gerencia", "administrador"] },
  { titulo: "Conectar la tienda web", como: "Tienda web › Llave y ajustes › Crear la llave. La copia una vez y va en el servidor de la tienda.", ruta: "/web/ajustes", modulo: "web", herramienta: "web_estado", palabras: "tienda web pagina sitio ecommerce llave api pedidos online conectar", roles: ["gerencia", "administrador"] },
  { titulo: "Conectar Meta (API de Conversiones)", como: "Tienda web › Llave y ajustes › Meta: el ID del píxel y el token. Pruebe primero en modo simulado.", ruta: "/web/ajustes", modulo: "web", herramienta: "meta_configurar", palabras: "meta facebook pixel conversiones capi evento compra purchase anuncios token", roles: ["gerencia", "administrador"] },
  { titulo: "Ver los pedidos de la tienda web", como: "Tienda web › Pedidos. Cada uno ya es una venta confirmada con su entrega.", ruta: "/web", modulo: "web", herramienta: "web_pedidos", palabras: "pedidos web tienda online ordenes compras clientes pagina", frecuentePara: ["caja"] },
  { titulo: "Configurar la factura electrónica", como: "Ajustes › Factura electrónica: el PAC (Factura Fácil o The Factory HKA), el ambiente y sus credenciales.", ruta: "/ajustes/factura-electronica", modulo: "ajustes", herramienta: "fe_configurar", palabras: "factura electronica cufe dgi pac factura facil the factory hka fe", roles: ["gerencia", "administrador"] },
  { titulo: "Enviar una factura a la DGI", como: "Abra la factura publicada › «Enviar a la DGI». Sin CUFE sigue siendo comprobante.", ruta: "/facturas", modulo: "facturacion", herramienta: "facturas_emitir_fe", palabras: "cufe dgi enviar factura electronica reenviar comprobante", roles: ["caja", "gerencia", "administrador"] },
];

export function sinTildes(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

export interface ResultadoGuia {
  titulo: string;
  como: string;
  ruta: string;
  herramienta_mcp?: string;
}

export function tareasVisibles(rol: Rol, e: Empresa): Tarea[] {
  return TAREAS.filter((t) => moduloEncendido(e, t.modulo) && (!t.roles || t.roles.includes(rol)));
}

export function buscarEnGuia(texto: string, o: { rol: Rol; empresa: Empresa }): { frecuentes: ResultadoGuia[]; resultados: ResultadoGuia[] } {
  const visibles = tareasVisibles(o.rol, o.empresa);
  const fmt = (t: Tarea): ResultadoGuia => ({ titulo: t.titulo, como: t.como, ruta: t.ruta, ...(t.herramienta ? { herramienta_mcp: t.herramienta } : {}) });
  const frecuentes = visibles.filter((t) => t.frecuentePara?.includes(o.rol)).slice(0, 4).map(fmt);
  const q = sinTildes(texto).split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !["como", "para", "una", "los", "las", "que", "del", "con"].includes(w));
  if (!q.length) return { frecuentes, resultados: visibles.map(fmt) };
  const puntuadas = visibles
    .map((t) => {
      const heno = sinTildes(`${t.titulo} ${t.palabras} ${t.como}`);
      let p = 0;
      for (const w of q) {
        if (heno.includes(w)) p += 2;
        else if (w.length > 4 && heno.includes(w.slice(0, -1))) p += 1; // plural/singular
      }
      return { t, p };
    })
    .filter((x) => x.p > 0)
    .sort((a, b) => b.p - a.p);
  return { frecuentes, resultados: puntuadas.slice(0, 8).map((x) => fmt(x.t)) };
}
