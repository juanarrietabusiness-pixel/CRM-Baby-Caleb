import { Hono } from "hono";
import type { App, C } from "./comun";
import { avisar, correrAccion, datosDe, formulario, html, ir, marcado, textoError, txt } from "./comun";
import { h, ico, raw, type Html } from "../ui/html";
import { pagina } from "../ui/layout";
import { aviso, campo, cuando, insignia, interruptor, selector, vacio } from "../ui/componentes";
import { ErrorUsuario } from "../nucleo/errores";
import { todos } from "../nucleo/db";
import { moduloEncendido } from "../nucleo/empresa";
import { TIPOS_CANAL, type TipoCanal } from "../canales/conectores";
import { MODELOS, MODELO_POR_DEFECTO, saludoPorDefecto } from "../bot/cerebro";
import { ajustesBot } from "../bot/motor";

/**
 * Ajustes › Conexiones: los canales (WhatsApp por QR o por la API, Instagram,
 * Facebook, Telegram del equipo), el bot (trato, descripción y cerebro) y qué
 * vendedoras reciben conversaciones. Todo sin terminal.
 */
export const conexiones = new Hono<App>();

conexiones.use("/ajustes/conexiones", async (c, next) => {
  if (!["gerencia", "administrador"].includes(c.get("marco").usuario.rol)) throw new ErrorUsuario("Su rol no permite ver esta pantalla.", "prohibido");
  await next();
});
conexiones.use("/ajustes/conexiones/*", async (c, next) => {
  if (!["gerencia", "administrador"].includes(c.get("marco").usuario.rol)) throw new ErrorUsuario("Su rol no permite ver esta pantalla.", "prohibido");
  await next();
});

interface VistaCanal {
  id: string;
  tipo: TipoCanal;
  tipo_texto: string;
  nombre: string;
  modo: "simulado" | "real";
  activo: number;
  bot_activo: number;
  ultimo_evento_en: number | null;
  ultimo_error: string | null;
  webhook: string;
  token_verificacion: string;
  campos: { id: string; etiqueta: string; secreto?: boolean; ayuda?: string; puesto: boolean; valor?: string }[];
}

const COMO_SE_CONECTA: Record<TipoCanal, Html> = {
  whatsapp_api: h`En Meta for Developers › su app › WhatsApp › Configuración: pegue la <b>dirección del webhook</b> y el <b>token de verificación</b> de abajo y suscríbase a <span class="mono">messages</span>. Copie aquí el Phone number ID y un token permanente.`,
  facebook: h`En Meta for Developers › su app › Messenger › Configuración: pegue la <b>dirección del webhook</b> y el <b>token de verificación</b>, suscriba la página a <span class="mono">messages</span> y <span class="mono">message_echoes</span>. Copie aquí el ID de la página y su token.`,
  instagram: h`En Meta for Developers › su app › Instagram › Webhooks: pegue la <b>dirección del webhook</b> y el <b>token de verificación</b> y suscríbase a <span class="mono">messages</span>. Copie aquí el ID de la cuenta y el token.`,
  whatsapp_qr: h`No hay datos que copiar: el puente es parte del sistema. Toque <b>Escanear el QR</b> y escanéelo con el teléfono del negocio (WhatsApp › Dispositivos vinculados › Vincular un dispositivo). Es un canal alterno, no la API oficial: WhatsApp puede bloquear el número si se usa para mandar mucho de golpe.`,
  telegram: h`Cree un bot con <b>@BotFather</b> en Telegram y pegue aquí su token. Al pasarlo a «real» se engancha solo. Cada persona vincula su Telegram en Mi cuenta para recibir los avisos.`,
  prueba: h`Canal interno para probar el bot desde el panel. No sale a internet.`,
};

