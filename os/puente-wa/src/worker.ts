// Puente de WhatsApp por código QR de Juancito Ads OS — `juancitoads-os-wa`.
//
// Worker APARTE del OS, a propósito: el OS se despliega varias veces por
// semana y un despliegue no debe tocar el socket de WhatsApp, y una imagen de
// contenedor que no construye no debe impedir publicar el OS. Lo peor que pasa
// así es que WhatsApp se cae y el OS sigue.
//
// Viene del puente del bot viejo (`puente-wa/` en la raíz del repo), que ya
// sostiene un número en producción. Lo que lo mantiene vivo se conserva TAL
// CUAL — antes de "simplificar" algo de aquí, lea docs/bitacora-whatsapp-qr.md:
//
//   1. `PuenteWa` extiende `Container`. Su `alarm()` deja siempre una alarma en
//      vuelo, y eso mantiene residente al Durable Object; el contenedor vive
//      mientras vive su DO. Por eso NUNCA se sobrescribe `alarm()`.
//   2. La vigilancia va por `schedule()` cada 30 s, sin retroceso, y tiene UN
//      solo dueño (`vigilar()`): cada `schedule()` agrega una tarea, y dos
//      dueños serían dos cadenas que se multiplican. (Mejora: además se borra
//      la pendiente antes de programar, así que nunca hay dos.)
//   3. `renewActivityTimeout()` en cada vigilancia: el contenedor sostiene un
//      socket y se queda callado, y sin esto la librería lo apagaría.
//   4. Un cron cada minuto, FUERA del DO: un desfibrilador que solo revive la
//      cadena cuando el latido se venció. Un vigilante que vive dentro de lo
//      que vigila no puede levantarlo cuando se cae del todo.
//   5. Prendido pero sin WhatsApp: primero se le pide reconectar (barato) y a
//      los cinco latidos seguidos se destruye y se levanta de cero (el martillo,
//      gratis en credenciales porque viven en D1).
//   6. «Esperando el QR» o «desvinculado» NO se reinician: eso solo cambiaría
//      el código que alguien está escaneando.
//
// Lo nuevo:
//   · Varias líneas (una por canal de cada empresa del OS), cada una con su
//     DO, su contenedor, sus filas en D1 y su propia llave.
//   · El cron revive TODAS las líneas encendidas, no un "único".
//   · OS ↔ puente por service binding en los dos sentidos: de Worker a Worker
//     en la misma cuenta, por la URL pública, Cloudflare responde 1042.
//   · El contenedor toma la imagen nueva solo: cada uno anota con qué imagen
//     arrancó y la vigilancia lo reinicia una vez cuando cambia.
//   · Desvincular borra TODAS las llaves de la línea, no solo `creds`: sin
//     `creds` las demás no sirven y se quedaban acumuladas.

import type { DurableObject } from "cloudflare:workers";
import { Container } from "@cloudflare/containers";
import {
  bearer,
  deParaElOs,
  huella,
  imagenCambio,
  jidParaEnviar,
  latidoVencido,
  lineaValida,
  llaveDeContenedor,
  pedazos,
  reinicioPedido,
  tokenEsApto,
  tokenPresentado,
  tokensIguales,
  veredictoDeSalud,
  FILAS_POR_IDA,
  LATIDOS_ANTES_DE_REINICIAR,
  VIGILANCIA_S,
} from "./comun";

export interface Env {
  WA: DurableObjectNamespace<PuenteWa>;
  DB: D1Database;
  /** URL pública de ESTE Worker. El contenedor no tiene bindings: vuelve a entrar por aquí. */
  PUENTE_BASE_URL: string;
  /** Service binding al OS (los mensajes que llegan). */
  OS?: Fetcher;
  /** La URL del OS que se pone en la petición; el salto va por el binding. */
  OS_URL: string;
  /** La clave compartida con el OS. La crea el workflow; solo ASCII. */
  PUENTE_WA_CLAVE: string;
  /** Huella de la imagen del contenedor desplegada (la pone el workflow). */
  IMAGEN?: string;
}

const PUERTO_CONTENEDOR = 8080;

/** Cuántas pre-keys se conservan al podar. Ver `podar`. */
const PRE_KEYS_A_CONSERVAR = 1000;

