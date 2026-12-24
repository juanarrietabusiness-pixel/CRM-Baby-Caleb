// Lógica pura del puente de WhatsApp de Juancito Ads OS: autenticación,
// huellas, esperas y las líneas.
//
// Nació como copia de `puente-wa/src/comun.ts` (el puente del bot viejo, que ya
// está medido en producción) y conserva cada función tal cual: cada una existe
// porque un fallo real costó una tarde — ver docs/bitacora-whatsapp-qr.md en la
// raíz del repo. Lo nuevo está al final: varias líneas (una por canal de cada
// empresa del OS) en vez de un solo número. Las pruebas están en
// `test/comun.test.ts`.

/** Espera base entre latidos del Durable Object, con el contenedor sano. */
export const LATIDO_MS = 60_000;

/**
 * Cuatro caracteres derivados de una cadena. Sirve para COMPARAR dos secretos
 * sin exponer ninguno — por ejemplo, para ver en una página de diagnóstico si
 * el token que tiene el contenedor es el mismo que valida el Worker.
 *
 * No es criptográfica y no pretende serlo: es un identificador de igualdad.
 */
export function huella(s: string): string {
  // FNV-1a de 32 bits, y se devuelve ENTERA. Una versión anterior recortaba a
  // cuatro caracteres y colisionaba con facilidad: "abcdefghij" y "abcdefghik"
  // daban la misma huella. Una huella que colisiona es peor que no tener
  // ninguna — diría "los dos lados tienen el mismo token" cuando no lo tienen,
  // y mandaría el diagnóstico siguiente al lugar equivocado.
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36).padStart(7, "0");
}

export type ViaDelToken = "cabecera-b64" | "query" | "nada";

/**
 * De dónde vino el token y cuál era.
 *
 * El contenedor lo manda SIEMPRE en base64, nunca en claro, y esa no es una
 * precaución de más: Node escribe el valor de una cabecera en latin-1 —un byte
 * por code unit— y el runtime de Cloudflare lo lee como UTF-8. Un solo carácter
 * fuera de ASCII viaja como byte suelto, que es UTF-8 inválido, y llega
 * convertido en el carácter de reemplazo. Como la sustitución es uno a uno, el
 * largo NO cambia: el token llega del mismo tamaño y con distinto contenido, y
 * el 401 resultante no delata nada.
 *
 * Por `?t=` en la URL no ocurre, porque ahí el valor viaja en porcentajes — por
 * eso una persona entraba bien y el contenedor no.
 */
export function tokenPresentado(request: Request): { via: ViaDelToken; valor: string } {
  const b64 = request.headers.get("x-wa-token-b64");
  if (b64 !== null) {
    try {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      return { via: "cabecera-b64", valor: new TextDecoder().decode(bytes) };
    } catch {
      return { via: "cabecera-b64", valor: "" };
    }
  }
  const deQuery = new URL(request.url).searchParams.get("t");
  if (deQuery !== null) return { via: "query", valor: deQuery };
  return { via: "nada", valor: "" };
}

/** Comparación de tiempo constante. Un token no se compara con `===`. */
export function tokensIguales(presentado: string, esperado: string): boolean {
  if (presentado.length !== esperado.length || esperado.length === 0) return false;
  let diferencia = 0;
  for (let i = 0; i < presentado.length; i++) {
    diferencia |= presentado.charCodeAt(i) ^ esperado.charCodeAt(i);
  }
  return diferencia === 0;
}

export function autorizado(request: Request, esperado: string): boolean {
  return tokensIguales(tokenPresentado(request).valor, esperado);
}

/**
 * Un token apto para viajar hacia el contenedor: solo ASCII imprimible.
 *
 * Se valida al desplegar y se reporta en el diagnóstico. Un token con una ñ o
 * una tilde pasa toda prueba manual hecha por navegador —la URL lo codifica
 * bien— y falla únicamente en la máquina, que es el peor lugar donde puede
 * fallar. Mejor rechazarlo de entrada que perseguir el síntoma después.
 */
