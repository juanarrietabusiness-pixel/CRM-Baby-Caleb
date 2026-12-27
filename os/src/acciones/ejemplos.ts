import { z } from "zod";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import { moduloEncendido } from "../nucleo/empresa";
import { todos } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { sentenciaBitacora } from "../nucleo/bitacora";
import type { Rol } from "../nucleo/roles";

/**
 * Datos de ejemplo: unos clientes y algo que vender, para ver el sistema con
 * algo adentro y practicar. No hay cotizaciones, facturas ni cobros de ejemplo
 * (esos documentos no se borran nunca) ni llevan celular (nadie recibe un mensaje por error).
 * Se quitan con un botón; lo que la persona ya usó de verdad se conserva.
 */
const MANDAN: readonly Rol[] = ["gerencia", "administrador"];
type Fila = { entidad: "contacto" | "articulo" | "venta"; entidad_id: string };

const anotados = (ctx: Ctx) => todos<Fila>(ctx.db, "SELECT entidad, entidad_id FROM ejemplos ORDER BY creado_en");

async function hacer<T>(ctx: Ctx, idAccion: string, args: unknown): Promise<T> {
  const { ejecutarAccion } = await import("./ejecutar");
  const r = await ejecutarAccion({ ...ctx, canal: "panel" }, idAccion, args);
  if (!r.ok) throw new ErrorUsuario(`No se pudieron crear los datos de ejemplo: ${r.mensaje}`);
  if (!("datos" in r)) throw new ErrorUsuario("Los datos de ejemplo quedaron por aprobar: apruébelos y vuelva a intentar.");
  return r.datos as T;
}

function loQueVende(emp: Empresa): Record<string, unknown>[] {
  const producto = { tipo: "producto", nombre: "Producto de ejemplo", precio: "10.00", categoria: "Ejemplo", descripcion: "Es un ejemplo: cámbielo o bórrelo.", lleva_inventario: false };
  const servicio = { tipo: "servicio", nombre: "Servicio de ejemplo (hora)", precio: "25.00", categoria: "Ejemplo", descripcion: "Es un ejemplo: cámbielo o bórrelo." };
  return emp.modo === "productos" ? [producto, { ...producto, nombre: "Otro producto de ejemplo", precio: "4.50" }] : emp.modo === "servicios" ? [servicio, { ...servicio, nombre: "Otro servicio de ejemplo", precio: "60.00" }] : [producto, servicio];
}

