#!/usr/bin/env node
// Genera wrangler.toml y src/plataforma/empresas.gen.ts a partir de empresas.json.
//
// Por qué generado: Cloudflare ata cada base D1 y cada bucket R2 al Worker por
// un "binding" declarado al desplegar. Una empresa nueva = un binding nuevo, y
// la lista de bindings y la lista de empresas tienen que ser la misma. Si las
// escribiera una persona a mano, tarde o temprano dirían cosas distintas.
//
//   node scripts/config.mjs          → escribe los dos archivos
//   node scripts/config.mjs --check  → falla si lo commiteado no es lo generado
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { empresas } = JSON.parse(readFileSync(path.join(raiz, "empresas.json"), "utf8"));

export const bindingD1 = (slug) => `DB_${slug.toUpperCase().replace(/-/g, "_")}`;
export const bindingR2 = (slug) => `ARCHIVOS_${slug.toUpperCase().replace(/-/g, "_")}`;

const SLUG = /^[a-z][a-z0-9-]{1,30}$/;
const vistos = new Set();
for (const e of empresas) {
  if (!SLUG.test(e.slug)) throw new Error(`slug inválido: ${e.slug}`);
  if (vistos.has(e.slug)) throw new Error(`slug repetido: ${e.slug}`);
  vistos.add(e.slug);
}

const toml = `# GENERADO por scripts/config.mjs desde empresas.json — no lo edites a mano.
#
# Juancito Ads OS: un solo Worker, una base D1 y un bucket R2 por negocio.
# La empresa se elige por el subdominio (agencia.juancitoads.com) o, en la URL
# de workers.dev, por /e/<slug>.

name = "juancitoads-os"
main = "src/index.ts"
compatibility_date = "2026-10-01"
compatibility_flags = ["nodejs_compat"]

[observability]
enabled = true

[assets]
directory = "./public"
binding = "ASSETS"
run_worker_first = false

# Respaldos diarios (03:17 de Panamá) y, cada hora de 8 a. m. a 6 p. m., las tandas de las campañas.
[triggers]
crons = ["17 8 * * *", "41 13-23 * * *"]

[vars]
OS_VERSION = "0.1.0"

[[r2_buckets]]
binding = "RESPALDOS"
bucket_name = "juancitoads-os-respaldos"

# El puente de WhatsApp por código QR (os/puente-wa). De Worker a Worker por la
# URL pública Cloudflare responde 1042: por eso va por service binding.
[[services]]
binding = "PUENTE_WA"
service = "juancitoads-os-wa"
${empresas
  .map(
    (e) => `
# ── ${e.slug} (${e.etapa}) ──
[[d1_databases]]
binding = "${bindingD1(e.slug)}"
database_name = "${e.d1.nombre}"
database_id = "${e.d1.id}"
migrations_dir = "migrations/empresa"

[[r2_buckets]]
binding = "${bindingR2(e.slug)}"
bucket_name = "${e.r2}"
`,
  )
  .join("")}`;

const ts = `// GENERADO por scripts/config.mjs desde empresas.json — no lo edites a mano.
export interface EmpresaRegistrada {
  slug: string;
  d1: string;
  r2: string;
  hosts: string[];
  etapa: "canario" | "general";
}

export const EMPRESAS: readonly EmpresaRegistrada[] = ${JSON.stringify(
  empresas.map((e) => ({ slug: e.slug, d1: bindingD1(e.slug), r2: bindingR2(e.slug), hosts: e.hosts ?? [], etapa: e.etapa ?? "general" })),
  null,
  2,
)};
`;

const destinos = [
  [path.join(raiz, "wrangler.toml"), toml],
  [path.join(raiz, "src/plataforma/empresas.gen.ts"), ts],
];

if (process.argv.includes("--check")) {
  let mal = false;
  for (const [f, c] of destinos) {
    let actual = "";
    try { actual = readFileSync(f, "utf8"); } catch {}
    if (actual !== c) { console.error(`✗ ${path.relative(raiz, f)} no es lo que genera empresas.json — corre: pnpm config`); mal = true; }
  }
  process.exit(mal ? 1 : 0);
} else {
  for (const [f, c] of destinos) writeFileSync(f, c);
  console.log(`✓ wrangler.toml y empresas.gen.ts (${empresas.length} empresas)`);
}
