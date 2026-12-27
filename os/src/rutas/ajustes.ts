import { Hono } from "hono";
import type { App, C } from "./comun";
import { marcado, avisar, correrAccion, datosDe, formulario, html, ir, rutaSegura, textoError, txt, valores } from "./comun";
import { h, ico, raw, type Html } from "../ui/html";
import { pagina, paginaSuelta } from "../ui/layout";
import { aviso, campo, casilla, cuando, insignia, interruptor, masOpciones, selector, vacio } from "../ui/componentes";
import { modulosDe } from "../nucleo/modulos";
import type { VistaModo } from "../acciones/empresa";
import { leerEmpresa, moduloEncendido, type Empresa } from "../nucleo/empresa";
import { hoyPanama } from "../nucleo/db";
import { ajustesAprobacion, gruposDe } from "../nucleo/aprobaciones";
import { ajustesFacturacion, ajustesVentas, frenoPuesto } from "../acciones/sistema";
import { NOMBRE_PROVEEDOR_FE, PROVEEDORES_FE } from "../fe/pac";
import { ErrorUsuario } from "../nucleo/errores";
import { DESCRIPCION_ROL, NOMBRE_ROL, ROLES, type Rol } from "../nucleo/roles";
import { empresaPorHost } from "../plataforma/tenencia";
import { logoDelFormulario } from "./inicio";
import { llavesPush } from "../acciones/avisos-equipo";
import { nombreEquipo } from "../seguridad/sesiones";
import { paletaGuardada } from "../acciones/marca";
import { paletaDePixeles, pixelesDeBase64 } from "../nucleo/paleta";
import { apoyoLogo, coloresDelLogo } from "../ui/marca";
import { codigosQueQuedan, nuevosCodigos } from "../seguridad/respaldo";
import { cajaCodigos, confirmarSecreto, pantallaActivar2fa, secretoEnEspera } from "./acceso";
import type { FilaUsuario, PorConfirmar } from "../acciones/administracion";
import type { FilaBitacora } from "../nucleo/bitacora";
import type { InfoRespaldo } from "../plataforma/respaldos";

export const ajustes = new Hono<App>();

function exigirRol(c: C, roles: readonly Rol[]): void {
  if (!roles.includes(c.get("marco").usuario.rol)) throw new ErrorUsuario("Su rol no permite ver esta pantalla.", "prohibido");
}

const MIGAS = (etiqueta: string) => [{ etiqueta: "Ajustes", ruta: "/ajustes" }, { etiqueta }];

/** El conector de claude.ai (OAuth) solo funciona por el dominio propio de la empresa. */
function conOAuth(c: C): boolean {
  return !!empresaPorHost(new URL(c.req.url).host);
}

export function urlMcp(c: C): string {
  const u = new URL(c.req.url);
  const propio = empresaPorHost(u.host);
  return `${u.protocol}//${u.host}${propio ? "" : `/e/${c.get("empresaReg").slug}`}/mcp`;
}

// ── General y una columna por app (estilo Odoo) ──────────────────────────
ajustes.get("/ajustes", async (c) => {
  exigirRol(c, ["gerencia", "administrador"]);
  const marco = c.get("marco");
  const e = marco.empresa;
  const app = c.req.query("app");
  const esAdmin = marco.usuario.rol === "administrador";
  const secciones = SECCIONES.filter((x) => esAdmin || !x.admin);
  const seccion = app ? undefined : secciones.find((x) => x.id === c.req.query("s"));
  const columnas = h`<nav class="ajustes-apps" aria-label="Ajustes">
    <a href="/ajustes" ${!app && !seccion ? raw('aria-current="page"') : ""}>${ico("settings", 16)} Todos los ajustes</a>
    <span class="etiqueta-sec">General</span>
    ${secciones.map((x) => h`<a href="/ajustes?s=${x.id}" ${seccion?.id === x.id ? raw('aria-current="page"') : ""}>${ico(x.icono, 16)} ${x.nombre}</a>`)}
    <span class="etiqueta-sec">Módulos</span>
    ${modulosDe(e.modo).filter((m) => !m.fijo).map((m) => h`<a href="/ajustes?app=${m.id}" ${app === m.id ? raw('aria-current="page"') : ""}>${ico(m.icono, 16)} ${m.nombre}<span class="estado ${moduloEncendido(e, m.id) ? "on" : ""}" aria-label="${moduloEncendido(e, m.id) ? "encendido" : "apagado"}"></span></a>`)}
  </nav>`;

  let contenido: Html;
  const m = app ? modulosDe(e.modo).find((x) => x.id === app) : undefined;
  if (m && !m.fijo) {
    const on = moduloEncendido(e, m.id);
    const posible = m.disponible && !(m.requiereProductos && e.modo === "servicios");
    contenido = h`<section class="tarjeta" style="display:flex;flex-direction:column;gap:14px">
      <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;justify-content:space-between">
        <div style="display:flex;align-items:center;gap:10px">${ico(m.icono, 22)}<h2 style="font-size:18px;font-weight:700">${m.nombre}</h2>${m.disponible ? "" : insignia(`Llega en la fase ${m.fase}`, "dim")}</div>
        <form method="post" action="/ajustes/modulo/${m.id}" hx-trigger="change">
          ${interruptor({ nombre: "encendido", marcado: on, etiqueta: on ? "Encendido" : "Apagado", deshabilitado: !posible || !esAdmin, extra: 'onchange="this.form.requestSubmit()"' })}
          <noscript><button class="btn">Guardar</button></noscript>
        </form>
      </div>
      <p class="ayuda-texto">${m.descripcion}</p>
      ${!m.disponible ? aviso(`Este módulo todavía no está construido. Cuando llegue la fase ${m.fase}, se enciende aquí mismo.`, "info") : ""}
      ${m.requiereProductos && e.modo === "servicios" ? aviso("Solo aplica si la empresa vende productos. Cambie el modo en Ajustes › Su negocio.", "warn") : ""}
      ${!esAdmin ? h`<p class="ayuda-texto">Solo un administrador enciende o apaga módulos.</p>` : ""}
      <p class="ayuda-texto">Apagado, desaparece del menú, del Inicio, de MCP y del agente. Sus datos se quedan guardados.</p>
    </section>
    ${on ? ajustesDeApp(m.id, e) : ""}`;
  } else {
    contenido = seccion ? seccionGeneral(c, seccion.id) : portadaAjustes(c, secciones);
  }
  const donde = m ? m.nombre : seccion?.nombre;
  const cuerpo = h`<div class="ajustes${donde ? "" : " portada"}" data-avz-zona>${columnas}<div style="display:flex;flex-direction:column;gap:18px;min-width:0">${contenido}</div></div>`;
  return html(c, pagina(marco, { titulo: donde ?? "Ajustes", activo: "ajustes", ruta: "/ajustes", migas: donde ? MIGAS(donde) : [{ etiqueta: "Ajustes" }], cuerpo }));
});

/** Los ajustes generales, en pantallas cortas: cada una es una sola cosa. */
interface Seccion { id: "negocio" | "marca" | "menu" | "seguridad" | "aprobaciones" | "cierre" | "freno" | "ia"; nombre: string; icono: string; que: string; admin?: boolean }
const SECCIONES: readonly Seccion[] = [
  { id: "negocio", nombre: "Su negocio", icono: "building-2", que: "Nombre, RUC, teléfono y qué vende" },
  { id: "marca", nombre: "Marca", icono: "palette", que: "Su logo y su color" },
  { id: "menu", nombre: "Modo fácil o avanzado", icono: "layout-grid", que: "Cuánto se ve en cada pantalla", admin: true },
  { id: "seguridad", nombre: "Seguridad", icono: "shield-check", que: "Cuándo se cierra la sesión", admin: true },
  { id: "aprobaciones", nombre: "Qué pide aprobación", icono: "badge-check", que: "Lo que la IA no hace sin su permiso", admin: true },
  { id: "cierre", nombre: "Cierre de mes", icono: "lock", que: "Que nadie cambie un mes ya cerrado" },
  { id: "freno", nombre: "Freno de emergencia", icono: "octagon-alert", que: "Parar la IA de golpe" },
  { id: "ia", nombre: "Conectar Claude", icono: "plug", que: "Manejar el sistema desde Claude u otra IA" },
];
const OTRAS: readonly { ruta: string; nombre: string; icono: string; que: string; modulo?: string }[] = [
  { ruta: "/ajustes/usuarios", nombre: "Usuarios", icono: "users", que: "Quién entra y qué puede hacer" },
  { ruta: "/ajustes/conexiones", nombre: "Conexiones", icono: "message-circle", que: "WhatsApp, Instagram, Telegram y la IA" },
  { ruta: "/ajustes/factura-electronica", nombre: "Factura electrónica", icono: "receipt-text", que: "Facturar ante la DGI", modulo: "facturacion" },
  { ruta: "/ajustes/numeracion", nombre: "Numeración", icono: "list-ordered", que: "En qué número va cada documento", modulo: "facturacion" },
  { ruta: "/ajustes/cuenta", nombre: "Mi cuenta", icono: "user", que: "Apariencia, avisos, contraseña y llaves" },
  { ruta: "/ajustes/respaldos", nombre: "Respaldos", icono: "database", que: "La copia de cada noche" },
  { ruta: "/ajustes/bitacora", nombre: "Bitácora", icono: "history", que: "Quién hizo qué, y cuándo" },
  { ruta: "/soporte", nombre: "Soporte", icono: "life-buoy", que: "Pedir ayuda" },
];

