#!/usr/bin/env node
// Crea una empresa NUEVA y VACÍA: su base D1, su bucket R2, su entrada en
// empresas.json y su código de instalación. No copia nada de ninguna otra
// empresa — ni conocimiento, ni contactos, ni productos.
//
//   node scripts/nueva-empresa.mjs <slug> [--nombre "Mi Negocio"] [--modo servicios|productos|ambos] [--host otro.dominio.com]
//   node scripts/nueva-empresa.mjs codigo <slug>     → solo un código de instalación nuevo (72 h, sirve una vez)
//
// Después hay que desplegar (lo hace el workflow «OS · Nueva empresa» solo):
// el Worker necesita el binding de la base nueva.
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { escribirEmpresas, idDeD1, leerEmpresas, raiz, sql, wrangler } from "./cf.mjs";

const args = process.argv.slice(2);
const opcion = (n) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const SLUG = /^[a-z][a-z0-9-]{1,30}$/;
const RESERVADOS = new Set(["www", "api", "mcp", "admin", "app", "mail", "e", "calendario"]);

function codigoInstalacion(nombreD1, slug) {
  // El registro de GitHub Actions es público: ahí el código lo vería cualquiera y podría quedarse con el negocio.
  if (process.env.GITHUB_ACTIONS) return console.log("El enlace para crear la cuenta se saca en el panel de la agencia: Mis clientes del sistema.");
  const codigo = randomBytes(18).toString("base64url");
  const hash = createHash("sha256").update(codigo).digest("hex");
  const vence = Date.now() + 72 * 3600_000;
  sql(nombreD1, `UPDATE empresa SET codigo_instalacion_hash = '${hash}', codigo_instalacion_vence = ${vence} WHERE id = 1 AND instalada = 0`);
  const enlace = `https://${slug}crm.juancitoads.com/instalar?codigo=${codigo}`;
  const compartido = `/e/${slug}?a=${encodeURIComponent(`/instalar?codigo=${codigo}`)}`;
  const texto = [
    `Código de instalación de «${slug}» (sirve UNA vez, vence en 72 horas):`,
    `  ${enlace}`,
    `  o en la URL de workers.dev: <url-del-worker>${compartido}`,
  ].join("\n");
  console.log(texto);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n### ${slug}\n\n\`\`\`\n${texto}\n\`\`\`\n`);
}

if (args[0] === "codigo") {
  const slug = args[1];
  const e = leerEmpresas().empresas.find((x) => x.slug === slug);
  if (!e) throw new Error(`no existe la empresa ${slug} en empresas.json`);
  codigoInstalacion(e.d1.nombre, slug);
  process.exit(0);
}

const slug = args[0];
if (!slug || !SLUG.test(slug) || RESERVADOS.has(slug)) {
  console.error("Uso: node scripts/nueva-empresa.mjs <slug> — minúsculas, números y guiones (p. ej. dcasa, feria-del-lente).");
  process.exit(1);
}
const registro = leerEmpresas();
if (registro.empresas.some((e) => e.slug === slug)) {
  console.error(`La empresa «${slug}» ya existe. Para un código nuevo: node scripts/nueva-empresa.mjs codigo ${slug}`);
  process.exit(1);
}

const nombreD1 = `juancitoads-os-${slug}`;
const r2 = `juancitoads-os-${slug}-archivos`;

console.log(`1/5 · Base de datos ${nombreD1}`);
let id = idDeD1(nombreD1);
if (id) console.log("     ya existía (vacía o de un intento anterior): se reutiliza");
else {
  wrangler(["d1", "create", nombreD1, "--location", "enam", "--no-update-config"], { silencioso: true });
  id = idDeD1(nombreD1);
}
if (!id) throw new Error("no se pudo crear la base D1");

console.log(`2/5 · Bucket de archivos ${r2}`);
const salidaR2 = wrangler(["r2", "bucket", "create", r2], { silencioso: true, permitirFallo: true });
if (/error/i.test(salidaR2) && !/already exists|ya existe|10004/i.test(salidaR2)) throw new Error(`no se pudo crear el bucket: ${salidaR2}`);

console.log("3/5 · empresas.json y configuración");
registro.empresas.push({ slug, d1: { nombre: nombreD1, id }, r2, hosts: [opcion("host") ?? `${slug}crm.juancitoads.com`], etapa: "general" });
escribirEmpresas(registro);
execFileSync("node", ["scripts/config.mjs"], { cwd: raiz, stdio: "inherit" });

console.log("4/5 · Migraciones (base vacía, solo la estructura)");
wrangler(["d1", "migrations", "apply", nombreD1, "--remote"], { silencioso: true });
const nombre = (opcion("nombre") ?? "").replace(/'/g, "''").slice(0, 120);
const modo = ["servicios", "productos", "ambos"].includes(opcion("modo") ?? "") ? opcion("modo") : null;
if (nombre || modo) sql(nombreD1, `UPDATE empresa SET ${[nombre ? `nombre = '${nombre}'` : "", modo ? `modo = '${modo}'` : ""].filter(Boolean).join(", ")} WHERE id = 1`);
const cuenta = JSON.parse(sql(nombreD1, "SELECT (SELECT COUNT(*) FROM contactos) + (SELECT COUNT(*) FROM articulos) + (SELECT COUNT(*) FROM usuarios) AS n").replace(/^[^[]*/, "").trim() || "[]");
const n = cuenta?.[0]?.results?.[0]?.n;
if (n !== 0 && n !== undefined) throw new Error(`la base nueva NO está vacía (${n} filas): se detiene`);

console.log("5/5 · Código de instalación");
codigoInstalacion(nombreD1, slug);
console.log(`\n✓ Empresa «${slug}» creada vacía. Falta desplegar para que el Worker la vea.`);
