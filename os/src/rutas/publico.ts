import { pdfCotizacion, pdfFactura } from "../ui/pdf";
import { respuestaPdf } from "./comun";
import { Hono } from "hono";
import type { App } from "./comun";
import { despuesDe, html } from "./comun";
import { buscarEmpresa, recursosDe } from "../plataforma/tenencia";
import { leerEmpresa } from "../nucleo/empresa";
import { SISTEMA, type Ctx } from "../nucleo/contexto";
import { uno } from "../nucleo/db";
import { credencialesDe, firmaMetaValida, leerMeta, leerPuenteQr, leerTelegram, type Canal, type Entrante } from "../canales/conectores";
import { procesarEntrante } from "../bot/motor";
import { despacharAvisosTelegram, telegramDelEquipo } from "../acciones/conexiones";
import { leerEnlace } from "../seguridad/enlaces";
import { facturaCompleta, type Factura } from "../acciones/facturacion";
import { ventaCompleta, type Venta } from "../acciones/ventas";
import { docCotizacion, docFactura } from "../ui/impreso";
import { paginaSuelta } from "../ui/layout";
import { h } from "../ui/html";
import { claveDelPuenteValida, partesDeLinea } from "../canales/puente";

/**
 * Lo que entra sin sesión: los webhooks de los canales y el enlace firmado de
 * un documento. Va antes del middleware de la empresa porque la empresa sale
 * de la URL (`/w/<slug>/…`, `/doc/<slug>/…`), y el secreto o la firma son la
 * única llave: nada de esto deja entrar al panel.
 */
export const publico = new Hono<App>();

