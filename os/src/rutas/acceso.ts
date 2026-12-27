import { Hono } from "hono";
import type { App, C } from "./comun";
import { esSegura, formulario, html, ir, txt } from "./comun";
import { h, ico, raw } from "../ui/html";
import { paginaSuelta } from "../ui/layout";
import { campo, aviso } from "../ui/componentes";
import { leerEmpresa } from "../nucleo/empresa";
import { correr, id, uno } from "../nucleo/db";
import { ingresar, registrarAcceso } from "../seguridad/acceso";
import { claveSegura, cifrar, descifrar, hashClave, iguales, sha256 } from "../seguridad/cripto";
import { COOKIE_EQUIPO, COOKIE_SESION, cookieBorrar, cookieEquipo, equipoRecordado, recordarEquipo, cookieSesion, completarDosfa, crearSesion, leerSesion, cerrarSesion } from "../seguridad/sesiones";
import { nuevosCodigos, usarCodigo } from "../seguridad/respaldo";
import { nuevoSecretoTotp, uriTotp, verificarTotp } from "../seguridad/totp";
import { correoValido } from "../nucleo/formatos";
import { leerCookie } from "../plataforma/tenencia";
import { destinoTrasIngreso } from "./oauth";
import { entrarComoSoporte } from "../seguridad/soporte";

export const acceso = new Hono<App>();

const ip = (c: C) => c.req.header("cf-connecting-ip") ?? null;
const navegador = (c: C) => c.req.header("user-agent") ?? null;

function cajaIngreso(nombre: string, error?: string, correo = "") {
  return h`<div class="caja">
    <div style="display:flex;align-items:center;gap:10px">${ico("lock", 22)}<div><h1 style="font-size:20px;font-weight:700">${nombre || "Juancito Ads OS"}</h1><div class="ayuda-texto">Entre con su correo y contraseña.</div></div></div>
    ${error ? aviso(error, "bad") : ""}
    <form method="post" action="/ingresar" style="display:flex;flex-direction:column;gap:14px">
      ${campo({ nombre: "correo", etiqueta: "Correo", tipo: "email", valor: correo, requerido: true, autocomplete: "username" })}
      ${campo({ nombre: "clave", etiqueta: "Contraseña", tipo: "password", requerido: true, autocomplete: "current-password" })}
      <button class="btn btn-primario" style="width:100%">Entrar</button>
    </form>
    <p class="ayuda-texto" style="font-size:12px">¿Olvidó su contraseña? Pídale a un administrador de su empresa que la restablezca en Ajustes › Usuarios.</p>
  </div>`;
}

acceso.get("/ingresar", async (c) => {
  const e = await leerEmpresa(c.get("db"));
  if (!e.instalada) return c.redirect("/instalar", 302);
  return html(c, paginaSuelta("Entrar", cajaIngreso(e.nombre), e.color_acento));
});

acceso.post("/ingresar", async (c) => {
  const db = c.get("db");
  const e = await leerEmpresa(db);
  const b = await formulario(c);
  const correo = txt(b, "correo") ?? "";
  const r = await ingresar(db, { correo, clave: txt(b, "clave") ?? "", ip: ip(c), navegador: navegador(c), ahora: Date.now() });
  if (!r.ok) return html(c, paginaSuelta("Entrar", cajaIngreso(e.nombre, r.mensaje, correo), e.color_acento), 401);
  // En un equipo que la persona pidió recordar, el código ya se dio: no se repite.
  const conocido = r.necesita2fa && (await equipoRecordado(db, leerCookie(c.req.header("cookie") ?? null, COOKIE_EQUIPO), r.usuarioId, Date.now()));
  const pideCodigo = r.necesita2fa && !conocido;
  const pendiente = pideCodigo || r.debeActivar2fa;
  const t = await crearSesion(db, r.usuarioId, { ip: ip(c), navegador: navegador(c), dosfaPendiente: pendiente, ahora: Date.now() });
  c.header("Set-Cookie", cookieSesion(t, esSegura(c)), { append: true });
  if (!pendiente) await registrarAcceso(db, { evento: "ingreso", usuarioId: r.usuarioId, correo, ip: ip(c), navegador: navegador(c), ahora: Date.now() });
  if (conocido) await registrarAcceso(db, { evento: "equipo_recordado", usuarioId: r.usuarioId, correo, ip: ip(c), navegador: navegador(c), ahora: Date.now() });
  return c.redirect(pideCodigo ? "/ingresar/2fa" : r.debeActivar2fa ? "/ingresar/activar-2fa" : destinoTrasIngreso(c, "/"), 303);
});

