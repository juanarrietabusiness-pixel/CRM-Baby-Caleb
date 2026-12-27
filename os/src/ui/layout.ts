import { decir } from "../nucleo/giro";
import { h, ico, raw, type Html } from "./html";
import type { Empresa } from "../nucleo/empresa";
import { textoSobre, acentoLegible } from "../nucleo/empresa";
import type { Usuario } from "../nucleo/contexto";
import type { Tema, Vista } from "../seguridad/sesiones";
import { NOMBRE_ROL } from "../nucleo/roles";
import { armarMenu, modoFacil, type Grupo } from "./menu";

export interface Marco {
  empresa: Empresa;
  usuario: Usuario;
  /** La empresa que alquila el sistema (ve «Mis clientes»). */
  plataforma?: boolean;
  tema?: Tema;
  /** Fácil o avanzado, si la persona escogió; si no, manda el negocio. */
  vista?: Vista;
  aviso?: { texto: string; tipo: "ok" | "bad" } | null;
}

export interface Miga {
  etiqueta: string;
  ruta?: string;
}

export interface Pagina {
  titulo: string;
  /** El módulo activo (para la barra lateral). */
  activo: string;
  /** Ruta actual con su ?query, para marcar el submenú. */
  ruta: string;
  migas?: Miga[];
  /** La pantalla ocupa todo el alto y cada columna se desliza por su lado (el chat). */
  lleno?: boolean;
  cuerpo: Html;
}

function iniciales(nombre: string): string {
  const p = nombre.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p.length > 1 ? (p[p.length - 1]?.[0] ?? "") : "")).toUpperCase() || "?";
}

