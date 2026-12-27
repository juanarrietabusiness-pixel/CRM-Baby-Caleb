import { MAPA, type RutaMapa } from "./mapa.gen";
import { BOTONES_APARTE, PANTALLAS, type Pantalla } from "./pantallas";
import { puedeAbrir } from "./menu";
import { CATALOGO } from "../acciones/catalogo";
import { nombreMcp, type Accion } from "../acciones/registro";
import type { Empresa } from "../nucleo/empresa";
import { moduloEncendido } from "../nucleo/empresa";
import { cabeEnModo, decir } from "../nucleo/giro";
import type { Rol } from "../nucleo/roles";

/**
 * El mapa del panel para la Guía y el ayudante: qué hace cada pantalla y cada
 * botón, y si quien pregunta lo puede usar. Sale del código (mapa.gen.ts), así
 * que un botón nuevo aparece aquí solo.
 */
export interface QuienMira {
  rol: Rol;
  empresa: Empresa;
  plataforma?: boolean;
}

export interface BotonExplicado {
  titulo: string;
  /** Lo que dice el botón en la pantalla, si se pudo leer. */
  letrero?: string;
  que: string;
  herramienta_mcp?: string;
}

const patron = (r: string) => new RegExp(`^${r.replace(/:\w+(\{[^}]*\})?/g, "[^/]+")}$`);
const variables = (r: string) => (r.match(/:/g) ?? []).length;
const PATRONES = PANTALLAS.map((p) => ({ p, re: patron(p.ruta), v: variables(p.ruta) })).sort((a, b) => a.v - b.v);
const GETS = new Map<string, RutaMapa>(MAPA.filter((r) => r.metodo === "get").map((r) => [r.ruta, r]));
const POSTS = new Map<string, RutaMapa>(MAPA.filter((r) => r.metodo !== "get").map((r) => [r.ruta, r]));

export function pantallaDe(ruta: string): Pantalla | undefined {
  const limpia = ruta.replace(/[?#].*$/, "").replace(/(.)\/$/, "$1");
  return PATRONES.find((x) => x.re.test(limpia))?.p;
}

export const pantallaVisible = (p: Pantalla, q: QuienMira): boolean =>
  moduloEncendido(q.empresa, p.modulo) && cabeEnModo(p.solo, q.empresa.modo) && (!p.ruta.startsWith("/mis-clientes") || (!!q.plataforma && q.rol === "administrador")) && puedeAbrir(p.modulo, p.ruta, q.rol);

/** La primera frase, para una persona: lo demás de la descripción es para quien usa la herramienta. */
export function primeraFrase(s: string): string {
  const f = /^[\s\S]*?[.:;](?=\s+[A-ZÁÉÍÓÚ¿«]|\s*$)/.exec(s)?.[0] ?? s;
  return `${f.replace(/[.:;]$/, "").replace(/\b(SIN|NO|BORRADOR|POR CONFIRMAR)\b/g, (x) => x.toLowerCase())}.`;
}

let indice: Map<string, Accion> | null = null;
const accionDe = (id: string) => (indice ??= new Map(CATALOGO.map((a) => [a.id, a]))).get(id);

const permitida = (a: Accion, q: QuienMira) =>
  a.roles.includes(q.rol) && moduloEncendido(q.empresa, a.modulo) && (!a.soloPlataforma || !!q.plataforma) && (!a.disponibleSi || a.disponibleSi(q.empresa));

/** Los botones de una pantalla que esta persona puede usar, cada uno con lo que hace. */
export function botonesDe(p: Pantalla, q: QuienMira): BotonExplicado[] {
  const m = q.empresa.modo;
  const vistos = new Set<string>();
  const salida: BotonExplicado[] = [];
  for (const b of GETS.get(p.ruta)?.botones ?? []) {
    const aparte = BOTONES_APARTE[b.ruta];
    if (aparte) {
      salida.push({ titulo: decir(m, aparte.titulo), que: decir(m, aparte.que) });
      continue;
    }
    for (const id of POSTS.get(b.ruta)?.acciones ?? []) {
      const a = accionDe(id);
      if (!a || !a.escribe || vistos.has(id) || !permitida(a, q)) continue;
      vistos.add(id);
      salida.push({
        titulo: decir(m, a.titulo),
        ...(b.texto && !/^guardar$/i.test(b.texto) ? { letrero: b.texto } : {}),
        que: decir(m, primeraFrase(a.descripcion)),
        ...(a.soloPanel ? {} : { herramienta_mcp: nombreMcp(a.id) }),
      });
    }
  }
  return salida;
}

/** A dónde llevar para usar una pantalla que necesita un registro («una factura» → la lista de facturas). */
export function rutaParaLlegar(p: Pantalla): string {
  let r = p.ruta;
  while (r.includes(":")) r = r.slice(0, r.lastIndexOf("/"));
  while (r && !PANTALLAS.some((x) => x.ruta === r)) r = r.slice(0, r.lastIndexOf("/"));
  return p.ruta === "/traer/:que" ? "/traer/clientes" : r || "/";
}

export interface EnMapa {
  titulo: string;
  como: string;
  ruta: string;
  modulo: string;
  herramienta?: string;
}

/** Todas las pantallas y todos los botones que esta persona puede usar. */
export function todoElMapa(q: QuienMira): EnMapa[] {
  const m = q.empresa.modo;
  return PANTALLAS.filter((p) => pantallaVisible(p, q)).flatMap((p) => {
    const ruta = rutaParaLlegar(p);
    const nombre = decir(m, p.nombre);
    return [
      ...(p.ruta.includes(":") ? [] : [{ titulo: nombre, como: decir(m, p.para), ruta, modulo: p.modulo }]),
      ...botonesDe(p, q).map((b) => ({ titulo: b.titulo, como: `${nombre}${b.letrero ? ` › «${b.letrero}»` : ""}. ${b.que}`, ruta, modulo: p.modulo, ...(b.herramienta_mcp ? { herramienta: b.herramienta_mcp } : {}) })),
    ];
  });
}

/** Lo que se le cuenta al ayudante de la pantalla donde está la persona. */
export function explicarPantalla(ruta: string, q: QuienMira): { nombre: string; para: string; ruta: string; botones: BotonExplicado[] } | null {
  const p = pantallaDe(ruta);
  if (!p || !pantallaVisible(p, q)) return null;
  const m = q.empresa.modo;
  return { nombre: decir(m, p.nombre), para: decir(m, p.para), ruta: p.ruta, botones: botonesDe(p, q) };
}

/** Una dirección a la que sí se puede mandar a esta persona (del panel, y que su puesto abra). */
export function rutaPermitida(ruta: string, q: QuienMira): string | null {
  if (!/^\/(?!\/)[\w\-/?=&#.%]*$/.test(ruta)) return null;
  const p = pantallaDe(ruta);
  return p && pantallaVisible(p, q) ? ruta : null;
}
