import { z } from "zod";
import { accion } from "./registro";
import { ADMIN, MANDAN, PERSONAS, TODOS, type Rol } from "../nucleo/roles";
import { hoyPanama, todos, uno } from "../nucleo/db";
import { moduloEncendido, type Empresa } from "../nucleo/empresa";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { ErrorUsuario } from "../nucleo/errores";
import { formatoDinero } from "../nucleo/dinero";
import type { Ctx } from "../nucleo/contexto";
import { tocaEn, type Iguala } from "./ventas";
import { VALIDAN } from "./facturacion";
import { sqlDelModo } from "../nucleo/giro";

/** Una cosa que hacer hoy, con el botón que la resuelve. */
export interface Pendiente {
  id: string;
  icono: string;
  texto: string;
  detalle: string;
  boton: string;
  ruta: string;
  /** Lo que se atiende primero: alguien está esperando o algo se cayó. */
  urgente: boolean;
}

export interface Paso {
  id: string;
  titulo: string;
  detalle: string;
  boton: string;
  ruta: string;
  hecho: boolean;
}

const n = (v: unknown) => Number(v ?? 0);
const s = (cuantos: number, uno: string, varios: string) => `${cuantos} ${cuantos === 1 ? uno : varios}`;

/** Lo que hay que hacer hoy, según el puesto y los módulos encendidos. Un solo viaje a la base. */
export async function paraHoy(ctx: Ctx, emp: Empresa): Promise<Pendiente[]> {
  const rol = ctx.usuario.rol;
  const es = (...r: Rol[]) => r.includes(rol);
  const enc = (m: string) => moduloEncendido(emp, m);
  const hoy = hoyPanama(ctx.ahora);
  const periodo = hoy.slice(0, 7);
  const manda = es("gerencia", "administrador", "agente");
  const consultas: { k: string; st: D1PreparedStatement }[] = [];
  const pedir = (si: boolean, k: string, sql: string, ...b: unknown[]) => { if (si) consultas.push({ k, st: ctx.db.prepare(sql).bind(...b) }); };

  const chats = enc("crm") && es("vendedor", "gerencia", "administrador", "agente");
  const mias = rol === "vendedor" ? "AND (v.asignada_a IS NULL OR v.asignada_a = ?)" : "";
  const yo = rol === "vendedor" ? [ctx.usuario.id] : [];
  pedir(chats, "chats", `SELECT v.id, v.no_leidos, (v.atiende = 'persona' AND v.asignada_a IS NULL) AS espera, COALESCE((SELECT nombre FROM contactos WHERE id = v.contacto_id), 'Alguien') AS nombre
      FROM conversaciones v WHERE v.estado = 'abierta' AND (v.no_leidos > 0 OR (v.atiende = 'persona' AND v.asignada_a IS NULL)) ${mias} ORDER BY espera DESC, v.ultimo_en DESC LIMIT 100`, ...yo);
  pedir(enc("facturacion") && (VALIDAN as readonly string[]).includes(rol), "cobros",
    "SELECT COUNT(*) AS n, COALESCE(SUM(k.monto), 0) AS s, MAX(c.nombre) AS nombre FROM cobros k JOIN facturas f ON f.id = k.factura_id JOIN contactos c ON c.id = f.contacto_id WHERE k.estado = 'propuesto'");
  pedir(enc("contabilidad") && !es("vendedor"), "banco", "SELECT COALESCE(SUM(monto > 0), 0) AS entran, COALESCE(SUM(monto < 0), 0) AS salen FROM banco_movimientos WHERE estado = 'pendiente'");
  pedir(enc("facturacion"), "vencidas",
    "SELECT COUNT(DISTINCT contacto_id) AS n, COALESCE(SUM(total - pagado - acreditado), 0) AS s FROM facturas WHERE estado = 'publicada' AND tipo = 'factura' AND total - pagado - acreditado > 0 AND vence < ?", hoy);
  pedir(manda, "confirmar", "SELECT COUNT(*) AS n, MAX(resumen) AS uno FROM acciones_por_confirmar WHERE estado = 'pendiente' AND vence_en > ?", ctx.ahora);
  pedir(enc("facturacion") && es("caja", "gerencia", "administrador", "agente"), "borradores", "SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS s FROM facturas WHERE estado = 'borrador'");
  const igualas = emp.modo !== "productos" && enc("ventas") && enc("facturacion") && es("caja", "gerencia", "administrador", "agente");
  pedir(igualas, "igualas", `SELECT i.inicio, i.fin, i.periodicidad, i.estado FROM igualas i JOIN contactos c ON c.id = i.contacto_id WHERE i.estado = 'activa' AND c.archivado = 0
      AND NOT EXISTS (SELECT 1 FROM facturas f WHERE f.origen_tipo = 'iguala' AND f.origen_id = i.id AND f.periodo = ? AND f.estado IN ('borrador', 'publicada'))`, periodo);
  pedir(enc("envios"), "entregas", "SELECT COUNT(*) AS n FROM entregas WHERE estado IN ('pendiente', 'en_ruta') AND fecha <= ?", hoy);
  pedir(enc("conocimiento") && es("gerencia", "administrador", "agente"), "preguntas", "SELECT COUNT(*) AS n, MAX(pregunta) AS una FROM preguntas_sin_respuesta WHERE estado = 'pendiente'");
  pedir(enc("gastos") && !es("vendedor"), "pagar", "SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS s FROM gastos WHERE estado = 'por_pagar'");
  pedir(manda && enc("crm"), "canales", "SELECT nombre, ultimo_error FROM canales WHERE activo = 1 AND modo = 'real' AND ultimo_error IS NOT NULL AND ultimo_error <> '' LIMIT 3");
  if (!consultas.length) return [];

  const r = await ctx.db.batch<Record<string, unknown>>(consultas.map((q) => q.st));
  const de = new Map(consultas.map((q, i) => [q.k, r[i]!.results]));
  const fila = (k: string) => de.get(k)?.[0] ?? {};
  const lista: Pendiente[] = [];
  const poner = (si: unknown, p: Omit<Pendiente, "urgente"> & { urgente?: boolean }) => { if (si) lista.push({ urgente: false, ...p }); };

  for (const k of de.get("canales") ?? [])
    lista.push({ id: "canal", icono: "triangle-alert", texto: `${String(k.nombre)} tiene un problema`, detalle: String(k.ultimo_error).slice(0, 140), boton: "Arreglar", ruta: "/ajustes/conexiones", urgente: true });

  const cv = de.get("chats") ?? [];
  const nombres = (f: Record<string, unknown>[]) => `${[...new Set(f.map((x) => String(x.nombre)))].slice(0, 2).join(" y ")}${f.length > 2 ? " y más" : ""}`;
  const esperan = cv.filter((x) => n(x.espera));
  const sinLeer = cv.filter((x) => !n(x.espera));
  poner(esperan.length, { id: "esperan", icono: "messages-square", texto: s(esperan.length, "cliente espera que le conteste una persona", "clientes esperan que les conteste una persona"), detalle: nombres(esperan), boton: "Responder", ruta: esperan.length === 1 ? `/conversaciones/${String(esperan[0]!.id)}` : "/conversaciones?vista=sin_asignar", urgente: true });
  poner(sinLeer.length, { id: "sin_leer", icono: "messages-square", texto: s(sinLeer.length, "chat sin leer", "chats sin leer"), detalle: nombres(sinLeer), boton: "Leer", ruta: sinLeer.length === 1 ? `/conversaciones/${String(sinLeer[0]!.id)}` : "/conversaciones" });

  const c = fila("cobros");
  poner(n(c.n), { id: "cobros", icono: "banknote", texto: `Confirmar ${s(n(c.n), "pago", "pagos")}`, detalle: `${formatoDinero(n(c.s))}${n(c.n) === 1 ? ` de ${String(c.nombre)}` : ""}. Mire si el dinero ya llegó.`, boton: "Confirmar", ruta: "/cobros?estado=propuesto", urgente: true });
  const a = fila("confirmar");
  poner(n(a.n), { id: "por_confirmar", icono: "shield-check", texto: `${s(n(a.n), "cosa espera", "cosas esperan")} su sí`, detalle: String(a.uno ?? "").slice(0, 120), boton: "Revisar", ruta: "/ajustes/por-confirmar", urgente: true });
  const b = fila("banco");
  poner(n(b.entran), { id: "depositos", icono: "landmark", texto: s(n(b.entran), "depósito sin dueño", "depósitos sin dueño"), detalle: "Diga de quién es cada uno y queda cobrado.", boton: "Decir de quién", ruta: "/dinero" });
  const v = fila("vencidas");
  poner(n(v.n), { id: "atrasados", icono: "hand-coins", texto: s(n(v.n), "cliente atrasado", "clientes atrasados"), detalle: `Le deben ${formatoDinero(n(v.s))} ya vencidos.`, boton: es("vendedor", "contador") ? "Ver" : "Recordarles", ruta: es("vendedor", "contador") ? "/facturas/por-cobrar" : "/facturas/recordar" });
  const tocan = (de.get("igualas") ?? []).filter((i) => tocaEn(i as unknown as Iguala, periodo)).length;
  poner(tocan, { id: "igualas", icono: "repeat", texto: s(tocan, "mensualidad sin facturar este mes", "mensualidades sin facturar este mes"), detalle: "Se preparan todas juntas y usted las revisa.", boton: "Facturar", ruta: "/igualas" });
  const d = fila("borradores");
  poner(n(d.n), { id: "borradores", icono: "file-text", texto: s(n(d.n), "factura sin emitir", "facturas sin emitir"), detalle: `${formatoDinero(n(d.s))} en borrador: todavía no cuentan.`, boton: "Emitir", ruta: "/facturas?vista=borradores" });
  const t = fila("entregas");
  poner(n(t.n), { id: "entregas", icono: "truck", texto: `${s(n(t.n), "entrega", "entregas")} para hoy`, detalle: "", boton: "Ver la ruta", ruta: "/envios/ruta" });
  const g = fila("pagar");
  poner(n(g.n), { id: "por_pagar", icono: "wallet", texto: `${s(n(g.n), "cuenta", "cuentas")} por pagar`, detalle: `Suman ${formatoDinero(n(g.s))}.`, boton: "Ver", ruta: "/gastos?estado=por_pagar" });
  const p = fila("preguntas");
  poner(n(p.n), { id: "preguntas", icono: "lightbulb", texto: s(n(p.n), "pregunta que el bot no supo", "preguntas que el bot no supo"), detalle: `«${String(p.una ?? "").slice(0, 100)}»`, boton: "Enseñarle", ruta: "/conocimiento/preguntas" });
  return lista.sort((x, y) => Number(y.urgente) - Number(x.urgente));
}

