import { z } from "zod";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import { moduloEncendido } from "../nucleo/empresa";
import { hoyPanama, id as nuevoId, todos, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { formatoDinero, impuestoDe } from "../nucleo/dinero";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { sentenciaAviso } from "../nucleo/avisos";
import { NUMERO_TOMADO, subirContador } from "../nucleo/secuencias";
import { correoValido, normalizarCelular } from "../nucleo/formatos";
import { calcularLinea, cantidadMil, sentenciasLineas, totalesDe, type Impuesto, type Linea } from "../nucleo/lineas";
import { cifrar, iguales, sha256, token } from "../seguridad/cripto";
import { batchConInventario, bodegaPrincipal, existenciasDe, sentenciasSalida } from "../inventario/existencias";
import { lineaEnvio, sentenciasEntrega, type Zona } from "./envios";
import { MODOS_META, ajustesMeta, datosDePersona, enviarEventosMeta, estadoMeta, eventoCompra, sentenciaEventoMeta } from "../web/meta";
import { sqlDelModo } from "../nucleo/giro";

// ── Ajustes de la tienda web ───────────────────────────────────────────────
export interface AjustesWeb {
  llave_hash: string | null;
  llave_pista: string;
  llave_creada_en: number | null;
  crear_entrega: boolean;
}

export function ajustesWeb(e: Empresa): AjustesWeb {
  const a = (e.ajustes.web ?? {}) as Partial<AjustesWeb>;
  return {
    llave_hash: typeof a.llave_hash === "string" && a.llave_hash ? a.llave_hash : null,
    llave_pista: typeof a.llave_pista === "string" ? a.llave_pista : "",
    llave_creada_en: typeof a.llave_creada_en === "number" ? a.llave_creada_en : null,
    crear_entrega: a.crear_entrega !== false,
  };
}

/** ¿Es esta la llave de la tienda? (se compara el hash, en tiempo constante) */
export async function llaveWebValida(emp: Empresa, cabecera: string | null | undefined): Promise<boolean> {
  const a = ajustesWeb(emp);
  const m = /^Bearer\s+(jweb_[A-Za-z0-9_-]{20,100})$/.exec(cabecera ?? "");
  if (!a.llave_hash || !m) return false;
  return iguales(await sha256(m[1]!), a.llave_hash);
}

function estadoWeb(e: Empresa, origen?: string) {
  const a = ajustesWeb(e);
  return {
    tiene_llave: !!a.llave_hash,
    llave_pista: a.llave_pista ? `jweb_…${a.llave_pista}` : "",
    llave_creada_en: a.llave_creada_en,
    crear_entrega: a.crear_entrega,
    api: origen ? `${origen}/api/web` : "/api/web",
    meta: estadoMeta(e),
  };
}

// ── El catálogo que ve la tienda: precio y si hay, nunca el costo ni cuánto ─
export async function catalogoWeb(db: D1Database, emp: Empresa) {
  const filas = await todos<{ id: string; codigo: string | null; nombre: string; descripcion: string; categoria: string; unidad: string; tipo: string; precio: number; impuesto: Impuesto; lleva_inventario: number }>(
    db,
    `SELECT id, codigo, nombre, descripcion, categoria, unidad, tipo, precio, impuesto, lleva_inventario FROM articulos WHERE activo = 1 AND tipo <> 'iguala' AND ${sqlDelModo(emp.modo)} ORDER BY categoria COLLATE NOCASE, nombre COLLATE NOCASE LIMIT 2000`,
  );
  const conInventario = moduloEncendido(emp, "inventario") ? filas.filter((a) => a.tipo === "producto" && a.lleva_inventario).map((a) => a.id) : [];
  const hay = await existenciasDe(db, conInventario, await bodegaPrincipal(db));
  const llevan = new Set(conInventario);
  return filas.map((a) => {
    const itbms = impuestoDe(a.precio, a.impuesto);
    return {
      id: a.id,
      codigo: a.codigo,
      nombre: a.nombre,
      descripcion: a.descripcion,
      categoria: a.categoria,
      unidad: a.unidad,
      tipo: a.tipo,
      precio: a.precio,
      itbms,
      precio_con_itbms: a.precio + itbms,
      precio_texto: formatoDinero(a.precio + itbms),
      disponible: !llevan.has(a.id) || (hay.get(a.id) ?? 0) > 0,
    };
  });
}

// ── El pedido que llega de la tienda ──────────────────────────────────────
export const PEDIDO_WEB = z.object({
  externo_id: z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9._:-]+$/, "Use letras, números, punto, guion o dos puntos.").describe("El número del pedido en la tienda. Mandar el mismo dos veces no crea dos ventas."),
  cliente: z.object({
    nombre: z.string().trim().min(2).max(120),
    celular: z.string().trim().max(30).optional(),
    correo: z.string().trim().max(200).optional(),
    direccion: z.string().trim().max(500).optional(),
    referencia: z.string().trim().max(500).optional(),
  }),
  lineas: z
    .array(z.object({ codigo: z.string().trim().max(60).optional(), articulo_id: z.string().trim().max(60).optional(), cantidad: cantidadMil }))
    .min(1)
    .max(100)
    .describe("Qué compró: código o id y cantidad. El precio NO se manda: sale de la base."),
  zona: z.string().trim().max(80).optional().describe("Zona de envío (id o nombre): agrega su tarifa."),
  pago: z.object({ metodo: z.string().trim().max(40).optional(), referencia: z.string().trim().max(120).optional() }).optional().describe("Lo que el cliente dice que pagó. Caja lo valida: el navegador no decide un pago."),
  nota: z.string().trim().max(1000).optional(),
  meta: z
    .object({
      fbp: z.string().max(200).optional(),
      fbc: z.string().max(200).optional(),
      client_user_agent: z.string().max(400).optional(),
      client_ip_address: z.string().max(64).optional(),
      event_source_url: z.string().max(500).optional(),
    })
    .optional(),
});
export type PedidoWeb = z.infer<typeof PEDIDO_WEB>;