function tarjetaCanal(k: VistaCanal): Html {
  const estado = !k.activo ? insignia("Apagado", "dim") : k.ultimo_error ? insignia("Con error", "bad") : k.modo === "real" ? insignia("Real", "ok") : insignia("Simulado", "info");
  return h`<section class="tarjeta" id="canal-${k.id}">
    <div class="ficha-cabeza"><div class="acciones"><b>${k.nombre}</b> ${k.nombre !== k.tipo_texto ? h`<span class="apagado">${k.tipo_texto}</span>` : ""} ${estado}</div>
      <div class="acciones">
        ${k.tipo === "whatsapp_qr" ? h`<a class="btn btn-primario" href="/ajustes/conexiones/${k.id}/qr">${ico("qr-code", 16)} Escanear el QR</a>` : ""}
        <form method="post" action="/ajustes/conexiones/${k.id}/probar"><button class="btn">${ico("plug", 16)} Probar</button></form>
        <form method="post" action="/ajustes/conexiones/${k.id}/activo"><input type="hidden" name="activo" value="${k.activo ? "0" : "1"}"><button class="btn">${k.activo ? "Apagar canal" : "Encender canal"}</button></form>
      </div></div>
    ${k.ultimo_error ? aviso(k.ultimo_error, "bad") : ""}
    <p class="ayuda-texto">${COMO_SE_CONECTA[k.tipo]}</p>
    ${
      k.tipo !== "prueba" && k.tipo !== "whatsapp_qr"
        ? h`<div style="display:flex;flex-direction:column;gap:6px;margin:10px 0">
            <span class="etiqueta-sec">Dirección del webhook</span><div class="codigo">${k.webhook}</div>
            ${k.tipo === "whatsapp_api" || k.tipo === "facebook" || k.tipo === "instagram" ? h`<span class="etiqueta-sec">Token de verificación</span><div class="codigo">${k.token_verificacion}</div>` : ""}
            <span class="ayuda-texto">Último mensaje recibido: ${cuando(k.ultimo_evento_en)}</span>
          </div>`
        : ""
    }
    ${
      k.tipo !== "telegram" && k.tipo !== "prueba"
        ? h`<form method="post" action="/ajustes/conexiones/${k.id}/bot" style="margin:8px 0">${interruptor({ nombre: "encendido", marcado: !!k.bot_activo, etiqueta: k.bot_activo ? "El bot contesta en este canal" : "El bot no contesta aquí (solo personas)", extra: 'onchange="this.form.requestSubmit()"' })}<noscript><button class="btn">Guardar</button></noscript></form>`
        : ""
    }
    ${
      k.campos.length
        ? h`<details ${!k.campos.some((c) => c.puesto) ? raw("open") : ""}><summary class="btn" style="width:fit-content">${ico("settings", 16)} Datos de conexión</summary>
          <form method="post" action="/ajustes/conexiones/${k.id}" class="form" style="margin-top:12px" autocomplete="off">
            ${campo({ nombre: "nombre", etiqueta: "Nombre", valor: k.nombre, requerido: true })}
            ${selector({ nombre: "modo", etiqueta: "Modo", opciones: [["simulado", "Simulado (no sale a internet)"], ["real", "Real"]], valor: k.modo })}
            ${k.campos.map((c) =>
              campo({
                nombre: `c_${c.id}`,
                etiqueta: c.etiqueta,
                tipo: c.secreto ? "password" : "text",
                valor: c.secreto ? "" : (c.valor ?? ""),
                ...(c.secreto ? { placeholder: c.puesto ? "•••••• (puesto; vacío lo deja igual)" : "Pegue aquí" } : {}),
                ...(c.ayuda ? { ayuda: c.ayuda } : {}),
                autocomplete: "off",
                ancho: true,
              }),
            )}
            <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
          </form></details>`
        : ""
    }
  </section>`;
}