/** Los primeros pasos de un negocio nuevo. Se marcan solos con lo que ya hay. */
export async function primerosPasos(ctx: Ctx, emp: Empresa): Promise<Paso[]> {
  const enc = (m: string) => moduloEncendido(emp, m);
  const f = (await todos<Record<string, number>>(
    ctx.db,
    `SELECT EXISTS (SELECT 1 FROM articulos WHERE ${sqlDelModo(emp.modo)}) AS articulo,
            EXISTS (SELECT 1 FROM contactos WHERE es_cliente = 1) AS cliente,
            EXISTS (SELECT 1 FROM facturas WHERE estado <> 'borrador') AS factura,
            EXISTS (SELECT 1 FROM canales WHERE modo = 'real' AND activo = 1 AND tipo IN ('whatsapp_qr', 'whatsapp_api')) AS whatsapp,
            EXISTS (SELECT 1 FROM banco_importaciones) AS banco,
            EXISTS (SELECT 1 FROM asientos WHERE origen_tipo = 'saldo_inicial') AS saldo,
            EXISTS (SELECT 1 FROM fichas WHERE estado = 'publicada') AS ensenado`,
  ))[0]!;
  const datos = !!(emp.nombre && emp.ruc);
  const configurada = !!(emp.ajustes.asistente as { terminado?: boolean } | undefined)?.terminado;
  const pasos: (Paso & { si: boolean })[] = [
    { si: true, id: "datos", titulo: "Los datos de su negocio", detalle: "Nombre, RUC y teléfono: salen en sus facturas.", boton: "Llenarlos", ruta: configurada ? "/ajustes?s=negocio" : "/asistente", hecho: datos },
    { si: true, id: "logo", titulo: "Su logo", detalle: "El sistema toma sus colores de ahí.", boton: "Ponerlo", ruta: configurada ? "/ajustes?s=marca" : "/asistente", hecho: !!emp.logo_archivo },
    { si: enc("articulos"), id: "articulo", titulo: emp.modo === "servicios" ? "Un servicio que usted vende" : emp.modo === "productos" ? "Un producto que usted vende" : "Algo que usted vende", detalle: "Con su precio. Uno basta; si ya tiene la lista en Excel, tráigala entera.", boton: "Crearlo", ruta: "/articulos/nuevo", hecho: !!f.articulo },
    { si: enc("contactos"), id: "cliente", titulo: "Su primer cliente", detalle: "El nombre y el celular alcanzan. ¿Ya tiene su lista? Tráigala de una vez.", boton: "Crearlo", ruta: "/contactos/nuevo?cliente=1", hecho: !!f.cliente },
    { si: enc("facturacion"), id: "factura", titulo: "Su primera factura", detalle: "Tres preguntas: a quién, qué y si lleva impuesto.", boton: "Hacerla", ruta: "/facturas/nueva", hecho: !!f.factura },
    { si: enc("crm") && enc("conocimiento"), id: "bot", titulo: "Enseñarle a su bot", detalle: "Unas preguntas sobre su negocio, y queda listo para contestar.", boton: "Enseñarle", ruta: "/bot/ensenar", hecho: !!f.ensenado },
    { si: enc("crm"), id: "whatsapp", titulo: "Conectar su WhatsApp", detalle: "Escanee un código con el teléfono, como en WhatsApp Web.", boton: "Conectarlo", ruta: "/ajustes/conexiones", hecho: !!f.whatsapp },
    { si: enc("contabilidad"), id: "saldo", titulo: "Cuánto tenía en el banco al empezar", detalle: "Así «En el banco» arranca en lo que de verdad tiene, no en cero.", boton: "Ponerlo", ruta: "/dinero#saldo-inicial", hecho: !!f.saldo },
    { si: enc("contabilidad"), id: "banco", titulo: "Subir los movimientos del banco", detalle: "Un Excel o una captura: el sistema dice quién le pagó.", boton: "Subirlos", ruta: "/dinero", hecho: !!f.banco },
  ];
  return pasos.filter((p) => p.si).map(({ si: _si, ...p }) => p);
}

