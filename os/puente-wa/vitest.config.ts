import { defineConfig } from "vitest/config";

// La lógica del puente es pura (sin red ni sockets): se prueba en Node, igual
// que en el puente viejo. Lo que necesita el contenedor de verdad se mide en
// producción con /api/l/<línea>/estado.
export default defineConfig({ test: { environment: "node", include: ["test/**/*.test.ts"] } });