export const eventIdDe = (externo: string) => `pedido-${externo}`;

async function respuestaPedido(db: D1Database, externo: string) {
  const p = await uno<{ externo_id: string; venta_id: string; entrega_id: string | null; total: number; meta_event_id: string | null; numero: string; estado: string; entrega: string | null; entrega_estado: string | null }>(
    db,
    `SELECT p.externo_id, p.venta_id, p.entrega_id, p.total, p.meta_event_id, v.numero, v.estado, e.numero AS entrega, e.estado AS entrega_estado
     FROM pedidos_web p JOIN ventas v ON v.id = p.venta_id LEFT JOIN entregas e ON e.id = p.entrega_id WHERE p.externo_id = ?`,
    externo,
  );
  if (!p) return null;
  return {
    externo_id: p.externo_id,
    venta_id: p.venta_id,
    numero: p.numero,
    estado: p.estado,
    total: p.total,
    total_texto: formatoDinero(p.total),
    entrega: p.entrega,
    entrega_estado: p.entrega_estado,
    meta_event_id: p.meta_event_id,
  };
}

export async function verPedidoWeb(db: D1Database, externo: string) {
  return respuestaPedido(db, externo);
}

/**
 * Registra un pedido de la tienda: contacto (lo encuentra por celular o
 * correo, o lo crea), venta confirmada con los precios DE LA BASE, salida del
 * inventario, entrega, evento para Meta y aviso a Caja para validar el pago.
 * Todo en UNA transacción: si falta mercancía, no queda nada a medias.
 */
