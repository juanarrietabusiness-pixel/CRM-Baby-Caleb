import { z } from "zod";
import { accion } from "./registro";
import { TODOS, PERSONAS } from "../nucleo/roles";
import { moduloEncendido, type Empresa } from "../nucleo/empresa";
import type { Ctx } from "../nucleo/contexto";
import { conversar, tieneCerebro, type Enlace } from "../agente/motor";
import { buscarEnGuia } from "../ui/guia";
import { explicarPantalla, todoElMapa } from "../ui/mapa";
import { formatoDinero as dinero } from "../nucleo/dinero";
import { decir } from "../nucleo/giro";

/** El ayudante: el que conoce cada pantalla y cada botón, y el buscador de todo. */

export interface GrupoEncontrado {
  tipo: "contactos" | "articulos" | "facturas" | "ventas" | "chats" | "gastos";
  nombre: string;
  filas: { titulo: string; detalle: string; ruta: string }[];
}

type Lista = { filas: Record<string, string | number | null>[] };

/** Cada búsqueda va por su propia acción: así cada quien encuentra solo lo que su puesto ve. */
async function buscarTodo(ctx: Ctx, emp: Empresa, texto: string, cuantos: number): Promise<GrupoEncontrado[]> {
  const { ejecutarAccion } = await import("./ejecutar");
  const s = (v: string | number | null | undefined) => String(v ?? "");
  const pedir = async (modulo: string, id: string, args: Record<string, unknown>): Promise<Lista["filas"]> => {
    if (!moduloEncendido(emp, modulo)) return [];
    const r = await ejecutarAccion(ctx, id, args);
    return r.ok && "datos" in r ? ((r.datos as Lista).filas ?? []).slice(0, cuantos) : [];
  };
  const [contactos, articulos, facturas, ventas, chats, gastos] = await Promise.all([
    pedir("contactos", "contactos.buscar", { texto, por_pagina: cuantos }),
    pedir("articulos", "articulos.buscar", { texto, por_pagina: cuantos }),
    pedir("facturacion", "facturas.buscar", { texto }),
    pedir("ventas", "ventas.buscar", { texto }),
    pedir("crm", "conversaciones.buscar", { texto, vista: "todas" }),
    pedir("gastos", "gastos.buscar", { texto }),
  ]);
  const grupos: GrupoEncontrado[] = [
    { tipo: "contactos", nombre: "Contactos", filas: contactos.map((f) => ({ titulo: s(f.nombre), detalle: [f.celular, f.es_cliente ? "cliente" : ""].filter(Boolean).join(" · "), ruta: `/contactos/${f.id}` })) },
    { tipo: "facturas", nombre: "Facturas", filas: facturas.map((f) => ({ titulo: `${f.numero ? s(f.numero) : "Borrador"} · ${s(f.cliente)}`, detalle: dinero(Number(f.total ?? 0)), ruta: `/facturas/${f.id}` })) },
    { tipo: "ventas", nombre: "Cotizaciones y ventas", filas: ventas.map((f) => ({ titulo: `${s(f.numero)} · ${s(f.cliente)}`, detalle: dinero(Number(f.total ?? 0)), ruta: `/ventas/${f.id}` })) },
    { tipo: "chats", nombre: "Chats", filas: chats.map((f) => ({ titulo: s(f.contacto || f.nombre), detalle: s(f.ultimo_texto).slice(0, 60), ruta: `/conversaciones/${f.id}` })) },
    { tipo: "articulos", nombre: decir(emp.modo, "Productos y servicios"), filas: articulos.map((f) => ({ titulo: s(f.nombre), detalle: `${s(f.codigo)} · ${dinero(Number(f.precio ?? 0))}`, ruta: `/articulos/${f.id}` })) },
    { tipo: "gastos", nombre: "Gastos", filas: gastos.map((f) => ({ titulo: s(f.descripcion || f.numero), detalle: `${f.proveedor ? `${s(f.proveedor)} · ` : ""}${dinero(Number(f.total ?? 0))}`, ruta: `/gastos/${f.id}` })) },
  ];
  return grupos.filter((g) => g.filas.length);
}

