import { Hono } from "hono";
import type { Env } from "./env";
import type { App } from "./rutas/comun";
import { COOKIE_AVISO, despuesDe, esSegura, html, leerAviso } from "./rutas/comun";
import { acceso } from "./rutas/acceso";
import { inicio } from "./rutas/inicio";
import { contactos } from "./rutas/contactos";
import { articulos } from "./rutas/articulos";
import { ajustes } from "./rutas/ajustes";
import { ventas } from "./rutas/ventas";
import { facturar } from "./rutas/facturar";
import { facturas } from "./rutas/facturas";
import { plataforma } from "./rutas/plataforma";
import { dinero } from "./rutas/dinero";
import { gastos } from "./rutas/gastos";
import { publico } from "./rutas/publico";
import { bot } from "./rutas/bot";
import { primerdia } from "./rutas/primerdia";
import { conversaciones } from "./rutas/conversaciones";
import { conocimiento } from "./rutas/conocimiento";
import { conexiones } from "./rutas/conexiones";
import { contabilidad } from "./rutas/contabilidad";
import { estadisticas } from "./rutas/estadisticas";
import { inventario } from "./rutas/inventario";
import { compras } from "./rutas/compras";
import { envios } from "./rutas/envios";
import { tienda } from "./rutas/tienda";
import { apiWeb } from "./rutas/api-web";
import { nomina } from "./rutas/nomina";
import { agente } from "./rutas/agente";
import { marketing } from "./rutas/marketing";
import { socios } from "./rutas/socios";
import { COOKIE_EMPRESA, buscarEmpresa, empresaDePeticion, empresaPorHost, leerCookie, recursosDe } from "./plataforma/tenencia";
import { EMPRESAS } from "./plataforma/empresas.gen";
import { hacerRespaldo } from "./plataforma/respaldos";
import { CRON_HORA, tareasDeCadaHora, tareasDelBot } from "./bot/cron";
import { servidorMcp } from "./mcp/servidor";
import { oauthPermiso, oauthPublico, urlMetadatosRecurso } from "./rutas/oauth";
import { leerEmpresa } from "./nucleo/empresa";
import { ErrorUsuario } from "./nucleo/errores";
import { ID_SOPORTE } from "./nucleo/plan";
import { anotarFalla } from "./nucleo/fallas";
import { COOKIE_SESION, cookieBorrar, leerSesion, type Sesion } from "./seguridad/sesiones";
import { h, ico } from "./ui/html";
import { pagina, paginaSuelta } from "./ui/layout";
import { aviso } from "./ui/componentes";

const app = new Hono<App>();

// Cabeceras de seguridad en todo lo que sale del Worker.
app.use("*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "same-origin");
  c.header("X-Frame-Options", "DENY");
  c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (esSegura(c)) c.header("Strict-Transport-Security", "max-age=31536000");
});

/** La sesión ya comprobada, para la página que se pinta en el mismo viaje del botón. */
const HEREDADA = new WeakMap<Request, Sesion>();

/**
 * Un solo viaje por botón. Antes: el botón contestaba «vaya a tal página» y el
 * navegador volvía a pedirla. Ahora, si el panel lo pide (X-Directo), aquí
 * mismo se pinta esa página y va en la respuesta. Si algo no cuadra (otra
 * redirección, un error), se deja el HX-Location de siempre.
 */