async function pantalla(c: C, extra?: Html): Promise<Response> {
  const marco = c.get("marco");
  const e = marco.empresa;
  const d = datosDe<{ canales: VistaCanal[] }>(await correrAccion(c, "canales.listar", {})) ?? { canales: [] };
  const a = ajustesBot(e);
  const vendedoras = await todos<{ id: string; nombre: string; recibe_conversaciones: number; telegram_chat_id: string | null }>(c.get("db"), "SELECT id, nombre, recibe_conversaciones, telegram_chat_id FROM usuarios WHERE rol = 'vendedor' AND activo = 1 ORDER BY nombre COLLATE NOCASE");
  const etiquetas = datosDe<{ nombre: string; n: number; sin_bot: number }[]>(await correrAccion(c, "etiquetas.listar", {})) ?? [];
  const crm = moduloEncendido(e, "crm");
  const yaHay = new Set(d.canales.map((k) => k.tipo));
  const cuerpo = h`${extra ?? ""}
    ${!crm ? aviso(h`El módulo <b>Chatbot y CRM</b> está apagado: los mensajes que lleguen no se contestan. Enciéndalo en <a href="/ajustes?app=crm">Ajustes › Chatbot y CRM</a>.`, "warn") : ""}
    <section class="tarjeta" aria-labelledby="t-canales"><div class="tarjeta-titulo" id="t-canales">${ico("plug", 18)} Canales</div>
      <p class="ayuda-texto">Cada canal empieza en modo simulado: puede probarlo sin que salga nada a internet. Cuando tenga los datos de Meta, Telegram o el puente QR, páselo a real.</p>
      <form method="post" action="/ajustes/conexiones/nuevo" style="display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end;margin-top:8px">
        ${selector({ nombre: "tipo", etiqueta: "Agregar un canal", opciones: TIPOS_CANAL.filter(([t]) => t !== "prueba" && !(t === "telegram" && yaHay.has("telegram"))).map(([t, n]) => [t, n] as [string, string]) })}
        <button class="btn btn-primario">${ico("plus", 16)} Agregar</button>
      </form>
    </section>
    ${d.canales.length ? d.canales.map(tarjetaCanal) : vacio("plug", "Todavía no hay canales", "Agregue WhatsApp, Instagram o Facebook arriba. Mientras tanto, puede probar el bot en Conversaciones › Probar el bot.")}
    <section class="tarjeta" aria-labelledby="t-bot"><div class="tarjeta-titulo" id="t-bot">${ico("bot", 18)} El bot</div>
      <form method="post" action="/ajustes/conexiones/bot" class="form" autocomplete="off">
        ${selector({ nombre: "trato", etiqueta: "Trato con el cliente", opciones: [["usted", "De usted"], ["tu", "De tú"]], valor: a.trato })}
        ${campo({ nombre: "horas_callado", etiqueta: "Horas que calla cuando responde una persona", tipo: "number", valor: a.horas_callado, inputmode: "numeric", ayuda: "Después de ese tiempo vuelve a contestar solo." })}
        ${campo({ nombre: "horas_volver", etiqueta: "Si nadie atiende, el bot la retoma a las (horas)", tipo: "number", valor: a.horas_volver, inputmode: "numeric", ayuda: "Cuenta desde lo último que hizo una persona en ese chat. 0: nunca la retoma solo." })}
        ${campo({ nombre: "espera_seg", etiqueta: "Segundos que espera antes de contestar", tipo: "number", valor: a.espera_seg, inputmode: "numeric", ayuda: "Si el cliente manda varios mensajes seguidos, contesta todo en uno. De 0 a 15." })}
        ${campo({ nombre: "descripcion", etiqueta: "En una frase, qué hace su negocio", tipo: "textarea", valor: a.descripcion, ancho: true, ayuda: "El bot se presenta con esto. Sin precios: esos salen del catálogo." })}
        ${campo({ nombre: "saludo", etiqueta: "Cómo se presenta cuando el cliente solo saluda", tipo: "textarea", valor: a.saludo, ancho: true, placeholder: saludoPorDefecto(e.nombre, a.trato), ayuda: "El bot devuelve el «Buen día» y sigue con esto. Termine con una pregunta y no ofrezca nada todavía. Vacío: el texto de siempre." })}
        ${selector({ nombre: "proveedor", etiqueta: "Cerebro", opciones: [["simulado", "Simulado (sin IA, sin costo)"], ["anthropic", "Claude (Anthropic, con su llave)"]], valor: a.proveedor, ayuda: "El simulado contesta con las fichas tal cual y pasa a una persona lo que no sabe. Claude conversa, con su propia llave (unos pocos dólares al mes)." })}
        ${selector({ nombre: "modelo", etiqueta: "Modelo de Claude", opciones: MODELOS.map(([m, n]) => [m, n] as [string, string]), valor: a.modelo ?? MODELO_POR_DEFECTO })}
        ${campo({ nombre: "llave", etiqueta: "Llave de API de Anthropic", tipo: "password", placeholder: a.llave ? "•••••• (puesta; vacío la deja igual)" : "sk-ant-…", ancho: true, autocomplete: "off", ayuda: "Se crea en console.anthropic.com › API keys. Se guarda cifrada y nunca se vuelve a mostrar." })}
        ${a.llave ? h`<div class="campo ancho"><label class="check"><input type="checkbox" name="quitar_llave" value="1"> <span>Quitar la llave guardada</span></label></div>` : ""}
        <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
      </form>
    </section>
    <section class="tarjeta" aria-labelledby="t-sinbot"><div class="tarjeta-titulo" id="t-sinbot">${ico("bot-off", 18)} Contactos sin bot</div>
      <p class="ayuda-texto">El bot no les contesta a los contactos que lleven una de estas etiquetas, tampoco a los que la reciban después. Sus mensajes siguen entrando a Conversaciones y avisan a quien atiende. Para uno solo, use el interruptor «El bot nunca le contesta» en su ficha o en la conversación. <a href="/contactos?filtro=sin_bot">Ver quiénes están sin bot</a>.</p>
      ${
        etiquetas.length
          ? h`<ul class="lista-simple" style="list-style:none;padding:0">${etiquetas.map(
              (t) => h`<li><form method="post" action="/ajustes/conexiones/etiqueta-sin-bot" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><input type="hidden" name="etiqueta" value="${t.nombre}">${interruptor({ nombre: "sin_bot", marcado: t.sin_bot === 1, etiqueta: t.nombre, extra: 'onchange="this.form.requestSubmit()"' })}<span class="ayuda-texto">${t.n === 1 ? "1 contacto" : `${t.n} contactos`}</span><noscript><button class="btn">Guardar</button></noscript></form></li>`,
            )}</ul>`
          : ""
      }
      <form method="post" action="/ajustes/conexiones/etiqueta-sin-bot" class="form" style="margin-top:8px">
        <input type="hidden" name="sin_bot" value="1">
        ${campo({ nombre: "etiqueta", etiqueta: "Nueva etiqueta sin bot", placeholder: "p. ej. Cliente fijo", requerido: true })}
        <div class="ancho"><button class="btn">${ico("plus", 16)} Agregar</button></div>
      </form>
    </section>
    <section class="tarjeta" aria-labelledby="t-vend"><div class="tarjeta-titulo" id="t-vend">${ico("users", 18)} Quién recibe conversaciones</div>
      <p class="ayuda-texto">Cuando el bot pasa un cliente a una persona, se lo da a la vendedora con menos conversaciones abiertas. Si nadie recibe, queda «sin asignar» y se avisa a Gerencia.</p>
      ${
        vendedoras.length
          ? h`<ul class="lista-simple" style="list-style:none;padding:0">${vendedoras.map(
              (v) => h`<li><form method="post" action="/ajustes/conexiones/recibe/${v.id}" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">${interruptor({ nombre: "recibe", marcado: !!v.recibe_conversaciones, etiqueta: v.nombre, extra: 'onchange="this.form.requestSubmit()"' })}${v.telegram_chat_id ? insignia("Telegram vinculado", "ok") : insignia("Sin Telegram", "dim")}<noscript><button class="btn">Guardar</button></noscript></form></li>`,
            )}</ul>`
          : h`<p class="ayuda-texto">No hay vendedoras activas. Agréguelas en <a href="/ajustes/usuarios">Usuarios</a> con el rol Vendedor.</p>`
      }
    </section>`;
  return html(c, pagina(marco, { titulo: "Conexiones", activo: "ajustes", ruta: "/ajustes/conexiones", migas: [{ etiqueta: "Ajustes", ruta: "/ajustes" }, { etiqueta: "Conexiones" }], cuerpo }));
}

