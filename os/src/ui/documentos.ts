import { h, ico, raw, type Html } from "./html";
import { formatoDinero } from "../nucleo/dinero";
import type { Cuerpo } from "../rutas/comun";
import { valores } from "../rutas/comun";
import { decir } from "../nucleo/giro";
import type { Modo } from "../nucleo/modulos";

/** Lo mínimo de un artículo para escogerlo en una línea. */
export interface ArticuloOpcion {
  id: string;
  nombre: string;
  precio: number;
  impuesto: string;
  descripcion: string;
  codigo: string | null;
}

export interface LineaForm {
  articulo_id?: string | null;
  descripcion?: string;
  cantidad?: string;
  precio?: string;
  descuento?: string;
  impuesto?: string;
}

const IMPUESTOS: [string, string][] = [
  ["", "Del artículo"],
  ["itbms7", "7 %"],
  ["itbms10", "10 %"],
  ["itbms15", "15 %"],
  ["exento", "Exento"],
];

export interface TextosEditor {
  articulo?: string;
  precio?: string;
  ayuda?: Html | string;
}

function filaLinea(arts: ArticuloOpcion[], l: LineaForm, n: number, t: TextosEditor = {}): Html {
  return h`<div class="linea-editor" data-linea>
    <div class="campo linea-art">
      <label for="l-art-${n}">${t.articulo ?? "Producto o servicio"}</label>
      <select id="l-art-${n}" name="l_articulo" data-art>
        <option value="">— Escribir a mano —</option>
        ${arts.map((a) => h`<option value="${a.id}" data-precio="${(a.precio / 100).toFixed(2)}" data-desc="${a.nombre}" ${a.id === l.articulo_id ? raw("selected") : ""}>${a.codigo ? `${a.codigo} · ` : ""}${a.nombre} — ${formatoDinero(a.precio)}</option>`)}
      </select>
    </div>
    <div class="campo linea-desc">
      <label for="l-desc-${n}">Descripción</label>
      <input id="l-desc-${n}" name="l_descripcion" value="${l.descripcion ?? ""}" placeholder="Sale así en el documento" data-desc>
    </div>
    <div class="campo"><label for="l-cant-${n}">Cantidad</label><input id="l-cant-${n}" name="l_cantidad" value="${l.cantidad ?? ""}" inputmode="decimal" placeholder="1"></div>
    <div class="campo"><label for="l-pre-${n}">${t.precio ?? "Precio sin ITBMS"}</label><input id="l-pre-${n}" name="l_precio" value="${l.precio ?? ""}" inputmode="decimal" placeholder="El del artículo" data-precio></div>
    <div class="campo"><label for="l-dto-${n}">Descuento %</label><input id="l-dto-${n}" name="l_descuento" value="${l.descuento ?? ""}" inputmode="decimal" placeholder="0"></div>
    <div class="campo"><label for="l-imp-${n}">ITBMS</label>
      <select id="l-imp-${n}" name="l_impuesto">${IMPUESTOS.map(([v, t]) => h`<option value="${v}" ${v === (l.impuesto ?? "") ? raw("selected") : ""}>${t}</option>`)}</select>
    </div>
    <button type="button" class="btn btn-icono linea-quitar" data-quitar aria-label="Quitar esta línea">${ico("trash-2", 16)}</button>
  </div>`;
}

/**
 * El editor de líneas. Sin JavaScript funciona igual: trae filas vacías de
 * más y las vacías se ignoran. Con JavaScript, «Agregar línea» clona una fila
 * y escoger un artículo llena la descripción.
 */
export function editorLineas(arts: ArticuloOpcion[], lineas: LineaForm[], error?: string, textos: TextosEditor = {}, modo: Modo = "ambos"): Html {
  const t: TextosEditor = { articulo: decir(modo, "Producto o servicio"), ...textos };
  const filas = [...lineas, ...Array.from({ length: Math.max(1, 3 - lineas.length) }, () => ({}))];
  return h`<fieldset class="ancho lineas-editor" data-lineas>
    <legend class="tarjeta-titulo">${ico("list", 18)} Líneas</legend>
    <p class="ayuda-texto">${t.ayuda ?? h`Escoja un ${decir(modo, "producto o servicio")} y deje el precio vacío para usar el suyo, o escriba la línea a mano. Las filas vacías no se guardan. Los precios van <b>sin ITBMS</b>.`}</p>
    <div data-filas>${filas.map((l, i) => filaLinea(arts, l, i, t))}</div>
    <template data-plantilla>${filaLinea(arts, {}, 999, t)}</template>
    ${error ? h`<span class="err">${error}</span>` : ""}
    <div class="acciones"><button type="button" class="btn" data-agregar>${ico("plus", 16)} Agregar línea</button></div>
  </fieldset>`;
}

