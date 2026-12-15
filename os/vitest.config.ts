import path from "node:path";
import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

// Las pruebas corren DENTRO de workerd con D1 y R2 de verdad (locales), no con
// simulacros: un trigger que D1 no respete o un batch que no sea atómico se
// ve aquí y no en producción. Cada archivo arranca con las bases vacías y las
// migraciones aplicadas (test/aplicar-migraciones.ts).
export default defineConfig(async () => {
  const migraciones = await readD1Migrations(path.join(import.meta.dirname, "migrations/empresa"));
  return {
    test: {
      setupFiles: ["./test/aplicar-migraciones.ts"],
      exclude: ["**/node_modules/**", "scripts/**"],
    },
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.toml" },
        miniflare: {
          bindings: {
            MIGRACIONES: migraciones,
            // SOLO para las pruebas. La de verdad la crea el despliegue con
            // `wrangler secret put` y no vive en ningún archivo.
            OS_MASTER_KEY: "clave-maestra-de-pruebas-no-es-la-de-verdad-0123456789",
          },
        },
      }),
    ],
  };
});
