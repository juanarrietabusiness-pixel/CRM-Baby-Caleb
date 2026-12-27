import { descifrar, token } from "../seguridad/cripto";
import type { Puente } from "./puente";
import { SIN_PUENTE } from "./puente";

/**
 * Los canales por donde escriben los clientes. Cada uno sabe dos cosas:
 * entender lo que llega por su webhook y mandar un texto.
 *
 * Un canal en modo «simulado» no sale a internet: guarda el mensaje como
 * simulado. Así se prueba el bot completo sin llaves de Meta y sin riesgo de
 * escribirle a un cliente real.
 */

export const TIPOS_CANAL = [
  ["whatsapp_api", "WhatsApp (API oficial de Meta)"],
  ["whatsapp_qr", "WhatsApp (código QR)"],
  ["instagram", "Instagram"],
  ["facebook", "Facebook Messenger"],
  ["telegram", "Telegram (avisos al equipo)"],
  ["prueba", "Canal de prueba"],
] as const;
export type TipoCanal = (typeof TIPOS_CANAL)[number][0];
export const NOMBRE_CANAL = Object.fromEntries(TIPOS_CANAL) as Record<TipoCanal, string>;

/** Qué datos pide cada canal en Ajustes › Conexiones (los secretos van cifrados). */
export const CAMPOS_CANAL: Record<TipoCanal, { id: string; etiqueta: string; secreto?: boolean; ayuda?: string }[]> = {
  whatsapp_api: [
    { id: "phone_number_id", etiqueta: "Phone number ID", ayuda: "En Meta for Developers › WhatsApp › Configuración de la API." },
    { id: "token", etiqueta: "Token de acceso permanente", secreto: true },
    { id: "app_secret", etiqueta: "App secret (para firmar el webhook)", secreto: true },
  ],
  facebook: [
    { id: "page_id", etiqueta: "ID de la página" },
    { id: "token", etiqueta: "Token de la página", secreto: true },
    { id: "app_secret", etiqueta: "App secret", secreto: true },
  ],
  instagram: [
    { id: "ig_id", etiqueta: "ID de la cuenta de Instagram" },
    { id: "token", etiqueta: "Token de la página vinculada", secreto: true },
    { id: "app_secret", etiqueta: "App secret", secreto: true },
  ],
  // Sin datos: el puente es parte del sistema (os/puente-wa) y se le habla por
  // service binding. Solo hay que pasarlo a «real» y escanear el QR.
  whatsapp_qr: [],
  telegram: [{ id: "token", etiqueta: "Token del bot (de @BotFather)", secreto: true }],
  prueba: [],
};

export interface Canal {
  id: string;
  tipo: TipoCanal;
  nombre: string;
  modo: "simulado" | "real";
  activo: number;
  bot_activo: number;
  identificador: string | null;
  credenciales: string | null;
  secreto: string;
  ultimo_evento_en: number | null;
  ultimo_error: string | null;
}

export type Credenciales = Record<string, string>;

export async function credencialesDe(c: Pick<Canal, "credenciales">, maestra: string | undefined): Promise<Credenciales> {
  if (!c.credenciales) return {};
  try {
    return JSON.parse(await descifrar(c.credenciales, maestra)) as Credenciales;
  } catch {
    return {};
  }
}

export interface ResultadoEnvio {
  envio: "enviado" | "simulado" | "fallido";
  externo_id?: string;
  error?: string;
}

const GRAPH = "https://graph.facebook.com/v21.0";

async function postJson(url: string, cuerpo: unknown, cabeceras: Record<string, string> = {}): Promise<{ ok: boolean; datos: Record<string, unknown>; status: number }> {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...cabeceras }, body: JSON.stringify(cuerpo) });
  const datos = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: r.ok, datos, status: r.status };
}

function errorDe(d: Record<string, unknown>, status: number): string {
  const e = d.error as { message?: string } | string | undefined;
  return (typeof e === "string" ? e : e?.message) ?? (typeof d.description === "string" ? d.description : `HTTP ${status}`);
}

