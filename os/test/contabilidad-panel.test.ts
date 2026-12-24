import { describe, expect, it } from "vitest";
import { dbDe, instalar, navegadorAgencia, persona, type Navegador } from "./ayuda";

/** POST con campos repetidos (las líneas de un asiento). */
function enviarPares(nav: Navegador, ruta: string, pares: [string, string][]) {
  return nav.ir(ruta, { method: "POST", body: new URLSearchParams(pares), headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://agencia.juancitoads.com" } });
}

describe("contabilidad desde el panel", () => {
  it("asiento manual, extracto pegado, conciliación y todas las pantallas en el teléfono", async () => {
    await instalar("agencia");
    const g = await persona("agencia", "gerencia", { con2fa: true });
    const nav = navegadorAgencia();
    await nav.entrar(g);
    const db = dbDe("agencia");

    // Un asiento que no cuadra vuelve con el error y lo escrito.
    const malo = await enviarPares(nav, "/contabilidad/asientos", [
      ["fecha", "2027-03-01"], ["concepto", "Aporte de capital"],
      ["cuenta", "1102"], ["debe", "1000"], ["haber", ""], ["detalle", ""],
      ["cuenta", "3101"], ["debe", ""], ["haber", "900"], ["detalle", ""],
    ]);
    expect(malo.status).toBe(422);
    const tmalo = await malo.text();
    expect(tmalo).toContain("No cuadra");
    expect(tmalo).toContain('value="1000"');

    const bueno = await enviarPares(nav, "/contabilidad/asientos", [
      ["fecha", "2027-03-01"], ["concepto", "Aporte de capital"],
      ["cuenta", "1102"], ["debe", "1000"], ["haber", ""], ["detalle", ""],
      ["cuenta", "3101"], ["debe", ""], ["haber", "1000"], ["detalle", ""],
      ["cuenta", ""], ["debe", ""], ["haber", ""], ["detalle", ""],
    ]);
    expect(bueno.status).toBe(303);
    const rutaAsiento = bueno.headers.get("location")!;
    expect(rutaAsiento).toMatch(/^\/contabilidad\/asientos\/as_/);
    expect(await (await nav.ir(rutaAsiento)).text()).toContain("Aporte de capital");

    // El extracto pegado en el formulario: el aporte se concilia solo, la comisión queda pendiente.
    const csv = "Fecha,Descripción,Referencia,Monto\n01/03/2027,Depósito aporte,DEP-1,1000.00\n05/03/2027,Comisión ACH,,-2.50\n";
    const imp = await nav.enviar("/contabilidad/banco/importar", { csv });
    expect(imp.status).toBe(303);
    expect(imp.headers.get("location")).toBe("/contabilidad/banco?mes=2027-03");
    const banco = await (await nav.ir("/contabilidad/banco?mes=2027-03")).text();
    expect(banco).toContain("Comisión ACH");
    expect(banco).toContain("Identificado");
    expect(banco).toContain("Pendiente");

    const pendiente = await db.prepare("SELECT id FROM banco_movimientos WHERE estado = 'pendiente'").first<{ id: string }>();
    const ficha = await (await nav.ir(`/contabilidad/banco/${pendiente!.id}`)).text();
    expect(ficha).toContain("Es un gasto que no estaba registrado");
    const gasto = await nav.enviar(`/contabilidad/banco/${pendiente!.id}/gasto`, { categoria: "bancarios", descripcion: "Comisión ACH" });
    expect(gasto.status).toBe(303);
    expect((await db.prepare("SELECT estado FROM banco_movimientos WHERE id = ?").bind(pendiente!.id).first<{ estado: string }>())!.estado).toBe("conciliado");

    const cuadre = await (await nav.ir("/contabilidad/cuadre?mes=2027-03&saldo=997.50")).text();
    expect(cuadre).toContain("Cuadra");

    // ?id= del enlace de un asiento de banco lleva a la ficha del movimiento.
    const r = await nav.ir(`/contabilidad/banco?id=${pendiente!.id}`);
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe(`/contabilidad/banco/${pendiente!.id}`);

    for (const ruta of [
      "/contabilidad", "/contabilidad?mes=2027-03", "/contabilidad/banco", "/contabilidad/banco?mes=2027-03&estado=pendiente", `/contabilidad/banco/${pendiente!.id}`,
      "/contabilidad/cuadre", "/contabilidad/impuestos", "/contabilidad/impuestos?anio=2027", "/contabilidad/asientos", "/contabilidad/asientos?origen=manual",
      "/contabilidad/asientos/nuevo", rutaAsiento, "/contabilidad/cuentas", "/contabilidad/cuentas/1102?desde=2027-03-01&hasta=2027-03-31",
      "/estadisticas", "/estadisticas?anio=2027", "/ajustes/factura-electronica",
    ]) {
      const p = await nav.ir(ruta);
      expect(p.status, ruta).toBe(200);
      const t = await p.text();
      expect(t, ruta).toContain('name="viewport"');
      expect(t, ruta).not.toMatch(/100vh|min-width:\s*\d+px/);
    }
    expect(await (await nav.ir("/contabilidad/cuentas/1102?desde=2027-03-01&hasta=2027-03-31")).text()).toContain("$997.50");
  });

  it("cada rol ve lo suyo: la vendedora no ve los libros, Caja trabaja el banco", async () => {
    await instalar("agencia");
    const v = await persona("agencia", "vendedor");
    const nv = navegadorAgencia();
    await nv.entrar(v);
    for (const ruta of ["/contabilidad", "/contabilidad/banco", "/contabilidad/impuestos", "/estadisticas", "/ajustes/factura-electronica"]) {
      expect((await nv.ir(ruta)).status, ruta).toBe(403);
    }
    expect((await nv.enviar("/contabilidad/banco/importar", { csv: "Fecha,Monto\n2027-03-01,5.00\n" })).status).toBe(403);

    const k = await persona("agencia", "caja", { con2fa: true });
    const nk = navegadorAgencia();
    await nk.entrar(k);
    expect((await nk.ir("/contabilidad/banco")).status).toBe(200);
    expect((await nk.ir("/contabilidad/cuadre")).status).toBe(200);
    expect((await nk.ir("/contabilidad")).status).toBe(403);
    expect((await nk.ir("/contabilidad/asientos/nuevo")).status).toBe(403);
  });

  it("factura electrónica: las credenciales se guardan cifradas y nunca se vuelven a mostrar", async () => {
    await instalar("agencia");
    const a = await persona("agencia", "administrador", { con2fa: true });
    const nav = navegadorAgencia();
    await nav.entrar(a);
    const r = await nav.enviar("/ajustes/factura-electronica", { proveedor: "facturafacil", ambiente: "pruebas", automatico: "1", usuario: "usuario-pac", clave: "clave-secreta-pac", token: "" });
    expect(r.status).toBe(303);
    const t = await (await nav.ir("/ajustes/factura-electronica")).text();
    expect(t).toContain("guardadas");
    expect(t).not.toContain("clave-secreta-pac");
    expect(t).not.toContain("usuario-pac");
    const fila = await dbDe("agencia").prepare("SELECT ajustes FROM empresa WHERE id = 1").first<{ ajustes: string }>();
    expect(fila!.ajustes).not.toContain("clave-secreta-pac");
    // Guardar sin escribir credenciales conserva las que estaban.
    await nav.enviar("/ajustes/factura-electronica", { proveedor: "simulado", ambiente: "pruebas", automatico: "1" });
    expect(await (await nav.ir("/ajustes/factura-electronica")).text()).toContain("guardadas");
  });
});
