import { esc, h, ico, raw, type Html } from "./html";
import { tablaLineas, totales } from "./documentos";
import type { Empresa } from "../nucleo/empresa";
import type { FacturaCompleta } from "../acciones/facturacion";
import type { VentaCompleta } from "../acciones/ventas";
import { ajustesFacturacion } from "../acciones/sistema";

/**
 * Los documentos para imprimir o mandar por chat. Una sola plantilla: lo que
 * ve la persona en el panel es lo mismo que recibe el cliente por el enlace.
 */

function cabeza(e: Empresa, conLogo: boolean, titulo: string, numero: string, fechas: Html): Html {
  return h`<header class="doc-cabeza">
    <div>${conLogo && e.logo_archivo ? h`<img src="/archivos/logo" alt="" class="doc-logo">` : ""}<h1>${e.nombre || "Su empresa"}</h1>
      <p>${e.ruc ? `RUC ${e.ruc}${e.dv ? ` DV ${e.dv}` : ""}` : ""}${e.direccion ? h`<br>${e.direccion}` : ""}${e.telefono ? h`<br>${e.telefono}` : ""}${e.correo ? h`<br>${e.correo}` : ""}</p></div>
    <div class="doc-num"><b>${titulo}</b><span class="mono">${numero}</span>${fechas}</div>
  </header>`;
}

const botones = (volver?: string, pdf?: string) =>
  h`<p class="no-imprimir acciones"><button class="btn btn-primario" onclick="window.print()">${ico("printer", 16)} Imprimir</button>${pdf ? h`<a class="btn" href="${pdf}" download>${ico("download", 16)} Descargar PDF</a>` : ""}${volver ? h`<a class="btn" href="${volver}">Volver</a>` : ""}</p>`;

/** `vista`: el dibujo mientras se escribe la factura (sin botones ni la nota del CUFE). */
export function docFactura(e: Empresa, f: FacturaCompleta, o: { conLogo: boolean; volver?: string; pdf?: string; vista?: boolean }): Html {
  const aj = ajustesFacturacion(e);
  const r = f.receptor ? (JSON.parse(f.receptor) as { nombre: string; ruc: string | null; dv: string | null; direccion: string | null; correo: string | null }) : null;
  const esNC = f.tipo === "nota_credito";
  return h`<article class="doc">
    ${cabeza(e, o.conLogo, esNC ? "NOTA DE CRÉDITO" : f.cufe && f.fe_estado !== "simulada" ? "FACTURA" : "COMPROBANTE", f.numero ?? "", h`<span>Fecha: ${f.fecha}</span>${!esNC ? h`<span>Vence: ${f.vence}</span>` : ""}`)}
    ${f.estado === "anulada" ? h`<p class="doc-sello">ANULADA — ${f.motivo ?? ""}</p>` : ""}
    <section class="doc-cliente"><b>${r?.nombre ?? f.contacto?.nombre ?? ""}</b>${r?.ruc ? h`<br>RUC ${r.ruc}${r.dv ? ` DV ${r.dv}` : ""}` : ""}${r?.direccion ? h`<br>${r.direccion}` : ""}${r?.correo ? h`<br>${r.correo}` : ""}</section>
    ${tablaLineas(f.lineas, e.moneda)}
    ${totales(f, !esNC && f.pagado ? [["Cobrado", f.pagado], ["Saldo", f.saldo, true]] : [], e.moneda)}
    ${f.nota ? h`<p class="doc-nota">${f.nota}</p>` : ""}
    ${aj.datos_pago && !esNC ? h`<section class="doc-pago"><b>Cómo pagar</b><br>${raw(esc(aj.datos_pago).replace(/\n/g, "<br>"))}</section>` : ""}
    ${f.cufe ? h`<p class="doc-fe">CUFE: <span class="mono">${f.cufe}</span>${f.fe_estado === "simulada" ? " — CUFE simulado, sin validez fiscal ante la DGI." : ""}</p>` : o.vista ? "" : h`<p class="doc-fe">Comprobante interno. No es factura electrónica: aún no tiene CUFE de la DGI.</p>`}
    ${aj.pie ? h`<footer class="doc-pie">${aj.pie}</footer>` : ""}
    ${o.vista ? "" : botones(o.volver, o.pdf)}
  </article>`;
}

export function docCotizacion(e: Empresa, v: VentaCompleta, o: { conLogo: boolean; volver?: string; pdf?: string; vista?: boolean }): Html {
  const aj = ajustesFacturacion(e);
  const esCot = v.estado === "cotizacion" || v.estado === "enviada";
  return h`<article class="doc">
    ${cabeza(e, o.conLogo, esCot ? "COTIZACIÓN" : e.modo === "servicios" ? "ORDEN DE SERVICIO" : "PEDIDO", v.numero, h`<span>Fecha: ${v.fecha}</span>${v.valida_hasta && esCot ? h`<span>Válida hasta: ${v.valida_hasta}</span>` : ""}`)}
    ${v.estado === "cancelada" ? h`<p class="doc-sello">CANCELADA</p>` : ""}
    <section class="doc-cliente"><b>${v.contacto?.nombre ?? ""}</b></section>
    ${tablaLineas(v.lineas, e.moneda)}
    ${totales(v, [], e.moneda)}
    ${v.nota ? h`<p class="doc-nota">${v.nota}</p>` : ""}
    ${aj.datos_pago ? h`<section class="doc-pago"><b>Cómo pagar</b><br>${raw(esc(aj.datos_pago).replace(/\n/g, "<br>"))}</section>` : ""}
    ${aj.pie ? h`<footer class="doc-pie">${aj.pie}</footer>` : ""}
    ${o.vista ? "" : botones(o.volver, o.pdf)}
  </article>`;
}