/** Manda un texto por el canal. Nunca lanza: devuelve el resultado. El WhatsApp por QR necesita el puente. */
export async function enviarTexto(canal: Canal, cred: Credenciales, para: string, texto: string, puente?: Puente): Promise<ResultadoEnvio> {
  if (canal.modo === "simulado" || canal.tipo === "prueba") return { envio: "simulado" };
  try {
    switch (canal.tipo) {
      case "whatsapp_api": {
        if (!cred.phone_number_id || !cred.token) return { envio: "fallido", error: "Faltan el phone number ID o el token." };
        const r = await postJson(`${GRAPH}/${cred.phone_number_id}/messages`, { messaging_product: "whatsapp", to: para, type: "text", text: { body: texto } }, { authorization: `Bearer ${cred.token}` });
        const id = (r.datos.messages as { id?: string }[] | undefined)?.[0]?.id;
        return r.ok ? { envio: "enviado", ...(id ? { externo_id: id } : {}) } : { envio: "fallido", error: errorDe(r.datos, r.status) };
      }
      case "facebook":
      case "instagram": {
        if (!cred.token) return { envio: "fallido", error: "Falta el token de la página." };
        const r = await postJson(`${GRAPH}/me/messages`, { recipient: { id: para }, message: { text: texto }, messaging_type: "RESPONSE" }, { authorization: `Bearer ${cred.token}` });
        const id = typeof r.datos.message_id === "string" ? r.datos.message_id : undefined;
        return r.ok ? { envio: "enviado", ...(id ? { externo_id: id } : {}) } : { envio: "fallido", error: errorDe(r.datos, r.status) };
      }
      case "whatsapp_qr": {
        if (!puente) return { envio: "fallido", error: SIN_PUENTE };
        const r = await puente.enviar(canal.id, para, texto);
        if (!r.ok) return { envio: "fallido", error: r.status === 409 ? "WhatsApp no está conectado: escanee el QR en Ajustes › Conexiones." : r.error };
        return { envio: "enviado", ...(r.datos.id ? { externo_id: r.datos.id } : {}) };
      }
      case "telegram": {
        if (!cred.token) return { envio: "fallido", error: "Falta el token del bot." };
        const r = await postJson(`https://api.telegram.org/bot${cred.token}/sendMessage`, { chat_id: para, text: texto, disable_web_page_preview: true });
        const id = (r.datos.result as { message_id?: number } | undefined)?.message_id;
        return r.ok ? { envio: "enviado", ...(id ? { externo_id: String(id) } : {}) } : { envio: "fallido", error: errorDe(r.datos, r.status) };
      }
    }
  } catch (err) {
    return { envio: "fallido", error: err instanceof Error ? err.message.slice(0, 200) : "No se pudo conectar." };
  }
  return { envio: "fallido", error: "Canal sin envío." };
}

/** Prueba la conexión real del canal (sin mandar nada a nadie). */
export async function probarCanal(canal: Canal, cred: Credenciales, puente?: Puente): Promise<{ ok: boolean; detalle: string }> {
  if (canal.modo === "simulado" || canal.tipo === "prueba") return { ok: true, detalle: "Modo simulado: no sale a internet." };
  try {
    switch (canal.tipo) {
      case "whatsapp_api": {
        const r = await fetch(`${GRAPH}/${cred.phone_number_id ?? "x"}?fields=display_phone_number,verified_name`, { headers: { authorization: `Bearer ${cred.token ?? ""}` } });
        const d = (await r.json().catch(() => ({}))) as Record<string, unknown>;
        return r.ok ? { ok: true, detalle: `Conectado: ${String(d.verified_name ?? "")} ${String(d.display_phone_number ?? "")}`.trim() } : { ok: false, detalle: errorDe(d, r.status) };
      }
      case "facebook":
      case "instagram": {
        const r = await fetch(`${GRAPH}/me?fields=id,name`, { headers: { authorization: `Bearer ${cred.token ?? ""}` } });
        const d = (await r.json().catch(() => ({}))) as Record<string, unknown>;
        return r.ok ? { ok: true, detalle: `Conectado como ${String(d.name ?? d.id ?? "")}` } : { ok: false, detalle: errorDe(d, r.status) };
      }
      case "whatsapp_qr": {
        if (!puente) return { ok: false, detalle: SIN_PUENTE };
        const r = await puente.estado(canal.id);
        if (!r.ok) return { ok: false, detalle: r.error };
        const d = r.datos;
        if (d.conectado) return { ok: true, detalle: `WhatsApp conectado${d.vinculadoComo ? ` (${d.vinculadoComo.split(":")[0]!.split("@")[0]})` : ""}.` };
        if (!d.encendida) return { ok: false, detalle: "La línea está apagada. Ábrala en «Escanear el QR»." };
        return { ok: false, detalle: d.conexion === "esperando-qr" || d.conexion === "desvinculada" ? "Falta escanear el código QR." : `WhatsApp no está conectado (${d.conexion}). El puente lo reintenta solo.` };
      }
      case "telegram": {
        const r = await fetch(`https://api.telegram.org/bot${cred.token ?? ""}/getMe`);
        const d = (await r.json().catch(() => ({}))) as { result?: { username?: string } } & Record<string, unknown>;
        return r.ok ? { ok: true, detalle: `Bot @${d.result?.username ?? ""}` } : { ok: false, detalle: errorDe(d, r.status) };
      }
    }
  } catch (err) {
    return { ok: false, detalle: err instanceof Error ? err.message.slice(0, 200) : "No se pudo conectar." };
  }
  return { ok: false, detalle: "Canal sin prueba." };
}