function acentoSuave(hex: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m || !m[1]) return "rgba(30,144,255,.12)";
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},.14)`;
}

/** El color de la empresa en todos sus papeles. El de letra cambia con el tema para que siempre se lea. */
const estiloAcento = (acento: string): Html =>
  h`<style>:root{--accent:${raw(acento)};--on-accent:${raw(textoSobre(acento))};--accent-soft:${raw(acentoSuave(acento))};--accent-en-oscuro:${raw(acentoLegible(acento, "#0F1E33"))};--accent-en-claro:${raw(acentoLegible(acento, "#EEF3FA"))}}</style>`;

/** ¿Esta persona ve el modo fácil? */
export const esFacil = (marco: Marco): boolean => modoFacil(marco.empresa, marco.usuario.rol, marco.vista);

/** Pasar de fácil a avanzado con un toque. Es de cada persona. Quien lleva los libros siempre ve todo. */
const botonModo = (marco: Marco): Html | string =>
  marco.usuario.rol === "contador" ? "" : h`<form method="post" action="/ajustes/cuenta/vista" hx-boost="false"><input type="hidden" name="vista" value="${esFacil(marco) ? "avanzado" : "facil"}"><button class="app-enlace" style="width:100%;background:none;border:0">${ico(esFacil(marco) ? "layout-grid" : "sparkles", 18)}<span>${esFacil(marco) ? "Pasar a modo avanzado" : "Pasar a modo fácil"}</span></button></form>`;

/** Pasar de oscuro a claro con un toque. Recarga la página entera: el tema va en <html>. */
const botonTema = (tema: Tema): Html =>
  h`<form method="post" action="/ajustes/cuenta/apariencia" hx-boost="false"><input type="hidden" name="tema" value="${tema === "claro" ? "oscuro" : "claro"}"><button class="app-enlace" style="width:100%;background:none;border:0">${tema === "claro" ? ico("moon", 18) : ico("sun", 18)}<span>${tema === "claro" ? "Ver en oscuro" : "Ver en claro"}</span></button></form>`;

function marca(e: Empresa): Html {
  const nombre = e.nombre || "Mi empresa";
  return h`<a class="marca" href="/">
    ${e.logo_archivo ? h`<img src="/archivos/logo" alt="">` : h`<span class="inicial" aria-hidden="true">${iniciales(nombre).slice(0, 1)}</span>`}
    <span>${nombre}<small>Juancito Ads OS</small></span>
  </a>`;
}

function enlaceActual(ruta: string, destino: string): boolean {
  return ruta === destino || (destino !== "/" && !destino.includes("?") && ruta.split("?")[0] === destino && !ruta.includes("?"));
}

function entradaMenu(g: Grupo, p: Pagina, abierto: boolean): Html {
  // «Mi dinero» se reconoce por su ruta: la pantalla es del módulo de contabilidad.
  const id = p.ruta.startsWith("/dinero") ? "dinero" : p.activo;
  const activa = g.activos.includes(id);
  const chats = g.id === "crm" ? h`<b class="burbuja-n" data-sin-leer hidden></b>` : "";
  if (g.entradas.length <= 1) {
    return h`<a class="app-enlace" href="${g.entradas[0]?.ruta ?? "/"}" ${activa ? raw('aria-current="page"') : ""}>${ico(g.icono, 18)}<span>${g.nombre}</span>${chats}</a>`;
  }
  return h`<details class="app-grupo ${activa ? "activa" : ""}" ${activa || abierto ? raw("open") : ""} data-app="${g.id}">
      <summary>${ico(g.icono, 18)}<span>${g.nombre}</span>${chats}${ico("chevron-down", 14, "chev")}</summary>
      <div class="submenu">${g.entradas.map((e) => h`<a href="${e.ruta}" ${enlaceActual(p.ruta, e.ruta) ? raw('aria-current="page"') : ""}>${e.etiqueta}</a>`)}</div>
    </details>`;
}

function navApps(marco: Marco, p: Pagina): Html {
  const { principales, mas, sencillo } = armarMenu(marco.empresa, marco.usuario.rol, !!marco.plataforma, marco.vista);
  const enMas = mas.some((g) => g.activos.includes(p.activo) && !p.ruta.startsWith("/dinero"));
  const lista = h`${mas.map((g) => entradaMenu(g, p, false))}`;
  return h`${principales.map((g) => entradaMenu(g, p, g.id !== "inicio" && sencillo && g.id === "facturacion"))}
    ${!mas.length ? "" : sencillo
      ? h`<details class="app-mas" ${enMas ? raw("open") : ""}><summary>${ico("layout-grid", 18)}<span>Ver todo</span>${ico("chevron-down", 14, "chev")}</summary>${lista}</details>`
      : h`<h2 class="app-titulo">Más</h2>${lista}`}`;
}

/** En el teléfono, los mismos cinco abajo, con «Facturar» en el medio. */
function barraInferior(marco: Marco, p: Pagina): Html {
  const { principales } = armarMenu(marco.empresa, marco.usuario.rol, false, marco.vista);
  const tiene = (id: string) => principales.some((g) => g.id === id);
  const enDinero = p.ruta.startsWith("/dinero");
  const boton = (ruta: string, icono: string, texto: string, activo: boolean, extra: Html | string = "", clase = "") =>
    h`<a href="${ruta}" class="${clase}" ${activo ? raw('aria-current="page"') : ""}>${ico(icono, 20)}<span>${texto}</span>${extra}</a>`;
  const clientes = tiene("contactos") ? boton("/contactos?f=clientes", "users", "Clientes", p.activo === "contactos") : boton("/guia", "compass", "Guía", p.activo === "guia");
  const facturar = tiene("facturacion") && marco.usuario.rol !== "contador";
  const chats = tiene("crm") ? boton("/conversaciones", "messages-square", "Chats", p.activo === "crm", h`<b class="burbuja-n" data-sin-leer hidden></b>`) : null;
  const dinero = tiene("dinero") ? boton("/dinero", "hand-coins", "Mi dinero", enDinero) : null;
  return h`<nav class="barra-inferior" aria-label="Navegación rápida">
  ${boton("/", "house", "Inicio", p.activo === "inicio")}
  ${chats ?? clientes}
  ${facturar ? boton("/facturas/nueva", "plus", "Facturar", p.ruta.startsWith("/facturas/nueva"), "", "principal-abajo") : boton("/guia", "compass", "Guía", p.activo === "guia")}
  ${dinero ?? (chats ? clientes : h`<button type="button" data-abrir-paleta aria-label="Buscar en todo">${ico("search", 20)}<span>Buscar</span></button>`)}
  <button type="button" id="abrir-cajon" aria-expanded="false" aria-controls="cajon">${ico("menu", 20)}<span>Menú</span></button>