async function sesionPendiente(c: C) {
  const s = await leerSesion(c.get("db"), leerCookie(c.req.header("cookie") ?? null, COOKIE_SESION), Date.now());
  return s;
}

acceso.get("/ingresar/2fa", async (c) => {
  const s = await sesionPendiente(c);
  if (!s) return c.redirect("/ingresar", 302);
  if (!s.dosfaPendiente) return c.redirect("/", 302);
  return html(c, paginaSuelta("Verificación", cajaDosfa()));
});

function cajaDosfa(error?: string) {
  return h`<div class="caja">
    <div style="display:flex;align-items:center;gap:10px">${ico("shield-check", 22)}<h1 style="font-size:20px;font-weight:700">Verificación en dos pasos</h1></div>
    <p class="ayuda-texto">Escriba el código de 6 dígitos de su app de autenticación.</p>
    ${error ? aviso(error, "bad") : ""}
    <form method="post" action="/ingresar/2fa" style="display:flex;flex-direction:column;gap:14px">
      ${campo({ nombre: "codigo", etiqueta: "Código", requerido: true, autocomplete: "one-time-code", inputmode: "numeric", extra: 'pattern="[0-9 ]{6,7}" maxlength="7"' })}
      <label class="check"><input type="checkbox" name="recordar" value="1"> <span>Recordar este equipo 30 días<small class="ayuda-texto" style="display:block">No le pediremos el código aquí. Márquelo solo si es suyo.</small></span></label>
      <button class="btn btn-primario" style="width:100%">Verificar</button>
    </form>
    <details><summary class="ayuda-texto" style="cursor:pointer;min-height:44px;display:flex;align-items:center">No tengo mi teléfono</summary>
      <form method="post" action="/ingresar/2fa" style="display:flex;flex-direction:column;gap:14px">
        ${campo({ nombre: "respaldo", etiqueta: "Uno de sus códigos de respaldo", requerido: true, autocomplete: "off", placeholder: "abcde-fghjk", ayuda: "Los que guardó al activar la verificación. Cada uno sirve una vez." })}
        <button class="btn" style="width:100%">Entrar con este código</button>
      </form>
      <p class="ayuda-texto">¿Tampoco los tiene? Un administrador puede restablecer su acceso en Ajustes › Usuarios.</p></details>
  </div>`;
}

acceso.post("/ingresar/2fa", async (c) => {
  const db = c.get("db");
  const s = await sesionPendiente(c);
  if (!s) return c.redirect("/ingresar", 303);
  const u = await uno<{ totp_cifrado: string | null; totp_activo: number }>(db, "SELECT totp_cifrado, totp_activo FROM usuarios WHERE id = ?", s.usuario.id);
  if (!u?.totp_activo || !u.totp_cifrado) return c.redirect("/ingresar/activar-2fa", 303);
  const b = await formulario(c);
  const respaldo = txt(b, "respaldo");
  const okCodigo = respaldo ? await usarCodigo(db, s.usuario.id, respaldo, Date.now()) : await verificarTotp(await descifrar(u.totp_cifrado, c.env.OS_MASTER_KEY), txt(b, "codigo") ?? "");
  if (!okCodigo) {
    await registrarAcceso(db, { evento: "dosfa_fallo", usuarioId: s.usuario.id, correo: s.usuario.correo, ip: ip(c), navegador: navegador(c), ahora: Date.now() });
    const fallos = await uno<{ n: number }>(db, "SELECT COUNT(*) AS n FROM accesos WHERE usuario_id = ? AND evento = 'dosfa_fallo' AND en > ?", s.usuario.id, Date.now() - 15 * 60_000);
    if ((fallos?.n ?? 0) >= 5) {
      await cerrarSesion(db, s.id);
      await correr(db, "UPDATE usuarios SET bloqueado_hasta = ? WHERE id = ?", Date.now() + 15 * 60_000, s.usuario.id);
      c.header("Set-Cookie", cookieBorrar(COOKIE_SESION, esSegura(c)), { append: true });
      return html(c, paginaSuelta("Verificación", h`<div class="caja">${aviso("Demasiados códigos incorrectos. La cuenta queda en pausa 15 minutos.", "bad")}<a class="btn" href="/ingresar">Volver</a></div>`), 423);
    }
    return html(c, paginaSuelta("Verificación", cajaDosfa(respaldo ? "Ese código de respaldo no es correcto o ya se usó." : "Ese código no es correcto o ya venció. Pruebe con el nuevo.")), 401);
  }
  await completarDosfa(db, s.id);
  if (txt(b, "recordar") === "1") c.header("Set-Cookie", cookieEquipo(await recordarEquipo(db, s.usuario.id, navegador(c), Date.now()), esSegura(c)), { append: true });
  await registrarAcceso(db, { evento: respaldo ? "codigo_respaldo" : "dosfa_ok", usuarioId: s.usuario.id, correo: s.usuario.correo, ip: ip(c), navegador: navegador(c), ahora: Date.now() });
  await registrarAcceso(db, { evento: "ingreso", usuarioId: s.usuario.id, correo: s.usuario.correo, ip: ip(c), navegador: navegador(c), ahora: Date.now() });
  return c.redirect(destinoTrasIngreso(c, "/"), 303);
});