const cambiarAjuste = async (ctx: Ctx, emp: Empresa, clave: string, valor: Record<string, unknown>, accionBitacora: string) => {
  await ctx.db.batch([
    ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify({ ...emp.ajustes, [clave]: valor }), ctx.ahora),
    sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: accionBitacora, antes: { [clave]: emp.ajustes[clave] ?? null }, despues: { [clave]: valor } }),
  ]);
};

export const accionesInicio = [
  accion({
    id: "inicio.para_hoy",
    modulo: "inicio",
    titulo: "Para hoy",
    descripcion:
      "Lo que hay que hacer hoy según el puesto de quien pregunta: chats que esperan, pagos por confirmar, depósitos sin dueño, clientes atrasados, mensualidades y facturas sin emitir, entregas, cuentas por pagar, lo que el bot no supo y canales con problemas. Lo urgente va primero; cada línea trae la pantalla donde se resuelve. Lista vacía = está al día.",
    roles: TODOS,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => {
      const pendientes = await paraHoy(ctx, emp);
      return { al_dia: !pendientes.length, pendientes };
    },
  }),
  accion({
    id: "inicio.primeros_pasos",
    modulo: "inicio",
    titulo: "Ver los primeros pasos",
    descripcion: "Los pasos para echar a andar un negocio nuevo (datos, logo, algo que vende, cliente, factura, WhatsApp, banco), cuáles están hechos y cuál sigue. visible: false = se escondieron del Inicio.",
    roles: MANDAN,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => {
      const pasos = await primerosPasos(ctx, emp);
      const hechos = pasos.filter((p) => p.hecho).length;
      return { hechos, total: pasos.length, terminados: hechos === pasos.length, visible: !emp.ajustes.primeros_pasos?.ocultos, sigue: pasos.find((p) => !p.hecho) ?? null, pasos };
    },
  }),
  accion({
    id: "inicio.mostrar_pasos",
    modulo: "inicio",
    titulo: "Mostrar u ocultar los primeros pasos",
    descripcion: "Quita del Inicio la lista de primeros pasos (visible: false) o la vuelve a poner (true). No borra nada.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({ visible: z.boolean() }),
    ejecutar: async (ctx, e, emp) => {
      await cambiarAjuste(ctx, emp, "primeros_pasos", { ocultos: !e.visible }, "primeros pasos");
      return { visible: e.visible };
    },
  }),
  accion({
    id: "empresa.menu",
    modulo: "ajustes",
    titulo: "Escoger el modo del negocio: fácil o avanzado",
    descripcion:
      "Es el modo con que entra todo el equipo; cada persona puede escoger el suyo con cuenta.vista. sencillo (o facil) = pantallas con lo esencial y cinco entradas (Inicio, Chats, Facturar, Clientes, Mi dinero) y lo demás guardado en «Ver todo»; es como nace un negocio nuevo. completo (o avanzado) = todo a la vista, con sus submenús. No apaga ningún módulo ni quita permisos. Quien lleva la contabilidad (rol contador) siempre ve el completo.",
    roles: ADMIN,
    escribe: true,
    entrada: z.object({ menu: z.enum(["sencillo", "completo", "facil", "avanzado"]) }),
    ejecutar: async (ctx, e, emp) => {
      const estilo = e.menu === "completo" || e.menu === "avanzado" ? "completo" : "sencillo";
      await cambiarAjuste(ctx, emp, "menu", { estilo }, "modo");
      return { menu: estilo, modo: estilo === "completo" ? "avanzado" : "facil" };
    },
  }),
  accion({
    id: "cuenta.ver",
    modulo: "ajustes",
    titulo: "Ver mi cuenta",
    descripcion: "Con qué cuenta está conectado: nombre, correo, puesto, la apariencia que usa, y si tiene la verificación en dos pasos y el Telegram puestos.",
    roles: PERSONAS,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) => {
      const u = await uno<{ nombre: string; correo: string; rol: string; totp_activo: number; telegram: number; tema: string; ultimo_acceso: number | null }>(ctx.db, "SELECT nombre, correo, rol, totp_activo, telegram_chat_id IS NOT NULL AS telegram, tema, ultimo_acceso FROM usuarios WHERE id = ?", ctx.usuario.id);
      if (!u) throw new ErrorUsuario("No encontré su cuenta.", "no_encontrado");
      return { ...u, totp_activo: !!u.totp_activo, telegram: !!u.telegram };
    },
  }),
  accion({
    id: "cuenta.equipos",
    modulo: "ajustes",
    titulo: "Ver mis equipos recordados",
    descripcion: "Los teléfonos y computadoras donde usted marcó «Recordar este equipo 30 días»: ahí no se le pide el código de 6 dígitos (la contraseña sí).",
    roles: PERSONAS,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) =>
      (await todos<{ id: string; nombre: string; creado_en: number; usado_en: number; vence_en: number }>(
        ctx.db, "SELECT id, nombre, creado_en, usado_en, vence_en FROM equipos_recordados WHERE usuario_id = ? AND olvidado = 0 AND vence_en > ? ORDER BY usado_en DESC", ctx.usuario.id, ctx.ahora,
        // El id es la huella del token: para señalar un equipo basta el principio.
      )).map((q) => ({ ...q, id: q.id.slice(0, 16) })),
  }),
  accion({
    id: "cuenta.olvidar_equipo",
    modulo: "ajustes",
    titulo: "Olvidar un equipo recordado",
    descripcion: "Vuelve a pedir el código de 6 dígitos en ese equipo (o en todos, sin id). Úselo si perdió el teléfono. No cierra las sesiones abiertas.",
    roles: PERSONAS,
    escribe: true,
    entrada: z.object({ id: z.string().regex(/^[0-9a-f]{16}$/, "Ese equipo no es válido.").optional().describe("El id que da cuenta.equipos. Sin id, todos.") }),
    ejecutar: async (ctx, e) => {
      const r = await ctx.db.prepare("UPDATE equipos_recordados SET olvidado = 1 WHERE usuario_id = ? AND olvidado = 0 AND (? = '' OR substr(id, 1, 16) = ?)").bind(ctx.usuario.id, e.id ?? "", e.id ?? "").run();
      if (e.id && !r.meta.changes) throw new ErrorUsuario("Ese equipo ya no estaba recordado.", "no_encontrado");
      await sentenciaBitacora(ctx, { entidad: "usuario", entidadId: ctx.usuario.id, accion: "equipo olvidado", despues: { cuantos: r.meta.changes } }).run();
      return { olvidados: r.meta.changes };
    },
  }),
];
