import { nuevosCodigos } from "../seguridad/respaldo";
import { z } from "zod";
import { accion } from "./registro";
import { ADMIN, MANDAN, PERSONAS, ROLES, TODOS, esRol } from "../nucleo/roles";
import { correr, id, jsonSeguro, todos, uno } from "../nucleo/db";
import { anotar, leerBitacora, sentenciaBitacora } from "../nucleo/bitacora";
import { ErrorUsuario } from "../nucleo/errores";
import { ID_SOPORTE, planDe } from "../nucleo/plan";
import { correoValido } from "../nucleo/formatos";
import { claveSegura, hashClave, sha256, token, verificarClave } from "../seguridad/cripto";
import { cerrarTodas } from "../seguridad/sesiones";
import type { Ctx } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import { ejecutarAccion } from "./ejecutar";
import { hacerRespaldo, listarRespaldos } from "../plataforma/respaldos";

// ── Notas y actividades ────────────────────────────────────────────────────
const ENTIDADES = ["contacto", "articulo", "empresa"] as const;

export const accionesNotas = [
  accion({
    id: "notas.agregar",
    modulo: "inicio",
    titulo: "Agregar nota o actividad",
    descripcion: "Agrega una nota, llamada, reunión, tarea, correo o WhatsApp al hilo de una ficha (contacto o artículo). Una tarea puede llevar fecha (vence, YYYY-MM-DD).",
    roles: TODOS,
    escribe: true,
    sinRepetir: 10,
    entrada: z.object({
      entidad: z.enum(ENTIDADES),
      entidad_id: z.string().min(1),
      texto: z.string().trim().min(1).max(4000),
      tipo: z.enum(["nota", "llamada", "reunion", "tarea", "correo", "whatsapp"]).optional(),
      vence: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }),
    ejecutar: async (ctx, e) => {
      const tabla = e.entidad === "contacto" ? "contactos" : e.entidad === "articulo" ? "articulos" : "empresa";
      const existe = await uno(ctx.db, `SELECT 1 AS x FROM ${tabla} WHERE id = ?`, e.entidad === "empresa" ? 1 : e.entidad_id);
      if (!existe) throw new ErrorUsuario("No encontré esa ficha.", "no_encontrado");
      const nid = id("not");
      await ctx.db.batch([
        ctx.db
          .prepare("INSERT INTO notas_actividades (id, entidad, entidad_id, tipo, texto, vence, usuario_id, quien, creada_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(nid, e.entidad, e.entidad_id, e.tipo ?? "nota", e.texto, e.vence ?? null, ctx.usuario.id, ctx.usuario.nombre, ctx.ahora),
        sentenciaBitacora(ctx, { entidad: e.entidad, entidadId: e.entidad_id, accion: `${e.tipo ?? "nota"} agregada`, despues: { nota: nid } }),
      ]);
      return { id: nid };
    },
  }),
  accion({
    id: "notas.listar",
    modulo: "inicio",
    titulo: "Ver el hilo de una ficha",
    descripcion: "Las notas y actividades de una ficha, de la más nueva a la más vieja.",
    roles: TODOS,
    escribe: false,
    entrada: z.object({ entidad: z.enum(ENTIDADES), entidad_id: z.string().min(1) }),
    ejecutar: (ctx, e) =>
      todos(ctx.db, "SELECT id, tipo, texto, vence, hecha, quien, creada_en FROM notas_actividades WHERE entidad = ? AND entidad_id = ? ORDER BY creada_en DESC LIMIT 200", e.entidad, e.entidad_id),
  }),
  accion({
    id: "notas.completar",
    modulo: "inicio",
    titulo: "Marcar tarea como hecha",
    descripcion: "Marca una tarea del hilo como hecha (o la reabre con hecha: false).",
    roles: TODOS,
    escribe: true,
    entrada: z.object({ id: z.string().min(3), hecha: z.boolean().optional() }),
    ejecutar: async (ctx, e) => {
      const n = await uno<{ entidad: string; entidad_id: string }>(ctx.db, "SELECT entidad, entidad_id FROM notas_actividades WHERE id = ?", e.id);
      if (!n) throw new ErrorUsuario("No encontré esa actividad.", "no_encontrado");
      const hecha = e.hecha ?? true;
      await ctx.db.batch([
        ctx.db.prepare("UPDATE notas_actividades SET hecha = ? WHERE id = ?").bind(hecha ? 1 : 0, e.id),
        sentenciaBitacora(ctx, { entidad: n.entidad, entidadId: n.entidad_id, accion: hecha ? "tarea hecha" : "tarea reabierta", despues: { nota: e.id } }),
      ]);
      return { id: e.id, hecha };
    },
  }),
  accion({
    id: "tareas.pendientes",
    modulo: "inicio",
    titulo: "Ver tareas pendientes",
    descripcion: "Las tareas abiertas de todas las fichas, primero las que vencen antes.",
    roles: TODOS,
    escribe: false,
    entrada: z.object({}),
    ejecutar: (ctx) =>
      todos(
        ctx.db,
        `SELECT n.id, n.entidad, n.entidad_id, n.texto, n.vence, n.quien,
                CASE n.entidad WHEN 'contacto' THEN (SELECT nombre FROM contactos WHERE id = n.entidad_id)
                               WHEN 'articulo' THEN (SELECT nombre FROM articulos WHERE id = n.entidad_id) END AS ficha
           FROM notas_actividades n WHERE n.tipo = 'tarea' AND n.hecha = 0
          ORDER BY n.vence IS NULL, n.vence, n.creada_en LIMIT 100`,
      ),
  }),
];

// ── Bitácora ───────────────────────────────────────────────────────────────
export const accionesBitacora = [
  accion({
    id: "bitacora.ver",
    modulo: "ajustes",
    titulo: "Ver la bitácora",
    descripcion: "Quién hizo qué, cuándo y por dónde (panel, MCP, agente), con lo que había antes y lo que quedó. Se puede filtrar por entidad (contacto, articulo, empresa, modulo…) e id.",
    roles: ["contador", "gerencia", "administrador"],
    escribe: false,
    entrada: z.object({ entidad: z.string().optional(), entidad_id: z.string().optional(), limite: z.number().int().min(1).max(200).optional(), antes_de: z.number().int().optional() }),
    ejecutar: async (ctx, e) => {
      const f = await leerBitacora(ctx.db, { entidad: e.entidad, entidadId: e.entidad_id, limite: e.limite, antesDe: e.antes_de });
      return f.map((x) => ({ ...x, antes: jsonSeguro(x.antes, null), despues: jsonSeguro(x.despues, null) }));
    },
  }),
  accion({
    id: "accesos.ver",
    modulo: "ajustes",
    titulo: "Ver la bitácora de accesos",
    descripcion: "Ingresos, intentos fallidos, bloqueos, salidas y uso de llaves de MCP.",
    roles: ADMIN,
    escribe: false,
    entrada: z.object({ limite: z.number().int().min(1).max(200).optional() }),
    ejecutar: (ctx, e) => todos(ctx.db, "SELECT correo, evento, ip, navegador, en FROM accesos ORDER BY id DESC LIMIT ?", e.limite ?? 100),
  }),
];

// ── Usuarios ───────────────────────────────────────────────────────────────
export interface FilaUsuario {
  id: string;
  nombre: string;
  correo: string;
  rol: string;
  activo: number;
  totp_activo: number;
  ultimo_acceso: number | null;
  creado_en: number;
}

async function exigirUsuario(ctx: Ctx, uid: string): Promise<FilaUsuario> {
  if (uid === ID_SOPORTE) throw new ErrorUsuario("Esa es la cuenta con la que entra Soporte. Se permite o se termina en Ajustes › Soporte.", "prohibido");
  const u = await uno<FilaUsuario>(ctx.db, "SELECT id, nombre, correo, rol, activo, totp_activo, ultimo_acceso, creado_en FROM usuarios WHERE id = ?", uid);
  if (!u) throw new ErrorUsuario("No encontré ese usuario.", "no_encontrado");
  return u;
}

/** Las personas del negocio que pueden entrar (ni el agente de IA ni Soporte cuentan). */
export async function personasActivas(db: D1Database): Promise<number> {
  return (await uno<{ n: number }>(db, "SELECT COUNT(*) AS n FROM usuarios WHERE activo = 1 AND rol <> 'agente' AND id <> ?", ID_SOPORTE))?.n ?? 0;
}

/** El plan dice cuántas personas caben: una más no entra. */
async function exigirCupo(ctx: Ctx, emp: Empresa): Promise<void> {
  const tope = planDe(emp)?.usuarios;
  if (!tope) return;
  if ((await personasActivas(ctx.db)) >= tope) throw new ErrorUsuario(`Su plan permite ${tope === 1 ? "una persona" : `${tope} personas`} y ya ${tope === 1 ? "está" : "están"}. Desactive a alguien o pida un plan con más.`, "conflicto");
}

async function quedaOtroAdmin(ctx: Ctx, sinEste: string): Promise<boolean> {
  const n = await uno<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM usuarios WHERE rol = 'administrador' AND activo = 1 AND id != ? AND id <> 'usr_soporte'", sinEste);
  return (n?.n ?? 0) > 0;
}

export const accionesUsuarios = [
  accion({
    id: "usuarios.listar",
    modulo: "ajustes",
    titulo: "Ver usuarios",
    descripcion: "Las personas (y agentes de IA) que entran al sistema, con su rol, si tienen verificación en dos pasos, si reciben conversaciones y si vincularon su Telegram.",
    roles: MANDAN,
    escribe: false,
    entrada: z.object({}),
    ejecutar: (ctx) => todos<FilaUsuario>(ctx.db, "SELECT id, nombre, correo, rol, activo, totp_activo, ultimo_acceso, creado_en, recibe_conversaciones, telegram_chat_id IS NOT NULL AS telegram_vinculado FROM usuarios WHERE id <> 'usr_soporte' ORDER BY activo DESC, nombre COLLATE NOCASE"),
  }),
  accion({
    id: "usuarios.crear",
    modulo: "ajustes",
    titulo: "Crear usuario",
    descripcion:
      "Crea una persona con su rol (vendedor, caja, contador, gerencia, administrador) o una cuenta de agente de IA (rol agente, sin contraseña: entra solo con llave). A una persona se le genera una contraseña temporal que se ve una sola vez. Es SENSIBLE por MCP.",
    roles: ADMIN,
    escribe: true,
    sensible: true,
    entrada: z.object({
      nombre: z.string().trim().min(2).max(80),
      correo: z.string().trim().toLowerCase().max(160),
      rol: z.enum(ROLES),
      clave: z.string().min(10).max(200).optional(),
    }),
    resumen: (e) => `Crear el usuario ${e.nombre} (${e.rol})`,
    ejecutar: async (ctx, e, emp) => {
      if (!correoValido(e.correo)) throw new ErrorUsuario("Ese correo no parece válido.");
      if (e.rol !== "agente") await exigirCupo(ctx, emp);
      let temporal: string | null = null;
      let hash: string | null = null;
      if (e.rol !== "agente") {
        const clave = e.clave ?? (temporal = `${token(9)}7a`);
        const debil = claveSegura(clave);
        if (debil) throw new ErrorUsuario(debil);
        hash = await hashClave(clave);
      }
      const uid = id("usr");
      await ctx.db.batch([
        ctx.db
          .prepare("INSERT INTO usuarios (id, nombre, correo, clave_hash, rol, debe_cambiar_clave, creado_en, actualizado_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(uid, e.nombre, e.correo, hash, e.rol, temporal ? 1 : 0, ctx.ahora, ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "usuario", entidadId: uid, accion: "creado", despues: { nombre: e.nombre, correo: e.correo, rol: e.rol } }),
      ]);
      return { id: uid, nombre: e.nombre, correo: e.correo, rol: e.rol, ...(temporal ? { clave_temporal: temporal } : {}) };
    },
  }),
  accion({
    id: "usuarios.cambiar_rol",
    modulo: "ajustes",
    titulo: "Cambiar el rol de un usuario",
    descripcion: "Le cambia el rol a una persona. Es SENSIBLE por MCP. No deja la empresa sin ningún administrador.",
    roles: ADMIN,
    escribe: true,
    sensible: true,
    entrada: z.object({ id: z.string().min(3), rol: z.enum(ROLES) }),
    resumen: (e) => `Cambiar el rol del usuario ${e.id} a ${e.rol}`,
    ejecutar: async (ctx, e) => {
      const u = await exigirUsuario(ctx, e.id);
      if (u.rol === e.rol) return u;
      if ((u.rol === "agente") !== (e.rol === "agente")) throw new ErrorUsuario("Una persona no se convierte en agente ni al revés: cree otra cuenta.");
      if (u.rol === "administrador" && !(await quedaOtroAdmin(ctx, u.id))) throw new ErrorUsuario("Debe quedar al menos un administrador activo.");
      await ctx.db.batch([
        ctx.db.prepare("UPDATE usuarios SET rol = ?, actualizado_en = ? WHERE id = ?").bind(e.rol, ctx.ahora, e.id),
        sentenciaBitacora(ctx, { entidad: "usuario", entidadId: e.id, accion: "rol", antes: { rol: u.rol }, despues: { rol: e.rol } }),
      ]);
      await cerrarTodas(ctx.db, e.id);
      return exigirUsuario(ctx, e.id);
    },
  }),
  accion({
    id: "usuarios.activar",
    modulo: "ajustes",
    titulo: "Desactivar o reactivar un usuario",
    descripcion: "Desactiva (activo: false) o reactiva a una persona o agente. Desactivar cierra sus sesiones y anula sus llaves de MCP al instante.",
    roles: ADMIN,
    escribe: true,
    entrada: z.object({ id: z.string().min(3), activo: z.boolean() }),
    ejecutar: async (ctx, e, emp) => {
      const u = await exigirUsuario(ctx, e.id);
      if (u.id === ctx.usuario.id && !e.activo) throw new ErrorUsuario("No puede desactivarse a sí mismo.");
      if (e.activo && !u.activo && u.rol !== "agente") await exigirCupo(ctx, emp);
      if (!e.activo && u.rol === "administrador" && !(await quedaOtroAdmin(ctx, u.id))) throw new ErrorUsuario("Debe quedar al menos un administrador activo.");
      await ctx.db.batch([
        ctx.db.prepare("UPDATE usuarios SET activo = ?, actualizado_en = ? WHERE id = ?").bind(e.activo ? 1 : 0, ctx.ahora, e.id),
        sentenciaBitacora(ctx, { entidad: "usuario", entidadId: e.id, accion: e.activo ? "reactivado" : "desactivado" }),
      ]);
      if (!e.activo) await cerrarTodas(ctx.db, e.id);
      return exigirUsuario(ctx, e.id);
    },
  }),
  accion({
    id: "usuarios.restablecer",
    modulo: "ajustes",
    titulo: "Restablecer el acceso de una persona",
    descripcion: "Para quien olvidó su contraseña o perdió el teléfono: le pone una contraseña temporal (se ve una vez y la cambia al entrar), cierra sus sesiones y, con dosfa: true, le quita la verificación en dos pasos para que la active en su teléfono nuevo. Solo una persona, desde el panel.",
    roles: ADMIN,
    escribe: true,
    soloPanel: true,
    entrada: z.object({ id: z.string().min(3), dosfa: z.boolean().optional() }),
    ejecutar: async (ctx, e) => {
      const u = await exigirUsuario(ctx, e.id);
      if (u.id === ctx.usuario.id) throw new ErrorUsuario("La suya se cambia en Mi cuenta.", "invalido");
      if (u.rol === "agente") throw new ErrorUsuario("Un agente no tiene contraseña: entra con llave.", "invalido");
      const temporal = `${token(9)}7a`;
      await ctx.db.batch([
        ctx.db.prepare(`UPDATE usuarios SET clave_hash = ?, debe_cambiar_clave = 1, intentos_fallidos = 0, bloqueado_hasta = NULL, ${e.dosfa ? "totp_cifrado = NULL, totp_activo = 0, " : ""}actualizado_en = ? WHERE id = ?`).bind(await hashClave(temporal), ctx.ahora, u.id),
        ...(e.dosfa ? [ctx.db.prepare("DELETE FROM codigos_respaldo WHERE usuario_id = ?").bind(u.id)] : []),
        sentenciaBitacora(ctx, { entidad: "usuario", entidadId: u.id, accion: "acceso restablecido", despues: { dosfa: !!e.dosfa } }),
      ]);
      await cerrarTodas(ctx.db, u.id);
      return { id: u.id, nombre: u.nombre, correo: u.correo, clave_temporal: temporal, dosfa_quitada: !!e.dosfa };
    },
  }),
];

// ── Mi cuenta ──────────────────────────────────────────────────────────────
export const accionesCuenta = [
  accion({
    id: "cuenta.cambiar_clave",
    modulo: "ajustes",
    titulo: "Cambiar mi contraseña",
    descripcion: "Cambia la contraseña de quien la pide (pide la actual). Cierra sus otras sesiones. Solo desde el panel.",
    roles: PERSONAS,
    escribe: true,
    soloPanel: true,
    entrada: z.object({ actual: z.string().min(1).max(200), nueva: z.string().min(10).max(200) }),
    ejecutar: async (ctx, e) => {
      const u = await uno<{ clave_hash: string | null }>(ctx.db, "SELECT clave_hash FROM usuarios WHERE id = ?", ctx.usuario.id);
      if (!u?.clave_hash || !(await verificarClave(e.actual, u.clave_hash))) throw new ErrorUsuario("La contraseña actual no coincide.");
      const debil = claveSegura(e.nueva);
      if (debil) throw new ErrorUsuario(debil);
      await ctx.db.batch([
        ctx.db.prepare("UPDATE usuarios SET clave_hash = ?, debe_cambiar_clave = 0, actualizado_en = ? WHERE id = ?").bind(await hashClave(e.nueva), ctx.ahora, ctx.usuario.id),
        sentenciaBitacora(ctx, { entidad: "usuario", entidadId: ctx.usuario.id, accion: "contraseña cambiada" }),
        // Contraseña nueva: los equipos recordados vuelven a pedir el código.
        ctx.db.prepare("UPDATE equipos_recordados SET olvidado = 1 WHERE usuario_id = ?").bind(ctx.usuario.id),
      ]);
      return { cambiada: true };
    },
  }),
  accion({
    id: "cuenta.clave_nueva",
    modulo: "ajustes",
    titulo: "Poner mi contraseña (entré con una temporal)",
    descripcion: "Cambia la contraseña temporal por la propia. Solo vale cuando un administrador creó la cuenta o restableció el acceso. Solo desde el panel.",
    roles: PERSONAS,
    escribe: true,
    soloPanel: true,
    entrada: z.object({ nueva: z.string().min(10, "Al menos 10 caracteres, con letras y números.").max(200) }),
    ejecutar: async (ctx, e) => {
      const debil = claveSegura(e.nueva);
      if (debil) throw new ErrorUsuario(debil);
      const u = await uno<{ clave_hash: string | null }>(ctx.db, "SELECT clave_hash FROM usuarios WHERE id = ? AND debe_cambiar_clave = 1", ctx.usuario.id);
      if (!u) throw new ErrorUsuario("Su contraseña ya es la suya. Para cambiarla hace falta la actual, en Mi cuenta.", "prohibido");
      if (u.clave_hash && (await verificarClave(e.nueva, u.clave_hash))) throw new ErrorUsuario("Esa es la temporal: escoja otra.");
      await ctx.db.batch([
        ctx.db.prepare("UPDATE usuarios SET clave_hash = ?, debe_cambiar_clave = 0, actualizado_en = ? WHERE id = ?").bind(await hashClave(e.nueva), ctx.ahora, ctx.usuario.id),
        sentenciaBitacora(ctx, { entidad: "usuario", entidadId: ctx.usuario.id, accion: "contraseña cambiada" }),
      ]);
      return { cambiada: true };
    },
  }),
  accion({
    id: "cuenta.codigos_respaldo",
    modulo: "ajustes",
    titulo: "Hacer códigos de respaldo nuevos",
    descripcion: "Ocho códigos de un solo uso para entrar sin el teléfono. Los anteriores dejan de servir. Se ven una sola vez. Solo desde el panel.",
    roles: PERSONAS,
    escribe: true,
    soloPanel: true,
    entrada: z.object({}),
    ejecutar: async (ctx) => {
      const u = await uno<{ totp_activo: number }>(ctx.db, "SELECT totp_activo FROM usuarios WHERE id = ?", ctx.usuario.id);
      if (!u?.totp_activo) throw new ErrorUsuario("Primero active la verificación en dos pasos.", "invalido");
      const codigos = await nuevosCodigos(ctx.db, ctx.usuario.id, ctx.ahora);
      await sentenciaBitacora(ctx, { entidad: "usuario", entidadId: ctx.usuario.id, accion: "códigos de respaldo nuevos" }).run();
      return { codigos };
    },
  }),
];

// ── Llaves de MCP ──────────────────────────────────────────────────────────
export const accionesLlaves = [
  accion({
    id: "llaves.crear",
    modulo: "ajustes",
    titulo: "Crear llave de MCP",
    descripcion: "Crea una llave para conectar Claude u otro cliente MCP a esta empresa, con los permisos del usuario dueño de la llave. Solo desde el panel; la llave se ve una sola vez.",
    roles: PERSONAS,
    escribe: true,
    soloPanel: true,
    entrada: z.object({ nombre: z.string().trim().min(2).max(60), usuario_id: z.string().optional() }),
    ejecutar: async (ctx, e) => {
      let dueño = ctx.usuario.id;
      if (e.usuario_id && e.usuario_id !== ctx.usuario.id) {
        if (ctx.usuario.rol !== "administrador") throw new ErrorUsuario("Solo un administrador crea llaves para otra cuenta.", "prohibido");
        const u = await exigirUsuario(ctx, e.usuario_id);
        if (!u.activo) throw new ErrorUsuario("Esa cuenta está desactivada.");
        dueño = u.id;
      }
      const llave = `jos_${ctx.empresa.slug}_${token(24)}`;
      const lid = id("key");
      await ctx.db.batch([
        ctx.db
          .prepare("INSERT INTO claves_api (id, usuario_id, nombre, prefijo, hash, creada_en) VALUES (?, ?, ?, ?, ?, ?)")
          .bind(lid, dueño, e.nombre, llave.slice(0, 14), await sha256(llave), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "llave", entidadId: lid, accion: "creada", despues: { nombre: e.nombre, usuario_id: dueño } }),
      ]);
      return { id: lid, nombre: e.nombre, llave };
    },
  }),
  accion({
    id: "llaves.listar",
    modulo: "ajustes",
    titulo: "Ver llaves de MCP",
    descripcion: "Las llaves de MCP: las suyas o, si es administrador, todas. Incluye los conectores de Claude autorizados con «Permitir» (tipo «conector»: se renuevan solos y vencen tras 30 días sin uso); se anulan igual que una llave.",
    roles: PERSONAS,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) => {
      const filas = await todos<{ id: string; nombre: string; prefijo: string; creada_en: number; ultimo_uso: number | null; revocada_en: number | null; refresco_vence: number | null; conector: number; usuario: string; rol: string }>(
        ctx.db,
        `SELECT k.id, k.nombre, k.prefijo, k.creada_en, k.ultimo_uso, k.revocada_en, k.refresco_vence, (k.cliente_oauth IS NOT NULL) AS conector, u.nombre AS usuario, u.rol
           FROM claves_api k JOIN usuarios u ON u.id = k.usuario_id
          WHERE (? = 'administrador' OR k.usuario_id = ?) ORDER BY k.revocada_en IS NOT NULL, k.creada_en DESC`,
        ctx.usuario.rol,
        ctx.usuario.id,
      );
      return filas.map(({ conector, refresco_vence, ...k }) => ({
        ...k,
        tipo: conector ? "conector" : "llave",
        vencida: !!conector && !k.revocada_en && (refresco_vence ?? 0) < ctx.ahora,
      }));
    },
  }),
  accion({
    id: "llaves.revocar",
    modulo: "ajustes",
    titulo: "Anular llave de MCP",
    descripcion: "Anula una llave: deja de funcionar al instante.",
    roles: PERSONAS,
    escribe: true,
    entrada: z.object({ id: z.string().min(3) }),
    ejecutar: async (ctx, e) => {
      const k = await uno<{ usuario_id: string; revocada_en: number | null }>(ctx.db, "SELECT usuario_id, revocada_en FROM claves_api WHERE id = ?", e.id);
      if (!k) throw new ErrorUsuario("No encontré esa llave.", "no_encontrado");
      if (k.usuario_id !== ctx.usuario.id && ctx.usuario.rol !== "administrador") throw new ErrorUsuario("Esa llave no es suya.", "prohibido");
      if (!k.revocada_en) {
        await ctx.db.batch([
          ctx.db.prepare("UPDATE claves_api SET revocada_en = ? WHERE id = ?").bind(ctx.ahora, e.id),
          sentenciaBitacora(ctx, { entidad: "llave", entidadId: e.id, accion: "anulada" }),
        ]);
      }
      return { anulada: true };
    },
  }),
];

