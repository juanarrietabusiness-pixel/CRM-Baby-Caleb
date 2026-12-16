import { z } from "zod";
import { accion } from "./registro";
import { MANDAN, MANDAN_Y_AGENTE } from "../nucleo/roles";
import { uno } from "../nucleo/db";
import { leerEmpresa, type Empresa } from "../nucleo/empresa";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { ErrorUsuario } from "../nucleo/errores";
import { paletaDeArchivo, type PaletaLogo } from "../nucleo/paleta";
import type { Ctx } from "../nucleo/contexto";

/**
 * Los colores del logo de la empresa, guardados junto al logo al subirlo
 * (ajustes.marca). Son una propuesta: el color del panel solo cambia cuando
 * una persona la acepta.
 */
interface MarcaGuardada extends PaletaLogo {
  logo_archivo: string;
}

export function paletaGuardada(e: Empresa): PaletaLogo | null {
  const m = e.ajustes.marca as Partial<MarcaGuardada> | undefined;
  if (!m || !e.logo_archivo || m.logo_archivo !== e.logo_archivo || !Array.isArray(m.colores)) return null;
  return { colores: m.colores, propuesto: m.propuesto ?? null };
}

/** La sentencia que guarda la paleta de un logo en los ajustes de la empresa. */
export function sentenciaPaleta(ctx: Ctx, e: Empresa, archivo: string, p: PaletaLogo): D1PreparedStatement {
  const ajustes = { ...e.ajustes, marca: { logo_archivo: archivo, colores: p.colores, propuesto: p.propuesto } };
  return ctx.db.prepare("UPDATE empresa SET ajustes = ? WHERE id = 1").bind(JSON.stringify(ajustes));
}

/** La guardada; si no hay, la saca del logo que está en R2 (PNG o SVG) y la guarda. */
export async function paletaDelLogo(ctx: Ctx, e: Empresa): Promise<PaletaLogo | null> {
  const guardada = paletaGuardada(e);
  if (guardada || !e.logo_archivo) return guardada;
  const a = await uno<{ clave_r2: string; tipo_mime: string }>(ctx.db, "SELECT clave_r2, tipo_mime FROM archivos WHERE id = ?", e.logo_archivo);
  if (!a) return null;
  const obj = await ctx.r2.get(a.clave_r2);
  if (!obj) return null;
  const p = await paletaDeArchivo(new Uint8Array(await obj.arrayBuffer()), a.tipo_mime);
  if (p) await sentenciaPaleta(ctx, e, e.logo_archivo, p).run();
  return p;
}

export const accionesMarca = [
  accion({
    id: "marca.colores_del_logo",
    modulo: "ajustes",
    titulo: "Ver los colores del logo",
    descripcion:
      "Los colores que tiene el logo de la empresa (hasta 5) y el que se propone como color principal del panel (botones y resaltados), junto al color que tiene hoy. Es solo una propuesta: para usarla, marca.usar_color_del_logo.",
    roles: MANDAN_Y_AGENTE,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx, _e, emp) => {
      if (!emp.logo_archivo) return { hay_logo: false, color_actual: emp.color_acento, colores: [], propuesto: null, nota: "La empresa todavía no tiene logo: súbalo en Ajustes › Marca." };
      const p = await paletaDelLogo(ctx, emp);
      if (!p) return { hay_logo: true, color_actual: emp.color_acento, colores: [], propuesto: null, nota: "No pude leer los colores de este logo (JPG o WEBP): vuelva a subirlo desde el panel y se sacan solos." };
      return {
        hay_logo: true,
        color_actual: emp.color_acento,
        ...p,
        ya_lo_usa: !!p.propuesto && p.propuesto.toUpperCase() === emp.color_acento.toUpperCase(),
        nota: p.propuesto ? "" : "El logo no tiene un color que sirva de principal (es blanco, negro o gris): deje el actual o escoja uno.",
      };
    },
  }),
  accion({
    id: "marca.usar_color_del_logo",
    modulo: "ajustes",
    titulo: "Usar un color del logo en el panel",
    descripcion:
      "Pone como color principal del panel el propuesto del logo, o el que se indique (color) de entre los colores del logo. Para un color cualquiera, empresa.actualizar con color_acento.",
    roles: MANDAN,
    escribe: true,
    entrada: z.object({ color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use un color como #1E90FF.").optional() }),
    resumen: (e) => (e.color ? `Usar ${e.color} del logo como color del panel` : "Usar el color propuesto del logo en el panel"),
    ejecutar: async (ctx, e, emp) => {
      const p = await paletaDelLogo(ctx, emp);
      if (!p || !p.colores.length) throw new ErrorUsuario("No tengo los colores del logo: súbalo en Ajustes › Marca.", "no_encontrado");
      const color = (e.color ?? p.propuesto)?.toUpperCase();
      if (!color) throw new ErrorUsuario("El logo no tiene un color que sirva de principal. Indique uno de sus colores o escoja otro en Ajustes › Marca.");
      if (!p.colores.map((c) => c.toUpperCase()).includes(color)) throw new ErrorUsuario(`${color} no es un color del logo. Los del logo son: ${p.colores.join(", ")}.`);
      if (color !== emp.color_acento.toUpperCase()) {
        await ctx.db.batch([
          ctx.db.prepare("UPDATE empresa SET color_acento = ?, actualizada_en = ? WHERE id = 1").bind(color, ctx.ahora),
          sentenciaBitacora(ctx, { entidad: "empresa", entidadId: "1", accion: "color_del_logo", antes: { color_acento: emp.color_acento }, despues: { color_acento: color } }),
        ]);
      }
      return { color_acento: (await leerEmpresa(ctx.db)).color_acento };
    },
  }),
];
