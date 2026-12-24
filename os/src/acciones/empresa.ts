import { z } from "zod";
import { accion } from "./registro";
import { ADMIN, MANDAN, MANDAN_Y_AGENTE, PERSONAS, TODOS } from "../nucleo/roles";
import { uno } from "../nucleo/db";
import { leerEmpresa, type Empresa } from "../nucleo/empresa";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { ErrorUsuario } from "../nucleo/errores";
import { MODULOS, estaEncendido, moduloPorId } from "../nucleo/modulos";
import { correoValido } from "../nucleo/formatos";
import { GRUPOS_APROBACION, ajustesAprobacion } from "../nucleo/aprobaciones";

const HEX = /^#[0-9a-fA-F]{6}$/;

export function datosPublicosEmpresa(e: Empresa) {
  return {
    nombre: e.nombre,
    ruc: e.ruc,
    dv: e.dv,
    direccion: e.direccion,
    telefono: e.telefono,
    correo: e.correo,
    color_acento: e.color_acento,
    itbms_por_defecto: `${e.itbms_tasa / 100} %`,
    moneda: e.moneda,
    modo: e.modo,
    fecha_bloqueo: e.fecha_bloqueo,
    modulos_encendidos: e.encendidos.map((m) => m.id),
  };
}

export function estadoModulos(e: Empresa) {
  return MODULOS.map((m) => ({
    id: m.id,
    nombre: m.nombre,
    descripcion: m.descripcion,
    encendido: estaEncendido(m.id, e.modulos, e.modo),
    se_puede_cambiar: m.disponible && !m.fijo && !(m.requiereProductos && e.modo === "servicios"),
    nota: !m.disponible
      ? `Llega en la fase ${m.fase}.`
      : m.fijo
        ? "Siempre encendido."
        : m.requiereProductos && e.modo === "servicios"
          ? "Solo aplica si vende productos (cambie el modo)."
          : "",
  }));
}

