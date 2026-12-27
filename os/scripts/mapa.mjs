#!/usr/bin/env node
/**
 * El mapa del panel, sacado del propio código: cada pantalla (GET) con su
 * título y cada botón (POST) con las acciones que corre. De aquí salen la Guía
 * y lo que sabe el ayudante; lo que falte por explicar lo reclama
 * test/mapa.test.ts. No se edita a mano.
 *
 *   node scripts/mapa.mjs           escribe src/ui/mapa.gen.ts
 *   node scripts/mapa.mjs --check   falla si está desactualizado
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";

const DIR = "src/rutas";
// Lo que no es del panel: la API de la tienda, los enlaces públicos y el conector.
const FUERA = new Set(["api-web.ts", "publico.ts", "oauth.ts", "comun.ts"]);
const DESTINO = "src/ui/mapa.gen.ts";

const PARTE = /^(?:(\w+)\.(get|post|all)\(\s*(["'`])([^"'`]+)\3|(?:export )?(?:async )?function (\w+)|(?:export )?const (\w+) = (?:async )?\(|for \(|(?:export )?const )/gm;
const trozosDe = (t) => {
  const partes = [...t.matchAll(PARTE)];
  return partes.map((m, i) => ({ metodo: m[2], ruta: m[4], funcion: m[5] ?? m[6], cuerpo: t.slice(m.index, partes[i + 1]?.index ?? t.length) }));
};
/** Quita ${…} con llaves anidadas; de una condición («a ? "Sí" : "No"») deja sus textos. */
function letrero(html) {
  let s = "", i = 0;
  while (i < html.length) {
    if (html.startsWith("${", i)) {
      let n = 1, j = i + 2;
      for (; j < html.length && n; j++) n += html[j] === "{" ? 1 : html[j] === "}" ? -1 : 0;
      const dentro = html.slice(i + 2, j - 1);
      if (/\?/.test(dentro)) s += [...dentro.replace(/\bico\([^)]*\)/g, "").matchAll(/[?:]\s*"([^"]{2,60})"/g)].map((m) => m[1]).join(" / ");
      else if (!/^\s*ico\(/.test(dentro)) s += "…";
      i = j;
    } else s += html[i++];
  }
  return s.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").replace(/[\s\d…]+$/, "").trim();
}

// Las piezas compartidas de la pantalla (el hilo de notas, los avisos…) también traen botones.
const COMPARTIDAS = new Map();
for (const f of readdirSync("src/ui").filter((x) => x.endsWith(".ts") && !x.endsWith(".gen.ts") && x !== "layout.ts"))
  for (const x of trozosDe(readFileSync(`src/ui/${f}`, "utf8"))) if (x.funcion) COMPARTIDAS.set(x.funcion, x.cuerpo);