export const accionesAyudante = [
  accion({
    id: "buscar.todo",
    modulo: "inicio",
    titulo: "Buscar en todo",
    descripcion: "Busca un texto a la vez en contactos, facturas, cotizaciones y ventas, chats, lo que se vende y gastos. Solo devuelve lo que su puesto puede ver, con la ruta de cada ficha.",
    roles: TODOS,
    escribe: false,
    entrada: z.object({ texto: z.string().trim().min(2).max(100), por_grupo: z.coerce.number().int().min(1).max(20).optional() }),
    ejecutar: async (ctx, e, emp) => buscarTodo(ctx, emp, e.texto, e.por_grupo ?? 5),
  }),
  accion({
    id: "guia.buscar",
    modulo: "inicio",
    titulo: "Buscar en la Guía",
    descripcion: "Busca una tarea con sus propias palabras («¿cómo creo un cliente?») y dice dónde se hace en el sistema y con qué herramienta. Conoce todas las pantallas y botones que su puesto puede usar.",
    roles: TODOS,
    escribe: false,
    entrada: z.object({ texto: z.string().trim().max(200).optional() }),
    ejecutar: async (ctx, e, emp) => buscarEnGuia(e.texto ?? "", { rol: ctx.usuario.rol, empresa: emp, plataforma: ctx.empresa.plataforma }),
  }),
  accion({
    id: "guia.pantalla",
    modulo: "inicio",
    titulo: "Explicar una pantalla",
    descripcion: "Para qué sirve una pantalla del panel y qué hace cada uno de sus botones. Se le da su dirección, por ejemplo /facturas/nueva. Sin dirección, devuelve todas las que su puesto puede abrir.",
    roles: TODOS,
    escribe: false,
    entrada: z.object({ ruta: z.string().trim().max(200).optional() }),
    ejecutar: async (ctx, e, emp) => {
      const q = { rol: ctx.usuario.rol, empresa: emp, plataforma: ctx.empresa.plataforma };
      if (!e.ruta) return { pantallas: todoElMapa(q) };
      return explicarPantalla(e.ruta, q) ?? { nombre: null, para: "Esa pantalla no existe o su puesto no la abre.", ruta: e.ruta, botones: [] };
    },
  }),
  accion({
    id: "ayudante.preguntar",
    modulo: "inicio",
    titulo: "Preguntarle al ayudante",
    descripcion: "Le contesta cómo se hace algo y lo lleva a la pantalla, o lo hace por usted con los permisos de su puesto. Lo sensible queda por confirmar. Por MCP, use guia.buscar y las herramientas directamente.",
    roles: PERSONAS,
    escribe: true,
    soloPanel: true,
    entrada: z.object({ texto: z.string().trim().min(1).max(2000), ruta: z.string().trim().max(300).optional(), hilo_id: z.string().optional() }),
    ejecutar: async (ctx, e, emp): Promise<{ texto: string; enlaces: (Enlace & { como?: string })[]; hilo_id: string | null; por_confirmar: number }> => {
      if (tieneCerebro(emp)) {
        const r = await conversar(ctx, emp, { texto: e.texto, canal: "panel", ...(e.ruta ? { pantalla: e.ruta } : {}), ...(e.hilo_id ? { hilo_id: e.hilo_id } : {}) });
        return { texto: r.texto, enlaces: r.enlaces, hilo_id: r.hilo_id, por_confirmar: r.por_confirmar.length };
      }
      const g = buscarEnGuia(e.texto, { rol: ctx.usuario.rol, empresa: emp, plataforma: ctx.empresa.plataforma }).resultados.slice(0, 3);
      return {
        texto: g.length ? "Se hace así:" : "No encontré eso. Pruebe con otras palabras, por ejemplo «cobrar una factura».",
        enlaces: g.map((x) => ({ ruta: x.ruta, texto: x.titulo, como: x.como })),
        hilo_id: null,
        por_confirmar: 0,
      };
    },
  }),
];