</nav>`;
}

export function pagina(marco: Marco, p: Pagina): Html {
  const e = marco.empresa;
  const acento = /^#[0-9a-f]{6}$/i.test(e.color_acento) ? e.color_acento : "#1E90FF";
  const migas = p.migas ?? [];
  const tema = marco.tema ?? "oscuro";
  const conChat = e.encendidos.some((m) => m.id === "crm") && ["vendedor", "gerencia", "administrador"].includes(marco.usuario.rol);
  return h`<!doctype html>
<html lang="es" data-tema="${tema}" data-modo="${esFacil(marco) ? "facil" : "avanzado"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<title>${p.titulo} · ${e.nombre || "Juancito Ads OS"}</title>
${tema === "equipo" ? h`<meta name="theme-color" media="(prefers-color-scheme: light)" content="#EEF3FA"><meta name="theme-color" media="(prefers-color-scheme: dark)" content="#050D1F">` : h`<meta name="theme-color" content="${tema === "claro" ? "#EEF3FA" : "#050D1F"}">`}
<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">
<link rel="apple-touch-icon" href="/icono-180.png">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Hanken+Grotesk:wght@400;500;600;700&family=Inter:wght@500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/os.css">
<script src="/htmx.min.js" defer></script>
<script src="/os.js" defer></script>
${estiloAcento(acento)}
</head>
<body hx-boost="true"${conChat ? raw(' data-chat') : ""}>
<div class="sin-conexion" id="sin-conexion" role="status" hidden>${ico("wifi-off", 16)} Sin conexión, reintentando…</div>
<div class="progreso" aria-hidden="true"></div>
<a class="saltar" href="#contenido">Saltar al contenido</a>
<div class="app">
  <aside class="lateral d-only" aria-label="Aplicaciones">
    ${marca(e)}
    <nav class="apps" aria-label="Menú principal">${navApps(marco, p)}</nav>
    <div class="lateral-pie">
      <a class="app-enlace avz" href="/guia">${ico("compass", 18)}<span>Guía</span></a>
      <label class="avz"><input type="checkbox" id="recoger"> Recoger automáticamente</label>
    </div>
  </aside>
  <div class="principal">
    <header class="barra">
      <div style="min-width:0">
        ${migas.length ? h`<nav class="migas" aria-label="Migas de pan">${migas.map((m, i) => h`${i ? h`<span aria-hidden="true">/</span>` : ""}${m.ruta ? h`<a href="${m.ruta}">${m.etiqueta}</a>` : h`<span>${m.etiqueta}</span>`}`)}</nav>` : ""}
        <h1>${p.titulo}</h1>
      </div>
      <div class="barra-der">
        <button type="button" class="buscador" data-abrir-paleta aria-label="Buscar en todo (Ctrl K)">${ico("search", 16)}<span class="txt">Buscar…</span><span class="tecla">Ctrl K</span></button>
        <button type="button" class="btn btn-ayuda" data-abrir-ayudante aria-haspopup="dialog" aria-label="Ayuda" title="Ayuda (Ctrl J)">${ico("circle-help", 18)}<span class="d-only">Ayuda</span></button>
        <details class="d-only" style="position:relative">
          <summary class="avatar" style="cursor:pointer;list-style:none" aria-label="Mi cuenta">${iniciales(marco.usuario.nombre)}</summary>
          <div class="tarjeta" style="position:absolute;right:0;top:46px;width:240px;padding:8px;z-index:40;display:flex;flex-direction:column;gap:2px">
            <div style="padding:8px 10px"><b>${marco.usuario.nombre}</b><div class="ayuda-texto">${NOMBRE_ROL[marco.usuario.rol]}</div></div>
            <a class="app-enlace" href="/ajustes/cuenta">${ico("user", 16)} Mi cuenta y llaves</a>
            ${botonModo(marco)}
            ${botonTema(tema)}
            <button type="button" class="app-enlace" data-instalar hidden style="width:100%;background:none;border:0">${ico("monitor-down", 16)} Instalar como aplicación</button>
            <form method="post" action="/salir" hx-boost="false"><button class="app-enlace" style="width:100%;background:none;border:0">${ico("log-out", 16)} Cerrar sesión</button></form>
          </div>
        </details>
      </div>
    </header>
    <main class="contenido${p.lleno ? " lleno" : ""}" id="contenido" tabindex="-1">
      ${marco.usuario.id === "usr_soporte" ? h`<div class="aviso aviso-warn" role="status">${ico("life-buoy", 18)}<span>Está dentro como <b>Soporte</b> de ${e.nombre}. Todo lo que haga queda anotado a nombre de Soporte, y lo delicado lo confirma el negocio.</span></div>` : ""}
      ${!marco.plataforma && (e.servicio === "suspendido" || (e.servicio === "por_pagar" && ["gerencia", "administrador"].includes(marco.usuario.rol)))
        ? h`<div class="aviso ${e.servicio === "suspendido" ? "aviso-bad" : "aviso-warn"}" role="status">${ico("triangle-alert", 18)}<span>${e.servicio_texto} ${e.servicio_enlace ? h`<a href="${e.servicio_enlace}" target="_blank" rel="noopener" hx-boost="false">Ver la factura</a> · ` : ""}<a href="/soporte">Escribir a soporte</a></span></div>` : ""}
      ${marco.aviso ? h`<div class="aviso ${marco.aviso.tipo === "ok" ? "aviso-ok" : "aviso-bad"}" role="status">${ico(marco.aviso.tipo === "ok" ? "circle-check" : "triangle-alert", 18)}<span>${marco.aviso.texto}</span></div>` : ""}
      ${p.cuerpo}
    </main>
  </div>