function portadaAjustes(c: C, secciones: readonly Seccion[]): Html {
  const e = c.get("marco").empresa;
  // En modo fácil, lo de todos los días; lo demás, detrás de «Ver todos los ajustes».
  const DIARIO = new Set(["/ajustes?s=negocio", "/ajustes?s=marca", "/ajustes?s=menu", "/ajustes/usuarios", "/ajustes/conexiones", "/soporte"]);
  const ficha = (ruta: string, icono: string, nombre: string, que: string, extra: Html | string = "") => h`<a class="ajuste-ficha ${DIARIO.has(ruta) ? "" : "avz"}" href="${ruta}">${ico(icono, 20)}<span><b>${nombre}</b><small>${que}</small></span>${extra}</a>`;
  const grupo = (titulo: string, dentro: Html[], avz = false) => h`<section class="${avz ? "avz" : ""}"><h2 class="etiqueta-sec" style="margin-bottom:10px">${titulo}</h2><div class="ajuste-fichas">${dentro}</div></section>`;
  return h`${frenoPuesto(e) ? aviso(h`El <b>freno de emergencia</b> está puesto: la IA solo puede leer. <a href="/ajustes?s=freno">Quitarlo</a>`, "bad") : ""}
    ${grupo("Lo de su negocio", secciones.map((x) => ficha(`/ajustes?s=${x.id}`, x.icono, x.nombre, x.que)))}
    ${grupo("Personas, conexiones y registros", OTRAS.filter((x) => !x.modulo || moduloEncendido(e, x.modulo)).map((x) => ficha(x.ruta, x.icono, x.nombre, x.que)))}
    ${grupo("Módulos: encender y apagar", modulosDe(e.modo).filter((m) => !m.fijo).map((m) => ficha(`/ajustes?app=${m.id}`, m.icono, m.nombre, moduloEncendido(e, m.id) ? "Encendido" : "Apagado", h`<span class="estado ${moduloEncendido(e, m.id) ? "on" : ""}" aria-hidden="true"></span>`)), true)}
    <div class="solo-facil">${masOpciones("Ver todos los ajustes", "seguridad, numeración, módulos…")}</div>`;
}

function seccionGeneral(c: C, cual: Seccion["id"]): Html {
  const marco = c.get("marco");
  const e = marco.empresa;
  const esAdmin = marco.usuario.rol === "administrador";
  switch (cual) {
    case "negocio":
      return h`<section class="tarjeta" aria-labelledby="t-datos">
      <div class="tarjeta-titulo" id="t-datos">${ico("building-2", 18)} Datos de la empresa</div>
      <form method="post" action="/ajustes/datos" class="form">
        ${campo({ nombre: "nombre", etiqueta: "Nombre del negocio", valor: e.nombre, requerido: true, ancho: true })}
        ${campo({ nombre: "ruc", etiqueta: "RUC", valor: e.ruc })}
        ${campo({ nombre: "dv", etiqueta: "DV", valor: e.dv })}
        ${campo({ nombre: "telefono", etiqueta: "Teléfono", valor: e.telefono, tipo: "tel" })}
        ${campo({ nombre: "correo", etiqueta: "Correo", valor: e.correo, tipo: "email" })}
        ${campo({ nombre: "direccion", etiqueta: "Dirección", valor: e.direccion, ancho: true })}
        <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
      </form>
    </section>
    <section class="tarjeta" aria-labelledby="t-modo">
      <div class="tarjeta-titulo" id="t-modo">${ico("shapes", 18)} ¿Qué vende?</div>
      <form method="post" action="/ajustes/modo" style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end">
        ${selector({ nombre: "modo", etiqueta: "Modo de la empresa", opciones: [["servicios", "Solo servicios"], ["productos", "Solo productos"], ["ambos", "Productos y servicios"]], valor: e.modo, ayuda: "Todo el sistema se adapta: el menú, los textos y el bot. Antes de cambiar le decimos qué se va a esconder." })}
        ${esAdmin ? h`<button class="btn btn-primario">Cambiar</button>` : h`<span class="ayuda-texto">Solo un administrador lo cambia.</span>`}
      </form>
    </section>`;
    case "marca":
      return h`<section class="tarjeta" aria-labelledby="t-marca">
      <div class="tarjeta-titulo" id="t-marca">${ico("palette", 18)} Marca</div>
      <form method="post" action="/ajustes/marca" class="form" enctype="multipart/form-data" hx-boost="false">
        <div class="campo"><label for="f-logo">Logo (PNG, JPG, SVG o WEBP, hasta 1 MB)</label><input id="f-logo" type="file" name="logo" accept="image/png,image/jpeg,image/svg+xml,image/webp" data-colores-logo></div>
        ${campo({ nombre: "color_acento", etiqueta: "Color principal", valor: e.color_acento, tipo: "color", ayuda: "Botones y resaltados. El texto encima se ajusta solo para que se lea. Al escoger un logo, le proponemos el color sacado de él." })}
        ${apoyoLogo()}
        <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar marca</button>${e.logo_archivo ? h`<img src="/archivos/logo" alt="Logo actual" style="height:40px;border-radius:8px">` : ""}</div>
      </form>
      ${coloresDelLogo(paletaGuardada(e), e.color_acento, "/ajustes?s=marca")}
    </section>`;
    case "menu":
      return h`<section class="tarjeta" id="menu" aria-labelledby="t-menu">
      <div class="tarjeta-titulo" id="t-menu">${ico("layout-grid", 18)} Modo fácil o avanzado</div>
      <p class="ayuda-texto">Es como entra todo su equipo. El modo fácil deja en cada pantalla lo de todos los días y guarda lo demás detrás de «Más opciones»; no apaga nada. Cada persona puede cambiar el suyo en el menú de su cuenta, y quien lleva los libros siempre ve todo.</p>
      <div class="acciones" style="align-items:flex-end">
        <form method="post" action="/ajustes/menu" class="acciones" style="align-items:flex-end">
          ${selector({ nombre: "menu", etiqueta: "Modo del negocio", opciones: [["sencillo", "Fácil: lo esencial en cada pantalla"], ["completo", "Avanzado: todo a la vista"]], valor: e.ajustes.menu?.estilo === "completo" ? "completo" : "sencillo", ayuda: "No apaga nada: solo cambia lo que se ve de entrada." })}
          <button class="btn btn-primario">Cambiar</button></form>
        ${e.ajustes.primeros_pasos?.ocultos ? h`<form method="post" action="/primeros-pasos/mostrar"><button class="btn">${ico("list-checks", 16)} Volver a mostrar los primeros pasos</button></form>` : ""}
      </div>
    </section>`;
    case "seguridad":
      return h`<section class="tarjeta" aria-labelledby="t-seg">
      <div class="tarjeta-titulo" id="t-seg">${ico("shield-check", 18)} Seguridad</div>
      <form method="post" action="/ajustes/seguridad" style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end">
        ${campo({ nombre: "inactividad_min", etiqueta: "Cerrar la sesión tras (minutos sin uso)", valor: String((e.ajustes.seguridad as { inactividad_min?: number } | undefined)?.inactividad_min ?? 30), tipo: "number", extra: 'min="5" max="240"' })}
        <button class="btn btn-primario">Guardar</button>
      </form>
      <ul class="requisitos" style="margin-top:12px">
        <li>${ico("check", 16)} Gerencia y Administración entran con verificación en dos pasos (obligatoria).</li>
        <li>${ico("check", 16)} 5 contraseñas malas seguidas bloquean la cuenta 15 minutos.</li>
        <li>${ico("check", 16)} Las llaves de las conexiones se guardan cifradas.</li>
        <li>${ico("check", 16)} Respaldo diario comprobado, y la base guarda 30 días para volver atrás.</li>
      </ul>
    </section>`;
    case "aprobaciones":
      return h`<section class="tarjeta" aria-labelledby="t-aprob">
      <div class="tarjeta-titulo" id="t-aprob">${ico("badge-check", 18)} Qué pide aprobación</div>
      <p class="ayuda-texto">Cuando lo pide el agente, una llave de MCP o el asistente de Telegram, lo marcado queda <b>por confirmar</b> hasta que Gerencia lo apruebe aquí o con un botón en Telegram, y queda en la bitácora. Lo que hace una persona en el panel no pide aprobación. Facturas, cobros, pagos de planilla y mensajes a clientes la piden siempre.</p>
      <form method="post" action="/ajustes/aprobaciones" class="form">
        ${gruposDe(e.modo).map((g) => h`<div class="ancho">${interruptor({ nombre: g.id, marcado: ajustesAprobacion(e)[g.id], etiqueta: g.titulo })}<p class="ayuda-texto">${g.detalle}</p></div>`)}
        <div class="ancho"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
      </form>
    </section>`;
    case "cierre":
      return h`<section class="tarjeta" aria-labelledby="t-cierre">
      <div class="tarjeta-titulo" id="t-cierre">${ico("lock", 18)} Cierre de mes</div>
      <p class="ayuda-texto">${e.fecha_bloqueo ? h`Cerrado hasta el <b>${e.fecha_bloqueo}</b>: lo de esa fecha o antes ya no se crea, emite, anula ni corrige.` : "Ningún periodo cerrado todavía."} Antes de cerrar, emita o descarte los borradores y confirme los pagos de ese mes.</p>
      <form method="post" action="/ajustes/cierre" style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end">
        ${campo({ nombre: "hasta", etiqueta: "Cerrar hasta (último día)", tipo: "date", valor: ultimoDiaMesPasado() })}
        ${campo({ nombre: "motivo", etiqueta: "Motivo (solo para reabrir)", placeholder: "Opcional" })}
        <button class="btn btn-primario">${ico("lock", 16)} Cerrar</button>
      </form>
    </section>`;
    case "freno":
      return h`<section class="tarjeta" aria-labelledby="t-freno" style="${frenoPuesto(e) ? "border-color:var(--bad)" : ""}">
      <div class="tarjeta-titulo" id="t-freno">${ico("octagon-alert", 18)} Freno de emergencia</div>
      <p class="ayuda-texto">${frenoPuesto(e) ? h`<b style="color:var(--bad)">El freno está puesto.</b> El agente y las llaves de MCP solo pueden leer.` : "Si algo raro pasa con el agente o una llave, póngalo: el agente y MCP quedan solo leyendo hasta que una persona lo quite."}</p>
      <form method="post" action="/ajustes/freno" class="acciones"><input type="hidden" name="puesto" value="${frenoPuesto(e) ? "0" : "1"}">
        <button class="btn ${frenoPuesto(e) ? "btn-primario" : "btn-peligro"}">${frenoPuesto(e) ? "Quitar el freno" : "Poner el freno"}</button></form>
    </section>`;
    case "ia":
      return h`<section class="tarjeta" aria-labelledby="t-mcp">
      <div class="tarjeta-titulo" id="t-mcp">${ico("plug", 18)} Conectar Claude u otra IA (MCP)</div>
      <p class="ayuda-texto">Todo lo que se hace en estas pantallas también se puede hacer por MCP, con los permisos de quien crea la llave.</p>
      <p><span class="etiqueta-sec">Dirección de MCP</span><br><code class="mono" style="word-break:break-all">${urlMcp(c)}</code></p>
      <a class="btn" href="/ajustes/cuenta#llaves">${ico("key-round", 16)} Crear una llave</a>
    </section>`;
  }
}

