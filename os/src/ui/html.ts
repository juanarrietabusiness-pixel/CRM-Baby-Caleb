import { ICONOS } from "./iconos.gen";

/**
 * Plantillas HTML con escape automático: todo lo que se interpola se escapa,
 * salvo otro Html (o un arreglo de Html). Así un nombre de cliente con
 * "<script>" se ve como texto y nunca se ejecuta.
 */
export class Html {
  constructor(public readonly s: string) {}
  toString(): string {
    return this.s;
  }
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

function valor(v: unknown): string {
  if (v === null || v === undefined || v === false) return "";
  if (v instanceof Html) return v.s;
  if (Array.isArray(v)) return v.map(valor).join("");
  return esc(String(v));
}

export function h(partes: TemplateStringsArray, ...vals: unknown[]): Html {
  let s = partes[0] ?? "";
  for (let i = 0; i < vals.length; i++) s += valor(vals[i]) + (partes[i + 1] ?? "");
  return new Html(s);
}

export const raw = (s: string) => new Html(s);

/** Icono de lucide, en línea. Hereda el color del texto (currentColor). */
export function ico(nombre: string, tam = 16, clase = ""): Html {
  const cuerpo = ICONOS[nombre] ?? ICONOS["circle-help"] ?? "";
  return raw(
    `<svg class="ico ${clase}" width="${tam}" height="${tam}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${cuerpo}</svg>`,
  );
}
