import { z } from "zod";
import { accion } from "./registro";
import { ADMIN } from "../nucleo/roles";
import { hoyPanama, jsonSeguro, todos, uno } from "../nucleo/db";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { sentenciaAtender, sentenciaAviso } from "../nucleo/avisos";
import { ErrorUsuario } from "../nucleo/errores";
import { formatoDinero } from "../nucleo/dinero";
import type { Ctx } from "../nucleo/contexto";
import type { Rol } from "../nucleo/roles";
import { cifrar, sha256, token } from "../seguridad/cripto";
import { buscarEmpresa } from "../plataforma/tenencia";
import { EMPRESAS } from "../plataforma/empresas.gen";
import { ajustesAlquiler, ctxEn, cuidarAlquiler, exigirNegocio, pedirAlta, ponerServicio, revisarAltas, type Alta } from "../plataforma/alquiler";
import { hacer } from "./ejecutar";
import { limitesDelPlan, plantillasDe, ponerLimites, sincronizarPlan } from "../plataforma/agencia";
import { exigirModulos } from "./agencia";
import { aCentavos } from "../nucleo/dinero";

/**
 * Alquilar el sistema: planes y precios (vacíos hasta que alguien los ponga),
 * qué plan paga cada negocio, qué pasa si no paga, sus pedidos de ayuda y el
 * alta de un negocio nuevo. Todo solo en la empresa que lo alquila.
 */
const DE_LA_AGENCIA = { modulo: "inicio", roles: ADMIN, soloPlataforma: true } as const;
const SLUG = z.string().trim().min(2).max(31);
const PRECIO = z.union([z.number(), z.string()]).describe("Precio SIN ITBMS, en dólares (p. ej. 25 o 25.50).");
const CADA = { mensual: "al mes", trimestral: "cada tres meses", anual: "al año" } as const;

export interface Plan {
  articulo_id: string;
  nombre: string;
  incluye: string;
  precio: number;
  precio_texto: string;
  periodicidad: keyof typeof CADA;
  negocios: number;
  /** Los módulos que incluye. null = todos. */
  modulos: string[] | null;
  /** Cuántas personas pueden entrar. null = sin tope. */
  usuarios: number | null;
  ia_incluida: boolean;
  /** Tope de la IA incluida, en centavos al mes. */
  ia_tope: number | null;
}

export async function planesDe(db: D1Database): Promise<Plan[]> {
  const filas = await todos<Omit<Plan, "precio_texto" | "modulos" | "ia_incluida"> & { periodicidad: Plan["periodicidad"] | null; modulos: string | null; ia_incluida: number }>(
    db,
    `SELECT p.articulo_id, a.nombre, p.incluye, a.precio, a.periodicidad, p.modulos, p.usuarios, p.ia_incluida, p.ia_tope,
            (SELECT COUNT(*) FROM igualas_del_sistema x JOIN igualas i ON i.id = x.iguala_id WHERE i.articulo_id = p.articulo_id AND i.estado = 'activa') AS negocios
       FROM planes_alquiler p JOIN articulos a ON a.id = p.articulo_id WHERE p.activo = 1 AND a.activo = 1 ORDER BY a.precio, a.nombre`,
  );
  return filas.map((f) => {
    const periodicidad = f.periodicidad ?? "mensual";
    return { ...f, periodicidad, precio_texto: `${formatoDinero(f.precio)} ${CADA[periodicidad]}`, modulos: f.modulos ? jsonSeguro<string[] | null>(f.modulos, null) : null, ia_incluida: f.ia_incluida === 1 };
  });
}

const exigirPlan = async (ctx: Ctx, aid: string) => {
  const p = (await planesDe(ctx.db)).find((x) => x.articulo_id === aid);
  if (!p) throw new ErrorUsuario("Ese plan no existe.", "no_encontrado");
  return p;
};

export interface PedidoCliente { id: string; slug: string; negocio: string; ticket_id: string; numero: string; asunto: string; detalle: string; pantalla: string; quien: string; estado: "abierto" | "respondido" | "cerrado"; respuesta: string; creado_en: number }

