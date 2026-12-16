import { Hono } from "hono";
import type { App, C } from "./comun";
import { buscarEmpresa, empresaPorHost, recursosDe } from "../plataforma/tenencia";
import type { EmpresaRegistrada } from "../plataforma/empresas.gen";
import { leerEmpresa, moduloEncendido, type Empresa } from "../nucleo/empresa";
import type { Ctx, Usuario } from "../nucleo/contexto";
import { ErrorUsuario } from "../nucleo/errores";
import { todos } from "../nucleo/db";
import { PEDIDO_WEB, catalogoWeb, llaveWebValida, registrarPedidoWeb, verPedidoWeb } from "../acciones/web";
import { zonaVista, type Zona } from "../acciones/envios";
import { ajustesMeta, enviarEventosMeta } from "../web/meta";
import { asentarPendientes } from "../contabilidad/motor";
import { despacharAvisosTelegram } from "../acciones/conexiones";

/**
 * La API de la tienda web. Va sin sesión: la empresa sale del subdominio (o de
 * /e/<slug>/ en la URL compartida) y la llave `jweb_…` es lo único que deja
 * mandar pedidos. El catálogo y las zonas son públicos (lo mismo que muestra la
 * tienda): precio y si hay, nunca el costo ni cuántas unidades quedan.
 *
 *   GET  /api/web/catalogo
 *   GET  /api/web/zonas
 *   POST /api/web/pedidos              (llave)
 *   GET  /api/web/pedidos/:externo_id  (llave)
 */
export const apiWeb = new Hono<App>();

const TIENDA: Usuario = { id: "web", nombre: "Tienda web", correo: "", rol: "administrador" };

function cors(c: C) {
  c.header("Access-Control-Allow-Origin", "*");
  c.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  c.header("Access-Control-Allow-Headers", "content-type, authorization");
  c.header("Cache-Control", "no-store");
}

const ESTADO: Record<ErrorUsuario["codigo"], 400 | 401 | 403 | 404 | 409 | 422> = { invalido: 422, no_encontrado: 422, prohibido: 403, conflicto: 409, apagado: 404, bloqueado: 409 };

async function preparar(c: C, reg: EmpresaRegistrada | null): Promise<{ reg: EmpresaRegistrada; emp: Empresa; ctx: Ctx } | Response> {
  cors(c);
  if (!reg) return c.json({ ok: false, error: "No sé de qué empresa es esta tienda." }, 404);
  const { db, r2 } = recursosDe(c.env, reg);
  const emp = await leerEmpresa(db);
  if (!emp.instalada || !moduloEncendido(emp, "web")) return c.json({ ok: false, error: "Esta empresa no tiene la tienda web encendida." }, 404);
  const ctx: Ctx = { env: c.env, empresa: reg, db, r2, usuario: TIENDA, canal: "api", ahora: Date.now(), origen: new URL(c.req.url).origin };
  return { reg, emp, ctx };
}

async function catalogo(c: C, reg: EmpresaRegistrada | null) {
  const p = await preparar(c, reg);
  if (p instanceof Response) return p;
  return c.json({ ok: true, moneda: "USD", productos: await catalogoWeb(p.ctx.db, p.emp) });
}

async function zonas(c: C, reg: EmpresaRegistrada | null) {
  const p = await preparar(c, reg);
  if (p instanceof Response) return p;
  if (!moduloEncendido(p.emp, "envios")) return c.json({ ok: true, zonas: [] });
  const filas = await todos<Zona>(p.ctx.db, "SELECT * FROM zonas_envio WHERE activa = 1 ORDER BY orden, nombre COLLATE NOCASE");
  return c.json({ ok: true, zonas: filas.map(zonaVista).map((z) => ({ id: z.id, nombre: z.nombre, tarifa: z.tarifa, con_itbms: z.con_itbms, con_itbms_texto: z.con_itbms_texto, dias: z.dias })) });
}

