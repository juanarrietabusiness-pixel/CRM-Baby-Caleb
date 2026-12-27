import { z } from "zod";
import { accion } from "./registro";
import type { Empresa } from "../nucleo/empresa";
import { hoyPanama, todos, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { avisosPara } from "../nucleo/avisos";
import { FECHA, IMPUESTOS, type Impuesto } from "../nucleo/lineas";
import { TODOS } from "../nucleo/roles";
import { asentarPendientes } from "../contabilidad/motor";

/** ¿Está puesto el freno de emergencia? Con freno, ni el agente ni MCP cambian nada. */
export function frenoPuesto(e: Empresa): boolean {
  return (e.ajustes.sistema as { freno?: boolean } | undefined)?.freno === true;
}

export interface AjustesVentas {
  descuento_max: number;
  dias_validez: number;
}
export interface AjustesFacturacion {
  dias_credito: number;
  pie: string;
  datos_pago: string;
  /** Cada mañana el sistema propone los recordatorios de lo vencido (los aprueba una persona). */
  recordar: boolean;
  recordar_cada: number;
  /** El impuesto de lo que se crea o se escribe sin decirlo. */
  impuesto: Impuesto;
}

export function ajustesVentas(e: Empresa): AjustesVentas {
  const a = (e.ajustes.ventas ?? {}) as Partial<AjustesVentas>;
  return { descuento_max: a.descuento_max ?? 10, dias_validez: a.dias_validez ?? 15 };
}
export function ajustesFacturacion(e: Empresa): AjustesFacturacion {
  const a = (e.ajustes.facturacion ?? {}) as Partial<AjustesFacturacion>;
  return { dias_credito: a.dias_credito ?? 15, pie: a.pie ?? "", datos_pago: a.datos_pago ?? "", recordar: a.recordar ?? true, recordar_cada: a.recordar_cada ?? 7, impuesto: a.impuesto ?? "itbms7" };
}

export const accionesSistema = [
  accion({
    id: "sistema.freno",
    modulo: "ajustes",
    titulo: "Freno de emergencia",
    descripcion: "Pone o quita el freno: con el freno puesto, el agente y las llaves de MCP solo pueden leer; nada se crea ni se cambia hasta que una persona lo quite en el panel.",
    roles: ["gerencia", "administrador"],
    escribe: true,
    entrada: z.object({ puesto: z.boolean(), motivo: z.string().trim().max(300).optional() }),
    ejecutar: async (ctx, e, emp) => {
      const ajustes = { ...emp.ajustes, sistema: { ...(emp.ajustes.sistema ?? {}), freno: e.puesto } };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify(ajustes), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: e.puesto ? "freno_puesto" : "freno_quitado", ...(e.motivo ? { motivo: e.motivo } : {}) }),
      ]);
      return { freno: e.puesto };
    },
  }),
  accion({
    id: "periodo.cerrar",
    modulo: "ajustes",
    titulo: "Cerrar el mes (fecha de bloqueo)",
    descripcion:
      "Cierra lo de esa fecha y antes: ya no se crean, publican, anulan ni corrigen facturas, cobros ni gastos con esas fechas. No se cierra si quedan borradores o cobros sin validar en el periodo. Reabrir (una fecha anterior) solo lo hace Administración, con motivo.",
    roles: ["contador", "gerencia", "administrador"],
    escribe: true,
    sensible: true,
    resumen: (e) => `Cerrar el mes: nada con fecha hasta el ${e.hasta} se podrá cambiar`,
    entrada: z.object({ hasta: FECHA.describe("Último día cerrado, p. ej. 2027-01-31."), motivo: z.string().trim().max(300).optional() }),
    ejecutar: async (ctx, e, emp) => {
      if (e.hasta >= hoyPanama(ctx.ahora)) throw new ErrorUsuario("Solo se cierra un periodo que ya terminó.");
      const reabre = !!emp.fecha_bloqueo && e.hasta < emp.fecha_bloqueo;
      if (reabre && ctx.usuario.rol !== "administrador") throw new ErrorUsuario("Reabrir un periodo cerrado lo hace solo Administración.", "prohibido");
      if (reabre && !e.motivo) throw new ErrorUsuario("Escriba por qué se reabre el periodo.");
      if (!reabre) {
        const borradores = (await uno<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM facturas WHERE estado = 'borrador' AND fecha <= ?", e.hasta))?.n ?? 0;
        const cobros = (await uno<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM cobros WHERE estado = 'propuesto' AND fecha <= ?", e.hasta))?.n ?? 0;
        if (borradores || cobros) {
          const partes = [borradores ? `${borradores} factura${borradores === 1 ? "" : "s"} en borrador` : "", cobros ? `${cobros} cobro${cobros === 1 ? "" : "s"} sin validar` : ""].filter(Boolean);
          throw new ErrorUsuario(`Antes de cerrar, resuelva ${partes.join(" y ")} con fecha hasta el ${e.hasta}.`, "conflicto");
        }
      }
      // Antes de cerrar, la contabilidad queda al día: después ya no entraría nada con esas fechas.
      if (!reabre) {
        const pasada = await asentarPendientes(ctx, { completo: true });
        if (pasada.errores.length) throw new ErrorUsuario(`Antes de cerrar hay documentos que no se pudieron asentar: ${pasada.errores[0]}`, "conflicto");
      }
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET fecha_bloqueo = ?, actualizada_en = ? WHERE id = 1").bind(e.hasta, ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: reabre ? "periodo_reabierto" : "periodo_cerrado", antes: { fecha_bloqueo: emp.fecha_bloqueo }, despues: { fecha_bloqueo: e.hasta }, ...(e.motivo ? { motivo: e.motivo } : {}) }),
      ]);
      return { fecha_bloqueo: e.hasta };
    },
  }),
  accion({
    id: "ventas.ajustes",
    modulo: "ventas",
    titulo: "Ajustes de ventas",
    descripcion: "Tope de descuento que un vendedor puede dar sin Gerencia (en %) y días que vale una cotización.",
    roles: ["gerencia", "administrador"],
    escribe: true,
    entrada: z.object({ descuento_max: z.number().min(0).max(100).optional(), dias_validez: z.number().int().min(1).max(180).optional() }),
    ejecutar: async (ctx, e, emp) => {
      const antes = ajustesVentas(emp);
      const nuevo = { ...antes, ...Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined)) };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify({ ...emp.ajustes, ventas: nuevo }), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "ajustes_ventas", antes, despues: nuevo }),
      ]);
      return nuevo;
    },
  }),
  accion({
    id: "facturacion.ajustes",
    modulo: "facturacion",
    titulo: "Ajustes de facturación",
    descripcion: "Días de crédito e impuesto por defecto, los datos para pagar (cuenta bancaria, Yappy) y el pie que sale en cada factura.",
    roles: ["gerencia", "administrador"],
    escribe: true,
    entrada: z.object({
      dias_credito: z.number().int().min(0).max(120).optional(),
      datos_pago: z.string().trim().max(600).optional().describe("Cómo le pagan: banco, tipo y número de cuenta, Yappy…"),
      pie: z.string().trim().max(600).optional(),
      recordar: z.boolean().optional().describe("true: cada mañana el sistema prepara los recordatorios de lo vencido y espera a que una persona los apruebe."),
      recordar_cada: z.number().int().min(1).max(60).optional().describe("Cuántos días esperar antes de volver a recordarle al mismo cliente."),
      impuesto: z.enum(IMPUESTOS).optional().describe("El impuesto que lleva lo que vende, si no se dice otra cosa. exento = no cobra ITBMS."),
    }),
    ejecutar: async (ctx, e, emp) => {
      const antes = ajustesFacturacion(emp);
      const nuevo = { ...antes, ...Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined)) };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE empresa SET ajustes = ?, actualizada_en = ? WHERE id = 1").bind(JSON.stringify({ ...emp.ajustes, facturacion: nuevo }), ctx.ahora),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "ajustes_facturacion", antes, despues: nuevo }),
      ]);
      return nuevo;
    },
  }),
  accion({
    id: "facturacion.numeracion",
    modulo: "facturacion",
    titulo: "Ver o cambiar en qué número empieza a facturar",
    descripcion:
      "Sin datos, dice cómo sigue la numeración de facturas, notas de crédito, recibos y cotizaciones. Con serie, cambia el prefijo o el número en que sigue: solo ANTES de emitir el primero de esa serie (p. ej. el negocio ya iba por la 1200 en su talonario). Después la numeración corre sola, sin saltos. Sensible.",
    roles: ["gerencia", "administrador"],
    escribe: true,
    sensible: true,
    entrada: z.object({
      serie: z.enum(["factura", "nota_credito", "cobro", "venta"]).optional(),
      siguiente: z.number().int().min(1).max(9_999_999).optional(),
      prefijo: z.string().trim().max(10).regex(/^[A-Za-z0-9-]*$/, "El prefijo lleva solo letras, números y guiones.").optional(),
    }),
    resumen: (e) => (e.serie ? `Cambiar la numeración de ${e.serie}: sigue en ${e.prefijo ?? ""}${e.siguiente ?? "el mismo número"}` : "Ver la numeración"),
    ejecutar: async (ctx, e) => {
      const ver = () =>
        todos<{ serie: string; prefijo: string; siguiente: number; proximo: string }>(
          ctx.db, "SELECT serie, prefijo, siguiente, prefijo || printf('%0' || relleno || 'd', siguiente) AS proximo FROM secuencias WHERE serie IN ('factura', 'nota_credito', 'cobro', 'venta') ORDER BY serie",
        );
      if (!e.serie) return { series: await ver() };
      const usado = await uno<{ n: string }>(ctx.db, {
        factura: "SELECT numero AS n FROM facturas WHERE tipo = 'factura' AND numero IS NOT NULL ORDER BY numero DESC LIMIT 1",
        nota_credito: "SELECT numero AS n FROM facturas WHERE tipo = 'nota_credito' AND numero IS NOT NULL ORDER BY numero DESC LIMIT 1",
        cobro: "SELECT numero AS n FROM cobros WHERE numero IS NOT NULL ORDER BY numero DESC LIMIT 1",
        venta: "SELECT numero AS n FROM ventas ORDER BY numero DESC LIMIT 1",
      }[e.serie]);
      if (usado) throw new ErrorUsuario(`Ya emitió ${usado.n}: de ahí en adelante la numeración corre sola, sin saltos. Se cambia solo antes del primero.`, "conflicto");
      const antes = (await ver()).find((x) => x.serie === e.serie)!;
      const nuevo = { prefijo: e.prefijo ?? antes.prefijo, siguiente: e.siguiente ?? antes.siguiente };
      await ctx.db.batch([
        ctx.db.prepare("UPDATE secuencias SET prefijo = ?, siguiente = ? WHERE serie = ?").bind(nuevo.prefijo, nuevo.siguiente, e.serie),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "numeracion", antes: { serie: e.serie, prefijo: antes.prefijo, siguiente: antes.siguiente }, despues: { serie: e.serie, ...nuevo } }),
      ]);
      return { series: await ver() };
    },
  }),
  accion({
    id: "avisos.ver",
    modulo: "inicio",
    titulo: "Mis avisos",
    descripcion: "Lo que espera a una persona de su rol: cobros por validar y otros avisos sin atender.",
    roles: TODOS,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) => avisosPara(ctx.db, ctx.usuario.rol, 50),
  }),
  accion({
    id: "avisos.atender",
    modulo: "inicio",
    titulo: "Dar un aviso por visto",
    descripcion: "Quita un aviso de la lista (no cambia nada más).",
    roles: TODOS,
    escribe: true,
    entrada: z.object({ id: z.string().min(3) }),
    ejecutar: async (ctx, e) => {
      const r = await ctx.db.prepare("UPDATE avisos SET atendido = 1 WHERE id = ? AND (',' || para_roles || ',') LIKE ?").bind(e.id, `%,${ctx.usuario.rol},%`).run();
      if (!r.meta.changes) throw new ErrorUsuario("No encontré ese aviso.", "no_encontrado");
      return { id: e.id, atendido: true };
    },
  }),
];
