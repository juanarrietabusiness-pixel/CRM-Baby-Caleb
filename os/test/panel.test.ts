import { describe, expect, it } from "vitest";
import { dbDe, instalar, navegadorAgencia, persona } from "./ayuda";

describe("el panel, de punta a punta", () => {
  it("crea un cliente y un servicio desde los formularios, y los encuentra con Ctrl K", async () => {
    await instalar("agencia");
    const g = await persona("agencia", "gerencia", { con2fa: true });
    const nav = navegadorAgencia();
    await nav.entrar(g);

    const c = await nav.enviar("/contactos/nuevo", { tipo: "empresa", nombre: "Cliente Ejemplo S.A.", celular: "6555-0000", correo: "", es_cliente: "1", nombre_confirmado: "1", etiquetas: "iguala, vip" });
    expect(c.status).toBe(303);
    const ficha = await (await nav.ir(c.headers.get("location")!)).text();
    expect(ficha).toContain("Cliente Ejemplo S.A.");
    expect(ficha).toContain("Notas y actividades");

    const s = await nav.enviar("/articulos/nuevo", { tipo: "iguala", nombre: "Iguala mensual de contenido", precio: "450.00", impuesto: "itbms7", periodicidad: "mensual" });
    expect(s.status).toBe(303);

    const busca = await (await nav.ir("/buscar?q=Ejemplo")).text();
    expect(busca).toContain("Cliente Ejemplo S.A.");
    const busca2 = await (await nav.ir("/buscar?q=Iguala")).text();
    expect(busca2).toContain("Iguala mensual de contenido");

    const csv = await nav.ir("/contactos/descargar?f=clientes");
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(await csv.text()).toContain("Cliente Ejemplo S.A.");
  });

  it("un formulario con error vuelve con el error y lo escrito, sin perder nada", async () => {
    await instalar("agencia");
    const g = await persona("agencia", "gerencia", { con2fa: true });
    const nav = navegadorAgencia();
    await nav.entrar(g);
    const r = await nav.enviar("/contactos/nuevo", { nombre: "Pedro", celular: "12", es_cliente: "1", nombre_confirmado: "1" });
    expect(r.status).toBe(422);
    const t = await r.text();
    expect(t).toContain("celular");
    expect(t).toContain('value="Pedro"');
  });

  it("la nota del hilo queda con el nombre de quien la escribió", async () => {
    await instalar("agencia");
    const v = await persona("agencia", "vendedor");
    const nav = navegadorAgencia();
    await nav.entrar(v);
    const c = await nav.enviar("/contactos/nuevo", { nombre: "Cliente Hilo", nombre_confirmado: "1" });
    const ruta = c.headers.get("location")!;
    const id = ruta.split("/").pop()!;
    await nav.enviar("/notas", { entidad: "contacto", entidad_id: id, texto: "Llamar el lunes", tipo: "tarea", vence: "2027-01-04", volver: ruta });
    const f = await dbDe("agencia").prepare("SELECT quien, tipo FROM notas_actividades WHERE entidad_id = ?").bind(id).first<{ quien: string; tipo: string }>();
    expect(f).toEqual({ quien: v.usuario.nombre, tipo: "tarea" });
    expect(await (await nav.ir("/")).text()).toContain("Llamar el lunes");
  });

  it("las pantallas principales responden en el teléfono y en la computadora", async () => {
    await instalar("agencia");
    const a = await persona("agencia", "administrador", { con2fa: true });
    const nav = navegadorAgencia();
    await nav.entrar(a);
    for (const ruta of ["/", "/guia", "/contactos", "/contactos?vista=tablero", "/contactos/listas", "/contactos/nuevo", "/articulos", "/articulos/nuevo", "/ajustes", "/ajustes?app=ventas", "/ajustes/usuarios", "/ajustes/cuenta", "/ajustes/por-confirmar", "/ajustes/bitacora", "/ajustes/bitacora?vista=accesos", "/ajustes/respaldos", "/asistente", "/bot/ensenar", "/bot/ensenar?rubro=tienda", "/bot/ensenar/revisar", "/traer/clientes", "/traer/articulos", "/ajustes/numeracion", "/ventas", "/ventas?estado=abiertas", "/ventas/nueva", "/igualas", "/igualas/nueva", "/facturas", "/facturas?vista=por_cobrar", "/facturas?vista=borradores", "/facturas?vista=notas_credito", "/facturas/nueva", "/facturas/por-cobrar", "/cobros", "/gastos", "/gastos?estado=por_pagar", "/gastos/nuevo", "/ajustes?app=facturacion"]) {
      const r = await nav.ir(ruta);
      expect(r.status, ruta).toBe(200);
      const t = await r.text();
      expect(t, ruta).toContain('name="viewport"');
      expect(t, ruta).not.toMatch(/100vh|min-width:\s*\d+px/);
    }
  });
});

