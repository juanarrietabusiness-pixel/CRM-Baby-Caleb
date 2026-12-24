import { z } from "zod";
import { accion } from "./registro";
import type { Ctx } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import { exigirPeriodoAbierto } from "../nucleo/empresa";
import { hoyPanama, todos, uno } from "../nucleo/db";
import { ErrorUsuario } from "../nucleo/errores";
import { formatoDinero } from "../nucleo/dinero";
import { sentenciaBitacora } from "../nucleo/bitacora";
import { deB64 } from "../seguridad/cripto";
import { sinTildes } from "../bot/conocimiento";
import { asentarPendientes, candidatosDe, type Candidato } from "../contabilidad/motor";
import { leerArchivoBanco } from "../contabilidad/lector";
import { BANCO, exigirMovimiento, movimientoCompleto, type Movimiento } from "./contabilidad";
import { VALIDAN, saldoDe, validarCobro, type Factura, type Metodo } from "./facturacion";

/**
 * «Mi dinero»: cuánto hay en el banco, cuánto le deben y cuánto debe; y para
 * cada depósito, qué factura es, para cobrarla con un toque. Nada se cobra
 * solo: el sistema sugiere y una persona de Caja o Gerencia lo confirma.
 */

export interface FacturaSugerida {
  id: string;
  numero: string;
  contacto_id: string;
  cliente: string;
  fecha: string;
  vence: string;
  total: number;
  saldo: number;
  saldo_texto: string;
}
export interface Sugerencia {
  /** Una, o varias del mismo cliente que suman el depósito. */
  facturas: FacturaSugerida[];
  cliente: string;
  contacto_id: string;
  puntos: number;
  confianza: "alta" | "media" | "baja";
  porque: string[];
}

type Abierta = Factura & { cliente: string };
interface Contexto {
  abiertas: Abierta[];
  propuestos: { factura_id: string; monto: number; referencia: string }[];
  /** Quién pagó antes con esa misma descripción. */
  antes: Map<string, string>;
}

const SIN_VALOR = new Set(["de", "del", "la", "las", "los", "el", "y", "e", "sa", "inc", "corp", "srl", "cia", "s", "a", "the", "banco", "panama", "transferencia", "yappy", "ach", "deposito", "pago"]);
const palabras = (s: string) => sinTildes(s).toLowerCase().split(/[^a-z0-9]+/).filter((p) => p.length >= 2 && !SIN_VALOR.has(p));
/** La descripción sin números ni palabras del banco: lo que queda suele ser el nombre de quien paga. */
const quienPaga = (s: string) => palabras(s).filter((p) => !/\d/.test(p)).sort().join(" ");

async function contexto(db: D1Database): Promise<Contexto> {
  const [abiertas, propuestos, antes] = await Promise.all([
    todos<Abierta>(
      db,
      `SELECT f.*, c.nombre AS cliente FROM facturas f JOIN contactos c ON c.id = f.contacto_id
        WHERE f.estado = 'publicada' AND f.tipo = 'factura' AND f.total - f.pagado - f.acreditado > 0 ORDER BY f.vence, f.numero LIMIT 1000`,
    ),
    todos<{ factura_id: string; monto: number; referencia: string }>(db, "SELECT factura_id, monto, referencia FROM cobros WHERE estado = 'propuesto'"),
    todos<{ descripcion: string; contacto_id: string }>(
      db,
      `SELECT b.descripcion, k.contacto_id FROM banco_movimientos b JOIN asiento_lineas l ON l.id = b.linea_id JOIN asientos a ON a.id = l.asiento_id
         JOIN cobros k ON a.origen_tipo = 'cobro' AND k.id = a.origen_id
        WHERE b.estado = 'conciliado' AND b.monto > 0 ORDER BY b.fecha LIMIT 1000`,
    ),
  ]);
  return { abiertas, propuestos, antes: new Map(antes.map((x) => [quienPaga(x.descripcion), x.contacto_id] as const).filter(([q]) => q.length >= 4)) };
}

const vistaFactura = (f: Abierta): FacturaSugerida => ({ id: f.id, numero: f.numero ?? "", contacto_id: f.contacto_id, cliente: f.cliente, fecha: f.fecha, vence: f.vence, total: f.total, saldo: saldoDe(f), saldo_texto: formatoDinero(saldoDe(f)) });

