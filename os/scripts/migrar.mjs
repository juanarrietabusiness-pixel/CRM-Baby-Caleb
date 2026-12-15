#!/usr/bin/env node
// Aplica las migraciones a TODAS las empresas, en orden seguro:
//   1. primero las de etapa «canario» (la empresa de prueba);
//   2. si ahí salen bien, el resto.
// Antes de tocar cada base anota su marcador de Time Travel: con él se puede
// volver la base al minuto anterior a la migración
//   (wrangler d1 time-travel restore <base> --bookmark <marcador>).
import { appendFileSync } from "node:fs";
import { leerEmpresas, wrangler } from "./cf.mjs";

const { empresas } = leerEmpresas();
const orden = [...empresas.filter((e) => e.etapa === "canario"), ...empresas.filter((e) => e.etapa !== "canario")];
const resumen = ["| Empresa | Marcador para volver atrás | Resultado |", "|---|---|---|"];
let falló = false;
for (const e of orden) {
  let marcador = "—";
  try {
    const info = wrangler(["d1", "time-travel", "info", e.d1.nombre, "--json"], { silencioso: true, permitirFallo: true });
    marcador = JSON.parse(info.slice(info.indexOf("{"))).bookmark ?? "—";
  } catch {}
  try {
    const salida = wrangler(["d1", "migrations", "apply", e.d1.nombre, "--remote"], { silencioso: true });
    const nuevas = /No migrations to apply/i.test(salida) ? "al día" : "migrada";
    console.log(`✓ ${e.slug}: ${nuevas} (marcador ${marcador})`);
    resumen.push(`| ${e.slug} | \`${marcador}\` | ${nuevas} |`);
  } catch (err) {
    console.error(`✗ ${e.slug}: la migración falló — las demás empresas NO se tocan.`);
    resumen.push(`| ${e.slug} | \`${marcador}\` | **falló** |`);
    falló = true;
    break;
  }
}
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n## Migraciones\n\n${resumen.join("\n")}\n`);
if (falló) process.exit(1);