app.use("*", async (c, next) => {
  await next();
  const donde = c.res.headers.get("hx-location");
  if (!donde || !c.req.header("x-directo") || c.res.status !== 200) return;
  const ruta = (JSON.parse(donde) as { path?: string }).path ?? "";
  if (!ruta.startsWith("/") || ruta.startsWith("//")) return;
  const puestas = c.res.headers.getSetCookie();
  const galletas = new Map((c.req.header("cookie") ?? "").split(/;\s*/).filter(Boolean).map((x) => [x.slice(0, x.indexOf("=")), x.slice(x.indexOf("=") + 1)]));
  for (const p of puestas) {
    const par = p.split(";")[0]!;
    const k = par.slice(0, par.indexOf("="));
    if (/max-age=0/i.test(p)) galletas.delete(k);
    else galletas.set(k, par.slice(par.indexOf("=") + 1));
  }
  const url = new URL(ruta, c.req.url);
  const pedido = new Request(url, { headers: { cookie: [...galletas].map(([k, v]) => `${k}=${v}`).join("; "), "hx-request": "true" }, redirect: "manual" });
  const s = c.get("sesion");
  if (s) HEREDADA.set(pedido, s);
  const r = await app.fetch(pedido, c.env, c.executionCtx);
  if (r.status !== 200 || r.headers.has("hx-redirect") || r.headers.has("hx-location") || !(r.headers.get("content-type") ?? "").startsWith("text/html")) return;
  const h2 = new Headers(r.headers);
  for (const p of puestas) if (!p.startsWith(`${COOKIE_AVISO}=`)) h2.append("set-cookie", p);
  h2.set("HX-Push-Url", url.pathname + url.search);
  // Vuelve a la misma pantalla: se cambia solo el contenido, sin mover el menú ni saltar arriba.
  const actual = c.req.header("hx-current-url");
  if (actual && URL.canParse(actual) && new URL(actual).pathname === url.pathname) {
    h2.set("HX-Retarget", "#contenido");
    h2.set("HX-Reselect", "#contenido");
    h2.set("HX-Reswap", "outerHTML show:none");
  }
  c.res = undefined;
  c.res = new Response(r.body, { status: 200, headers: h2 });
});

app.get("/salud", (c) => c.json({ ok: true, version: c.env.OS_VERSION ?? "dev" }));

// ── MCP: la llave dice de qué empresa es; el subdominio, si lo hay, también ──
app.all("/mcp", (c) => {
  const u = new URL(c.req.url);
  const e = empresaPorHost(u.host);
  return servidorMcp(c.req.raw, c.env, e, e ? urlMetadatosRecurso(u.origin) : undefined, despuesDe(c));
});
// ── OAuth del MCP (conector de claude.ai): metadatos, registro y canje, sin sesión ──
app.route("/", oauthPublico);
app.all("/e/:slug/mcp", (c) => {
  const e = buscarEmpresa(c.req.param("slug"));
  if (!e) return c.json({ error: "no existe esa empresa" }, 404);
  return servidorMcp(c.req.raw, c.env, e, undefined, despuesDe(c));
});

// ── Webhooks de los canales y documentos firmados: sin sesión, la URL dice la empresa ──
app.route("/", publico);
// ── La API de la tienda web: sin sesión, con su propia llave ──
app.route("/", apiWeb);

// ── En la URL compartida (workers.dev) se elige la empresa con /e/<slug> ──
app.get("/e/:slug", (c) => {
  const e = buscarEmpresa(c.req.param("slug"));
  if (!e) return c.notFound();
  c.header("Set-Cookie", `${COOKIE_EMPRESA}=${e.slug}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${esSegura(c) ? "; Secure" : ""}`, { append: true });
  // Cambiar de empresa cierra la sesión de la anterior en este navegador.
  c.header("Set-Cookie", cookieBorrar(COOKIE_SESION, esSegura(c)), { append: true });
  const destino = c.req.query("a");
  return c.redirect(destino && destino.startsWith("/") && !destino.startsWith("//") ? destino : "/", 302);
});

// ── Empresa de la petición. Nunca se adivina. ────────────────────────────
app.use("*", async (c, next) => {
  const e = empresaDePeticion(c.req.raw);
  if (!e) {
    return c.html(
      paginaSuelta("Juancito Ads OS", h`<div class="caja">${ico("building-2", 24)}<h1 style="font-size:20px;font-weight:700">Juancito Ads OS</h1><p class="ayuda-texto">Entre por el enlace de su empresa (por ejemplo, <span class="mono">suempresacrm.juancitoads.com</span>).</p></div>`).s,
      404,
    );
  }
  const { db, r2 } = recursosDe(c.env, e);
  c.set("empresaReg", e);
  c.set("db", db);
  c.set("r2", r2);
  await next();
});

// Formularios solo desde la misma página (además de SameSite=Lax).
app.use("*", async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const origen = c.req.header("origin");
    if (origen && origen !== "null" && new URL(origen).host !== new URL(c.req.url).host) {
      return c.text("Petición de otro sitio rechazada.", 403);
    }
  }
  await next();
});

