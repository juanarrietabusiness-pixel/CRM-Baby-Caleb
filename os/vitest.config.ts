import { readFileSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

// Las pruebas corren DENTRO de workerd con D1 y R2 de verdad (locales), no con
// simulacros: un trigger que D1 no respete o un batch que no sea atómico se
// ve aquí y no en producción. Cada archivo arranca con las bases vacías y las
// migraciones aplicadas (test/aplicar-migraciones.ts).

// El puente de WhatsApp (QR) es otro Worker con un contenedor: aquí se finge
// con un manejador que guarda el estado de cada línea en memoria. Habla el
// mismo contrato que os/puente-wa/src/worker.ts (`/api/l/<linea>/<qué>`).
const CLAVE_PUENTE = "clave-del-puente-de-pruebas-0123456789abcdef";
const lineas = new Map<string, { encendida: boolean; conexion: string; enviados: { para: string; texto: string }[] }>();
const QR_FALSO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
async function puenteFalso(req: Request): Promise<Response> {
  if (req.headers.get("authorization") !== `Bearer ${CLAVE_PUENTE}`) return Response.json({ error: "no autorizado" }, { status: 401 });
  const m = new URL(req.url).pathname.match(/^\/api\/l\/([^/]+)\/([a-z-]+)$/);
  if (!m) return Response.json({ error: "no existe" }, { status: 404 });
  const linea = decodeURIComponent(m[1]!);
  const que = m[2]!;
  const l = lineas.get(linea) ?? { encendida: false, conexion: "apagada", enviados: [] };
  lineas.set(linea, l);
  const estado = () => ({ linea, encendida: l.encendida, conexion: l.conexion, conectado: l.conexion === "conectada", vinculadoComo: l.conexion === "conectada" ? "50760000000:3@s.whatsapp.net" : null, ultimoError: null, latido: { ultimoEn: null, vencido: false, reiniciosForzados: 0, ultimaConexionVista: null }, credenciales: { vinculado: l.conexion === "conectada", credsActualizadaEn: null }, contenedor: { mensajesRecibidos: 3, respuestasDelTelefono: 0, propiosIgnorados: 2 }, entregas: { ok: 3, fallidas: 0, ultimaEn: null, ultimoEstadoDelOs: 200 } });
  switch (que) {
    case "estado": return Response.json(estado());
    case "qr": return Response.json({ qr: l.conexion === "esperando-qr" ? QR_FALSO : null, edadMs: 1000, estado: l.conexion });
    case "encender": l.encendida = true; if (l.conexion === "apagada") l.conexion = "esperando-qr"; return Response.json({ ok: true });
    case "apagar": l.encendida = false; l.conexion = "apagada"; return Response.json({ ok: true });
    case "reiniciar": return Response.json({ ok: true });
    case "desvincular": l.conexion = "esperando-qr"; return Response.json({ ok: true });
    case "enviar": {
      if (l.conexion !== "conectada") return Response.json({ error: "WhatsApp no está conectado" }, { status: 409 });
      const b = (await req.json()) as { para: string; texto: string };
      l.enviados.push(b);
      return Response.json({ ok: true, enviados: 1, id: `MSG${l.enviados.length}` });
    }
    // Solo para las pruebas: dar por escaneado el código.
    case "escanear": l.conexion = "conectada"; return Response.json({ ok: true });
    case "enviados": return Response.json({ enviados: l.enviados });
    default: return Response.json({ error: "no existe" }, { status: 404 });
  }
}

export default defineConfig(async () => {
  const migraciones = await readD1Migrations(path.join(import.meta.dirname, "migrations/empresa"));
  return {
    test: {
      setupFiles: ["./test/aplicar-migraciones.ts"],
      exclude: ["**/node_modules/**", "scripts/**", "puente-wa/**"],
    },
    plugins: [
      cloudflareTest({
        // Nada de la nube en las pruebas: la IA de Cloudflare no se llama.
        remoteBindings: false,
        wrangler: { configPath: "./wrangler.toml" },
        miniflare: {
          bindings: {
            MIGRACIONES: migraciones,
            ESTILOS: readFileSync(path.join(import.meta.dirname, "src/ui/estilos.css"), "utf8"),
            // Los mensajes se agrupan sin esperar de verdad.
            OS_SIN_ESPERA: "1",
            // SOLO para las pruebas. La de verdad la crea el despliegue con
            // `wrangler secret put` y no vive en ningún archivo.
            OS_MASTER_KEY: "clave-maestra-de-pruebas-no-es-la-de-verdad-0123456789",
            PUENTE_WA_CLAVE: CLAVE_PUENTE,
          },
          serviceBindings: { PUENTE_WA: puenteFalso },
        },
      }),
    ],
  };
});
