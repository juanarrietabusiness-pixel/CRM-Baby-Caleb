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
import { MODELOS, MODELO_POR_DEFECTO } from "../bot/cerebro";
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
  whatsapp_qr: h`El puente QR es el servicio que sostiene WhatsApp Web. En el puente, ponga como destino la <b>dirección del webhook</b> de abajo; aquí, la dirección del puente y su clave. Es un canal alterno: WhatsApp puede bloquear el número.`,
  telegram: h`Cree un bot con <b>@BotFather</b> en Telegram y pegue aquí su token. Al pasarlo a «real» se engancha solo. Cada persona vincula su Telegram en Mi cuenta para recibir los avisos.`,
  prueba: h`Canal interno para probar el bot desde el panel. No sale a internet.`,
};

function tarjetaCanal(k: VistaCanal): Html {
  const estado = !k.activo ? insignia("Apagado", "dim") : k.ultimo_error ? insignia("Con error", "bad") : k.modo === "real" ? insignia("Real", "ok") : insignia("Simulado", "info");
  return h`<section class="tarjeta" id="canal-${k.id}">
    <div class="ficha-cabeza"><div class="acciones"><b>${k.nombre}</b> ${k.nombre !== k.tipo_texto ? h`<span class="apagado">${k.tipo_texto}</span>` : ""} ${estado}</div>
      <div class="acciones">
        <form method="post" action="/ajustes/conexiones/${k.id}/probar"><button class="btn">${ico("plug", 16)} Probar</button></form>
        <form method="post" action="/ajustes/conexiones/${k.id}/activo"><input type="hidden" name="activo" value="${k.activo ? "0" : "1"}"><button class="btn">${k.activo ? "Apagar canal" : "Encender canal"}</button></form>
      </div></div>
    ${k.ultimo_error ? aviso(k.ultimo_error, "bad") : ""}
    <p class="ayuda-texto">${COMO_SE_CONECTA[k.tipo]}</p>
    ${
      k.tipo !== "prueba"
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
        ${campo({ nombre: "horas_callado", etiqueta: "Horas que calla cuando responde una persona", tipo: "number", valor: a.horas_callado, inputmode: "numeric" })}
        ${campo({ nombre: "descripcion", etiqueta: "En una frase, qué hace su negocio", tipo: "textarea", valor: a.descripcion, ancho: true, ayuda: "El bot se presenta con esto. Sin precios: esos salen del catálogo." })}
        ${selector({ nombre: "proveedor", etiqueta: "Cerebro", opciones: [["simulado", "Simulado (sin IA, sin costo)"], ["anthropic", "Claude (Anthropic, con su llave)"]], valor: a.proveedor, ayuda: "El simulado contesta con las fichas tal cual y pasa a una persona lo que no sabe. Claude conversa, con su propia llave (unos pocos dólares al mes)." })}
        ${selector({ nombre: "modelo", etiqueta: "Modelo de Claude", opciones: MODELOS.map(([m, n]) => [m, n] as [string, string]), valor: a.modelo ?? MODELO_POR_DEFECTO })}
        ${campo({ nombre: "llave", etiqueta: "Llave de API de Anthropic", tipo: "password", placeholder: a.llave ? "•••••• (puesta; vacío la deja igual)" : "sk-ant-…", ancho: true, autocomplete: "off", ayuda: "Se crea en console.anthropic.com › API keys. Se guarda cifrada y nunca se vuelve a mostrar." })}
        ${a.llave ? h`<div class="campo ancho"><label class="check"><input type="checkbox" name="quitar_llave" value="1"> <span>Quitar la llave guardada</span></label></div>` : ""}
        <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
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
    ...(Number.isInteger(horas) && horas > 0 ? { horas_callado: horas } : {}),
    proveedor: txt(b, "proveedor"),
    modelo: txt(b, "modelo"),
    ...(txt(b, "llave") ? { llave: txt(b, "llave") } : {}),
    ...(marcado(b, "quitar_llave") ? { quitar_llave: true } : {}),
  });
  if (!r.ok) return pantalla(c, aviso(r.mensaje, "bad"));
  avisar(c, "Ajustes del bot guardados.");
  return ir(c, "/ajustes/conexiones");
});

conexiones.post("/ajustes/conexiones/recibe/:id", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "usuarios.recibe_conversaciones", { usuario_id: c.req.param("id"), recibe: marcado(b, "recibe") });
  avisar(c, r.ok ? "Guardado." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes/conexiones");
});

conexiones.post("/ajustes/conexiones/:id", async (c) => {
  const kid = c.req.param("id");
  const b = await formulario(c);
  const campos: Record<string, string> = {};
  for (const [k, v] of Object.entries(b)) if (k.startsWith("c_") && typeof v === "string") campos[k.slice(2)] = v;
  const r = await correrAccion(c, "canales.configurar", { id: kid, nombre: txt(b, "nombre"), modo: txt(b, "modo"), campos });
  const d = datosDe<{ modo: string; telegram?: string }>(r);
  if (!d) return pantalla(c, aviso(textoError(r), "bad"));
  avisar(c, d.telegram ?? (d.modo === "real" ? "Guardado en modo real. Pruébelo con «Probar»." : "Guardado en modo simulado."));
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