const rutas = [];
const botones = new Map(); // pantalla → [{destino, texto}]
for (const f of readdirSync(DIR).filter((x) => x.endsWith(".ts") && !FUERA.has(x)).sort()) {
  const trozos = trozosDe(readFileSync(`${DIR}/${f}`, "utf8"));
  // Botones hechos con una lista: for (const [ruta, accion] of [["tomar", "conversaciones.tomar", …]]).
  const texto = readFileSync(`${DIR}/${f}`, "utf8");
  for (const m of texto.matchAll(/^\s+\w+\.post\(`([^`]*\/)\$\{\w+\}`/gm))
    for (const [, nombre, id] of texto.matchAll(/\["([a-z-]+)", "([a-z_]+\.[a-z_]+)"/g)) rutas.push({ metodo: "post", ruta: m[1] + nombre, archivo: f, titulo: null, acciones: [id] });
  const deFuncion = new Map([...COMPARTIDAS, ...trozos.filter((x) => x.funcion).map((x) => [x.funcion, x.cuerpo])]);
  // Lo que hace una función auxiliar (guardar, pantalla…) cuenta para quien la llama.
  const completo = (cuerpo, vistas = new Set()) => {
    let todo = cuerpo;
    for (const [n, c] of deFuncion) if (!vistas.has(n) && new RegExp(`\\b${n}\\(|\\(${n}\\)|, ${n}\\)`).test(cuerpo)) { vistas.add(n); todo += `\n${completo(c, vistas)}`; }
    return todo;
  };
  const ids = (s) => [...new Set([...s.matchAll(/["'`]([a-z_]+\.[a-z_]+)["'`]/g)].map((m) => m[1]))];
  for (const x of trozos.filter((y) => y.ruta)) {
    const todo = completo(x.cuerpo);
    const titulo = /\btitulo: (?:decir\([^,]+, )?["`]([^"`$]+)["`]/.exec(x.cuerpo)?.[1] ?? null;
    rutas.push({ metodo: x.metodo, ruta: x.ruta, archivo: f, titulo, acciones: x.metodo === "get" ? [] : ids(x.cuerpo).length ? ids(x.cuerpo) : ids(todo) });
    if (x.metodo !== "get") continue;
    const lista = [];
    for (const m of todo.matchAll(/(?:\baction|formaction|hx-post)="((?:\$\{(?:[^{}]|\{[^{}]*\})*\}|[^"])*)"/g)) {
      const resto = todo.slice(m.index);
      const b = m[0].startsWith("formaction") ? /^[^>]*>([\s\S]*?)<\/button>/.exec(resto) : /<button(?![^>]*(?:formaction|type="button"))[^>]*>([\s\S]*?)<\/button>/.exec(resto.slice(0, resto.indexOf("</form>") > 0 ? resto.indexOf("</form>") : 2500));
      lista.push({ destino: m[1], texto: b ? letrero(b[1]) : "" });
    }
    botones.set(x.ruta, lista);
  }
}
rutas.sort((a, b) => (a.ruta + a.metodo < b.ruta + b.metodo ? -1 : 1));
// A qué botón corresponde cada formulario: «/facturas/${f.id}/cobro» es «/facturas/:id/cobro».
const patron = (r) => new RegExp(`^${r.replace(/:\w+(\{[^}]*\})?/g, "[^/]+")}$`);
const posts = rutas.filter((r) => r.metodo !== "get").map((r) => ({ r: r.ruta, p: patron(r.ruta), variables: (r.ruta.match(/:/g) ?? []).length })).sort((a, b) => a.variables - b.variables);
for (const r of rutas.filter((x) => x.metodo === "get")) {
  const vistos = new Map();
  for (const b of botones.get(r.ruta) ?? []) {
    const d = b.destino.replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, "X").replace(/\?.*$/, "") || r.ruta;
    const p = posts.find((y) => y.p.test(d));
    if (p && !vistos.get(p.r)) vistos.set(p.r, b.texto);
  }
  // Una pantalla que guarda sobre sí misma (crear, editar) tiene ese botón aunque su formulario lo arme una pieza aparte.
  if (!vistos.has(r.ruta) && posts.some((y) => y.r === r.ruta)) vistos.set(r.ruta, "");
  r.botones = [...vistos].map(([ruta, texto]) => ({ ruta, texto }));
}
// Lo que no se vio en ninguna pantalla (botones armados con variables) va con la pantalla que tiene encima.
const gets = rutas.filter((r) => r.metodo === "get");
const con = new Set(gets.flatMap((r) => r.botones.map((b) => b.ruta)));
for (const p of posts.filter((y) => !con.has(y.r))) {
  let arriba = p.r;
  while (arriba && !gets.some((g) => g.ruta === arriba)) arriba = arriba.slice(0, arriba.lastIndexOf("/"));
  (gets.find((g) => g.ruta === arriba) ?? gets.find((g) => g.ruta === "/")).botones.push({ ruta: p.r, texto: "" });
}
const salida = `// Generado por scripts/mapa.mjs — no se edita a mano.
export interface RutaMapa { metodo: "get" | "post" | "all"; ruta: string; archivo: string; titulo: string | null; acciones: readonly string[]; botones?: readonly { ruta: string; texto: string }[] }
export const MAPA: readonly RutaMapa[] = [
${rutas.map((r) => `  ${JSON.stringify(r)},`).join("\n")}
];
`;
if (process.argv.includes("--check")) {
  if (readFileSync(DESTINO, "utf8") !== salida) { console.error(`✗ ${DESTINO} desactualizado — corre: node scripts/mapa.mjs`); process.exit(1); }
  console.log("✓ mapa al día");
} else {
  writeFileSync(DESTINO, salida);
  console.log(`✓ ${rutas.filter((r) => r.metodo === "get").length} pantallas y ${rutas.filter((r) => r.metodo !== "get").length} botones`);
}
