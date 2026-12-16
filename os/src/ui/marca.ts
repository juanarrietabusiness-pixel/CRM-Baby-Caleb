import { h, raw, type Html } from "./html";
import type { PaletaLogo } from "../nucleo/paleta";

/**
 * Lo que va junto al campo del logo: el campo oculto donde el navegador deja
 * los píxeles reducidos y el sitio donde aparecen los colores en cuanto se
 * escoge el archivo (os.js → POST /ajustes/marca/colores).
 */
export function apoyoLogo(): Html {
  return h`<input type="hidden" name="pixeles_logo" data-pixeles-logo>
    <div class="campo ancho" data-colores-destino aria-live="polite"></div>`;
}

const estiloMuestra = (c: string) =>
  `background:${c};min-width:44px;min-height:44px;border-radius:10px;border:2px solid var(--line, #ccd);box-shadow:inset 0 0 0 2px rgba(255,255,255,.6)`;

/**
 * Los colores del logo ya guardado, para aceptar uno con un toque (sirve sin
 * JavaScript). Cada muestra manda el color a /ajustes/marca/usar.
 */
export function coloresDelLogo(p: PaletaLogo | null, actual: string, volver: string): Html {
  if (!p || !p.colores.length) return h``;
  const igual = (c: string) => c.toUpperCase() === actual.toUpperCase();
  return h`<form method="post" action="/ajustes/marca/usar" class="campo ancho" style="gap:8px">
    <input type="hidden" name="volver" value="${volver}">
    <span class="ayuda-texto"><b>Colores de su logo.</b> ${
      p.propuesto
        ? igual(p.propuesto)
          ? "El panel ya usa el que proponemos."
          : h`Proponemos ${raw(`<span class="mono">${p.propuesto}</span>`)} como color principal. Toque uno para usarlo, o escoja otro arriba.`
        : "No tiene un color que sirva de principal (es blanco, negro o gris): deje el actual o escoja uno."
    }</span>
    <div style="display:flex;flex-wrap:wrap;gap:8px">${p.colores.map(
      (c) => h`<button type="submit" name="color" value="${c}" style="${estiloMuestra(c)}" aria-label="Usar ${c}${c === p.propuesto ? " (propuesto)" : ""}" aria-pressed="${igual(c)}" title="${c}">${igual(c) ? raw('<span aria-hidden="true" style="mix-blend-mode:difference;color:#fff;font-weight:700">✓</span>') : ""}</button>`,
    )}</div>
  </form>`;
}