export function tokenEsApto(token: string): { apto: boolean; motivo?: string } {
  if (token.length < 24) return { apto: false, motivo: "demasiado corto (mínimo 24)" };
  if (!/^[\x21-\x7E]+$/.test(token)) {
    return { apto: false, motivo: "tiene caracteres fuera de ASCII imprimible" };
  }
  return { apto: true };
}

/**
 * Cuántas filas van en cada ida a D1 dentro de una misma petición del lote.
 *
 * El viaje caro es el del contenedor al puente, y ese ya es uno solo. Estas
 * idas ocurren dentro del Worker, a milisegundos de D1, así que partirlas para
 * no pasarse de los límites de una consulta no cuesta prácticamente nada.
 */
export const FILAS_POR_IDA = 90;

/**
 * Parte una lista en grupos de `tamano`, sin perder ni repetir elementos.
 *
 * Trivial de escribir y trivial de equivocar: un off-by-one aquí se traduce en
 * llaves de cifrado que nunca se guardan, y eso no se nota como un error — se
 * nota como un WhatsApp que se vincula y al rato deja de funcionar. Por eso
 * está aparte y con pruebas propias.
 */
export function pedazos<T>(lista: T[], tamano: number): T[][] {
  if (tamano < 1) throw new Error("El tamaño del pedazo tiene que ser al menos 1.");
  const salida: T[][] = [];
  for (let i = 0; i < lista.length; i += tamano) salida.push(lista.slice(i, i + tamano));
  return salida;
}

// ── Salud real del canal ───────────────────────────────────────────────────
//
// Todo lo que sigue nació del fallo del 16-sep-2026: el canal se quedó mudo
// una noche entera y volvió solo cuando el dueño abrió el panel. Ver la entrada
// "El latido medía lo que no importaba" en docs/bitacora-whatsapp-qr.md.

/** Cada cuánto el vigilante del contenedor revisa su propio socket. */
export const VIGILANTE_MS = 30_000;

/**
 * Cuántos latidos seguidos con el contenedor prendido pero SIN conexión a
 * WhatsApp antes de destruirlo y levantarlo de cero.
 *
 * Cinco (≈5 min) y no uno: reconectar es lo barato y hay que darle tiempo a
 * que funcione. Destruir el contenedor es el martillo — sale gratis en
 * credenciales porque viven en D1, pero cuesta una resincronización entera.
 */
export const LATIDOS_ANTES_DE_REINICIAR = 5;

/**
 * Cada cuántos SEGUNDOS el Durable Object vigila su contenedor.
 *
 * En segundos porque `schedule()` los cuenta así. Treinta, y sin retroceso: el
 * retroceso exponencial que había aquí esperaba cada vez más tras cada fallo,
 * que es lo correcto para algo que se reintenta y lo contrario de lo que
 * necesita un socket que debe estar siempre abierto. Fue parte de por qué las
 * noches quedaban mudas.
 *
 * Esta vigilancia no solo mira: también renueva la actividad del contenedor,
 * que es lo único que impide que Cloudflare lo apague por estar callado.
 */
export const VIGILANCIA_S = 30;

/**
 * Cuánto puede tardar un latido en llegar antes de considerar que el latido
 * MISMO está muerto. Tres veces la espera base: un latido perdido es ruido,
 * tres seguidos es que la alarma dejó de existir.
 */
export const LATIDO_VENCIDO_MS = LATIDO_MS * 3;

export type Veredicto = "sano" | "esperando-a-una-persona" | "caido";

/**
 * Qué hacer con lo que contesta el contenedor.
 *
 * Existe aparte y con pruebas porque es EL juicio que el latido se equivocaba
 * en hacer. La versión anterior preguntaba `container.running` —"¿el proceso
 * está prendido?"— cuando lo que importa es "¿WhatsApp está conectado?". Un
 * contenedor prendido con el socket muerto salía sano y el canal se quedaba
 * mudo sin que nada lo notara.
 *
 * `esperando-a-una-persona` no es un estado sano, pero TAMPOCO es un fallo que
 * se arregle reiniciando: si nadie ha escaneado el QR, reiniciar solo genera un
 * código nuevo y le tumba al dueño el que está mirando.
 */