/** Le dice a Telegram adónde mandar los mensajes del bot del equipo. */
export async function registrarWebhookTelegram(tokenBot: string, url: string): Promise<{ ok: boolean; detalle: string }> {
  try {
    const r = await fetch(`https://api.telegram.org/bot${tokenBot}/setWebhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url, allowed_updates: ["message", "callback_query"] }),
    });
    const d = (await r.json().catch(() => ({}))) as { ok?: boolean; description?: string };
    return d.ok ? { ok: true, detalle: "Telegram ya manda los mensajes aquí." } : { ok: false, detalle: d.description ?? `Telegram respondió ${r.status}` };
  } catch (err) {
    return { ok: false, detalle: err instanceof Error ? err.message.slice(0, 200) : "No se pudo hablar con Telegram." };
  }
}

/** Firma X-Hub-Signature-256 de Meta: HMAC-SHA256 del cuerpo con el app secret. */
export async function firmaMetaValida(cuerpo: string, firma: string | null | undefined, secreto: string): Promise<boolean> {
  if (!firma?.startsWith("sha256=")) return false;
  const llave = await crypto.subtle.importKey("raw", new TextEncoder().encode(secreto), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", llave, new TextEncoder().encode(cuerpo)));
  const hex = [...mac].map((x) => x.toString(16).padStart(2, "0")).join("");
  const esperado = firma.slice(7);
  if (esperado.length !== hex.length) return false;
  let d = 0;
  for (let i = 0; i < hex.length; i++) d |= hex.charCodeAt(i) ^ esperado.charCodeAt(i);
  return d === 0;
}

// ── Lo que llega ────────────────────────────────────────────────────────────

export interface Entrante {
  externo: string;
  nombre?: string;
  texto: string;
  externo_id?: string;
  adjunto?: string;
  /** Dónde está el archivo: ya viene adentro (QR), o hay que ir a buscarlo (Meta). */
  archivo?: ({ mime: string; base64: string } | { url: string } | { media_id: string }) & { nombre?: string };
  /** Lo escribió la propia empresa desde el teléfono o la app (eco). */
  desdeLaEmpresa?: boolean;
}

/** Entiende el cuerpo de un webhook de Meta (WhatsApp, Messenger o Instagram). */
export function leerMeta(cuerpo: unknown): Entrante[] {
  const b = cuerpo as { object?: string; entry?: Record<string, unknown>[] };
  const res: Entrante[] = [];
  for (const entry of b.entry ?? []) {
    // WhatsApp Cloud API
    for (const ch of (entry.changes as { value?: Record<string, unknown> }[] | undefined) ?? []) {
      const v = ch.value ?? {};
      const nombres = new Map(((v.contacts as { wa_id?: string; profile?: { name?: string } }[] | undefined) ?? []).map((c) => [c.wa_id ?? "", c.profile?.name ?? ""]));
      for (const m of (v.messages as Record<string, unknown>[] | undefined) ?? []) {
        const de = String(m.from ?? "");
        const tipo = String(m.type ?? "");
        const media = m[tipo] as { id?: string; caption?: string; filename?: string } | undefined;
        const texto = media?.caption ? String(media.caption) : tipo === "text" ? String((m.text as { body?: string } | undefined)?.body ?? "") : tipo === "button" ? String((m.button as { text?: string } | undefined)?.text ?? "") : tipo === "interactive" ? String(((m.interactive as Record<string, { title?: string }> | undefined)?.button_reply ?? (m.interactive as Record<string, { title?: string }> | undefined)?.list_reply)?.title ?? "") : "";
        // Un corazón a un mensaje o algo que Meta no sabe entregar no es algo que contestar.
        if (!de || tipo === "reaction" || tipo === "unsupported" || tipo === "system") continue;
        res.push({ externo: de, nombre: nombres.get(de) || undefined, texto, externo_id: String(m.id ?? ""), ...(tipo !== "text" && (!texto || media?.id) ? { adjunto: tipo } : {}), ...(media?.id ? { archivo: { media_id: String(media.id), ...(media.filename ? { nombre: String(media.filename) } : {}) } } : {}) } as Entrante);
      }
    }
    // Messenger / Instagram
    for (const m of (entry.messaging as Record<string, unknown>[] | undefined) ?? []) {
      const msg = m.message as { mid?: string; text?: string; is_echo?: boolean; attachments?: { type?: string; payload?: { url?: string } }[] } | undefined;
      if (!msg) continue;
      const sender = (m.sender as { id?: string } | undefined)?.id ?? "";
      const recipient = (m.recipient as { id?: string } | undefined)?.id ?? "";
      const eco = msg.is_echo === true;
      const externo = eco ? recipient : sender;
      if (!externo) continue;
      const adjunto = msg.attachments?.[0]?.type;
      const url = msg.attachments?.[0]?.payload?.url;
      res.push({ externo, texto: msg.text ?? "", ...(msg.mid ? { externo_id: msg.mid } : {}), ...(adjunto ? { adjunto } : {}), ...(url && URL.canParse(url) ? { archivo: { url } } : {}), ...(eco ? { desdeLaEmpresa: true } : {}) });
    }
  }
  return res.filter((m) => m.texto || m.adjunto);
}

/**
 * El puente del WhatsApp por QR manda {de, nombre, texto, id, desdeMi, adjunto}.
 * `de` es el número (solo dígitos) o `lid:<dígitos>` cuando WhatsApp solo dio
 * su identificador LID, que NO es un teléfono: se conserva la marca para que la
 * respuesta vuelva al mismo chat.
 */
export function externoDeWhatsapp(de: string): string {
  const s = String(de);
  if (s.startsWith("lid:")) return `lid:${s.slice(4).replace(/\D/g, "")}`;
  return s.replace(/\D/g, "");
}

export function leerPuenteQr(cuerpo: unknown): Entrante[] {
  const lista = Array.isArray(cuerpo) ? cuerpo : [cuerpo];
  return lista.flatMap((x) => {
    const m = x as { de?: string; nombre?: string; texto?: string; id?: string; desdeMi?: boolean; adjunto?: string; media?: { mime?: string; base64?: string } };
    if (!m?.de || (!m.texto && !m.adjunto)) return [];
    if (!m.texto && /reaction|protocol|edited|pollUpdate|senderKey/i.test(m.adjunto ?? "")) return [];
    const externo = externoDeWhatsapp(m.de);
    if (!externo || externo === "lid:") return [];
    return [{ externo, texto: String(m.texto ?? ""), ...(m.nombre ? { nombre: m.nombre } : {}), ...(m.id ? { externo_id: m.id } : {}), ...(m.adjunto ? { adjunto: m.adjunto } : {}), ...(m.media?.base64 ? { archivo: { mime: String(m.media.mime ?? ""), base64: m.media.base64 } } : {}), ...(m.desdeMi ? { desdeLaEmpresa: true } : {}) }];
  });
}

/** Un mensaje de Telegram (el bot del equipo): {chat_id, texto, nombre}, o el toque de un botón. */
export function leerTelegram(cuerpo: unknown): { chat: string; texto: string; nombre: string; boton?: { id: string; datos: string } } | null {
  const u = cuerpo as {
    message?: { chat?: { id?: number }; text?: string; from?: { first_name?: string } };
    callback_query?: { id?: string; data?: string; from?: { id?: number; first_name?: string }; message?: { chat?: { id?: number } } };
  };
  const b = u.callback_query;
  if (b?.id && b.data) {
    const chat = b.message?.chat?.id ?? b.from?.id;
    if (!chat) return null;
    return { chat: String(chat), texto: "", nombre: b.from?.first_name ?? "", boton: { id: b.id, datos: b.data } };
  }
  const m = u.message;
  if (!m?.chat?.id || !m.text) return null;
  return { chat: String(m.chat.id), texto: m.text, nombre: m.from?.first_name ?? "" };
}

export interface BotonTelegram {
  texto: string;
  datos: string;
}

/** Un mensaje de Telegram con botones (Aprobar / Rechazar). Nunca lanza. */
export async function enviarConBotones(canal: Canal, cred: Credenciales, chat: string, texto: string, botones: BotonTelegram[]): Promise<ResultadoEnvio> {
  if (canal.modo === "simulado" || canal.tipo !== "telegram") return { envio: "simulado" };
  if (!cred.token) return { envio: "fallido", error: "Falta el token del bot." };
  try {
    const r = await postJson(`https://api.telegram.org/bot${cred.token}/sendMessage`, {
      chat_id: chat,
      text: texto,
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: [botones.map((b) => ({ text: b.texto, callback_data: b.datos.slice(0, 64) }))] },
    });
    return r.ok ? { envio: "enviado" } : { envio: "fallido", error: errorDe(r.datos, r.status) };
  } catch (err) {
    return { envio: "fallido", error: err instanceof Error ? err.message.slice(0, 200) : "No se pudo conectar." };
  }
}

/** Le contesta a Telegram que el botón se recibió (quita el relojito). */
export async function responderBoton(canal: Canal, cred: Credenciales, botonId: string, texto: string): Promise<void> {
  if (canal.modo === "simulado" || !cred.token) return;
  await postJson(`https://api.telegram.org/bot${cred.token}/answerCallbackQuery`, { callback_query_id: botonId, text: texto.slice(0, 190) }).catch(() => null);
}

export const nuevoSecretoWebhook = () => token(18);
