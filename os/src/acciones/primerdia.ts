import { z } from "zod";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import { id, todos } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { correoValido, normalizarCelular } from "../nucleo/formatos";
import { formatoDinero } from "../nucleo/dinero";
import { IMPUESTOS, type Impuesto, dineroEntrada, sinItbms } from "../nucleo/lineas";
import { leerMonto } from "../contabilidad/extracto";
import { leerHoja } from "../nucleo/tabla";
import { tiposDelModo } from "../nucleo/giro";
import { deB64 } from "../seguridad/cripto";
import { ajustesFacturacion } from "./sistema";
import { type FichaPropuesta, fichasDe, leerWeb } from "../bot/aprender";
import { datoVivoEn } from "../bot/conocimiento";
import { type Rubro, RUBROS, preguntasDe } from "../bot/entrevista";

/** El primer día: traer los clientes y el catálogo que ya existen, y enseñarle al bot. */
const TRAEN = ["gerencia", "administrador", "agente"] as const;
const MAX_FILAS = 2000;

const normal = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z]/g, "");

const COLUMNAS = {
  clientes: {
    nombre: ["nombre", "cliente", "razonsocial", "nombrecompleto", "nombreyapellido", "contacto", "name"],
    apellido: ["apellido", "apellidos", "lastname"],
    celular: ["celular", "telefono", "whatsapp", "movil", "tel", "cel", "numero", "phone"],
    correo: ["correo", "email", "mail", "correoelectronico"],
    ruc: ["ruc", "cedula", "identificacion", "ruccedula", "cedularuc"],
    dv: ["dv", "digitoverificador"],
    direccion: ["direccion", "ubicacion", "address"],
  },
  articulos: {
    nombre: ["nombre", "producto", "servicio", "articulo", "item", "descripcioncorta", "name"],
    precio: ["precio", "precioventa", "preciodeventa", "venta", "pvp", "valor", "price"],
    costo: ["costo", "preciocosto", "preciodecosto", "compra", "cost"],
    descripcion: ["descripcion", "detalle", "description"],
    categoria: ["categoria", "familia", "grupo", "linea", "category"],
    codigo: ["codigo", "sku", "referencia", "ref", "cod"],
    codigo_barras: ["codigodebarras", "codigobarras", "barras", "ean", "upc", "barcode"],
    impuesto: ["impuesto", "itbms", "tasa", "iva"],
  },
} as const;
type Que = keyof typeof COLUMNAS;

function mapear(cab: string[], que: Que): Record<string, number> {
  const ns = cab.map(normal);
  const usadas = new Set<number>();
  const m: Record<string, number> = {};
  // Primero los nombres exactos; después los que empiezan igual («Teléfono celular», «Precio ($)»).
  for (const exacto of [true, false]) {
    for (const [campo, nombres] of Object.entries(COLUMNAS[que])) {
      if (m[campo] !== undefined) continue;
      const i = ns.findIndex((c, k) => c && !usadas.has(k) && (nombres as readonly string[]).some((n) => (exacto ? c === n : n.length > 3 && c.startsWith(n))));
      if (i >= 0) { m[campo] = i; usadas.add(i); }
    }
  }
  return m;
}

/** Sin títulos: se adivina por lo que hay en cada columna. */
function adivinar(filas: string[][], que: Que): Record<string, number> {
  const ancho = Math.max(...filas.map((f) => f.length));
  const m: Record<string, number> = {};
  const casi = (i: number, ok: (x: string) => boolean) => {
    const v = filas.map((f) => f[i] ?? "").filter(Boolean);
    return v.length > 0 && v.filter(ok).length >= v.length * 0.6;
  };
  for (let i = 0; i < ancho; i++) {
    if (que === "clientes" && m.correo === undefined && casi(i, correoValido)) m.correo = i;
    else if (que === "clientes" && m.celular === undefined && casi(i, (x) => /^[+\d\s()-]+$/.test(x) && !!normalizarCelular(x))) m.celular = i;
    else if (que === "articulos" && m.precio === undefined && casi(i, (x) => /\d/.test(x) && leerMonto(x) !== null)) m.precio = i;
    else if (m.nombre === undefined && casi(i, (x) => /\p{L}{2}/u.test(x))) m.nombre = i;
  }
  return m;
}