/** Qué factura puede ser un depósito: el monto manda; el nombre, el número y las fechas desempatan. */
export function sugerir(m: Pick<Movimiento, "fecha" | "descripcion" | "referencia" | "monto">, x: Contexto): Sugerencia[] {
  const texto = `${m.descripcion} ${m.referencia}`;
  const pal = new Set(palabras(texto));
  const plano = sinTildes(texto).toLowerCase().replace(/[^a-z0-9]/g, "");
  const conocido = x.antes.get(quienPaga(m.descripcion));
  const nombre = (cliente: string): number => {
    const ps = palabras(cliente);
    return ps.length ? ps.filter((p) => pal.has(p)).length / ps.length : 0;
  };
  const delCliente = (f: Abierta, porque: string[]): number => {
    if (conocido === f.contacto_id) {
      porque.push("ya pagó así antes");
      return 40;
    }
    const n = nombre(f.cliente);
    if (n >= 0.99) porque.push("el nombre coincide");
    else if (n >= 0.5) porque.push("el nombre se parece");
    return n >= 0.99 ? 40 : n >= 0.5 ? 25 : 0;
  };
  const out: Sugerencia[] = [];
  for (const f of x.abiertas) {
    const saldo = saldoDe(f);
    if (m.monto > saldo) continue;
    const porque: string[] = [];
    let p = 0;
    if (m.monto === saldo) {
      p += 50;
      porque.push("el monto es exacto");
    }
    const num = (f.numero ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (num && plano.includes(num)) {
      p += 50;
      porque.push(`trae el número ${f.numero}`);
    }
    if (x.propuestos.some((k) => k.factura_id === f.id && k.monto === m.monto)) {
      p += 40;
      porque.push("el cliente avisó este pago");
    }
    p += delCliente(f, porque);
    if (f.fecha > m.fecha) p -= 30; // el dinero llegó antes que la factura
    if (p >= 25) out.push({ facturas: [vistaFactura(f)], cliente: f.cliente, contacto_id: f.contacto_id, puntos: p, confianza: "baja", porque });
  }
  // Un depósito que paga varias: todo lo que debe ese cliente, o sus más viejas hasta sumar justo.
  const porCliente = new Map<string, Abierta[]>();
  for (const f of x.abiertas) porCliente.set(f.contacto_id, [...(porCliente.get(f.contacto_id) ?? []), f]);
  for (const fs of porCliente.values()) {
    let suma = 0;
    const juntas: Abierta[] = [];
    for (const f of fs) {
      suma += saldoDe(f);
      juntas.push(f);
      if (suma >= m.monto) break;
    }
    if (juntas.length < 2 || suma !== m.monto) continue;
    const porque = [`suma justo ${juntas.length} facturas`];
    const p = 45 + delCliente(juntas[0]!, porque);
    out.push({ facturas: juntas.map(vistaFactura), cliente: fs[0]!.cliente, contacto_id: fs[0]!.contacto_id, puntos: p, confianza: "baja", porque });
  }
  out.sort((a, b) => b.puntos - a.puntos || a.facturas[0]!.vence.localeCompare(b.facturas[0]!.vence));
  const [a, b] = out;
  if (a) {
    // Seguro solo si coinciden dos cosas y nadie más se le acerca (dos facturas iguales del mismo cliente: la más vieja).
    const rival = out.slice(1).find((s) => s.contacto_id !== a.contacto_id);
    if (a.puntos >= 85 && a.puntos - (rival?.puntos ?? 0) >= 20) a.confianza = "alta";
    else if (a.puntos >= 45 && (!b || a.puntos > b.puntos || a.contacto_id === b.contacto_id)) a.confianza = "media";
  }
  return out.slice(0, 5);
}

export interface MovimientoSugerido extends Movimiento {
  monto_texto: string;
  sugerencias: Sugerencia[];
  /** Ya está en los libros (un cobro o un gasto registrado): solo falta unirlos. */
  en_libros: Candidato[];
  /** Una salida que coincide con un gasto que estaba por pagar. */
  gastos: { id: string; numero: string; descripcion: string; proveedor: string | null; total: number }[];
}

async function conSugerencias(ctx: Ctx, ms: Movimiento[]): Promise<MovimientoSugerido[]> {
  if (!ms.length) return [];
  const [x, porPagar] = await Promise.all([
    contexto(ctx.db),
    todos<{ id: string; numero: string; descripcion: string; proveedor: string | null; total: number }>(ctx.db, "SELECT g.id, g.numero, g.descripcion, p.nombre AS proveedor, g.total FROM gastos g LEFT JOIN contactos p ON p.id = g.proveedor_id WHERE g.estado = 'por_pagar' ORDER BY g.fecha LIMIT 500"),
  ]);
  return Promise.all(
    ms.map(async (m) => ({
      ...m,
      monto_texto: formatoDinero(m.monto),
      sugerencias: m.monto > 0 ? sugerir(m, x) : [],
      en_libros: (await candidatosDe(ctx.db, m)).slice(0, 5),
      gastos: m.monto < 0 ? porPagar.filter((g) => g.total === -m.monto).slice(0, 5) : [],
    })),
  );
}

/** Une el movimiento con las partidas del banco de esos documentos (una o varias que sumen justo). */
async function unir(ctx: Ctx, m: Movimiento, tipo: "cobro" | "gasto", ids: string[]): Promise<void> {
  await asentarPendientes(ctx);
  const lineas = await todos<{ id: string }>(
    ctx.db,
    `SELECT l.id FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
      WHERE a.origen_tipo = ? AND a.origen_id IN (${ids.map(() => "?").join(",")}) AND a.evento = ? AND a.tipo = 'asiento' AND a.revertido = 0 AND l.cuenta = '1102'`,
    tipo,
    ...ids,
    tipo === "cobro" ? "cobro" : "pago",
  );
  if (lineas.length !== ids.length) throw new ErrorUsuario("Quedó registrado, pero no se pudo unir con el movimiento del banco. Únalo en Contabilidad › Banco.", "conflicto");
  await ctx.db.batch([
    ...(lineas.length > 1 ? lineas.map((l) => ctx.db.prepare("INSERT INTO banco_lineas (movimiento_id, linea_id) VALUES (?, ?)").bind(m.id, l.id)) : []),
    ctx.db.prepare("UPDATE banco_movimientos SET estado = 'conciliado', linea_id = ?, conciliado_por = ?, quien = ?, conciliado_en = ? WHERE id = ? AND estado = 'pendiente'").bind(lineas[0]!.id, ctx.usuario.id, ctx.usuario.nombre, ctx.ahora, m.id),
    sentenciaBitacora(ctx, { entidad: "banco", entidadId: m.id, accion: "conciliado", despues: { [tipo]: ids } }),
  ]);
}

const metodoDe = (t: string): Metodo => (/yappy/i.test(t) ? "yappy" : /\bach\b/i.test(t) ? "ach" : /cheque/i.test(t) ? "cheque" : "transferencia");

async function pendiente(ctx: Ctx, emp: Empresa, mid: string, entra: boolean): Promise<Movimiento> {
  const m = await exigirMovimiento(ctx.db, mid);
  if (m.estado !== "pendiente") throw new ErrorUsuario("Ese movimiento ya no está pendiente.", "conflicto");
  if (m.monto > 0 !== entra) throw new ErrorUsuario(entra ? "Ese movimiento es una salida: no es el pago de un cliente." : "Ese movimiento es una entrada: no es un gasto.");
  exigirPeriodoAbierto(emp, m.fecha);
  return m;
}

export const accionesDinero = [
  accion({
    id: "dinero.resumen",
    modulo: "contabilidad",
    titulo: "Mi dinero",
    descripcion: "De un vistazo: cuánto hay en el banco y en caja según los libros, cuánto le deben (y cuánto está vencido), cuánto debe el negocio, y cuántos movimientos del banco faltan por identificar.",
    roles: BANCO,
    escribe: false,
    entrada: z.object({}),
    ejecutar: async (ctx) => {
      const hoy = hoyPanama(ctx.ahora);
      const r = await ctx.db.batch<Record<string, number | string | null>>([
        ctx.db.prepare("SELECT COALESCE(SUM(CASE WHEN cuenta = '1102' THEN debe - haber END), 0) AS banco, COALESCE(SUM(CASE WHEN cuenta = '1101' THEN debe - haber END), 0) AS caja FROM asiento_lineas WHERE cuenta IN ('1101', '1102') AND fecha <= ?").bind(hoy),
        ctx.db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(total - pagado - acreditado), 0) AS s, COALESCE(SUM(CASE WHEN vence < ? THEN total - pagado - acreditado END), 0) AS v FROM facturas WHERE estado = 'publicada' AND tipo = 'factura' AND total - pagado - acreditado > 0").bind(hoy),
        ctx.db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS s FROM gastos WHERE estado = 'por_pagar'"),
        ctx.db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(monto > 0), 0) AS entran, (SELECT MAX(fecha) FROM banco_movimientos) AS hasta, (SELECT MAX(creada_en) FROM banco_importaciones) AS cargado FROM banco_movimientos WHERE estado = 'pendiente'"),
      ]);
      const [b, d, g, m] = r.map((x) => x.results[0]!);
      const n = (v: unknown) => Number(v ?? 0);
      return {
        banco: n(b!.banco), banco_texto: formatoDinero(n(b!.banco)),
        caja: n(b!.caja), caja_texto: formatoDinero(n(b!.caja)),
        le_deben: { facturas: n(d!.n), monto: n(d!.s), monto_texto: formatoDinero(n(d!.s)), vencido: n(d!.v), vencido_texto: formatoDinero(n(d!.v)) },
        por_pagar: { gastos: n(g!.n), monto: n(g!.s), monto_texto: formatoDinero(n(g!.s)) },
        por_identificar: { total: n(m!.n), entradas: n(m!.entran), salidas: n(m!.n) - n(m!.entran) },
        /** El último movimiento que se cargó del banco. */
        banco_hasta: (m!.hasta as string | null) ?? null,
        cargado_en: (m!.cargado as number | null) ?? null,
      };
    },
  }),
  accion({
    id: "banco.leer_archivo",
    modulo: "contabilidad",
    titulo: "Leer un archivo o una foto del banco",
    descripcion:
      "Lee los movimientos de un Excel (.xlsx), CSV, PDF, foto, captura o texto de un aviso del banco y los devuelve SIN guardarlos. Los Excel y CSV se leen tal cual; lo demás lo lee la IA de la empresa. Revíselos con la persona y guárdelos con banco.importar (filas, y origen: ia si los leyó la IA). repetido: true = parece que ese movimiento ya está.",
    roles: BANCO,
    escribe: false,
    entrada: z
      .object({
        archivo_base64: z.string().min(8).max(11_500_000).optional().describe("El archivo en base64 (hasta 8 MB)."),
        texto: z.string().trim().min(8).max(100_000).optional().describe("O el texto pegado (una tabla o el aviso del banco)."),
      })
      .refine((x) => !!x.archivo_base64 !== !!x.texto, "Mande el archivo o el texto (uno de los dos)."),
    ejecutar: async (ctx, e, emp) => {
      let b: Uint8Array;
      try {
        b = e.texto ? new TextEncoder().encode(e.texto) : deB64(e.archivo_base64!.replace(/^data:[^,]+,/, ""));
      } catch {
        throw new ErrorUsuario("El archivo no llegó completo. Súbalo de nuevo.");
      }
      const l = await leerArchivoBanco(ctx, emp, b);
      if (!l.filas.length) throw new ErrorUsuario(l.errores[0] ?? "No encontré movimientos en ese archivo.");
      const fs = l.filas.map((f) => f.fecha).sort();
      const ya = await todos<{ fecha: string; monto: number }>(ctx.db, "SELECT fecha, monto FROM banco_movimientos WHERE fecha >= date(?, '-2 day') AND fecha <= date(?, '+2 day')", fs[0]!, fs[fs.length - 1]!);
      return {
        origen: l.origen,
        filas: l.filas.map((f) => {
          const i = ya.findIndex((o) => o.monto === f.monto && Math.abs(Date.parse(o.fecha) - Date.parse(f.fecha)) <= 2 * 86_400_000);
          if (i >= 0) ya.splice(i, 1);
          return { ...f, monto_texto: formatoDinero(f.monto), repetido: i >= 0 };
        }),
        avisos: l.errores.slice(0, 20),
      };
    },
  }),
  accion({
    id: "banco.sugerencias",
    modulo: "contabilidad",
    titulo: "Movimientos del banco por identificar, con sugerencia",
    descripcion:
      "Los movimientos del banco que faltan por identificar. A cada depósito le sugiere la factura (o varias del mismo cliente) por monto, nombre, número y pagos anteriores, con la confianza y el porqué; a cada salida, el gasto que estaba por pagar. en_libros = ya estaba registrado y solo falta unirlo (banco.conciliar). Se cobra con banco.cobrar.",
    roles: BANCO,
    escribe: false,
    entrada: z.object({ id: z.string().min(3).optional().describe("Solo este movimiento."), tipo: z.enum(["entradas", "salidas"]).optional(), limite: z.number().int().min(1).max(100).optional() }),
    ejecutar: async (ctx, e) => {
      const ms = e.id
        ? [await exigirMovimiento(ctx.db, e.id)]
        : await todos<Movimiento>(
            ctx.db,
            `SELECT * FROM banco_movimientos WHERE estado = 'pendiente' ${e.tipo ? `AND monto ${e.tipo === "entradas" ? ">" : "<"} 0` : ""} ORDER BY monto > 0 DESC, fecha DESC, id LIMIT ?`,
            e.limite ?? 30,
          );
      return { movimientos: await conSugerencias(ctx, ms) };
    },
  }),
  accion({
    id: "banco.cobrar",
    modulo: "contabilidad",
    titulo: "Cobrar una factura con un depósito del banco",
    descripcion:
      "Dice que un depósito del banco es el pago de una factura (o de varias del mismo cliente que suman justo ese monto): registra el cobro validado con la fecha del banco, baja el saldo y une el movimiento. Un depósito menor que la factura queda como pago parcial. Sensible: por MCP queda por confirmar.",
    roles: [...VALIDAN, "agente"],
    escribe: true,
    sensible: true,
    sinRepetir: 20,
    entrada: z.object({ id: z.string().min(3).describe("El movimiento (mov_…)."), facturas: z.array(z.string().min(3)).min(1).max(20) }),
    resumen: (e) => `Cobrar ${e.facturas.length === 1 ? "una factura" : `${e.facturas.length} facturas`} con el depósito ${e.id}`,
    resumenCon: async (ctx, e) => {
      const m = await exigirMovimiento(ctx.db, e.id);
      const fs = await todos<{ numero: string; cliente: string }>(ctx.db, `SELECT f.numero, c.nombre AS cliente FROM facturas f JOIN contactos c ON c.id = f.contacto_id WHERE f.id IN (${e.facturas.map(() => "?").join(",")}) ORDER BY f.numero`, ...e.facturas);
      return `Cobrar ${fs.map((f) => f.numero).join(", ")} de ${fs[0]?.cliente ?? "?"} con el depósito de ${formatoDinero(m.monto)} del ${m.fecha} («${m.descripcion.slice(0, 60)}»)`;
    },
    ejecutar: async (ctx, e, emp) => {
      const m = await pendiente(ctx, emp, e.id, true);
      const ids = [...new Set(e.facturas)];
      const fs = await todos<Abierta>(ctx.db, `SELECT f.*, c.nombre AS cliente FROM facturas f JOIN contactos c ON c.id = f.contacto_id WHERE f.id IN (${ids.map(() => "?").join(",")}) ORDER BY f.vence, f.numero`, ...ids);
      if (fs.length !== ids.length) throw new ErrorUsuario("No encontré una de esas facturas.", "no_encontrado");
      const mala = fs.find((f) => f.estado !== "publicada" || f.tipo !== "factura" || saldoDe(f) <= 0);
      if (mala) throw new ErrorUsuario(`La factura ${mala.numero ?? "(borrador)"} no se puede cobrar: ${mala.estado !== "publicada" ? "no está publicada" : "ya no debe nada"}.`, "conflicto");
      if (new Set(fs.map((f) => f.contacto_id)).size > 1) throw new ErrorUsuario("Esas facturas son de clientes distintos: un depósito se une a las de uno solo.");
      const debe = fs.reduce((s, f) => s + saldoDe(f), 0);
      if (m.monto > debe) throw new ErrorUsuario(`El depósito (${formatoDinero(m.monto)}) es mayor que lo que deben esas facturas (${formatoDinero(debe)}). Escoja también las otras que pagó.`);
      if (fs.length > 1 && m.monto !== debe) throw new ErrorUsuario(`Esas facturas suman ${formatoDinero(debe)} y el depósito es de ${formatoDinero(m.monto)}. Escoja las que sumen justo, o una sola para un pago parcial.`);

      const { hacer } = await import("./ejecutar");
      const cobros: { id: string; numero: string | null; factura: string; monto: number }[] = [];
      for (const [i, f] of fs.entries()) {
        const monto = fs.length > 1 ? saldoDe(f) : m.monto;
        // Si el cliente (o el bot) ya había avisado ese pago, se valida ese mismo: no se registra dos veces.
        const avisado = await uno<{ id: string }>(ctx.db, "SELECT id FROM cobros WHERE factura_id = ? AND monto = ? AND estado = 'propuesto' AND metodo <> 'efectivo' ORDER BY creado_en LIMIT 1", f.id, monto);
        let k = avisado;
        if (!k) {
          const metodo = metodoDe(m.descripcion);
          const base = m.referencia.trim();
          const usada = base ? await uno(ctx.db, "SELECT id FROM cobros WHERE metodo = ? AND referencia = ? AND estado IN ('propuesto', 'validado')", metodo, base) : null;
          const referencia = !base ? "" : usada || i > 0 ? `${base} / ${f.numero}`.slice(0, 80) : base;
          const r = await hacer<{ id: string; estado: string }>(ctx, "cobros.registrar", { factura_id: f.id, monto: (monto / 100).toFixed(2), metodo, fecha: m.fecha, ...(referencia ? { referencia } : {}) }, { confirmada: true });
          if (r.estado === "validado") {
            cobros.push({ id: r.id, numero: (r as { numero?: string }).numero ?? null, factura: f.numero ?? "", monto });
            continue;
          }
          k = r;
        }
        const v = await validarCobro(ctx, emp, k.id);
        cobros.push({ id: v.id, numero: v.numero, factura: f.numero ?? "", monto });
      }
      await unir(ctx, m, "cobro", cobros.map((k) => k.id));
      return { cliente: fs[0]!.cliente, contacto_id: fs[0]!.contacto_id, monto_texto: formatoDinero(m.monto), cobros, parcial: m.monto < debe, movimiento: await movimientoCompleto(ctx.db, await exigirMovimiento(ctx.db, m.id)) };
    },
  }),
  accion({
    id: "banco.pagar_gasto",
    modulo: "contabilidad",
    titulo: "Decir qué gasto por pagar es una salida del banco",
    descripcion: "Una salida del banco que es el pago de un gasto que estaba por pagar (del mismo monto): lo marca pagado con la fecha del banco y lo une.",
    roles: ["caja", "gerencia", "administrador", "agente"],
    escribe: true,
    sinRepetir: 20,
    aprobacion: "gastos",
    entrada: z.object({ id: z.string().min(3).describe("El movimiento (mov_…)."), gasto_id: z.string().min(3) }),
    resumen: (e) => `Marcar pagado el gasto ${e.gasto_id} con el movimiento ${e.id}`,
    ejecutar: async (ctx, e, emp) => {
      const m = await pendiente(ctx, emp, e.id, false);
      const g = await uno<{ id: string; numero: string; total: number; estado: string }>(ctx.db, "SELECT id, numero, total, estado FROM gastos WHERE id = ?", e.gasto_id);
      if (!g) throw new ErrorUsuario("No encontré ese gasto.", "no_encontrado");
      if (g.estado !== "por_pagar") throw new ErrorUsuario("Ese gasto ya no está por pagar.", "conflicto");
      if (g.total !== -m.monto) throw new ErrorUsuario(`El gasto es de ${formatoDinero(g.total)} y la salida de ${formatoDinero(-m.monto)}: no es el mismo monto.`);
      await ctx.db.batch([
        ctx.db.prepare("UPDATE gastos SET estado = 'pagado', pagado_en = ?, metodo = ?, actualizado_en = ? WHERE id = ? AND estado = 'por_pagar'").bind(m.fecha, metodoDe(m.descripcion), ctx.ahora, g.id),
        sentenciaBitacora(ctx, { entidad: "gasto", entidadId: g.id, accion: "pagado", despues: { fecha: m.fecha, movimiento: m.id } }),
      ]);
      await unir(ctx, m, "gasto", [g.id]);
      return { gasto: g.numero, movimiento: await movimientoCompleto(ctx.db, await exigirMovimiento(ctx.db, m.id)) };
    },
  }),
];