function ultimoDiaMesPasado(): string {
  const hoy = hoyPanama();
  const d = new Date(`${hoy.slice(0, 7)}-01T12:00:00Z`);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
}

export const IMPUESTO_DEFECTO: [string, string][] = [["itbms7", "ITBMS 7 %"], ["exento", "Sin ITBMS (exento)"], ["itbms10", "ITBMS 10 %"], ["itbms15", "ITBMS 15 %"]];
export const MONEDAS: [string, string][] = [["USD", "$ (dólares)"], ["PAB", "B/. (balboas)"]];

/** Los ajustes propios de cada app, debajo de su interruptor. */
function ajustesDeApp(id: string, e: Empresa): Html {
  if (id === "ventas") {
    const a = ajustesVentas(e);
    return h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("handshake", 18)} Ventas</div>
      <form method="post" action="/ajustes/ventas" class="form">
        ${campo({ nombre: "descuento_max", etiqueta: "Descuento máximo sin Gerencia (%)", valor: String(a.descuento_max), inputmode: "decimal", ayuda: "Un vendedor o el bot no pueden pasar de aquí. Gerencia sí." })}
        ${campo({ nombre: "dias_validez", etiqueta: "Días que vale una cotización", valor: String(a.dias_validez), inputmode: "numeric" })}
        <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
      </form></section>`;
  }
  if (id === "facturacion") {
    const a = ajustesFacturacion(e);
    return h`<section class="tarjeta"><div class="tarjeta-titulo">${ico("receipt-text", 18)} Facturación</div>
      <form method="post" action="/ajustes/facturacion" class="form">
        ${campo({ nombre: "dias_credito", etiqueta: "Días para pagar (por defecto)", valor: String(a.dias_credito), inputmode: "numeric" })}
        ${campo({ nombre: "datos_pago", etiqueta: "Cómo le pagan (sale en cada factura)", valor: a.datos_pago, tipo: "textarea", ancho: true, placeholder: "Banco, tipo y número de cuenta, a nombre de…, Yappy…" })}
        ${selector({ nombre: "impuesto", etiqueta: "Lo que vende lleva", opciones: IMPUESTO_DEFECTO, valor: a.impuesto, ayuda: "Lo que ya creó no cambia; vale para lo nuevo." })}
        ${selector({ nombre: "moneda", etiqueta: "El dinero se escribe", opciones: MONEDAS, valor: e.moneda, ayuda: "En sus facturas y cotizaciones. Un dólar y un balboa valen lo mismo." })}
        ${campo({ nombre: "pie", etiqueta: "Pie de la factura", valor: a.pie, tipo: "textarea", ancho: true })}
        <div class="ancho">${interruptor({ nombre: "recordar", marcado: a.recordar, etiqueta: "Prepararme cada mañana los recordatorios de lo vencido (no sale nada sin su aprobación)" })}</div>
        ${campo({ nombre: "recordar_cada", etiqueta: "Volver a recordarle al mismo cliente cada (días)", valor: String(a.recordar_cada), inputmode: "numeric" })}
        <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
      </form>
      <p><a class="btn" href="/ajustes/numeracion">${ico("list-ordered", 16)} En qué número va</a></p>
      <p class="ayuda-texto">Sin CUFE de la DGI, cada documento sale como <b>comprobante</b>, con su número sin huecos. <a href="/ajustes/factura-electronica">Factura electrónica (Factura Fácil o The Factory HKA)</a>.</p>
    </section>`;
  }
  return h``;
}

ajustes.post("/ajustes/ventas", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "ventas.ajustes", { descuento_max: Number(txt(b, "descuento_max")), dias_validez: Number(txt(b, "dias_validez")) });
  avisar(c, r.ok ? "Ajustes de ventas guardados." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes?app=ventas");
});

ajustes.post("/ajustes/facturacion", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "facturacion.ajustes", { dias_credito: Number(txt(b, "dias_credito")), datos_pago: txt(b, "datos_pago") ?? "", pie: txt(b, "pie") ?? "", ...(txt(b, "impuesto") ? { impuesto: txt(b, "impuesto") } : {}), recordar: marcado(b, "recordar"), ...(Number(txt(b, "recordar_cada")) ? { recordar_cada: Number(txt(b, "recordar_cada")) } : {}) });
  if (r.ok && txt(b, "moneda") && txt(b, "moneda") !== c.get("marco").empresa.moneda) await correrAccion(c, "empresa.actualizar", { moneda: txt(b, "moneda") });
  avisar(c, r.ok ? "Ajustes de facturación guardados." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes?app=facturacion");
});

ajustes.post("/ajustes/cierre", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "periodo.cerrar", { hasta: txt(b, "hasta") ?? "", ...(txt(b, "motivo") ? { motivo: txt(b, "motivo") } : {}) });
  avisar(c, r.ok ? `Periodo cerrado hasta el ${String((r as { datos: { fecha_bloqueo: string } }).datos.fecha_bloqueo)}.` : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes?s=cierre");
});

ajustes.post("/ajustes/freno", async (c) => {
  const b = await formulario(c);
  const puesto = txt(b, "puesto") === "1";
  const r = await correrAccion(c, "sistema.freno", { puesto });
  avisar(c, r.ok ? (puesto ? "Freno puesto: el agente y MCP solo leen." : "Freno quitado.") : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes?s=freno");
});

ajustes.post("/ajustes/modulo/:id", async (c) => {
  const mid = c.req.param("id");
  const b = await formulario(c);
  const r = await correrAccion(c, "modulos.cambiar", { modulo: mid, encendido: txt(b, "encendido") === "1" });
  avisar(c, r.ok ? (txt(b, "encendido") === "1" ? "Módulo encendido." : "Módulo apagado. Sus datos siguen guardados.") : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, `/ajustes?app=${encodeURIComponent(mid)}`);
});

ajustes.post("/ajustes/datos", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "empresa.actualizar", {
    nombre: txt(b, "nombre"), ruc: txt(b, "ruc") ?? "", dv: txt(b, "dv") ?? "", telefono: txt(b, "telefono") ?? "",
    direccion: txt(b, "direccion") ?? "", ...(txt(b, "correo") ? { correo: txt(b, "correo") } : {}),
  });
  avisar(c, r.ok ? "Datos guardados." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes?s=negocio");
});

ajustes.post("/ajustes/marca", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "empresa.actualizar", { color_acento: txt(b, "color_acento") });
  if (!r.ok) { avisar(c, r.mensaje, "bad"); return ir(c, "/ajustes?s=marca"); }
  const logo = b.logo;
  if (logo instanceof File && logo.size > 0) {
    if (!["gerencia", "administrador"].includes(c.get("marco").usuario.rol)) throw new ErrorUsuario("Su rol no permite cambiar el logo.", "prohibido");
    const m = await logoDelFormulario(c, logo, txt(b, "pixeles_logo"));
    if (m) { avisar(c, m, "bad"); return ir(c, "/ajustes?s=marca"); }
  }
  avisar(c, "Marca guardada.");
  return ir(c, "/ajustes?s=marca");
});

// Los colores de un logo recién escogido, antes de guardarlo (lo pide os.js).
ajustes.post("/ajustes/marca/colores", async (c) => {
  exigirRol(c, ["gerencia", "administrador"]);
  const px = pixelesDeBase64(txt(await formulario(c), "pixeles"));
  if (!px) return c.json({ colores: [], propuesto: null }, 422);
  return c.json(paletaDePixeles(px));
});

ajustes.post("/ajustes/marca/usar", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "marca.usar_color_del_logo", { color: txt(b, "color") });
  avisar(c, r.ok ? "Listo: el panel ya usa ese color." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, rutaSegura(txt(b, "volver"), "/ajustes?s=marca"));
});

ajustes.post("/ajustes/modo", async (c) => {
  const b = await formulario(c);
  const modo = txt(b, "modo");
  const v = datosDe<VistaModo>(await correrAccion(c, "empresa.ver_cambio_de_modo", { modo }));
  if (v?.cambia && v.se_esconde.length && txt(b, "seguro") !== "1") return ir(c, `/ajustes/modo?a=${v.a}`);
  const r = await correrAccion(c, "empresa.cambiar_modo", { modo });
  avisar(c, r.ok ? "Listo: el sistema ya habla como su negocio." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes?s=negocio");
});

// Antes de cambiar de giro: qué se esconde, qué aparece y qué se queda por fuera.
ajustes.get("/ajustes/modo", async (c) => {
  exigirRol(c, ["administrador"]);
  const v = datosDe<VistaModo>(await correrAccion(c, "empresa.ver_cambio_de_modo", { modo: c.req.query("a") }));
  if (!v) return ir(c, "/ajustes?s=negocio");
  const lista = (t: string, icono: string, x: string[]) => (x.length ? h`<div><b>${ico(icono, 16)} ${t}</b><ul class="lista-simple">${x.map((y) => h`<li>${y}</li>`)}</ul></div>` : "");
  const cuerpo = h`<section class="tarjeta" style="max-width:760px;display:flex;flex-direction:column;gap:14px">
    <h2 style="font-size:18px;font-weight:700">Pasar a: ${v.a_texto}</h2>
    ${lista("Se esconde", "eye-off", v.se_esconde)}${lista("Aparece", "eye", v.aparece)}
    ${v.articulos_fuera ? aviso(h`Quedan por fuera <b>${v.articulos_fuera}</b> de su catálogo${v.ejemplos.length ? `: ${v.ejemplos.join(", ")}${v.articulos_fuera > v.ejemplos.length ? "…" : ""}` : ""}. No salen en facturas nuevas ni en el bot.`, "warn") : ""}
    ${v.igualas_activas ? aviso(h`Tiene <b>${v.igualas_activas}</b> ${v.igualas_activas === 1 ? "iguala activa" : "igualas activas"}: <b>dejan de facturarse</b> mientras esté en este modo.`, "bad") : ""}
    <p class="ayuda-texto">Nada se borra. Si vuelve al modo de antes, todo aparece otra vez igual.</p>
    <form method="post" action="/ajustes/modo" class="acciones"><input type="hidden" name="modo" value="${v.a}"><input type="hidden" name="seguro" value="1"><a class="btn" href="/ajustes?s=negocio">Dejarlo como está</a><button class="btn btn-primario">Sí, cambiar</button></form>
  </section>`;
  return html(c, pagina(c.get("marco"), { titulo: "Cambiar lo que vende", activo: "ajustes", ruta: "/ajustes", migas: [{ etiqueta: "Ajustes", ruta: "/ajustes" }, { etiqueta: "Lo que vende" }], cuerpo }));
});

ajustes.post("/ajustes/menu", async (c) => {
  const r = await correrAccion(c, "empresa.menu", { menu: txt(await formulario(c), "menu") });
  avisar(c, r.ok ? "Menú cambiado." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes?s=menu");
});

ajustes.post("/ajustes/seguridad", async (c) => {
  const r = await correrAccion(c, "seguridad.ajustar", { inactividad_min: Number(txt(await formulario(c), "inactividad_min")) });
  avisar(c, r.ok ? "Seguridad guardada." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes?s=seguridad");
});

ajustes.post("/ajustes/aprobaciones", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "aprobaciones.ajustar", Object.fromEntries(gruposDe(c.get("marco").empresa.modo).map((g) => [g.id, txt(b, g.id) === "1"])));
  avisar(c, r.ok ? "Guardado: así se aprueba desde ahora." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes?s=aprobaciones");
});

// ── Usuarios ─────────────────────────────────────────────────────────────
ajustes.get("/ajustes/usuarios", async (c) => {
  exigirRol(c, ["gerencia", "administrador"]);
  const marco = c.get("marco");
  const esAdmin = marco.usuario.rol === "administrador";
  const us = datosDe<FilaUsuario[]>(await correrAccion(c, "usuarios.listar", {})) ?? [];
  const nuevo = esAdmin
    ? h`<details class="tarjeta" ${us.length <= 1 ? raw("open") : ""}>
        <summary style="cursor:pointer;min-height:44px;display:flex;align-items:center;gap:8px;font-weight:600">${ico("user-plus", 18)} Agregar usuario</summary>
        <form method="post" action="/ajustes/usuarios" class="form" style="margin-top:12px">
          ${campo({ nombre: "nombre", etiqueta: "Nombre", requerido: true })}
          ${campo({ nombre: "correo", etiqueta: "Correo (con el que entra)", tipo: "email", requerido: true, autocomplete: "off" })}
          ${selector({ nombre: "rol", etiqueta: "Puesto", opciones: ROLES.map((r) => [r, NOMBRE_ROL[r]] as [string, string]), valor: "vendedor", ayuda: ROLES.map((r) => `${NOMBRE_ROL[r]}: ${DESCRIPCION_ROL[r]}`).join(" · ") })}
          <div class="ancho acciones"><button class="btn btn-primario">${ico("plus", 16)} Crear</button><span class="ayuda-texto">Se genera una contraseña temporal que se ve una sola vez. Un agente (IA) no tiene contraseña: entra con llave.</span></div>
        </form>
      </details>`
    : "";
  const tabla = h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
    <thead><tr><th>Nombre</th><th>Correo</th><th>Puesto</th><th>2 pasos</th><th>Último ingreso</th>${esAdmin ? h`<th></th>` : ""}</tr></thead>
    <tbody>${us.map(
      (u) => h`<tr>
        <td data-label=""><b>${u.nombre}</b> ${u.activo ? "" : insignia("Desactivado", "dim")}</td>
        <td data-label="Correo">${u.correo}</td>
        <td data-label="Puesto">${
          esAdmin && u.id !== marco.usuario.id
            ? h`<form method="post" action="/ajustes/usuarios/${u.id}/rol" style="display:flex;gap:6px"><select name="rol" aria-label="Puesto de ${u.nombre}" onchange="this.form.requestSubmit()">${ROLES.filter((r) => (u.rol === "agente") === (r === "agente")).map((r) => h`<option value="${r}" ${r === u.rol ? raw("selected") : ""}>${NOMBRE_ROL[r]}</option>`)}</select><noscript><button class="btn">Cambiar</button></noscript></form>`
            : NOMBRE_ROL[u.rol as Rol] ?? u.rol
        }</td>
        <td data-label="2 pasos">${u.rol === "agente" ? h`<span class="apagado">—</span>` : u.totp_activo ? insignia("Activa", "ok") : insignia("Sin activar", "warn")}</td>
        <td data-label="Último ingreso">${cuando(u.ultimo_acceso)}</td>
        ${esAdmin ? h`<td data-label="">${u.id !== marco.usuario.id ? h`<form method="post" action="/ajustes/usuarios/${u.id}/activar"><input type="hidden" name="activo" value="${u.activo ? "0" : "1"}"><button class="btn">${u.activo ? "Desactivar" : "Reactivar"}</button></form>${u.activo && u.rol !== "agente" ? h`<a class="btn" href="/ajustes/usuarios/${u.id}/restablecer">Restablecer acceso</a>` : ""}` : h`<span class="apagado">Usted</span>`}</td>` : ""}
      </tr>`,
    )}</tbody></table></div>`;
  const cuerpo = h`${nuevo}${tabla}<p class="ayuda-texto">Los cambios de puesto y los usuarios nuevos pedidos por MCP quedan «por confirmar» hasta que alguien los apruebe.</p>`;
  return html(c, pagina(marco, { titulo: "Usuarios", activo: "ajustes", ruta: "/ajustes/usuarios", migas: MIGAS("Usuarios"), cuerpo }));
});