function leerImpuesto(t: string, porDefecto: Impuesto): Impuesto {
  const s = t.trim().toLowerCase();
  if (!s) return porDefecto;
  const n = /(\d+(?:[.,]\d+)?)/.exec(s);
  // Excel guarda 7 % como 0.07.
  const pct = n ? Number(n[1]!.replace(",", ".")) * (Number(n[1]!.replace(",", ".")) < 1 && !s.includes("%") ? 100 : 1) : null;
  if (pct !== null) return pct === 0 ? "exento" : Math.round(pct) === 10 ? "itbms10" : Math.round(pct) === 15 ? "itbms15" : "itbms7";
  return /^(no|exento|exenta|sin|n)\b/.test(s) ? "exento" : porDefecto === "exento" ? "itbms7" : porDefecto;
}

const CLIENTE = z.object({
  nombre: z.string().trim().min(2).max(120),
  celular: z.string().trim().max(30).nullable().optional(),
  correo: z.string().trim().max(160).nullable().optional(),
  ruc: z.string().trim().max(30).nullable().optional(),
  dv: z.string().trim().max(4).nullable().optional(),
  direccion: z.string().trim().max(300).nullable().optional(),
});
const ARTICULO = z.object({
  nombre: z.string().trim().min(2).max(160),
  precio: dineroEntrada.describe("SIN ITBMS, en dólares."),
  costo: dineroEntrada.optional(),
  descripcion: z.string().trim().max(2000).optional(),
  categoria: z.string().trim().max(60).optional(),
  codigo: z.string().trim().max(40).nullable().optional(),
  codigo_barras: z.string().trim().max(40).nullable().optional(),
  impuesto: z.enum(IMPUESTOS).optional(),
  tipo: z.enum(["producto", "servicio"]).optional(),
});
type FilaCliente = z.infer<typeof CLIENTE>;
type FilaArticulo = z.infer<typeof ARTICULO>;

/** Lo que ya existe: por celular, correo, RUC o código; y por nombre cuando no hay más. */
async function clientesQueYaEstan(ctx: Ctx, fs: { nombre: string; celular?: string | null; correo?: string | null; ruc?: string | null }[]): Promise<Set<number>> {
  const r = await todos<{ i: number }>(
    ctx.db,
    `SELECT DISTINCT j.key AS i FROM json_each(?) j JOIN contactos c ON
       (json_extract(j.value, '$.celular') IS NOT NULL AND c.celular = json_extract(j.value, '$.celular'))
       OR (json_extract(j.value, '$.correo') IS NOT NULL AND c.correo = json_extract(j.value, '$.correo') COLLATE NOCASE)
       OR (json_extract(j.value, '$.ruc') IS NOT NULL AND c.ruc = json_extract(j.value, '$.ruc'))
       OR (json_extract(j.value, '$.celular') IS NULL AND json_extract(j.value, '$.correo') IS NULL AND json_extract(j.value, '$.ruc') IS NULL AND c.nombre = json_extract(j.value, '$.nombre') COLLATE NOCASE)`,
    JSON.stringify(fs.map((f) => ({ nombre: f.nombre, celular: f.celular || null, correo: f.correo || null, ruc: f.ruc || null }))),
  );
  return new Set(r.map((x) => Number(x.i)));
}
async function articulosQueYaEstan(ctx: Ctx, fs: { nombre: string; codigo?: string | null; codigo_barras?: string | null }[]): Promise<Set<number>> {
  const r = await todos<{ i: number }>(
    ctx.db,
    `SELECT DISTINCT j.key AS i FROM json_each(?) j JOIN articulos a ON
       a.nombre = json_extract(j.value, '$.nombre') COLLATE NOCASE
       OR (json_extract(j.value, '$.codigo') IS NOT NULL AND a.codigo = json_extract(j.value, '$.codigo'))
       OR (json_extract(j.value, '$.barras') IS NOT NULL AND a.codigo_barras = json_extract(j.value, '$.barras'))`,
    JSON.stringify(fs.map((f) => ({ nombre: f.nombre, codigo: f.codigo || null, barras: f.codigo_barras || null }))),
  );
  return new Set(r.map((x) => Number(x.i)));
}

/** Dentro de la misma lista, la segunda vez que sale el mismo no entra. */
function repetidosEntreSi(claves: (string | null | undefined)[][]): Set<number> {
  const vistas = new Set<string>(), r = new Set<number>();
  claves.forEach((cs, i) => {
    const ks = cs.map((c, k) => (c ? `${k}:${c.toLowerCase()}` : "")).filter(Boolean);
    if (ks.some((k) => vistas.has(k))) r.add(i);
    ks.forEach((k) => vistas.add(k));
  });
  return r;
}
const clavesCliente = (c: { nombre: string; celular?: string | null; correo?: string | null; ruc?: string | null }) => [c.celular, c.correo, c.ruc, c.celular || c.correo || c.ruc ? null : c.nombre];
const clavesArticulo = (a: { nombre: string; codigo?: string | null; codigo_barras?: string | null }) => [a.nombre, a.codigo, a.codigo_barras];