interface Diario {
  arrancadoEn: string;
  latidos: number;
  arranquesContenedor: number;
  ultimoArranque: string | null;
  ultimaMuerteVista: string | null;
  fallosSeguidos: number;
  ultimoLatidoEn: number | null;
  desconectadoSeguidos: number;
  ultimaConexionVista: string | null;
  reiniciosForzados: number;
  ultimoFalloDelLatido: string | null;
  ultimaSalida: string | null;
  /** Con qué imagen arrancó el contenedor que está corriendo. */
  imagen: string | null;
  /** Cuántas veces se reinició para tomar una imagen nueva. */
  cambiosDeImagen: number;
  /** Mensajes que el puente le pasó al OS y el OS aceptó, y los que no. */
  entregasOk: number;
  entregasFallidas: number;
  ultimaEntregaEn: string | null;
  /** El código HTTP con que contestó el OS la última vez (200 = recibido). */
  ultimoEstadoDelOs: number | null;
}

export class PuenteWa extends Container<Env> {
  override defaultPort = PUERTO_CONTENEDOR;

  /**
   * Largo a propósito: el trabajo del contenedor es justamente NO recibir
   * peticiones. Aun así no basta: `vigilar()` renueva la actividad a mano.
   */
  override sleepAfter = "6h";

  /** Baileys tiene que salir a wss://web.whatsapp.com. */
  override enableInternet = true;

  constructor(ctx: DurableObject["ctx"], env: Env) {
    super(ctx, env);
  }

  // ── La línea ─────────────────────────────────────────────────────────────

