import type { Env } from "../env";
import type { EmpresaRegistrada } from "../plataforma/empresas.gen";
import type { Rol } from "./roles";
import type { Empresa } from "./empresa";

export type Canal = "panel" | "mcp" | "agente" | "sistema" | "api" | "telegram";

export interface Usuario {
  id: string;
  nombre: string;
  correo: string;
  rol: Rol;
}

/** Todo lo que una acción necesita saber de la petición que la pidió. */
export interface Ctx {
  env: Env;
  empresa: EmpresaRegistrada;
  db: D1Database;
  r2: R2Bucket;
  usuario: Usuario;
  canal: Canal;
  ahora: number;
  /** El origen público (https://…) por donde entró la petición: para armar enlaces. */
  origen?: string;
  /**
   * Lo que se termina DESPUÉS de contestar (contabilidad, avisos): `waitUntil`
   * de Cloudflare. Sin esto (pruebas, tareas de la noche) se espera ahí mismo.
   */
  despues?: (p: Promise<unknown>) => void;
  /** Mensajes de un canal en vivo: se espera un momento por si el cliente sigue escribiendo. */
  agrupar?: boolean;
  /** La página se trae por si acaso (el ratón pasó por encima): nada se marca como visto. */
  mirando?: boolean;
  /** La empresa ya leída en esta petición. Se olvida con cada cambio. */
  leida?: Empresa | undefined;
}

export const SISTEMA: Usuario = { id: "sistema", nombre: "Sistema", correo: "", rol: "administrador" };