function iguales(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function canalDe(env: App["Bindings"], slug: string, secreto: string) {
  const reg = buscarEmpresa(slug);
  if (!reg || !/^[A-Za-z0-9_-]{16,64}$/.test(secreto)) return null;
  const { db, r2 } = recursosDe(env, reg);
  const canal = await uno<Canal>(db, "SELECT * FROM canales WHERE secreto = ? AND activo = 1", secreto);
  if (!canal) return null;
  return { reg, db, r2, canal };
}

// Meta verifica el webhook con un GET: hub.verify_token es el mismo secreto de la URL.
publico.get("/w/:slug/:secreto", async (c) => {
  const x = await canalDe(c.env, c.req.param("slug"), c.req.param("secreto"));
  if (!x) return c.text("no", 404);
  const modo = c.req.query("hub.mode");
  const token = c.req.query("hub.verify_token") ?? "";
  if (modo === "subscribe" && iguales(token, x.canal.secreto)) return c.text(c.req.query("hub.challenge") ?? "", 200);
  return c.text("no", 403);
});

publico.post("/w/:slug/:secreto", async (c) => {
  const x = await canalDe(c.env, c.req.param("slug"), c.req.param("secreto"));
  if (!x) return c.text("no", 404);
  const { canal, db } = x;
  const cuerpo = await c.req.text();
  if (cuerpo.length > 512_000) return c.text("demasiado grande", 413);
  let datos: unknown;
  try {
    datos = JSON.parse(cuerpo);
  } catch {
    return c.text("no es JSON", 400);
  }
  const cred = await credencialesDe(canal, c.env.OS_MASTER_KEY);
  const ahora = Date.now();
  const ctx: Ctx = { env: c.env, empresa: x.reg, db, r2: x.r2, usuario: SISTEMA, canal: "sistema", ahora, origen: new URL(c.req.url).origin, despues: despuesDe(c) };

  let entrantes: Entrante[] = [];
  switch (canal.tipo) {
    case "whatsapp_api":
    case "facebook":
    case "instagram":
      if (canal.modo === "real" && cred.app_secret && !(await firmaMetaValida(cuerpo, c.req.header("x-hub-signature-256"), cred.app_secret))) return c.text("firma", 401);
      entrantes = leerMeta(datos);
      break;
    case "whatsapp_qr":
      // El puente del OS entra por /interno/wa (service binding, con su
      // clave), no por esta URL pública.
      return c.text("no", 404);
    case "telegram": {
      const t = leerTelegram(datos);
      await db.prepare("UPDATE canales SET ultimo_evento_en = ? WHERE id = ?").bind(ahora, canal.id).run();
      if (t) await telegramDelEquipo(ctx, canal, t.chat, t.texto, t.boton);
      return c.text("ok");
    }
    default:
      return c.text("no", 404);
  }

  await recibir(ctx, canal, entrantes);
  // Meta reintenta si no recibe 200; un error nuestro no debe repetir mensajes.
  return c.text("ok");
});

/** Lo que llegó por un canal: al bot, mensaje por mensaje. Un error no tumba a los demás. */
async function recibir(ctx: Ctx, canal: Canal, entrantes: Entrante[]): Promise<void> {
  await ctx.db.prepare("UPDATE canales SET ultimo_evento_en = ? WHERE id = ?").bind(ctx.ahora, canal.id).run();
  if (!entrantes.length) return;
  const empresa = await leerEmpresa(ctx.db);
  // De una misma persona, en orden; varias personas, a la vez (nadie espera por otro).
  const porPersona = new Map<string, Entrante[]>();
  for (const m of entrantes.slice(0, 20)) porPersona.set(m.externo, [...(porPersona.get(m.externo) ?? []), m]);
  const trabajo = Promise.all(
    [...porPersona.values()].map(async (suyos) => {
      for (const [i, m] of suyos.entries()) {
        try {
          // Si en la misma entrega vienen más del mismo cliente, se contesta en el último.
          await procesarEntrante({ ...ctx, ahora: Date.now(), agrupar: !sinEspera(ctx) }, empresa, canal, m, { hayMas: suyos.slice(i + 1).some((x) => !x.desdeLaEmpresa) });
        } catch (err) {
          console.error("webhook: no se pudo procesar un mensaje", canal.tipo, err);
        }
      }
    }),
  ).then(() => despacharAvisosTelegram(ctx).catch(() => 0));
  // Si el canal corta la llamada antes de tiempo, el trabajo termina igual.
  ctx.despues?.(trabajo);
  await trabajo;
}

/** En las pruebas no se espera de verdad. */
const sinEspera = (ctx: Ctx): boolean => ctx.env.OS_SIN_ESPERA === "1";

// ── El puente de WhatsApp por QR (os/puente-wa) ────────────────────────────
//
// Llega por SERVICE BINDING con la clave compartida (Worker a Worker por la URL
// pública da 1042). La línea dice la empresa y el canal: `<slug>.<canal>`.
publico.post("/interno/wa", async (c) => {
  if (!claveDelPuenteValida(c.env, c.req.header("authorization"))) return c.text("clave", 401);
  const cuerpo = await c.req.text();
  // Trae la foto o la nota de voz adentro, en base64 (el puente ya las limita a 12 MB).
  if (cuerpo.length > 18_000_000) return c.text("demasiado grande", 413);
  let datos: { linea?: unknown; mensajes?: unknown };
  try {
    datos = JSON.parse(cuerpo) as { linea?: unknown; mensajes?: unknown };
  } catch {
    return c.text("no es JSON", 400);
  }
  const partes = partesDeLinea(datos.linea);
  const reg = partes ? buscarEmpresa(partes.slug) : null;
  if (!partes || !reg) return c.text("no", 404);
  const { db, r2 } = recursosDe(c.env, reg);
  const canal = await uno<Canal>(db, "SELECT * FROM canales WHERE id = ? AND tipo = 'whatsapp_qr' AND activo = 1", partes.canalId);
  // 404 a propósito: el puente lo anota en su estado, en vez de perder el mensaje en silencio.
  if (!canal) return c.text("no", 404);
  const ctx: Ctx = { env: c.env, empresa: reg, db, r2, usuario: SISTEMA, canal: "sistema", ahora: Date.now(), origen: new URL(c.req.url).origin, despues: despuesDe(c) };
  await recibir(ctx, canal, leerPuenteQr(datos.mensajes));
  return c.text("ok");
});

// ── El documento que recibe el cliente por chat ────────────────────────────
/** El mismo documento, en PDF. */
publico.get("/doc/:slug/:token/pdf", async (c) => {
  const reg = buscarEmpresa(c.req.param("slug"));
  const enlace = reg ? await leerEnlace(c.env.OS_MASTER_KEY, reg.slug, c.req.param("token")) : null;
  if (!reg || !enlace) return c.text("Este enlace no sirve.", 404);
  const { db, r2 } = recursosDe(c.env, reg);
  const e = await leerEmpresa(db);
  if (enlace.tipo === "fac") {
    const f = await uno<Factura>(db, "SELECT * FROM facturas WHERE id = ?", enlace.id);
    if (!f || f.estado === "borrador" || f.estado === "descartada") return c.text("Este enlace no sirve.", 404);
    return respuestaPdf(await pdfFactura(e, await facturaCompleta(db, f), db, r2), `Factura-${f.numero ?? ""}.pdf`);
  }
  const v = await uno<Venta>(db, "SELECT * FROM ventas WHERE id = ?", enlace.id);
  return v ? respuestaPdf(await pdfCotizacion(e, await ventaCompleta(db, v), db, r2), `Cotizacion-${v.numero}.pdf`) : c.text("Este enlace no sirve.", 404);
});

publico.get("/doc/:slug/:token", async (c) => {
  const reg = buscarEmpresa(c.req.param("slug"));
  const noHay = () => html(c, paginaSuelta("Documento", h`<div class="caja"><b>Este enlace no sirve</b><p class="ayuda-texto">Pida uno nuevo a quien se lo mandó.</p></div>`), 404);
  if (!reg) return noHay();
  const enlace = await leerEnlace(c.env.OS_MASTER_KEY, reg.slug, c.req.param("token"));
  if (!enlace) return noHay();
  const { db } = recursosDe(c.env, reg);
  const e = await leerEmpresa(db);
  c.header("Cache-Control", "private, no-store");
  c.header("X-Robots-Tag", "noindex");
  const pdf = `/doc/${reg.slug}/${c.req.param("token")}/pdf`;
  if (enlace.tipo === "fac") {
    const f = await uno<Factura>(db, "SELECT * FROM facturas WHERE id = ?", enlace.id);
    if (!f || f.estado === "borrador") return noHay();
    const fc = await facturaCompleta(db, f);
    return html(c, paginaSuelta(`${f.tipo === "nota_credito" ? "Nota de crédito" : f.cufe ? "Factura" : "Comprobante"} ${f.numero ?? ""}`, docFactura(e, fc, { conLogo: false, pdf }), e.color_acento));
  }
  const v = await uno<Venta>(db, "SELECT * FROM ventas WHERE id = ?", enlace.id);
  if (!v) return noHay();
  const vc = await ventaCompleta(db, v);
  return html(c, paginaSuelta(`Cotización ${v.numero}`, docCotizacion(e, vc, { conLogo: false, pdf }), e.color_acento));
});