/** Guarda fichas en borrador en una sola tanda. */
async function guardarBorradores(ctx: Ctx, fs: FichaPropuesta[], de: string): Promise<{ id: string; titulo: string }[]> {
  const con = fs.map((f) => ({ ...f, id: id("fic") }));
  if (con.length) {
    await ctx.db.batch([
      ...con.flatMap((f) => [
        ctx.db.prepare("INSERT INTO fichas (id, tipo, titulo, contenido, palabras, estado, version, creado_por, actualizado_por, creado_en, actualizado_en) VALUES (?, ?, ?, ?, ?, 'borrador', 1, ?, ?, ?, ?)").bind(f.id, f.tipo, f.titulo, f.contenido, f.palabras, ctx.usuario.nombre, ctx.usuario.nombre, ctx.ahora, ctx.ahora),
        ctx.db.prepare("INSERT INTO fichas_versiones (id, ficha_id, version, titulo, contenido, estado, quien, creado_en) VALUES (?, ?, 1, ?, ?, 'borrador', ?, ?)").bind(id("fve"), f.id, f.titulo, f.contenido, ctx.usuario.nombre, ctx.ahora),
      ]),
      sentenciaBitacora(ctx, { entidad: "ficha", entidadId: null, accion: "borradores", despues: { de, fichas: con.map((f) => f.titulo) } }),
    ]);
  }
  return con.map((f) => ({ id: f.id, titulo: f.titulo }));
}

function leerClientes(filas: string[][], m: Record<string, number>) {
  const v = (f: string[], c: string) => (m[c] === undefined ? "" : (f[m[c]] ?? "").trim());
  return filas.map((f) => {
    const cel = v(f, "celular"), correo = v(f, "correo").toLowerCase();
    const celular = normalizarCelular(cel);
    const problemas = [cel && !celular ? `el celular «${cel}» no parece un número` : "", correo && !correoValido(correo) ? `el correo «${correo}» no parece válido` : ""].filter(Boolean);
    return {
      fila: { nombre: [v(f, "nombre"), v(f, "apellido")].filter(Boolean).join(" ").slice(0, 120), celular, correo: correoValido(correo) ? correo : null, ruc: v(f, "ruc").slice(0, 30) || null, dv: v(f, "dv").slice(0, 4) || null, direccion: v(f, "direccion").slice(0, 300) || null },
      problemas,
    };
  });
}