export async function registrarPedidoWeb(ctx: Ctx, emp: Empresa, p: PedidoWeb) {
  const previo = await respuestaPedido(ctx.db, p.externo_id);
  if (previo) return { repetido: true, pedido: previo };

  const celular = p.cliente.celular ? normalizarCelular(p.cliente.celular) : null;
  if (p.cliente.celular && !celular) throw new ErrorUsuario("cliente.celular: no parece un número de teléfono.");
  const correo = p.cliente.correo ? p.cliente.correo.toLowerCase() : null;
  if (correo && !correoValido(correo)) throw new ErrorUsuario("cliente.correo: no parece un correo.");
  if (!celular && !correo) throw new ErrorUsuario("cliente: hace falta el celular o el correo para poder contactarlo.");

  // Los artículos y su precio salen de la base, nunca del navegador.
  const vid = nuevoId("ven");
  const lineas: Linea[] = [];
  for (const [i, l] of p.lineas.entries()) {
    const clave = l.articulo_id || l.codigo;
    if (!clave) throw new ErrorUsuario(`lineas.${i}: falta el código o el id del producto.`);
    const a = await uno<{ id: string; codigo: string | null; nombre: string; precio: number; impuesto: Impuesto; tipo: string; activo: number }>(
      ctx.db,
      "SELECT id, codigo, nombre, precio, impuesto, tipo, activo FROM articulos WHERE id = ? OR codigo = ?",
      clave,
      clave,
    );
    if (!a || !a.activo || a.tipo === "iguala") throw new ErrorUsuario(`lineas.${i}: no vendemos «${clave}» (no existe o ya no está a la venta).`, "no_encontrado");
    const c = calcularLinea(l.cantidad, a.precio, 0, a.impuesto);
    lineas.push({ id: nuevoId("lin"), documento_id: vid, orden: i, articulo_id: a.id, descripcion: a.nombre, cantidad: l.cantidad, precio: a.precio, descuento_bp: 0, impuesto: a.impuesto, base: c.base, itbms: c.itbms, total: c.total });
  }
  let zona: Zona | null = null;
  if (p.zona) {
    if (!moduloEncendido(emp, "envios")) throw new ErrorUsuario("zona: esta tienda no tiene envíos encendidos.");
    zona = await uno<Zona>(ctx.db, "SELECT * FROM zonas_envio WHERE activa = 1 AND (id = ? OR nombre = ?)", p.zona, p.zona);
    if (!zona) throw new ErrorUsuario(`zona: no hay una zona de envío «${p.zona}».`, "no_encontrado");
    lineas.push(lineaEnvio(zona, vid, lineas.length));
  }
  const t = totalesDe(lineas);
  const fecha = hoyPanama(ctx.ahora);

  // El contacto: por celular, por correo, o nuevo.
  const existente =
    (celular ? await uno<{ id: string; nombre: string }>(ctx.db, "SELECT id, nombre FROM contactos WHERE celular = ?", celular) : null) ??
    (correo ? await uno<{ id: string; nombre: string }>(ctx.db, "SELECT id, nombre FROM contactos WHERE lower(correo) = ? ORDER BY creado_en LIMIT 1", correo) : null);
  const cid = existente?.id ?? nuevoId("con");
  const stContacto = existente
    ? [ctx.db.prepare("UPDATE contactos SET es_cliente = 1, archivado = 0, direccion = COALESCE(NULLIF(direccion, ''), ?), correo = COALESCE(correo, ?), actualizado_en = ? WHERE id = ?").bind(p.cliente.direccion ?? null, correo, ctx.ahora, cid)]
    : [
        ctx.db
          .prepare(
            `INSERT INTO contactos (id, tipo, nombre, celular, correo, direccion, es_cliente, origen, creado_por, creado_en, actualizado_en)
             VALUES (?, 'persona', ?, ?, ?, ?, 1, 'web', ?, ?, ?)`,
          )
          .bind(cid, p.cliente.nombre, celular, correo, p.cliente.direccion ?? null, ctx.usuario.id, ctx.ahora, ctx.ahora),
      ];

  const salida = await sentenciasSalida(ctx, emp, lineas, { tipo: "venta", id: vid, numero: `web ${p.externo_id}` }, fecha);
  const crearEntrega = moduloEncendido(emp, "envios") && ajustesWeb(emp).crear_entrega && !!p.cliente.direccion;
  const eid = crearEntrega ? nuevoId("ent") : null;
  const meta = ajustesMeta(emp);
  const eventId = meta.modo !== "apagado" ? eventIdDe(p.externo_id) : null;
  const pid = nuevoId("pw");
  const pago = p.pago?.metodo ? `Dice que pagó por ${p.pago.metodo}${p.pago.referencia ? ` (ref. ${p.pago.referencia})` : ""}` : "Sin pago reportado";

  const st: D1PreparedStatement[] = [
    ...stContacto,
    subirContador(ctx.db, "venta"),
    ctx.db
      .prepare(
        `INSERT INTO ventas (id, numero, contacto_id, vendedor_id, estado, fecha, valida_hasta, subtotal, descuento, itbms, total, nota, origen, creada_por, creada_en, actualizada_en)
         VALUES (?, ${NUMERO_TOMADO}, ?, NULL, 'confirmada', ?, NULL, ?, ?, ?, ?, ?, 'web', ?, ?, ?)`,
      )
      .bind(vid, "venta", cid, fecha, t.subtotal, t.descuento, t.itbms, t.total, [`Pedido web ${p.externo_id}`, p.nota ?? ""].filter(Boolean).join(" · ").slice(0, 2000), ctx.usuario.id, ctx.ahora, ctx.ahora),
    ...sentenciasLineas(ctx.db, lineas),
    ...salida,
    ...(eid
      ? sentenciasEntrega(ctx, eid, { venta_id: vid, contacto_id: cid, zona_id: zona?.id ?? null, direccion: p.cliente.direccion!, referencia: p.cliente.referencia ?? "", celular, fecha, cobrar: 0, nota: `Pedido web ${p.externo_id}` })
      : []),
    ctx.db
      .prepare("INSERT INTO pedidos_web (id, externo_id, venta_id, entrega_id, contacto_id, total, pago_metodo, pago_referencia, meta_event_id, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(pid, p.externo_id, vid, eid, cid, t.total, p.pago?.metodo ?? "", p.pago?.referencia ?? "", eventId, ctx.ahora),
    sentenciaAviso(ctx, {
      para: ["caja", "gerencia", "administrador"],
      tipo: "pedido_web",
      texto: `Pedido web ${p.externo_id} de ${p.cliente.nombre} por ${formatoDinero(t.total)}. ${pago}: confirme el pago y facture.`,
      enlace: `/ventas/${vid}`,
      entidad: "venta",
      entidadId: vid,
    }),
    sentenciaBitacora(ctx, { entidad: "venta", entidadId: vid, accion: "pedido_web", despues: { externo_id: p.externo_id, total: t.total, contacto_id: cid, entrega_id: eid } }),
  ];
  if (eventId) {
    const persona = await datosDePersona({ correo, celular, nombre: p.cliente.nombre, contacto_id: cid });
    const contenidos = lineas.filter((l) => l.articulo_id).map((l) => ({ id: l.articulo_id!, quantity: Math.max(1, Math.round(l.cantidad / 1000)), item_price: l.precio }));
    st.push(sentenciaEventoMeta(ctx, { event_id: eventId, evento: "Purchase", origen_tipo: "venta", origen_id: vid, payload: eventoCompra({ event_id: eventId, event_time: ctx.ahora, numero: p.externo_id, total: t.total, contenidos, persona, navegador: p.meta ?? {} }) }));
  }
  try {
    await batchConInventario(ctx.db, st);
  } catch (e) {
    // Dos veces el mismo pedido al mismo tiempo: el segundo devuelve lo del primero.
    if (/UNIQUE constraint failed: pedidos_web/.test(String(e))) {
      const ya = await respuestaPedido(ctx.db, p.externo_id);
      if (ya) return { repetido: true, pedido: ya };
    }
    throw e;
  }
  return { repetido: false, pedido: (await respuestaPedido(ctx.db, p.externo_id))! };
}

const QUIEN_MIRA = ["caja", "contador", "gerencia", "administrador", "agente"] as const;

export const accionesWeb = [
  accion({
    id: "web.estado",
    modulo: "web",
    titulo: "Estado de la tienda web",
    descripcion: "Si la tienda tiene llave para mandar pedidos (nunca la devuelve), si crea la entrega sola, la dirección de la API y cómo está la conexión con Meta.",
    roles: QUIEN_MIRA,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => estadoWeb(emp, ctx.origen),
  }),
  accion({
    id: "web.ajustes",
    modulo: "web",
    titulo: "Ajustes de la tienda web",
    descripcion: "crear_entrega: si un pedido web con dirección crea solo su entrega en Envíos (por defecto sí).",
    roles: ["gerencia", "administrador"],
    escribe: true,
    entrada: z.object({ crear_entrega: z.boolean() }),
    ejecutar: async (ctx, e, emp) => {
      const antes = ajustesWeb(emp);
      const ajustes = { ...emp.ajustes, web: { ...antes, crear_entrega: e.crear_entrega } };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify(ajustes), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "ajustes_web", antes: { crear_entrega: antes.crear_entrega }, despues: { crear_entrega: e.crear_entrega } }),
      ]);
      return estadoWeb({ ...emp, ajustes }, ctx.origen);
    },
  }),
  accion({
    id: "web.generar_llave",
    modulo: "web",
    titulo: "Generar la llave de la tienda",
    descripcion: "Crea (o cambia) la llave con la que la tienda manda pedidos. Se muestra UNA vez; la anterior deja de servir. Solo en el panel.",
    roles: ["gerencia", "administrador"],
    escribe: true,
    soloPanel: true,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => {
      const llave = `jweb_${token(32)}`;
      const antes = ajustesWeb(emp);
      const web = { ...antes, llave_hash: await sha256(llave), llave_pista: llave.slice(-4), llave_creada_en: ctx.ahora };
      const ajustes = { ...emp.ajustes, web };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify(ajustes), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: antes.llave_hash ? "llave_web_cambiada" : "llave_web_creada", despues: { pista: web.llave_pista } }),
      ]);
      return { llave, aviso: "Cópiela ahora: no se vuelve a mostrar. Va en el servidor de la tienda, nunca en el código que corre en el navegador." };
    },
  }),
  accion({
    id: "web.quitar_llave",
    modulo: "web",
    titulo: "Quitar la llave de la tienda",
    descripcion: "La tienda deja de poder mandar pedidos hasta que se genere otra llave.",
    roles: ["gerencia", "administrador"],
    escribe: true,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => {
      const ajustes = { ...emp.ajustes, web: { ...ajustesWeb(emp), llave_hash: null, llave_pista: "", llave_creada_en: null } };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify(ajustes), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "llave_web_quitada" }),
      ]);
      return estadoWeb({ ...emp, ajustes }, ctx.origen);
    },
  }),
  accion({
    id: "web.catalogo",
    modulo: "web",
    titulo: "Catálogo que ve la tienda",
    descripcion: "Lo que la tienda web puede mostrar: nombre, precio con ITBMS y si está disponible (sí/no). Nunca el costo ni cuántas unidades quedan.",
    roles: ["vendedor", ...QUIEN_MIRA],
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => ({ filas: await catalogoWeb(ctx.db, emp) }),
  }),
  accion({
    id: "web.pedidos",
    modulo: "web",
    titulo: "Pedidos de la tienda web",
    descripcion: "Los pedidos que llegaron de la tienda, con su venta, su entrega, lo que dijo que pagó y si ya se facturó.",
    roles: ["vendedor", ...QUIEN_MIRA],
    escribe: false,
    entrada: z.object({ texto: z.string().trim().max(100).optional(), pagina: z.number().int().min(1).optional() }),
    ejecutar: async (ctx, e) => {
      const cond: string[] = [];
      const p: unknown[] = [];
      if (e.texto) {
        const t = `%${e.texto.replace(/[%_]/g, "")}%`;
        cond.push("(w.externo_id LIKE ? OR v.numero LIKE ? OR c.nombre LIKE ?)");
        p.push(t, t, t);
      }
      const where = cond.length ? `WHERE ${cond.join(" AND ")}` : "";
      const base = `FROM pedidos_web w JOIN ventas v ON v.id = w.venta_id JOIN contactos c ON c.id = w.contacto_id LEFT JOIN entregas e ON e.id = w.entrega_id ${where}`;
      const pagina = e.pagina ?? 1;
      const total = (await uno<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n ${base}`, ...p))?.n ?? 0;
      const filas = await todos<{ externo_id: string; venta_id: string; numero: string; estado: string; cliente: string; total: number; pago_metodo: string; pago_referencia: string; entrega: string | null; entrega_estado: string | null; creado_en: number; factura_id: string | null }>(
        ctx.db,
        `SELECT w.externo_id, w.venta_id, v.numero, v.estado, v.factura_id, c.nombre AS cliente, w.total, w.pago_metodo, w.pago_referencia, e.numero AS entrega, e.estado AS entrega_estado, w.creado_en ${base} ORDER BY w.creado_en DESC LIMIT 50 OFFSET ?`,
        ...p,
        (pagina - 1) * 50,
      );
      return { total, pagina, filas: filas.map((f) => ({ ...f, total_texto: formatoDinero(f.total) })) };
    },
  }),
  accion({
    id: "web.registrar_pedido",
    modulo: "web",
    titulo: "Registrar un pedido de la tienda",
    descripcion:
      "Lo mismo que hace la API de la tienda (POST /api/web/pedidos): crea la venta confirmada con precios de la base, saca el inventario, crea la entrega, avisa a Meta y a Caja. Si el externo_id ya llegó, devuelve el mismo pedido.",
    roles: ["gerencia", "administrador"],
    escribe: true,
    entrada: PEDIDO_WEB,
    ejecutar: async (ctx, e, emp) => {
      const r = await registrarPedidoWeb(ctx, emp, e);
      await enviarEventosMeta(ctx, emp).catch(() => null);
      return r;
    },
  }),
  accion({
    id: "meta.estado",
    modulo: "web",
    titulo: "Estado de la conexión con Meta",
    descripcion: "Modo (apagado, simulado, real), ID del píxel, si hay token (nunca lo devuelve) y cuántos eventos están por mandar o fallaron.",
    roles: QUIEN_MIRA,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => {
      const n = await todos<{ estado: string; n: number }>(ctx.db, "SELECT estado, COUNT(*) AS n FROM eventos_meta GROUP BY estado");
      return { ...estadoMeta(emp), eventos: Object.fromEntries(n.map((x) => [x.estado, x.n])) };
    },
  }),
  accion({
    id: "meta.configurar",
    modulo: "web",
    titulo: "Configurar Meta (API de Conversiones)",
    descripcion:
      "Modo (apagado, simulado o real), ID del píxel, código de prueba (test_event_code, para verlos en el Administrador de eventos) y versión de la API. El token de acceso solo se escribe en el panel, nunca por MCP.",
    roles: ["gerencia", "administrador"],
    escribe: true,
    entrada: z.object({
      modo: z.enum(MODOS_META),
      pixel_id: z.string().trim().regex(/^\d{0,20}$/, "El ID del píxel son solo números.").optional(),
      token: z.string().trim().max(500).optional(),
      quitar_token: z.boolean().optional(),
      test_event_code: z.string().trim().max(40).optional(),
      version: z.string().trim().regex(/^v\d{1,2}\.\d$/, "Como v23.0").optional(),
    }),
    ejecutar: async (ctx, e, emp) => {
      if (e.token && ctx.canal !== "panel") throw new ErrorUsuario("El token de Meta se escribe solo en el panel (Web › Ajustes), nunca por aquí.", "prohibido");
      const antes = ajustesMeta(emp);
      let tokenCifrado = antes.token;
      if (e.quitar_token) tokenCifrado = null;
      else if (e.token) tokenCifrado = await cifrar(e.token, ctx.env.OS_MASTER_KEY);
      const nuevo = { modo: e.modo, pixel_id: e.pixel_id ?? antes.pixel_id, token: tokenCifrado, test_event_code: e.test_event_code ?? antes.test_event_code, version: e.version ?? antes.version };
      if (nuevo.modo === "real" && (!nuevo.pixel_id || !nuevo.token)) throw new ErrorUsuario("Para el modo real hacen falta el ID del píxel y el token de la API de Conversiones.");
      const ajustes = { ...emp.ajustes, meta: nuevo };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify(ajustes), ctx.ahora),
        sentenciaBitacora(ctx, {
          entidad: "empresa",
          entidadId: "1",
          accion: "meta",
          antes: { modo: antes.modo, pixel_id: antes.pixel_id, token: !!antes.token },
          despues: { modo: nuevo.modo, pixel_id: nuevo.pixel_id, token: !!nuevo.token, test_event_code: !!nuevo.test_event_code },
        }),
      ]);
      return estadoMeta({ ...emp, ajustes });
    },
  }),
  accion({
    id: "meta.eventos",
    modulo: "web",
    titulo: "Eventos mandados a Meta",
    descripcion: "Los eventos (compras) que se le mandaron o se le van a mandar a Meta, con su estado y la respuesta. No incluye datos de la persona en claro.",
    roles: QUIEN_MIRA,
    escribe: false,
    entrada: z.object({ estado: z.enum(["pendiente", "enviado", "simulado", "error", "descartado"]).optional(), pagina: z.number().int().min(1).optional() }),
    ejecutar: async (ctx, e) => {
      const where = e.estado ? "WHERE estado = ?" : "";
      const p = e.estado ? [e.estado] : [];
      const pagina = e.pagina ?? 1;
      const total = (await uno<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM eventos_meta ${where}`, ...p))?.n ?? 0;
      const filas = await todos<{ id: string; event_id: string; evento: string; origen_tipo: string; origen_id: string; estado: string; intentos: number; respuesta: string | null; creado_en: number; enviado_en: number | null; valor: number | null }>(
        ctx.db,
        `SELECT id, event_id, evento, origen_tipo, origen_id, estado, intentos, respuesta, creado_en, enviado_en, json_extract(payload, '$.custom_data.value') AS valor FROM eventos_meta ${where} ORDER BY creado_en DESC LIMIT 50 OFFSET ?`,
        ...p,
        (pagina - 1) * 50,
      );
      return { total, pagina, filas };
    },
  }),
  accion({
    id: "meta.enviar",
    modulo: "web",
    titulo: "Mandar a Meta lo pendiente",
    descripcion: "Manda ahora los eventos pendientes o que fallaron (también se reintenta solo cada noche).",
    roles: ["caja", "gerencia", "administrador", "agente"],
    escribe: true,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => enviarEventosMeta(ctx, emp, 100),
  }),
];