conexiones.get("/ajustes/conexiones", (c) => pantalla(c));

conexiones.post("/ajustes/conexiones/nuevo", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "canales.crear", { tipo: txt(b, "tipo") });
  const d = datosDe<{ id: string }>(r);
  avisar(c, d ? "Canal agregado en modo simulado." : textoError(r), d ? "ok" : "bad");
  return ir(c, d ? `/ajustes/conexiones#canal-${d.id}` : "/ajustes/conexiones");
});

conexiones.post("/ajustes/conexiones/bot", async (c) => {
  const b = await formulario(c);
  const horas = Number(txt(b, "horas_callado"));
  const r = await correrAccion(c, "bot.ajustes", {
    trato: txt(b, "trato"),
    descripcion: txt(b, "descripcion") ?? "",
    ...(txt(b, "saludo") !== undefined ? { saludo: txt(b, "saludo") } : {}),
    ...(Number.isInteger(horas) && horas > 0 ? { horas_callado: horas } : {}),
    proveedor: txt(b, "proveedor"),
    modelo: txt(b, "modelo"),
    ...(txt(b, "llave") ? { llave: txt(b, "llave") } : {}),
    ...(marcado(b, "quitar_llave") ? { quitar_llave: true } : {}),
  });
  if (!r.ok) return pantalla(c, aviso(r.mensaje, "bad"));
  const entero = (k: string) => (/^\d+$/.test(txt(b, k) ?? "") ? { [k]: Number(txt(b, k)) } : {});
  const t = await correrAccion(c, "bot.atencion", { ...entero("horas_volver"), ...entero("espera_seg") });
  if (!t.ok) return pantalla(c, aviso("Los segundos de espera van de 0 a 15 y las horas, de 0 a 168. Lo demás sí se guardó.", "bad"));
  const g = datosDe<{ proveedor: string }>(r);
  avisar(c, g?.proveedor === "anthropic" ? "Guardado. El bot contesta con Claude." : "Guardado. El bot está en modo simulado (sin IA).");
  return ir(c, "/ajustes/conexiones");
});