// ── Lo que espera confirmación ─────────────────────────────────────────────
export interface PorConfirmar {
  id: string;
  accion: string;
  argumentos: string;
  resumen: string;
  quien: string;
  canal: string;
  estado: string;
  creada_en: number;
  vence_en: number;
  decidida_en: number | null;
  resultado: string | null;
}

export async function vencerViejas(db: D1Database, ahora: number): Promise<void> {
  await correr(db, "UPDATE acciones_por_confirmar SET estado = 'vencida' WHERE estado = 'pendiente' AND vence_en < ?", ahora);
}

/** Decide UNA solicitud: la usan el botón de cada una y «Aprobar todas». */
async function decidirUna(ctx: Ctx, e: { id: string; aprobar: boolean; motivo?: string | undefined }) {
  const p = await uno<PorConfirmar>(ctx.db, "SELECT * FROM acciones_por_confirmar WHERE id = ?", e.id);
  if (!p) throw new ErrorUsuario("No encontré esa solicitud.", "no_encontrado");
  if (p.estado !== "pendiente") throw new ErrorUsuario(`Esa solicitud ya está ${p.estado}.`, "conflicto");
  // Marca primero (solo si sigue pendiente): dos aprobaciones a la vez no ejecutan dos veces.
  const [tomada] = await ctx.db.batch([
    ctx.db
      .prepare("UPDATE acciones_por_confirmar SET estado = ?, decidida_por = ?, decidida_en = ? WHERE id = ? AND estado = 'pendiente'")
      .bind(e.aprobar ? "aprobada" : "rechazada", ctx.usuario.id, ctx.ahora, e.id),
    ctx.db.prepare("UPDATE avisos SET atendido = 1 WHERE entidad = 'por_confirmar' AND entidad_id = ? AND atendido = 0").bind(e.id),
  ]);
  if (!tomada!.meta.changes) throw new ErrorUsuario("Otra persona la decidió primero.", "conflicto");
  if (!e.aprobar) {
    await anotar(ctx, { entidad: "por_confirmar", entidadId: e.id, accion: "rechazada", motivo: e.motivo ?? null, despues: { accion: p.accion } });
    return { estado: "rechazada", resumen: p.resumen };
  }
  const r = await ejecutarAccion(ctx, p.accion, jsonSeguro(p.argumentos, {}), { confirmada: true });
  if (!r.ok || "porConfirmar" in r) {
    const mensaje = r.ok ? "quedó pendiente otra vez" : r.mensaje;
    await correr(ctx.db, "UPDATE acciones_por_confirmar SET estado = 'fallida', resultado = ? WHERE id = ?", JSON.stringify({ error: mensaje }), e.id);
    throw new ErrorUsuario(`No se pudo hacer: ${mensaje}`);
  }
  // Lo que se guarda NUNCA lleva una contraseña temporal.
  const { clave_temporal: _c, ...guardable } = (r.datos ?? {}) as Record<string, unknown>;
  await ctx.db.batch([
    ctx.db.prepare("UPDATE acciones_por_confirmar SET resultado = ? WHERE id = ?").bind(JSON.stringify(guardable).slice(0, 4000), e.id),
    sentenciaBitacora(ctx, { entidad: "por_confirmar", entidadId: e.id, accion: "aprobada", despues: { accion: p.accion, pedida_por: p.quien, canal: p.canal } }),
  ]);
  return { estado: "aprobada", resumen: p.resumen, resultado: r.datos };
}

