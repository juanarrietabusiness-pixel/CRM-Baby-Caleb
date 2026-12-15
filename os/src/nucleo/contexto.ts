import type { Env } from "../env";
import type { EmpresaRegistrada } from "../plataforma/empresas.gen";
import type { Rol } from "./roles";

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
}

export const SISTEMA: Usuario = { id: "sistema", nombre: "Sistema", correo: "", rol: "administrador" };