/** Activar 2FA: obligatorio para Gerencia y Administración, opcional para los demás. */
export function pantallaActivar2fa(secreto: string, uri: string, error?: string, accion = "/ingresar/activar-2fa") {
  return h`<div class="caja" style="max-width:480px">
    <div style="display:flex;align-items:center;gap:10px">${ico("shield-check", 22)}<h1 style="font-size:20px;font-weight:700">Active la verificación en dos pasos</h1></div>
    <p class="ayuda-texto">Su rol puede aprobar pagos y cambios importantes, así que además de la contraseña se pide un código del teléfono.</p>
    <ol class="ayuda-texto" style="padding-left:18px;list-style:decimal;display:flex;flex-direction:column;gap:6px">
      <li>Instale Google Authenticator, Microsoft Authenticator o 1Password en su teléfono.</li>
      <li>¿Está en el teléfono? Toque «Abrir en mi app». ¿En la computadora? Escanee el cuadro con la app.</li>
      <li>Escriba aquí el código de 6 dígitos que le muestra.</li>
    </ol>
    <a class="btn btn-primario solo-telefono" href="${uri}" hx-boost="false">${ico("smartphone", 16)} Abrir en mi app</a>
    <div id="qr" data-qr="${uri}" style="background:#fff;border-radius:12px;padding:12px;width:fit-content;margin:0 auto" aria-label="Código QR para la app de autenticación"></div>
    <details><summary class="ayuda-texto" style="cursor:pointer;min-height:44px;display:flex;align-items:center">No puedo escanear: escribir la clave a mano</summary>
    <div class="campo"><span class="lbl sr-only">Clave para escribir a mano</span><code class="mono" style="word-break:break-all;background:var(--bg);padding:10px;border-radius:10px;border:1px solid var(--line)">${secreto.replace(/(.{4})/g, "$1 ").trim()}</code></div></details>
    ${error ? aviso(error, "bad") : ""}
    <form method="post" action="${accion}" style="display:flex;flex-direction:column;gap:14px">
      ${campo({ nombre: "codigo", etiqueta: "Código de la app", requerido: true, autocomplete: "one-time-code", inputmode: "numeric", extra: 'maxlength="7"' })}
      <button class="btn btn-primario" style="width:100%">Activar</button>
    </form>
    <script src="https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js" defer></script>
  </div>`;
}

/** Los códigos de respaldo recién hechos: se enseñan una sola vez. */
export function cajaCodigos(codigos: string[], seguir: string, boton: string) {
  return h`<div class="caja" style="max-width:480px">
    <div style="display:flex;align-items:center;gap:10px">${ico("key-round", 22)}<h1 style="font-size:20px;font-weight:700">Guarde estos códigos</h1></div>
    <p>Si un día pierde el teléfono, con uno de estos entra. <b>Se ven solo ahora</b> y cada uno sirve una vez.</p>
    <pre class="codigo" id="codigos-respaldo" style="white-space:pre-wrap;line-height:1.9;columns:2">${codigos.join("\n")}</pre>
    <button type="button" class="btn" data-copiar="#codigos-respaldo">${ico("copy", 16)} Copiarlos</button>
    <p class="ayuda-texto">Una foto, un papel o su gestor de contraseñas: donde no dependa del mismo teléfono.</p>
    <a class="btn btn-primario" style="width:100%" href="${seguir}">${boton}</a>
  </div>`;
}

/** Guarda (cifrado) un secreto TOTP nuevo sin activarlo, o devuelve el que espera. */
export async function secretoEnEspera(c: C, usuarioId: string, correo: string): Promise<{ secreto: string; uri: string }> {
  const db = c.get("db");
  const u = await uno<{ totp_cifrado: string | null; totp_activo: number }>(db, "SELECT totp_cifrado, totp_activo FROM usuarios WHERE id = ?", usuarioId);
  let secreto: string;
  if (u?.totp_cifrado && !u.totp_activo) secreto = await descifrar(u.totp_cifrado, c.env.OS_MASTER_KEY);
  else {
    secreto = nuevoSecretoTotp();
    await correr(db, "UPDATE usuarios SET totp_cifrado = ?, totp_activo = 0 WHERE id = ?", await cifrar(secreto, c.env.OS_MASTER_KEY), usuarioId);
  }
  const e = await leerEmpresa(db);
  return { secreto, uri: uriTotp(secreto, correo, e.nombre || "Juancito Ads OS") };
}