export const accionesPrimerDia = [
  accion({
    id: "importar.leer",
    modulo: "contactos",
    titulo: "Leer una lista de clientes o del catálogo",
    descripcion:
      "Lee un Excel (.xlsx), un CSV o una lista pegada y la devuelve ordenada SIN guardar nada: reconoce las columnas solas (nombre, celular, correo, RUC; o nombre, precio, costo, código, categoría, ITBMS), aunque no traiga títulos. repetido = ya existe. Revíselo con la persona y guarde con contactos_importar o articulos_importar.",
    roles: TRAEN,
    escribe: false,
    entrada: z
      .object({
        que: z.enum(["clientes", "articulos"]),
        archivo_base64: z.string().min(4).max(7_000_000).optional(),
        texto: z.string().trim().min(2).max(500_000).optional(),
        precio_con_itbms: z.boolean().optional().describe("true: los precios de la lista ya traen el ITBMS adentro; se separa."),
      })
      .refine((x) => !!x.archivo_base64 !== !!x.texto, "Mande el archivo o el texto (uno de los dos)."),
    ejecutar: async (ctx, e, emp) => {
      let b: Uint8Array;
      try {
        b = e.texto ? new TextEncoder().encode(e.texto) : deB64(e.archivo_base64!.replace(/^data:[^,]+,/, ""));
      } catch {
        throw new ErrorUsuario("El archivo no llegó completo. Súbalo de nuevo.");
      }
      const hoja = (await leerHoja(b)).filter((f) => f.some((x) => x.trim()));
      if (!hoja.length) throw new ErrorUsuario("Esa lista está vacía.");
      // La fila de títulos puede venir después del nombre del negocio o de una fecha.
      const cab = hoja.slice(0, 10).findIndex((f) => mapear(f, e.que).nombre !== undefined && (Object.keys(mapear(f, e.que)).length >= 2 || f.filter((x) => x.trim()).length === 1));
      const m = cab >= 0 ? mapear(hoja[cab]!, e.que) : adivinar(hoja, e.que);
      if (m.nombre === undefined) throw new ErrorUsuario("No encontré la columna del nombre. Ponga una fila de títulos, por ejemplo: Nombre, Celular, Correo.");
      const cuerpo = hoja.slice(cab + 1);
      if (cuerpo.length > MAX_FILAS) throw new ErrorUsuario(`Son ${cuerpo.length} filas; se pueden traer hasta ${MAX_FILAS} de una vez. Pártala en dos.`);
      const columnas = Object.fromEntries(Object.entries(m).map(([k, i]) => [k, cab >= 0 ? hoja[cab]![i]! : `columna ${i + 1}`]));

      if (e.que === "clientes") {
        const l = leerClientes(cuerpo, m);
        const [ya, dos] = [await clientesQueYaEstan(ctx, l.map((x) => x.fila)), repetidosEntreSi(l.map((x) => clavesCliente(x.fila)))];
        const filas = l.map((x, i) => ({ ...x.fila, repetido: ya.has(i) || dos.has(i), problema: x.fila.nombre.length < 2 ? "Le falta el nombre." : x.problemas.length ? `Entra sin ese dato: ${x.problemas.join("; ")}.` : null, entra: x.fila.nombre.length >= 2 && !ya.has(i) && !dos.has(i) }));
        return { que: e.que, columnas, total: filas.length, entran: filas.filter((x) => x.entra).length, filas };
      }
      const porDefecto = ajustesFacturacion(emp).impuesto;
      const v = (f: string[], c: string) => (m[c] === undefined ? "" : (f[m[c]] ?? "").trim());
      const l = cuerpo.map((f) => {
        const impuesto = leerImpuesto(v(f, "impuesto"), porDefecto);
        const p = leerMonto(v(f, "precio")), costo = leerMonto(v(f, "costo"));
        const precio = p !== null && p >= 0 ? (e.precio_con_itbms ? sinItbms(p, impuesto) : p) : null;
        return { nombre: v(f, "nombre").slice(0, 160), precio, costo: costo !== null && costo >= 0 ? costo : 0, descripcion: v(f, "descripcion").slice(0, 2000), categoria: v(f, "categoria").slice(0, 60), codigo: v(f, "codigo").slice(0, 40) || null, codigo_barras: v(f, "codigo_barras").slice(0, 40) || null, impuesto };
      });
      const [ya, dos] = [await articulosQueYaEstan(ctx, l), repetidosEntreSi(l.map(clavesArticulo))];
      const filas = l.map((x, i) => {
        const problema = x.nombre.length < 2 ? "Le falta el nombre." : x.precio === null ? "No se entiende el precio." : null;
        // El precio va en dólares, como lo pide articulos_importar.
        return { ...x, precio: x.precio === null ? null : (x.precio / 100).toFixed(2), costo: (x.costo / 100).toFixed(2), precio_texto: x.precio === null ? "—" : formatoDinero(x.precio), repetido: ya.has(i) || dos.has(i), problema, entra: !problema && !ya.has(i) && !dos.has(i) };
      });
      return { que: e.que, columnas, total: filas.length, entran: filas.filter((x) => x.entra).length, filas };
    },
  }),
  accion({
    id: "contactos.importar",
    modulo: "contactos",
    titulo: "Traer una lista de clientes",
    descripcion: "Guarda de una vez los clientes que devolvió importar_leer (o una lista propia). Los que ya existen por celular, correo o RUC no se tocan ni se repiten.",
    roles: TRAEN,
    escribe: true,
    sinRepetir: 30,
    entrada: z.object({ filas: z.array(CLIENTE).min(1).max(MAX_FILAS) }),
    ejecutar: async (ctx, e) => {
      const fs = e.filas.map((f: FilaCliente) => ({ ...f, celular: normalizarCelular(f.celular), correo: f.correo && correoValido(f.correo) ? f.correo.toLowerCase() : null, ruc: f.ruc || null }));
      const [ya, dos] = [await clientesQueYaEstan(ctx, fs), repetidosEntreSi(fs.map(clavesCliente))];
      const nuevas = fs.filter((_, i) => !ya.has(i) && !dos.has(i)).map((f) => ({ ...f, id: id("con") }));
      if (nuevas.length) {
        await ctx.db.batch([
          ctx.db
            .prepare(
              `INSERT INTO contactos (id, tipo, nombre, nombre_confirmado, celular, correo, ruc, dv, tipo_receptor, direccion, es_cliente, origen, creado_por, creado_en, actualizado_en)
               SELECT json_extract(value, '$.id'), 'persona', json_extract(value, '$.nombre'), 1, json_extract(value, '$.celular'), json_extract(value, '$.correo'), json_extract(value, '$.ruc'), json_extract(value, '$.dv'),
                      CASE WHEN json_extract(value, '$.ruc') IS NULL THEN 'consumidor_final' ELSE 'contribuyente' END, json_extract(value, '$.direccion'), 1, 'lista', ?, ?, ? FROM json_each(?)`,
            )
            .bind(ctx.usuario.id, ctx.ahora, ctx.ahora, JSON.stringify(nuevas)),
          sentenciaBitacora(ctx, { entidad: "contacto", entidadId: null, accion: "importados", despues: { cuantos: nuevas.length } }),
        ]);
      }
      return { nuevos: nuevas.length, ya_estaban: fs.length - nuevas.length };
    },
  }),
  accion({
    id: "articulos.importar",
    modulo: "articulos",
    titulo: "Traer una lista de productos o servicios",
    descripcion: "Guarda de una vez el catálogo que devolvió importar_leer (o una lista propia). Precios en dólares SIN ITBMS. Lo que ya existe por nombre o código no se toca: para cambiar precios use articulos_precios_en_bloque.",
    roles: TRAEN,
    escribe: true,
    sinRepetir: 30,
    entrada: z.object({ filas: z.array(ARTICULO).min(1).max(MAX_FILAS), tipo: z.enum(["producto", "servicio"]).optional().describe("Lo que son, si la fila no lo dice.") }),
    ejecutar: async (ctx, e, emp: Empresa) => {
      const permitidos = tiposDelModo(emp.modo);
      const tipo = e.tipo ?? (emp.modo === "servicios" ? "servicio" : "producto");
      const { impuesto } = ajustesFacturacion(emp);
      const fs = e.filas.map((f: FilaArticulo) => ({ ...f, tipo: f.tipo ?? tipo, codigo: f.codigo || null, codigo_barras: f.codigo_barras || null }));
      const malo = fs.find((f) => !permitidos.includes(f.tipo));
      if (malo) throw new ErrorUsuario(`Su negocio está puesto para vender solo ${emp.modo}: no se pueden traer ${malo.tipo}s. Se cambia en Ajustes.`, "invalido");
      const [ya, dos] = [await articulosQueYaEstan(ctx, fs), repetidosEntreSi(fs.map(clavesArticulo))];
      const nuevas = fs.filter((_, i) => !ya.has(i) && !dos.has(i)).map((f) => ({ ...f, id: id("art"), impuesto: f.impuesto ?? impuesto, costo: f.costo ?? 0, descripcion: f.descripcion ?? "", categoria: f.categoria ?? "", lleva: f.tipo === "producto" ? 1 : 0, unidad: f.tipo === "servicio" ? "servicio" : "unidad" }));
      // Los que no traen código toman el suyo de la serie, en orden, dentro de la misma tanda.
      let k = 0;
      const lista = nuevas.map((f) => ({ ...f, k: f.codigo ? null : k++ }));
      if (lista.length) {
        await ctx.db.batch([
          ctx.db
            .prepare(
              `INSERT INTO articulos (id, codigo, nombre, tipo, descripcion, precio, costo, impuesto, lleva_inventario, unidad, codigo_barras, categoria, creado_en, actualizado_en)
               SELECT json_extract(value, '$.id'),
                      COALESCE(json_extract(value, '$.codigo'), (SELECT prefijo || printf('%0' || relleno || 'd', siguiente + json_extract(value, '$.k')) FROM secuencias WHERE serie = 'articulo')),
                      json_extract(value, '$.nombre'), json_extract(value, '$.tipo'), json_extract(value, '$.descripcion'), json_extract(value, '$.precio'), json_extract(value, '$.costo'), json_extract(value, '$.impuesto'),
                      json_extract(value, '$.lleva'), json_extract(value, '$.unidad'), json_extract(value, '$.codigo_barras'), json_extract(value, '$.categoria'), ?, ? FROM json_each(?)`,
            )
            .bind(ctx.ahora, ctx.ahora, JSON.stringify(lista)),
          ctx.db.prepare("UPDATE secuencias SET siguiente = siguiente + ? WHERE serie = 'articulo'").bind(k),
          sentenciaBitacora(ctx, { entidad: "articulo", entidadId: null, accion: "importados", despues: { cuantos: lista.length } }),
        ]);
      }
      return { nuevos: lista.length, ya_estaban: fs.length - lista.length };
    },
  }),
  accion({
    id: "conocimiento.entrevista",
    modulo: "conocimiento",
    titulo: "Enseñarle al bot con una entrevista",
    descripcion:
      "Sin respuestas, devuelve las preguntas de la entrevista según el rubro (tienda, comida, citas, taller, profesional, otro): hágaselas a la persona de a una. Con respuestas (el id de la pregunta y lo que dijo, tal cual), hace una ficha en borrador por cada una; una persona las revisa y las publica. Sin precios: esos salen del catálogo.",
    roles: TRAEN,
    escribe: true,
    entrada: z.object({
      rubro: z.enum(RUBROS.map((r) => r[0]) as [Rubro, ...Rubro[]]),
      respuestas: z.array(z.object({ id: z.string(), texto: z.string().trim().max(6000) })).max(12).optional(),
    }),
    ejecutar: async (ctx, e) => {
      const ps = preguntasDe(e.rubro);
      if (!e.respuestas) return { rubro: e.rubro, preguntas: ps.map((p) => ({ id: p.id, pregunta: p.pregunta, ejemplo: p.ejemplo })) };
      const fichas: FichaPropuesta[] = [];
      const campos: Record<string, string> = {};
      for (const r of e.respuestas) {
        const p = ps.find((x) => x.id === r.id);
        if (!p || !r.texto) continue;
        const m = datoVivoEn(r.texto) ?? (r.texto.length < 10 ? "Cuéntelo con una frase completa." : null);
        if (m) campos[p.id] = m;
        else fichas.push({ tipo: p.tipo, titulo: p.titulo, contenido: r.texto, palabras: p.palabras });
      }
      if (Object.keys(campos).length) return { hechas: [], corregir: campos };
      if (!fichas.length) throw new ErrorUsuario("Conteste al menos una pregunta.", "invalido");
      return { hechas: await guardarBorradores(ctx, fichas, "entrevista"), corregir: {} };
    },
  }),
  accion({
    id: "conocimiento.leer_material",
    modulo: "conocimiento",
    titulo: "Enseñarle al bot con su página, un PDF o un texto",
    descripcion: "Lee la página web del negocio, un PDF o un texto pegado y arma fichas en BORRADOR con lo que dice (sin precios). Usa la llave de la IA de la empresa. Una persona las revisa y las publica.",
    roles: TRAEN,
    escribe: true,
    sinRepetir: 20,
    entrada: z
      .object({ web: z.string().trim().min(4).max(500).optional(), pdf_base64: z.string().min(8).max(11_000_000).optional(), texto: z.string().trim().min(40, "Pegue al menos un párrafo.").max(100_000).optional() })
      .refine((x) => [x.web, x.pdf_base64, x.texto].filter(Boolean).length === 1, "Mande una sola cosa: la página, el PDF o el texto."),
    ejecutar: async (ctx, e, emp) => {
      let m: { texto?: string; pdf?: Uint8Array };
      if (e.pdf_base64) {
        try {
          m = { pdf: deB64(e.pdf_base64.replace(/^data:[^,]+,/, "")) };
        } catch {
          throw new ErrorUsuario("El PDF no llegó completo. Súbalo de nuevo.");
        }
        if (!(m.pdf![0] === 0x25 && m.pdf![1] === 0x50)) throw new ErrorUsuario("Ese archivo no es un PDF.", "invalido");
      } else m = { texto: e.web ? await leerWeb(e.web) : e.texto! };
      if (m.texto !== undefined && m.texto.length < 40) throw new ErrorUsuario("Esa página casi no trae texto (se arma sola en el navegador). Copie lo que dice y péguelo.", "invalido");
      const fichas = await fichasDe(ctx, emp, m);
      if (!fichas.length) throw new ErrorUsuario("No salió ninguna ficha de ahí: no encontré información del negocio.", "invalido");
      return { hechas: await guardarBorradores(ctx, fichas, e.web ? "página web" : e.pdf_base64 ? "PDF" : "texto") };
    },
  }),
];
