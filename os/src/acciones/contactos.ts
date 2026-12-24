import { z } from "zod";
import { accion } from "./registro";
import { MANDAN_Y_AGENTE, OPERAN, PERSONAS, TODOS } from "../nucleo/roles";
import { exencionDelBot } from "../bot/exentos";
import { correr, hoyPanama, id, jsonSeguro, todos, uno } from "../nucleo/db";
import { anotar, diferencias, sentenciaBitacora } from "../nucleo/bitacora";
import { ErrorUsuario } from "../nucleo/errores";
import { formatoDinero } from "../nucleo/dinero";
import { correoValido, normalizarCelular, celularBonito } from "../nucleo/formatos";
import type { Ctx } from "../nucleo/contexto";

export interface Contacto {
  id: string;
  tipo: "persona" | "empresa";
  nombre: string;
  nombre_confirmado: number;
  celular: string | null;
  correo: string | null;
  ruc: string | null;
  dv: string | null;
  tipo_receptor: "consumidor_final" | "contribuyente" | "gobierno" | "extranjero";
  direccion: string | null;
  es_cliente: number;
  es_proveedor: number;
  permiso_contacto: "si" | "no" | "desconocido";
  /** 1 = el bot nunca le contesta (interruptor del contacto). */
  sin_bot: number;
  origen: string;
  archivado: number;
  creado_en: number;
  actualizado_en: number;
  etiquetas?: string[];
  /** Sus etiquetas marcadas «sin bot»: con una basta para que el bot no le conteste. */
  etiquetas_sin_bot?: string[];
}

const textoOpc = (max: number) => z.string().trim().max(max).optional().nullable();

const camposContacto = {
  tipo: z.enum(["persona", "empresa"]).optional(),
  nombre: z.string().trim().min(2).max(120),
  nombre_confirmado: z.boolean().optional(),
  celular: textoOpc(30),
  correo: textoOpc(160),
  ruc: textoOpc(30),
  dv: textoOpc(4),
  tipo_receptor: z.enum(["consumidor_final", "contribuyente", "gobierno", "extranjero"]).optional(),
  direccion: textoOpc(300),
  es_cliente: z.boolean().optional(),
  es_proveedor: z.boolean().optional(),
  permiso_contacto: z.enum(["si", "no", "desconocido"]).optional(),
  etiquetas: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
};

export const FILTRO_CONTACTOS = z.object({
  texto: z.string().trim().max(100).optional(),
  filtro: z.enum(["todos", "clientes", "proveedores", "sin_permiso", "sin_bot", "archivados"]).optional(),
  etiqueta: z.string().trim().max(40).optional(),
  pagina: z.number().int().min(1).max(10_000).optional(),
  por_pagina: z.number().int().min(1).max(200).optional(),
  orden: z.enum(["nombre", "-nombre", "recientes", "debe", "-debe"]).optional().describe("-debe = primero quien más debe."),
});
export type FiltroContactos = z.infer<typeof FILTRO_CONTACTOS>;

function limpiar(entrada: { celular?: string | null; correo?: string | null }) {
  let celular: string | null | undefined = undefined;
  if (entrada.celular !== undefined) {
    if (entrada.celular === null || entrada.celular === "") celular = null;
    else {
      celular = normalizarCelular(entrada.celular);
      if (!celular) throw new ErrorUsuario("Ese celular no parece un número válido. Escríbalo con o sin +507.");
    }
  }
  let correo: string | null | undefined = undefined;
  if (entrada.correo !== undefined) {
    if (entrada.correo === null || entrada.correo === "") correo = null;
    else {
      correo = entrada.correo.trim().toLowerCase();
      if (!correoValido(correo)) throw new ErrorUsuario("Ese correo no parece válido.");
    }
  }
  return { celular, correo };
}

async function etiquetasDe(db: D1Database, contactoId: string): Promise<string[]> {
  const f = await todos<{ nombre: string }>(
    db,
    "SELECT e.nombre FROM contacto_etiquetas ce JOIN etiquetas e ON e.id = ce.etiqueta_id WHERE ce.contacto_id = ? ORDER BY e.nombre",
    contactoId,
  );
  return f.map((x) => x.nombre);
}