ajustes.get("/ajustes/usuarios/:id/restablecer", async (c) => {
  exigirRol(c, ["administrador"]);
  const us = datosDe<FilaUsuario[]>(await correrAccion(c, "usuarios.listar", {})) ?? [];
  const u = us.find((x) => x.id === c.req.param("id"));
  if (!u) return c.redirect("/ajustes/usuarios", 302);
  return html(c, pagina(c.get("marco"), { titulo: "Restablecer acceso", activo: "ajustes", ruta: "/ajustes/usuarios", migas: MIGAS("Restablecer acceso"), cuerpo: h`<section class="tarjeta" style="max-width:560px;display:flex;flex-direction:column;gap:12px">
    <p><b>${u.nombre}</b> · ${u.correo}</p>
    <p class="ayuda-texto">Se cierran sus sesiones y se le pone una contraseña temporal que cambia al entrar.</p>
    <form method="post" action="/ajustes/usuarios/${u.id}/restablecer" style="display:flex;flex-direction:column;gap:14px">
      ${u.totp_activo ? casilla({ nombre: "dosfa", etiqueta: "También perdió el teléfono: quitarle la verificación en dos pasos", ayuda: "La vuelve a activar en su teléfono nuevo." }) : ""}
      <div class="acciones"><button class="btn btn-primario">${ico("key-round", 16)} Restablecer</button><a class="btn" href="/ajustes/usuarios">Cancelar</a></div></form></section>` }));
});

ajustes.post("/ajustes/usuarios/:id/restablecer", async (c) => {
  const r = await correrAccion(c, "usuarios.restablecer", { id: c.req.param("id"), dosfa: marcado(await formulario(c), "dosfa") });
  const d = datosDe<{ nombre: string; correo: string; clave_temporal: string; dosfa_quitada: boolean }>(r);
  if (!d) { avisar(c, r.ok ? "No se pudo." : r.mensaje, "bad"); return ir(c, "/ajustes/usuarios"); }
  c.header("Cache-Control", "no-store");
  return html(c, pagina(c.get("marco"), { titulo: "Acceso restablecido", activo: "ajustes", ruta: "/ajustes/usuarios", migas: MIGAS("Acceso restablecido"), cuerpo: h`<section class="tarjeta" style="max-width:560px;display:flex;flex-direction:column;gap:12px">
    <p>Contraseña temporal de <b>${d.nombre}</b> (se ve <b>una sola vez</b>; pásela en persona o por un canal privado):</p>
    <code class="codigo" id="clave-temporal">${d.clave_temporal}</code>
    <p class="ayuda-texto">Entra con ${d.correo}. Al entrar pone la suya${d.dosfa_quitada ? " y, si su puesto lo pide, activa la verificación en su teléfono nuevo" : ""}.</p>
    <div class="acciones"><button type="button" class="btn" data-copiar="#clave-temporal">${ico("copy", 16)} Copiarla</button><a class="btn btn-primario" href="/ajustes/usuarios">Listo</a></div></section>` }));
});

// ── Numeración ───────────────────────────────────────────────────────────
const SERIES: Record<string, string> = { factura: "Facturas", cobro: "Recibos de pago", venta: "Cotizaciones y pedidos", nota_credito: "Notas de crédito" };
ajustes.get("/ajustes/numeracion", async (c) => {
  exigirRol(c, ["gerencia", "administrador"]);
  const r = await correrAccion(c, "facturacion.numeracion", {});
  const d = datosDe<{ series: { serie: string; prefijo: string; siguiente: number; proximo: string }[] }>(r);
  if (!d) { avisar(c, r.ok ? "" : r.mensaje, "bad"); return ir(c, "/ajustes"); }
  return html(c, pagina(c.get("marco"), { titulo: "En qué número va", activo: "ajustes", ruta: "/ajustes", migas: MIGAS("Numeración"), cuerpo: h`
    <p class="ayuda-texto">¿Ya facturaba antes? Ponga el número en que sigue, antes de emitir el primero aquí. Después corre solo, sin saltos.</p>
    ${Object.keys(SERIES).map((k) => d.series.find((x) => x.serie === k)!).filter(Boolean).map((s) => h`<section class="tarjeta"><div class="tarjeta-titulo">${SERIES[s.serie]} <span class="apagado" style="font-weight:400">· el próximo es <span class="mono">${s.proximo}</span></span></div>
      <form method="post" action="/ajustes/numeracion" class="form"><input type="hidden" name="serie" value="${s.serie}">
        ${campo({ nombre: `prefijo`, id: `prefijo-${s.serie}`, etiqueta: "Prefijo", valor: s.prefijo })}
        ${campo({ nombre: `siguiente`, id: `siguiente-${s.serie}`, etiqueta: "Sigue en el número", valor: String(s.siguiente), inputmode: "numeric", requerido: true })}
        <div class="ancho acciones"><button class="btn">${ico("save", 16)} Guardar</button></div></form></section>`)}` }));
});

ajustes.post("/ajustes/numeracion", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "facturacion.numeracion", { serie: txt(b, "serie"), prefijo: txt(b, "prefijo") ?? "", siguiente: Number(txt(b, "siguiente")) });
  avisar(c, r.ok ? "Numeración guardada." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes/numeracion");
});

