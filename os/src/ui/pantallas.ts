import type { Solo } from "../nucleo/giro";

/**
 * Qué es cada pantalla y para qué sirve, en una línea. Los botones no se
 * escriben aquí: salen del código (ui/mapa.gen.ts) con lo que dice su acción.
 * Una pantalla o un botón nuevo sin explicar hace fallar test/mapa.test.ts.
 */
export interface Pantalla {
  ruta: string;
  modulo: string;
  nombre: string;
  para: string;
  /** Solo en los negocios que venden esto. */
  solo?: Solo;
}

const P = (modulo: string, filas: [ruta: string, nombre: string, para: string][], solo?: Solo): Pantalla[] => filas.map(([ruta, nombre, para]) => ({ ruta, modulo, nombre, para, ...(solo ? { solo } : {}) }));

export const PANTALLAS: readonly Pantalla[] = [
  ...P("inicio", [
    ["/", "Inicio", "Lo que hay que hacer hoy, con su botón, y los números de la semana."],
    ["/novedades", "Novedades", "Lo nuevo del sistema y cómo se usa, contado por quien se lo alquila."],
    ["/guia", "Guía", "Busca cualquier tarea con sus palabras y le dice dónde se hace."],
    ["/asistente", "Preparar el negocio", "Los datos básicos del negocio la primera vez: nombre, qué vende, impuesto, numeración y color."],
    ["/mis-clientes", "Mis clientes del sistema", "Los negocios que alquilan el sistema: si su WhatsApp está bien, quién no entra y quién debe."],
    ["/mis-clientes/nuevo", "Nuevo negocio", "Crear un negocio vacío para quien le va a alquilar el sistema, con quién paga y su plan."],
    ["/mis-clientes/planes", "Planes y cobro", "Los planes y precios del alquiler, y qué pasa cuando una mensualidad vence."],
    ["/mis-clientes/negocio/:slug", "Un negocio", "Cuánto usa el sistema, qué pantallas se le han caído y la entrada de Soporte, que solo abre con su permiso."],
    ["/mis-clientes/novedades", "Novedades", "Contarles algo nuevo a todos los negocios: les sale en su panel con un aviso."],
    ["/mis-clientes/plantillas", "Plantillas", "Con qué módulos nace un negocio según su tipo."],
    ["/mis-clientes/soporte", "Piden ayuda", "Lo que los negocios escriben en su Soporte, para contestarles."],
  ]),
  ...P("agente", [
    ["/agente", "Hablar con el agente", "Conversaciones largas con el asistente y las que ya tuvo."],
    ["/agente/registro", "Registro del agente", "Todo lo que hizo el asistente: quién se lo pidió y cómo terminó."],
    ["/agente/consumo", "Consumo de IA", "Cuánto ha gastado la inteligencia artificial por mes."],
  ]),
  ...P("ajustes", [
    ["/ajustes", "Ajustes generales", "Una ficha por cada cosa: su negocio, marca, menú, seguridad, aprobaciones, cierre de mes, freno, usuarios, conexiones y módulos."],
    ["/ajustes/bitacora", "Bitácora", "Quién hizo qué y cuándo. No se puede editar."],
    ["/ajustes/conexiones", "Conexiones", "Los canales (WhatsApp, Instagram, Facebook), la inteligencia del bot y quién recibe conversaciones."],
    ["/ajustes/conexiones/:id/qr", "WhatsApp por código QR", "Vincular el número escaneando el código con el teléfono, y ver si está conectado."],
    ["/ajustes/cuenta", "Mi cuenta y llaves", "Su contraseña, los códigos de respaldo, los equipos recordados, su Telegram y las llaves para conectar Claude."],
    ["/ajustes/cuenta/2fa", "Verificación en dos pasos", "Poner o cambiar la aplicación que le da el código de seis números."],
    ["/ajustes/cuenta/clave-nueva", "Contraseña nueva", "Cambiar la contraseña temporal que le dieron por una suya."],
    ["/ajustes/factura-electronica", "Factura electrónica", "Conectar el proveedor autorizado (PAC) para mandar las facturas a la DGI."],
    ["/ajustes/modo", "Cambiar lo que vende", "Pasar de un tipo de negocio a otro, viendo antes qué cambia."],
    ["/ajustes/numeracion", "En qué número va", "Seguir la numeración de sus facturas donde la dejó. Solo antes de la primera."],
    ["/ajustes/por-confirmar", "Por confirmar", "Lo sensible que pidieron Claude o el asistente y espera su sí o su no."],
    ["/ajustes/respaldos", "Respaldos", "Las copias diarias de sus datos."],
    ["/ajustes/usuarios", "Usuarios", "Quién entra al sistema y con qué puesto."],
    ["/ajustes/usuarios/:id/restablecer", "Restablecer acceso", "Darle una contraseña temporal a quien no puede entrar."],
    ["/soporte", "Soporte", "Pedir ayuda y ver qué le contestaron."],
  ]),
  ...P("articulos", [
    ["/articulos", "Productos y servicios", "Todo lo que vende, con su precio."],
    ["/articulos/nuevo", "Nuevo producto o servicio", "Agregar algo a lo que vende."],
    ["/articulos/:id", "Un producto o servicio", "Su ficha: precio, costo, código y foto. Desde aquí se cambia el precio."],
    ["/traer/:que", "Traer mi lista", "Subir un Excel o pegar una lista de clientes o de lo que vende, y verla antes de guardar."],
  ]),
  ...P("contactos", [
    ["/contactos", "Clientes", "Clientes y proveedores, con buscador, etiquetas y descarga."],
    ["/contactos/nuevo", "Nuevo contacto", "Registrar a una persona o empresa."],
    ["/contactos/:id", "Un contacto", "Todo de esa persona: datos, facturas, chats y notas."],
    ["/contactos/listas", "Listas guardadas", "Grupos de contactos que se actualizan solos."],
  ]),
  ...P("crm", [
    ["/conversaciones", "Chats", "Las conversaciones de WhatsApp, Instagram y Facebook en un solo lugar."],
    ["/conversaciones/:id", "Una conversación", "Contestar, mandar una cotización o factura, registrar el pago y pasársela a otra persona o al bot."],
    ["/conversaciones/probar", "Probar el bot", "Escribirle como si fuera un cliente. No le llega a nadie."],
    ["/conversaciones/respuestas", "Respuestas rápidas", "Mensajes ya escritos para contestar con un toque."],
    ["/bot", "Mi bot", "Cómo habla, qué puede hacer solo, su horario y cuándo insiste."],
    ["/bot/ensenar", "Enseñarle a su bot", "Contestar unas preguntas o darle su página o un PDF, y él arma las fichas."],
    ["/bot/ensenar/revisar", "Revisar lo que aprendió", "Leer las fichas nuevas y publicar las que estén bien."],
    ["/oportunidades", "Oportunidades", "Las ventas que están por cerrarse, por etapa."],
    ["/oportunidades/:id", "Una oportunidad", "En qué va esa venta y si se ganó o se perdió."],
  ]),
  ...P("conocimiento", [
    ["/conocimiento", "Lo que sabe el bot", "Las fichas de donde el bot saca sus respuestas."],
    ["/conocimiento/nueva", "Nueva ficha", "Escribir algo que el bot debe saber."],
    ["/conocimiento/:id", "Una ficha", "Cambiarla, publicarla o volver a una versión anterior."],
    ["/conocimiento/preguntas", "Sin respuesta", "Lo que le preguntaron al bot y no supo. Se le enseña desde aquí."],
    ["/conocimiento/reglas", "Reglas duras", "Lo que el bot nunca puede decir ni hacer."],
    ["/conocimiento/banco", "Banco de pruebas", "Preguntas con su respuesta esperada, para revisar al bot después de un cambio."],
    ["/conocimiento/revision", "Revisión diaria", "Un resumen de cómo atendió el bot ayer."],
  ]),
  ...P("contabilidad", [
    ["/dinero", "Mi dinero", "Cuánto tiene, cuánto le deben y qué hacer con cada movimiento del banco."],
    ["/dinero/:id", "Cobrar con un depósito", "Decir qué factura pagó ese depósito."],
    ["/contabilidad", "Contabilidad", "Estado de resultados y balance del período."],
    ["/contabilidad/banco", "Movimientos del banco", "Subir el estado de cuenta y ver qué falta por casar."],
    ["/contabilidad/banco/:id", "Un movimiento del banco", "Casarlo con su cobro o su gasto, o registrarlo."],
    ["/contabilidad/cuadre", "Cuadre con el banco", "Comparar lo que dice el sistema con lo que dice el banco."],
    ["/contabilidad/impuestos", "Impuestos", "El ITBMS del mes y la renta del año."],
    ["/contabilidad/asientos", "Libro diario", "Todos los asientos contables."],
    ["/contabilidad/asientos/nuevo", "Asiento manual", "Registrar a mano algo que el sistema no hace solo."],
    ["/contabilidad/asientos/:id", "Un asiento", "Su detalle; si está mal, se revierte."],
    ["/contabilidad/cuentas", "Cuentas", "El catálogo de cuentas con su saldo."],
    ["/contabilidad/cuentas/:codigo", "Una cuenta", "Los movimientos de esa cuenta."],
  ]),
  ...P("estadisticas", [["/estadisticas", "Cómo va el año", "Ventas, cobros, gastos y utilidad por mes."]]),
  ...P("facturacion", [
    ["/facturas", "Facturas", "Todas las facturas, con su estado."],
    ["/facturas/nueva", "Nueva factura", "Facturar en una sola pantalla: cliente, qué lleva y listo."],
    ["/facturas/:id", "Una factura", "Verla, mandarla, registrar el pago, hacer nota de crédito o anularla."],
    ["/facturas/por-cobrar", "Quién debe", "Cuánto debe cada cliente y desde cuándo."],
    ["/facturas/recordar", "Recordar pagos", "Mandarle un recordatorio a quien debe."],
    ["/facturas/repetir", "Repetir facturas", "Hacer otra vez las facturas del mes pasado."],
    ["/cobros", "Pagos recibidos", "Confirmar que el dinero sí llegó."],
  ]),
  ...P("gastos", [
    ["/gastos", "Gastos", "Lo que ha gastado y lo que falta por pagar."],
    ["/gastos/nuevo", "Nuevo gasto", "Registrar un gasto con la foto del recibo."],
    ["/gastos/:id", "Un gasto", "Su detalle; marcarlo pagado o anularlo."],
  ]),
  ...P("ventas", [
    ["/ventas", "Ventas", "Cotizaciones y ventas, por estado."],
    ["/ventas/nueva", "Nueva cotización", "Preparar una cotización."],
    ["/ventas/:id", "Una venta", "Mandarla, confirmarla y pasarla a factura."],
  ]),
  ...P("ventas", [
    ["/igualas", "Igualas", "Lo que cada cliente paga todos los meses."],
    ["/igualas/nueva", "Nueva iguala", "Dar de alta un cobro mensual."],
    ["/igualas/:id", "Una iguala", "Cambiar el monto, el día o pausarla."],
    ["/igualas/mes/:periodo", "Igualas del mes", "Los borradores de ese mes, para emitirlos juntos."],
  ], "servicios"),
  ...P("inventario", [
    ["/inventario", "Existencias", "Cuánto hay de cada cosa."],
    ["/inventario/:id", "Existencias de un producto", "Cargar, contar, anotar una merma o pasar a otra bodega."],
    ["/inventario/movimientos", "Movimientos", "Todo lo que entró y salió."],
    ["/inventario/operaciones/:id", "Una operación", "Los movimientos que se hicieron juntos."],
    ["/inventario/reponer", "Qué reponer", "Lo que se está acabando."],
    ["/inventario/bodegas", "Bodegas y ajustes", "Los lugares donde guarda mercancía."],
  ]),
  ...P("compras", [
    ["/compras", "Órdenes de compra", "Lo que le pidió a sus proveedores."],
    ["/compras/nueva", "Nueva orden de compra", "Pedirle mercancía a un proveedor."],
    ["/compras/:id", "Una orden de compra", "Marcarla pedida y recibirla: la mercancía entra al inventario."],
  ]),
  ...P("envios", [
    ["/envios", "Entregas", "Las entregas y en qué van."],
    ["/envios/nueva", "Nueva entrega", "Crear una entrega a mano."],
    ["/envios/:id", "Una entrega", "Asignar repartidor y marcar en qué va."],
    ["/envios/ruta", "Ruta del día", "Lo que hay que entregar hoy, por repartidor."],
    ["/envios/zonas", "Zonas y tarifas", "Cuánto cobra el envío según el lugar."],
    ["/envios/repartidores", "Repartidores", "Quién entrega."],
  ]),
  ...P("web", [
    ["/web", "Pedidos web", "Lo que compraron en su página."],
    ["/web/ajustes", "Llave y ajustes de la tienda", "Conectar su página con el sistema."],
    ["/web/meta", "Eventos a Meta", "Las compras que se le avisan a Meta para sus anuncios."],
  ]),
  ...P("marketing", [
    ["/marketing", "Marketing", "Lo que más se mueve y lo que hace falta."],
    ["/marketing/campanas", "Campañas", "Los correos y mensajes que mandó a sus listas."],
    ["/marketing/campanas/nueva", "Nueva campaña", "Escribirle a una lista por correo o WhatsApp."],
    ["/marketing/campanas/:id", "Una campaña", "Lanzarla, ver cómo va o cancelarla."],
    ["/marketing/correo", "Correo", "Desde qué dirección salen sus correos."],
  ]),
  ...P("nomina", [
    ["/nomina", "Planillas", "Las planillas de pago de su gente."],
    ["/nomina/planillas/:id", "Una planilla", "Revisarla, aprobarla, pagarla y mandar los comprobantes."],
    ["/nomina/planillas/:id/linea/:emp", "Una línea de la planilla", "Horas extra, bonos y días de una persona."],
    ["/nomina/planillas/:id/comprobante/:emp", "Comprobante de pago", "El talonario para imprimir o guardar."],
    ["/nomina/empleados", "Empleados", "Su gente, con salario y fecha de ingreso."],
    ["/nomina/empleados/:id", "Un empleado", "Sus datos y su salario."],
    ["/nomina/adelantos", "Adelantos", "Lo que adelantó y cuánto se descuenta."],
    ["/nomina/ajustes", "Tasas de la nómina", "Los porcentajes de ley, para confirmarlos con su contador."],
  ]),
  ...P("socios", [
    ["/socios", "Socios", "Quién tiene puntos y cuántos."],
    ["/socios/:id", "Un socio", "Sus puntos, y canjearlos."],
    ["/socios/ajustes", "Programa de puntos", "Cuánto vale un punto y cómo se gana."],
  ]),
];