/** Reemplaza las etiquetas de un contacto; crea las que no existan. */
async function ponerEtiquetas(db: D1Database, contactoId: string, nombres: string[]): Promise<void> {
  const unicos = [...new Set(nombres.map((n) => n.trim()).filter(Boolean))];
  const sentencias: D1PreparedStatement[] = [db.prepare("DELETE FROM contacto_etiquetas WHERE contacto_id = ?").bind(contactoId)];
  for (const n of unicos) {
    sentencias.push(db.prepare("INSERT OR IGNORE INTO etiquetas (id, nombre) VALUES (?, ?)").bind(id("etq"), n));
    sentencias.push(
      db
        .prepare("INSERT OR IGNORE INTO contacto_etiquetas (contacto_id, etiqueta_id) SELECT ?, id FROM etiquetas WHERE nombre = ?")
        .bind(contactoId, n),
    );
  }
  await db.batch(sentencias);
}

export async function verContacto(db: D1Database, cid: string): Promise<Contacto | null> {
  const c = await uno<Contacto>(db, "SELECT * FROM contactos WHERE id = ?", cid);
  if (!c) return null;
  c.etiquetas = await etiquetasDe(db, cid);
  c.etiquetas_sin_bot = (await exencionDelBot(db, cid)).etiquetas;
  return c;
}

function exigirNombreReal(esCliente: boolean | undefined, confirmado: boolean): void {
  if (esCliente && !confirmado) {
    throw new ErrorUsuario(
      "Antes de marcarlo como cliente, confirme su nombre real (es el que va en cotizaciones y facturas): marque «Es su nombre real».",
    );
  }
}

export function condicionesContactos(f: FiltroContactos): { where: string; params: unknown[] } {
  const cond: string[] = [];
  const params: unknown[] = [];
  if (f.filtro === "archivados") cond.push("c.archivado = 1");
  else cond.push("c.archivado = 0");
  if (f.filtro === "clientes") cond.push("c.es_cliente = 1");
  if (f.filtro === "proveedores") cond.push("c.es_proveedor = 1");
  if (f.filtro === "sin_permiso") cond.push("c.permiso_contacto != 'si'");
  if (f.filtro === "sin_bot") {
    cond.push("(c.sin_bot = 1 OR EXISTS (SELECT 1 FROM contacto_etiquetas ce JOIN etiquetas e ON e.id = ce.etiqueta_id WHERE ce.contacto_id = c.id AND e.sin_bot = 1))");
  }
  if (f.texto) {
    const t = `%${f.texto.replace(/[%_]/g, "")}%`;
    const digitos = f.texto.replace(/\D/g, "");
    cond.push(`(c.nombre LIKE ? OR c.correo LIKE ? OR c.ruc LIKE ?${digitos.length >= 3 ? " OR c.celular LIKE ?" : ""})`);
    params.push(t, t, t);
    if (digitos.length >= 3) params.push(`%${digitos}%`);
  }
  if (f.etiqueta) {
    cond.push("EXISTS (SELECT 1 FROM contacto_etiquetas ce JOIN etiquetas e ON e.id = ce.etiqueta_id WHERE ce.contacto_id = c.id AND e.nombre = ?)");
    params.push(f.etiqueta);
  }
  return { where: `WHERE ${cond.join(" AND ")}`, params };
}

export async function buscarContactos(db: D1Database, f: FiltroContactos) {
  const { where, params } = condicionesContactos(f);
  const porPagina = f.por_pagina ?? 50;
  const pagina = f.pagina ?? 1;
  const debe = "(SELECT COALESCE(SUM(f.total - f.pagado - f.acreditado), 0) FROM facturas f WHERE f.contacto_id = c.id AND f.estado = 'publicada' AND f.tipo = 'factura')";
  const orden = f.orden === "recientes" ? "c.creado_en DESC" : f.orden === "-nombre" ? "c.nombre COLLATE NOCASE DESC" : f.orden === "debe" ? `${debe}, c.nombre COLLATE NOCASE` : f.orden === "-debe" ? `${debe} DESC, c.nombre COLLATE NOCASE` : "c.nombre COLLATE NOCASE";
  const total = (await uno<{ n: number }>(db, `SELECT COUNT(*) AS n FROM contactos c ${where}`, ...params))?.n ?? 0;
  const filas = await todos<Contacto & { etiquetas_txt: string | null }>(
    db,
    `SELECT c.*, (SELECT group_concat(e.nombre, '|') FROM contacto_etiquetas ce JOIN etiquetas e ON e.id = ce.etiqueta_id WHERE ce.contacto_id = c.id) AS etiquetas_txt
       FROM contactos c ${where} ORDER BY ${orden} LIMIT ? OFFSET ?`,
    ...params,
    porPagina,
    (pagina - 1) * porPagina,
  );
  return {
    total,
    pagina,
    por_pagina: porPagina,
    filas: filas.map(({ etiquetas_txt, ...c }) => ({ ...c, etiquetas: etiquetas_txt ? etiquetas_txt.split("|").sort() : [] })),
  };
}

