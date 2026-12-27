import { ANCHO, ALTO, Pdf, colorPdf, imagenPdf, renglones, type ImagenPdf } from "../nucleo/pdf";
import { formatoDinero } from "../nucleo/dinero";
import { uno } from "../nucleo/db";
import type { Empresa } from "../nucleo/empresa";
import type { FacturaCompleta } from "../acciones/facturacion";
import type { VentaCompleta } from "../acciones/ventas";
import { ajustesFacturacion } from "../acciones/sistema";
import type { LineaVista } from "./documentos";

/** La factura y la cotización en PDF: lo mismo que se ve en pantalla (ui/impreso.ts), para guardar o mandar. */
interface Doc {
  titulo: string;
  numero: string;
  fechas: string[];
  sello?: string;
  cliente: string[];
  lineas: LineaVista[];
  totales: [string, string, boolean?][];
  nota?: string | null;
  pago?: string;
  fiscal?: string;
  pie?: string;
}

const M = 48; // margen
const GRIS = [0.42, 0.46, 0.54] as const;

async function logoDe(e: Empresa, db: D1Database, r2: R2Bucket): Promise<ImagenPdf | null> {
  if (!e.logo_archivo) return null;
  const a = await uno<{ clave_r2: string; tipo_mime: string }>(db, "SELECT clave_r2, tipo_mime FROM archivos WHERE id = ?", e.logo_archivo);
  const o = a && ["image/png", "image/jpeg"].includes(a.tipo_mime) ? await r2.get(a.clave_r2) : null;
  return o ? imagenPdf(new Uint8Array(await o.arrayBuffer()), a!.tipo_mime).catch(() => null) : null;
}

function dibujar(e: Empresa, d: Doc, logo: ImagenPdf | null): Uint8Array {
  const p = new Pdf(logo, `${d.titulo} ${d.numero}`);
  const color = colorPdf(e.color_acento);
  const der = ANCHO - M;
  const tope = ALTO - 60;
  let y = M;
  const cabe = (alto: number, encabezado?: () => void) => {
    if (y + alto <= tope) return;
    p.nuevaPagina();
    y = M + 10;
    encabezado?.();
  };
  const alto = p.logo(M, y, 150, 54);
  if (alto) y += alto + 16;
  const nombre = renglones(e.nombre || "Su empresa", 290, 16, true);
  nombre.forEach((r, i) => p.texto(r, M, y + 12 + i * 18, { tam: 16, negrita: true }));
  p.texto(d.titulo, der, M + 14, { tam: 14, negrita: true, color, derecha: true });
  p.texto(d.numero, der, M + 32, { tam: 11, derecha: true });
  d.fechas.forEach((f, i) => p.texto(f, der, M + 48 + i * 13, { tam: 9, color: GRIS, derecha: true }));
  y += nombre.length * 18 + 10;
  for (const l of [e.ruc ? `RUC ${e.ruc}${e.dv ? ` DV ${e.dv}` : ""}` : "", e.direccion ?? "", e.telefono ?? "", e.correo ?? ""].filter(Boolean))
    for (const r of renglones(l, 290, 9)) { p.texto(r, M, y, { tam: 9, color: GRIS }); y += 12; }
  y = Math.max(y, M + 48 + d.fechas.length * 13) + 10;
  p.raya(M, y, der, color, 1.4);
  y += 22;
  if (d.sello) { for (const r of renglones(d.sello, der - M, 12, true)) { p.texto(r, M, y, { tam: 12, negrita: true, color: [0.78, 0.16, 0.18] }); y += 18; } }
  d.cliente.filter(Boolean).forEach((c, i) => { for (const r of renglones(c, 420, i ? 9 : 11, !i)) { p.texto(r, M, y, { tam: i ? 9 : 11, negrita: !i, ...(i ? { color: GRIS } : {}) }); y += i ? 12 : 15; } });
  y += 12;

  const X = { cant: 352, precio: 430, desc: 474, total: der - 8 };
  const cabeza = () => {
    p.caja(M, y, der - M, 20, [0.95, 0.96, 0.98]);
    const t = (s: string, x: number) => p.texto(s, x, y + 13.5, { tam: 8, negrita: true, color: GRIS, derecha: true });
    p.texto("DESCRIPCIÓN", M + 8, y + 13.5, { tam: 8, negrita: true, color: GRIS });
    t("CANT.", X.cant); t("PRECIO", X.precio); t("DESC.", X.desc); t("IMPORTE", X.total);
    y += 34;
  };
  cabeza();
  for (const l of d.lineas) {
    const rs = renglones(l.descripcion, 245, 10);
    cabe(rs.length * 13 + 10, cabeza);
    rs.forEach((r, i) => p.texto(r, M + 8, y + i * 13));
    p.texto(l.cantidad_texto, X.cant, y, { derecha: true });
    p.texto(formatoDinero(l.precio, e.moneda), X.precio, y, { derecha: true });
    if (l.descuento_bp) p.texto(`${l.descuento_bp / 100} %`, X.desc, y, { derecha: true });
    p.texto(formatoDinero(l.base, e.moneda), X.total, y, { derecha: true });
    y += rs.length * 13 + 4;
    p.raya(M, y - 5, der);
    y += 9;
  }
  cabe(d.totales.length * 18 + 10);
  y += 6;
  for (const [k, v, fuerte] of d.totales) {
    p.texto(k, 400, y, { tam: fuerte ? 12 : 10, ...(fuerte ? { negrita: true } : { color: GRIS }) });
    p.texto(v, X.total, y, { tam: fuerte ? 12 : 10, negrita: !!fuerte, derecha: true });
    y += fuerte ? 20 : 16;
  }
  y += 10;
  const bloque = (t: string | null | undefined, titulo?: string, tam = 9) => {
    if (!t) return;
    if (titulo) { cabe(30); p.texto(titulo, M, y, { tam: 10, negrita: true }); y += 14; }
    for (const r of renglones(t, der - M, tam)) { cabe(14); p.texto(r, M, y, { tam, color: GRIS }); y += tam + 4; }
    y += 10;
  };
  bloque(d.nota);
  bloque(d.pago, "Cómo pagar", 10);
  bloque(d.fiscal, undefined, 8);
  bloque(d.pie);
  return p.bytes();
}

