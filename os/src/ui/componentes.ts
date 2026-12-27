import { h, ico, raw, type Html } from "./html";

/** Un campo con su etiqueta, su ayuda «?» y su error. */
export function campo(o: {
  nombre: string;
  /** Cuando el mismo campo sale varias veces en la pantalla. */
  id?: string;
  etiqueta: string;
  valor?: string | number | null;
  tipo?: string;
  ayuda?: string;
  error?: string;
  requerido?: boolean;
  placeholder?: string;
  ancho?: boolean;
  extra?: string;
  autocomplete?: string;
  inputmode?: string;
  /** Solo en modo avanzado (en el fácil sale al tocar «Más opciones»). */
  avz?: boolean;
}): Html {
  const idc = `f-${o.id ?? o.nombre}`;
  return h`<div class="campo ${o.ancho ? "ancho" : ""} ${o.error ? "con-error" : ""} ${o.avz && !o.error ? "avz" : ""}">
    <label for="${idc}">${o.etiqueta}${o.requerido ? h` <span aria-hidden="true" style="color:var(--bad)">*</span>` : ""}${o.ayuda ? ayuda(o.ayuda) : ""}</label>
    ${
      o.tipo === "textarea"
        ? h`<textarea id="${idc}" name="${o.nombre}" ${o.requerido ? raw("required") : ""} placeholder="${o.placeholder ?? ""}" ${o.error ? raw(`aria-invalid="true" aria-describedby="${idc}-err"`) : ""}>${o.valor ?? ""}</textarea>`
        : h`<input id="${idc}" name="${o.nombre}" type="${o.tipo ?? "text"}" value="${o.valor ?? ""}" ${o.requerido ? raw("required") : ""} placeholder="${o.placeholder ?? ""}"
            ${o.autocomplete ? raw(`autocomplete="${o.autocomplete}"`) : ""} ${o.inputmode ? raw(`inputmode="${o.inputmode}"`) : ""} ${o.extra ? raw(o.extra) : ""}
            ${o.error ? raw(`aria-invalid="true" aria-describedby="${idc}-err"`) : ""}>`
    }
    ${o.error ? h`<span class="err" id="${idc}-err">${o.error}</span>` : ""}
  </div>`;
}

export function selector(o: {
  nombre: string;
  etiqueta: string;
  opciones: [string, string][];
  valor?: string | null;
  ayuda?: string;
  error?: string;
  ancho?: boolean;
  avz?: boolean;
  /** Cuando el mismo campo sale varias veces en la pantalla. */
  id?: string;
}): Html {
  const idc = o.id ?? `f-${o.nombre}`;
  return h`<div class="campo ${o.ancho ? "ancho" : ""} ${o.error ? "con-error" : ""} ${o.avz && !o.error ? "avz" : ""}">
    <label for="${idc}">${o.etiqueta}${o.ayuda ? ayuda(o.ayuda) : ""}</label>
    <select id="${idc}" name="${o.nombre}">${o.opciones.map(([v, t]) => h`<option value="${v}" ${v === o.valor ? raw("selected") : ""}>${t}</option>`)}</select>
    ${o.error ? h`<span class="err">${o.error}</span>` : ""}
  </div>`;
}

export function casilla(o: { nombre: string; etiqueta: string; marcada?: boolean; ayuda?: string; avz?: boolean }): Html {
  return h`<label class="check ${o.avz ? "avz" : ""}"><input type="checkbox" name="${o.nombre}" value="1" ${o.marcada ? raw("checked") : ""}> <span>${o.etiqueta}</span>${o.ayuda ? ayuda(o.ayuda) : ""}</label>`;
}

export function interruptor(o: { nombre: string; marcado: boolean; etiqueta: string; deshabilitado?: boolean; extra?: string }): Html {
  return h`<label class="switch"><input type="checkbox" role="switch" name="${o.nombre}" value="1" ${o.marcado ? raw("checked") : ""} ${o.deshabilitado ? raw("disabled") : ""} ${o.extra ? raw(o.extra) : ""}><span class="riel" aria-hidden="true"></span><span>${o.etiqueta}</span></label>`;
}

/**
 * En modo fácil, el botón que enseña lo escondido (`.avz`) de su zona: el
 * formulario, la tarjeta o la página (`data-avz-zona`). En avanzado no sale.
 */