conexiones.post("/ajustes/conexiones/etiqueta-sin-bot", async (c) => {
  const b = await formulario(c);
  const sinBot = marcado(b, "sin_bot");
  const etiqueta = txt(b, "etiqueta") ?? "";
  const r = await correrAccion(c, "etiquetas.sin_bot", { etiqueta, sin_bot: sinBot });
  avisar(c, r.ok ? (sinBot ? `Listo: el bot no les contesta a los de «${etiqueta}».` : `Listo: el bot vuelve a contestarles a los de «${etiqueta}».`) : textoError(r), r.ok ? "ok" : "bad");
  return ir(c, "/ajustes/conexiones#t-sinbot");
});

conexiones.post("/ajustes/conexiones/recibe/:id", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "usuarios.recibe_conversaciones", { usuario_id: c.req.param("id"), recibe: marcado(b, "recibe") });
  avisar(c, r.ok ? "Guardado." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes/conexiones");
});

// ── WhatsApp por código QR: escanear, reiniciar, desvincular ───────────────

interface VistaQr {
  canal: string;
  modo: "simulado" | "real";
  activo: boolean;
  mensaje: string | null;
  estado: {
    encendida: boolean;
    conexion: string;
    conectado: boolean;
    vinculadoComo: string | null;
    ultimoError: string | null;
    latido?: { ultimoEn: string | null; vencido: boolean; reiniciosForzados: number; ultimaConexionVista: string | null };
    credenciales?: { vinculado: boolean; credsActualizadaEn: string | null };
    contenedor?: { mensajesRecibidos?: number; respuestasDelTelefono?: number; propiosIgnorados?: number; ignoradosNoSonChat?: number; mensajesEnviados?: number };
    entregas?: { ok: number; fallidas: number; ultimaEn: string | null; ultimoEstadoDelOs: number | null };
  } | null;
  qr: { qr: string | null; edadMs?: number | null; estado?: string; ultimoError?: string | null } | null;
}