export const accionesEmpresa = [
  accion({
    id: "empresa.ver",
    modulo: "inicio",
    titulo: "Ver datos de la empresa",
    descripcion: "Nombre, RUC y DV, contacto, color, modo (productos, servicios o ambos) y módulos encendidos de esta empresa.",
    roles: TODOS,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (_ctx, _e, emp) => datosPublicosEmpresa(emp),
  }),
  accion({
    id: "empresa.actualizar",
    modulo: "ajustes",
    titulo: "Cambiar datos de la empresa",
    descripcion: "Cambia nombre, RUC, DV, dirección, teléfono, correo o color de acento (#RRGGBB) de la empresa.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({
      nombre: z.string().trim().min(2).max(120).optional(),
      ruc: z.string().trim().max(30).optional(),
      dv: z.string().trim().max(4).optional(),
      direccion: z.string().trim().max(300).optional(),
      telefono: z.string().trim().max(40).optional(),
      correo: z.string().trim().max(160).optional(),
      color_acento: z.string().regex(HEX, "Use un color como #1E90FF.").optional(),
    }),
    ejecutar: async (ctx, e, emp) => {
      if (e.correo && !correoValido(e.correo)) throw new ErrorUsuario("Ese correo no parece válido.");
      const cambios: Record<string, unknown> = {};
      const antes: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(e)) {
        if (v === undefined) continue;
        const actual = (emp as unknown as Record<string, unknown>)[k];
        if (actual !== v) { cambios[k] = v; antes[k] = actual; }
      }
      if (Object.keys(cambios).length) {
        await ctx.db.batch([
          ctx.db.prepare(`UPDATE empresa SET ${Object.keys(cambios).map((k) => `${k} = ?`).join(", ")}, actualizada_en = ? WHERE id = 1`).bind(...Object.values(cambios), ctx.ahora),
          sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "actualizada", antes, despues: cambios }),
        ]);
      }
      return datosPublicosEmpresa(await leerEmpresa(ctx.db));
    },
  }),
  accion({
    id: "modulos.listar",
    modulo: "inicio",
    titulo: "Ver módulos",
    descripcion: "Todos los módulos del sistema: cuáles están encendidos, cuáles se pueden cambiar y cuáles llegan en una fase futura.",
    roles: PERSONAS,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (_ctx, _e, emp) => estadoModulos(emp),
  }),
  accion({
    id: "modulos.cambiar",
    modulo: "ajustes",
    titulo: "Encender o apagar un módulo",
    descripcion:
      "Enciende o apaga un módulo. Apagado desaparece del menú, del Inicio, de la API y de las herramientas del agente; sus datos se quedan guardados.",
    roles: ADMIN,
    escribe: true,
    aprobacion: "modulos",
    entrada: z.object({ modulo: z.string().min(2), encendido: z.boolean() }),
    resumen: (e) => `${e.encendido ? "Encender" : "Apagar"} el módulo ${e.modulo}`,
    ejecutar: async (ctx, e, emp) => {
      const m = moduloPorId(e.modulo);
      if (!m) throw new ErrorUsuario(`No existe el módulo «${e.modulo}».`, "no_encontrado");
      if (m.fijo) throw new ErrorUsuario(`${m.nombre} siempre está encendido.`);
      if (!m.disponible) throw new ErrorUsuario(`${m.nombre} todavía no está construido: llega en la fase ${m.fase}.`);
      if (e.encendido && m.requiereProductos && emp.modo === "servicios") {
        throw new ErrorUsuario(`${m.nombre} solo aplica si la empresa vende productos. Cambie el modo primero.`);
      }
      const antes = estaEncendido(m.id, emp.modulos, emp.modo);
      const modulos = { ...emp.modulos, [m.id]: e.encendido };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET modulos = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify(modulos), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "modulo", entidadId: m.id, accion: e.encendido ? "encendido" : "apagado", antes: { encendido: antes }, despues: { encendido: e.encendido } }),
      ]);
      return estadoModulos(await leerEmpresa(ctx.db)).find((x) => x.id === m.id);
    },
  }),
  accion({
    id: "empresa.cambiar_modo",
    modulo: "ajustes",
    titulo: "Cambiar el modo (productos, servicios o ambos)",
    descripcion:
      "Elige si la empresa vende productos, servicios o ambos. En modo servicios se esconden existencias, bodega y envíos; en modo productos, las igualas.",
    roles: ADMIN,
    escribe: true,
    aprobacion: "modulos",
    resumen: (e) => `Cambiar la empresa a ${e.modo === "ambos" ? "productos y servicios" : `solo ${e.modo}`}`,
    entrada: z.object({ modo: z.enum(["productos", "servicios", "ambos"]) }),
    ejecutar: async (ctx, e, emp) => {
      if (emp.modo !== e.modo) {
        await ctx.db.batch([
          ctx.db.prepare("UPDATE empresa SET modo = ?, actualizada_en = ? WHERE id = 1").bind(e.modo, ctx.ahora),
          sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "modo", antes: { modo: emp.modo }, despues: { modo: e.modo } }),
        ]);
      }
      return datosPublicosEmpresa(await leerEmpresa(ctx.db));
    },
  }),
  accion({
    id: "seguridad.ajustar",
    modulo: "ajustes",
    titulo: "Ajustar la seguridad",
    descripcion: "Minutos de inactividad antes de cerrar la sesión (5 a 240).",
    roles: ADMIN,
    escribe: true,
    soloPanel: true,
    entrada: z.object({ inactividad_min: z.number().int().min(5).max(240) }),
    ejecutar: async (ctx, e, emp) => {
      const ajustes = { ...emp.ajustes, seguridad: { ...(emp.ajustes.seguridad ?? {}), inactividad_min: e.inactividad_min } };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify(ajustes), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "seguridad", antes: emp.ajustes.seguridad ?? {}, despues: ajustes.seguridad }),
      ]);
      return ajustes.seguridad;
    },
  }),
  accion({
    id: "aprobaciones.ver",
    modulo: "ajustes",
    titulo: "Ver qué pide aprobación",
    descripcion: "Qué tipos de acción quedan por confirmar cuando los pide el agente, MCP o el asistente de Telegram (gastos, salarios y empleados, igualas, módulos). Lo sensible de siempre (facturas, cobros, pagos de planilla, mensajes a clientes) pide aprobación siempre.",
    roles: MANDAN_Y_AGENTE,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (_ctx, _e, emp) => {
      const a = ajustesAprobacion(emp);
      return { grupos: GRUPOS_APROBACION.map((g) => ({ id: g.id, titulo: g.titulo, detalle: g.detalle, pide_aprobacion: a[g.id] })) };
    },
  }),
  accion({
    id: "aprobaciones.ajustar",
    modulo: "ajustes",
    titulo: "Cambiar qué pide aprobación",
    descripcion: "Enciende o apaga la aprobación por tipo de acción (gastos, nomina, igualas, modulos) para lo que pidan el agente, MCP o Telegram. Por MCP este cambio también queda por confirmar: una máquina no se quita sus propios frenos.",
    roles: ADMIN,
    escribe: true,
    sensible: true,
    entrada: z.object({ gastos: z.boolean().optional(), nomina: z.boolean().optional(), igualas: z.boolean().optional(), modulos: z.boolean().optional() }),
    resumen: (e) =>
      `Aprobación: ${GRUPOS_APROBACION.filter((g) => e[g.id] !== undefined).map((g) => `${g.titulo.toLowerCase()} → ${e[g.id] ? "la pide" : "ya no la pide"}`).join("; ") || "sin cambios"}`,
    ejecutar: async (ctx, e, emp) => {
      const antes = ajustesAprobacion(emp);
      const despues = { ...antes };
      for (const g of GRUPOS_APROBACION) if (e[g.id] !== undefined) despues[g.id] = e[g.id]!;
      const ajustes = { ...emp.ajustes, aprobaciones: despues };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify(ajustes), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "aprobaciones", antes, despues }),
      ]);
      return despues;
    },
  }),
  accion({
    id: "sistema.resumen",
    modulo: "inicio",
    titulo: "Resumen del negocio",
    descripcion: "Los contadores del Inicio: contactos, clientes, productos y servicios activos, y lo que espera confirmación.",
    roles: TODOS,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => {
      // Un solo viaje a la base para los seis contadores.
      const cuenta = (await uno<Record<string, number>>(
        ctx.db,
        `SELECT (SELECT COUNT(*) FROM contactos WHERE archivado = 0) AS contactos,
                (SELECT COUNT(*) FROM contactos WHERE archivado = 0 AND es_cliente = 1) AS clientes,
                (SELECT COUNT(*) FROM contactos WHERE archivado = 0 AND es_proveedor = 1) AS proveedores,
                (SELECT COUNT(*) FROM articulos WHERE activo = 1) AS articulos,
                (SELECT COUNT(*) FROM acciones_por_confirmar WHERE estado = 'pendiente') AS por_confirmar,
                (SELECT COUNT(*) FROM notas_actividades WHERE tipo = 'tarea' AND hecha = 0) AS tareas_abiertas`,
      ))!;
      return {
        empresa: emp.nombre,
        ...cuenta,
      };
    },
  }),
];