const sumas = (t: { subtotal: number; descuento: number; itbms: number; total: number }, moneda: string): Doc["totales"] => [
  ["Subtotal", formatoDinero(t.subtotal, moneda)],
  ...(t.descuento ? [["Descuento", `-${formatoDinero(t.descuento, moneda)}`] as [string, string]] : []),
  ["ITBMS", formatoDinero(t.itbms, moneda)],
  ["Total", formatoDinero(t.total, moneda), true],
];

export async function pdfFactura(e: Empresa, f: FacturaCompleta, db: D1Database, r2: R2Bucket): Promise<Uint8Array> {
  const aj = ajustesFacturacion(e);
  const r = f.receptor ? (JSON.parse(f.receptor) as { nombre: string; ruc: string | null; dv: string | null; direccion: string | null; correo: string | null }) : null;
  const nc = f.tipo === "nota_credito";
  return dibujar(e, {
    titulo: nc ? "NOTA DE CRÉDITO" : f.cufe && f.fe_estado !== "simulada" ? "FACTURA" : "COMPROBANTE",
    numero: f.numero ?? "",
    fechas: [`Fecha: ${f.fecha}`, ...(nc ? [] : [`Vence: ${f.vence}`])],
    ...(f.estado === "anulada" ? { sello: `ANULADA — ${f.motivo ?? ""}` } : {}),
    cliente: [r?.nombre ?? f.contacto?.nombre ?? "", r?.ruc ? `RUC ${r.ruc}${r.dv ? ` DV ${r.dv}` : ""}` : "", r?.direccion ?? "", r?.correo ?? ""],
    lineas: f.lineas,
    totales: [...sumas(f, e.moneda), ...(!nc && f.pagado ? ([["Cobrado", formatoDinero(f.pagado, e.moneda)], ["Saldo", formatoDinero(f.saldo, e.moneda), true]] as Doc["totales"]) : [])],
    nota: f.nota,
    ...(aj.datos_pago && !nc ? { pago: aj.datos_pago } : {}),
    fiscal: f.cufe ? `CUFE: ${f.cufe}${f.fe_estado === "simulada" ? " — CUFE simulado, sin validez fiscal ante la DGI." : ""}` : "Comprobante interno. No es factura electrónica: aún no tiene CUFE de la DGI.",
    pie: aj.pie,
  }, await logoDe(e, db, r2));
}

export async function pdfCotizacion(e: Empresa, v: VentaCompleta, db: D1Database, r2: R2Bucket): Promise<Uint8Array> {
  const aj = ajustesFacturacion(e);
  const cot = v.estado === "cotizacion" || v.estado === "enviada";
  return dibujar(e, {
    titulo: cot ? "COTIZACIÓN" : e.modo === "servicios" ? "ORDEN DE SERVICIO" : "PEDIDO",
    numero: v.numero,
    fechas: [`Fecha: ${v.fecha}`, ...(v.valida_hasta && cot ? [`Válida hasta: ${v.valida_hasta}`] : [])],
    ...(v.estado === "cancelada" ? { sello: "CANCELADA" } : {}),
    cliente: [v.contacto?.nombre ?? ""],
    lineas: v.lineas,
    totales: sumas(v, e.moneda),
    nota: v.nota,
    ...(aj.datos_pago ? { pago: aj.datos_pago } : {}),
    pie: aj.pie,
  }, await logoDe(e, db, r2));
}
