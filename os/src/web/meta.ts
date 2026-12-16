/**
 * Meta · API de Conversiones.
 *
 * Cuando entra una venta de la tienda web, Meta se entera (evento «Purchase»)
 * para que la pauta optimice por compras reales. El evento se guarda primero en
 * `eventos_meta` (en la misma transacción que la venta) y después se manda:
 * si Meta no contesta, se reintenta, y nunca se pierde ni se manda dos veces
 * (el event_id es el mismo que debe usar el píxel del navegador, y Meta junta
 * los dos).
 *
 * Los datos de la persona (correo, celular, nombre) salen YA cifrados con
 * SHA-256, como pide Meta: aquí nunca se guardan en claro.
 *
 * Modos: «apagado» (no se guarda nada), «simulado» (se guarda y se marca como
 * enviado sin salir a internet: para probar sin llaves) y «real».
 */
import type { Ctx } from "../nucleo/contexto";
import type { Empresa } from "../nucleo/empresa";
import { id as nuevoId, jsonSeguro, todos } from "../nucleo/db";
import { normalizarCelular } from "../nucleo/formatos";
import { descifrar, sha256 } from "../seguridad/cripto";

export const MODOS_META = ["apagado", "simulado", "real"] as const;
export type ModoMeta = (typeof MODOS_META)[number];

export interface AjustesMeta {
  modo: ModoMeta;
  pixel_id: string;
  /** El token de la API de Conversiones, cifrado con la llave maestra. Nunca sale. */
  token: string | null;
  test_event_code: string;
  version: string;
}

export const VERSION_GRAPH = "v23.0";

export function ajustesMeta(e: Empresa): AjustesMeta {
  const a = (e.ajustes.meta ?? {}) as Partial<AjustesMeta>;
  return {
    modo: MODOS_META.includes(a.modo as ModoMeta) ? (a.modo as ModoMeta) : "apagado",
    pixel_id: typeof a.pixel_id === "string" ? a.pixel_id : "",
    token: typeof a.token === "string" && a.token ? a.token : null,
    test_event_code: typeof a.test_event_code === "string" ? a.test_event_code : "",
    version: typeof a.version === "string" && /^v\d{1,2}\.\d$/.test(a.version) ? a.version : VERSION_GRAPH,
  };
}

export function estadoMeta(e: Empresa) {
  const a = ajustesMeta(e);
  return {
    modo: a.modo,
    pixel_id: a.pixel_id,
    tiene_token: !!a.token,
    test_event_code: a.test_event_code,
    version: a.version,
    listo: a.modo === "simulado" || (a.modo === "real" && !!a.pixel_id && !!a.token),
    nota:
      a.modo === "apagado"
        ? "Apagado: las ventas web no se le avisan a Meta."
        : a.modo === "simulado"
          ? "Simulado: cada venta web deja su evento como si se hubiera mandado, sin salir a internet. Sirve para probar sin llaves."
          : a.pixel_id && a.token
            ? "Real: cada venta web se le manda a Meta por la API de Conversiones."
            : "Real, pero falta el ID del píxel o el token: los eventos esperan hasta que estén.",
  };
}

const hash = async (s: string | null | undefined) => (s ? sha256(s.trim().toLowerCase()) : undefined);

/** Los datos de la persona, normalizados y cifrados como los pide Meta. */
export async function datosDePersona(p: { correo?: string | null; celular?: string | null; nombre?: string | null; contacto_id: string }) {
  const partes = (p.nombre ?? "").trim().split(/\s+/).filter(Boolean);
  const cel = normalizarCelular(p.celular ?? null);
  const ud: Record<string, string[]> = {};
  const em = await hash(p.correo);
  if (em) ud.em = [em];
  if (cel) ud.ph = [await sha256(cel)];
  const fn = await hash(partes[0]);
  if (fn) ud.fn = [fn];
  const ln = await hash(partes.length > 1 ? partes[partes.length - 1] : undefined);
  if (ln) ud.ln = [ln];
  ud.country = [await sha256("pa")];
  ud.external_id = [await sha256(p.contacto_id)];
  return ud;
}

export interface Navegador {
  fbp?: string | undefined;
  fbc?: string | undefined;
  client_ip_address?: string | undefined;
  client_user_agent?: string | undefined;
  event_source_url?: string | undefined;
}

export interface Compra {
  event_id: string;
  event_time: number;
  numero: string;
  total: number;
  contenidos: { id: string; quantity: number; item_price: number }[];
  persona: Record<string, string[]>;
  navegador: Navegador;
}