const RESERVADOS = new Set(["www", "api", "mcp", "admin", "app", "mail", "e", "calendario"]);

export const accionesAlquiler = [
  // ── Planes ──
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.planes",
    titulo: "Planes de alquiler y cómo se cobra",
    descripcion: "Los planes con que se alquila el sistema (nombre, qué incluye, precio) y las reglas de cobro: si las mensualidades se preparan solas, si el negocio ve el aviso de vencida y si se pausa por falta de pago.",
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => ({ planes: await planesDe(ctx.db), cobro: ajustesAlquiler(emp) }),
  }),
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.guardar_plan",
    titulo: "Guardar un plan de alquiler",
    descripcion: "Crea un plan (nombre, precio SIN ITBMS, cada cuánto se cobra y qué incluye) o cambia uno con articulo_id. Cambiar el precio vale para los negocios nuevos: quien ya lo tiene sigue con el suyo hasta que se le vuelva a poner el plan.",
    escribe: true,
    sinRepetir: 5,
    aprobacion: "igualas",
    resumen: (e) => `${e.articulo_id ? "Cambiar" : "Crear"} el plan «${e.nombre}» a $${e.precio}`,
    entrada: z.object({
      articulo_id: z.string().min(3).optional(),
      nombre: z.string().trim().min(2).max(140),
      precio: PRECIO,
      periodicidad: z.enum(["mensual", "trimestral", "anual"]).optional(),
      incluye: z.string().trim().max(1000).optional(),
      modulos: z.array(z.string()).max(40).nullable().optional().describe("Los módulos que incluye (ids de plataforma.plantillas). null = todos. Sin esto, queda como estaba."),
      usuarios: z.number().int().min(1).max(500).nullable().optional().describe("Cuántas personas pueden entrar. null = sin tope."),
      ia_incluida: z.boolean().optional().describe("La IA va por cuenta de la agencia (con su llave), hasta ia_tope al mes."),
      ia_tope: PRECIO.nullable().optional().describe("Tope de la IA incluida por negocio, en dólares al mes. Obligatorio si ia_incluida."),
    }),
    ejecutar: async (ctx, e, emp) => {
      const modulos = e.modulos ? exigirModulos(e.modulos) : e.modulos;
      const tope = e.ia_tope === undefined || e.ia_tope === null ? e.ia_tope : aCentavos(e.ia_tope);
      if (emp.modo === "productos") throw new ErrorUsuario("Para alquilar el sistema su empresa tiene que vender servicios: se cambia en Ajustes › Su negocio.", "invalido");
      if (e.articulo_id) await exigirPlan(ctx, e.articulo_id);
      const ficha = { nombre: e.nombre, precio: e.precio, periodicidad: e.periodicidad ?? "mensual" };
      const a = e.articulo_id
        ? await hacer<{ id: string }>(ctx, "articulos.actualizar", { id: e.articulo_id, ...ficha }, { confirmada: true })
        : await hacer<{ id: string }>(ctx, "articulos.crear", { tipo: "iguala", ...ficha }, { confirmada: true });
      const aid = e.articulo_id ?? a.id;
      await ctx.db.batch([
        ctx.db.prepare("INSERT INTO planes_alquiler (articulo_id, incluye, creado_en) VALUES (?, ?, ?) ON CONFLICT (articulo_id) DO UPDATE SET incluye = excluded.incluye, activo = 1").bind(aid, e.incluye ?? "", ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "plan_de_alquiler", entidadId: aid, accion: e.articulo_id ? "cambiado" : "creado", despues: ficha }),
      ]);
      // Lo que incluye: solo se toca lo que se mandó.
      const antes = (await exigirPlan(ctx, aid));
      const queda = {
        modulos: modulos === undefined ? antes.modulos : modulos,
        usuarios: e.usuarios === undefined ? antes.usuarios : e.usuarios,
        ia_incluida: e.ia_incluida ?? antes.ia_incluida,
        ia_tope: tope === undefined ? antes.ia_tope : tope,
      };
      if (queda.ia_incluida && !(queda.ia_tope && queda.ia_tope > 0)) throw new ErrorUsuario("Para incluir la IA diga el tope por negocio al mes: sin tope no se incluye.", "invalido");
      await ctx.db.prepare("UPDATE planes_alquiler SET modulos = ?, usuarios = ?, ia_incluida = ?, ia_tope = ? WHERE articulo_id = ?")
        .bind(queda.modulos ? JSON.stringify(queda.modulos) : null, queda.usuarios ?? null, queda.ia_incluida ? 1 : 0, queda.ia_tope ?? null, aid).run();
      await sincronizarPlan(ctx, aid);
      return exigirPlan(ctx, aid);
    },
  }),
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.quitar_plan",
    titulo: "Quitar un plan de alquiler",
    descripcion: "Deja de ofrecer un plan. Los negocios que ya lo tienen lo siguen pagando igual.",
    escribe: true,
    entrada: z.object({ articulo_id: z.string().min(3) }),
    ejecutar: async (ctx, e) => {
      const p = await exigirPlan(ctx, e.articulo_id);
      await ctx.db.batch([
        ctx.db.prepare("UPDATE planes_alquiler SET activo = 0 WHERE articulo_id = ?").bind(e.articulo_id),
        sentenciaBitacora(ctx, { entidad: "plan_de_alquiler", entidadId: e.articulo_id, accion: "quitado" }),
      ]);
      return { nombre: p.nombre, quitado: true };
    },
  }),
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.reglas_de_cobro",
    titulo: "Reglas de cobro del alquiler",
    descripcion: "Enciende o apaga: preparar solas las mensualidades de cada mes (borradores que una persona publica), que el negocio vea en su panel que debe, y pausar a quien pase los días de gracia. La pausa viene apagada y necesita dias_gracia.",
    escribe: true,
    sensible: true,
    resumen: (e) => `Cambiar las reglas de cobro del alquiler${e.suspender ? `: pausar a los ${e.dias_gracia ?? "…"} días de vencida` : e.suspender === false ? ": sin pausa automática" : ""}`,
    entrada: z.object({ facturar: z.boolean().optional(), avisar: z.boolean().optional(), suspender: z.boolean().optional(), dias_gracia: z.number().int().min(1).max(120).nullable().optional().describe("Días después de vencida la factura.") }),
    ejecutar: async (ctx, e, emp) => {
      const { github_conectado: _, ...antes } = ajustesAlquiler(emp);
      const nuevo = { facturar: e.facturar ?? antes.facturar, avisar: e.avisar ?? antes.avisar, suspender: e.suspender ?? antes.suspender, dias_gracia: e.dias_gracia === undefined ? antes.dias_gracia : e.dias_gracia };
      if (nuevo.suspender && !nuevo.dias_gracia) throw new ErrorUsuario("Diga cuántos días espera antes de pausar.", "invalido");
      if (nuevo.suspender && !nuevo.avisar) throw new ErrorUsuario("Para pausar a alguien hay que avisarle antes: encienda también el aviso.", "invalido");
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = json_set(ajustes, '$.alquiler', json_set(COALESCE(json_extract(ajustes, '$.alquiler'), '{}'), '$.facturar', json(?), '$.avisar', json(?), '$.suspender', json(?), '$.dias_gracia', ?)), actualizada_en = ? WHERE id = 1")
          .bind(String(nuevo.facturar), String(nuevo.avisar), String(nuevo.suspender), nuevo.dias_gracia, ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "reglas de cobro del alquiler", antes, despues: nuevo }),
      ]);
      await cuidarAlquiler(ctx);
      return nuevo;
    },
  }),
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.conectar_github",
    titulo: "Llave para crear negocios desde aquí",
    descripcion: "Guarda (cifrada) la llave de GitHub con la que el sistema crea la base y la dirección de un negocio nuevo. Se pone una sola vez. Vacía, la quita.",
    escribe: true,
    soloPanel: true,
    entrada: z.object({ llave: z.string().trim().max(300) }),
    ejecutar: async (ctx, e) => {
      if (e.llave && !/^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/.test(e.llave)) throw new ErrorUsuario("Eso no parece una llave de GitHub: empieza con github_pat_.", "invalido");
      await ctx.db.batch([
        e.llave
          ? ctx.db.prepare("UPDATE empresa SET ajustes = json_set(ajustes, '$.alquiler', json_set(COALESCE(json_extract(ajustes, '$.alquiler'), '{}'), '$.github', ?)), actualizada_en = ? WHERE id = 1").bind(await cifrar(e.llave, ctx.env.OS_MASTER_KEY), ctx.ahora)
          : ctx.db.prepare("UPDATE empresa SET ajustes = json_remove(ajustes, '$.alquiler.github'), actualizada_en = ? WHERE id = 1").bind(ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: e.llave ? "llave de GitHub puesta" : "llave de GitHub quitada" }),
      ]);
      return { conectado: !!e.llave };
    },
  }),

  // ── Qué paga cada negocio y su servicio ──
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.poner_plan",
    titulo: "Ponerle un plan a un negocio",
    descripcion: "Dice qué plan paga un negocio (slug, de plataforma.clientes) y quién lo paga (contacto de la agencia). Crea su cobro mensual; si ya tenía otro plan, ese se termina. Sin articulo_id, le quita el plan. Puede llevar un precio propio.",
    escribe: true,
    sinRepetir: 10,
    aprobacion: "igualas",
    resumen: (e) => (e.articulo_id ? `Ponerle un plan de alquiler a ${e.slug}${e.precio !== undefined ? ` a $${e.precio}` : ""}` : `Quitarle el plan de alquiler a ${e.slug}`),
    entrada: z.object({
      slug: SLUG,
      articulo_id: z.string().min(3).optional().describe("El plan (de plataforma.planes)."),
      contacto_id: z.string().min(3).optional().describe("Quién paga. Si ya se dijo antes, no hace falta."),
      precio: PRECIO.optional(),
      inicio: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Escriba el mes como 2027-01.").optional().describe("Primer mes que se cobra (AAAA-MM). Por defecto, este (o el que viene, si este ya se le facturó)."),
    }),
    ejecutar: async (ctx, e) => {
      exigirNegocio(e.slug);
      const activa = await uno<{ id: string }>(ctx.db, "SELECT i.id FROM igualas_del_sistema x JOIN igualas i ON i.id = x.iguala_id WHERE x.slug = ? AND i.estado <> 'terminada' ORDER BY x.creada_en DESC LIMIT 1", e.slug);
      const terminar = async () => { if (activa) await hacer(ctx, "igualas.actualizar", { id: activa.id, estado: "terminada" }, { confirmada: true }); };
      if (!e.articulo_id) {
        await terminar();
        await ponerLimites(ctx, exigirNegocio(e.slug), null);
        await cuidarAlquiler(ctx);
        return { slug: e.slug, plan: null };
      }
      const plan = await exigirPlan(ctx, e.articulo_id);
      const paga = e.contacto_id ?? (await uno<{ contacto_id: string }>(ctx.db, "SELECT contacto_id FROM clientes_del_sistema WHERE slug = ?", e.slug))?.contacto_id;
      if (!paga) throw new ErrorUsuario("Diga quién paga: escoja el contacto.", "invalido");
      const mes = hoyPanama(ctx.ahora).slice(0, 7);
      const cobrado = await uno(ctx.db, "SELECT 1 FROM igualas_del_sistema x JOIN facturas f ON f.origen_tipo = 'iguala' AND f.origen_id = x.iguala_id AND f.periodo = ? AND f.estado IN ('borrador', 'publicada') WHERE x.slug = ?", mes, e.slug);
      const [a, m] = mes.split("-").map(Number) as [number, number];
      const siguiente = m === 12 ? `${a + 1}-01` : `${a}-${String(m + 1).padStart(2, "0")}`;
      const nueva = await hacer<{ id: string }>(ctx, "igualas.crear", { contacto_id: paga, articulo_id: plan.articulo_id, inicio: e.inicio ?? (cobrado ? siguiente : mes), ...(e.precio !== undefined ? { precio: e.precio } : {}) }, { confirmada: true });
      await ctx.db.batch([
        ctx.db.prepare("INSERT INTO igualas_del_sistema (iguala_id, slug, creada_en) VALUES (?, ?, ?)").bind(nueva.id, e.slug, ctx.ahora),
        ctx.db.prepare("INSERT INTO clientes_del_sistema (slug, contacto_id, puesto_por, puesto_en) VALUES (?, ?, ?, ?) ON CONFLICT (slug) DO UPDATE SET contacto_id = excluded.contacto_id, puesto_por = excluded.puesto_por, puesto_en = excluded.puesto_en").bind(e.slug, paga, ctx.usuario.id, ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "cliente_del_sistema", entidadId: e.slug, accion: "plan puesto", despues: { plan: plan.nombre, contacto_id: paga } }),
      ]);
      await terminar();
      await ponerLimites(ctx, exigirNegocio(e.slug), await limitesDelPlan(ctx.db, plan.articulo_id));
      return { slug: e.slug, plan: plan.nombre, iguala_id: nueva.id };
    },
  }),
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.pausar",
    titulo: "Pausar a un negocio",
    descripcion: "Deja un negocio en pausa: puede ver y descargar todo, pero no cambiar nada, y su bot no contesta (los mensajes de sus clientes se siguen guardando). Solo una persona lo reactiva.",
    escribe: true,
    sensible: true,
    resumen: (e) => `Poner en pausa a ${e.slug}`,
    entrada: z.object({ slug: SLUG, motivo: z.string().trim().max(200).optional().describe("Lo que verá el negocio. Sin esto, un texto neutro.") }),
    ejecutar: async (ctx, e) => {
      await ponerServicio(ctx, exigirNegocio(e.slug), { estado: "suspendido", texto: e.motivo || "Su servicio está en pausa. Puede ver y descargar todo; escríbanos por Soporte para reactivarlo.", manual: true });
      return { slug: e.slug, servicio: "suspendido" };
    },
  }),
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.reactivar",
    titulo: "Reactivar a un negocio",
    descripcion: "Quita la pausa de un negocio. Si la pausa automática está encendida y todavía debe, vuelve a pausarse en la próxima revisión: registre antes el pago o apáguela.",
    escribe: true,
    entrada: z.object({ slug: SLUG }),
    ejecutar: async (ctx, e) => {
      await ponerServicio(ctx, exigirNegocio(e.slug), { estado: "activo", texto: "" });
      return { slug: e.slug, servicio: "activo" };
    },
  }),

  // ── Alta ──
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.crear_negocio",
    titulo: "Crear un negocio nuevo",
    descripcion: "Crea un negocio vacío para un cliente que va a alquilar el sistema: su base, sus archivos y su dirección (<slug>crm.juancitoads.com). Tarda unos diez minutos y avisa al terminar. Puede quedar de una vez con quién paga y su plan.",
    escribe: true,
    sensible: true,
    sinRepetir: 60,
    resumen: (e) => `Crear el negocio «${e.nombre}» (${e.slug}crm.juancitoads.com)`,
    entrada: z.object({
      nombre: z.string().trim().min(2).max(120),
      slug: z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9-]{1,30}$/, "Solo letras minúsculas, números y guiones; empieza con letra.").describe("El principio de su dirección, p. ej. feria-del-lente."),
      modo: z.enum(["productos", "servicios", "ambos"]).optional().describe("Qué vende. Con plantilla, sale de ella."),
      plantilla_id: z.string().min(3).optional().describe("Con qué nace (de plataforma.plantillas): qué vende y sus módulos."),
      contacto_id: z.string().min(3).optional(),
      articulo_id: z.string().min(3).optional().describe("Su plan (de plataforma.planes)."),
    }),
    ejecutar: async (ctx, e, emp) => {
      if (RESERVADOS.has(e.slug) || EMPRESAS.some((x) => x.slug === e.slug)) throw new ErrorUsuario("Esa dirección ya está en uso. Escoja otra.", "conflicto");
      if (e.articulo_id && !e.contacto_id) throw new ErrorUsuario("Para ponerle un plan diga también quién paga.", "invalido");
      const plantilla = e.plantilla_id ? (await plantillasDe(ctx.db)).find((x) => x.id === e.plantilla_id) : null;
      if (e.plantilla_id && !plantilla) throw new ErrorUsuario("Esa plantilla no existe.", "no_encontrado");
      const modo = plantilla?.modo ?? e.modo;
      if (!modo) throw new ErrorUsuario("Diga qué vende el negocio o escoja una plantilla.", "invalido");
      if (e.articulo_id) await exigirPlan(ctx, e.articulo_id);
      if (e.contacto_id && !(await uno(ctx.db, "SELECT 1 FROM contactos WHERE id = ? AND archivado = 0", e.contacto_id))) throw new ErrorUsuario("Ese contacto no existe.", "no_encontrado");
      const otra = await uno<{ nombre: string }>(ctx.db, "SELECT nombre FROM altas_de_negocio WHERE estado = 'creando'");
      if (otra) throw new ErrorUsuario(`Todavía se está creando ${otra.nombre}. Espere a que termine.`, "conflicto");
      await pedirAlta(ctx.env, emp, e.slug, modo);
      await ctx.db.batch([
        ctx.db.prepare(`INSERT INTO altas_de_negocio (slug, nombre, modo, contacto_id, articulo_id, plantilla_id, pedida_por, creada_en, actualizada_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (slug) DO UPDATE SET nombre = excluded.nombre, modo = excluded.modo, contacto_id = excluded.contacto_id, articulo_id = excluded.articulo_id, plantilla_id = excluded.plantilla_id, estado = 'creando', detalle = '', pedida_por = excluded.pedida_por, creada_en = excluded.creada_en, actualizada_en = excluded.actualizada_en`)
          .bind(e.slug, e.nombre, modo, e.contacto_id ?? null, e.articulo_id ?? null, e.plantilla_id ?? null, ctx.usuario.id, ctx.ahora, ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "cliente_del_sistema", entidadId: e.slug, accion: "alta pedida", despues: { nombre: e.nombre, modo, ...(plantilla ? { plantilla: plantilla.nombre } : {}) } }),
      ]);
      return { slug: e.slug, estado: "creando", direccion: `https://${e.slug}crm.juancitoads.com` };
    },
  }),
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.altas",
    titulo: "Ver cómo va la creación de un negocio",
    descripcion: "Los negocios que se están creando o que no se pudieron crear. Al terminar uno, le deja su nombre, quién paga y su plan.",
    escribe: true,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => {
      await revisarAltas(ctx, emp);
      return { altas: await todos<Alta>(ctx.db, "SELECT slug, nombre, modo, contacto_id, articulo_id, estado, detalle, creada_en FROM altas_de_negocio WHERE estado <> 'lista' OR detalle <> '' ORDER BY creada_en DESC LIMIT 20") };
    },
  }),
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.enlace_de_cuenta",
    titulo: "Enlace para que el cliente cree su cuenta",
    descripcion: "Hace un enlace nuevo para que el dueño del negocio cree su cuenta. Sirve una sola vez y vence en 72 horas; el anterior deja de servir. Solo mientras no la haya creado.",
    escribe: true,
    soloPanel: true,
    entrada: z.object({ slug: SLUG }),
    ejecutar: async (ctx, e) => {
      const reg = exigirNegocio(e.slug);
      const codigo = token(24);
      const alla = ctxEn(ctx, reg);
      const r = await alla.db.prepare("UPDATE empresa SET codigo_instalacion_hash = ?, codigo_instalacion_vence = ? WHERE id = 1 AND instalada = 0").bind(await sha256(codigo), ctx.ahora + 72 * 3_600_000).run();
      if (!r.meta.changes) throw new ErrorUsuario("Ese negocio ya creó su cuenta. Si alguien no puede entrar, se restablece desde sus Usuarios.", "conflicto");
      await sentenciaBitacora(ctx, { entidad: "cliente_del_sistema", entidadId: e.slug, accion: "enlace de cuenta hecho" }).run();
      const f = await uno<{ nombre: string }>(alla.db, "SELECT nombre FROM empresa WHERE id = 1");
      return { slug: e.slug, nombre: f?.nombre || e.slug, enlace: `https://${reg.hosts[0] ?? `${e.slug}crm.juancitoads.com`}/instalar?codigo=${codigo}` };
    },
  }),

  // ── Soporte ──
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.soporte",
    titulo: "Pedidos de ayuda de los negocios",
    descripcion: "Lo que los negocios que alquilan el sistema han pedido por Soporte, con su estado.",
    escribe: false,
    entrada: z.object({ estado: z.enum(["abierto", "respondido", "cerrado", "todos"]).optional() }),
    ejecutar: async (ctx, e) => {
      const est = e.estado && e.estado !== "todos" ? e.estado : null;
      return { pedidos: await todos<PedidoCliente>(ctx.db, `SELECT id, slug, negocio, ticket_id, numero, asunto, detalle, pantalla, quien, estado, respuesta, creado_en FROM soporte_de_clientes ${est ? "WHERE estado = ?" : ""} ORDER BY estado = 'abierto' DESC, creado_en DESC LIMIT 100`, ...(est ? [est] : [])) };
    },
  }),
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.responder_soporte",
    titulo: "Responderle a un negocio que pidió ayuda",
    descripcion: "Contesta un pedido de ayuda (id, de plataforma.soporte). La respuesta le sale al negocio en su Soporte y le llega un aviso. Con cerrar, queda resuelto.",
    escribe: true,
    sensible: true,
    sinRepetir: 5,
    resumen: (e) => `Responderle a ${e.id.split(":")[0]}: «${e.respuesta.slice(0, 160)}»`,
    entrada: z.object({ id: z.string().min(3).max(120), respuesta: z.string().trim().min(2).max(3000), cerrar: z.boolean().optional() }),
    ejecutar: async (ctx, e) => {
      const p = await uno<PedidoCliente>(ctx.db, "SELECT * FROM soporte_de_clientes WHERE id = ?", e.id);
      if (!p) throw new ErrorUsuario("No encontré ese pedido de ayuda.", "no_encontrado");
      const reg = buscarEmpresa(p.slug);
      if (!reg) throw new ErrorUsuario("Ese negocio ya no está en el sistema.", "no_encontrado");
      const estado = e.cerrar ? "cerrado" : "respondido";
      const alla = ctxEn(ctx, reg);
      const quien = await uno<{ rol: Rol }>(alla.db, "SELECT u.rol FROM soporte_tickets t JOIN usuarios u ON u.id = t.creado_por WHERE t.id = ?", p.ticket_id);
      await alla.db.batch([
        alla.db.prepare("UPDATE soporte_tickets SET respuesta = ?, estado = ?, actualizado_en = ?, enviado = 1 WHERE id = ?").bind(e.respuesta, estado, ctx.ahora, p.ticket_id),
        sentenciaAviso(alla, { para: [quien?.rol ?? "administrador"], tipo: "soporte", texto: `Respondieron su pedido ${p.numero}: ${e.respuesta.slice(0, 120)}`, enlace: "/soporte", entidad: "soporte", entidadId: p.ticket_id }),
      ]);
      await ctx.db.batch([
        ctx.db.prepare("UPDATE soporte_de_clientes SET respuesta = ?, estado = ?, actualizado_en = ? WHERE id = ?").bind(e.respuesta, estado, ctx.ahora, p.id),
        sentenciaAtender(ctx, "soporte_de_clientes", p.id),
        sentenciaBitacora(ctx, { entidad: "soporte_de_clientes", entidadId: p.id, accion: "respuesta", despues: { estado } }),
      ]);
      await (await import("./conexiones")).despacharAvisos(alla).catch(() => 0);
      return { negocio: p.negocio, numero: p.numero, estado };
    },
  }),
];
