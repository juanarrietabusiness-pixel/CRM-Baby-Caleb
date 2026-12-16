/**
 * Factura electrónica de Panamá por medio de un PAC (proveedor autorizado de
 * certificación). El sistema habla con un conector intercambiable: hoy
 * «simulado»; Factura Fácil y The Factory HKA se enchufan aquí cuando la
 * empresa tenga su contrato, su documentación y sus credenciales.
 *
 * Regla que no se rompe: sin CUFE devuelto por el PAC, el documento es un
 * COMPROBANTE. El CUFE simulado se marca como tal y no tiene validez fiscal.
 */
import { sha256 } from "../seguridad/cripto";

export const PROVEEDORES_FE = ["ninguno", "simulado", "facturafacil", "thefactory"] as const;
export type ProveedorFe = (typeof PROVEEDORES_FE)[number];
export const NOMBRE_PROVEEDOR_FE: Record<ProveedorFe, string> = {
  ninguno: "Sin factura electrónica (comprobantes)",
  simulado: "Simulado (pruebas, sin validez fiscal)",
  facturafacil: "Factura Fácil",
  thefactory: "The Factory HKA",
};

export interface AjustesFe {
  proveedor: ProveedorFe;
  ambiente: "pruebas" | "produccion";
  /** Enviar al PAC al publicar, sin que nadie apriete un botón. */
  automatico: boolean;
  /** Credenciales cifradas (JSON) con la llave maestra. Nunca salen del servidor. */
  credenciales?: string | null;
}

export function ajustesFe(a: Record<string, unknown> | undefined): AjustesFe {
  const p = PROVEEDORES_FE.includes(a?.proveedor as ProveedorFe) ? (a!.proveedor as ProveedorFe) : "ninguno";
  return {
    proveedor: p,
    ambiente: a?.ambiente === "produccion" ? "produccion" : "pruebas",
    automatico: a?.automatico !== false,
    credenciales: typeof a?.credenciales === "string" ? a.credenciales : null,
  };
}

export interface DocumentoFe {
  id: string;
  tipo: "factura" | "nota_credito";
  numero: string;
  fecha: string;
  total: number;
  itbms: number;
  emisor: { ruc: string; dv: string; nombre: string };
  receptor: { nombre: string; ruc: string | null; dv: string | null };
  /** El CUFE de la factura que corrige una nota de crédito. */
  referencia_cufe?: string | null;
}

export type RespuestaFe =
  | { ok: true; estado: "autorizada" | "simulada"; cufe: string; protocolo: string; detalle: Record<string, unknown> }
  | { ok: false; estado: "rechazada" | "sin_enviar"; mensaje: string };

export interface Pac {
  nombre: string;
  emitir(doc: DocumentoFe): Promise<RespuestaFe>;
  anular(doc: DocumentoFe & { cufe: string }, motivo: string): Promise<{ ok: boolean; mensaje: string }>;
}

const pac_simulado = (ambiente: string): Pac => ({
  nombre: "simulado",
  async emitir(doc) {
    if (!doc.emisor.ruc) return { ok: false, estado: "rechazada", mensaje: "Falta el RUC de la empresa (Ajustes › General)." };
    if (doc.total <= 0) return { ok: false, estado: "rechazada", mensaje: "El documento está en cero." };
    const h = (await sha256(`${doc.emisor.ruc}|${doc.tipo}|${doc.numero}|${doc.fecha}|${doc.total}`)).toUpperCase();
    // Lleva «SIM» delante para que nunca se confunda con un CUFE real de la DGI.
    const cufe = `SIM-FE${doc.tipo === "factura" ? "01" : "04"}-${h.slice(0, 40)}`;
    return {
      ok: true,
      estado: "simulada",
      cufe,
      protocolo: `SIM${h.slice(40, 52)}`,
      detalle: { proveedor: "simulado", ambiente, emitida: new Date().toISOString(), aviso: "Simulada: no tiene validez ante la DGI." },
    };
  },
  async anular() {
    return { ok: true, mensaje: "Anulación simulada registrada." };
  },
});

/** Los conectores reales esperan contrato, documentación y credenciales de la empresa. */
const pac_pendiente = (nombre: string, tieneCredenciales: boolean): Pac => ({
  nombre,
  async emitir() {
    return {
      ok: false,
      estado: "sin_enviar",
      mensaje: tieneCredenciales
        ? `La conexión con ${nombre} se activa cuando el PAC entregue la documentación de su API. Mientras tanto el documento sigue como comprobante.`
        : `Faltan las credenciales de ${nombre} (Ajustes › Factura electrónica). Mientras tanto el documento sigue como comprobante.`,
    };
  },
  async anular() {
    return { ok: false, mensaje: `La anulación ante ${nombre} se hace cuando la conexión esté activa.` };
  },
});

export function pacDe(a: AjustesFe): Pac | null {
  switch (a.proveedor) {
    case "simulado":
      return pac_simulado(a.ambiente);
    case "facturafacil":
      return pac_pendiente("Factura Fácil", !!a.credenciales);
    case "thefactory":
      return pac_pendiente("The Factory HKA", !!a.credenciales);
    default:
      return null;
  }
}