async function crearPedido(c: C, reg: EmpresaRegistrada | null) {
  const p = await preparar(c, reg);
  if (p instanceof Response) return p;
  if (!(await llaveWebValida(p.emp, c.req.header("authorization")))) return c.json({ ok: false, error: "Falta la llave de la tienda o no sirve (Authorization: Bearer jweb_…)." }, 401);
  const texto = await c.req.text();
  if (texto.length > 100_000) return c.json({ ok: false, error: "El pedido es demasiado grande." }, 413);
  let cuerpo: unknown;
  try {
    cuerpo = JSON.parse(texto);
  } catch {
    return c.json({ ok: false, error: "El cuerpo no es JSON." }, 400);
  }
  const v = PEDIDO_WEB.safeParse(cuerpo);
  if (!v.success) {
    const i = v.error.issues[0];
    return c.json({ ok: false, error: i ? `${i.path.join(".") || "pedido"}: ${i.message}` : "Pedido inválido." }, 422);
  }
  const navegador = { ...(v.data.meta ?? {}) };
  navegador.client_ip_address ??= c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? undefined;
  try {
    const r = await registrarPedidoWeb(p.ctx, p.emp, { ...v.data, meta: navegador });
    if (!r.repetido) {
      await asentarPendientes(p.ctx).catch((e) => console.error("contabilidad del pedido web", e));
      const meta = enviarEventosMeta(p.ctx, p.emp).catch((e) => console.error("meta", e));
      // En modo real Meta puede tardar: no se hace esperar a la tienda.
      if (ajustesMeta(p.emp).modo === "real") c.executionCtx.waitUntil(meta);
      else await meta;
      await despacharAvisosTelegram(p.ctx).catch(() => 0);
    }
    return c.json({ ok: true, ...r }, r.repetido ? 200 : 201);
  } catch (e) {
    if (e instanceof ErrorUsuario) return c.json({ ok: false, codigo: e.codigo, error: e.message }, ESTADO[e.codigo]);
    console.error("pedido web falló", e);
    return c.json({ ok: false, error: "No se pudo registrar el pedido. Intente de nuevo." }, 500);
  }
}

async function verPedido(c: C, reg: EmpresaRegistrada | null) {
  const p = await preparar(c, reg);
  if (p instanceof Response) return p;
  if (!(await llaveWebValida(p.emp, c.req.header("authorization")))) return c.json({ ok: false, error: "Falta la llave de la tienda o no sirve." }, 401);
  const pedido = await verPedidoWeb(p.ctx.db, c.req.param("externo") ?? "");
  if (!pedido) return c.json({ ok: false, error: "No hay un pedido con ese número." }, 404);
  return c.json({ ok: true, pedido });
}

const porHost = (c: C) => empresaPorHost(new URL(c.req.url).host);
const porSlug = (c: C) => buscarEmpresa(c.req.param("slug"));

for (const [base, empresa] of [["/api/web", porHost], ["/e/:slug/api/web", porSlug]] as const) {
  apiWeb.options(`${base}/*`, (c) => {
    cors(c);
    return c.body(null, 204);
  });
  apiWeb.get(`${base}/catalogo`, (c) => catalogo(c, empresa(c)));
  apiWeb.get(`${base}/zonas`, (c) => zonas(c, empresa(c)));
  apiWeb.post(`${base}/pedidos`, (c) => crearPedido(c, empresa(c)));
  apiWeb.get(`${base}/pedidos/:externo`, (c) => verPedido(c, empresa(c)));
}

// ── Enlaces cortos de las campañas: cuentan el clic y llevan al destino ──
async function enlaceCorto(c: C, reg: EmpresaRegistrada | null) {
  const codigo = c.req.param("codigo") ?? "";
  if (!reg || !/^[A-Za-z0-9_-]{4,40}$/.test(codigo)) return c.text("Ese enlace no existe.", 404);
  const { db } = recursosDe(c.env, reg);
  const e = await db.prepare("SELECT destino FROM enlaces WHERE codigo = ?").bind(codigo).first<{ destino: string }>();
  if (!e || !/^https?:\/\//i.test(e.destino)) return c.text("Ese enlace no existe.", 404);
  c.executionCtx.waitUntil(db.prepare("UPDATE enlaces SET clics = clics + 1 WHERE codigo = ?").bind(codigo).run().then(() => undefined));
  c.header("Cache-Control", "no-store");
  return c.redirect(e.destino, 302);
}
apiWeb.get("/l/:codigo", (c) => enlaceCorto(c, empresaPorHost(new URL(c.req.url).host)));
apiWeb.get("/e/:slug/l/:codigo", (c) => enlaceCorto(c, buscarEmpresa(c.req.param("slug"))));
