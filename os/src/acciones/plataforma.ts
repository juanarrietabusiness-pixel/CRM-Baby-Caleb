import { z } from "zod";
import { accion } from "./registro";
import { ADMIN } from "../nucleo/roles";
import { hoyPanama, todos } from "../nucleo/db";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { ErrorUsuario } from "../nucleo/errores";
import { formatoDinero } from "../nucleo/dinero";
import type { Ctx } from "../nucleo/contexto";
import type { Env } from "../env";
import { EMPRESAS, type EmpresaRegistrada } from "../plataforma/empresas.gen";
import { buscarEmpresa, recursosDe } from "../plataforma/tenencia";
import { puenteDe } from "../canales/puente";

/**
 * «Mis clientes»: los negocios que alquilan el sistema, para quien lo alquila.
 *
 * De la base de cada negocio salen SOLO estados: si se instaló, cuándo entró
 * alguien por última vez, si sus canales están conectados y si su respaldo está
 * al día. Nunca un contacto, un monto, un mensaje ni el nombre de una persona.
 * Lo que deben sale de la base de la agencia, donde ella misma les factura.
 */
export type EstadoCanal = "conectado" | "caido" | "apagado" | "sin_conectar";

export interface ClienteSistema {
  slug: string;
  nombre: string;
  direccion: string | null;
  instalada: boolean;
  /** Negocio de prueba o de demostración de la propia agencia: no pide atención. */
  propia: boolean;
  /** Hace cuántos días entró alguien. null = nunca. */
  dias_sin_entrar: number | null;
  ultimo_ingreso_en: number | null;
  whatsapp: EstadoCanal;
  otros_canales_caidos: number;
  respaldo_en: number | null;
  respaldo_bien: boolean;
  /** Lo que hay que atender, en palabras. */
  avisos: string[];
  /** false = su base no contestó. */
  contesta: boolean;
  servicio: "activo" | "por_pagar" | "suspendido";
  plan: { nombre: string; precio_texto: string } | null;
  cobro: { contacto_id: string; cliente: string; debe: number; debe_texto: string; vencido: number; vencido_texto: string } | null;
}

const DIA = 86_400_000;
/** Un negocio que no entra en una semana es un cliente que se está yendo. */
export const DIAS_AUSENTE = 7;

const aTiempo = <T>(p: Promise<T>, ms: number): Promise<T | null> => Promise.race([p.catch(() => null), new Promise<null>((ok) => setTimeout(() => ok(null), ms))]);