describe("ventas y facturación desde el panel", () => {
  it("iguala → facturar el mes → publicar → cobro, todo con formularios", async () => {
    await instalar("agencia");
    const g = await persona("agencia", "gerencia", { con2fa: true });
    const nav = navegadorAgencia();
    await nav.entrar(g);
    const db = dbDe("agencia");

    const c = await nav.enviar("/contactos/nuevo", { tipo: "empresa", nombre: "Cliente Iguala Panel", es_cliente: "1", nombre_confirmado: "1" });
    const cid = c.headers.get("location")!.split("/").pop()!;
    const s = await nav.enviar("/articulos/nuevo", { tipo: "iguala", nombre: "Iguala panel", precio: "100.00", impuesto: "itbms7", periodicidad: "mensual" });
    const aid = s.headers.get("location")!.split("/").pop()!;

    const i = await nav.enviar("/igualas/nueva", { contacto_id: cid, articulo_id: aid, inicio: "2027-03" });
    expect(i.status, await i.clone().text()).toBe(303);

    const fm = await nav.enviar("/igualas/facturar", { periodo: "2027-03" });
    expect(fm.headers.get("location")).toBe("/igualas/mes/2027-03");
    const mes = await (await nav.ir("/igualas/mes/2027-03")).text();
    expect(mes).toContain("Cliente Iguala Panel");
    const ids = [...mes.matchAll(/name="ids" value="([^"]+)"/g)].map((m) => m[1]!);
    expect(ids.length).toBeGreaterThan(0);

    const cuerpo = new URLSearchParams();
    for (const id of ids) cuerpo.append("ids", id);
    const pub = await nav.ir("/igualas/mes/2027-03/publicar", { method: "POST", body: cuerpo, headers: { "content-type": "application/x-www-form-urlencoded", origin: nav.base } });
    expect(pub.status).toBe(303);

    const f = await db.prepare("SELECT id, numero, total, estado FROM facturas WHERE contacto_id = ? AND periodo = '2027-03'").bind(cid).first<{ id: string; numero: string; total: number; estado: string }>();
    expect(f?.estado).toBe("publicada");
    expect(f?.numero).toMatch(/^FAC-\d{6}$/);
    expect(f?.total).toBe(10700);

    const imp = await (await nav.ir(`/facturas/${f!.id}/imprimir`)).text();
    expect(imp).toContain("COMPROBANTE");
    expect(imp).toContain(f!.numero);

    const cob = await nav.enviar(`/facturas/${f!.id}/cobro`, { monto: "107.00", metodo: "transferencia", referencia: "PANEL-1" });
    expect(cob.status).toBe(303);
    const pagada = await db.prepare("SELECT pagado FROM facturas WHERE id = ?").bind(f!.id).first<{ pagado: number }>();
    expect(pagada?.pagado).toBe(10700);
    expect(await (await nav.ir("/cobros?estado=validado")).text()).toContain("PANEL-1");
  });

  it("una factura suelta con dos líneas, y el vendedor no ve /archivos ni valida cobros", async () => {
    await instalar("agencia");
    const g = await persona("agencia", "gerencia", { con2fa: true });
    const nav = navegadorAgencia();
    await nav.entrar(g);
    const c = await nav.enviar("/contactos/nuevo", { nombre: "Cliente Suelto", es_cliente: "1", nombre_confirmado: "1" });
    const cid = c.headers.get("location")!.split("/").pop()!;
    const cuerpo = new URLSearchParams({ contacto_id: cid, dias_credito: "15" });
    for (const [d, q, p, im] of [["Diseño de logo", "1", "250.00", "itbms7"], ["Impresión", "2", "10.00", "exento"]]) {
      cuerpo.append("l_articulo", ""); cuerpo.append("l_descripcion", d!); cuerpo.append("l_cantidad", q!); cuerpo.append("l_precio", p!); cuerpo.append("l_descuento", ""); cuerpo.append("l_impuesto", im!);
    }
    const r = await nav.ir("/facturas/nueva", { method: "POST", body: cuerpo, headers: { "content-type": "application/x-www-form-urlencoded", origin: nav.base } });
    expect(r.status, await r.clone().text()).toBe(303);
    const fid = r.headers.get("location")!.split("/").pop()!;
    const f = await dbDe("agencia").prepare("SELECT total, itbms, estado FROM facturas WHERE id = ?").bind(fid).first<{ total: number; itbms: number; estado: string }>();
    expect(f).toEqual({ total: 25000 + 1750 + 2000, itbms: 1750, estado: "borrador" });
    expect((await nav.enviar(`/facturas/${fid}/publicar`, {})).status).toBe(303);

    const v = await persona("agencia", "vendedor");
    const nv = navegadorAgencia();
    await nv.entrar(v);
    const cob = await nv.enviar(`/facturas/${fid}/cobro`, { monto: "10.00", metodo: "efectivo" });
    expect(cob.status).toBe(303);
    const k = await dbDe("agencia").prepare("SELECT id, estado FROM cobros WHERE factura_id = ?").bind(fid).first<{ id: string; estado: string }>();
    expect(k?.estado).toBe("propuesto");
    await nv.enviar(`/cobros/${k!.id}/validar`, {});
    expect((await nv.ir(`/archivos/arc_x`)).status).not.toBe(200);
    expect((await dbDe("agencia").prepare("SELECT estado FROM cobros WHERE id = ?").bind(k!.id).first<{ estado: string }>())?.estado).toBe("propuesto");
  });
});