export function veredictoDeSalud(conexion: string | null | undefined): Veredicto {
  if (conexion === "conectada") return "sano";
  if (conexion === "esperando-qr" || conexion === "desvinculada") {
    return "esperando-a-una-persona";
  }
  return "caido";
}

/**
 * ¿El latido está llegando?
 *
 * Es la señal que faltaba el 16-sep: la alarma del Durable Object se había
 * apagado y NADA lo decía — el panel mostraba el canal como si todo estuviera
 * bien. Con esto, un latido vencido se ve en la tarjeta antes de que el dueño
 * descubra el silencio escribiéndole al bot.
 */
export function latidoVencido(ultimoLatidoEn: number | null | undefined, ahora: number): boolean {
  if (!ultimoLatidoEn) return false; // todavía no ha latido ninguna vez
  return ahora - ultimoLatidoEn > LATIDO_VENCIDO_MS;
}

/** Los campos que un reinicio pedido por una persona deja en el diario. */
export interface ReinicioPedido {
  ultimaMuerteVista: string;
  ultimoArranque: null;
  fallosSeguidos: 0;
}

/**
 * Cómo queda el diario cuando una PERSONA toca "Reiniciar el servicio".
 *
 * Nació del fallo del 16-sep-2026: el botón no reiniciaba nada y el mérito se
 * lo llevaba refrescar la página. `matar()` destruía el contenedor y ahí se
 * acababa su trabajo — la vuelta quedaba a merced de otros dos caminos, y los
 * dos estaban frenados:
 *
 *   · `ultimoArranque` seguía puesto, así que `puedeArrancar()` le negaba el
 *     arranque al siguiente sondeo hasta 15 s. Ese guardia existe para que el
 *     refresco del panel no se reinicie el contenedor solo; no está para
 *     discutirle a quien tocó el botón a propósito.
 *   · `fallosSeguidos` seguía contando, y el latido programa con retroceso
 *     exponencial: un reinicio a mano heredaba el castigo pensado para un
 *     contenedor que se cae solo.
 *
 * Por eso los tres campos se limpian juntos: un reinicio pedido es un punto y
 * aparte, no la continuación de la racha anterior.
 */
export function reinicioPedido(ahora: Date): ReinicioPedido {
  return {
    ultimaMuerteVista: ahora.toISOString(),
    ultimoArranque: null,
    fallosSeguidos: 0,
  };
}

// ── Varias líneas: una por canal «WhatsApp (código QR)» del OS ─────────────
//
// El puente viejo sostenía UN número (`idFromName("unico")`). El OS tiene
// varias empresas, y cada una puede conectar su propio WhatsApp. Cada línea es
// un Durable Object con su contenedor, sus filas en D1 y su propia llave: el
// contenedor de una línea no puede leer las credenciales de otra.

/** `<slug de la empresa>.<id del canal>`, p. ej. `agencia.can_0123456789`. */
export const LINEA_RE = /^[a-z][a-z0-9-]{1,30}\.can_[0-9a-z]{6,40}$/;

export function lineaValida(linea: string | null | undefined): linea is string {
  return typeof linea === "string" && LINEA_RE.test(linea);
}

export function lineaDe(slug: string, canalId: string): string {
  return `${slug}.${canalId}`;
}