ajustes.post("/ajustes/usuarios", async (c) => {
  const marco = c.get("marco");
  const b = await formulario(c);
  const r = await correrAccion(c, "usuarios.crear", { nombre: txt(b, "nombre"), correo: txt(b, "correo"), rol: txt(b, "rol") });
  const d = datosDe<{ nombre: string; correo: string; clave_temporal?: string }>(r);
  if (!d) { avisar(c, r.ok ? "No se pudo crear." : r.mensaje, "bad"); return ir(c, "/ajustes/usuarios"); }
  const cuerpo = h`<section class="tarjeta" style="max-width:560px;display:flex;flex-direction:column;gap:12px">
    ${aviso(`${d.nombre} quedó creado.`, "ok")}
    ${d.clave_temporal ? h`<p>Contraseña temporal (se ve <b>una sola vez</b>; pásela en persona o por un canal privado):</p>
      <code class="mono" style="font-size:18px;background:var(--bg);padding:12px;border-radius:10px;border:1px solid var(--line);word-break:break-all">${d.clave_temporal}</code>
      <p class="ayuda-texto">Entra con ${d.correo}. Al entrar pone la suya. Si es Gerencia o Administración, se le pedirá activar la verificación en dos pasos.</p>` : h`<p class="ayuda-texto">Es un agente: no tiene contraseña. Créele una llave en Mi cuenta y llaves (como administrador puede crearla para su cuenta).</p>`}
    <a class="btn btn-primario" href="/ajustes/usuarios">Listo</a>
  </section>`;
  return html(c, pagina(marco, { titulo: "Usuario creado", activo: "ajustes", ruta: "/ajustes/usuarios", migas: MIGAS("Usuarios"), cuerpo }));
});