export function masOpciones(texto = "Más opciones", pista = ""): Html {
  return h`<button type="button" class="btn btn-fantasma solo-facil" data-ver-avz aria-expanded="false">${ico("sliders-horizontal", 16)} <span data-txt>${texto}</span>${pista ? h` <span class="ayuda-texto">${pista}</span>` : ""}</button>`;
}

export function ayuda(texto: string): Html {
  return h`<span class="ayuda" tabindex="0" role="note" aria-label="Ayuda: ${texto}" data-ayuda="${texto}">${ico("circle-help", 14)}</span>`;
}

export function vacio(icono: string, titulo: string, pista?: string, accion?: Html): Html {
  return h`<div class="vacio">${ico(icono, 36)}<b>${titulo}</b>${pista ? h`<span class="ayuda-texto" style="max-width:420px">${pista}</span>` : ""}${accion ?? ""}</div>`;
}

export function insignia(texto: string, tono: "acento" | "ok" | "warn" | "bad" | "info" | "dim" | "naranja" = "acento"): Html {
  return h`<span class="insignia ins-${tono}">${texto}</span>`;
}

export function aviso(texto: string | Html, tono: "ok" | "bad" | "warn" | "info" = "info"): Html {
  const i = { ok: "circle-check", bad: "triangle-alert", warn: "triangle-alert", info: "info" }[tono];
  return h`<div class="aviso aviso-${tono}" role="${tono === "bad" ? "alert" : "status"}">${ico(i, 18)}<div>${texto}</div></div>`;
}

export function paginador(o: { total: number; pagina: number; porPagina: number; base: string }): Html {
  if (o.total <= o.porPagina) return h`<div class="paginador">${o.total} en total</div>`;
  const ultima = Math.ceil(o.total / o.porPagina);
  const con = (p: number) => `${o.base}${o.base.includes("?") ? "&" : "?"}p=${p}`;
  const desde = (o.pagina - 1) * o.porPagina + 1;
  const hasta = Math.min(o.total, o.pagina * o.porPagina);
  return h`<div class="paginador">
    <span>${desde}–${hasta} de ${o.total}</span>
    ${o.pagina > 1 ? h`<a class="btn btn-icono" href="${con(o.pagina - 1)}" aria-label="Página anterior">${ico("chevron-left", 18)}</a>` : ""}
    ${o.pagina < ultima ? h`<a class="btn btn-icono" href="${con(o.pagina + 1)}" aria-label="Página siguiente">${ico("chevron-right", 18)}</a>` : ""}
  </div>`;
}

/** El título de una columna que ordena la lista al tocarlo: una vez de menor a mayor, otra al revés. */
export function columnaOrden(clave: string, texto: string, actual: string, ruta: (orden: string) => string, clase = ""): Html {
  const sube = actual === clave, baja = actual === `-${clave}`;
  return h`<th class="${clase}" aria-sort="${sube ? "ascending" : baja ? "descending" : "none"}"><a class="orden" href="${ruta(sube ? `-${clave}` : clave)}" title="Ordenar por ${texto.toLowerCase()}">${texto}${sube ? ico("chevron-up", 14) : baja ? ico("chevron-down", 14) : ""}</a></th>`;
}

/** Fecha y hora en Panamá, corta. */
export function cuando(ms: number | null | undefined): string {
  if (!ms) return "—";
  const d = new Date(ms - 5 * 3600_000);
  const hoy = new Date(Date.now() - 5 * 3600_000);
  const hh = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  if (d.toISOString().slice(0, 10) === hoy.toISOString().slice(0, 10)) return `hoy ${hh}`;
  const meses = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  return `${d.getUTCDate()} ${meses[d.getUTCMonth()]} ${d.getUTCFullYear() !== hoy.getUTCFullYear() ? d.getUTCFullYear() + " " : ""}${hh}`;
}

/** Una fecha AAAA-MM-DD como se dice: «17 dic» (con el año solo si no es este). Lo que no es fecha pasa igual. */
export function fechaCorta(f: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(f ?? "");
  if (!m) return f ?? "—";
  const meses = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  const esteAnio = new Date(Date.now() - 5 * 3600_000).getUTCFullYear();
  return `${+m[3]!} ${meses[+m[2]! - 1]}${+m[1]! !== esteAnio ? ` ${m[1]}` : ""}`;
}

