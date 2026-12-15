import { describe, expect, it } from "vitest";
import { ctxDe, dbDe, hacer, mcp, persona, type Persona } from "./ayuda";
import type { Resultado } from "../src/acciones/ejecutar";

const AG = "https://agencia.juancitoads.com";

function datos<T = Record<string, unknown>>(r: Resultado): T {
  if (!r.ok) throw new Error(`falló: ${r.mensaje}`);
  if ("porConfirmar" in r) throw new Error(`quedó por confirmar: ${r.porConfirmar.resumen}`);
  return r.datos as T;
}

const num = (n: string | null) => Number(String(n).replace(/\D/g, ""));

async function equipo() {
  const gerencia = await persona("agencia", "gerencia");
  const caja = await persona("agencia", "caja");
  const vendedor = await persona("agencia", "vendedor");
  const agente = await persona("agencia", "agente");
  const admin = await persona("agencia", "administrador");
  const r = await hacer(ctxDe("agencia", admin.usuario), "llaves.crear", { nombre: "Agente", usuario_id: agente.usuario.id });
  const llave = datos<{ llave: string }>(r).llave;
  return { gerencia, caja, vendedor, agente, admin, llave };
}

const llamar = async (llave: string, name: string, args: unknown) => {
  const r = await mcp(AG, llave, "tools/call", { name, arguments: args });
  const texto = r.cuerpo?.result?.content?.[0]?.text ?? "";
  return { error: !!r.cuerpo?.result?.isError, texto, json: (() => { try { return JSON.parse(texto); } catch { return null; } })() };
};

async function cliente(p: Persona, nombre: string) {
  return datos<{ id: string }>(await hacer(ctxDe("agencia", p.usuario), "contactos.crear", { nombre, es_cliente: true, nombre_confirmado: true })).id;
}