  /** El nombre de la línea queda en el DO la primera vez que el OS la enciende. */
  async #linea(): Promise<string | null> {
    return (await this.ctx.storage.get<string>("linea")) ?? null;
  }

  /**
   * Las variables del contenedor. Se ponen antes de cada arranque porque
   * dependen de la línea, que el DO no conoce hasta que el OS la enciende, y la
   * librería las lee al arrancar.
   */
  async #prepararVariables(): Promise<boolean> {
    const linea = await this.#linea();
    if (!linea || !this.env.PUENTE_WA_CLAVE) return false;
    this.envVars = {
      PORT: String(PUERTO_CONTENEDOR),
      PUENTE_URL: `${this.env.PUENTE_BASE_URL.replace(/\/$/, "")}/l/${linea}`,
      PUENTE_TOKEN: await llaveDeContenedor(this.env.PUENTE_WA_CLAVE, linea),
      NOMBRE: "Juancito Ads OS",
    };
    return true;
  }

  // ── Ciclo de vida ────────────────────────────────────────────────────────

  /** Ver `#arrancar()`: solo vive entre el arranque y su `onStart()`. */
  #yaEstabaPrendido = false;

  /**
   * `startAndWaitForPorts()`, pero contando arranques de verdad: la librería
   * llama `onStart()` al final de CADA uno, haya arrancado algo o no, y la
   * cuenta de arranques contra la de latidos es la señal con la que se
   * encontró la causa raíz del 17-sep-2026.
   */
  async #arrancar(): Promise<void> {
    if (!(await this.#prepararVariables())) throw new Error("La línea no está encendida.");
    this.#yaEstabaPrendido = this.ctx.container?.running === true;
    try {
      await this.startAndWaitForPorts();
    } finally {
      this.#yaEstabaPrendido = false;
    }
  }

  override async onStart(): Promise<void> {
    if (this.#yaEstabaPrendido) return;
    const diario = await this.#diario();
    diario.arranquesContenedor += 1;
    diario.ultimoArranque = new Date().toISOString();
    diario.imagen = this.env.IMAGEN ?? null;
    await this.ctx.storage.put("diario", diario);
    console.log(`contenedor arriba (${(await this.#linea()) ?? "?"})`);
  }

  override async onStop({ exitCode, reason }: { exitCode: number; reason: string }): Promise<void> {
    const diario = await this.#diario();
    diario.ultimaMuerteVista = new Date().toISOString();
    diario.ultimaSalida = `código ${exitCode} · ${reason}`;
    await this.ctx.storage.put("diario", diario);
    console.log(`contenedor abajo: código ${exitCode} · ${reason}`);
  }

  override onError(error: unknown): unknown {
    console.error("contenedor:", error instanceof Error ? error.message : String(error));
    return error;
  }

  // ── La vigilancia ────────────────────────────────────────────────────────

  /**
   * El corazón. Va por `schedule()` y NO sobrescribiendo `alarm()`, renueva la
   * actividad a mano y no tiene retroceso. Lo primero que hace es pedir la
   * próxima: la lección de la noche en que `setAlarm` era la última línea.
   */
  async vigilar(): Promise<void> {
    if (!(await this.ctx.storage.get<boolean>("encendida"))) return; // apagada: se deja morir la cadena
    await this.#asegurarVigilancia();

    const diario = await this.#diario();
    diario.latidos += 1;
    diario.ultimoLatidoEn = Date.now();
    diario.ultimoFalloDelLatido = null;

    try {
      await this.#arrancar();
      this.renewActivityTimeout();

      // Imagen nueva desplegada: una vez, y solo si de verdad cambió.
      if (imagenCambio(diario.imagen, this.env.IMAGEN)) {
        diario.cambiosDeImagen += 1;
        await this.ctx.storage.put("diario", diario);
        console.log(`imagen nueva (${diario.imagen} → ${this.env.IMAGEN}); se reinicia el contenedor`);
        await this.destroy();
        await this.#arrancar();
        return;
      }

      const veredicto = veredictoDeSalud(await this.#conexionDelContenedor());

      if (veredicto === "sano") {
        diario.desconectadoSeguidos = 0;
        diario.ultimaConexionVista = new Date().toISOString();
        await this.ctx.storage.put("diario", diario);
        return;
      }

      if (veredicto === "esperando-a-una-persona") {
        // Sin vincular o esperando el QR: no se reinicia, cambiaría el código.
        diario.desconectadoSeguidos = 0;
        await this.ctx.storage.put("diario", diario);
        return;
      }

      diario.desconectadoSeguidos += 1;
      if (diario.desconectadoSeguidos >= LATIDOS_ANTES_DE_REINICIAR) {
        diario.reiniciosForzados += 1;
        diario.desconectadoSeguidos = 0;
        await this.ctx.storage.put("diario", diario);
        await this.destroy();
        await this.#arrancar();
        return;
      }

      await this.ctx.storage.put("diario", diario);
      await this.#pedirReconexion();
    } catch (e) {
      const motivo = e instanceof Error ? e.message : String(e);
      diario.ultimoFalloDelLatido = motivo;
      await this.ctx.storage.put("diario", diario).catch(() => {});
      console.error("vigilancia:", motivo);
    }
  }

  /**
   * El ÚNICO sitio que programa. Nunca lanza.
   *
   * Y además borra antes cualquier vigilancia pendiente: así hay UNA sola en
   * cola pase lo que pase. En el puente viejo eso dependía de la disciplina
   * («un solo dueño»); aquí lo garantiza la estructura, y encender una línea
   * dos veces o un cron que entra a la vez que la alarma ya no pueden dejar
   * dos cadenas. Es seguro dentro de la propia vigilancia: la librería borra
   * por id la tarea que está corriendo, no por nombre.
   */
  async #asegurarVigilancia(): Promise<void> {
    try {
      this.deleteSchedules("vigilar");
      await this.schedule(VIGILANCIA_S, "vigilar");
    } catch (e) {
      console.error("no se pudo programar la vigilancia:", e);
    }
  }

  /**
   * Lo llama el cron. NO vigila por su cuenta: solo revive la cadena si el
   * latido se venció o no ha existido nunca. Es el desfibrilador, no un
   * segundo corazón.
   */
  async despertar(): Promise<void> {
    if (!(await this.ctx.storage.get<boolean>("encendida"))) return;
    const diario = await this.#diario();
    if (diario.ultimoLatidoEn !== null && !latidoVencido(diario.ultimoLatidoEn, Date.now())) return;
    console.log("el cron encontró la vigilancia detenida; la reanuda");
    await this.vigilar();
  }

  // ── Lo que pide el OS ────────────────────────────────────────────────────

  /**
   * Enciende la línea. Si ya latía, no agrega otra cadena: `despertar()` solo
   * entra cuando el latido está vencido o no existió nunca.
   */
  async encender(linea: string): Promise<void> {
    const actual = await this.#linea();
    if (actual && actual !== linea) throw new Error("Este Durable Object es de otra línea.");
    await this.ctx.storage.put("linea", linea);
    await this.ctx.storage.put("encendida", true);
    await this.despertar();
  }

  /**
   * Apaga la línea SIN desvincular: las credenciales se quedan en D1 y al
   * encenderla vuelve sin QR. La cadena de vigilancia muere sola en su próximo
   * turno porque `vigilar()` ve la línea apagada.
   */
  async apagar(): Promise<void> {
    await this.ctx.storage.put("encendida", false);
    try {
      await this.destroy();
    } catch {
      // Destruir lo que no existe no es un error.
    }
  }

  /** Lo destruye Y lo hace volver; debe reconectar desde D1, sin QR. */
  async matar(): Promise<Diario> {
    const diario = { ...(await this.#diario()), ...reinicioPedido(new Date()) };
    await this.ctx.storage.put("diario", diario);
    try {
      await this.destroy();
    } catch {}
    await this.#arrancar();
    return diario;
  }

  /** Qué dice el contenedor de sí mismo, con tope: el panel no se queda colgado. */
  async estadoContenedor(): Promise<Record<string, unknown>> {
    if (!(await this.#prepararVariables())) return { conexion: "apagada" };
    return conTope(
      this.containerFetch("http://contenedor/estado").then((r) => r.json() as Promise<Record<string, unknown>>),
      4000,
      { error: "el contenedor no respondió en 4 s (puede estar arrancando)" },
    ).catch((e) => ({ error: String(e) }));
  }

  async qr(): Promise<Record<string, unknown>> {
    if (!(await this.#prepararVariables())) return { qr: null, estado: "apagada" };
    return conTope(
      this.containerFetch("http://contenedor/qr").then((r) => r.json() as Promise<Record<string, unknown>>),
      4000,
      { qr: null, estado: "arrancando" },
    ).catch(() => ({ qr: null, estado: "arrancando" }));
  }

  async enviar(para: string, chunks: string[]): Promise<{ status: number; cuerpo: Record<string, unknown> }> {
    if (!(await this.#prepararVariables())) return { status: 409, cuerpo: { error: "La línea está apagada." } };
    const r = await this.containerFetch("http://contenedor/enviar", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ para, chunks }),
    });
    return { status: r.status, cuerpo: (await r.json().catch(() => ({}))) as Record<string, unknown> };
  }

  async desvincular(): Promise<Record<string, unknown>> {
    if (!(await this.#prepararVariables())) return { ok: false, error: "La línea está apagada." };
    const r = await this.containerFetch("http://contenedor/logout", { method: "POST" });
    return (await r.json().catch(() => ({ ok: r.ok }))) as Record<string, unknown>;
  }

  /** Anota cómo le fue a un mensaje al pasar al OS: se ve en «Diagnóstico». */
  async anotarEntrega(estadoDelOs: number): Promise<void> {
    const diario = await this.#diario();
    if (estadoDelOs >= 200 && estadoDelOs < 300) diario.entregasOk += 1;
    else diario.entregasFallidas += 1;
    diario.ultimaEntregaEn = new Date().toISOString();
    diario.ultimoEstadoDelOs = estadoDelOs;
    await this.ctx.storage.put("diario", diario);
  }

  async diario(): Promise<Diario & { encendida: boolean }> {
    return { ...(await this.#diario()), encendida: (await this.ctx.storage.get<boolean>("encendida")) === true };
  }

  // ── Interno ──────────────────────────────────────────────────────────────

  async #conexionDelContenedor(): Promise<string | null> {
    try {
      const r = await this.containerFetch("http://contenedor/estado");
      if (!r.ok) return null;
      return ((await r.json()) as { conexion?: string }).conexion ?? null;
    } catch {
      return null; // un contenedor prendido que no contesta ES uno caído
    }
  }

  async #pedirReconexion(): Promise<void> {
    try {
      await this.containerFetch("http://contenedor/reconectar", { method: "POST" });
    } catch (e) {
      console.error("no se pudo pedir la reconexión:", e);
    }
  }

  async #diario(): Promise<Diario> {
    const guardado = await this.ctx.storage.get<Partial<Diario>>("diario");
    const base: Diario = {
      arrancadoEn: new Date().toISOString(),
      latidos: 0,
      arranquesContenedor: 0,
      ultimoArranque: null,
      ultimaMuerteVista: null,
      fallosSeguidos: 0,
      ultimoLatidoEn: null,
      desconectadoSeguidos: 0,
      ultimaConexionVista: null,
      reiniciosForzados: 0,
      ultimoFalloDelLatido: null,
      ultimaSalida: null,
      imagen: null,
      cambiosDeImagen: 0,
      entregasOk: 0,
      entregasFallidas: 0,
      ultimaEntregaEn: null,
      ultimoEstadoDelOs: null,
    };
    if (!guardado) return base;
    // Sin estos respaldos, el primer `+= 1` sobre un campo nuevo daría NaN.
    return {
      ...base,
      ...guardado,
      latidos: guardado.latidos ?? 0,
      arranquesContenedor: guardado.arranquesContenedor ?? 0,
      fallosSeguidos: guardado.fallosSeguidos ?? 0,
      entregasOk: guardado.entregasOk ?? 0,
      entregasFallidas: guardado.entregasFallidas ?? 0,
      desconectadoSeguidos: guardado.desconectadoSeguidos ?? 0,
      reiniciosForzados: guardado.reiniciosForzados ?? 0,
      cambiosDeImagen: guardado.cambiosDeImagen ?? 0,
      ultimoLatidoEn: guardado.ultimoLatidoEn ?? null,
    };
  }
}

// ── El Worker ──────────────────────────────────────────────────────────────

function json(codigo: number, cuerpo: unknown): Response {
  return new Response(JSON.stringify(cuerpo), { status: codigo, headers: { "content-type": "application/json; charset=utf-8" } });
}

/** Resuelve con `respaldo` si tarda más de `ms`; el trabajo de fondo sigue. */
function conTope<T>(promesa: Promise<T>, ms: number, respaldo: T): Promise<T> {
  return Promise.race([promesa, new Promise<T>((resolver) => setTimeout(() => resolver(respaldo), ms))]);
}

/**
 * El DO de una línea. El tipo del stub de RPC convierte en `never` lo que
 * devuelve `Record<string, unknown>`; los métodos son todos async y devuelven
 * JSON, así que se usa la clase tal cual.
 */
function instancia(env: Env, linea: string): PuenteWa {
  return env.WA.get(env.WA.idFromName(linea)) as unknown as PuenteWa;
}

/** Manda al OS lo que llegó, por el binding. Devuelve lo que contestó el OS. */
async function alOs(env: Env, linea: string, mensaje: Record<string, unknown>): Promise<Response> {
  const peticion = new Request(`${env.OS_URL.replace(/\/$/, "")}/interno/wa`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${env.PUENTE_WA_CLAVE}` },
    body: JSON.stringify({ linea, mensajes: [mensaje] }),
  });
  let estado = 0;
  try {
    const r = env.OS ? await env.OS.fetch(peticion) : await fetch(peticion);
    estado = r.status;
  } catch (e) {
    console.error(`al OS (${linea}): no se pudo entregar:`, e instanceof Error ? e.message : String(e));
  }
  if (estado < 200 || estado >= 300) console.error(`al OS (${linea}): el OS contestó ${estado || "nada"}`);
  await instancia(env, linea)
    .anotarEntrega(estado)
    .catch(() => undefined);
  const ok = estado >= 200 && estado < 300;
  return json(ok ? 200 : 502, { ok, estadoDelOs: estado });
}

/** El mensaje del contenedor, en el formato del OS. `null` si no se puede saber de quién es. */
function entranteParaElOs(c: Record<string, unknown>, desdeMi: boolean): Record<string, unknown> | null {
  const jids = [...(Array.isArray(c.jids) ? c.jids : []), c.de].map((x) => (typeof x === "string" ? x : null));
  const de = deParaElOs(jids);
  if (!de) return null;
  const media = c.media as { clase?: string } | null | undefined;
  const adjunto = media?.clase ?? (typeof c.tipo === "string" && !c.texto ? c.tipo : undefined);
  return {
    de,
    ...(typeof c.nombre === "string" && c.nombre ? { nombre: c.nombre } : {}),
    texto: typeof c.texto === "string" ? c.texto : "",
    ...(typeof c.id === "string" ? { id: c.id } : {}),
    ...(adjunto ? { adjunto } : {}),
    ...(desdeMi ? { desdeMi: true } : {}),
  };
}

export default {
  /**
   * El cron, cada minuto: el desfibrilador de TODAS las líneas encendidas. No
   * lanza: un cron que revienta no deja rastro y no hay a quién avisarle.
   */
  async scheduled(_evento: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (!env.PUENTE_WA_CLAVE) return;
    const { results } = await env.DB.prepare("SELECT linea FROM lineas WHERE encendida = 1").all<{ linea: string }>();
    ctx.waitUntil(
      Promise.allSettled(
        results.map((f) =>
          instancia(env, f.linea)
            .despertar()
            .catch((e) => console.error(`cron (${f.linea}):`, e instanceof Error ? e.message : String(e))),
        ),
      ),
    );
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response("ok");
    if (!env.PUENTE_WA_CLAVE) return json(500, { error: "Falta el secreto PUENTE_WA_CLAVE." });

    // ── Lo que llama el contenedor de UNA línea: /l/<línea>/puente/… ───────
    const delContenedor = url.pathname.match(/^\/l\/([^/]+)\/puente\/([a-z-]+)$/);
    if (delContenedor) {
      const linea = decodeURIComponent(delContenedor[1]!);
      if (!lineaValida(linea)) return json(404, { error: "no existe" });
      const esperado = await llaveDeContenedor(env.PUENTE_WA_CLAVE, linea);
      const { via, valor } = tokenPresentado(request);
      if (!tokensIguales(valor, esperado)) {
        return json(401, { error: "Token inválido.", via, presentadoLargo: valor.length, presentadoHuella: valor ? huella(valor) : null, esperadoLargo: esperado.length });
      }
      switch (delContenedor[2]) {
        case "kv":
          return kv(request, env, linea, url);
        case "kv-lote":
          return request.method === "POST" ? kvLote(request, env, linea) : json(405, { error: "método no permitido" });
        case "borrar-todo":
          return request.method === "POST" ? borrarTodo(env, linea) : json(405, { error: "método no permitido" });
        case "entrante":
        case "propio": {
          if (request.method !== "POST") return json(405, { error: "método no permitido" });
          const c = (await request.json().catch(() => null)) as Record<string, unknown> | null;
          const m = c ? entranteParaElOs(c, delContenedor[2] === "propio") : null;
          if (!m) return json(200, { ok: true, ignorado: "sin un chat que el OS entienda" });
          return alOs(env, linea, m);
        }
      }
      return json(404, { error: "no existe" });
    }

    // ── Lo que pide el OS: /api/l/<línea>/<qué> con su clave ───────────────
    const delOs = url.pathname.match(/^\/api\/l\/([^/]+)\/([a-z]+)$/);
    if (delOs) {
      if (!tokensIguales(bearer(request), env.PUENTE_WA_CLAVE)) return json(401, { error: "Clave inválida." });
      const linea = decodeURIComponent(delOs[1]!);
      if (!lineaValida(linea)) return json(400, { error: "Línea inválida." });
      const stub = instancia(env, linea);
      const ahora = Date.now();
      switch (`${request.method} ${delOs[2]}`) {
        case "POST encender": {
          await env.DB.prepare(
            "INSERT INTO lineas (linea, encendida, creada_en, actualizada_en) VALUES (?, 1, ?, ?) ON CONFLICT(linea) DO UPDATE SET encendida = 1, actualizada_en = excluded.actualizada_en",
          )
            .bind(linea, ahora, ahora)
            .run();
          await stub.encender(linea);
          return json(200, { ok: true });
        }
        case "POST apagar":
          await env.DB.prepare("UPDATE lineas SET encendida = 0, actualizada_en = ? WHERE linea = ?").bind(ahora, linea).run();
          await stub.apagar();
          return json(200, { ok: true, mensaje: "Línea apagada. Las credenciales se quedan: al encenderla vuelve sin QR." });
        case "GET estado":
          return json(200, await estadoDeLinea(env, linea));
        case "GET qr":
          return json(200, await stub.qr());
        case "POST enviar": {
          const b = (await request.json().catch(() => null)) as { para?: string; texto?: string } | null;
          const jid = jidParaEnviar(b?.para ?? "");
          if (!jid || !b?.texto) return json(400, { error: "Se esperaba { para, texto }." });
          const r = await stub.enviar(jid, [String(b.texto)]);
          return json(r.status, r.cuerpo);
        }
        case "POST reiniciar":
          return json(200, { ok: true, mensaje: "Contenedor reiniciado. Vuelve en menos de un minuto y no debe pedir QR.", diario: await stub.matar() });
        case "POST desvincular":
          return json(200, await stub.desvincular());
        case "POST podar":
          return json(200, await podar(env, linea));
      }
      return json(404, { error: "no existe" });
    }

    return json(404, { error: "no existe" });
  },
};

/** Todo lo que se sabe de una línea, sin depender de que el contenedor conteste. */
async function estadoDeLinea(env: Env, linea: string) {
  const stub = instancia(env, linea);
  const [contenedor, diario, credenciales] = await Promise.all([stub.estadoContenedor(), stub.diario(), contarCredenciales(env, linea)]);
  const conexion = typeof contenedor.conexion === "string" ? contenedor.conexion : diario.encendida ? "arrancando" : "apagada";
  return {
    linea,
    encendida: diario.encendida,
    conexion,
    conectado: conexion === "conectada",
    vinculadoComo: (contenedor.vinculadoComo as string | null | undefined) ?? null,
    ultimoError: (contenedor.ultimoError as string | null | undefined) ?? (contenedor.error as string | undefined) ?? diario.ultimoFalloDelLatido ?? null,
    contenedor,
    credenciales,
    // El latido se reporta a sí mismo: un latido vencido se ve ANTES de que
    // alguien descubra el silencio escribiéndole al bot.
    latido: {
      ultimoEn: diario.ultimoLatidoEn ? new Date(diario.ultimoLatidoEn).toISOString() : null,
      vencido: latidoVencido(diario.ultimoLatidoEn, Date.now()),
      latidos: diario.latidos,
      arranquesContenedor: diario.arranquesContenedor,
      desconectadoSeguidos: diario.desconectadoSeguidos,
      reiniciosForzados: diario.reiniciosForzados,
      cambiosDeImagen: diario.cambiosDeImagen,
      ultimaConexionVista: diario.ultimaConexionVista,
      ultimaSalida: diario.ultimaSalida,
      imagen: diario.imagen,
    },
    // Lo que pasó al OS: si llegan mensajes por WhatsApp pero aquí no sube,
    // el problema está entre el puente y el OS; si no llegan, en WhatsApp.
    entregas: { ok: diario.entregasOk, fallidas: diario.entregasFallidas, ultimaEn: diario.ultimaEntregaEn, ultimoEstadoDelOs: diario.ultimoEstadoDelOs },
    clave: { largo: env.PUENTE_WA_CLAVE.length, huella: huella(env.PUENTE_WA_CLAVE), apta: tokenEsApto(env.PUENTE_WA_CLAVE) },
  };
}

/**
 * Lee y escribe MUCHAS claves en una sola petición. Es lo que hace que el canal
 * se pueda vincular: Baileys sube 812 llaves de un solo uso al emparejar y corta
 * a los 30 s; de a una eran ~1.600 viajes (medido: 17 por segundo). Los valores
 * viajan ya serializados con el replacer de Baileys y aquí NO se interpretan.
 */
async function kvLote(request: Request, env: Env, linea: string): Promise<Response> {
  let cuerpo: { leer?: string[]; escribir?: Record<string, string>; borrar?: string[] };
  try {
    cuerpo = await request.json();
  } catch {
    return json(400, { error: "El cuerpo no es JSON." });
  }
  const valores: Record<string, string | null> = {};
  if (cuerpo.leer?.length) {
    for (const grupo of pedazos(cuerpo.leer, FILAS_POR_IDA)) {
      const { results } = await env.DB.prepare(`SELECT clave, valor FROM wa_auth WHERE linea = ? AND clave IN (${grupo.map(() => "?").join(",")})`)
        .bind(linea, ...grupo)
        .all<{ clave: string; valor: string }>();
      for (const fila of results) valores[fila.clave] = fila.valor;
    }
    // null EXPLÍCITO: Baileys distingue "no la tengo" de "no pregunté".
    for (const clave of cuerpo.leer) if (!(clave in valores)) valores[clave] = null;
  }
  let escritas = 0;
  let borradas = 0;
  const pares = Object.entries(cuerpo.escribir ?? {});
  if (pares.length) {
    const ahora = Date.now();
    for (const grupo of pedazos(pares, FILAS_POR_IDA)) {
      await env.DB.batch(
        grupo.map(([clave, valor]) =>
          env.DB.prepare(
            "INSERT INTO wa_auth (linea, clave, valor, actualizado_en) VALUES (?, ?, ?, ?) ON CONFLICT(linea, clave) DO UPDATE SET valor = excluded.valor, actualizado_en = excluded.actualizado_en",
          ).bind(linea, clave, valor, ahora),
        ),
      );
      escritas += grupo.length;
    }
  }
  if (cuerpo.borrar?.length) {
    for (const grupo of pedazos(cuerpo.borrar, FILAS_POR_IDA)) {
      await env.DB.prepare(`DELETE FROM wa_auth WHERE linea = ? AND clave IN (${grupo.map(() => "?").join(",")})`)
        .bind(linea, ...grupo)
        .run();
      borradas += grupo.length;
    }
  }
  return json(200, { ok: true, leidas: Object.keys(valores).length, escritas, borradas, valores });
}

async function kv(request: Request, env: Env, linea: string, url: URL): Promise<Response> {
  const clave = url.searchParams.get("clave");
  if (!clave) return json(400, { error: "Falta ?clave=" });
  if (request.method === "GET") {
    const fila = await env.DB.prepare("SELECT valor FROM wa_auth WHERE linea = ? AND clave = ?").bind(linea, clave).first<{ valor: string }>();
    if (!fila) return new Response("no existe", { status: 404 });
    return new Response(fila.valor, { headers: { "content-type": "application/json" } });
  }
  if (request.method === "PUT") {
    await env.DB.prepare(
      "INSERT INTO wa_auth (linea, clave, valor, actualizado_en) VALUES (?, ?, ?, ?) ON CONFLICT(linea, clave) DO UPDATE SET valor = excluded.valor, actualizado_en = excluded.actualizado_en",
    )
      .bind(linea, clave, await request.text(), Date.now())
      .run();
    return json(200, { ok: true });
  }
  if (request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM wa_auth WHERE linea = ? AND clave = ?").bind(linea, clave).run();
    return json(200, { ok: true });
  }
  return json(405, { error: "método no permitido" });
}

/**
 * Al desvincular, TODAS las llaves de la línea. Sin `creds` las demás no
 * sirven, y el puente viejo solo borraba `creds`: el resto se quedaba para
 * siempre y la poda tenía que limpiarlo a mano.
 */
async function borrarTodo(env: Env, linea: string): Promise<Response> {
  const r = await env.DB.prepare("DELETE FROM wa_auth WHERE linea = ?").bind(linea).run();
  return json(200, { ok: true, borradas: r.meta.changes ?? 0 });
}

/**
 * Válvula de seguridad, a mano y conservadora: deja las 1000 pre-keys más
 * recientes. No es automática: borrar una llave que WhatsApp todavía puede usar
 * rompe la sesión.
 */
async function podar(env: Env, linea: string) {
  const r = await env.DB.prepare(
    `DELETE FROM wa_auth WHERE linea = ?1 AND clave LIKE 'pre-key-%' AND clave NOT IN (
       SELECT clave FROM wa_auth WHERE linea = ?1 AND clave LIKE 'pre-key-%' ORDER BY actualizado_en DESC LIMIT ?2)`,
  )
    .bind(linea, PRE_KEYS_A_CONSERVAR)
    .run();
  return { ok: true, borradas: r.meta.changes ?? 0, conservadas: PRE_KEYS_A_CONSERVAR };
}

/** El mejor testigo externo de que la línea vive: `creds` reciente = socket autenticado. */
async function contarCredenciales(env: Env, linea: string) {
  const f = await env.DB.prepare(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN clave LIKE 'pre-key-%' THEN 1 ELSE 0 END) AS preKeys,
            MAX(CASE WHEN clave = 'creds' THEN actualizado_en END) AS credsEn
       FROM wa_auth WHERE linea = ?`,
  )
    .bind(linea)
    .first<{ total: number; preKeys: number | null; credsEn: number | null }>();
  return {
    total: f?.total ?? 0,
    preKeys: f?.preKeys ?? 0,
    credsActualizadaEn: f?.credsEn ? new Date(f.credsEn).toISOString() : null,
    vinculado: Boolean(f?.credsEn),
  };
}
