import { z } from "zod";
import { accion } from "./registro";
import { ADMIN } from "../nucleo/roles";
import { id as nuevoId, todos, uno } from "../nucleo/db";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { ErrorUsuario } from "../nucleo/errores";
import { cifrar } from "../seguridad/cripto";
import { exigirNegocio } from "../plataforma/alquiler";
import { MODULOS_DE_PLAN, aplicarPlantilla, olvidarLlaveIa, paseDeEntrada, pedirEntrada, plantillasDe, publicarNovedad, usoDe, type Novedad } from "../plataforma/agencia";

/**
 * El panel de la agencia: cuánto usa cada negocio y qué le falla, entrar a
 * ayudar (solo con su permiso), contarles lo nuevo, las plantillas con que
 * nacen y la llave de la IA que va incluida en los planes.
 */
const DE_LA_AGENCIA = { modulo: "inicio", roles: ADMIN, soloPlataforma: true } as const;
const SLUG = z.string().trim().min(2).max(31);
const MODULOS_VALIDOS = new Set(MODULOS_DE_PLAN.map((m) => m.id));

export function exigirModulos(ids: string[]): string[] {
  const malos = ids.filter((m) => !MODULOS_VALIDOS.has(m));
  if (malos.length) throw new ErrorUsuario(`No existe el módulo «${malos[0]}». Los que hay: ${[...MODULOS_VALIDOS].join(", ")}.`, "invalido");
  return [...new Set(ids)];
}

async function exigirPlantilla(db: D1Database, pid: string) {
  const p = (await plantillasDe(db)).find((x) => x.id === pid);
  if (!p) throw new ErrorUsuario("Esa plantilla no existe.", "no_encontrado");
  return p;
}

