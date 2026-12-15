import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Las mismas migraciones que `wrangler d1 migrations apply`, en cada base.
const e = env as unknown as Record<string, unknown> & { MIGRACIONES: Parameters<typeof applyD1Migrations>[1] };
await applyD1Migrations(e.DB_AGENCIA as D1Database, e.MIGRACIONES);
await applyD1Migrations(e.DB_PRUEBA as D1Database, e.MIGRACIONES);