function csvCelda(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  // Una celda que empieza por = + - @ se ejecutaría como fórmula en Excel.
  const seguro = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n;]/.test(seguro) ? `"${seguro.replace(/"/g, '""')}"` : seguro;
}

export async function contactosCsv(db: D1Database, f: FiltroContactos): Promise<{ nombreArchivo: string; csv: string; filas: number }> {
  const todosLosDatos = await buscarContactos(db, { ...f, pagina: 1, por_pagina: 200 });
  let filas = todosLosDatos.filas;
  // Más de 200: se piden en páginas.
  for (let p = 2; filas.length < todosLosDatos.total; p++) {
    const mas = await buscarContactos(db, { ...f, pagina: p, por_pagina: 200 });
    if (!mas.filas.length) break;
    filas = filas.concat(mas.filas);
  }
  const cab = ["Nombre", "Tipo", "Celular", "Correo", "RUC", "DV", "Receptor", "Cliente", "Proveedor", "Permiso de contacto", "Etiquetas", "Dirección"];
  const lineas = [cab.join(",")];
  for (const c of filas) {
    lineas.push(
      [c.nombre, c.tipo, celularBonito(c.celular), c.correo, c.ruc, c.dv, c.tipo_receptor, c.es_cliente ? "sí" : "no", c.es_proveedor ? "sí" : "no", c.permiso_contacto, (c.etiquetas ?? []).join("; "), c.direccion]
        .map(csvCelda)
        .join(","),
    );
  }
  // BOM para que Excel abra bien las tildes.
  return { nombreArchivo: "contactos.csv", csv: `﻿${lineas.join("\r\n")}\r\n`, filas: filas.length };
}

async function exigirContacto(ctx: Ctx, cid: string): Promise<Contacto> {
  const c = await verContacto(ctx.db, cid);
  if (!c) throw new ErrorUsuario("No encontré ese contacto.", "no_encontrado");
  return c;
}

