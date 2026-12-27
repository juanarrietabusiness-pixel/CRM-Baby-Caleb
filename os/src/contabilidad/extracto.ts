/**
 * Lee el extracto que se descarga del banco (CSV). Cada banco lo arma a su
 * manera, así que se reconocen los nombres de columna más comunes:
 * fecha, descripción/concepto, referencia, y monto con signo o débito y
 * crédito por separado. Las fechas en Panamá vienen día/mes/año.
 */
import { aCentavos } from "../nucleo/dinero";

export interface FilaExtracto {
  fecha: string;
  descripcion: string;
  referencia: string;
  monto: number;
}

export interface Lectura {
  filas: FilaExtracto[];
  errores: string[];
}

function separar(linea: string, sep: string): string[] {
  const out: string[] = [];
  let actual = "";
  let comillas = false;
  for (let i = 0; i < linea.length; i++) {
    const ch = linea[i]!;
    if (ch === '"') {
      if (comillas && linea[i + 1] === '"') {
        actual += '"';
        i++;
      } else comillas = !comillas;
    } else if (ch === sep && !comillas) {
      out.push(actual.trim());
      actual = "";
    } else actual += ch;
  }
  out.push(actual.trim());
  return out;
}

const normal = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z]/g, "");

const NOMBRES: Record<string, string[]> = {
  fecha: ["fecha", "date", "fechadetransaccion", "fechatransaccion", "fechaoperacion", "fechacontable"],
  descripcion: ["descripcion", "concepto", "detalle", "description", "transaccion", "movimiento", "glosa"],
  referencia: ["referencia", "ref", "documento", "numero", "nodocumento", "numerodedocumento", "comprobante"],
  monto: ["monto", "importe", "amount", "valor"],
  debito: ["debito", "debitos", "cargo", "cargos", "retiro", "retiros", "debit", "salida"],
  credito: ["credito", "creditos", "abono", "abonos", "deposito", "depositos", "credit", "entrada"],
};

function columna(cab: string[], tipo: keyof typeof NOMBRES): number {
  const ns = cab.map(normal);
  for (const n of NOMBRES[tipo]!) {
    const i = ns.indexOf(n);
    if (i >= 0) return i;
  }
  return ns.findIndex((c) => NOMBRES[tipo]!.some((n) => c.startsWith(n)));
}

export function leerFecha(t: string): string | null {
  const s = t.trim();
  // Excel guarda las fechas como un número de días (36526 = 1-ene-2000).
  if (/^\d{5}(\.\d+)?$/.test(s) && +s >= 36526 && +s < 73051) return new Date(Math.round((Math.floor(+s) - 25569) * 86_400_000)).toISOString().slice(0, 10);
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(s);
  if (m) return armar(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/.exec(s);
  if (m) {
    const anio = m[3]!.length === 2 ? 2000 + +m[3]! : +m[3]!;
    return armar(anio, +m[2]!, +m[1]!);
  }
  return null;
}

function armar(a: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || a < 2000 || a > 2100) return null;
  const f = new Date(Date.UTC(a, m - 1, d));
  if (f.getUTCMonth() !== m - 1) return null;
  return f.toISOString().slice(0, 10);
}

/** «1,234.56», «(12.00)», «-12», «1.234,56», «B/. 50.00» → centavos con signo. */
export function leerMonto(t: string): number | null {
  let s = t.trim().replace(/^b\/\.?\s*/i, "").replace(/[$\s]/g, "");
  if (!s) return null;
  let signo = 1;
  if (/^\(.*\)$/.test(s)) {
    signo = -1;
    s = s.slice(1, -1);
  }
  if (s.startsWith("-")) {
    signo = -signo;
    s = s.slice(1);
  } else if (s.endsWith("-")) {
    signo = -signo;
    s = s.slice(0, -1);
  }
  const coma = s.lastIndexOf(",");
  const punto = s.lastIndexOf(".");
  if (coma > punto) s = s.length - coma - 1 <= 2 ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else s = s.replace(/,/g, "");
  const c = aCentavos(s);
  return c === null ? null : signo * c;
}