</div>

${barraInferior(marco, p)}

<div class="cajon" id="cajon" role="dialog" aria-modal="true" aria-label="Menú" hidden>
  <div style="display:flex;align-items:center;justify-content:space-between">
    ${marca(e)}
    <button type="button" class="btn btn-icono" id="cerrar-cajon" aria-label="Cerrar menú">${ico("x", 20)}</button>
  </div>
    <nav class="apps" aria-label="Menú completo">${navApps(marco, p)}</nav>
  <h2>Ayuda</h2>
  <a class="app-enlace" href="/guia">${ico("compass", 18)}<span>Guía: ¿dónde se hace?</span></a>
  <h2>Cuenta</h2>
  <div class="ayuda-texto" style="padding:4px 10px">${marco.usuario.nombre} · ${NOMBRE_ROL[marco.usuario.rol]}</div>
  <a class="app-enlace" href="/ajustes/cuenta">${ico("user", 18)}<span>Mi cuenta y llaves</span></a>
  ${botonModo(marco)}
            ${botonTema(tema)}
  <button type="button" class="app-enlace" data-instalar hidden style="width:100%;background:none;border:0">${ico("monitor-down", 18)}<span>Instalar como aplicación</span></button>
  <form method="post" action="/salir" hx-boost="false"><button class="app-enlace" style="width:100%;background:none;border:0">${ico("log-out", 18)}<span>Cerrar sesión</span></button></form>
</div>

<div class="capa" id="paleta" hidden>
  <div class="paleta" role="dialog" aria-modal="true" aria-label="Buscar en todo">
    <input type="search" id="paleta-q" name="q" placeholder="${decir(e.modo, "Buscar contactos, productos, tareas… o «¿cómo…?»")}" autocomplete="off" aria-label="Buscar en todo"
      hx-get="/buscar" hx-trigger="input changed delay:150ms, paleta-abierta" hx-target="#paleta-res" hx-boost="false">
    <div class="paleta-res" id="paleta-res" role="listbox"></div>
  </div>
</div>
<div class="capa capa-lado" id="ayudante" hidden>
  <div class="ayudante" role="dialog" aria-modal="true" aria-label="Ayuda">
    <div class="ayuda-cabeza">${ico("circle-help", 18)}<h2>Ayuda</h2><button type="button" class="btn btn-icono" data-cerrar-ayudante aria-label="Cerrar">${ico("x", 18)}</button></div>
    <div id="ayudante-res"></div>
  </div>
</div>
<div id="modal-root"></div>
<div id="toast-root" aria-live="polite"></div>
</body>
</html>`;
}

/** Página suelta (ingreso, instalación), sin barra lateral. */
export function paginaSuelta(titulo: string, cuerpo: Html, acento = "#1E90FF"): Html {
  return h`<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${titulo} · Juancito Ads OS</title>
<meta name="theme-color" content="#050D1F">
<meta name="robots" content="noindex">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Hanken+Grotesk:wght@400;500;600;700&family=Inter:wght@500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/os.css">
<script src="/htmx.min.js" defer></script>
<script src="/os.js" defer></script>
${estiloAcento(acento)}
</head>
<body>
<main class="acceso" id="contenido">${cuerpo}</main>
</body>
</html>`;
}