export const accionesContactos = [
  accion({
    id: "contactos.buscar",
    modulo: "contactos",
    titulo: "Buscar contactos",
    descripcion: "Busca contactos por nombre, celular, correo o RUC, con filtros (clientes, proveedores, archivados) y por etiqueta. Devuelve hasta 200 por página.",
    roles: TODOS,
    escribe: false,
    entrada: FILTRO_CONTACTOS,
    ejecutar: (ctx, e) => buscarContactos(ctx.db, e),
  }),
  accion({
    id: "contactos.ver",
    modulo: "contactos",
    titulo: "Ver un contacto",
    descripcion: "La ficha completa de un contacto por su id, con sus etiquetas.",
    roles: TODOS,
    escribe: false,
    entrada: z.object({ id: z.string().min(3) }),
    ejecutar: (ctx, e) => exigirContacto(ctx, e.id),
  }),
  accion({
    id: "contactos.resumen",
    modulo: "contactos",
    titulo: "El cliente de un vistazo",
    descripcion: "Lo que importa de un cliente: cuánto debe (y cuánto está vencido), cuánto se le ha facturado este año, su última factura, sus facturas recientes, cuándo se le recordó un pago y su conversación.",
    roles: TODOS,
    escribe: false,
    entrada: z.object({ id: z.string().min(3) }),
    ejecutar: async (ctx, e) => {
      const c = await exigirContacto(ctx, e.id);
      const hoy = hoyPanama(ctx.ahora);
      const [t, fs, rec, conv, ig] = await ctx.db.batch<Record<string, unknown>>([
        ctx.db
          .prepare(
            `SELECT COALESCE(SUM(total - pagado - acreditado), 0) AS debe, COALESCE(SUM(CASE WHEN vence < ?1 THEN total - pagado - acreditado END), 0) AS vencido,
                    COALESCE(SUM(CASE WHEN fecha >= ?2 THEN total - acreditado END), 0) AS facturado, COUNT(*) AS n, MAX(fecha) AS ultima
               FROM facturas WHERE contacto_id = ?3 AND estado = 'publicada' AND tipo = 'factura'`,
          )
          .bind(hoy, `${hoy.slice(0, 4)}-01-01`, c.id),
        ctx.db
          .prepare(
            `SELECT id, numero, estado, tipo, fecha, vence, total, total - pagado - acreditado AS saldo,
                    CASE WHEN estado <> 'publicada' OR tipo <> 'factura' THEN 'na' WHEN total - pagado - acreditado <= 0 THEN 'pagada' WHEN vence < ? THEN 'vencida' WHEN pagado > 0 THEN 'parcial' ELSE 'pendiente' END AS estado_pago
               FROM facturas WHERE contacto_id = ? AND estado IN ('borrador', 'publicada')
              ORDER BY CASE WHEN estado = 'publicada' AND tipo = 'factura' AND total - pagado - acreditado > 0 THEN 0 ELSE 1 END, fecha DESC, numero DESC LIMIT 8`,
          )
          .bind(hoy, c.id),
        ctx.db.prepare("SELECT MAX(creado_en) AS en FROM recordatorios WHERE contacto_id = ?").bind(c.id),
        ctx.db.prepare("SELECT v.id, v.ultimo_en FROM conversaciones v JOIN canales k ON k.id = v.canal_id WHERE v.contacto_id = ? AND k.tipo <> 'telegram' ORDER BY COALESCE(v.ultimo_en, 0) DESC LIMIT 1").bind(c.id),
        ctx.db.prepare("SELECT COUNT(*) AS n FROM igualas WHERE contacto_id = ? AND estado = 'activa'").bind(c.id),
      ]);
      const x = t!.results[0]!;
      const n = (v: unknown) => Number(v ?? 0);
      return {
        id: c.id,
        nombre: c.nombre,
        debe: n(x.debe), debe_texto: formatoDinero(n(x.debe)),
        vencido: n(x.vencido), vencido_texto: formatoDinero(n(x.vencido)),
        facturado_este_anio: n(x.facturado), facturado_texto: formatoDinero(n(x.facturado)),
        total_facturas: n(x.n),
        ultima_factura: (x.ultima as string | null) ?? null,
        facturas: fs!.results as unknown as { id: string; numero: string | null; estado: string; tipo: string; fecha: string; vence: string; total: number; saldo: number; estado_pago: "pagada" | "parcial" | "pendiente" | "vencida" | "na" }[],
        ultimo_recordatorio: (rec!.results[0]?.en as number | null) ?? null,
        conversacion: (conv!.results[0] as { id: string; ultimo_en: number | null } | undefined) ?? null,
        igualas_activas: n(ig!.results[0]?.n),
      };
    },
  }),
  accion({
    id: "contactos.crear",
    modulo: "contactos",
    titulo: "Crear contacto",
    descripcion:
      "Crea un contacto (cliente, proveedor o los dos). El celular es la llave: si ya existe un contacto con ese celular, falla. Para marcarlo como cliente hay que confirmar que el nombre es el real (nombre_confirmado: true).",
    roles: OPERAN,
    escribe: true,
    sinRepetir: 10,
    entrada: z.object(camposContacto),
    ejecutar: async (ctx, e) => {
      const { celular, correo } = limpiar(e);
      const confirmado = e.nombre_confirmado ?? ctx.canal === "panel";
      exigirNombreReal(e.es_cliente, confirmado);
      const cid = id("con");
      const fila = {
        id: cid,
        tipo: e.tipo ?? "persona",
        nombre: e.nombre,
        nombre_confirmado: confirmado ? 1 : 0,
        celular: celular ?? null,
        correo: correo ?? null,
        ruc: e.ruc || null,
        dv: e.dv || null,
        tipo_receptor: e.tipo_receptor ?? (e.ruc ? "contribuyente" : "consumidor_final"),
        direccion: e.direccion || null,
        es_cliente: e.es_cliente ? 1 : 0,
        es_proveedor: e.es_proveedor ? 1 : 0,
        permiso_contacto: e.permiso_contacto ?? "desconocido",
        origen: ctx.canal,
      };
      await ctx.db.batch([
        ctx.db
          .prepare(
            `INSERT INTO contactos (id, tipo, nombre, nombre_confirmado, celular, correo, ruc, dv, tipo_receptor, direccion,
                                    es_cliente, es_proveedor, permiso_contacto, origen, creado_por, creado_en, actualizado_en)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            fila.id, fila.tipo, fila.nombre, fila.nombre_confirmado, fila.celular, fila.correo, fila.ruc, fila.dv, fila.tipo_receptor,
            fila.direccion, fila.es_cliente, fila.es_proveedor, fila.permiso_contacto, fila.origen, ctx.usuario.id, ctx.ahora, ctx.ahora,
          ),
        sentenciaBitacora(ctx, { entidad: "contacto", entidadId: cid, accion: "creado", despues: fila }),
      ]);
      if (e.etiquetas?.length) await ponerEtiquetas(ctx.db, cid, e.etiquetas);
      return exigirContacto(ctx, cid);
    },
  }),
  accion({
    id: "contactos.actualizar",
    modulo: "contactos",
    titulo: "Actualizar contacto",
    descripcion: "Cambia datos de un contacto. Solo se envían los campos que cambian. Marcarlo como cliente exige nombre_confirmado: true.",
    roles: OPERAN,
    escribe: true,
    entrada: z.object({ id: z.string().min(3), ...camposContacto, nombre: camposContacto.nombre.optional() }),
    ejecutar: async (ctx, e) => {
      const antes = await exigirContacto(ctx, e.id);
      const { celular, correo } = limpiar(e);
      const confirmado = e.nombre_confirmado ?? (e.nombre !== undefined && ctx.canal === "panel" ? true : antes.nombre_confirmado === 1);
      exigirNombreReal(e.es_cliente ?? antes.es_cliente === 1, confirmado);
      const nuevo: Partial<Contacto> = {
        tipo: e.tipo,
        nombre: e.nombre,
        nombre_confirmado: confirmado ? 1 : 0,
        celular,
        correo,
        ruc: e.ruc === undefined ? undefined : e.ruc || null,
        dv: e.dv === undefined ? undefined : e.dv || null,
        tipo_receptor: e.tipo_receptor,
        direccion: e.direccion === undefined ? undefined : e.direccion || null,
        es_cliente: e.es_cliente === undefined ? undefined : e.es_cliente ? 1 : 0,
        es_proveedor: e.es_proveedor === undefined ? undefined : e.es_proveedor ? 1 : 0,
        permiso_contacto: e.permiso_contacto,
      };
      const dif = diferencias(antes as unknown as Record<string, unknown>, nuevo as Record<string, unknown>);
      if (dif) {
        const sets = Object.keys(dif.despues).map((k) => `${k} = ?`);
        await ctx.db.batch([
          ctx.db
            .prepare(`UPDATE contactos SET ${sets.join(", ")}, actualizado_en = ? WHERE id = ?`)
            .bind(...Object.values(dif.despues), ctx.ahora, e.id),
          sentenciaBitacora(ctx, { entidad: "contacto", entidadId: e.id, accion: "actualizado", antes: dif.antes, despues: dif.despues }),
        ]);
      }
      if (e.etiquetas) {
        const previas = antes.etiquetas ?? [];
        if (JSON.stringify([...e.etiquetas].sort()) !== JSON.stringify(previas)) {
          await ponerEtiquetas(ctx.db, e.id, e.etiquetas);
          await anotar(ctx, { entidad: "contacto", entidadId: e.id, accion: "etiquetas", antes: previas, despues: e.etiquetas });
        }
      }
      return exigirContacto(ctx, e.id);
    },
  }),
  accion({
    id: "contactos.archivar",
    modulo: "contactos",
    titulo: "Archivar o recuperar contacto",
    descripcion: "Archiva (archivar: true) o recupera (archivar: false) un contacto. Nada se borra: un archivado conserva su historial y su celular.",
    roles: OPERAN,
    escribe: true,
    entrada: z.object({ id: z.string().min(3), archivar: z.boolean() }),
    ejecutar: async (ctx, e) => {
      const antes = await exigirContacto(ctx, e.id);
      if ((antes.archivado === 1) === e.archivar) return antes;
      await ctx.db.batch([
        ctx.db.prepare("UPDATE contactos SET archivado = ?, actualizado_en = ? WHERE id = ?").bind(e.archivar ? 1 : 0, ctx.ahora, e.id),
        sentenciaBitacora(ctx, { entidad: "contacto", entidadId: e.id, accion: e.archivar ? "archivado" : "recuperado" }),
      ]);
      return exigirContacto(ctx, e.id);
    },
  }),
  accion({
    id: "contactos.exportar",
    modulo: "contactos",
    titulo: "Descargar contactos (CSV para Excel)",
    descripcion: "Devuelve los contactos que cumplen el filtro como CSV listo para abrir en Excel (con tildes bien).",
    roles: PERSONAS,
    escribe: false,
    entrada: FILTRO_CONTACTOS,
    ejecutar: async (ctx, e) => {
      const r = await contactosCsv(ctx.db, e);
      await anotar(ctx, { entidad: "contacto", accion: "exportados", despues: { filas: r.filas, filtro: e } });
      return r;
    },
  }),
  accion({
    id: "contactos.sin_bot",
    modulo: "contactos",
    titulo: "Que el bot nunca le conteste a un contacto",
    descripcion:
      "Enciende (sin_bot: true) o apaga (sin_bot: false) el interruptor «El bot nunca le contesta» de un contacto: para clientes que ya se atienden a mano. Sus mensajes siguen entrando a Conversaciones y avisan a quien atiende. Si además tiene una etiqueta «sin bot», sigue exento mientras la tenga (ver etiquetas.sin_bot).",
    roles: OPERAN,
    escribe: true,
    entrada: z.object({ id: z.string().min(3), sin_bot: z.boolean() }),
    resumen: (e) => (e.sin_bot ? "Que el bot nunca le conteste a este contacto" : "Que el bot vuelva a contestarle a este contacto"),
    ejecutar: async (ctx, e) => {
      const antes = await exigirContacto(ctx, e.id);
      if ((antes.sin_bot === 1) === e.sin_bot) return antes;
      await ctx.db.batch([
        ctx.db.prepare("UPDATE contactos SET sin_bot = ?, actualizado_en = ? WHERE id = ?").bind(e.sin_bot ? 1 : 0, ctx.ahora, e.id),
        sentenciaBitacora(ctx, { entidad: "contacto", entidadId: e.id, accion: e.sin_bot ? "sin_bot" : "con_bot", antes: { sin_bot: antes.sin_bot }, despues: { sin_bot: e.sin_bot ? 1 : 0 } }),
      ]);
      return exigirContacto(ctx, e.id);
    },
  }),
  accion({
    id: "etiquetas.sin_bot",
    modulo: "contactos",
    titulo: "Que el bot no les conteste a los de una etiqueta",
    descripcion:
      "Marca (sin_bot: true) o desmarca (sin_bot: false) una etiqueta como «sin bot»: el bot no les contesta a los contactos que la lleven, incluidos los que se etiqueten después. Si la etiqueta no existe, se crea (p. ej. «Cliente fijo»). Los mensajes siguen entrando a Conversaciones y avisan a quien atiende.",
    roles: MANDAN_Y_AGENTE,
    escribe: true,
    entrada: z.object({ etiqueta: z.string().trim().min(1, "Escriba la etiqueta.").max(40), sin_bot: z.boolean() }),
    resumen: (e) => (e.sin_bot ? `Que el bot no les conteste a los de «${e.etiqueta}»` : `Que el bot vuelva a contestarles a los de «${e.etiqueta}»`),
    ejecutar: async (ctx, e) => {
      const antes = await uno<{ sin_bot: number }>(ctx.db, "SELECT sin_bot FROM etiquetas WHERE nombre = ?", e.etiqueta);
      if (!antes && !e.sin_bot) throw new ErrorUsuario(`No hay ninguna etiqueta «${e.etiqueta}».`, "no_encontrado");
      if ((antes?.sin_bot === 1) !== e.sin_bot || !antes) {
        await ctx.db.batch([
          ctx.db.prepare("INSERT OR IGNORE INTO etiquetas (id, nombre) VALUES (?, ?)").bind(id("etq"), e.etiqueta),
          ctx.db.prepare("UPDATE etiquetas SET sin_bot = ? WHERE nombre = ?").bind(e.sin_bot ? 1 : 0, e.etiqueta),
          sentenciaBitacora(ctx, { entidad: "etiqueta", entidadId: e.etiqueta, accion: e.sin_bot ? "sin_bot" : "con_bot", antes: { sin_bot: antes?.sin_bot ?? null }, despues: { sin_bot: e.sin_bot ? 1 : 0 } }),
        ]);
      }
      const n =
        (await uno<{ n: number }>(
          ctx.db,
          "SELECT COUNT(c.id) AS n FROM etiquetas e JOIN contacto_etiquetas ce ON ce.etiqueta_id = e.id JOIN contactos c ON c.id = ce.contacto_id AND c.archivado = 0 WHERE e.nombre = ?",
          e.etiqueta,
        ))?.n ?? 0;
      return { etiqueta: e.etiqueta, sin_bot: e.sin_bot, contactos: n };
    },
  }),
  accion({
    id: "etiquetas.listar",
    modulo: "contactos",
    titulo: "Ver etiquetas",
    descripcion: "Todas las etiquetas de contactos, con cuántos contactos activos lleva cada una y si es «sin bot» (sin_bot: 1, el bot no les contesta).",
    roles: TODOS,
    escribe: false,
    entrada: z.object({}),
    ejecutar: (ctx) =>
      todos<{ nombre: string; n: number; sin_bot: number }>(
        ctx.db,
        `SELECT e.nombre, e.sin_bot, COUNT(c.id) AS n FROM etiquetas e
           LEFT JOIN contacto_etiquetas ce ON ce.etiqueta_id = e.id
           LEFT JOIN contactos c ON c.id = ce.contacto_id AND c.archivado = 0
          GROUP BY e.id ORDER BY e.nombre COLLATE NOCASE`,
      ),
  }),
  accion({
    id: "listas.guardar",
    modulo: "contactos",
    titulo: "Guardar lista de contactos",
    descripcion: "Guarda un filtro de contactos con nombre (p. ej. «Clientes VIP»), para volver a abrirlo o descargarlo.",
    roles: PERSONAS,
    escribe: true,
    entrada: z.object({ nombre: z.string().trim().min(2).max(60), filtro: FILTRO_CONTACTOS }),
    ejecutar: async (ctx, e) => {
      const lid = id("lst");
      const { pagina: _p, por_pagina: _pp, ...filtro } = e.filtro;
      await ctx.db.batch([
        ctx.db
          .prepare("INSERT INTO listas (id, nombre, entidad, filtro, creada_por, creada_en) VALUES (?, ?, 'contactos', ?, ?, ?)")
          .bind(lid, e.nombre, JSON.stringify(filtro), ctx.usuario.id, ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "lista", entidadId: lid, accion: "creada", despues: { nombre: e.nombre, filtro } }),
      ]);
      return { id: lid, nombre: e.nombre, filtro };
    },
  }),
  accion({
    id: "listas.listar",
    modulo: "contactos",
    titulo: "Ver listas guardadas",
    descripcion: "Las listas de contactos guardadas, con cuántos contactos tiene cada una hoy.",
    roles: TODOS,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) => {
      const ls = await todos<{ id: string; nombre: string; filtro: string; creada_en: number }>(
        ctx.db,
        "SELECT id, nombre, filtro, creada_en FROM listas WHERE entidad = 'contactos' ORDER BY nombre COLLATE NOCASE",
      );
      const out = [];
      for (const l of ls) {
        const filtro = jsonSeguro<FiltroContactos>(l.filtro, {});
        const { where, params } = condicionesContactos(filtro);
        const n = (await uno<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM contactos c ${where}`, ...params))?.n ?? 0;
        out.push({ id: l.id, nombre: l.nombre, filtro, contactos: n });
      }
      return out;
    },
  }),
  accion({
    id: "listas.borrar",
    modulo: "contactos",
    titulo: "Quitar lista guardada",
    descripcion: "Quita una lista guardada. Los contactos no se tocan.",
    roles: PERSONAS,
    escribe: true,
    entrada: z.object({ id: z.string().min(3) }),
    ejecutar: async (ctx, e) => {
      const l = await uno<{ nombre: string }>(ctx.db, "SELECT nombre FROM listas WHERE id = ?", e.id);
      if (!l) throw new ErrorUsuario("No encontré esa lista.", "no_encontrado");
      await correr(ctx.db, "DELETE FROM listas WHERE id = ?", e.id);
      await anotar(ctx, { entidad: "lista", entidadId: e.id, accion: "quitada", antes: l });
      return { quitada: true };
    },
  }),
];