/** Direcciones que no son pantallas: pedazos, descargas y el ingreso. */
export const NO_SON_PANTALLAS: readonly string[] = [
  "/archivos/:id{arc_[a-z0-9]+}", "/archivos/logo", "/buscar", "/ayudante", "/mis-clientes/altas", "/contactos/descargar", "/facturas/:id/imprimir", "/facturas/:id/pdf", "/ventas/:id/pdf", "/facturas/articulos", "/facturas/clientes",
  "/conversaciones/:id/archivo/:aid{arc_[a-z0-9]+}", "/conversaciones/:id/vivo", "/conversaciones/novedades", "/avisos/llave", "/ajustes/conexiones/:id/qr/bloque",
  "/ingresar", "/ingresar/2fa", "/ingresar/activar-2fa", "/instalar", "/soporte/entrar",
];

/** Botones que no corren una acción con su propia explicación. */
export const BOTONES_APARTE: Readonly<Record<string, { titulo: string; que: string }>> = {
  "/ajustes/cuenta/2fa": { titulo: "Activar la verificación en dos pasos", que: "Comprueba el código de su aplicación y la deja puesta." },
  "/ajustes/marca/colores": { titulo: "Leer los colores del logo", que: "Mira su logo y le propone un color para el sistema." },
  "/inventario/:id/:op": { titulo: "Mover existencias", que: "Cargar mercancía, contarla, anotar una merma o pasarla a otra bodega." },
  "/traer/:que/guardar": { titulo: "Guardar la lista", que: "Crea o actualiza lo que revisó. No repite a nadie." },
  "/salir": { titulo: "Cerrar sesión", que: "Sale del sistema en este equipo." },
  "/ingresar": { titulo: "Entrar", que: "Entra con su correo y su contraseña." },
  "/ingresar/2fa": { titulo: "Verificar el código", que: "Comprueba el código de seis números o uno de respaldo." },
  "/ingresar/activar-2fa": { titulo: "Activar la verificación en dos pasos", que: "Deja puesta la verificación antes de entrar." },
  "/instalar": { titulo: "Crear la primera cuenta", que: "Crea la cuenta de quien administra." },
  "/ayudante": { titulo: "Preguntarle al ayudante", que: "Le contesta cómo se hace algo y lo lleva, o lo hace por usted." },
};