export async function confirmarSecreto(c: C, usuarioId: string, codigo: string): Promise<boolean> {
  const db = c.get("db");
  const u = await uno<{ totp_cifrado: string | null }>(db, "SELECT totp_cifrado FROM usuarios WHERE id = ?", usuarioId);
  if (!u?.totp_cifrado) return false;
  if (!(await verificarTotp(await descifrar(u.totp_cifrado, c.env.OS_MASTER_KEY), codigo))) return false;
  await correr(db, "UPDATE usuarios SET totp_activo = 1, actualizado_en = ? WHERE id = ?", Date.now(), usuarioId);
  // Un autenticador nuevo: los equipos recordados con el anterior ya no valen.
  await correr(db, "UPDATE equipos_recordados SET olvidado = 1 WHERE usuario_id = ?", usuarioId);
  return true;
}

acceso.get("/ingresar/activar-2fa", async (c) => {
  const s = await sesionPendiente(c);
  if (!s) return c.redirect("/ingresar", 302);
  const { secreto, uri } = await secretoEnEspera(c, s.usuario.id, s.usuario.correo);
  return html(c, paginaSuelta("Verificación en dos pasos", pantallaActivar2fa(secreto, uri)));
});

acceso.post("/ingresar/activar-2fa", async (c) => {
  const s = await sesionPendiente(c);
  if (!s) return c.redirect("/ingresar", 303);
  const b = await formulario(c);
  if (!(await confirmarSecreto(c, s.usuario.id, txt(b, "codigo") ?? ""))) {
    const { secreto, uri } = await secretoEnEspera(c, s.usuario.id, s.usuario.correo);
    return html(c, paginaSuelta("Verificación en dos pasos", pantallaActivar2fa(secreto, uri, "Ese código no coincide. Revise la hora del teléfono y pruebe con el código nuevo.")), 401);
  }
  await completarDosfa(c.get("db"), s.id);
  await registrarAcceso(c.get("db"), { evento: "ingreso", usuarioId: s.usuario.id, correo: s.usuario.correo, ip: ip(c), navegador: navegador(c), ahora: Date.now() });
  const e = await leerEmpresa(c.get("db"));
  const sinConfigurar = !(e.ajustes.asistente as { terminado?: boolean } | undefined)?.terminado;
  const codigos = await nuevosCodigos(c.get("db"), s.usuario.id, Date.now());
  c.header("Cache-Control", "no-store");
  return html(c, paginaSuelta("Códigos de respaldo", cajaCodigos(codigos, destinoTrasIngreso(c, sinConfigurar ? "/asistente" : "/"), "Ya los guardé, seguir"), e.color_acento));
});

// Soporte entra con el pase que le dio el permiso del negocio: un solo uso, dos minutos.
acceso.get("/soporte/entrar", async (c) => {
  const pase = c.req.query("pase") ?? "";
  const t = pase.length >= 20 ? await entrarComoSoporte({ env: c.env, empresa: c.get("empresaReg"), db: c.get("db"), r2: c.get("r2") }, pase, { ip: ip(c), navegador: navegador(c), ahora: Date.now() }) : null;
  if (!t) return html(c, paginaSuelta("Soporte", h`<div class="caja">${aviso("Ese pase ya no sirve: se usa una sola vez y vence en dos minutos, o el negocio terminó el permiso. Pida otro desde Mis clientes.", "bad")}</div>`), 403);
  c.header("Set-Cookie", cookieSesion(t, esSegura(c)), { append: true });
  return c.redirect("/", 302);
});

acceso.post("/salir", async (c) => {
  const db = c.get("db");
  const s = await sesionPendiente(c);
  if (s) {
    await cerrarSesion(db, s.id);
    await registrarAcceso(db, { evento: "salida", usuarioId: s.usuario.id, correo: s.usuario.correo, ip: ip(c), navegador: navegador(c), ahora: Date.now() });
  }
  c.header("Set-Cookie", cookieBorrar(COOKIE_SESION, esSegura(c)), { append: true });
  return c.redirect("/ingresar", 303);
});

