import { leerExtractoTabla } from "../contabilidad/extracto";
import { leerTablaHtml, leerXlsx } from "../contabilidad/xlsx";
import { ErrorUsuario } from "./errores";

/** Un Excel, un CSV o lo que se copió de una hoja: filas de celdas. Sin IA. */
export async function leerHoja(b: Uint8Array): Promise<string[][]> {
  const empieza = (...x: number[]) => x.every((v, i) => b[i] === v);
  if (empieza(0xd0, 0xcf, 0x11, 0xe0)) throw new ErrorUsuario("Ese es un Excel viejo (.xls). Ábralo, guárdelo como .xlsx y súbalo de nuevo.");
  if (empieza(0x25, 0x50, 0x44, 0x46) || empieza(0xff, 0xd8, 0xff) || empieza(0x89, 0x50, 0x4e, 0x47)) throw new ErrorUsuario("Aquí va un Excel, un CSV o la lista pegada. Un PDF o una foto no se puede leer como lista.");
  if (empieza(0x50, 0x4b, 3, 4)) {
    return leerXlsx(b).catch(() => {
      throw new ErrorUsuario("No pude abrir ese Excel. Guárdelo como CSV y súbalo de nuevo.");
    });
  }
  let t: string;
  try {
    t = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(b);
  } catch {
    t = new TextDecoder("windows-1252").decode(b);
  }
  return /<t[dr][\s>]/i.test(t) ? leerTablaHtml(t) : leerExtractoTabla(t);
}