export const ICONO_NOTA: Record<string, string> = { nota: "sticky-note", llamada: "phone", reunion: "calendar", tarea: "list-checks", correo: "mail", whatsapp: "messages-square" };
const NOMBRE_NOTA: Record<string, string> = { nota: "Nota", llamada: "Llamada", reunion: "Reunión", tarea: "Tarea", correo: "Correo", whatsapp: "WhatsApp" };

export interface NotaHilo {
  id: string;
  tipo: string;
  texto: string;
  vence: string | null;
  hecha: number;
  quien: string;
  creada_en: number;
}

/** El hilo de notas y actividades al pie de cada ficha. */
export function hilo(entidad: string, entidadId: string, notas: NotaHilo[], volver: string): Html {
  return h`<section class="tarjeta" aria-labelledby="hilo-t">
    <div class="tarjeta-titulo" id="hilo-t">${ico("history", 18)} Notas y actividades</div>
    <form method="post" action="/notas" class="form" style="margin-bottom:16px">
      <input type="hidden" name="entidad" value="${entidad}"><input type="hidden" name="entidad_id" value="${entidadId}"><input type="hidden" name="volver" value="${volver}">
      ${campo({ nombre: "texto", etiqueta: "Escriba una nota, una llamada o una tarea", tipo: "textarea", ancho: true, requerido: true })}
      ${selector({ nombre: "tipo_nota", etiqueta: "Tipo", opciones: Object.entries(NOMBRE_NOTA), valor: "nota" })}
      ${campo({ nombre: "vence", etiqueta: "Fecha (solo tareas)", tipo: "date" })}
      <div class="ancho acciones"><button class="btn btn-primario">${ico("plus", 16)} Agregar al hilo</button></div>
    </form>
    ${
      notas.length
        ? h`<div class="hilo">${notas.map(
            (n) => h`<div class="hilo-item">
              <span class="avatar" aria-hidden="true">${ico(ICONO_NOTA[n.tipo] ?? "sticky-note", 15)}</span>
              <div class="hilo-burbuja">
                <div class="meta"><b style="color:var(--cream)">${n.quien}</b><span>${NOMBRE_NOTA[n.tipo] ?? n.tipo}</span><span>${cuando(n.creada_en)}</span>
                  ${n.tipo === "tarea" ? (n.hecha ? insignia("Hecha", "ok") : insignia(n.vence ? `Para el ${n.vence}` : "Pendiente", "warn")) : ""}
                  ${
                    n.tipo === "tarea" && !n.hecha
                      ? h`<form method="post" action="/notas/${n.id}/hecha" style="margin-left:auto"><input type="hidden" name="volver" value="${volver}"><button class="chip" style="min-height:32px">${ico("check", 14)} Hecha</button></form>`
                      : ""
                  }
                </div>
                <p>${n.texto}</p>
              </div>
            </div>`,
          )}</div>`
        : h`<p class="ayuda-texto">Aún no hay notas. Lo que escriba aquí queda con su nombre y la hora.</p>`
    }
  </section>`;
}

/** Botones inteligentes con contador (arriba de la ficha). */
export function inteligentes(items: { icono: string; etiqueta: string; n: number | string; ruta: string }[]): Html {
  return h`<div class="inteligentes">${items.map((i) => h`<a class="inteligente" href="${i.ruta}">${ico(i.icono, 20)}<span><b>${i.n}</b>${i.etiqueta}</span></a>`)}</div>`;
}

/** Botón «Lista / Tablero» para cambiar de vista. */
export function cambioVista(actual: "lista" | "tablero", base: string): Html {
  const con = (v: string) => `${base}${base.includes("?") ? "&" : "?"}vista=${v}`;
  return h`<div class="chips" role="group" aria-label="Vista">
    <a class="chip" href="${con("lista")}" aria-current="${actual === "lista"}">${ico("list", 16)} Lista</a>
    <a class="chip" href="${con("tablero")}" aria-current="${actual === "tablero"}">${ico("layout-grid", 16)} Tablero</a>
  </div>`;
}