// La ficha de la aplicación instalable: con el nombre y el color de la empresa.
app.get("/manifest.webmanifest", async (c) => {
  const e = await leerEmpresa(c.get("db"));
  const nombre = e.nombre || "Juancito Ads OS";
  c.header("Cache-Control", "private, max-age=3600");
  return c.body(
    JSON.stringify({
      name: nombre, short_name: nombre.slice(0, 20), id: "/", start_url: "/", scope: "/", display: "standalone", lang: "es", background_color: "#050D1F", theme_color: "#050D1F",
      icons: [{ src: "/icono-192.png", sizes: "192x192", type: "image/png" }, { src: "/icono-512.png", sizes: "512x512", type: "image/png" }, { src: "/icono-lleno.png", sizes: "512x512", type: "image/png", purpose: "maskable" }],
      shortcuts: [{ name: "Conversaciones", url: "/conversaciones" }, { name: "Nueva factura", url: "/facturas/nueva" }],
    }),
    200,
    { "content-type": "application/manifest+json; charset=utf-8" },
  );
});

app.route("/", acceso);
// La pantalla de «Permitir» mira la sesión ella misma (y si no hay, manda a entrar y vuelve).
app.route("/", oauthPermiso);

// ── Sesión: todo lo demás exige haber entrado ────────────────────────────
app.use("*", async (c, next) => {
  const db = c.get("db");
  const ahora = Date.now();
  // La página que se trae antes de hacer clic (el ratón pasó por encima): ni cuenta como actividad ni gasta el aviso.
  const precarga = c.req.header("hx-preloaded") === "true" && c.req.method === "GET";
  // Las dos lecturas van a la vez. Lo que se refresca solo (X-Vivo) no cuenta como actividad de la persona.
  const leyendo = leerEmpresa(db);
  const [empresa, s] = await Promise.all([
    leyendo,
    HEREDADA.get(c.req.raw) ??
      leerSesion(db, leerCookie(c.req.header("cookie") ?? null, COOKIE_SESION), ahora, leyendo.then((e) => (e.ajustes.seguridad as { inactividad_min?: number } | undefined)?.inactividad_min), !c.req.header("x-vivo") && !precarga),
  ]);
  if (!empresa.instalada) return c.redirect("/instalar", 302);
  const fuera = (ruta: string) => {
    if (c.req.header("hx-request")) {
      c.header("HX-Redirect", ruta);
      return c.body(null, 200);
    }
    return c.redirect(ruta, c.req.method === "GET" ? 302 : 303);
  };
  if (!s) return fuera("/ingresar");
  if (s.dosfaPendiente) return fuera("/ingresar/2fa");
  if (s.usuario.rol === "agente") return fuera("/ingresar");
  if (s.debeCambiarClave && !/^\/(ajustes\/cuenta|archivos\/logo)/.test(new URL(c.req.url).pathname)) return fuera("/ajustes/cuenta/clave-nueva");
  // Soporte entra a ayudar: la cuenta, las personas, las llaves y los respaldos son del negocio.
  if (s.usuario.id === ID_SOPORTE && /^\/ajustes\/(cuenta(?!\/vista)|usuarios|llaves|respaldos|seguridad)/.test(new URL(c.req.url).pathname)) throw new ErrorUsuario("Eso lo hace una persona del negocio, no Soporte.", "prohibido");
  const aviso = precarga ? null : leerAviso(leerCookie(c.req.header("cookie") ?? null, COOKIE_AVISO));
  if (aviso) c.header("Set-Cookie", `${COOKIE_AVISO}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${esSegura(c) ? "; Secure" : ""}`, { append: true });
  c.set("sesionId", s.id);
  c.set("sesion", s);
  c.set("ctx", { env: c.env, empresa: c.get("empresaReg"), db, r2: c.get("r2"), usuario: s.usuario, canal: "panel", ahora, origen: new URL(c.req.url).origin, despues: despuesDe(c), leida: empresa, mirando: precarga });
  c.set("marco", { empresa, usuario: s.usuario, tema: s.tema, vista: s.vista, aviso, plataforma: c.get("empresaReg").plataforma });
  // Lo precargado vive unos segundos en ESE navegador: al hacer clic ya está. Después de guardar algo, os.js lo salta.
  c.header("Cache-Control", precarga ? "private, max-age=6" : "no-store");
  if (precarga) c.header("Vary", "HX-Request");
  await next();
});

