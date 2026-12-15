#!/usr/bin/env node
// Junta los iconos de lucide que usa el código (ico("nombre") e icono: "nombre")
// en src/ui/iconos.gen.ts, para que el Worker los pinte sin cargar nada de afuera.
//   node scripts/iconos.mjs          → escribe
//   node scripts/iconos.mjs --check  → falla si falta alguno
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dirIconos = path.join(raiz, "node_modules/lucide-static/icons");
const usados = new Set(["circle-help", "x", "check", "triangle-alert", "info", "phone", "calendar", "mail", "archive"]);

import { existsSync } from "node:fs";
const existe = (n) => existsSync(path.join(dirIconos, `${n}.svg`));

function recorrer(d) {
  for (const f of readdirSync(d)) {
    const p = path.join(d, f);
    if (statSync(p).isDirectory()) recorrer(p);
    else if (p.endsWith(".ts") && !p.endsWith(".gen.ts")) {
      const s = readFileSync(p, "utf8");
      for (const m of s.matchAll(/ico\(\s*"([a-z0-9-]+)"/g)) usados.add(m[1]);
      for (const m of s.matchAll(/icono:\s*"([a-z0-9-]+)"/g)) usados.add(m[1]);
      // Nombres que llegan por variable (ico(cond ? "a" : "b"), mapas de iconos): todo
      // texto entre comillas que sea un icono de lucide y tenga guion o esté junto a ico/icono.
      for (const m of s.matchAll(/"([a-z]+(?:-[a-z0-9]+)+)"/g)) if (existe(m[1])) usados.add(m[1]);
    }
  }
}
recorrer(path.join(raiz, "src"));

const mapa = {};
for (const n of [...usados].sort()) {
  const svg = readFileSync(path.join(dirIconos, `${n}.svg`), "utf8");
  const cuerpo = svg.slice(svg.indexOf(">", svg.indexOf("<svg")) + 1, svg.lastIndexOf("</svg>")).replace(/\s*\n\s*/g, "").trim();
  mapa[n] = cuerpo;
}
const salida = `// GENERADO por scripts/iconos.mjs (lucide-static, licencia ISC) — no lo edites a mano.
export const ICONOS: Record<string, string> = ${JSON.stringify(mapa, null, 2)};
`;
const destino = path.join(raiz, "src/ui/iconos.gen.ts");
if (process.argv.includes("--check")) {
  let actual = "";
  try { actual = readFileSync(destino, "utf8"); } catch {}
  if (actual !== salida) { console.error("✗ src/ui/iconos.gen.ts desactualizado — corre: node scripts/iconos.mjs"); process.exit(1); }
} else {
  writeFileSync(destino, salida);
  console.log(`✓ ${Object.keys(mapa).length} iconos`);
}