const CONEXION_TEXTO: Record<string, string> = {
  arrancando: "Arrancando…",
  "esperando-qr": "Esperando que escanee el código",
  conectada: "Conectado",
  cerrada: "Reconectando…",
  desvinculada: "Sin vincular",
  apagada: "Apagado",
};

/** Sólo el número, sin dispositivo ni servidor: `50760000000:7@s.whatsapp.net` → `+50760000000`. */
function numeroDe(jid: string | null): string {
  const n = (jid ?? "").split("@")[0]!.split(":")[0]!;
  return /^\d{7,15}$/.test(n) ? `+${n}` : n;
}

/** El bloque que se refresca solo cada 5 s mientras falta escanear. */
function bloqueQr(kid: string, d: VistaQr): Html {
  const est = d.estado;
  if (!est) return h`<div id="qr-bloque">${aviso(d.mensaje ?? "No se pudo leer el estado.", "warn")}</div>`;
  const refresco = !est.conectado ? raw(` hx-get="/ajustes/conexiones/${kid}/qr/bloque" hx-trigger="every 5s" hx-swap="outerHTML"`) : "";
  const tono = est.conectado ? "ok" : est.conexion === "esperando-qr" || est.conexion === "desvinculada" ? "warn" : "info";
  return h`<div id="qr-bloque"${refresco}>
    <p style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">${insignia(CONEXION_TEXTO[est.conexion] ?? est.conexion, tono)} ${est.conectado && est.vinculadoComo ? h`<b>${numeroDe(est.vinculadoComo)}</b>` : ""}</p>
    ${
      est.conectado
        ? h`<p class="ayuda-texto">Listo: lo que le escriban a este número llega a Conversaciones y el bot contesta según sus ajustes. Si contesta usted desde el teléfono, el bot se calla en esa conversación.</p>`
        : d.qr?.qr
          ? h`<ol class="ayuda-texto" style="padding-left:20px;margin:8px 0">
                <li>Abra WhatsApp en el teléfono del negocio.</li>
                <li>Toque <b>⋮</b> (Android) o <b>Configuración</b> (iPhone) › <b>Dispositivos vinculados</b> › <b>Vincular un dispositivo</b>.</li>
                <li>Apunte la cámara a este código.</li>
              </ol>
              <img src="${d.qr.qr}" alt="Código QR para vincular WhatsApp" width="320" height="320" style="width:min(100%,320px);height:auto;display:block;background:#fff;border-radius:12px;padding:8px">
              <p class="ayuda-texto">El código cambia solo cada pocos segundos; esta pantalla se actualiza sola.</p>`
          : h`<p class="ayuda-texto">${est.conexion === "arrancando" || est.conexion === "cerrada" ? "Preparando el código… aparece en unos segundos." : "Todavía no hay código. Si tarda más de un minuto, toque «Reiniciar el servicio»."}</p>`
    }
    ${est.ultimoError && !est.conectado ? h`<p class="ayuda-texto">Último aviso del puente: <span class="mono">${est.ultimoError}</span></p>` : ""}
  </div>`;
}