// ── Instalación: el primer usuario de una empresa recién creada ─────────────
function cajaInstalar(codigo: string, error?: string, v: Record<string, string> = {}) {
  return h`<div class="caja" style="max-width:480px">
    <div style="display:flex;align-items:center;gap:10px">${ico("sparkles", 22)}<div><h1 style="font-size:20px;font-weight:700">Bienvenido a Juancito Ads OS</h1><div class="ayuda-texto">Paso 1 de 3: su cuenta. Después, la verificación y su negocio.</div></div></div>
    <div class="pasos" aria-hidden="true"><span class="hecho"></span><span></span><span></span></div>
    ${error ? aviso(error, "bad") : ""}
    <form method="post" action="/instalar" style="display:flex;flex-direction:column;gap:14px">
      ${campo({ nombre: "codigo", etiqueta: "Código de instalación", valor: codigo, requerido: true, ayuda: "Viene en el enlace de instalación que le dio Juancito Ads. Sirve una sola vez." })}
      ${campo({ nombre: "nombre", etiqueta: "Su nombre", valor: v.nombre, requerido: true, autocomplete: "name" })}
      ${campo({ nombre: "correo", etiqueta: "Su correo", tipo: "email", valor: v.correo, requerido: true, autocomplete: "username" })}
      ${campo({ nombre: "clave", etiqueta: "Contraseña (10 o más, con letras y números)", tipo: "password", requerido: true, autocomplete: "new-password" })}
      <button class="btn btn-primario" style="width:100%">Crear cuenta y seguir</button>
    </form>
  </div>`;
}

acceso.get("/instalar", async (c) => {
  const e = await leerEmpresa(c.get("db"));
  if (e.instalada) return c.redirect("/ingresar", 302);
  return html(c, paginaSuelta("Instalar", cajaInstalar(c.req.query("codigo") ?? "")));
});

acceso.post("/instalar", async (c) => {
  const db = c.get("db");
  const e = await leerEmpresa(db);
  if (e.instalada) return c.redirect("/ingresar", 303);
  const b = await formulario(c);
  const v = { nombre: txt(b, "nombre") ?? "", correo: (txt(b, "correo") ?? "").toLowerCase() };
  const codigo = txt(b, "codigo") ?? "";
  const vuelve = (msg: string, status = 400) => html(c, paginaSuelta("Instalar", cajaInstalar(codigo, msg, v)), status);

  const valido =
    !!e.codigo_instalacion_hash && !!e.codigo_instalacion_vence && e.codigo_instalacion_vence > Date.now() && iguales(await sha256(codigo), e.codigo_instalacion_hash);
  if (!valido) {
    await registrarAcceso(db, { evento: "fallo", correo: v.correo, ip: ip(c), navegador: navegador(c), ahora: Date.now() });
    return vuelve("Ese código de instalación no es válido o ya venció. Pida uno nuevo a Juancito Ads.", 403);
  }
  if (v.nombre.length < 2) return vuelve("Escriba su nombre.");
  if (!correoValido(v.correo)) return vuelve("Ese correo no parece válido.");
  const clave = txt(b, "clave") ?? "";
  const debil = claveSegura(clave);
  if (debil) return vuelve(debil);

  const uid = id("usr");
  const ahora = Date.now();
  // Todo o nada: el usuario, la empresa marcada como instalada y el código gastado.
  const r = await db.batch([
    db.prepare("UPDATE empresa SET instalada = 1, codigo_instalacion_hash = NULL, codigo_instalacion_vence = NULL, actualizada_en = ? WHERE id = 1 AND instalada = 0").bind(ahora),
    db
      .prepare("INSERT INTO usuarios (id, nombre, correo, clave_hash, rol, creado_en, actualizado_en) SELECT ?, ?, ?, ?, 'administrador', ?, ? WHERE NOT EXISTS (SELECT 1 FROM usuarios)")
      .bind(uid, v.nombre, v.correo, await hashClave(clave), ahora, ahora),
    db
      .prepare("INSERT INTO bitacora (en, usuario_id, quien, canal, entidad, entidad_id, accion, despues) VALUES (?, ?, ?, 'panel', 'empresa', '1', 'instalada', ?)")
      .bind(ahora, uid, v.nombre, JSON.stringify({ administrador: v.correo })),
  ]);
  if (!r[1]?.meta.changes) return vuelve("Esta empresa ya se instaló.", 409);
  await registrarAcceso(db, { evento: "instalacion", usuarioId: uid, correo: v.correo, ip: ip(c), navegador: navegador(c), ahora });
  const t = await crearSesion(db, uid, { ip: ip(c), navegador: navegador(c), dosfaPendiente: true, ahora });
  c.header("Set-Cookie", cookieSesion(t, esSegura(c)), { append: true });
  return c.redirect("/ingresar/activar-2fa", 303);
});