app.route("/", inicio);
app.route("/", plataforma);
app.route("/", contactos);
app.route("/", articulos);
app.route("/", ventas);
app.route("/", facturar);
app.route("/", facturas);
app.route("/", dinero);
app.route("/", gastos);
app.route("/", conversaciones);
app.route("/", bot);
app.route("/", primerdia);
app.route("/", conocimiento);
app.route("/", conexiones);
app.route("/", contabilidad);
app.route("/", estadisticas);
app.route("/", inventario);
app.route("/", compras);
app.route("/", envios);
app.route("/", tienda);
app.route("/", marketing);
app.route("/", agente);
app.route("/", nomina);
app.route("/", socios);
app.route("/", ajustes);

app.notFound((c) => {
  const marco = c.get("marco");
  const cuerpo = h`<div class="vacio">${ico("compass", 36)}<b>No encontré esa página</b><span class="ayuda-texto">Puede que el módulo esté apagado o que el enlace sea viejo.</span><a class="btn" href="/">Ir al Inicio</a></div>`;
  if (marco) return c.html(pagina(marco, { titulo: "No encontrado", activo: "", ruta: c.req.path, cuerpo }).s, 404);
  return c.html(paginaSuelta("No encontrado", h`<div class="caja">${cuerpo}</div>`).s, 404);
});

app.onError((err, c) => {
  const marco = c.get("marco");
  if (err instanceof ErrorUsuario) {
    const cuerpo = h`${aviso(err.message, "bad")}<a class="btn" href="/">Ir al Inicio</a>`;
    if (marco) return html(c, pagina(marco, { titulo: err.codigo === "prohibido" ? "Sin permiso" : "No se pudo", activo: "", ruta: c.req.path, cuerpo }), err.status);
    return html(c, paginaSuelta("No se pudo", h`<div class="caja">${cuerpo}</div>`), err.status);
  }
  console.error("error no esperado", c.req.method, c.req.path, err);
  // Queda anotado en la base del negocio (dónde y qué clase de falla, sin datos) para quien lo alquila.
  const base = c.get("db");
  if (base) {
    const p = anotarFalla(base, c.req.method, c.req.path, err).catch(() => undefined);
    try { c.executionCtx.waitUntil(p); } catch { /* en pruebas no hay a quién dejárselo */ }
  }
  const cuerpo = h`${aviso("Algo falló de nuestro lado. Ya quedó registrado; intente de nuevo en un momento.", "bad")}<a class="btn" href="/">Ir al Inicio</a>`;
  if (marco) return html(c, pagina(marco, { titulo: "Algo falló", activo: "", ruta: c.req.path, cuerpo }), 500);
  return html(c, paginaSuelta("Algo falló", h`<div class="caja">${cuerpo}</div>`), 500);
});

export default {
  fetch: app.fetch,
  /** Cada día: respaldo comprobado de cada empresa, una por una. */
  async scheduled(ev: ScheduledController, env: Env, ctx: ExecutionContext) {
    // Cada hora del día (CRON_HORA): las tandas de las campañas. De madrugada: respaldo y lo demás.
    const cadaHora = ev.cron === CRON_HORA;
    ctx.waitUntil(
      (async () => {
        for (const e of EMPRESAS) {
          if (cadaHora) {
            try {
              await tareasDeCadaHora(env, e, Date.now());
            } catch (err) {
              console.error(`tareas de la hora ${e.slug} fallaron`, err);
            }
            continue;
          }
          try {
            const r = await hacerRespaldo(env, e, Date.now());
            console.log(`respaldo ${e.slug}: ${r.filas} filas, verificado=${r.verificado}`);
          } catch (err) {
            console.error(`respaldo ${e.slug} falló`, err);
          }
          try {
            await tareasDelBot(env, e, Date.now());
          } catch (err) {
            console.error(`tareas del bot ${e.slug} fallaron`, err);
          }
        }
      })(),
    );
  },
} satisfies ExportedHandler<Env>;

export { app };