/** Lee las líneas del formulario y las deja como las pide la acción. */
export function lineasDelForm(b: Cuerpo): { entrada: Record<string, unknown>[]; form: LineaForm[] } {
  const art = valores(b, "l_articulo");
  const desc = valores(b, "l_descripcion");
  const cant = valores(b, "l_cantidad");
  const pre = valores(b, "l_precio");
  const dto = valores(b, "l_descuento");
  const imp = valores(b, "l_impuesto");
  const entrada: Record<string, unknown>[] = [];
  const form: LineaForm[] = [];
  const n = Math.max(art.length, desc.length, pre.length);
  for (let i = 0; i < n; i++) {
    const l: LineaForm = { articulo_id: art[i] || null, descripcion: desc[i] ?? "", cantidad: cant[i] ?? "", precio: pre[i] ?? "", descuento: dto[i] ?? "", impuesto: imp[i] ?? "" };
    if (!l.articulo_id && !l.descripcion && !l.precio) continue;
    form.push(l);
    entrada.push({
      ...(l.articulo_id ? { articulo_id: l.articulo_id } : {}),
      ...(l.descripcion ? { descripcion: l.descripcion } : {}),
      ...(l.cantidad ? { cantidad: l.cantidad } : {}),
      ...(l.precio ? { precio: l.precio } : {}),
      ...(l.descuento ? { descuento: l.descuento } : {}),
      ...(l.impuesto ? { impuesto: l.impuesto } : {}),
    });
  }
  return { entrada, form };
}

export interface LineaVista {
  descripcion: string;
  cantidad: number;
  cantidad_texto: string;
  precio: number;
  descuento_bp: number;
  impuesto: string;
  base: number;
  itbms: number;
  total: number;
  articulo_id: string | null;
}

/** Las líneas como formulario (para volver a editarlas). */
export function lineasAForm(ls: LineaVista[]): LineaForm[] {
  return ls.map((l) => ({
    articulo_id: l.articulo_id,
    descripcion: l.descripcion,
    cantidad: l.cantidad_texto,
    precio: (l.precio / 100).toFixed(2),
    descuento: l.descuento_bp ? String(l.descuento_bp / 100) : "",
    impuesto: l.impuesto,
  }));
}

const TASA: Record<string, string> = { itbms7: "7 %", itbms10: "10 %", itbms15: "15 %", exento: "Exento" };

export function tablaLineas(ls: LineaVista[], moneda = "USD"): Html {
  return h`<div class="tabla"><table class="tablecards" style="width:100%;border-collapse:collapse">
    <thead><tr><th>Descripción</th><th class="num">Cant.</th><th class="num">Precio</th><th class="num">Desc.</th><th>ITBMS</th><th class="num">Importe</th></tr></thead>
    <tbody>${ls.map(
      (l) => h`<tr>
        <td data-label="">${l.descripcion}</td>
        <td data-label="Cantidad" class="num">${l.cantidad_texto}</td>
        <td data-label="Precio" class="num">${formatoDinero(l.precio, moneda)}</td>
        <td data-label="Descuento" class="num">${l.descuento_bp ? `${l.descuento_bp / 100} %` : "—"}</td>
        <td data-label="ITBMS">${TASA[l.impuesto] ?? l.impuesto}</td>
        <td data-label="Importe" class="num">${formatoDinero(l.base, moneda)}</td>
      </tr>`,
    )}</tbody></table></div>`;
}

export function totales(t: { subtotal: number; descuento: number; itbms: number; total: number }, extra: [string, number, boolean?][] = [], moneda = "USD"): Html {
  return h`<dl class="totales">
    <div><dt>Subtotal</dt><dd>${formatoDinero(t.subtotal, moneda)}</dd></div>
    ${t.descuento ? h`<div><dt>Descuento</dt><dd>−${formatoDinero(t.descuento, moneda)}</dd></div>` : ""}
    <div><dt>ITBMS</dt><dd>${formatoDinero(t.itbms, moneda)}</dd></div>
    <div class="total"><dt>Total</dt><dd>${formatoDinero(t.total, moneda)}</dd></div>
    ${extra.map(([k, v, fuerte]) => h`<div class="${fuerte ? "total" : ""}"><dt>${k}</dt><dd>${formatoDinero(v, moneda)}</dd></div>`)}
  </dl>`;
}

/** Un selector de contacto (para pocos cientos; con más, el buscador del panel). */
export function selectorContacto(contactos: { id: string; nombre: string }[], valor: string | undefined, o: { nombre?: string; etiqueta?: string; error?: string; vacio?: string } = {}): Html {
  const nombre = o.nombre ?? "contacto_id";
  return h`<div class="campo ${o.error ? "con-error" : ""}">
    <label for="f-${nombre}">${o.etiqueta ?? "Cliente"} <span aria-hidden="true" style="color:var(--bad)">*</span></label>
    <select id="f-${nombre}" name="${nombre}" required>
      <option value="">${o.vacio ?? "— Escoja —"}</option>
      ${contactos.map((c) => h`<option value="${c.id}" ${c.id === valor ? raw("selected") : ""}>${c.nombre}</option>`)}
    </select>
    ${o.error ? h`<span class="err">${o.error}</span>` : ""}
  </div>`;
}

export function dolares(cent: number | null | undefined): string {
  return cent === null || cent === undefined ? "" : (cent / 100).toFixed(2);
}