async function pantallaQr(c: C, extra?: Html): Promise<Response> {
  const marco = c.get("marco");
  const kid = c.req.param("id")!;
  const r = await correrAccion(c, "canales.qr_estado", { id: kid });
  const d = datosDe<VistaQr>(r);
  if (!d) throw new ErrorUsuario(textoError(r), "invalido");
  const encendido = d.modo === "real" && d.activo;
  const est = d.estado;
  const cuerpo = h`${extra ?? ""}
    <section class="tarjeta" aria-labelledby="t-qr"><div class="tarjeta-titulo" id="t-qr">${ico("qr-code", 18)} WhatsApp por código QR</div>
      ${
        encendido
          ? bloqueQr(kid, d)
          : h`<p class="ayuda-texto">${d.mensaje ?? ""} Al encenderlo, en unos segundos aparece aquí el código para escanear con el teléfono del negocio.</p>
              <form method="post" action="/ajustes/conexiones/${kid}/qr/encender"><button class="btn btn-primario">${ico("power", 16)} Encender WhatsApp</button></form>`
      }
    </section>
    ${
      encendido
        ? h`<section class="tarjeta" aria-labelledby="t-qr-acc"><div class="tarjeta-titulo" id="t-qr-acc">${ico("settings", 18)} Si algo no anda</div>
            <p class="ayuda-texto"><b>Reiniciar el servicio</b> levanta de nuevo lo que sostiene el WhatsApp. No hace falta volver a escanear: vuelve solo en menos de un minuto.</p>
            <form method="post" action="/ajustes/conexiones/${kid}/qr/reiniciar" style="margin-bottom:16px"><button class="btn">${ico("rotate-cw", 16)} Reiniciar el servicio</button></form>
            ${
              est?.credenciales?.vinculado || est?.conectado
                ? h`<p class="ayuda-texto"><b>Desvincular</b> cierra la sesión y borra sus credenciales: para volver hay que escanear un código nuevo. Sirve para cambiar de número.</p>
                  <form method="post" action="/ajustes/conexiones/${kid}/qr/desvincular" class="form">
                    <div class="campo ancho"><label class="check"><input type="checkbox" name="ok" value="1" required> <span>Entiendo que habrá que escanear un código nuevo</span></label></div>
                    <div class="ancho acciones"><button class="btn btn-peligro">${ico("unlink", 16)} Desvincular el número</button></div>
                  </form>`
                : ""
            }
            ${
              est?.latido
                ? h`<details style="margin-top:12px"><summary class="btn" style="width:fit-content">Diagnóstico</summary>
                    <ul class="ayuda-texto" style="padding-left:20px">
                      <li>Último latido del puente: ${est.latido.ultimoEn ? cuando(Date.parse(est.latido.ultimoEn)) : "todavía ninguno"}${est.latido.vencido ? h` ${insignia("vencido", "bad")}` : ""}</li>
                      <li>Última vez conectado: ${est.latido.ultimaConexionVista ? cuando(Date.parse(est.latido.ultimaConexionVista)) : "nunca"}</li>
                      <li>Reinicios automáticos: ${est.latido.reiniciosForzados}</li>
                      ${est.contenedor ? h`<li>Mensajes de clientes recibidos por WhatsApp (desde el último arranque): ${est.contenedor.mensajesRecibidos ?? 0}</li>
                      <li>Respuestas suyas desde el teléfono: ${est.contenedor.respuestasDelTelefono ?? 0} · Mensajes propios que no entran (del bot o escritos a usted mismo): ${est.contenedor.propiosIgnorados ?? 0}</li>` : ""}
                      ${est.entregas ? h`<li>Pasados a Conversaciones: ${est.entregas.ok}${est.entregas.fallidas ? h` · ${insignia(`${est.entregas.fallidas} sin entrar`, "bad")} (el sistema contestó ${est.entregas.ultimoEstadoDelOs || "nada"})` : ""}${est.entregas.ultimaEn ? h` · el último ${cuando(Date.parse(est.entregas.ultimaEn))}` : ""}</li>` : ""}
                      ${est.ultimoError ? h`<li>Último aviso del puente: <span class="mono">${est.ultimoError}</span></li>` : ""}
                    </ul>
                    <p class="ayuda-texto">Para probar, escríbale a este número <b>desde otro teléfono</b>: lo que se escribe desde el mismo número no entra como cliente.</p></details>`
                : ""
            }
          </section>`
        : ""
    }`;
  return html(
    c,
    pagina(marco, {
      titulo: "Escanear el QR",
      activo: "ajustes",
      ruta: "/ajustes/conexiones",
      migas: [{ etiqueta: "Ajustes", ruta: "/ajustes" }, { etiqueta: "Conexiones", ruta: "/ajustes/conexiones" }, { etiqueta: "WhatsApp (QR)" }],
      cuerpo,
    }),
  );
}

conexiones.get("/ajustes/conexiones/:id/qr", (c) => pantallaQr(c));