/** El evento Purchase tal como lo pide la API de Conversiones (sin el token). */
export function eventoCompra(c: Compra) {
  const ud: Record<string, unknown> = { ...c.persona };
  if (c.navegador.fbp) ud.fbp = c.navegador.fbp.slice(0, 200);
  if (c.navegador.fbc) ud.fbc = c.navegador.fbc.slice(0, 200);
  if (c.navegador.client_ip_address) ud.client_ip_address = c.navegador.client_ip_address.slice(0, 64);
  if (c.navegador.client_user_agent) ud.client_user_agent = c.navegador.client_user_agent.slice(0, 400);
  return {
    event_name: "Purchase",
    event_time: Math.floor(c.event_time / 1000),
    event_id: c.event_id,
    action_source: "website",
    ...(c.navegador.event_source_url ? { event_source_url: c.navegador.event_source_url.slice(0, 500) } : {}),
    user_data: ud,
    custom_data: {
      currency: "USD",
      value: Math.round(c.total) / 100,
      order_id: c.numero,
      content_type: "product",
      contents: c.contenidos.map((x) => ({ id: x.id, quantity: x.quantity, item_price: Math.round(x.item_price) / 100 })),
      num_items: c.contenidos.reduce((s, x) => s + x.quantity, 0),
    },
  };
}

export function sentenciaEventoMeta(ctx: Pick<Ctx, "db" | "ahora">, e: { event_id: string; evento: string; origen_tipo: string; origen_id: string; payload: unknown }): D1PreparedStatement {
  return ctx.db
    .prepare("INSERT INTO eventos_meta (id, event_id, evento, origen_tipo, origen_id, payload, estado, creado_en, actualizado_en) VALUES (?, ?, ?, ?, ?, ?, 'pendiente', ?, ?)")
    .bind(nuevoId("evm"), e.event_id, e.evento, e.origen_tipo, e.origen_id, JSON.stringify(e.payload), ctx.ahora, ctx.ahora);
}

interface FilaEvento {
  id: string;
  event_id: string;
  payload: string;
  intentos: number;
}

const MAX_INTENTOS = 6;

/**
 * Manda lo pendiente. Nunca lanza: lo que falla queda en «error» con la
 * respuesta de Meta y se reintenta en la siguiente vuelta (hasta 6 veces).
 */
export async function enviarEventosMeta(ctx: Pick<Ctx, "db" | "ahora" | "env">, emp: Empresa, limite = 25): Promise<{ enviados: number; simulados: number; errores: number }> {
  const a = ajustesMeta(emp);
  const r = { enviados: 0, simulados: 0, errores: 0 };
  if (a.modo === "apagado") return r;
  if (a.modo === "real" && (!a.pixel_id || !a.token)) return r;
  const filas = await todos<FilaEvento>(ctx.db, "SELECT id, event_id, payload, intentos FROM eventos_meta WHERE estado IN ('pendiente', 'error') AND intentos < ? ORDER BY creado_en LIMIT ?", MAX_INTENTOS, limite);
  if (!filas.length) return r;
  if (a.modo === "simulado") {
    await ctx.db.batch(
      filas.map((f) =>
        ctx.db
          .prepare("UPDATE eventos_meta SET estado = 'simulado', intentos = intentos + 1, respuesta = ?, enviado_en = ?, actualizado_en = ? WHERE id = ?")
          .bind(JSON.stringify({ simulado: true, events_received: 1 }), ctx.ahora, ctx.ahora, f.id),
      ),
    );
    r.simulados = filas.length;
    return r;
  }
  let token: string;
  try {
    token = await descifrar(a.token!, ctx.env.OS_MASTER_KEY);
  } catch {
    return r;
  }
  // Meta acepta hasta 1000 eventos por llamada; aquí van en una sola.
  const data = filas.map((f) => jsonSeguro<Record<string, unknown>>(f.payload, {}));
  let ok = false;
  let respuesta = "";
  try {
    const res = await fetch(`https://graph.facebook.com/${a.version}/${encodeURIComponent(a.pixel_id)}/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ data, access_token: token, ...(a.test_event_code ? { test_event_code: a.test_event_code } : {}) }),
      signal: AbortSignal.timeout(10_000),
    });
    respuesta = (await res.text()).slice(0, 2000);
    ok = res.ok;
  } catch (e) {
    respuesta = JSON.stringify({ error: e instanceof Error ? e.message : String(e) });
  }
  // Nunca se guarda el token en la respuesta.
  respuesta = respuesta.split(token).join("[token]");
  await ctx.db.batch(
    filas.map((f) =>
      ctx.db
        .prepare(`UPDATE eventos_meta SET estado = ?, intentos = intentos + 1, respuesta = ?, enviado_en = ?, actualizado_en = ? WHERE id = ?`)
        .bind(ok ? "enviado" : "error", respuesta, ok ? ctx.ahora : null, ctx.ahora, f.id),
    ),
  );
  if (ok) r.enviados = filas.length;
  else r.errores = filas.length;
  return r;
}