async function estadoDe(env: Env, e: EmpresaRegistrada, ahora: number): Promise<Omit<ClienteSistema, "cobro" | "plan">> {
  const base = { slug: e.slug, nombre: e.slug, direccion: e.hosts[0] ? `https://${e.hosts[0]}` : null, instalada: false, servicio: "activo" as ClienteSistema["servicio"], propia: e.propia, dias_sin_entrar: null, ultimo_ingreso_en: null, whatsapp: "sin_conectar" as EstadoCanal, otros_canales_caidos: 0, respaldo_en: null, respaldo_bien: false, avisos: [] as string[], contesta: true };
  try {
    const { db } = recursosDe(env, e);
    const r = await db.batch<Record<string, unknown>>([
      db.prepare("SELECT nombre, instalada, servicio FROM empresa WHERE id = 1"),
      db.prepare("SELECT MAX(en) AS en FROM accesos WHERE evento IN ('ingreso', 'llave_mcp')"),
      db.prepare("SELECT id, tipo, modo, activo, (ultimo_error IS NOT NULL AND ultimo_error <> '') AS falla FROM canales"),
      db.prepare("SELECT creado_en, verificado FROM respaldos ORDER BY creado_en DESC LIMIT 1"),
      db.prepare("SELECT COUNT(*) AS n FROM errores_del_sistema WHERE en >= ?").bind(ahora - 7 * DIA),
      db.prepare("SELECT COUNT(*) AS n FROM soporte_entradas WHERE estado = 'permitida' AND vence_en > ?").bind(ahora),
    ]);
    const emp = r[0]!.results[0];
    if (!emp) return { ...base, contesta: false, avisos: ["Su base no tiene los datos de la empresa."] };
    const ingreso = Number(r[1]!.results[0]?.en ?? 0) || null;
    const canales = r[2]!.results as { id: string; tipo: string; modo: string; activo: number; falla: number }[];
    const reales = canales.filter((k) => k.modo === "real");
    const wa = reales.filter((k) => k.tipo.startsWith("whatsapp"));
    let whatsapp: EstadoCanal = wa.length ? "apagado" : "sin_conectar";
    for (const k of wa.filter((x) => x.activo)) {
      let bien = !k.falla;
      if (k.tipo === "whatsapp_qr") {
        const est = await aTiempo(puenteDe(env, e.slug).estado(k.id), 3000);
        bien = !!(est?.ok && est.datos.conectado);
      }
      whatsapp = bien ? "conectado" : "caido";
      if (!bien) break;
    }
    const otros = reales.filter((k) => k.activo && k.falla && !k.tipo.startsWith("whatsapp")).length;
    const resp = r[3]!.results[0];
    const instalada = emp.instalada === 1;
    const dias = ingreso ? Math.floor((ahora - ingreso) / DIA) : null;
    const respaldoEn = resp ? Number(resp.creado_en) : null;
    const avisos: string[] = [];
    if (!instalada) avisos.push("Todavía no crea su cuenta: mándele su enlace.");
    else {
      if (emp.servicio === "suspendido") avisos.push("Su servicio está en pausa.");
      if (whatsapp === "caido") avisos.push("Se le cayó el WhatsApp.");
      if (whatsapp === "apagado") avisos.push("Tiene el WhatsApp apagado.");
      if (otros) avisos.push(`${otros === 1 ? "Otro canal tiene" : `${otros} canales tienen`} un problema.`);
      if (dias === null) avisos.push("Nunca ha entrado.");
      else if (dias >= DIAS_AUSENTE) avisos.push(`Lleva ${dias} días sin entrar.`);
      if (!respaldoEn || ahora - respaldoEn > 2 * DIA || resp?.verificado !== 1) avisos.push("Su último respaldo no está al día.");
      const fallas = Number(r[4]!.results[0]?.n ?? 0);
      if (fallas) avisos.push(fallas === 1 ? "Se le cayó una pantalla esta semana." : `Se le cayó una pantalla ${fallas} veces esta semana.`);
      if (Number(r[5]!.results[0]?.n ?? 0)) avisos.push("Le dio permiso a Soporte para entrar.");
    }
    return { ...base, nombre: String(emp.nombre || e.slug), instalada, servicio: emp.servicio as ClienteSistema["servicio"], dias_sin_entrar: dias, ultimo_ingreso_en: ingreso, whatsapp, otros_canales_caidos: otros, respaldo_en: respaldoEn, respaldo_bien: !!resp && resp.verificado === 1, avisos: e.propia ? [] : avisos };
  } catch (err) {
    console.error("mis clientes: una base no contestó", e.slug, err);
    return { ...base, contesta: false, avisos: ["Su base no contesta."] };
  }
}