conexiones.get("/ajustes/conexiones/:id/qr/bloque", async (c) => {
  const kid = c.req.param("id");
  const d = datosDe<VistaQr>(await correrAccion(c, "canales.qr_estado", { id: kid }));
  c.header("Cache-Control", "no-store");
  return c.html(String(d ? bloqueQr(kid, d) : h`<div id="qr-bloque">${aviso("No se pudo leer el estado.", "warn")}</div>`));
});

conexiones.post("/ajustes/conexiones/:id/qr/encender", async (c) => {
  const kid = c.req.param("id");
  const r = await correrAccion(c, "canales.qr_encender", { id: kid });
  if (!r.ok) return pantallaQr(c, aviso(textoError(r), "bad"));
  avisar(c, "WhatsApp encendido. El código aparece en unos segundos.");
  return ir(c, `/ajustes/conexiones/${kid}/qr`);
});

conexiones.post("/ajustes/conexiones/:id/qr/reiniciar", async (c) => {
  const kid = c.req.param("id");
  const r = await correrAccion(c, "canales.qr_reiniciar", { id: kid });
  avisar(c, r.ok ? "Reiniciado. Vuelve en menos de un minuto, sin pedir código." : textoError(r), r.ok ? "ok" : "bad");
  return ir(c, `/ajustes/conexiones/${kid}/qr`);
});

conexiones.post("/ajustes/conexiones/:id/qr/desvincular", async (c) => {
  const kid = c.req.param("id");
  const b = await formulario(c);
  if (!marcado(b, "ok")) return pantallaQr(c, aviso("Marque la casilla para confirmar.", "warn"));
  const r = await correrAccion(c, "canales.qr_desvincular", { id: kid });
  avisar(c, r.ok ? "Número desvinculado. Escanee un código nuevo para volver a conectarlo." : textoError(r), r.ok ? "ok" : "bad");
  return ir(c, `/ajustes/conexiones/${kid}/qr`);
});

conexiones.post("/ajustes/conexiones/:id", async (c) => {
  const kid = c.req.param("id");
  const b = await formulario(c);
  const campos: Record<string, string> = {};
  for (const [k, v] of Object.entries(b)) if (k.startsWith("c_") && typeof v === "string") campos[k.slice(2)] = v;
  const r = await correrAccion(c, "canales.configurar", { id: kid, nombre: txt(b, "nombre"), modo: txt(b, "modo"), campos });
  const d = datosDe<{ modo: string; telegram?: string; whatsapp?: string }>(r);
  if (!d) return pantalla(c, aviso(textoError(r), "bad"));
  avisar(c, d.telegram ?? d.whatsapp ?? (d.modo === "real" ? "Guardado en modo real. Pruébelo con «Probar»." : "Guardado en modo simulado."));
  return ir(c, `/ajustes/conexiones#canal-${kid}`);
});

conexiones.post("/ajustes/conexiones/:id/probar", async (c) => {
  const kid = c.req.param("id");
  const r = await correrAccion(c, "canales.probar", { id: kid });
  const d = datosDe<{ ok: boolean; detalle: string }>(r);
  avisar(c, d ? d.detalle : textoError(r), d?.ok ? "ok" : "bad");
  return ir(c, `/ajustes/conexiones#canal-${kid}`);
});

conexiones.post("/ajustes/conexiones/:id/bot", async (c) => {
  const kid = c.req.param("id");
  const b = await formulario(c);
  const r = await correrAccion(c, "canales.bot", { id: kid, encendido: marcado(b, "encendido") });
  avisar(c, r.ok ? "Guardado." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/ajustes/conexiones#canal-${kid}`);
});

conexiones.post("/ajustes/conexiones/:id/activo", async (c) => {
  const kid = c.req.param("id");
  const b = await formulario(c);
  const r = await correrAccion(c, "canales.desactivar", { id: kid, activo: txt(b, "activo") === "1" });
  avisar(c, r.ok ? "Guardado." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/ajustes/conexiones#canal-${kid}`);
});