export const accionesConfirmar = [
  accion({
    id: "por_confirmar.listar",
    modulo: "ajustes",
    titulo: "Ver lo que espera confirmación",
    descripcion: "Las acciones sensibles que pidió MCP o el agente y esperan a que una persona las apruebe o las rechace.",
    roles: MANDAN,
    escribe: false,
    entrada: z.object({ estado: z.enum(["pendiente", "aprobada", "rechazada", "vencida", "fallida"]).optional() }),
    ejecutar: async (ctx, e) => {
      await vencerViejas(ctx.db, ctx.ahora);
      return todos<PorConfirmar>(ctx.db, "SELECT * FROM acciones_por_confirmar WHERE estado = ? ORDER BY creada_en DESC LIMIT 100", e.estado ?? "pendiente");
    },
  }),
  accion({
    id: "por_confirmar.decidir",
    modulo: "ajustes",
    titulo: "Aprobar o rechazar algo sensible",
    descripcion: "Aprueba (y ejecuta) o rechaza una acción sensible pedida por MCP o el agente. Solo una persona, desde el panel o Telegram.",
    roles: MANDAN,
    escribe: true,
    asienta: true,
    soloPanel: true,
    tambienTelegram: true,
    entrada: z.object({ id: z.string().min(3), aprobar: z.boolean(), motivo: z.string().trim().max(300).optional() }),
    ejecutar: async (ctx, e) => {
      await vencerViejas(ctx.db, ctx.ahora);
      return decidirUna(ctx, e);
    },
  }),
  accion({
    id: "por_confirmar.decidir_varias",
    modulo: "ajustes",
    titulo: "Aprobar o rechazar varias a la vez",
    descripcion: "Aprueba (y ejecuta) o rechaza de una vez las solicitudes de la lista. Una que falle no detiene a las demás: se dice cuál y por qué. Solo una persona, desde el panel o Telegram.",
    roles: MANDAN,
    escribe: true,
    asienta: true,
    soloPanel: true,
    tambienTelegram: true,
    entrada: z.object({ ids: z.array(z.string().min(3)).min(1).max(100), aprobar: z.boolean(), motivo: z.string().trim().max(300).optional() }),
    ejecutar: async (ctx, e) => {
      await vencerViejas(ctx.db, ctx.ahora);
      const hechas: string[] = [];
      const fallidas: { id: string; mensaje: string }[] = [];
      // En orden: lo que se pidió primero se hace primero.
      const orden = await todos<{ id: string }>(ctx.db, `SELECT id FROM acciones_por_confirmar WHERE id IN (${e.ids.map(() => "?").join(",")}) ORDER BY creada_en, id`, ...e.ids);
      for (const { id: cual } of orden) {
        try {
          await decidirUna(ctx, { id: cual, aprobar: e.aprobar, motivo: e.motivo });
          hechas.push(cual);
        } catch (err) {
          if (!(err instanceof ErrorUsuario)) console.error("por confirmar: una falló", cual, err);
          fallidas.push({ id: cual, mensaje: err instanceof ErrorUsuario ? err.message : "Algo falló al hacerla." });
        }
      }
      return { decididas: hechas.length, fallidas };
    },
  }),
];

// ── Guía y respaldos ───────────────────────────────────────────────────────
export const accionesGuia = [
  accion({
    id: "respaldos.listar",
    modulo: "ajustes",
    titulo: "Ver respaldos",
    descripcion: "Los respaldos de la base de esta empresa (uno diario, se guardan 30 días) y si se pudieron leer de vuelta.",
    roles: ADMIN,
    escribe: false,
    entrada: z.object({}),
    ejecutar: (ctx) => listarRespaldos(ctx.db),
  }),
  accion({
    id: "respaldos.hacer",
    modulo: "ajustes",
    titulo: "Respaldar ahora",
    descripcion: "Hace un respaldo de la base de esta empresa en este momento y comprueba que se pueda leer de vuelta.",
    roles: ADMIN,
    escribe: true,
    entrada: z.object({}),
    ejecutar: async (ctx) => {
      const r = await hacerRespaldo(ctx.env, ctx.empresa, ctx.ahora);
      await anotar(ctx, { entidad: "respaldo", entidadId: r.id, accion: "hecho", despues: r });
      return r;
    },
  }),
];

export const rolValido = esRol;
