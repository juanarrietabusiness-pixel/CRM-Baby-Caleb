#!/usr/bin/env node
// public/os.css se versiona (wrangler sube public/ sin construir nada): aquí se
// comprueba que lo commiteado sea exactamente lo que produce el código.
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
const tmp = path.join(mkdtempSync(path.join(tmpdir(), "oscss-")), "os.css");
execFileSync("npx", ["tailwindcss", "-c", "tailwind.config.cjs", "-i", "src/ui/estilos.css", "-o", tmp, "--minify"], { stdio: "ignore" });
if (readFileSync(tmp, "utf8") !== readFileSync("public/os.css", "utf8")) {
  console.error("✗ public/os.css desactualizado — corre: pnpm css:build");
  process.exit(1);
}
console.log("✓ os.css al día");
