import type { Accion } from "./registro";
import { accionesContactos } from "./contactos";
import { accionesArticulos } from "./articulos";
import { accionesEmpresa } from "./empresa";
import { accionesBitacora, accionesConfirmar, accionesCuenta, accionesGuia, accionesLlaves, accionesNotas, accionesUsuarios } from "./administracion";

/**
 * TODAS las acciones del sistema. Cada una es a la vez lo que hace el panel y
 * una herramienta de MCP. Un módulo nuevo agrega aquí su lista — y con eso ya
 * existe en las dos puertas.
 */
export const CATALOGO: readonly Accion[] = [
  ...accionesEmpresa,
  ...accionesContactos,
  ...accionesArticulos,
  ...accionesNotas,
  ...accionesBitacora,
  ...accionesUsuarios,
  ...accionesLlaves,
  ...accionesCuenta,
  ...accionesConfirmar,
  ...accionesGuia,
] as unknown as readonly Accion[];