export function leerExtracto(texto: string): Lectura {
  const lineas = texto.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lineas.length < 2) return { filas: [], errores: ["El archivo no tiene filas: tiene que traer una línea de títulos y los movimientos."] };
  const cabTexto = lineas.find((l) => /fecha|date/i.test(l) && /[;\t,]/.test(l)) ?? lineas[0]!;
  const sep = [";", "\t", ","].map((s) => [s, separar(cabTexto, s).length] as const).sort((a, b) => b[1] - a[1])[0]![0];
  return leerTabla(lineas.map((l) => separar(l, sep)));
}

/** Cualquier lista con separador (coma, punto y coma o tabulador), en celdas. */
export function leerExtractoTabla(texto: string): string[][] {
  const lineas = texto.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  const muestra = lineas.slice(0, 20);
  // El que más celdas saca de cada línea; el tabulador gana los empates (es lo que copia Excel).
  const sep = ["\t", ";", ","].map((s) => [s, muestra.reduce((n, l) => n + separar(l, s).length, 0)] as const).sort((a, b) => b[1] - a[1])[0]![0];
  return lineas.map((l) => separar(l, sep));
}

/** Lo mismo, con las filas ya separadas en celdas (de un CSV, un Excel o una tabla HTML). */
export function leerTabla(tabla: string[][]): Lectura {
  const errores: string[] = [];
  // La fila de títulos es la primera que tiene una columna de fecha y una de monto; si no, la primera con fecha.
  const conFecha = (f: string[]) => columna(f, "fecha") >= 0;
  let iCab = tabla.findIndex((f) => conFecha(f) && (["monto", "debito", "credito"] as const).some((k) => columna(f, k) >= 0));
  if (iCab < 0) iCab = tabla.findIndex(conFecha);
  if (iCab < 0) iCab = 0;
  const cab = tabla[iCab] ?? [];
  const iF = columna(cab, "fecha");
  const iD = columna(cab, "descripcion");
  const iR = columna(cab, "referencia");
  const iM = columna(cab, "monto");
  const iDeb = columna(cab, "debito");
  const iCre = columna(cab, "credito");
  if (iF < 0) return { filas: [], errores: ["No encontré la columna de la fecha."] };
  if (iM < 0 && iDeb < 0 && iCre < 0) return { filas: [], errores: ["No encontré la columna del monto (o las de débito y crédito)."] };
  const filas: FilaExtracto[] = [];
  for (let n = iCab + 1; n < tabla.length; n++) {
    const c = tabla[n]!;
    const fecha = leerFecha(c[iF] ?? "");
    if (!fecha) {
      if ((c[iF] ?? "").trim()) errores.push(`Fila ${n + 1}: la fecha «${c[iF]}» no se entiende.`);
      continue; // líneas de totales o saldos sin fecha
    }
    let monto: number | null = null;
    if (iM >= 0 && (c[iM] ?? "").trim()) monto = leerMonto(c[iM]!);
    else {
      const deb = iDeb >= 0 ? leerMonto(c[iDeb] ?? "") : null;
      const cre = iCre >= 0 ? leerMonto(c[iCre] ?? "") : null;
      if (deb !== null || cre !== null) monto = Math.abs(cre ?? 0) - Math.abs(deb ?? 0);
    }
    if (monto === null) {
      errores.push(`Fila ${n + 1}: no tiene un monto que se entienda.`);
      continue;
    }
    if (monto === 0) continue;
    filas.push({
      fecha,
      descripcion: (iD >= 0 ? c[iD] ?? "" : "").slice(0, 300) || "(sin descripción)",
      referencia: (iR >= 0 ? c[iR] ?? "" : "").slice(0, 80),
      monto,
    });
  }
  return { filas, errores };
}
