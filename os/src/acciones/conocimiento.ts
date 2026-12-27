import { z } from "zod";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import { hoyPanama, id, todos, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { sentenciaBitacora } from "../nucleo/bitacora";
import type { Rol } from "../nucleo/roles";
import { NOMBRE_TIPO_FICHA, TIPOS_FICHA, type TipoFicha, datoVivoEn, sinTildes } from "../bot/conocimiento";
import { pensarRespuesta } from "../bot/motor";
import type { Empresa } from "../nucleo/empresa";

/**
 * El conocimiento del bot: fichas, reglas duras, preguntas sin respuesta,
 * banco de pruebas, versiones y la revisión diaria. Todo empieza vacío en cada
 * empresa nueva: nada se hereda de otra.
 */
const ESCRIBEN: readonly Rol[] = ["gerencia", "administrador", "agente"];
const LEEN: readonly Rol[] = ["vendedor", "gerencia", "administrador", "agente"];
const MANDAN: readonly Rol[] = ["gerencia", "administrador"];

export interface Ficha {
  id: string;
  tipo: TipoFicha;
  titulo: string;
  contenido: string;
  palabras: string;
  articulo_id: string | null;
  estado: "borrador" | "publicada" | "archivada";
  version: number;
  actualizado_por: string | null;
  creado_en: number;
  actualizado_en: number;
}

async function verFicha(ctx: Ctx, fid: string): Promise<Ficha> {
  const f = await uno<Ficha>(ctx.db, "SELECT * FROM fichas WHERE id = ?", fid);
  if (!f) throw new ErrorUsuario("No encontré esa ficha.", "no_encontrado");
  return f;
}

function exigirSinDatosVivos(...textos: string[]): void {
  for (const t of textos) {
    const m = datoVivoEn(t);
    if (m) throw new ErrorUsuario(m, "invalido");
  }
}

function sentenciaVersion(ctx: Ctx, f: Pick<Ficha, "id" | "version" | "titulo" | "contenido" | "estado">): D1PreparedStatement {
  return ctx.db
    .prepare("INSERT INTO fichas_versiones (id, ficha_id, version, titulo, contenido, estado, quien, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id("fve"), f.id, f.version, f.titulo, f.contenido, f.estado, ctx.usuario.nombre, ctx.ahora);
}

export interface ResultadoPrueba {
  id: string;
  pregunta: string;
  paso: boolean;
  respuesta: string;
  detalle: string;
}

/** Corre una prueba del banco contra el bot tal como está hoy. */
export async function correrPrueba(ctx: Ctx, emp: Empresa, p: { id: string; pregunta: string; debe_contener: string; no_debe_contener: string; debe_pasar: number }): Promise<ResultadoPrueba> {
  const r = await pensarRespuesta(ctx, emp, p.pregunta);
  const t = sinTildes(r.texto);
  const fallas: string[] = [];
  for (const x of p.debe_contener.split("\n").map((s) => s.trim()).filter(Boolean)) if (!t.includes(sinTildes(x))) fallas.push(`no dice «${x}»`);
  for (const x of p.no_debe_contener.split("\n").map((s) => s.trim()).filter(Boolean)) if (t.includes(sinTildes(x))) fallas.push(`dice «${x}»`);
  if (p.debe_pasar && !r.pasar) fallas.push("no pasó a una persona");
  if (!p.debe_pasar && r.pasar) fallas.push(`pasó a una persona (${r.motivo ?? ""})`);
  return { id: p.id, pregunta: p.pregunta, paso: fallas.length === 0, respuesta: r.texto, detalle: fallas.join("; ") || (r.fichas.length ? `usó: ${r.fichas.map((f) => f.titulo).join(", ")}` : "") };
}

export async function correrBanco(ctx: Ctx, emp: Empresa): Promise<{ total: number; pasaron: number; resultados: ResultadoPrueba[] }> {
  const pruebas = await todos<{ id: string; pregunta: string; debe_contener: string; no_debe_contener: string; debe_pasar: number }>(ctx.db, "SELECT id, pregunta, debe_contener, no_debe_contener, debe_pasar FROM banco_pruebas WHERE activa = 1 ORDER BY creado_en");
  const resultados: ResultadoPrueba[] = [];
  // De a cuatro: con la IA cada una tarda unos segundos.
  for (let i = 0; i < pruebas.length; i += 4) resultados.push(...(await Promise.all(pruebas.slice(i, i + 4).map((p) => correrPrueba(ctx, emp, p)))));
  if (resultados.length) {
    await ctx.db.batch(
      resultados.map((r) => ctx.db.prepare("UPDATE banco_pruebas SET ultimo_resultado = ?, ultima_respuesta = ?, ultimo_detalle = ?, probada_en = ? WHERE id = ?").bind(r.paso ? "paso" : "fallo", r.respuesta.slice(0, 2000), r.detalle.slice(0, 500), ctx.ahora, r.id)),
    );
  }
  return { total: resultados.length, pasaron: resultados.filter((r) => r.paso).length, resultados };
}

/** La revisión del día anterior: qué pasó con el bot y qué falta enseñarle. */
export async function armarRevision(ctx: Ctx, emp: Empresa, fecha: string): Promise<Record<string, unknown>> {
  const desde = Date.parse(`${fecha}T05:00:00Z`); // 00:00 en Panamá
  const hasta = desde + 86400_000;
  const [conv, pasadas, frenos, preguntas, banco] = await Promise.all([
    uno<{ n: number; mensajes: number }>(ctx.db, "SELECT COUNT(DISTINCT conversacion_id) AS n, COUNT(*) AS mensajes FROM mensajes WHERE autor = 'cliente' AND creado_en >= ? AND creado_en < ?", desde, hasta),
    uno<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM bitacora WHERE accion = 'paso_a_persona' AND en >= ? AND en < ?", desde, hasta),
    uno<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM bitacora WHERE accion = 'guardia_freno' AND en >= ? AND en < ?", desde, hasta),
    todos<{ pregunta: string; veces: number }>(ctx.db, "SELECT pregunta, veces FROM preguntas_sin_respuesta WHERE estado = 'pendiente' ORDER BY veces DESC, actualizado_en DESC LIMIT 5"),
    correrBanco(ctx, emp),
  ]);
  return {
    fecha,
    conversaciones: conv?.n ?? 0,
    mensajes_de_clientes: conv?.mensajes ?? 0,
    pasadas_a_persona: pasadas?.n ?? 0,
    frenadas_por_la_guardia: frenos?.n ?? 0,
    preguntas_pendientes: preguntas,
    banco: { total: banco.total, pasaron: banco.pasaron, fallaron: banco.resultados.filter((r) => !r.paso).map((r) => ({ pregunta: r.pregunta, detalle: r.detalle })) },
  };
}

const FICHA_ENTRADA = {
  tipo: z.enum(TIPOS_FICHA.map((t) => t[0]) as [TipoFicha, ...TipoFicha[]]),
  titulo: z.string().trim().min(3, "Escriba un título.").max(160),
  contenido: z.string().trim().min(10, "Escriba el contenido (al menos una frase).").max(6000),
  palabras: z.string().trim().max(500).optional().describe("Palabras con las que la gente pregunta por esto, separadas por coma."),
  articulo_id: z.string().nullable().optional().describe("El producto o servicio del que habla: el bot lee su precio de ahí, nunca de la ficha."),
};

export const accionesConocimiento = [
  accion({
    id: "conocimiento.buscar",
    modulo: "conocimiento",
    titulo: "Buscar fichas de conocimiento",
    descripcion: "Lista las fichas que el bot usa para contestar (empresa, servicio, producto, política, pregunta frecuente, proceso), por estado y texto.",
    roles: LEEN,
    escribe: false,
    entrada: z.object({ estado: z.enum(["borrador", "publicada", "archivada", "todas"]).optional(), tipo: z.string().optional(), texto: z.string().trim().max(100).optional() }),
    ejecutar: async (ctx, e) => {
      const donde: string[] = [];
      const p: unknown[] = [];
      if (!e.estado) donde.push("estado <> 'archivada'");
      else if (e.estado !== "todas") { donde.push("estado = ?"); p.push(e.estado); }
      if (e.tipo) { donde.push("tipo = ?"); p.push(e.tipo); }
      if (e.texto) { donde.push("(titulo LIKE ? OR contenido LIKE ? OR palabras LIKE ?)"); const t = `%${e.texto}%`; p.push(t, t, t); }
      const filas = await todos<Ficha>(ctx.db, `SELECT * FROM fichas ${donde.length ? `WHERE ${donde.join(" AND ")}` : ""} ORDER BY estado = 'publicada' DESC, actualizado_en DESC LIMIT 300`, ...p);
      return { filas: filas.map((f) => ({ ...f, tipo_texto: NOMBRE_TIPO_FICHA[f.tipo] })) };
    },
  }),
  accion({
    id: "conocimiento.ver",
    modulo: "conocimiento",
    titulo: "Ver una ficha y su historial",
    descripcion: "Trae una ficha con todas sus versiones anteriores.",
    roles: LEEN,
    escribe: false,
    entrada: z.object({ id: z.string() }),
    ejecutar: async (ctx, e) => {
      const f = await verFicha(ctx, e.id);
      const [versiones, articulo] = await Promise.all([
        todos<{ version: number; titulo: string; contenido: string; estado: string; quien: string | null; creado_en: number }>(ctx.db, "SELECT version, titulo, contenido, estado, quien, creado_en FROM fichas_versiones WHERE ficha_id = ? ORDER BY version DESC, creado_en DESC", f.id),
        f.articulo_id ? uno<{ id: string; nombre: string }>(ctx.db, "SELECT id, nombre FROM articulos WHERE id = ?", f.articulo_id) : null,
      ]);
      return { ...f, tipo_texto: NOMBRE_TIPO_FICHA[f.tipo], articulo, versiones };
    },
  }),
  accion({
    id: "conocimiento.crear",
    modulo: "conocimiento",
    titulo: "Crear una ficha de conocimiento",
    descripcion: "Crea una ficha en borrador (el bot no la usa hasta publicarla). NUNCA lleva precios ni existencias: esos datos los lee el bot de sus tablas; una ficha con un monto se rechaza.",
    roles: ESCRIBEN,
    escribe: true,
    sinRepetir: 10,
    entrada: z.object({ ...FICHA_ENTRADA, publicar: z.boolean().optional().describe("Solo una persona en el panel publica al crear.") }),
    ejecutar: async (ctx, e) => {
      exigirSinDatosVivos(e.titulo, e.contenido, e.palabras ?? "");
      if (e.articulo_id && !(await uno(ctx.db, "SELECT id FROM articulos WHERE id = ?", e.articulo_id))) throw new ErrorUsuario("Ese producto o servicio no existe.", "invalido");
      const publicar = e.publicar === true && ctx.canal === "panel" && MANDAN.includes(ctx.usuario.rol);
      const f = { id: id("fic"), version: 1, titulo: e.titulo, contenido: e.contenido, estado: publicar ? ("publicada" as const) : ("borrador" as const) };
      await ctx.db.batch([
        ctx.db.prepare("INSERT INTO fichas (id, tipo, titulo, contenido, palabras, articulo_id, estado, version, creado_por, actualizado_por, creado_en, actualizado_en) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)").bind(f.id, e.tipo, e.titulo, e.contenido, e.palabras ?? "", e.articulo_id ?? null, f.estado, ctx.usuario.nombre, ctx.usuario.nombre, ctx.ahora, ctx.ahora),
        sentenciaVersion(ctx, f),
        sentenciaBitacora(ctx, { entidad: "ficha", entidadId: f.id, accion: "creada", despues: { titulo: e.titulo, estado: f.estado } }),
      ]);
      return { id: f.id, estado: f.estado };
    },
  }),
  accion({
    id: "conocimiento.actualizar",
    modulo: "conocimiento",
    titulo: "Cambiar una ficha",
    descripcion: "Cambia el contenido de una ficha. Guarda una versión nueva (la anterior queda en el historial). Si estaba publicada y la cambia el agente o MCP, vuelve a borrador hasta que una persona la publique.",
    roles: ESCRIBEN,
    escribe: true,
    entrada: z.object({ id: z.string(), ...FICHA_ENTRADA }),
    ejecutar: async (ctx, e) => {
      const f = await verFicha(ctx, e.id);
      if (f.estado === "archivada") throw new ErrorUsuario("Esa ficha está archivada. Restáurela primero.", "invalido");
      exigirSinDatosVivos(e.titulo, e.contenido, e.palabras ?? "");
      const persona = ctx.canal === "panel" && MANDAN.includes(ctx.usuario.rol);
      const estado = f.estado === "publicada" && !persona ? "borrador" : f.estado;
      const nueva = { id: f.id, version: f.version + 1, titulo: e.titulo, contenido: e.contenido, estado };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE fichas SET tipo = ?, titulo = ?, contenido = ?, palabras = ?, articulo_id = ?, estado = ?, version = ?, actualizado_por = ?, actualizado_en = ? WHERE id = ?").bind(e.tipo, e.titulo, e.contenido, e.palabras ?? "", e.articulo_id ?? null, estado, nueva.version, ctx.usuario.nombre, ctx.ahora, f.id),
        sentenciaVersion(ctx, nueva),
        sentenciaBitacora(ctx, { entidad: "ficha", entidadId: f.id, accion: "actualizada", antes: { version: f.version, estado: f.estado }, despues: { version: nueva.version, estado } }),
      ]);
      return { id: f.id, version: nueva.version, estado };
    },
  }),
  accion({
    id: "conocimiento.publicar",
    modulo: "conocimiento",
    titulo: "Publicar una ficha (el bot la empieza a usar)",
    descripcion: "Publica la ficha: desde ese momento el bot la usa para contestar. Pedido por MCP o el agente queda por confirmar.",
    roles: ESCRIBEN,
    escribe: true,
    sensible: true,
    entrada: z.object({ id: z.string() }),
    resumen: () => "Publicar una ficha de conocimiento (el bot la usará)",
    ejecutar: async (ctx, e) => {
      const f = await verFicha(ctx, e.id);
      if (f.estado === "publicada") return { id: f.id, ya_estaba: true };
      exigirSinDatosVivos(f.titulo, f.contenido, f.palabras);
      await ctx.db.batch([
        ctx.db.prepare("UPDATE fichas SET estado = 'publicada', actualizado_por = ?, actualizado_en = ? WHERE id = ?").bind(ctx.usuario.nombre, ctx.ahora, f.id),
        sentenciaVersion(ctx, { ...f, estado: "publicada" }),
        sentenciaBitacora(ctx, { entidad: "ficha", entidadId: f.id, accion: "publicada" }),
      ]);
      return { id: f.id };
    },
  }),
  accion({
    id: "conocimiento.archivar",
    modulo: "conocimiento",
    titulo: "Archivar o restaurar una ficha",
    descripcion: "Archivar saca la ficha del bot (no se borra, queda su historial). Restaurar la deja en borrador.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({ id: z.string(), restaurar: z.boolean().optional() }),
    ejecutar: async (ctx, e) => {
      const f = await verFicha(ctx, e.id);
      const estado = e.restaurar ? "borrador" : "archivada";
      await ctx.db.batch([
        ctx.db.prepare("UPDATE fichas SET estado = ?, actualizado_por = ?, actualizado_en = ? WHERE id = ?").bind(estado, ctx.usuario.nombre, ctx.ahora, f.id),
        sentenciaVersion(ctx, { ...f, estado }),
        sentenciaBitacora(ctx, { entidad: "ficha", entidadId: f.id, accion: e.restaurar ? "restaurada" : "archivada" }),
      ]);
      return { id: f.id, estado };
    },
  }),
  accion({
    id: "conocimiento.volver_a_version",
    modulo: "conocimiento",
    titulo: "Volver a una versión anterior de una ficha",
    descripcion: "Copia el contenido de una versión anterior como versión nueva (en borrador). El historial no se pierde.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({ id: z.string(), version: z.number().int().min(1) }),
    ejecutar: async (ctx, e) => {
      const f = await verFicha(ctx, e.id);
      const v = await uno<{ titulo: string; contenido: string }>(ctx.db, "SELECT titulo, contenido FROM fichas_versiones WHERE ficha_id = ? AND version = ? ORDER BY creado_en DESC LIMIT 1", f.id, e.version);
      if (!v) throw new ErrorUsuario("No existe esa versión.", "no_encontrado");
      const nueva = { id: f.id, version: f.version + 1, titulo: v.titulo, contenido: v.contenido, estado: "borrador" as const };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE fichas SET titulo = ?, contenido = ?, estado = 'borrador', version = ?, actualizado_por = ?, actualizado_en = ? WHERE id = ?").bind(v.titulo, v.contenido, nueva.version, ctx.usuario.nombre, ctx.ahora, f.id),
        sentenciaVersion(ctx, nueva),
        sentenciaBitacora(ctx, { entidad: "ficha", entidadId: f.id, accion: "volvio_a_version", despues: { desde: e.version, version: nueva.version } }),
      ]);
      return { id: f.id, version: nueva.version };
    },
  }),

  // ── Reglas duras ──
  accion({
    id: "reglas.listar",
    modulo: "conocimiento",
    titulo: "Ver las reglas duras del bot",
    descripcion: "Lo que el bot nunca dice (nunca_decir), lo que siempre pasa a una persona (pasar_a_persona) y lo que siempre hace (siempre).",
    roles: LEEN,
    escribe: false,
    entrada: z.object({ incluir_inactivas: z.boolean().optional() }),
    ejecutar: async (ctx, e) => ({
      filas: await todos<{ id: string; tipo: string; texto: string; activa: number; actualizado_en: number }>(ctx.db, `SELECT id, tipo, texto, activa, actualizado_en FROM reglas_bot ${e.incluir_inactivas ? "" : "WHERE activa = 1"} ORDER BY tipo, creado_en`),
    }),
  }),
  accion({
    id: "reglas.guardar",
    modulo: "conocimiento",
    titulo: "Crear o cambiar una regla dura",
    descripcion: "nunca_decir: una frase que la respuesta no puede contener (la guardia la frena). pasar_a_persona: un tema que siempre va a una persona (p. ej. «reclamo garantía»). siempre: una instrucción fija de trato.",
    roles: MANDAN,
    escribe: true,
    sensible: true,
    resumen: (e) => `${e.id ? "Cambiar" : "Agregar"} una regla del bot (${{ nunca_decir: "nunca decir", pasar_a_persona: "pasar a una persona", siempre: "siempre" }[e.tipo]}${e.activa === false ? ", apagada" : ""}): «${e.texto}»`,
    entrada: z.object({ id: z.string().optional(), tipo: z.enum(["nunca_decir", "pasar_a_persona", "siempre"]), texto: z.string().trim().min(3).max(300), activa: z.boolean().optional() }),
    ejecutar: async (ctx, e) => {
      exigirSinDatosVivos(e.texto);
      if (e.id) {
        const r = await uno<{ id: string; tipo: string; texto: string; activa: number }>(ctx.db, "SELECT id, tipo, texto, activa FROM reglas_bot WHERE id = ?", e.id);
        if (!r) throw new ErrorUsuario("No encontré esa regla.", "no_encontrado");
        await ctx.db.batch([
          ctx.db.prepare("UPDATE reglas_bot SET tipo = ?, texto = ?, activa = ?, actualizado_en = ? WHERE id = ?").bind(e.tipo, e.texto, e.activa === false ? 0 : 1, ctx.ahora, r.id),
          sentenciaBitacora(ctx, { entidad: "regla_bot", entidadId: r.id, accion: "actualizada", antes: r, despues: { tipo: e.tipo, texto: e.texto, activa: e.activa !== false } }),
        ]);
        return { id: r.id };
      }
      const rid = id("reg");
      await ctx.db.batch([
        ctx.db.prepare("INSERT INTO reglas_bot (id, tipo, texto, activa, creado_por, creado_en, actualizado_en) VALUES (?, ?, ?, 1, ?, ?, ?)").bind(rid, e.tipo, e.texto, ctx.usuario.nombre, ctx.ahora, ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "regla_bot", entidadId: rid, accion: "creada", despues: { tipo: e.tipo, texto: e.texto } }),
      ]);
      return { id: rid };
    },
  }),

  // ── Preguntas sin respuesta ──
  accion({
    id: "preguntas.listar",
    modulo: "conocimiento",
    titulo: "Ver lo que el bot no supo contestar",
    descripcion: "Las preguntas que el bot no pudo responder, agrupadas y con cuántas veces se hicieron. Se responden creando una ficha.",
    roles: LEEN,
    escribe: false,
    entrada: z.object({ estado: z.enum(["pendiente", "resuelta", "descartada"]).optional() }),
    ejecutar: async (ctx, e) => ({
      filas: await todos<{ id: string; pregunta: string; veces: number; estado: string; conversacion_id: string | null; ficha_id: string | null; actualizado_en: number }>(
        ctx.db,
        "SELECT id, pregunta, veces, estado, conversacion_id, ficha_id, actualizado_en FROM preguntas_sin_respuesta WHERE estado = ? ORDER BY veces DESC, actualizado_en DESC LIMIT 200",
        e.estado ?? "pendiente",
      ),
    }),
  }),
  accion({
    id: "preguntas.resolver",
    modulo: "conocimiento",
    titulo: "Responder una pregunta con una ficha",
    descripcion: "Marca la pregunta como resuelta con la ficha que la contesta (ficha_id), o la descarta (descartar: true) si no hace falta contestarla.",
    roles: ESCRIBEN,
    escribe: true,
    entrada: z.object({ id: z.string(), ficha_id: z.string().optional(), descartar: z.boolean().optional() }).refine((x) => !!x.ficha_id !== !!x.descartar, "Indique la ficha que la responde, o descártela."),
    ejecutar: async (ctx, e) => {
      const q = await uno<{ id: string; estado: string }>(ctx.db, "SELECT id, estado FROM preguntas_sin_respuesta WHERE id = ?", e.id);
      if (!q) throw new ErrorUsuario("No encontré esa pregunta.", "no_encontrado");
      if (e.ficha_id) await verFicha(ctx, e.ficha_id);
      await ctx.db.batch([
        ctx.db.prepare("UPDATE preguntas_sin_respuesta SET estado = ?, ficha_id = ?, resuelta_por = ?, actualizado_en = ? WHERE id = ?").bind(e.descartar ? "descartada" : "resuelta", e.ficha_id ?? null, ctx.usuario.nombre, ctx.ahora, q.id),
        sentenciaBitacora(ctx, { entidad: "pregunta_bot", entidadId: q.id, accion: e.descartar ? "descartada" : "resuelta", despues: { ficha_id: e.ficha_id ?? null } }),
      ]);
      return { id: q.id };
    },
  }),

  accion({
    id: "preguntas.ensenar",
    modulo: "conocimiento",
    titulo: "Enseñarle al bot la respuesta",
    descripcion: "De una pregunta que el bot no supo (id de preguntas_listar): escribe la respuesta, crea la ficha y marca la pregunta como resuelta, en un solo paso. Hecho por Gerencia en el panel, el bot la usa enseguida; por MCP o el agente la ficha queda en borrador. Sin precios: esos los lee del catálogo.",
    roles: ESCRIBEN,
    escribe: true,
    sinRepetir: 15,
    entrada: z.object({ id: z.string(), respuesta: z.string().trim().min(10, "Escriba la respuesta (al menos una frase).").max(3000), pregunta: z.string().trim().min(3).max(160).optional().describe("Para corregir cómo quedó escrita la pregunta.") }),
    ejecutar: async (ctx, e) => {
      const q = await uno<{ id: string; pregunta: string; estado: string }>(ctx.db, "SELECT id, pregunta, estado FROM preguntas_sin_respuesta WHERE id = ?", e.id);
      if (!q) throw new ErrorUsuario("No encontré esa pregunta.", "no_encontrado");
      if (q.estado !== "pendiente") throw new ErrorUsuario("Esa pregunta ya se contestó.", "conflicto");
      const titulo = (e.pregunta ?? q.pregunta).slice(0, 160);
      exigirSinDatosVivos(titulo, e.respuesta);
      const publica = ctx.canal === "panel" && MANDAN.includes(ctx.usuario.rol);
      const f = { id: id("fic"), version: 1, titulo, contenido: e.respuesta, estado: publica ? ("publicada" as const) : ("borrador" as const) };
      await ctx.db.batch([
        ctx.db.prepare("INSERT INTO fichas (id, tipo, titulo, contenido, palabras, estado, version, creado_por, actualizado_por, creado_en, actualizado_en) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)").bind(f.id, "pregunta", titulo, e.respuesta, q.pregunta.slice(0, 500), f.estado, ctx.usuario.nombre, ctx.usuario.nombre, ctx.ahora, ctx.ahora),
        sentenciaVersion(ctx, f),
        ctx.db.prepare("UPDATE preguntas_sin_respuesta SET estado = 'resuelta', ficha_id = ?, resuelta_por = ?, actualizado_en = ? WHERE id = ?").bind(f.id, ctx.usuario.nombre, ctx.ahora, q.id),
        sentenciaBitacora(ctx, { entidad: "ficha", entidadId: f.id, accion: "creada", despues: { titulo, estado: f.estado, de_pregunta: q.id } }),
      ]);
      return { ficha_id: f.id, estado: f.estado };
    },
  }),

  // ── Banco de pruebas ──
  accion({
    id: "banco.listar",
    modulo: "conocimiento",
    titulo: "Ver el banco de pruebas del bot",
    descripcion: "Las preguntas de prueba con lo que la respuesta debe y no debe decir, y su último resultado.",
    roles: LEEN,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) => ({ filas: await todos(ctx.db, "SELECT * FROM banco_pruebas WHERE activa = 1 ORDER BY creado_en") }),
  }),
  accion({
    id: "banco.guardar",
    modulo: "conocimiento",
    titulo: "Agregar o cambiar una prueba del bot",
    descripcion: "Una pregunta de cliente y lo que la respuesta debe contener y no debe contener (una frase por línea), o si debe pasar a una persona. Se corre con banco_correr y cada día en la revisión.",
    roles: ESCRIBEN,
    escribe: true,
    entrada: z.object({
      id: z.string().optional(),
      pregunta: z.string().trim().min(3).max(500),
      debe_contener: z.string().trim().max(1000).optional(),
      no_debe_contener: z.string().trim().max(1000).optional(),
      debe_pasar: z.boolean().optional(),
      activa: z.boolean().optional(),
    }),
    ejecutar: async (ctx, e) => {
      if (e.id) {
        const r = await ctx.db.prepare("UPDATE banco_pruebas SET pregunta = ?, debe_contener = ?, no_debe_contener = ?, debe_pasar = ?, activa = ?, actualizado_en = ? WHERE id = ?").bind(e.pregunta, e.debe_contener ?? "", e.no_debe_contener ?? "", e.debe_pasar ? 1 : 0, e.activa === false ? 0 : 1, ctx.ahora, e.id).run();
        if (!r.meta.changes) throw new ErrorUsuario("No encontré esa prueba.", "no_encontrado");
        return { id: e.id };
      }
      const bid = id("ban");
      await ctx.db.prepare("INSERT INTO banco_pruebas (id, pregunta, debe_contener, no_debe_contener, debe_pasar, creado_en, actualizado_en) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(bid, e.pregunta, e.debe_contener ?? "", e.no_debe_contener ?? "", e.debe_pasar ? 1 : 0, ctx.ahora, ctx.ahora).run();
      return { id: bid };
    },
  }),
  accion({
    id: "banco.correr",
    modulo: "conocimiento",
    titulo: "Correr el banco de pruebas",
    descripcion: "Le hace al bot todas las preguntas del banco y dice cuáles pasan y cuáles no. No manda nada a nadie.",
    roles: LEEN,
    escribe: true,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => correrBanco(ctx, emp),
  }),

  // ── Revisión diaria ──
  accion({
    id: "revision.ver",
    modulo: "conocimiento",
    titulo: "Ver la revisión diaria del bot",
    descripcion: "La revisión de un día (por defecto, la última): conversaciones, pasadas a persona, frenos de la guardia, preguntas sin respuesta y el banco de pruebas.",
    roles: LEEN,
    escribe: false,
    entrada: z.object({ fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }),
    ejecutar: async (ctx, e) => {
      const r = e.fecha
        ? await uno<{ fecha: string; datos: string }>(ctx.db, "SELECT fecha, datos FROM revisiones_bot WHERE fecha = ?", e.fecha)
        : await uno<{ fecha: string; datos: string }>(ctx.db, "SELECT fecha, datos FROM revisiones_bot ORDER BY fecha DESC LIMIT 1");
      const lista = await todos<{ fecha: string }>(ctx.db, "SELECT fecha FROM revisiones_bot ORDER BY fecha DESC LIMIT 30");
      return { revision: r ? JSON.parse(r.datos) : null, fechas: lista.map((x) => x.fecha) };
    },
  }),
  accion({
    id: "revision.hacer",
    modulo: "conocimiento",
    titulo: "Hacer la revisión diaria ahora",
    descripcion: "Arma la revisión de ayer (si no existe ya). La hace sola el sistema cada madrugada.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => {
      const ayer = hoyPanama(ctx.ahora - 86400_000);
      const ya = await uno(ctx.db, "SELECT id FROM revisiones_bot WHERE fecha = ?", ayer);
      if (ya) return { fecha: ayer, ya_existia: true };
      const datos = await armarRevision(ctx, emp, ayer);
      await ctx.db.prepare("INSERT OR IGNORE INTO revisiones_bot (id, fecha, datos, creado_en) VALUES (?, ?, ?, ?)").bind(id("rev"), ayer, JSON.stringify(datos), ctx.ahora).run();
      return { fecha: ayer, datos };
    },
  }),
];