describe("Fase 1 · Listo cuando: la agencia emite las igualas de enero de sus 5 clientes y registra sus pagos", () => {
  it("de punta a punta, con el agente proponiendo y las personas decidiendo", async () => {
    const t = await equipo();
    const g = ctxDe("agencia", t.gerencia.usuario);
    // Montos de PRUEBA: los reales los carga la agencia; ninguna cifra a ojo en producción.
    const servicio = datos<{ id: string }>(await hacer(g, "articulos.crear", { nombre: "Iguala de gestión de redes", tipo: "iguala", precio: 400, periodicidad: "mensual" })).id;
    const clientes = ["D'CASA", "Baby Caleb", "Feria del Lente", "Rofer", "57DMC"];
    const precios = [500, 450, 400, 350, 300];
    const ids: string[] = [];
    for (const [i, nombre] of clientes.entries()) {
      const cid = await cliente(t.gerencia, `${nombre} ${Date.now()}`);
      ids.push(cid);
      datos(await hacer(g, "igualas.crear", { contacto_id: cid, articulo_id: servicio, precio: precios[i], inicio: "2027-01" }));
    }

    // 1. El agente arma los borradores de enero (no es sensible: son borradores).
    const mes = await llamar(t.llave, "igualas_facturar_mes", { periodo: "2027-01" });
    expect(mes.error).toBe(false);
    const mias = (mes.json.creadas as { factura_id: string; cliente: string; total: number }[]).filter((c) => clientes.some((n) => c.cliente.startsWith(n)) && ids.length);
    const nuestras = [] as string[];
    for (const cid of ids) {
      const f = await dbDe("agencia").prepare("SELECT id, total, estado, numero FROM facturas WHERE contacto_id = ? AND periodo = '2027-01'").bind(cid).first<{ id: string; total: number; estado: string; numero: string | null }>();
      expect(f?.estado).toBe("borrador");
      expect(f?.numero).toBeNull();
      nuestras.push(f!.id);
    }
    expect(mias.length).toBeGreaterThanOrEqual(5);
    // ITBMS 7 %: 500 → 535.00
    const primera = await dbDe("agencia").prepare("SELECT total, itbms FROM facturas WHERE id = ?").bind(nuestras[0]).first<{ total: number; itbms: number }>();
    expect(primera).toEqual({ total: 53500, itbms: 3500 });

    // Nunca dos veces el mismo mes.
    const otra = await llamar(t.llave, "igualas_facturar_mes", { periodo: "2027-01" });
    for (const cid of ids) {
      const n = await dbDe("agencia").prepare("SELECT COUNT(*) AS n FROM facturas WHERE contacto_id = ? AND periodo = '2027-01'").bind(cid).first<{ n: number }>();
      expect(n?.n).toBe(1);
    }
    expect((otra.json.omitidas as unknown[]).length).toBeGreaterThanOrEqual(5);

    // 2. Publicar es sensible: el agente lo pide, queda por confirmar.
    const pub = await llamar(t.llave, "facturas_publicar_lote", { ids: nuestras });
    expect(pub.error).toBe(true);
    expect(pub.texto).toMatch(/POR CONFIRMAR/);
    const sigue = await dbDe("agencia").prepare("SELECT estado FROM facturas WHERE id = ?").bind(nuestras[0]).first<{ estado: string }>();
    expect(sigue?.estado).toBe("borrador");
    const pend = await dbDe("agencia").prepare("SELECT id FROM acciones_por_confirmar WHERE accion = 'facturas.publicar_lote' AND estado = 'pendiente' ORDER BY creada_en DESC LIMIT 1").first<{ id: string }>();
    // El agente no puede aprobarse a sí mismo.
    const auto = await llamar(t.llave, "por_confirmar_decidir", { id: pend!.id, aprobar: true });
    expect(auto.error).toBe(true);
    // Gerencia lo aprueba en el panel: números seguidos, sin huecos.
    const ok = datos<{ resultado: { publicadas: { numero: string }[]; fallidas: unknown[] } }>(await hacer(g, "por_confirmar.decidir", { id: pend!.id, aprobar: true }));
    expect(ok.resultado.fallidas).toEqual([]);
    const numeros = ok.resultado.publicadas.map((p) => num(p.numero));
    for (let i = 1; i < numeros.length; i++) expect(numeros[i]).toBe(numeros[i - 1]! + 1);
    expect(ok.resultado.publicadas[0]!.numero).toMatch(/^FAC-\d{6}$/);

    // 3. Pagos. El agente (o el bot) solo PROPONE; le llega a Caja.
    const prop = await llamar(t.llave, "cobros_registrar", { factura_id: nuestras[0], monto: "535.00", metodo: "transferencia", referencia: `TR-${Date.now()}` });
    expect(prop.error).toBe(false);
    expect(prop.json.estado).toBe("propuesto");
    expect(prop.json.numero).toBeNull();
    const aviso = await dbDe("agencia").prepare("SELECT para_roles, atendido FROM avisos WHERE entidad = 'cobro' AND entidad_id = ?").bind(prop.json.id).first<{ para_roles: string; atendido: number }>();
    expect(aviso?.para_roles).toContain("caja");
    // Ni el agente ni MCP validan un cobro.
    const sinPermiso = await llamar(t.llave, "cobros_validar", { id: prop.json.id });
    expect(sinPermiso.error).toBe(true);
    // Un vendedor tampoco, ni desde el panel.
    const vend = await hacer(ctxDe("agencia", t.vendedor.usuario), "cobros.validar", { id: prop.json.id });
    expect(vend.ok).toBe(false);
    // Caja valida: recibe su recibo y la factura queda pagada.
    const cj = ctxDe("agencia", t.caja.usuario);
    const val = datos<{ estado: string; numero: string }>(await hacer(cj, "cobros.validar", { id: prop.json.id }));
    expect(val.estado).toBe("validado");
    expect(val.numero).toMatch(/^REC-\d{6}$/);
    const pagada = datos<{ saldo: number; estado_pago: string }>(await hacer(cj, "facturas.ver", { id: nuestras[0] }));
    expect(pagada).toMatchObject({ saldo: 0, estado_pago: "pagada" });
    const atendido = await dbDe("agencia").prepare("SELECT atendido FROM avisos WHERE entidad = 'cobro' AND entidad_id = ?").bind(prop.json.id).first<{ atendido: number }>();
    expect(atendido?.atendido).toBe(1);

    // Caja registra en el panel los otros cuatro: quedan validados de una vez.
    for (const [i, fid] of nuestras.slice(1).entries()) {
      const total = Math.round(precios[i + 1]! * 107);
      const k = datos<{ estado: string }>(await hacer(cj, "cobros.registrar", { factura_id: fid, monto: (total / 100).toFixed(2), metodo: "yappy", referencia: `YP-${Date.now()}-${i}` }));
      expect(k.estado).toBe("validado");
    }
    const resumen = datos<{ clientes: { contacto_id: string }[] }>(await hacer(g, "facturas.por_cobrar", {}));
    for (const cid of ids) expect(resumen.clientes.find((c) => c.contacto_id === cid)).toBeUndefined();
  });
});

