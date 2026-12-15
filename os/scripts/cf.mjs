// Ayudas para hablar con Cloudflare por wrangler (los scripts corren en CI con
// CLOUDFLARE_API_TOKEN y CLOUDFLARE_ACCOUNT_ID; nunca imprimen secretos).
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

export const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const RUTA_EMPRESAS = path.join(raiz, "empresas.json");

export function wrangler(args, { silencioso = false, permitirFallo = false } = {}) {
  try {
    return execFileSync("npx", ["--no-install", "wrangler", ...args], { cwd: raiz, encoding: "utf8", stdio: ["ignore", "pipe", silencioso ? "pipe" : "inherit"] });
  } catch (e) {
    if (permitirFallo) return `${e.stdout ?? ""}${e.stderr ?? ""}`;
    throw e;
  }
}

export function leerEmpresas() {
  return JSON.parse(readFileSync(RUTA_EMPRESAS, "utf8"));
}

export function escribirEmpresas(j) {
  writeFileSync(RUTA_EMPRESAS, `${JSON.stringify(j, null, 2)}\n`);
}

/** El id de una base D1 por su nombre (o null si no existe). */
export function idDeD1(nombre) {
  const salida = wrangler(["d1", "list", "--json"], { silencioso: true });
  const lista = JSON.parse(salida.slice(salida.indexOf("[")));
  return lista.find((d) => d.name === nombre)?.uuid ?? null;
}

export function sql(nombreD1, comando) {
  return wrangler(["d1", "execute", nombreD1, "--remote", "--yes", "--json", "--command", comando], { silencioso: true });
}