async function misClientes(ctx: Ctx): Promise<ClienteSistema[]> {
  const negocios = EMPRESAS.filter((e) => !e.plataforma);
  const [estados, cobros, planes] = await Promise.all([
    Promise.all(negocios.map((e) => estadoDe(ctx.env, e, ctx.ahora))),
    todos<{ slug: string; contacto_id: string; cliente: string; debe: number; vencido: number }>(
      ctx.db,
      `SELECT x.slug, x.contacto_id, c.nombre AS cliente,
              COALESCE(SUM(f.total - f.pagado - f.acreditado), 0) AS debe,
              COALESCE(SUM(CASE WHEN f.vence < ? THEN f.total - f.pagado - f.acreditado END), 0) AS vencido
         FROM clientes_del_sistema x JOIN contactos c ON c.id = x.contacto_id
         LEFT JOIN facturas f ON f.contacto_id = x.contacto_id AND f.estado = 'publicada' AND f.tipo = 'factura' AND f.total - f.pagado - f.acreditado > 0
        GROUP BY x.slug`,
      hoyPanama(ctx.ahora),
    ),
    todos<{ slug: string; nombre: string; precio: number }>(ctx.db, "SELECT x.slug, a.nombre, i.precio FROM igualas_del_sistema x JOIN igualas i ON i.id = x.iguala_id AND i.estado = 'activa' JOIN articulos a ON a.id = i.articulo_id"),
  ]);
  const plan = new Map(planes.map((p) => [p.slug, { nombre: p.nombre, precio_texto: formatoDinero(p.precio) }]));
  const de = new Map(cobros.map((k) => [k.slug, k]));
  return estados
    .map((e) => {
      const k = de.get(e.slug);
      const cobro = k ? { contacto_id: k.contacto_id, cliente: k.cliente, debe: k.debe, debe_texto: formatoDinero(k.debe), vencido: k.vencido, vencido_texto: formatoDinero(k.vencido) } : null;
      return { ...e, avisos: k?.vencido ? [`Le debe ${formatoDinero(k.vencido)} vencidos.`, ...e.avisos] : e.avisos, plan: plan.get(e.slug) ?? null, cobro };
    })
    .sort((a, b) => Number(a.propia) - Number(b.propia) || b.avisos.length - a.avisos.length || a.nombre.localeCompare(b.nombre));
}

export const accionesPlataforma = [
  accion({
    id: "plataforma.clientes",
    modulo: "inicio",
    titulo: "Mis clientes (los negocios que alquilan el sistema)",
    descripcion:
      "Cada negocio que usa el sistema con su ESTADO: si ya se instaló, hace cuántos días entró alguien, si su WhatsApp está conectado o se cayó, si su respaldo está al día, qué plan tiene, si está en pausa y cuánto le debe a la agencia. Nunca trae contactos, mensajes ni montos de esos negocios.",
    roles: ADMIN,
    soloPlataforma: true,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) => {
      const clientes = await misClientes(ctx);
      return { total: clientes.filter((x) => !x.propia).length, por_atender: clientes.filter((x) => x.avisos.length).length, clientes };
    },
  }),
  accion({
    id: "plataforma.a_quien_cobrar",
    modulo: "inicio",
    titulo: "Decir a quién se le cobra un negocio",
    descripcion: "Une un negocio del sistema (slug, de plataforma.clientes) con el contacto de la agencia que paga la mensualidad, para ver si debe. Sin contacto_id, quita la unión.",
    roles: ADMIN,
    soloPlataforma: true,
    escribe: true,
    entrada: z.object({ slug: z.string().trim().min(2).max(31), contacto_id: z.string().trim().max(60).optional() }),
    ejecutar: async (ctx, e) => {
      const emp = buscarEmpresa(e.slug);
      if (!emp || emp.plataforma) throw new ErrorUsuario("Ese negocio no existe.", "no_encontrado");
      if (e.contacto_id && !(await todos(ctx.db, "SELECT 1 FROM contactos WHERE id = ? AND archivado = 0", e.contacto_id)).length) throw new ErrorUsuario("Ese contacto no existe.", "no_encontrado");
      await ctx.db.batch([
        e.contacto_id
          ? ctx.db.prepare("INSERT INTO clientes_del_sistema (slug, contacto_id, puesto_por, puesto_en) VALUES (?, ?, ?, ?) ON CONFLICT (slug) DO UPDATE SET contacto_id = excluded.contacto_id, puesto_por = excluded.puesto_por, puesto_en = excluded.puesto_en").bind(e.slug, e.contacto_id, ctx.usuario.id, ctx.ahora)
          : ctx.db.prepare("DELETE FROM clientes_del_sistema WHERE slug = ?").bind(e.slug),
        sentenciaBitacora(ctx, { entidad: "cliente_del_sistema", entidadId: e.slug, accion: e.contacto_id ? "a quién se le cobra" : "sin cobro", despues: { contacto_id: e.contacto_id ?? null } }),
      ]);
      return { slug: e.slug, contacto_id: e.contacto_id ?? null };
    },
  }),
];
