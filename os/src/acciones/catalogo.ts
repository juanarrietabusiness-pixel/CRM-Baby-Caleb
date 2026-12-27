import type { Accion } from "./registro";
import { accionesContactos } from "./contactos";
import { accionesArticulos } from "./articulos";
import { accionesEmpresa } from "./empresa";
import { accionesMarca } from "./marca";
import { accionesFacturacion, accionesCobros } from "./facturacion";
import { accionesFacturar } from "./facturar";
import { accionesDinero } from "./dinero";
import { accionesIgualas, accionesVentas } from "./ventas";
import { accionesGastos } from "./gastos";
import { accionesEjemplos } from "./ejemplos";
import { accionesAgencia } from "./agencia";
import { accionesEntradaSoporte } from "./entrada-soporte";
import { accionesSistema } from "./sistema";
import { accionesInicio } from "./inicio";
import { accionesAlquiler } from "./alquiler";
import { accionesPlataforma } from "./plataforma";
import { accionesArchivos } from "./archivos";
import { accionesDocumentos } from "./documentos";
import { accionesAvisosEquipo } from "./avisos-equipo";
import { accionesConversaciones, accionesOportunidades } from "./conversaciones";
import { accionesBot } from "./bot";
import { accionesPrimerDia } from "./primerdia";
import { accionesConocimiento } from "./conocimiento";
import { accionesConexiones } from "./conexiones";
import { accionesContabilidad } from "./contabilidad";
import { accionesFe } from "./fe";
import { accionesEstadisticas } from "./estadisticas";
import { accionesInventario } from "./inventario";
import { accionesCompras } from "./compras";
import { accionesEnvios } from "./envios";
import { accionesWeb } from "./web";
import { accionesNomina } from "./nomina";
import { accionesAgente } from "./agente";
import { accionesAyudante } from "./ayudante";
import { accionesMarketing } from "./marketing";
import { accionesSocios, accionesSoporte } from "./socios";
import { accionesBitacora, accionesConfirmar, accionesCuenta, accionesGuia, accionesLlaves, accionesNotas, accionesUsuarios } from "./administracion";

/**
 * TODAS las acciones del sistema. Cada una es a la vez lo que hace el panel y
 * una herramienta de MCP. Un módulo nuevo agrega aquí su lista — y con eso ya
 * existe en las dos puertas.
 */
export const CATALOGO: readonly Accion[] = [
  ...accionesInicio,
  ...accionesAyudante,
  ...accionesPlataforma,
  ...accionesAlquiler,
  ...accionesEmpresa,
  ...accionesMarca,
  ...accionesContactos,
  ...accionesArticulos,
  ...accionesVentas,
  ...accionesIgualas,
  ...accionesFacturacion,
  ...accionesCobros,
  ...accionesFacturar,
  ...accionesDinero,
  ...accionesGastos,
  ...accionesEjemplos,
  ...accionesAgencia,
  ...accionesEntradaSoporte,
  ...accionesSistema,
  ...accionesArchivos,
  ...accionesDocumentos,
  ...accionesAvisosEquipo,
  ...accionesConversaciones,
  ...accionesOportunidades,
  ...accionesBot,
  ...accionesPrimerDia,
  ...accionesConocimiento,
  ...accionesConexiones,
  ...accionesContabilidad,
  ...accionesFe,
  ...accionesEstadisticas,
  ...accionesInventario,
  ...accionesCompras,
  ...accionesEnvios,
  ...accionesWeb,
  ...accionesMarketing,
  ...accionesAgente,
  ...accionesNomina,
  ...accionesSocios,
  ...accionesSoporte,
  ...accionesNotas,
  ...accionesBitacora,
  ...accionesUsuarios,
  ...accionesLlaves,
  ...accionesCuenta,
  ...accionesConfirmar,
  ...accionesGuia,
] as unknown as readonly Accion[];