async function hmacHex(clave: string, texto: string): Promise<string> {
  const llave = await crypto.subtle.importKey("raw", new TextEncoder().encode(clave), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", llave, new TextEncoder().encode(texto)));
  return [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * La llave del contenedor de UNA línea: deriva de la clave del puente y del
 * nombre de la línea. Es lo que el contenedor presenta al volver a entrar para
 * guardar sus credenciales, y solo abre las rutas de su propia línea.
 *
 * Hex: solo ASCII, por la misma razón que `tokenEsApto` (Node escribe las
 * cabeceras en latin-1 y Cloudflare las lee como UTF-8).
 */
export function llaveDeContenedor(clave: string, linea: string): Promise<string> {
  return hmacHex(clave, `contenedor:${linea}`);
}

/** La clave que el OS presenta: `Authorization: Bearer <clave>`. */
export function bearer(request: Request): string {
  const a = request.headers.get("authorization") ?? "";
  return a.startsWith("Bearer ") ? a.slice(7) : "";
}

// ── El formato del OS ──────────────────────────────────────────────────────
//
// El OS identifica a una clienta por su número (solo dígitos). WhatsApp está
// pasando a identificadores LID, que NO son un número de teléfono: cuando el
// puente no logra resolver el número, la manda como `lid:<dígitos>` para que el
// OS no la confunda con un teléfono y la respuesta vuelva al mismo chat.

/** De los nombres que Baileys da para el chat, el que el OS entiende. */
export function deParaElOs(jids: (string | null | undefined)[]): string | null {
  const limpios = jids.filter((j): j is string => typeof j === "string" && j.includes("@"));
  const pn = limpios.find((j) => j.endsWith("@s.whatsapp.net") || j.endsWith("@c.us"));
  if (pn) return pn.split("@")[0]!.split(":")[0]!.replace(/\D/g, "") || null;
  const lid = limpios.find((j) => j.endsWith("@lid"));
  if (lid) {
    const d = lid.split("@")[0]!.split(":")[0]!.replace(/\D/g, "");
    return d ? `lid:${d}` : null;
  }
  return null;
}

/** A qué chat de WhatsApp escribir, según lo que manda el OS. `null` si no es una persona. */
export function jidParaEnviar(para: string): string | null {
  const p = String(para ?? "").trim();
  if (!p) return null;
  if (p.includes("@")) return p;
  if (p.startsWith("lid:")) {
    const d = p.slice(4).replace(/\D/g, "");
    return d ? `${d}@lid` : null;
  }
  const d = p.replace(/\D/g, "");
  return d.length >= 7 && d.length <= 15 ? `${d}@s.whatsapp.net` : null;
}

/**
 * ¿Hay que reiniciar el contenedor para que tome la imagen nueva?
 *
 * Un contenedor SANO no toma una imagen nueva: la vigilancia lo ve corriendo y
 * lo deja en paz. En el puente viejo eso quedaba en manos de un paso del
 * workflow (o de alguien que se acordara de tocar «Reiniciar»). Aquí cada
 * contenedor anota con qué imagen arrancó, y la vigilancia lo reinicia UNA vez
 * cuando la imagen desplegada es otra. Solo cambia con la imagen, no con cada
 * despliegue del Worker: reconectar sale gratis en credenciales, pero no se
 * hace sin motivo.
 */
export function imagenCambio(conLaQueArranco: string | null | undefined, desplegada: string | null | undefined): boolean {
  if (!desplegada || desplegada === "dev") return false;
  if (!conLaQueArranco) return false; // de antes de anotar: no se adivina
  return conLaQueArranco !== desplegada;
}

/** El mensaje del contenedor, en el formato del OS. `null` si no se puede saber de quién es. */
export function entranteParaElOs(c: Record<string, unknown>, desdeMi: boolean): Record<string, unknown> | null {
  const jids = [...(Array.isArray(c.jids) ? c.jids : []), c.de].map((x) => (typeof x === "string" ? x : null));
  const de = deParaElOs(jids);
  if (!de) return null;
  const media = c.media as { clase?: string; mime?: string; base64?: string } | null | undefined;
  const adjunto = media?.clase ?? (typeof c.tipo === "string" && !c.texto ? c.tipo : undefined);
  return {
    de,
    ...(typeof c.nombre === "string" && c.nombre ? { nombre: c.nombre } : {}),
    texto: typeof c.texto === "string" ? c.texto : "",
    ...(typeof c.id === "string" ? { id: c.id } : {}),
    ...(adjunto ? { adjunto } : {}),
    // La foto o la nota de voz viaja con el mensaje: el OS la guarda y se ve en el chat.
    ...(media?.base64 ? { media: { mime: media.mime ?? "", base64: media.base64 } } : {}),
    ...(desdeMi ? { desdeMi: true } : {}),
  };
}