describe("las siete reglas de facturas y pagos", () => {
  async function facturaPublicada(t: Awaited<ReturnType<typeof equipo>>, precio = 100) {
    const g = ctxDe("agencia", t.gerencia.usuario);
    const cid = await cliente(t.gerencia, `Cliente ${Date.now()}${Math.random()}`);
    const b = datos<{ id: string }>(await hacer(g, "facturas.crear_borrador", { contacto_id: cid, lineas: [{ descripcion: "Diseño de logo", precio, cantidad: 1 }] }));
    const f = datos<{ id: string; numero: string; total: number }>(await hacer(g, "facturas.publicar", { id: b.id }));
    return { g, cid, f };
  }

  it("1 · el borrador se edita; publicada queda congelada (también en la base) y se corrige con nota de crédito", async () => {
    const t = await equipo();
    const g = ctxDe("agencia", t.gerencia.usuario);
    const cid = await cliente(t.gerencia, `Congelada ${Date.now()}`);
    const b = datos<{ id: string; total: number }>(await hacer(g, "facturas.crear_borrador", { contacto_id: cid, lineas: [{ descripcion: "Sesión de fotos", precio: "200", cantidad: "1.5", descuento: 10 }] }));
    // 1.5 × 200 = 300; −10 % = 270; +7 % = 288.90
    expect(b.total).toBe(28890);
    const c = datos<{ total: number }>(await hacer(g, "facturas.actualizar_borrador", { id: b.id, lineas: [{ descripcion: "Sesión de fotos", precio: 100 }] }));
    expect(c.total).toBe(10700);
    datos(await hacer(g, "facturas.publicar", { id: b.id }));
    const otra = await hacer(g, "facturas.actualizar_borrador", { id: b.id, nota: "cambio" });
    expect(otra.ok).toBe(false);
    const db = dbDe("agencia");
    await expect(db.prepare("UPDATE facturas SET total = 1 WHERE id = ?").bind(b.id).run()).rejects.toThrow(/nota de crédito/);
    await expect(db.prepare("UPDATE lineas SET precio = 1 WHERE documento_id = ?").bind(b.id).run()).rejects.toThrow(/nota de crédito/);
    await expect(db.prepare("UPDATE facturas SET estado = 'borrador' WHERE id = ?").bind(b.id).run()).rejects.toThrow();
    // Nota de crédito parcial: baja el saldo; no puede pasar de lo que queda.
    const nc = datos<{ numero: string; total: number; tipo: string }>(await hacer(g, "facturas.nota_credito", { factura_id: b.id, motivo: "Descuento acordado", lineas: [{ descripcion: "Descuento", precio: 40 }] }));
    expect(nc.numero).toMatch(/^NC-\d{6}$/);
    expect(nc.total).toBe(4280);
    const f = datos<{ saldo: number; acreditado: number }>(await hacer(g, "facturas.ver", { id: b.id }));
    expect(f).toMatchObject({ acreditado: 4280, saldo: 10700 - 4280 });
    const demas = await hacer(g, "facturas.nota_credito", { factura_id: b.id, motivo: "Demasiado", lineas: [{ descripcion: "x", precio: 100 }] });
    expect(demas.ok).toBe(false);
  });

  it("2 · numeración sin huecos aunque se publique a la vez y aunque algo falle", async () => {
    const t = await equipo();
    const g = ctxDe("agencia", t.gerencia.usuario);
    const cid = await cliente(t.gerencia, `Sin huecos ${Date.now()}`);
    const borradores: string[] = [];
    for (let i = 0; i < 6; i++) borradores.push(datos<{ id: string }>(await hacer(g, "facturas.crear_borrador", { contacto_id: cid, lineas: [{ descripcion: `Servicio ${i}`, precio: 10 + i }] })).id);
    // Una en cero no se publica, y no gasta número.
    const cero = datos<{ id: string }>(await hacer(g, "facturas.crear_borrador", { contacto_id: cid, lineas: [{ descripcion: "Cortesía", precio: 0 }] })).id;
    const rs = await Promise.all([...borradores.map((id) => hacer(g, "facturas.publicar", { id })), hacer(g, "facturas.publicar", { id: cero }), hacer(g, "facturas.publicar", { id: borradores[0] })]);
    expect(rs.filter((r) => !r.ok).length).toBe(2); // la de cero y la repetida
    const nums = (await dbDe("agencia").prepare(`SELECT numero FROM facturas WHERE id IN (${borradores.map(() => "?").join(",")})`).bind(...borradores).all<{ numero: string }>()).results.map((r) => num(r.numero)).sort((a, b) => a - b);
    expect(new Set(nums).size).toBe(6);
    for (let i = 1; i < nums.length; i++) expect(nums[i]).toBe(nums[i - 1]! + 1);
    const sig = await dbDe("agencia").prepare("SELECT siguiente FROM secuencias WHERE serie = 'factura'").first<{ siguiente: number }>();
    const max = await dbDe("agencia").prepare("SELECT MAX(CAST(substr(numero, 5) AS INTEGER)) AS m FROM facturas WHERE tipo = 'factura' AND numero IS NOT NULL").first<{ m: number }>();
    expect(sig!.siguiente).toBe(max!.m + 1);
  });

  it("3 · nada se borra: se anula con motivo; lo cobrado no se anula", async () => {
    const t = await equipo();
    const { g, f } = await facturaPublicada(t);
    const db = dbDe("agencia");
    await expect(db.prepare("DELETE FROM facturas WHERE id = ?").bind(f.id).run()).rejects.toThrow(/no se borran/);
    const sinMotivo = await hacer(g, "facturas.anular", { id: f.id, motivo: "x" });
    expect(sinMotivo.ok).toBe(false);
    const an = datos<{ estado: string; numero: string }>(await hacer(g, "facturas.anular", { id: f.id, motivo: "Se facturó al cliente equivocado" }));
    expect(an).toMatchObject({ estado: "anulada", numero: f.numero });
    // Con un cobro validado ya no se anula.
    const otra = await facturaPublicada(t);
    datos(await hacer(ctxDe("agencia", t.caja.usuario), "cobros.registrar", { factura_id: otra.f.id, monto: 50, metodo: "efectivo" }));
    const r = await hacer(g, "facturas.anular", { id: otra.f.id, motivo: "Quiero anularla igual" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.mensaje).toMatch(/nota de crédito/);
    const k = await db.prepare("SELECT id FROM cobros WHERE factura_id = ?").bind(otra.f.id).first<{ id: string }>();
    await expect(db.prepare("DELETE FROM cobros WHERE id = ?").bind(k!.id).run()).rejects.toThrow(/no se borran/);
  });

  it("4 · cierre de mes: no cierra con pendientes; cerrado, ya nada cambia con esas fechas", async () => {
    const admin = await persona("prueba", "administrador");
    const caja = await persona("prueba", "caja");
    const a = ctxDe("prueba", admin.usuario);
    const cid = datos<{ id: string }>(await hacer(a, "contactos.crear", { nombre: `Cierre ${Date.now()}`, es_cliente: true, nombre_confirmado: true })).id;
    const borr = datos<{ id: string }>(await hacer(a, "facturas.crear_borrador", { contacto_id: cid, fecha: "2026-01-10", lineas: [{ descripcion: "Enero", precio: 100 }] }));
    const no = await hacer(a, "periodo.cerrar", { hasta: "2026-01-31" });
    expect(no.ok).toBe(false);
    if (!no.ok) expect(no.mensaje).toMatch(/borrador/);
    const pub = datos<{ id: string }>(await hacer(a, "facturas.publicar", { id: borr.id }));
    datos(await hacer(a, "periodo.cerrar", { hasta: "2026-01-31" }));
    // Ni se anula, ni se crea, ni se registra un gasto con esa fecha.
    expect((await hacer(a, "facturas.anular", { id: pub.id, motivo: "Ya está cerrado el mes" })).ok).toBe(false);
    expect((await hacer(a, "facturas.crear_borrador", { contacto_id: cid, fecha: "2026-01-20", lineas: [{ descripcion: "x", precio: 1 }] })).ok).toBe(false);
    expect((await hacer(a, "gastos.registrar", { fecha: "2026-01-15", categoria: "otros", descripcion: "Taxi", subtotal: 5, metodo: "efectivo" })).ok).toBe(false);
    await expect(dbDe("prueba").prepare("UPDATE facturas SET estado = 'anulada' WHERE id = ?").bind(pub.id).run()).rejects.toThrow(/periodo cerrado/);
    // Pero el cobro de hoy de una factura de enero sí entra.
    datos(await hacer(ctxDe("prueba", caja.usuario), "cobros.registrar", { factura_id: pub.id, monto: 107, metodo: "efectivo" }));
    // Reabrir: solo Administración y con motivo.
    const ger = await persona("prueba", "gerencia");
    expect((await hacer(ctxDe("prueba", ger.usuario), "periodo.cerrar", { hasta: "2025-12-31", motivo: "corregir" })).ok).toBe(false);
    expect((await hacer(a, "periodo.cerrar", { hasta: "2025-12-31" })).ok).toBe(false);
    datos(await hacer(a, "periodo.cerrar", { hasta: "2025-12-31", motivo: "Falta un ajuste de enero" }));
    const b = await dbDe("prueba").prepare("SELECT accion, motivo FROM bitacora WHERE accion = 'periodo_reabierto' ORDER BY id DESC LIMIT 1").first<{ motivo: string }>();
    expect(b?.motivo).toMatch(/ajuste/);
  });

  it("5 · la bitácora guarda quién publicó, cobró y validó, y por qué canal", async () => {
    const t = await equipo();
    const { f } = await facturaPublicada(t);
    const prop = await llamar(t.llave, "cobros_registrar", { factura_id: f.id, monto: 107, metodo: "yappy", referencia: `B5-${Date.now()}` });
    datos(await hacer(ctxDe("agencia", t.caja.usuario), "cobros.validar", { id: prop.json.id }));
    const filas = (await dbDe("agencia").prepare("SELECT accion, canal, quien FROM bitacora WHERE (entidad = 'factura' AND entidad_id = ?) OR (entidad = 'cobro' AND entidad_id = ?) ORDER BY id").bind(f.id, prop.json.id).all<{ accion: string; canal: string; quien: string }>()).results;
    expect(filas.map((x) => `${x.accion}/${x.canal}`)).toEqual(["borrador/panel", "publicada/panel", "propuesto/agente", "validado/panel"]);
    expect(filas[3]!.quien).toBe("Persona caja");
  });

  it("6 · un cobro lo valida una persona: la base no deja que nazca validado ni que lo valide otro rol", async () => {
    const t = await equipo();
    const { f, cid } = await facturaPublicada(t);
    const db = dbDe("agencia");
    await expect(
      db.prepare("INSERT INTO cobros (id, factura_id, contacto_id, monto, metodo, fecha, estado, quien_propuso, canal, creado_en, actualizado_en) VALUES ('cob_x', ?, ?, 100, 'efectivo', '2026-12-01', 'validado', 'x', 'mcp', 0, 0)").bind(f.id, cid).run(),
    ).rejects.toThrow(/nace propuesto/);
    const prop = await llamar(t.llave, "cobros_registrar", { factura_id: f.id, monto: 50, metodo: "transferencia", referencia: `R6-${Date.now()}` });
    await expect(
      db.prepare("UPDATE cobros SET estado = 'validado', numero = 'REC-X', validado_por = ? WHERE id = ?").bind(t.vendedor.usuario.id, prop.json.id).run(),
    ).rejects.toThrow(/Caja, Gerencia o Administración/);
    // La misma referencia de transferencia no entra dos veces.
    const repetida = await llamar(t.llave, "cobros_registrar", { factura_id: f.id, monto: 10, metodo: "transferencia", referencia: prop.json.referencia });
    expect(repetida.error).toBe(true);
    // No se cobra más de lo que se debe.
    const demas = await hacer(ctxDe("agencia", t.caja.usuario), "cobros.registrar", { factura_id: f.id, monto: 500, metodo: "efectivo" });
    expect(demas.ok).toBe(false);
    // Rechazado: la factura sigue debiendo.
    datos(await hacer(ctxDe("agencia", t.caja.usuario), "cobros.rechazar", { id: prop.json.id, motivo: "No llegó al banco" }));
    const sigue = datos<{ saldo: number }>(await hacer(ctxDe("agencia", t.caja.usuario), "facturas.ver", { id: f.id }));
    expect(sigue.saldo).toBe(10700);
  });

  it("7 · freno de emergencia: con el freno puesto, el agente solo lee", async () => {
    const t = await equipo();
    const g = ctxDe("agencia", t.gerencia.usuario);
    datos(await hacer(g, "sistema.freno", { puesto: true, motivo: "Prueba" }));
    try {
      const escribe = await llamar(t.llave, "contactos_crear", { nombre: "No debería", nombre_confirmado: true });
      expect(escribe.error).toBe(true);
      expect(escribe.texto).toMatch(/freno/);
      const lee = await llamar(t.llave, "facturas_buscar", {});
      expect(lee.error).toBe(false);
      // Por MCP el freno no se quita.
      expect((await llamar(t.llave, "sistema_freno", { puesto: false })).error).toBe(true);
      // Una persona en el panel sigue trabajando.
      expect((await hacer(g, "contactos.crear", { nombre: `Con freno ${Date.now()}`, nombre_confirmado: true })).ok).toBe(true);
    } finally {
      datos(await hacer(g, "sistema.freno", { puesto: false }));
    }
  });
});

describe("ventas y gastos", () => {
  it("cotización → descuento con tope → factura → publicada → venta facturada", async () => {
    const t = await equipo();
    const v = ctxDe("agencia", t.vendedor.usuario);
    const g = ctxDe("agencia", t.gerencia.usuario);
    const cid = await cliente(t.gerencia, `Venta ${Date.now()}`);
    const art = datos<{ id: string }>(await hacer(g, "articulos.crear", { nombre: `Video reel ${Date.now()}`, tipo: "servicio", precio: 150 })).id;
    const caro = await hacer(v, "ventas.crear", { contacto_id: cid, lineas: [{ articulo_id: art, cantidad: 2, descuento: 25 }] });
    expect(caro.ok).toBe(false);
    if (!caro.ok) expect(caro.mensaje).toMatch(/Gerencia/);
    const cot = datos<{ id: string; numero: string; total: number; lineas: { descripcion: string; precio: number }[] }>(await hacer(v, "ventas.crear", { contacto_id: cid, lineas: [{ articulo_id: art, cantidad: 2, descuento: 10 }] }));
    expect(cot.numero).toMatch(/^VEN-\d{5}$/);
    expect(cot.lineas[0]!.precio).toBe(15000);
    // 2 × 150 = 300; −10 % = 270; +7 % = 288.90
    expect(cot.total).toBe(28890);
    // Gerencia sí pone el 25 %.
    datos(await hacer(g, "ventas.actualizar", { id: cot.id, lineas: [{ articulo_id: art, cantidad: 2, descuento: 25 }] }));
    const fac = datos<{ id: string; estado: string }>(await hacer(v, "ventas.facturar", { id: cot.id }));
    expect(fac.estado).toBe("borrador");
    // El vendedor no publica.
    expect((await hacer(v, "facturas.publicar", { id: fac.id })).ok).toBe(false);
    datos(await hacer(ctxDe("agencia", t.caja.usuario), "facturas.publicar", { id: fac.id }));
    const venta = datos<{ estado: string; factura_id: string }>(await hacer(v, "ventas.ver", { id: cot.id }));
    expect(venta).toMatchObject({ estado: "facturada", factura_id: fac.id });
  });

  it("gastos: ITBMS del 7 %, la misma factura del proveedor no entra dos veces, y se anula con motivo", async () => {
    const t = await equipo();
    const c = ctxDe("agencia", t.caja.usuario);
    const prov = datos<{ id: string }>(await hacer(c, "contactos.crear", { nombre: `Proveedor ${Date.now()}`, es_proveedor: true, nombre_confirmado: true })).id;
    const gas = datos<{ id: string; numero: string; total: number; itbms: number }>(await hacer(c, "gastos.registrar", { categoria: "software", descripcion: "Canva Pro", proveedor_id: prov, factura_proveedor: "F-1", subtotal: "12.99", con_itbms: true, metodo: "tarjeta" }));
    expect(gas.numero).toMatch(/^GAS-\d{5}$/);
    expect(gas).toMatchObject({ itbms: 91, total: 1390 });
    const dup = await hacer(c, "gastos.registrar", { categoria: "software", descripcion: "Canva Pro otra vez", proveedor_id: prov, factura_proveedor: "F-1", subtotal: 12.99, metodo: "tarjeta" });
    expect(dup.ok).toBe(false);
    const g = ctxDe("agencia", t.gerencia.usuario);
    datos(await hacer(g, "gastos.anular", { id: gas.id, motivo: "Se registró dos veces en papel" }));
    // Anulado, la misma factura ya se puede registrar bien.
    datos(await hacer(c, "gastos.registrar", { categoria: "software", descripcion: "Canva Pro", proveedor_id: prov, factura_proveedor: "F-1", subtotal: 12.99, itbms: 0.91, metodo: "tarjeta" }));
    await expect(dbDe("agencia").prepare("DELETE FROM gastos WHERE id = ?").bind(gas.id).run()).rejects.toThrow(/no se borran/);
  });
});