ajustes.post("/ajustes/usuarios/:id/rol", async (c) => {
  const r = await correrAccion(c, "usuarios.cambiar_rol", { id: c.req.param("id"), rol: txt(await formulario(c), "rol") });
  avisar(c, r.ok ? "Puesto cambiado. Sus sesiones se cerraron para que entre con el nuevo." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes/usuarios");
});

ajustes.post("/ajustes/usuarios/:id/activar", async (c) => {
  const activo = txt(await formulario(c), "activo") === "1";
  const r = await correrAccion(c, "usuarios.activar", { id: c.req.param("id"), activo });
  avisar(c, r.ok ? (activo ? "Usuario reactivado." : "Usuario desactivado: sus sesiones y llaves dejaron de funcionar.") : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes/usuarios");
});

// ── Mi cuenta: contraseña, 2 pasos y llaves de MCP ───────────────────────
interface FilaLlave { id: string; nombre: string; prefijo: string; creada_en: number; ultimo_uso: number | null; revocada_en: number | null; usuario: string; rol: string; tipo: "llave" | "conector"; vencida: boolean }

async function pantallaCuenta(c: C, extra?: Html): Promise<Html> {
  const marco = c.get("marco");
  const u = marco.usuario;
  const db = c.get("db");
  const fila = await db.prepare("SELECT totp_activo, telegram_chat_id FROM usuarios WHERE id = ?").bind(u.id).first<{ totp_activo: number; telegram_chat_id: string | null }>();
  const quedan = fila?.totp_activo ? await codigosQueQuedan(db, u.id) : 0;
  const llaves = datosDe<FilaLlave[]>(await correrAccion(c, "llaves.listar", {})) ?? [];
  const equipos = datosDe<{ id: string; nombre: string; usado_en: number; vence_en: number }[]>(await correrAccion(c, "cuenta.equipos", {})) ?? [];
  const avisan = datosDe<{ filas: { id: string; nombre: string; creado_en: number; ultimo_en: number | null }[] }>(await correrAccion(c, "avisos.equipos", {}))?.filas ?? [];
  const esAdmin = u.rol === "administrador";
  const agentes = esAdmin ? ((await db.prepare("SELECT id, nombre FROM usuarios WHERE rol = 'agente' AND activo = 1 ORDER BY nombre").all<{ id: string; nombre: string }>()).results ?? []) : [];
  const cuerpo = h`${extra ?? ""}
    <section class="tarjeta"><div class="tarjeta-titulo">${ico("user", 18)} ${u.nombre}</div>
      <p class="ayuda-texto">${u.correo} · ${NOMBRE_ROL[u.rol]}</p></section>
    <section class="tarjeta" aria-labelledby="t-2fa"><div class="tarjeta-titulo" id="t-2fa">${ico("shield-check", 18)} Verificación en dos pasos</div>
      ${fila?.totp_activo ? h`<p>${insignia("Activa", "ok")} Al entrar se le pide el código de su app.</p>
        <p class="ayuda-texto">${quedan ? `Le quedan ${quedan} código${quedan === 1 ? "" : "s"} de respaldo para entrar sin el teléfono.` : "No tiene códigos de respaldo: si pierde el teléfono, no podría entrar."}</p>
        <form method="post" action="/ajustes/cuenta/codigos" style="margin:10px 0"><button class="btn ${quedan ? "" : "btn-primario"}">${ico("key-round", 16)} Hacer códigos ${quedan ? "nuevos" : "de respaldo"}</button></form>` : h`<p class="ayuda-texto">Además de la contraseña, un código de 6 dígitos del teléfono.</p><a class="btn btn-primario" href="/ajustes/cuenta/2fa">Activarla</a>`}
      ${equipos.length ? h`<p class="etiqueta-sec" style="margin-top:14px">Equipos recordados</p><div class="pila">${equipos.map((q) => h`<div class="ficha-mini" style="flex-direction:row;align-items:center;gap:10px">${ico("smartphone", 18)}<span style="flex:1"><b>${q.nombre}</b><br><span class="ayuda-texto" style="font-size:12px">Usado ${cuando(q.usado_en)} · no pide el código hasta ${cuando(q.vence_en)}</span></span>
        <form method="post" action="/ajustes/cuenta/equipos/olvidar"><input type="hidden" name="id" value="${q.id}"><button class="btn">Olvidar</button></form></div>`)}</div>
        <form method="post" action="/ajustes/cuenta/equipos/olvidar" style="margin-top:8px"><button class="btn btn-peligro">Olvidar todos</button></form>` : fila?.totp_activo ? h`<p class="ayuda-texto">Al escribir el código puede marcar «Recordar este equipo 30 días».</p>` : ""}
    </section>
    <section class="tarjeta" id="apariencia" aria-labelledby="t-tema"><div class="tarjeta-titulo" id="t-tema">${ico("contrast", 18)} Apariencia</div>
      <form method="post" action="/ajustes/cuenta/apariencia" class="acciones" hx-boost="false">${([["claro", "Claro"], ["oscuro", "Oscuro"], ["equipo", "Como mi equipo"]] as const).map(([k, t]) => h`<button class="btn" name="tema" value="${k}" aria-pressed="${(marco.tema ?? "oscuro") === k}">${(marco.tema ?? "oscuro") === k ? ico("check", 16) : ""} ${t}</button>`)}</form>
      <p class="ayuda-texto" style="margin-top:8px">Solo cambia lo que ve usted.</p>
      ${marco.usuario.rol === "contador" ? "" : h`<form method="post" action="/ajustes/cuenta/vista" class="acciones" style="margin-top:12px" hx-boost="false">${([["facil", "Modo fácil"], ["avanzado", "Modo avanzado"], ["negocio", "Como mi negocio"]] as const).map(([k, t]) => h`<button class="btn" name="vista" value="${k}" aria-pressed="${(marco.vista ?? "negocio") === k ? "true" : "false"}">${(marco.vista ?? "negocio") === k ? ico("check", 16) : ""} ${t}</button>`)}</form>
      <p class="ayuda-texto" style="margin-top:8px">Fácil: lo esencial en cada pantalla. Avanzado: todo a la vista. No apaga nada.</p>`}
    </section>
    <section class="tarjeta" id="avisos" aria-labelledby="t-avisos"><div class="tarjeta-titulo" id="t-avisos">${ico("bell", 18)} Avisos en este equipo</div>
      <p class="ayuda-texto">Suena aunque el sistema esté cerrado: cuando un cliente espera a una persona o algo pide su aprobación. En Android puede contestarle desde el mismo aviso. En iPhone, primero instale el sistema: Compartir › Agregar a inicio.</p>
      <div class="acciones" style="margin-top:10px"><button type="button" class="btn" data-avisos aria-pressed="false">${ico("bell", 16)} <span>Avisarme aquí</span></button>
        ${avisan.length ? h`<form method="post" action="/avisos/probar"><button class="btn">${ico("send", 16)} Mandarme uno de prueba</button></form>` : ""}</div>
      ${avisan.length ? h`<div class="pila" style="margin-top:12px">${avisan.map((q) => h`<div class="ficha-mini" style="flex-direction:row;align-items:center;gap:10px">${ico("smartphone", 18)}<span style="flex:1"><b>${q.nombre || "Un equipo"}</b><br><span class="ayuda-texto" style="font-size:12px">Encendido ${cuando(q.creado_en)}${q.ultimo_en ? h` · último aviso ${cuando(q.ultimo_en)}` : ""}</span></span>
        <form method="post" action="/avisos/equipo/quitar"><input type="hidden" name="id" value="${q.id}"><button class="btn">Apagar</button></form></div>`)}</div>` : ""}
    </section>
    <section class="tarjeta" id="telegram" aria-labelledby="t-tg"><div class="tarjeta-titulo" id="t-tg">${ico("send", 18)} Avisos por Telegram</div>
      ${fila?.telegram_chat_id ? h`<p>${insignia("Vinculado", "ok")} Los avisos para su rol le llegan a Telegram.</p>` : h`<p class="ayuda-texto">Reciba en Telegram los avisos del sistema (pagos por confirmar, clientes que esperan a una persona).</p>`}
      <form method="post" action="/ajustes/cuenta/telegram" style="margin-top:8px"><button class="btn">${ico("send", 16)} ${fila?.telegram_chat_id ? "Vincular otro Telegram" : "Vincular mi Telegram"}</button></form>
    </section>
    <section class="tarjeta" aria-labelledby="t-clave"><div class="tarjeta-titulo" id="t-clave">${ico("lock", 18)} Cambiar contraseña</div>
      <form method="post" action="/ajustes/cuenta/clave" class="form">
        ${campo({ nombre: "actual", etiqueta: "Contraseña actual", tipo: "password", requerido: true, autocomplete: "current-password" })}
        ${campo({ nombre: "nueva", etiqueta: "Nueva contraseña", tipo: "password", requerido: true, autocomplete: "new-password", ayuda: "Al menos 10 caracteres, con letras y números." })}
        <div class="ancho acciones"><button class="btn btn-primario">Cambiar</button></div>
      </form>
    </section>
    <div class="solo-facil">${masOpciones("Más de mi cuenta", "llaves para Claude y otras IA")}</div>
    <section class="tarjeta avz" id="llaves" aria-labelledby="t-llaves"><div class="tarjeta-titulo" id="t-llaves">${ico("key-round", 18)} Llaves de MCP (Claude y otras IA)</div>
      <p class="ayuda-texto">Claude puede hacer en este sistema lo mismo que usted (con sus permisos). Lo sensible queda «por confirmar» hasta que una persona lo apruebe.</p>
      <p><span class="etiqueta-sec">Dirección de MCP</span><br><code class="mono" style="word-break:break-all">${urlMcp(c)}</code></p>
      ${conOAuth(c) ? h`<p class="ayuda-texto"><b>En claude.ai no hace falta llave:</b> Configuración › Conectores › Agregar conector personalizado, pegue la dirección de arriba y toque Conectar. Claude le abre esta pantalla para entrar con su contraseña y su código, y usted toca «Permitir». Queda en la lista de abajo como «Conector».</p>` : h`<p class="ayuda-texto">Para conectar claude.ai sin llave, entre por el dominio de su empresa (…crm.juancitoads.com) y use esa dirección de MCP.</p>`}
      <p class="ayuda-texto">Las llaves son para Claude Code u otros programas que piden una llave «Bearer».</p>
      <form method="post" action="/ajustes/cuenta/llaves" style="display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end;margin:12px 0">
        ${campo({ nombre: "nombre", etiqueta: "Nombre de la llave", requerido: true, placeholder: "p. ej. Claude de mi computadora" })}
        ${agentes.length ? selector({ nombre: "usuario_id", etiqueta: "Para", opciones: [["", "Mi cuenta"], ...agentes.map((a) => [a.id, `${a.nombre} (agente)`] as [string, string])] }) : ""}
        <button class="btn btn-primario">${ico("plus", 16)} Crear llave</button>
      </form>
      ${llaves.length ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
        <thead><tr><th>Nombre</th><th>Empieza con</th>${esAdmin ? h`<th>De</th>` : ""}<th>Último uso</th><th></th></tr></thead>
        <tbody>${llaves.map((k) => h`<tr>
          <td data-label=""><b>${k.nombre}</b> ${k.tipo === "conector" ? insignia("Conector", "info") : ""} ${k.revocada_en ? insignia("Anulada", "dim") : k.vencida ? insignia("Vencida", "dim") : ""}</td>
          <td data-label="Empieza con" class="mono">${k.prefijo}…</td>
          ${esAdmin ? h`<td data-label="De">${k.usuario}</td>` : ""}
          <td data-label="Último uso">${cuando(k.ultimo_uso)}</td>
          <td data-label="">${k.revocada_en ? "" : h`<form method="post" action="/ajustes/cuenta/llaves/${k.id}/anular" onsubmit="return confirm('¿Anular la llave? Deja de funcionar al instante.')"><button class="btn btn-peligro">Anular</button></form>`}</td>
        </tr>`)}</tbody></table></div>` : ""}
    </section>`;
  return pagina(marco, { titulo: "Mi cuenta y llaves", activo: "ajustes", ruta: "/ajustes/cuenta", migas: MIGAS("Mi cuenta y llaves"), cuerpo });
}

ajustes.get("/ajustes/cuenta", async (c) => html(c, await pantallaCuenta(c)));

const paginaCodigos = (c: C, codigos: string[]) => {
  c.header("Cache-Control", "no-store");
  return html(c, pagina(c.get("marco"), { titulo: "Códigos de respaldo", activo: "ajustes", ruta: "/ajustes/cuenta", migas: MIGAS("Códigos de respaldo"), cuerpo: h`<div class="tarjeta" style="max-width:520px">${cajaCodigos(codigos, "/ajustes/cuenta", "Ya los guardé")}</div>` }));
};

ajustes.post("/ajustes/cuenta/vista", async (c) => {
  const r = await correrAccion(c, "cuenta.vista", { vista: txt(await formulario(c), "vista") });
  if (!r.ok) avisar(c, r.mensaje, "bad");
  const de = c.req.header("referer");
  const u = de && URL.canParse(de) ? new URL(de) : null;
  return ir(c, u && u.host === new URL(c.req.url).host ? rutaSegura(u.pathname + u.search, "/") : "/ajustes/cuenta#apariencia");
});

ajustes.post("/ajustes/cuenta/apariencia", async (c) => {
  const r = await correrAccion(c, "cuenta.apariencia", { tema: txt(await formulario(c), "tema") });
  if (!r.ok) avisar(c, r.mensaje, "bad");
  // Vuelve a la pantalla donde estaba (el botón del menú sale en todas).
  const de = c.req.header("referer");
  const u = de && URL.canParse(de) ? new URL(de) : null;
  return ir(c, u && u.host === new URL(c.req.url).host ? rutaSegura(u.pathname + u.search, "/") : "/ajustes/cuenta#apariencia");
});

// ── Avisos al teléfono: lo piden os.js y public/sw.js ─────────────────────
ajustes.get("/avisos/llave", async (c) => c.json({ publica: (await llavesPush(c.get("ctx"))).publica }));
ajustes.post("/avisos/equipo", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "avisos.encender_equipo", { endpoint: txt(b, "endpoint"), p256dh: txt(b, "p256dh"), auth: txt(b, "auth"), nombre: nombreEquipo(c.req.header("user-agent") ?? null) });
  return c.json(r.ok ? { ok: true } : { ok: false, mensaje: r.mensaje }, r.ok ? 200 : 422);
});
ajustes.post("/avisos/equipo/quitar", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "avisos.quitar_equipo", { ...(txt(b, "id") ? { id: txt(b, "id") } : {}), ...(txt(b, "endpoint") ? { endpoint: txt(b, "endpoint") } : {}) });
  avisar(c, r.ok ? "Listo: ahí ya no suena." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes/cuenta#avisos");
});
ajustes.post("/avisos/probar", async (c) => {
  const r = await correrAccion(c, "avisos.probar", {});
  avisar(c, r.ok ? "Mandado: debe sonar en unos segundos." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes/cuenta#avisos");
});

ajustes.post("/ajustes/cuenta/codigos", async (c) => {
  const r = await correrAccion(c, "cuenta.codigos_respaldo", {});
  const d = datosDe<{ codigos: string[] }>(r);
  if (d) return paginaCodigos(c, d.codigos);
  avisar(c, r.ok ? "No se pudo." : r.mensaje, "bad");
  return ir(c, "/ajustes/cuenta");
});

const cajaClaveNueva = (error?: string) => h`<div class="caja">
    <div style="display:flex;align-items:center;gap:10px">${ico("lock", 22)}<h1 style="font-size:20px;font-weight:700">Ponga su contraseña</h1></div>
    <p class="ayuda-texto">Entró con una temporal. Escoja una que solo usted sepa.</p>
    ${error ? aviso(error, "bad") : ""}
    <form method="post" action="/ajustes/cuenta/clave-nueva" style="display:flex;flex-direction:column;gap:14px">
      ${campo({ nombre: "nueva", etiqueta: "Su contraseña (10 o más, con letras y números)", tipo: "password", requerido: true, autocomplete: "new-password" })}
      <button class="btn btn-primario" style="width:100%">Guardar y entrar</button></form></div>`;
ajustes.get("/ajustes/cuenta/clave-nueva", (c) => (c.get("sesion")?.debeCambiarClave ? html(c, paginaSuelta("Su contraseña", cajaClaveNueva(), c.get("marco").empresa.color_acento)) : c.redirect("/ajustes/cuenta", 302)));
ajustes.post("/ajustes/cuenta/clave-nueva", async (c) => {
  const r = await correrAccion(c, "cuenta.clave_nueva", { nueva: txt(await formulario(c), "nueva") ?? "" });
  if (!r.ok) return html(c, paginaSuelta("Su contraseña", cajaClaveNueva(r.mensaje), c.get("marco").empresa.color_acento), 422);
  avisar(c, "Listo: esa es su contraseña desde ahora.");
  return ir(c, "/");
});

ajustes.post("/ajustes/cuenta/equipos/olvidar", async (c) => {
  const cual = txt(await formulario(c), "id");
  const r = await correrAccion(c, "cuenta.olvidar_equipo", cual ? { id: cual } : {});
  avisar(c, r.ok ? "Listo: ahí se vuelve a pedir el código." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes/cuenta");
});

ajustes.post("/ajustes/cuenta/telegram", async (c) => {
  const r = await correrAccion(c, "telegram.codigo", {});
  const d = datosDe<{ codigo: string }>(r);
  const extra = d
    ? aviso(h`Abra el bot de Telegram de la empresa y escríbale exactamente esto (vale 30 minutos):<div class="codigo" style="margin-top:8px">/start ${d.codigo}</div>`, "ok")
    : aviso(r.ok ? "" : r.mensaje, "bad");
  return html(c, await pantallaCuenta(c, extra), d ? 200 : 422);
});

ajustes.post("/ajustes/cuenta/clave", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "cuenta.cambiar_clave", { actual: txt(b, "actual") ?? "", nueva: txt(b, "nueva") ?? "" });
  if (r.ok) {
    const u = c.get("marco").usuario;
    await c.get("db").prepare("DELETE FROM sesiones WHERE usuario_id = ? AND id != ?").bind(u.id, c.get("sesionId")).run();
  }
  avisar(c, r.ok ? "Contraseña cambiada. Sus otras sesiones se cerraron." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes/cuenta");
});

ajustes.post("/ajustes/cuenta/llaves", async (c) => {
  const b = await formulario(c);
  const r = await correrAccion(c, "llaves.crear", { nombre: txt(b, "nombre"), ...(txt(b, "usuario_id") ? { usuario_id: txt(b, "usuario_id") } : {}) });
  const d = datosDe<{ llave: string; nombre: string }>(r);
  if (!d) { avisar(c, r.ok ? "No se pudo crear." : r.mensaje, "bad"); return ir(c, "/ajustes/cuenta#llaves"); }
  const config = JSON.stringify({ mcpServers: { [c.get("empresaReg").slug]: { type: "http", url: urlMcp(c), headers: { Authorization: `Bearer ${d.llave}` } } } }, null, 2);
  const extra = h`<section class="tarjeta" style="border-color:var(--accent);display:flex;flex-direction:column;gap:10px">
    ${aviso(`La llave «${d.nombre}» quedó creada. Cópiela ahora: no se vuelve a mostrar.`, "warn")}
    <code class="mono" style="background:var(--bg);padding:12px;border-radius:10px;border:1px solid var(--line);word-break:break-all">${d.llave}</code>
    <p class="ayuda-texto">Esta llave es para Claude Code u otro programa que pida una llave «Bearer»: póngala en su archivo de configuración, así. Para claude.ai no la use: agregue el conector solo con la dirección de MCP y entre con su contraseña.</p>
    <pre class="mono" style="background:var(--bg);padding:12px;border-radius:10px;border:1px solid var(--line);white-space:pre-wrap;word-break:break-all;font-size:12px">${config}</pre>
  </section>`;
  c.header("Cache-Control", "no-store");
  return html(c, await pantallaCuenta(c, extra));
});

ajustes.post("/ajustes/cuenta/llaves/:id/anular", async (c) => {
  const r = await correrAccion(c, "llaves.revocar", { id: c.req.param("id") });
  avisar(c, r.ok ? "Llave anulada." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes/cuenta#llaves");
});

ajustes.get("/ajustes/cuenta/2fa", async (c) => {
  const u = c.get("marco").usuario;
  const { secreto, uri } = await secretoEnEspera(c, u.id, u.correo);
  return html(c, pagina(c.get("marco"), { titulo: "Verificación en dos pasos", activo: "ajustes", ruta: "/ajustes/cuenta", migas: MIGAS("Verificación en dos pasos"), cuerpo: h`<div class="tarjeta" style="max-width:520px">${pantallaActivar2fa(secreto, uri, undefined, "/ajustes/cuenta/2fa")}</div>` }));
});

ajustes.post("/ajustes/cuenta/2fa", async (c) => {
  const u = c.get("marco").usuario;
  const ok = await confirmarSecreto(c, u.id, txt(await formulario(c), "codigo") ?? "");
  if (!ok) {
    const { secreto, uri } = await secretoEnEspera(c, u.id, u.correo);
    return html(c, pagina(c.get("marco"), { titulo: "Verificación en dos pasos", activo: "ajustes", ruta: "/ajustes/cuenta", migas: MIGAS("Verificación en dos pasos"), cuerpo: h`<div class="tarjeta" style="max-width:520px">${pantallaActivar2fa(secreto, uri, "Ese código no coincide. Pruebe con el código nuevo.", "/ajustes/cuenta/2fa")}</div>` }), 422);
  }
  return paginaCodigos(c, await nuevosCodigos(c.get("db"), u.id, Date.now()));
});

// ── Por confirmar ────────────────────────────────────────────────────────
ajustes.get("/ajustes/por-confirmar", async (c) => {
  exigirRol(c, ["gerencia", "administrador"]);
  const marco = c.get("marco");
  const estado = ["pendiente", "aprobada", "rechazada", "vencida", "fallida"].includes(c.req.query("estado") ?? "") ? c.req.query("estado")! : "pendiente";
  const ps = datosDe<PorConfirmar[]>(await correrAccion(c, "por_confirmar.listar", { estado })) ?? [];
  const chips = h`<div class="chips" role="group" aria-label="Estado">${[["pendiente", "Esperando"], ["aprobada", "Aprobadas"], ["rechazada", "Rechazadas"], ["vencida", "Vencidas"], ["fallida", "Fallidas"]].map(([k, t]) => h`<a class="chip" href="/ajustes/por-confirmar?estado=${k}" aria-current="${estado === k}">${t}</a>`)}</div>`;
  const varias = estado === "pendiente" && ps.length > 1;
  const lista = ps.length
    ? h`${varias ? h`<form method="post" action="/ajustes/por-confirmar" id="varias" class="tarjeta barra-varias" data-marcar>
          <label class="check"><input type="checkbox" data-marcar-todas checked> <span>Todas</span></label>
          <span class="ayuda-texto">Revise la lista y quite la marca a lo que no quiera aprobar.</span>
          <div class="acciones">
            <button class="btn btn-peligro" name="aprobar" value="0" data-confirmar="¿Rechazar las {n} marcadas? No se hará ninguna.">${ico("x", 16)} Rechazar <span data-marcadas>${ps.length}</span></button>
            <button class="btn btn-primario" name="aprobar" value="1" data-confirmar="¿Aprobar y hacer las {n} marcadas?" data-ocupado="Aprobando…">${ico("check", 16)} Aprobar <span data-marcadas>${ps.length}</span></button>
          </div>
        </form>` : ""}
      <div class="pila">${ps.map(
        (p) => h`<article class="tarjeta solicitud">
          ${varias ? h`<label class="check"><input type="checkbox" name="ids" value="${p.id}" form="varias" checked aria-label="Marcar: ${p.resumen}"></label>` : ""}
          <div class="solicitud-cuerpo">
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><b>${p.resumen}</b>${insignia(p.canal === "agente" ? "Agente" : "Claude (MCP)", "info")}</div>
            <div class="ayuda-texto">Lo pidió ${p.quien} · ${cuando(p.creada_en)}${p.estado === "pendiente" ? ` · vence ${cuando(p.vence_en)}` : ""}</div>
            <details><summary class="ayuda-texto" style="cursor:pointer;min-height:32px">Ver el detalle</summary>${detalleSolicitud(p.argumentos)}${p.resultado ? h`<pre class="mono" style="white-space:pre-wrap;word-break:break-word;font-size:12px">${p.resultado}</pre>` : ""}</details>
          </div>
          ${p.estado === "pendiente" ? h`<div class="acciones">
            <form method="post" action="/ajustes/por-confirmar/${p.id}" style="display:flex;gap:6px;flex-wrap:wrap"><input type="hidden" name="aprobar" value="0"><input name="motivo" placeholder="Motivo (opcional)" aria-label="Motivo del rechazo" style="width:auto"><button class="btn btn-peligro" data-ocupado="Rechazando…">${ico("x", 16)} Rechazar</button></form>
            <form method="post" action="/ajustes/por-confirmar/${p.id}"><input type="hidden" name="aprobar" value="1"><button class="btn ${varias ? "" : "btn-primario"}" data-ocupado="Aprobando…">${ico("check", 16)} Aprobar</button></form>
          </div>` : ""}
        </article>`,
      )}</div>`
    : vacio("shield-check", estado === "pendiente" ? "Nada esperando" : "Nada aquí", estado === "pendiente" ? "Cuando Claude o el agente pidan algo sensible (cambiar precios en bloque, crear usuarios…), aparece aquí para que usted lo apruebe." : undefined);
  return html(c, pagina(marco, { titulo: "Por confirmar", activo: "ajustes", ruta: "/ajustes/por-confirmar", migas: MIGAS("Por confirmar"), cuerpo: h`${chips}${lista}` }));
});

/** Los datos de la solicitud como los leería una persona, no como los escribe una máquina. */
function detalleSolicitud(json: string): Html {
  let args: unknown;
  try { args = JSON.parse(json || "{}"); } catch { args = {}; }
  const nombre = (k: string) => { const t = k.replace(/_/g, " ").trim(); return t.charAt(0).toUpperCase() + t.slice(1); };
  const valor = (v: unknown): Html | string => {
    if (v === true) return "Sí";
    if (v === false) return "No";
    if (v === null || v === undefined || v === "") return "—";
    if (Array.isArray(v)) return h`${v.map((x) => h`<div>${typeof x === "object" && x ? Object.entries(x).map(([k, y]) => `${nombre(k)}: ${typeof y === "object" ? JSON.stringify(y) : String(y)}`).join(" · ") : String(x)}</div>`)}`;
    if (typeof v === "object") return h`${Object.entries(v).map(([k, y]) => h`<div>${nombre(k)}: ${typeof y === "object" ? JSON.stringify(y) : String(y)}</div>`)}`;
    return String(v);
  };
  const filas = Object.entries((args ?? {}) as Record<string, unknown>);
  if (!filas.length) return h`<p class="ayuda-texto">Sin más datos.</p>`;
  return h`<dl class="datos detalle-solicitud">${filas.map(([k, v]) => h`<div><dt>${nombre(k)}</dt><dd>${valor(v)}</dd></div>`)}</dl>`;
}

ajustes.post("/ajustes/por-confirmar", async (c) => {
  const b = await formulario(c);
  const aprobar = txt(b, "aprobar") === "1";
  const ids = valores(b, "ids").filter(Boolean);
  if (!ids.length) {
    avisar(c, "Marque al menos una de la lista.", "bad");
    return ir(c, "/ajustes/por-confirmar");
  }
  const r = await correrAccion(c, "por_confirmar.decidir_varias", { ids, aprobar });
  const d = datosDe<{ decididas: number; fallidas: { mensaje: string }[] }>(r);
  if (!d) avisar(c, textoError(r), "bad");
  else avisar(c, `${aprobar ? "Aprobadas y hechas" : "Rechazadas"}: ${d.decididas}.${d.fallidas.length ? ` No se pudieron ${d.fallidas.length}: ${d.fallidas.map((f) => f.mensaje).join(" ").slice(0, 200)}` : ""}`, d.fallidas.length ? "bad" : "ok");
  return ir(c, "/ajustes/por-confirmar");
});

ajustes.post("/ajustes/por-confirmar/:id", async (c) => {
  const b = await formulario(c);
  const aprobar = txt(b, "aprobar") === "1";
  const r = await correrAccion(c, "por_confirmar.decidir", { id: c.req.param("id"), aprobar, ...(txt(b, "motivo") ? { motivo: txt(b, "motivo") } : {}) });
  avisar(c, r.ok ? (aprobar ? "Aprobado y hecho." : "Rechazado.") : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes/por-confirmar");
});

// ── Bitácora ─────────────────────────────────────────────────────────────
ajustes.get("/ajustes/bitacora", async (c) => {
  exigirRol(c, ["contador", "gerencia", "administrador"]);
  const marco = c.get("marco");
  const vista = c.req.query("vista") === "accesos" && marco.usuario.rol === "administrador" ? "accesos" : "cambios";
  const entidad = c.req.query("entidad")?.slice(0, 40) || undefined;
  const entidadId = c.req.query("entidad_id")?.slice(0, 60) || undefined;
  const antes = Number(c.req.query("antes") ?? "") || undefined;
  const chips = h`<div class="chips" role="group" aria-label="Vista">
    <a class="chip" href="/ajustes/bitacora" aria-current="${vista === "cambios"}">${ico("history", 14)} Cambios</a>
    ${marco.usuario.rol === "administrador" ? h`<a class="chip" href="/ajustes/bitacora?vista=accesos" aria-current="${vista === "accesos"}">${ico("log-in", 14)} Accesos</a>` : ""}
    ${entidad ? h`<a class="chip" href="/ajustes/bitacora" aria-current="true">${ico("x", 14)} Solo ${entidad}${entidadId ? " (una ficha)" : ""}</a>` : ""}
  </div>`;
  let cuerpo: Html;
  if (vista === "accesos") {
    const filas = datosDe<{ correo: string | null; evento: string; ip: string | null; navegador: string | null; en: number }[]>(await correrAccion(c, "accesos.ver", { limite: 200 })) ?? [];
    cuerpo = h`${chips}<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse"><thead><tr><th>Cuándo</th><th>Quién</th><th>Qué</th><th>Desde</th></tr></thead>
      <tbody>${filas.map((f) => h`<tr><td data-label="">${cuando(f.en)}</td><td data-label="Quién">${f.correo ?? "—"}</td><td data-label="Qué">${insignia(f.evento, f.evento.startsWith("fallo") || f.evento.startsWith("bloqueo") || f.evento === "dosfa_fallo" ? "bad" : "dim")}</td><td data-label="Desde" class="mono">${f.ip ?? ""}</td></tr>`)}</tbody></table></div>`;
  } else {
    const filas = datosDe<(Omit<FilaBitacora, "antes" | "despues"> & { antes: unknown; despues: unknown })[]>(await correrAccion(c, "bitacora.ver", { ...(entidad ? { entidad } : {}), ...(entidadId ? { entidad_id: entidadId } : {}), limite: 50, ...(antes ? { antes_de: antes } : {}) })) ?? [];
    const ultimo = filas[filas.length - 1];
    const resumen = (v: unknown) => (v === null || v === undefined ? "" : JSON.stringify(v).slice(0, 300));
    cuerpo = h`${chips}${
      filas.length
        ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse"><thead><tr><th>Cuándo</th><th>Quién</th><th>Por</th><th>Qué</th><th>Detalle</th></tr></thead>
          <tbody>${filas.map((f) => h`<tr>
            <td data-label="">${cuando(f.en)}</td><td data-label="Quién">${f.quien}</td><td data-label="Por">${insignia(f.canal, f.canal === "panel" ? "dim" : "info")}</td>
            <td data-label="Qué">${f.entidad} · ${f.accion}</td>
            <td data-label="Detalle" style="max-width:420px"><span class="mono" style="font-size:12px;word-break:break-all">${f.antes ? h`<span class="apagado">antes</span> ${resumen(f.antes)} ` : ""}${f.despues ? h`<span class="apagado">después</span> ${resumen(f.despues)}` : ""}${f.motivo ? h` · motivo: ${f.motivo}` : ""}</span></td>
          </tr>`)}</tbody></table></div>
          ${filas.length === 50 && ultimo ? h`<a class="btn" href="/ajustes/bitacora?${new URLSearchParams({ ...(entidad ? { entidad } : {}), ...(entidadId ? { entidad_id: entidadId } : {}), antes: String(ultimo.id) }).toString()}">Ver más antiguos</a>` : ""}`
        : vacio("history", "Sin movimientos todavía")
    }<p class="ayuda-texto">La bitácora no se edita ni se borra: la base de datos lo impide.</p>`;
  }
  return html(c, pagina(marco, { titulo: "Bitácora", activo: "ajustes", ruta: "/ajustes/bitacora", migas: MIGAS("Bitácora"), cuerpo }));
});