export const accionesEjemplos = [
  accion({
    id: "ejemplo.ver",
    modulo: "inicio",
    titulo: "Ver si hay datos de ejemplo",
    descripcion: "Dice cuántos datos de ejemplo hay (los clientes y lo que se vende creados por ejemplo.cargar).",
    roles: MANDAN,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) => {
      const f = await anotados(ctx);
      const n = (e: Fila["entidad"]) => f.filter((x) => x.entidad === e).length;
      return { hay: f.length > 0, contactos: n("contacto"), articulos: n("articulo") };
    },
  }),
  accion({
    id: "ejemplo.cargar",
    modulo: "inicio",
    titulo: "Cargar datos de ejemplo",
    descripcion:
      "Crea tres clientes y dos cosas que vender, de ejemplo, para ver el sistema con algo adentro y practicar. No crea cotizaciones, facturas ni cobros y los clientes no llevan celular. Se quitan con ejemplo.borrar.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => {
      if ((await anotados(ctx)).length) throw new ErrorUsuario("Ya hay datos de ejemplo. Bórrelos primero si quiere empezar de nuevo.", "conflicto");
      const nuevos: Fila[] = [];
      const anotar = async (entidad: Fila["entidad"], entidad_id: string) => {
        nuevos.push({ entidad, entidad_id });
        await ctx.db.prepare("INSERT OR IGNORE INTO ejemplos (entidad, entidad_id, creado_en) VALUES (?, ?, ?)").bind(entidad, entidad_id, ctx.ahora).run();
      };
      const contactos: string[] = [];
      if (moduloEncendido(emp, "contactos")) {
        for (const nombre of ["María Ejemplo", "Comercial Ejemplo, S.A.", "Pedro Ejemplo"]) {
          const c = await hacer<{ id: string }>(ctx, "contactos.crear", { nombre, tipo: nombre.includes("S.A.") ? "empresa" : "persona", es_cliente: true, nombre_confirmado: true, etiquetas: ["Ejemplo"] });
          contactos.push(c.id);
          await anotar("contacto", c.id);
        }
      }
      const articulos: string[] = [];
      if (moduloEncendido(emp, "articulos")) {
        for (const a of loQueVende(emp)) {
          const r = await hacer<{ id: string }>(ctx, "articulos.crear", a);
          articulos.push(r.id);
          await anotar("articulo", r.id);
        }
      }
      await sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "ejemplos", accion: "ejemplos_cargados", despues: { cuantos: nuevos.length } }).run();
      return { creados: nuevos.length, contactos: contactos.length, articulos: articulos.length };
    },
  }),
  accion({
    id: "ejemplo.borrar",
    modulo: "inicio",
    titulo: "Borrar los datos de ejemplo",
    descripcion: "Quita lo que creó ejemplo.cargar. Lo que la persona ya usó de verdad (un cliente de ejemplo al que le facturó, por ejemplo) no se borra: se conserva y deja de contar como ejemplo. No toca nada más.",
    roles: MANDAN,
    escribe: true,
    sensible: true,
    entrada: z.object({}),
    resumen: () => "Borrar los datos de ejemplo",
    ejecutar: async (ctx) => {
      const f = await anotados(ctx);
      let borrados = 0, conservados = 0;
      // Primero las cotizaciones (usan a los clientes y lo que se vende), después lo demás.
      const orden: Fila["entidad"][] = ["venta", "articulo", "contacto"];
      for (const x of [...f].sort((a, b) => orden.indexOf(a.entidad) - orden.indexOf(b.entidad))) {
        try {
          if (x.entidad === "venta") {
            // Las cotizaciones no se borran nunca: si quedó alguna anotada, se conserva.
          } else if (x.entidad === "articulo") {
            await ctx.db.prepare("DELETE FROM articulos WHERE id = ? AND NOT EXISTS (SELECT 1 FROM lineas WHERE articulo_id = ?)").bind(x.entidad_id, x.entidad_id).run();
          } else {
            await ctx.db.batch([
              ctx.db.prepare("DELETE FROM contacto_etiquetas WHERE contacto_id = ? AND NOT EXISTS (SELECT 1 FROM ventas WHERE contacto_id = ?) AND NOT EXISTS (SELECT 1 FROM facturas WHERE contacto_id = ?)").bind(x.entidad_id, x.entidad_id, x.entidad_id),
              ctx.db.prepare("DELETE FROM contactos WHERE id = ? AND NOT EXISTS (SELECT 1 FROM ventas WHERE contacto_id = ?) AND NOT EXISTS (SELECT 1 FROM facturas WHERE contacto_id = ?)").bind(x.entidad_id, x.entidad_id, x.entidad_id),
            ]);
          }
        } catch {
          // Algo real lo usa (una factura, una conversación…): se queda.
        }
        const tabla = x.entidad === "venta" ? "ventas" : x.entidad === "articulo" ? "articulos" : "contactos";
        const sigue = await ctx.db.prepare(`SELECT 1 AS si FROM ${tabla} WHERE id = ?`).bind(x.entidad_id).first<{ si: number }>();
        if (sigue) conservados++;
        else borrados++;
      }
      await ctx.db.batch([
        ctx.db.prepare("DELETE FROM ejemplos"),
        sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "ejemplos", accion: "ejemplos_borrados", despues: { borrados, conservados } }),
      ]);
      return { borrados, conservados, mensaje: conservados ? `Se quitaron ${borrados}. ${conservados} se conservaron porque ya los usó de verdad.` : `Se quitaron los ${borrados} datos de ejemplo.` };
    },
  }),
];
