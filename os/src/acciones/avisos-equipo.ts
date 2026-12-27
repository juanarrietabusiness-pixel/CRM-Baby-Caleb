import { z } from "zod";
import { accion } from "./registro";
import { PERSONAS } from "../nucleo/roles";
import { id, todos, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { sentenciaBitacora } from "../nucleo/bitacora";
import type { Ctx } from "../nucleo/contexto";
import { cifrar, descifrar } from "../seguridad/cripto";
import { deB64url, endpointValido, mandarPush, nuevasLlavesPush, type EquipoPush, type LlavesPush } from "../nucleo/push";

/** Las llaves con que el negocio firma sus avisos. Se crean solas la primera vez. */
export async function llavesPush(ctx: Pick<Ctx, "db" | "env" | "ahora">): Promise<LlavesPush> {
  const leer = () => uno<{ publica: string; privada_cifrada: string }>(ctx.db, "SELECT publica, privada_cifrada FROM push_llaves WHERE id = 1");
  let f = await leer();
  if (!f) {
    const n = await nuevasLlavesPush();
    await ctx.db.prepare("INSERT OR IGNORE INTO push_llaves (id, publica, privada_cifrada, creada_en) VALUES (1, ?, ?, ?)").bind(n.publica, await cifrar(n.privada, ctx.env.OS_MASTER_KEY), ctx.ahora).run();
    f = (await leer())!;
  }
  return { publica: f.publica, privada: await descifrar(f.privada_cifrada, ctx.env.OS_MASTER_KEY) };
}

type FilaEquipo = EquipoPush & { id: string; usuario_id: string; rol: string };
/** Lo que llega al teléfono (lo lee public/sw.js). */
interface Mensaje { titulo: string; texto: string; url: string; marca: string; conv?: string }

async function repartir(ctx: Ctx, a: FilaEquipo[], m: Mensaje, llaves: LlavesPush): Promise<number> {
  const sitio = ctx.origen?.startsWith("https://") ? ctx.origen : "https://juancitoads.com";
  const r = await Promise.all(
    a.map(async (q) => {
      const como = await mandarPush(q, m, llaves, sitio, ctx.ahora).catch(() => "fallo" as const);
      if (como === "fuera") await ctx.db.prepare("DELETE FROM push_equipos WHERE id = ?").bind(q.id).run();
      else if (como === "ok") await ctx.db.prepare("UPDATE push_equipos SET ultimo_en = ? WHERE id = ?").bind(ctx.ahora, q.id).run();
      return como === "ok";
    }),
  );
  return r.filter(Boolean).length;
}

const TITULOS: Record<string, string> = { conversacion: "Mensaje de un cliente", por_confirmar: "Espera su aprobación" };

/**
 * Los avisos que faltan por salir a los teléfonos. Se toman de una vez (UPDATE
 * … RETURNING) para que dos peticiones a la vez no manden el mismo dos veces.
 */
export async function despacharAvisosPush(ctx: Ctx): Promise<number> {
  const lista = await todos<{ id: string; para_roles: string; tipo: string; texto: string; enlace: string | null; entidad: string | null; entidad_id: string | null; creado_en: number }>(
    ctx.db,
    "UPDATE avisos SET push = 'enviado' WHERE id IN (SELECT id FROM avisos WHERE push = 'pendiente' ORDER BY creado_en LIMIT 20) RETURNING id, para_roles, tipo, texto, enlace, entidad, entidad_id, creado_en",
  );
  if (!lista.length) return 0;
  const equipos = await todos<FilaEquipo>(ctx.db, "SELECT q.id, q.usuario_id, q.endpoint, q.p256dh, q.auth, u.rol FROM push_equipos q JOIN usuarios u ON u.id = q.usuario_id WHERE u.activo = 1");
  if (!equipos.length) return 0;
  const llaves = await llavesPush(ctx);
  let n = 0;
  for (const a of lista) {
    // Lo de hace rato ya no es noticia: queda en el Inicio.
    if (a.creado_en < ctx.ahora - 3600_000) continue;
    const roles = a.para_roles.split(",");
    let para = equipos.filter((q) => roles.includes(q.rol));
    const conv = a.entidad === "conversacion" ? a.entidad_id : null;
    if (conv) {
      const v = await uno<{ asignada_a: string | null }>(ctx.db, "SELECT asignada_a FROM conversaciones WHERE id = ?", conv);
      // La que ya tiene dueño le suena solo a esa persona.
      if (v?.asignada_a) para = equipos.filter((q) => q.usuario_id === v.asignada_a);
    }
    n += await repartir(ctx, para, { titulo: TITULOS[conv ? "conversacion" : a.tipo] ?? "Aviso", texto: a.texto.slice(0, 300), url: a.enlace ?? "/", marca: conv ? `conv-${conv}` : a.id, ...(conv ? { conv } : {}) }, llaves);
  }
  return n;
}

const b64u = z.string().regex(/^[A-Za-z0-9_-]+$/, "Esa llave no es válida.");

export const accionesAvisosEquipo = [
  accion({
    id: "cuenta.apariencia",
    modulo: "ajustes",
    titulo: "Cambiar la apariencia (claro u oscuro)",
    descripcion: "Pone su panel en claro, en oscuro o como esté el teléfono o la computadora. Es de cada persona: no les cambia nada a los demás.",
    roles: PERSONAS,
    escribe: true,
    entrada: z.object({ tema: z.enum(["claro", "oscuro", "equipo"]).describe("equipo = lo que tenga puesto el teléfono o la computadora.") }),
    ejecutar: async (ctx, e) => {
      await ctx.db.prepare("UPDATE usuarios SET tema = ? WHERE id = ?").bind(e.tema, ctx.usuario.id).run();
      return { tema: e.tema };
    },
  }),
  accion({
    id: "cuenta.vista",
    modulo: "ajustes",
    titulo: "Escoger mi modo: fácil o avanzado",
    descripcion: "facil = pantallas con lo esencial (menos campos, menos columnas, sin palabras técnicas) y lo demás detrás de «Más opciones». avanzado = todo a la vista. negocio = lo que tenga puesto el negocio. Es de cada persona y no apaga nada ni quita permisos. Quien lleva la contabilidad siempre ve el avanzado.",
    roles: PERSONAS,
    escribe: true,
    entrada: z.object({ vista: z.enum(["facil", "avanzado", "negocio"]) }),
    ejecutar: async (ctx, e) => {
      await ctx.db.prepare("UPDATE usuarios SET vista = ? WHERE id = ?").bind(e.vista === "negocio" ? null : e.vista, ctx.usuario.id).run();
      return { vista: e.vista };
    },
  }),
  accion({
    id: "avisos.equipos",
    modulo: "ajustes",
    titulo: "Ver dónde le llegan los avisos",
    descripcion: "Los teléfonos y computadoras donde usted encendió los avisos: ahí suena cuando un cliente espera a una persona o algo pide su aprobación, aunque el sistema esté cerrado.",
    roles: PERSONAS,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) => ({ filas: await todos<{ id: string; nombre: string; creado_en: number; ultimo_en: number | null }>(ctx.db, "SELECT id, nombre, creado_en, ultimo_en FROM push_equipos WHERE usuario_id = ? ORDER BY creado_en DESC", ctx.usuario.id) }),
  }),
  accion({
    id: "avisos.encender_equipo",
    modulo: "ajustes",
    titulo: "Encender los avisos en este equipo",
    descripcion: "Deja este navegador recibiendo los avisos aunque el sistema esté cerrado. El permiso lo da la persona en su teléfono o computadora.",
    roles: PERSONAS,
    escribe: true,
    soloPanel: true,
    entrada: z.object({
      endpoint: z.string().refine(endpointValido, "Este navegador usa un servicio de avisos que no conocemos."),
      p256dh: b64u.refine((s) => { try { const b = deB64url(s); return b.length === 65 && b[0] === 4; } catch { return false; } }, "Esa llave no es válida."),
      auth: b64u.refine((s) => { try { return deB64url(s).length === 16; } catch { return false; } }, "Esa llave no es válida."),
      nombre: z.string().trim().max(60).default(""),
    }),
    ejecutar: async (ctx, e) => {
      // Un navegador, una persona: si entra otra en el mismo equipo, los avisos pasan a ser suyos.
      await ctx.db
        .prepare("INSERT INTO push_equipos (id, usuario_id, endpoint, p256dh, auth, nombre, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (endpoint) DO UPDATE SET usuario_id = excluded.usuario_id, p256dh = excluded.p256dh, auth = excluded.auth, nombre = excluded.nombre")
        .bind(id("peq"), ctx.usuario.id, e.endpoint, e.p256dh, e.auth, e.nombre, ctx.ahora)
        .run();
      return { encendido: true };
    },
  }),
  accion({
    id: "avisos.quitar_equipo",
    modulo: "ajustes",
    titulo: "Apagar los avisos en un equipo",
    descripcion: "Ese teléfono o computadora deja de recibir sus avisos. Sin id, todos los suyos.",
    roles: PERSONAS,
    escribe: true,
    entrada: z.object({ id: z.string().max(40).optional().describe("El id que da avisos.equipos."), endpoint: z.string().max(1000).optional().describe("Lo usa el navegador para apagarse él mismo.") }),
    ejecutar: async (ctx, e) => {
      const r = await ctx.db.prepare("DELETE FROM push_equipos WHERE usuario_id = ? AND (? = '' OR id = ?) AND (? = '' OR endpoint = ?)").bind(ctx.usuario.id, e.id ?? "", e.id ?? "", e.endpoint ?? "", e.endpoint ?? "").run();
      if (e.id && !r.meta.changes) throw new ErrorUsuario("Ese equipo ya no estaba.", "no_encontrado");
      if (r.meta.changes) await sentenciaBitacora(ctx, { entidad: "usuario", entidadId: ctx.usuario.id, accion: "avisos apagados", despues: { equipos: r.meta.changes } }).run();
      return { apagados: r.meta.changes };
    },
  }),
  accion({
    id: "avisos.probar",
    modulo: "ajustes",
    titulo: "Mandarme un aviso de prueba",
    descripcion: "Manda un aviso de prueba a los equipos de usted, para comprobar que suena.",
    roles: PERSONAS,
    escribe: true,
    entrada: z.object({}),
    ejecutar: async (ctx) => {
      const mios = await todos<FilaEquipo>(ctx.db, "SELECT id, usuario_id, endpoint, p256dh, auth, '' AS rol FROM push_equipos WHERE usuario_id = ?", ctx.usuario.id);
      if (!mios.length) throw new ErrorUsuario("Primero encienda los avisos en su teléfono o computadora: Mi cuenta › Avisos en este equipo.");
      const n = await repartir(ctx, mios, { titulo: "Aviso de prueba", texto: "Así le va a llegar cuando un cliente lo necesite.", url: "/", marca: "prueba" }, await llavesPush(ctx));
      if (!n) throw new ErrorUsuario("No llegó a ninguno. Apague y vuelva a encender los avisos en ese equipo.");
      return { equipos: n };
    },
  }),
];