// ── Respaldos ────────────────────────────────────────────────────────────
ajustes.get("/ajustes/respaldos", async (c) => {
  exigirRol(c, ["administrador"]);
  const marco = c.get("marco");
  const rs = datosDe<(InfoRespaldo & { creado_en: number })[]>(await correrAccion(c, "respaldos.listar", {})) ?? [];
  const kb = (n: number) => (n > 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const cuerpo = h`<section class="tarjeta" style="display:flex;flex-direction:column;gap:10px">
      <p class="ayuda-texto">Cada día a las 3:17 a. m. se respalda la base de esta empresa y se comprueba que se pueda leer de vuelta. Se guardan 30 días. Aparte, la base permite volver a cualquier minuto de los últimos 30 días.</p>
      <form method="post" action="/ajustes/respaldos"><button class="btn btn-primario">${ico("database-backup", 16)} Respaldar ahora</button></form>
    </section>
    ${rs.length ? h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse"><thead><tr><th>Cuándo</th><th class="num">Filas</th><th class="num">Tamaño</th><th>Comprobado</th></tr></thead>
      <tbody>${rs.map((r) => h`<tr><td data-label="">${cuando(r.creado_en)}</td><td data-label="Filas" class="num">${r.filas}</td><td data-label="Tamaño" class="num">${kb(r.bytes)}</td><td data-label="Comprobado">${r.verificado ? insignia("Sí", "ok") : insignia("No", "bad")}</td></tr>`)}</tbody></table></div>` : vacio("database-backup", "Aún no hay respaldos", "El primero se hace esta noche, o ahora con el botón.")}`;
  return html(c, pagina(marco, { titulo: "Respaldos", activo: "ajustes", ruta: "/ajustes/respaldos", migas: MIGAS("Respaldos"), cuerpo }));
});

ajustes.post("/ajustes/respaldos", async (c) => {
  const r = await correrAccion(c, "respaldos.hacer", {});
  avisar(c, r.ok ? "Respaldo hecho y comprobado." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes/respaldos");
});

export { leerEmpresa };

// ── Factura electrónica (el PAC) ──────────────────────────────────────────
interface EstadoFe {
  proveedor: (typeof PROVEEDORES_FE)[number];
  proveedor_texto: string;
  ambiente: "pruebas" | "produccion";
  automatico: boolean;
  tiene_credenciales: boolean;
  ruc_listo: boolean;
  validez_fiscal: boolean;
  nota: string;
  sin_cufe: number;
}

ajustes.get("/ajustes/factura-electronica", async (c) => {
  exigirRol(c, ["gerencia", "administrador"]);
  const r = await correrAccion(c, "fe.estado", {});
  const d = datosDe<EstadoFe>(r);
  if (!d) return html(c, pagina(c.get("marco"), { titulo: "Factura electrónica", activo: "ajustes", ruta: "/ajustes/factura-electronica", migas: MIGAS("Factura electrónica"), cuerpo: aviso(r.ok ? "" : r.mensaje, "bad") }));
  const conPac = d.proveedor === "facturafacil" || d.proveedor === "thefactory";
  const cuerpo = h`
    ${aviso(d.nota, d.validez_fiscal && d.tiene_credenciales ? "ok" : d.proveedor === "simulado" ? "warn" : "info")}
    ${!d.ruc_listo ? aviso(h`Falta el RUC y el DV de la empresa: sin ellos no sale ninguna factura electrónica. <a href="/ajustes?s=negocio">Ponerlos en Ajustes › Su negocio</a>.`, "warn") : ""}
    ${d.sin_cufe ? h`<p class="ayuda-texto">${d.sin_cufe} documento(s) emitidos siguen sin CUFE. Se reenvían desde cada factura con «Enviar a la DGI».</p>` : ""}
    <form method="post" action="/ajustes/factura-electronica" class="form tarjeta" autocomplete="off">
      ${selector({ nombre: "proveedor", etiqueta: "Proveedor (PAC)", opciones: PROVEEDORES_FE.map((p) => [p, NOMBRE_PROVEEDOR_FE[p]]), valor: d.proveedor, ayuda: "Simulado: CUFE de prueba (empieza con SIM), sin validez ante la DGI. Factura Fácil es el principal; The Factory HKA, la alternativa." })}
      ${selector({ nombre: "ambiente", etiqueta: "Ambiente", opciones: [["pruebas", "Pruebas"], ["produccion", "Producción"]], valor: d.ambiente })}
      <div class="campo ancho">${interruptor({ nombre: "automatico", marcado: d.automatico, etiqueta: "Enviar sola cada factura al emitirla" })}</div>
      <p class="etiqueta-sec ancho">Credenciales del PAC ${d.tiene_credenciales ? insignia("guardadas", "ok") : insignia("sin credenciales", "dim")}</p>
      <p class="ayuda-texto ancho">Se guardan cifradas y nunca se vuelven a mostrar. Déjelas vacías para conservar las que ya están. Solo se escriben aquí: el asistente y el MCP no pueden verlas ni cambiarlas.</p>
      ${campo({ nombre: "usuario", etiqueta: "Usuario", autocomplete: "off" })}
      ${campo({ nombre: "clave", etiqueta: "Clave", tipo: "password", autocomplete: "new-password" })}
      ${campo({ nombre: "token", etiqueta: "Token o llave de la API", tipo: "password", autocomplete: "new-password", ancho: true })}
      ${d.tiene_credenciales ? h`<label class="check ancho"><input type="checkbox" name="quitar_credenciales" value="1"> <span>Borrar las credenciales guardadas</span></label>` : ""}
      ${conPac && !d.tiene_credenciales ? h`<p class="ayuda-texto ancho">El conector queda listo para cuando lleguen el contrato, las credenciales y la documentación de la API del PAC. Mientras tanto, cada documento sale como comprobante.</p>` : ""}
      <div class="ancho acciones"><button class="btn btn-primario">${ico("save", 16)} Guardar</button></div>
    </form>`;
  return html(c, pagina(c.get("marco"), { titulo: "Factura electrónica", activo: "ajustes", ruta: "/ajustes/factura-electronica", migas: MIGAS("Factura electrónica"), cuerpo }));
});

ajustes.post("/ajustes/factura-electronica", async (c) => {
  exigirRol(c, ["gerencia", "administrador"]);
  const b = await formulario(c);
  const secreto = (k: string) => {
    const v = b[k];
    const s = Array.isArray(v) ? v[0] : v;
    return typeof s === "string" && s.trim() !== "" ? s.trim() : undefined;
  };
  const r = await correrAccion(c, "fe.configurar", {
    proveedor: txt(b, "proveedor"),
    ambiente: txt(b, "ambiente"),
    automatico: txt(b, "automatico") === "1",
    usuario: secreto("usuario"),
    clave: secreto("clave"),
    token: secreto("token"),
    quitar_credenciales: txt(b, "quitar_credenciales") === "1",
  });
  avisar(c, r.ok ? "Factura electrónica guardada." : r.mensaje, r.ok ? "ok" : "bad");
  return ir(c, "/ajustes/factura-electronica");
});
