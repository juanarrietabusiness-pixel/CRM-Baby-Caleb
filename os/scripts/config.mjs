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
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const vistos = new Set();
const hostsVistos = new Set();
for (const e of empresas) {
  if (!SLUG.test(e.slug)) throw new Error(`slug inválido: ${e.slug}`);
  if (vistos.has(e.slug)) throw new Error(`slug repetido: ${e.slug}`);
  vistos.add(e.slug);
  for (const h of e.hosts ?? []) {
    if (!HOST.test(h)) throw new Error(`host inválido en ${e.slug}: ${h}`);
    if (hostsVistos.has(h)) throw new Error(`host repetido: ${h}`);
    hostsVistos.add(h);
  }
}

// Cada host de empresas.json es un dominio propio del Worker (Workers Custom
// Domains): Cloudflare crea el registro DNS y el certificado solo. Con
// --sin-dominios se genera sin ellos — lo usa scripts/desplegar.sh si el token
// no tiene permiso sobre la zona, para que el sistema se publique igual.
const sinDominios = process.argv.includes("--sin-dominios");
const hosts = sinDominios ? [] : empresas.flatMap((e) => e.hosts ?? []);
const rutas = hosts.length
  ? `
# Dominios propios: <empresa>crm.juancitoads.com (uno por empresa, en empresas.json).
routes = [
${hosts.map((h) => `  { pattern = "${h}", custom_domain = true },`).join("\n")}
]
`
  : "";

const toml = `# GENERADO por scripts/config.mjs desde empresas.json — no lo edites a mano.
#
# Juancito Ads OS: un solo Worker, una base D1 y un bucket R2 por negocio.
# La empresa se elige por su dominio (agenciacrm.juancitoads.com) o, en la URL
# de workers.dev, por /e/<slug>.

name = "juancitoads-os"
main = "src/index.ts"
compatibility_date = "2026-10-01"
compatibility_flags = ["nodejs_compat"]
# La URL de workers.dev sigue viva siempre (/e/<empresa>), con o sin dominios.
workers_dev = true
${rutas}
[observability]
enabled = true

# Al lado de las bases: las D1 nacieron en el este de Estados Unidos. Cada
# botón le pregunta varias veces a la base; así esas preguntas no cruzan el mar.
[placement]
region = "aws:us-east-1"

[assets]
directory = "./public"
binding = "ASSETS"
run_worker_first = false

# Respaldos diarios (03:17 de Panamá) y, cada hora de 8 a. m. a 6 p. m., las tandas de las campañas.
[triggers]
crons = ["17 8 * * *", "41 13-23 * * *"]

[vars]
OS_VERSION = "0.1.0"

# La IA de Cloudflare (Whisper): escribe lo que dice una nota de voz.
[ai]
binding = "AI"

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
  /** La empresa que alquila el sistema: solo ella ve «Mis clientes». */
  plataforma: boolean;
  /** De la agencia misma (pruebas, demostración): no es un cliente que atender. */
  propia: boolean;
}

export const EMPRESAS: readonly EmpresaRegistrada[] = ${JSON.stringify(
  empresas.map((e) => ({ slug: e.slug, d1: bindingD1(e.slug), r2: bindingR2(e.slug), hosts: e.hosts ?? [], etapa: e.etapa ?? "general", plataforma: e.plataforma === true, propia: e.propia === true })),
  null,
  2,
)};
`;

const destinos = [
  [path.join(raiz, "wrangler.toml"), toml],
  [path.join(raiz, "src/plataforma/empresas.gen.ts"), ts],
];

if (sinDominios) {
  writeFileSync(path.join(raiz, "wrangler.toml"), toml);
  console.log("✓ wrangler.toml SIN dominios propios (solo para este despliegue; no se guarda)");
} else if (process.argv.includes("--check")) {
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