export const accionesAgencia = [
  // ── Uso y errores ──
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.uso",
    titulo: "Cuánto usa un negocio y qué le ha fallado",
    descripcion: "De un negocio (slug): su plan y sus límites, cuántas personas entran, cuántas facturas y conversaciones lleva en el mes, lo gastado en IA, las fallas del sistema de los últimos días (dónde y qué, sin datos del negocio) y los permisos de entrada de Soporte. Solo cuentas: nunca un cliente, un monto ni un mensaje.",
    escribe: false,
    entrada: z.object({ slug: SLUG }),
    ejecutar: (ctx, e) => usoDe(ctx.env, exigirNegocio(e.slug), ctx.ahora),
  }),

  // ── Entrar como soporte ──
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.pedir_entrada",
    titulo: "Pedirle permiso a un negocio para entrar a ayudarle",
    descripcion: "Le pide permiso a un negocio (slug) para entrar a su sistema como Soporte. Al negocio le llega el aviso con el motivo y decide si lo permite y por cuántas horas. Sin su permiso nadie entra. Sensible.",
    escribe: true,
    sensible: true,
    sinRepetir: 30,
    resumen: (e) => `Pedirle permiso a ${e.slug} para entrar como soporte: «${e.motivo}»`,
    entrada: z.object({ slug: SLUG, motivo: z.string().trim().min(5).max(300).describe("Para qué: lo lee el negocio antes de decidir.") }),
    ejecutar: async (ctx, e) => ({ slug: e.slug, ...(await pedirEntrada(ctx, exigirNegocio(e.slug), e.motivo)) }),
  }),
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.entrar",
    titulo: "Entrar a un negocio como Soporte",
    descripcion: "Con el permiso vigente del negocio, da un pase de un solo uso (dos minutos) para entrar a su sistema como Soporte. Queda anotado aquí y allá quién entró y cuándo. Solo desde el panel, por una persona.",
    escribe: true,
    soloPanel: true,
    entrada: z.object({ slug: SLUG }),
    ejecutar: async (ctx, e) => ({ slug: e.slug, url: await paseDeEntrada(ctx, exigirNegocio(e.slug)) }),
  }),

  // ── Novedades ──
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.novedades",
    titulo: "Novedades publicadas",
    descripcion: "Lo que se les ha contado a los negocios sobre lo nuevo del sistema, y a cuántos llegó.",
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) => ({ novedades: await todos<Novedad>(ctx.db, "SELECT id, titulo, texto, enlace, publicada_en, por, negocios FROM novedades ORDER BY publicada_en DESC LIMIT 30") }),
  }),
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.publicar_novedad",
    titulo: "Contarles una novedad a los negocios",
    descripcion: "Publica una novedad del sistema (título y texto) en el panel de todos los negocios, o solo de los que se digan (solo: lista de slugs). Les llega un aviso y queda en su pantalla de Novedades. Sensible.",
    escribe: true,
    sensible: true,
    sinRepetir: 60,
    resumen: (e) => `Publicar la novedad «${e.titulo}» ${e.solo?.length ? `a ${e.solo.join(", ")}` : "a todos los negocios"}`,
    entrada: z.object({
      titulo: z.string().trim().min(3).max(120),
      texto: z.string().trim().min(3).max(2000),
      enlace: z.string().trim().regex(/^\/[A-Za-z0-9/_?=&#-]*$/, "Una ruta del sistema, como /facturas/nueva.").max(200).optional().describe("Una pantalla del sistema a donde lleva, p. ej. /gastos/nuevo."),
      solo: z.array(SLUG).max(100).optional(),
    }),
    ejecutar: async (ctx, e) => {
      e.solo?.forEach((s) => exigirNegocio(s));
      return publicarNovedad(ctx, { titulo: e.titulo, texto: e.texto, ...(e.enlace ? { enlace: e.enlace } : {}) }, e.solo);
    },
  }),

  // ── Plantillas ──
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.plantillas",
    titulo: "Plantillas por tipo de negocio",
    descripcion: "Los puntos de partida con que nace un negocio: qué vende y qué módulos trae encendidos. Hay tres de fábrica y las propias.",
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) => ({ plantillas: await plantillasDe(ctx.db), modulos: MODULOS_DE_PLAN.map((m) => ({ id: m.id, nombre: m.nombre })) }),
  }),
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.guardar_plantilla",
    titulo: "Guardar una plantilla de negocio",
    descripcion: "Crea una plantilla propia (nombre, qué vende y los módulos que trae encendidos) o cambia una con id. Las de fábrica no se cambian: se copian con otro nombre.",
    escribe: true,
    sinRepetir: 5,
    entrada: z.object({
      id: z.string().min(3).optional(),
      nombre: z.string().trim().min(2).max(80),
      descripcion: z.string().trim().max(300).optional(),
      modo: z.enum(["productos", "servicios", "ambos"]),
      modulos: z.array(z.string()).max(40),
    }),
    ejecutar: async (ctx, e) => {
      if (e.id?.startsWith("fab_")) throw new ErrorUsuario("Las plantillas de fábrica no se cambian. Guárdela con otro nombre.", "invalido");
      const modulos = exigirModulos(e.modulos);
      const pid = e.id ?? nuevoId("pla");
      if (e.id && !(await uno(ctx.db, "SELECT 1 FROM plantillas_de_negocio WHERE id = ? AND activa = 1", e.id))) throw new ErrorUsuario("Esa plantilla no existe.", "no_encontrado");
      await ctx.db.batch([
        ctx.db.prepare("INSERT INTO plantillas_de_negocio (id, nombre, descripcion, modo, modulos, creada_en) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET nombre = excluded.nombre, descripcion = excluded.descripcion, modo = excluded.modo, modulos = excluded.modulos")
          .bind(pid, e.nombre, e.descripcion ?? "", e.modo, JSON.stringify(modulos), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "plantilla_de_negocio", entidadId: pid, accion: e.id ? "cambiada" : "creada", despues: { nombre: e.nombre, modo: e.modo, modulos } }),
      ]);
      return exigirPlantilla(ctx.db, pid);
    },
  }),
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.quitar_plantilla",
    titulo: "Quitar una plantilla de negocio",
    descripcion: "Deja de ofrecer una plantilla propia. Los negocios que nacieron con ella no cambian.",
    escribe: true,
    entrada: z.object({ id: z.string().min(3) }),
    ejecutar: async (ctx, e) => {
      const r = await ctx.db.prepare("UPDATE plantillas_de_negocio SET activa = 0 WHERE id = ? AND activa = 1").bind(e.id).run();
      if (!r.meta.changes) throw new ErrorUsuario(e.id.startsWith("fab_") ? "Las plantillas de fábrica no se quitan." : "Esa plantilla no existe.", "no_encontrado");
      await sentenciaBitacora(ctx, { entidad: "plantilla_de_negocio", entidadId: e.id, accion: "quitada" }).run();
      return { id: e.id, quitada: true };
    },
  }),
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.aplicar_plantilla",
    titulo: "Ponerle una plantilla a un negocio",
    descripcion: "Deja a un negocio (slug) con los módulos de una plantilla: enciende los suyos y apaga los demás. No borra ningún dato. El giro (qué vende) solo se cambia si el negocio todavía no creó su cuenta. Sensible.",
    escribe: true,
    sensible: true,
    resumen: (e) => `Ponerle la plantilla ${e.plantilla_id} a ${e.slug}`,
    entrada: z.object({ slug: SLUG, plantilla_id: z.string().min(3) }),
    ejecutar: async (ctx, e) => {
      const p = await exigirPlantilla(ctx.db, e.plantilla_id);
      return { slug: e.slug, plantilla: p.nombre, ...(await aplicarPlantilla(ctx, exigirNegocio(e.slug), p)) };
    },
  }),

  // ── La IA incluida ──
  accion({
    ...DE_LA_AGENCIA,
    id: "plataforma.conectar_ia",
    titulo: "Llave de la IA que va incluida en los planes",
    descripcion: "Guarda (cifrada) la llave de Anthropic de la agencia. La usan solo los negocios cuyo plan trae la IA incluida y que no pusieron su propia llave, cada uno hasta el tope mensual de su plan. Vacía, la quita. Solo desde el panel.",
    escribe: true,
    soloPanel: true,
    entrada: z.object({ llave: z.string().trim().max(300) }),
    ejecutar: async (ctx, e) => {
      if (e.llave && !/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(e.llave)) throw new ErrorUsuario("Eso no parece una llave de Anthropic: empieza con sk-ant-.", "invalido");
      await ctx.db.batch([
        e.llave
          ? ctx.db.prepare("UPDATE empresa SET ajustes = json_set(ajustes, '$.alquiler', json_set(COALESCE(json_extract(ajustes, '$.alquiler'), '{}'), '$.ia', ?)), actualizada_en = ? WHERE id = 1").bind(await cifrar(e.llave, ctx.env.OS_MASTER_KEY), ctx.ahora)
          : ctx.db.prepare("UPDATE empresa SET ajustes = json_remove(ajustes, '$.alquiler.ia'), actualizada_en = ? WHERE id = 1").bind(ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: e.llave ? "llave de la IA incluida puesta" : "llave de la IA incluida quitada" }),
      ]);
      olvidarLlaveIa();
      return { conectada: !!e.llave };
    },
  }),
];
