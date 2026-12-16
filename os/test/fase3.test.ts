import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { ctxDe, dbDe, hacer, instalar, mcp, navegadorPrueba, persona, type Persona } from "./ayuda";
import type { Resultado } from "../src/acciones/ejecutar";
import { costoDeEntrada } from "../src/acciones/compras";
import { costoPromedio, repartir } from "../src/inventario/existencias";
import { datosDePersona, eventoCompra } from "../src/web/meta";
import { sha256 } from "../src/seguridad/cripto";

const PR = "https://prueba.juancitoads.com";

function datos<T = Record<string, unknown>>(r: Resultado): T {
  if (!r.ok) throw new Error(`falló: ${r.mensaje}`);
  if ("porConfirmar" in r) throw new Error(`quedó por confirmar: ${r.porConfirmar.resumen}`);
  return r.datos as T;
}

const existencia = async (aid: string) =>
  (await dbDe("prueba").prepare("SELECT COALESCE(SUM(cantidad), 0) AS n FROM inventario_movimientos WHERE articulo_id = ?").bind(aid).first<{ n: number }>())!.n;

let preparado: { admin: Persona; gerencia: Persona; caja: Persona; vendedor: Persona } | null = null;

/** La empresa «prueba» vendiendo productos, con Inventario, Compras, Envíos y la Tienda web encendidos. */
async function empresa() {
  if (preparado) return preparado;
  await instalar("prueba");
  const admin = await persona("prueba", "administrador");
  const gerencia = await persona("prueba", "gerencia");
  const caja = await persona("prueba", "caja");
  const vendedor = await persona("prueba", "vendedor");
  const adm = ctxDe("prueba", admin.usuario);
  datos(await hacer(adm, "empresa.cambiar_modo", { modo: "productos" }));
  for (const m of ["ventas", "facturacion", "inventario", "compras", "envios", "web", "contabilidad"]) datos(await hacer(adm, "modulos.cambiar", { modulo: m, encendido: true }));
  preparado = { admin, gerencia, caja, vendedor };
  return preparado;
}

async function producto(p: Persona, nombre: string, precio: number, costo: number) {
  // El código lo pone el sistema (serie de artículos).
  const a = datos<{ id: string; codigo: string }>(await hacer(ctxDe("prueba", p.usuario), "articulos.crear", { nombre, tipo: "producto", precio, costo, lleva_inventario: true }));
  return { id: a.id, codigo: a.codigo };
}

describe("Fase 3 · Listo cuando: una venta web baja el inventario, crea la entrega y llega a Meta", () => {
  it("pedido por la API de la tienda: stock, entrega, evento a Meta, costo de venta en los libros e idempotencia", async () => {
    const t = await empresa();
    const g = ctxDe("prueba", t.gerencia.usuario);
    const db = dbDe("prueba");

    // Meta en modo simulado (sin llaves) y la llave de la tienda, que se genera SOLO en el panel.
    datos(await hacer(g, "meta.configurar", { modo: "simulado" }));
    const porMcp = await hacer(ctxDe("prueba", t.gerencia.usuario, "mcp"), "web.generar_llave", {});
    expect(porMcp.ok).toBe(false);
    const { llave } = datos<{ llave: string }>(await hacer(g, "web.generar_llave", {}));
    expect(llave).toMatch(/^jweb_/);
    const guardada = JSON.stringify((await db.prepare("SELECT ajustes FROM empresa WHERE id = 1").first<{ ajustes: string }>())!.ajustes);
    expect(guardada).not.toContain(llave);

    // Un producto con 10 en bodega (costo $4.00) y una zona de envío ($3.00 + ITBMS).
    const mameluco = await producto(t.gerencia, "Mameluco web", 12.5, 4);
    datos(await hacer(g, "inventario.inicial", { articulo_id: mameluco.id, cantidad: 10, costo: 4 }));
    expect(await existencia(mameluco.id)).toBe(10_000);
    const zona = datos<{ id: string }>(await hacer(g, "envios.guardar_zona", { nombre: `Zona ${Date.now()}`, tarifa: 3 }));

    // El catálogo público: precio y disponible, nunca el costo ni cuántos quedan.
    const cat = await (await SELF.fetch(`${PR}/api/web/catalogo`)).json<{ productos: Record<string, unknown>[] }>();
    const item = cat.productos.find((x) => x.codigo === mameluco.codigo)!;
    expect(item).toBeTruthy();
    expect(item.disponible).toBe(true);
    expect(JSON.stringify(cat)).not.toMatch(/costo|existencia|stock/);

    // Sin llave, no entra nada.
    const pedido = {
      externo_id: `W-${Date.now()}`,
      cliente: { nombre: "María Pérez", celular: "6123-4567", correo: "Maria@Ejemplo.test", direccion: "Calle 50, edificio Sol, apto 3", referencia: "frente al banco" },
      lineas: [{ codigo: mameluco.codigo, cantidad: 3 }],
      zona: zona.id,
      pago: { metodo: "yappy", referencia: "YP-998877" },
      meta: { fbp: "fb.1.1700000000.123", client_user_agent: "Mozilla/5.0", client_ip_address: "190.0.0.1", event_source_url: "https://tienda.ejemplo/checkout" },
    };
    const enviar = (cuerpo: unknown, auth = `Bearer ${llave}`) =>
      SELF.fetch(`${PR}/api/web/pedidos`, { method: "POST", headers: { "content-type": "application/json", authorization: auth }, body: JSON.stringify(cuerpo) });
    expect((await enviar(pedido, "Bearer jweb_falsafalsafalsafalsafalsa")).status).toBe(401);

    // El pedido: 201, venta confirmada con los precios DE LA BASE, más el envío.
    const r1 = await enviar(pedido);
    expect(r1.status).toBe(201);
    const p1 = await r1.json<{ ok: boolean; pedido: { venta_id: string; numero: string; estado: string; total: number; entrega: string | null } }>();
    expect(p1.pedido.estado).toBe("confirmada");
    // 3 × 12.50 = 37.50 + 7 % = 40.13 (redondeo por línea) · envío 3.00 + 0.21
    expect(p1.pedido.total).toBe(4013 + 321);

    // 1) Bajó el inventario.
    expect(await existencia(mameluco.id)).toBe(7_000);
    // 2) Creó la entrega, con la dirección y la zona.
    const ent = await db.prepare("SELECT * FROM entregas WHERE venta_id = ?").bind(p1.pedido.venta_id).first<{ numero: string; estado: string; direccion: string; zona_id: string }>();
    expect(ent).toMatchObject({ estado: "pendiente", zona_id: zona.id });
    expect(ent!.numero).toMatch(/^EN-/);
    expect(p1.pedido.entrega).toBe(ent!.numero);
    // 3) Llegó a Meta (simulado), con los datos de la persona cifrados y el mismo event_id que usaría el píxel.
    const ev = await db.prepare("SELECT * FROM eventos_meta WHERE origen_id = ?").bind(p1.pedido.venta_id).first<{ event_id: string; estado: string; payload: string }>();
    expect(ev).toMatchObject({ estado: "simulado", event_id: `pedido-${pedido.externo_id}` });
    const carga = JSON.parse(ev!.payload) as { event_name: string; user_data: Record<string, unknown>; custom_data: { value: number; currency: string } };
    expect(carga.event_name).toBe("Purchase");
    expect(carga.custom_data).toMatchObject({ currency: "USD", value: 43.34 });
    expect(ev!.payload).not.toContain("María");
    expect(ev!.payload).not.toContain("6123");
    expect(carga.user_data.em).toEqual([await sha256("maria@ejemplo.test")]);
    expect(carga.user_data.ph).toEqual([await sha256("50761234567")]);
    // 4) El costo de lo vendido quedó en la contabilidad: Dr 5101 / Cr 1130 por 3 × $4.00.
    const cogs = await db
      .prepare("SELECT SUM(l.debe) AS d, SUM(l.haber) AS h FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id WHERE a.origen_tipo = 'inventario' AND a.revertido = 0 AND a.tipo = 'asiento' AND l.cuenta = ?")
      .bind("5101")
      .first<{ d: number; h: number }>();
    expect(cogs!.d).toBe(1200);
    // El kardex y la cuenta de inventario dicen lo mismo, y el balance cuadra.
    const valor = datos<{ total: number; libros: number; cuadra: boolean }>(await hacer(g, "inventario.valor", {}));
    expect(valor.cuadra).toBe(true);
    expect(valor.total).toBe(2800);
    const sumas = await db.prepare("SELECT SUM(debe) AS d, SUM(haber) AS h FROM asiento_lineas").first<{ d: number; h: number }>();
    expect(sumas!.d).toBe(sumas!.h);
    // Caja recibió el aviso para validar el pago (el navegador no decide un pago).
    const avisos = await db.prepare("SELECT COUNT(*) AS n FROM avisos WHERE entidad_id = ? AND tipo = 'pedido_web' AND para_roles LIKE '%caja%'").bind(p1.pedido.venta_id).first<{ n: number }>();
    expect(avisos!.n).toBeGreaterThan(0);

    // Mandar el mismo pedido otra vez: 200, la misma venta, nada se duplica.
    const r2 = await enviar(pedido);
    expect(r2.status).toBe(200);
    const p2 = await r2.json<{ repetido: boolean; pedido: { venta_id: string } }>();
    expect(p2.repetido).toBe(true);
    expect(p2.pedido.venta_id).toBe(p1.pedido.venta_id);
    expect(await existencia(mameluco.id)).toBe(7_000);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM eventos_meta WHERE origen_id = ?").bind(p1.pedido.venta_id).first<{ n: number }>())!.n).toBe(1);

    // Consultar el pedido con la llave.
    const ver = await SELF.fetch(`${PR}/api/web/pedidos/${pedido.externo_id}`, { headers: { authorization: `Bearer ${llave}` } });
    expect(ver.status).toBe(200);

    // Pedir más de lo que hay: 409 y no queda nada a medias (ni venta, ni contacto nuevo, ni entrega).
    const ventasAntes = (await db.prepare("SELECT COUNT(*) AS n FROM ventas").first<{ n: number }>())!.n;
    const contactosAntes = (await db.prepare("SELECT COUNT(*) AS n FROM contactos").first<{ n: number }>())!.n;
    const r3 = await enviar({ ...pedido, externo_id: `W-${Date.now()}-x`, cliente: { nombre: "Otra Persona", celular: "6999-0000", direccion: "Calle 1" }, lineas: [{ codigo: mameluco.codigo, cantidad: 8 }] });
    expect(r3.status).toBe(409);
    expect((await r3.json<{ error: string }>()).error).toMatch(/No alcanza/);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM ventas").first<{ n: number }>())!.n).toBe(ventasAntes);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM contactos").first<{ n: number }>())!.n).toBe(contactosAntes);
    expect(await existencia(mameluco.id)).toBe(7_000);

    // Agotado: la tienda lo ve como no disponible (sin decir cuántos).
    datos(await hacer(g, "inventario.contar", { articulo_id: mameluco.id, contado: 0, motivo: "Conteo de prueba" }));
    const cat2 = await (await SELF.fetch(`${PR}/api/web/catalogo`)).json<{ productos: Record<string, unknown>[] }>();
    expect(cat2.productos.find((x) => x.codigo === mameluco.codigo)!.disponible).toBe(false);
    expect(datos<{ cuadra: boolean }>(await hacer(g, "inventario.valor", {})).cuadra).toBe(true);
  });
});

describe("Fase 3 · compras, inventario y envíos", () => {
  it("recibir una compra reparte el flete, pone al día el costo promedio y el gasto cuadra con el kardex", async () => {
    const t = await empresa();
    const cj = ctxDe("prueba", t.caja.usuario);
    const g = ctxDe("prueba", t.gerencia.usuario);
    const db = dbDe("prueba");
    const prov = datos<{ id: string }>(await hacer(g, "contactos.crear", { nombre: `Proveedor ${Date.now()}`, es_proveedor: true, nombre_confirmado: true })).id;
    const a = await producto(t.gerencia, "Body algodón", 9, 2);
    const b = await producto(t.gerencia, "Gorro bebé", 6, 1);
    datos(await hacer(g, "inventario.inicial", { articulo_id: a.id, cantidad: 10, costo: 2 }));

    // 10 × $3.00 + 5 × $1.00 + flete $7.00 → la mercancía entra por $42.00 exactos.
    const oc = datos<{ id: string; numero: string; total: number }>(await hacer(cj, "compras.crear", {
      proveedor_id: prov,
      lineas: [{ articulo_id: a.id, cantidad: 10, costo: 3 }, { articulo_id: b.id, cantidad: 5, costo: 1 }, { descripcion: "Flete", costo: 7 }],
    }));
    expect(oc.numero).toMatch(/^OC-/);
    expect(await existencia(a.id)).toBe(10_000); // nada entra hasta recibir
    const rec = datos<{ estado: string; gasto: { id: string } | null; operacion: { id: string } | null }>(await hacer(cj, "compras.recibir", { id: oc.id, factura_proveedor: `F-${Date.now()}` }));
    expect(rec.estado).toBe("recibida");
    expect(await existencia(a.id)).toBe(20_000);
    expect(await existencia(b.id)).toBe(5_000);

    const movs = await db.prepare("SELECT articulo_id, valor FROM inventario_movimientos WHERE operacion_id = ?").bind(rec.operacion!.id).all<{ articulo_id: string; valor: number }>();
    const valorEntra = movs.results.reduce((s, m) => s + m.valor, 0);
    const gasto = await db.prepare("SELECT subtotal, itbms, categoria, estado FROM gastos WHERE id = ?").bind(rec.gasto!.id).first<{ subtotal: number; itbms: number; categoria: string; estado: string }>();
    expect(gasto).toMatchObject({ categoria: "inventario", estado: "por_pagar", subtotal: 4200 });
    expect(valorEntra).toBe(gasto!.subtotal);
    // El flete se reparte por valor: 30/35 al body y 5/35 al gorro.
    expect(movs.results.find((m) => m.articulo_id === a.id)!.valor).toBe(3600);
    // Costo promedio del body: (10 × 2.00 + 36.00) / 20 = 2.80.
    expect((await db.prepare("SELECT costo FROM articulos WHERE id = ?").bind(a.id).first<{ costo: number }>())!.costo).toBe(280);
    // Una compra recibida ya no cambia, y su gasto no se anula suelto.
    expect((await hacer(cj, "compras.cancelar", { id: oc.id, motivo: "ya no" })).ok).toBe(false);
    expect((await hacer(g, "gastos.anular", { id: rec.gasto!.id, motivo: "probar" })).ok).toBe(false);
    expect(datos<{ cuadra: boolean }>(await hacer(g, "inventario.valor", {})).cuadra).toBe(true);
  });

  it("confirmar una venta saca el inventario y cancelarla lo devuelve; sin existencia no se confirma", async () => {
    const t = await empresa();
    const v = ctxDe("prueba", t.vendedor.usuario);
    const g = ctxDe("prueba", t.gerencia.usuario);
    const a = await producto(t.gerencia, "Babero", 5, 1.5);
    datos(await hacer(g, "inventario.inicial", { articulo_id: a.id, cantidad: 4, costo: 1.5 }));
    const cliente = datos<{ id: string }>(await hacer(v, "contactos.crear", { nombre: `Cliente ${Date.now()}`, es_cliente: true, nombre_confirmado: true })).id;
    const cot = datos<{ id: string }>(await hacer(v, "ventas.crear", { contacto_id: cliente, lineas: [{ articulo_id: a.id, cantidad: 3 }] }));
    expect(await existencia(a.id)).toBe(4_000);
    datos(await hacer(v, "ventas.cambiar_estado", { id: cot.id, estado: "confirmada" }));
    expect(await existencia(a.id)).toBe(1_000);
    datos(await hacer(v, "ventas.cambiar_estado", { id: cot.id, estado: "cancelada", motivo: "El cliente se arrepintió" }));
    expect(await existencia(a.id)).toBe(4_000);

    const grande = datos<{ id: string }>(await hacer(v, "ventas.crear", { contacto_id: cliente, lineas: [{ articulo_id: a.id, cantidad: 5 }] }));
    const r = await hacer(v, "ventas.cambiar_estado", { id: grande.id, estado: "confirmada" });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.mensaje).toMatch(/No alcanza el inventario/);
    expect(await existencia(a.id)).toBe(4_000);
    expect(datos<{ cuadra: boolean }>(await hacer(g, "inventario.valor", {})).cuadra).toBe(true);
  });

  it("el kardex no se edita ni se borra, y lo sensible por MCP queda por confirmar", async () => {
    const t = await empresa();
    const g = ctxDe("prueba", t.gerencia.usuario);
    const db = dbDe("prueba");
    const a = await producto(t.gerencia, "Toalla", 8, 3);
    datos(await hacer(g, "inventario.inicial", { articulo_id: a.id, cantidad: 2, costo: 3 }));
    await expect(db.prepare("UPDATE inventario_movimientos SET cantidad = 99 WHERE articulo_id = ?").bind(a.id).run()).rejects.toThrow();
    await expect(db.prepare("DELETE FROM inventario_movimientos WHERE articulo_id = ?").bind(a.id).run()).rejects.toThrow();
    await expect(db.prepare("DELETE FROM inventario_operaciones").run()).rejects.toThrow();
    const m = await hacer(ctxDe("prueba", t.gerencia.usuario, "mcp"), "inventario.merma", { articulo_id: a.id, cantidad: 1, motivo: "Se manchó" });
    expect(m.ok && "porConfirmar" in m).toBe(true);
    expect(await existencia(a.id)).toBe(2_000);
    // El vendedor ve cuánto hay, nunca el costo; y no hace conteos.
    const vend = ctxDe("prueba", t.vendedor.usuario);
    const ex = datos<{ filas: Record<string, unknown>[] }>(await hacer(vend, "inventario.existencias", { texto: "Toalla" }));
    expect(ex.filas[0]).not.toHaveProperty("costo");
    expect((await hacer(vend, "inventario.contar", { articulo_id: a.id, contado: 5 })).ok).toBe(false);
  });

  it("envíos: poner el envío en la cotización, crear la entrega, la ruta y su estado", async () => {
    const t = await empresa();
    const v = ctxDe("prueba", t.vendedor.usuario);
    const g = ctxDe("prueba", t.gerencia.usuario);
    const cj = ctxDe("prueba", t.caja.usuario);
    const zona = datos<{ id: string }>(await hacer(g, "envios.guardar_zona", { nombre: `Norte ${Date.now()}`, tarifa: 4, dias: "24 h" }));
    const rep = datos<{ id: string }>(await hacer(g, "envios.guardar_repartidor", { nombre: "Luis", celular: "6555-1234" }));
    const cliente = datos<{ id: string }>(await hacer(v, "contactos.crear", { nombre: `Cliente envío ${Date.now()}`, es_cliente: true, nombre_confirmado: true })).id;
    const a = await producto(t.gerencia, "Sonajero", 10, 2);
    const cot = datos<{ id: string; total: number }>(await hacer(v, "ventas.crear", { contacto_id: cliente, lineas: [{ articulo_id: a.id, cantidad: 1 }] }));
    const conEnvio = datos<{ total: number }>(await hacer(v, "envios.cargar_en_venta", { venta_id: cot.id, zona_id: zona.id }));
    expect(conEnvio.total).toBe(cot.total + 428);
    // Cambiar de zona no duplica la línea.
    datos(await hacer(v, "envios.cargar_en_venta", { venta_id: cot.id, zona_id: zona.id }));
    const lineas = await dbDe("prueba").prepare("SELECT COUNT(*) AS n FROM lineas WHERE documento_id = ? AND descripcion LIKE 'Envío · %'").bind(cot.id).first<{ n: number }>();
    expect(lineas!.n).toBe(1);

    const ent = datos<{ id: string; numero: string }>(await hacer(v, "envios.crear", { venta_id: cot.id, zona_id: zona.id, direccion: "Villa Lucre, casa 12", cobrar: 14.28 }));
    expect((await hacer(v, "envios.crear", { venta_id: cot.id, direccion: "Otra dirección" })).ok).toBe(false);
    datos(await hacer(cj, "envios.asignar", { id: ent.id, repartidor_id: rep.id, orden: 1 }));
    const ruta = datos<{ filas: unknown[]; texto: string; whatsapp: string }>(await hacer(cj, "envios.ruta", { repartidor_id: rep.id }));
    expect(ruta.filas.length).toBeGreaterThan(0);
    expect(ruta.texto).toContain(ent.numero);
    expect(ruta.whatsapp).toContain("wa.me/50765551234");
    expect((await hacer(v, "envios.cambiar_estado", { id: ent.id, estado: "fallida" })).ok).toBe(false); // sin motivo
    datos(await hacer(v, "envios.cambiar_estado", { id: ent.id, estado: "en_ruta" }));
    datos(await hacer(v, "envios.cambiar_estado", { id: ent.id, estado: "entregada" }));
    expect((await hacer(v, "envios.cambiar_estado", { id: ent.id, estado: "cancelada", motivo: "tarde" })).ok).toBe(false);
  });

  it("las cuentas de reparto y el cifrado para Meta", async () => {
    expect(repartir(700, [3000, 500])).toEqual([600, 100]);
    expect(repartir(100, [1, 1, 1]).reduce((s, x) => s + x, 0)).toBe(100);
    expect(costoDeEntrada([{ articulo_id: "a", base: 3000, cantidad: 10_000 }, { articulo_id: null, base: 1, cantidad: 1000 }, { articulo_id: "b", base: 500, cantidad: 5000 }]).reduce((s, x) => s + x.valor, 0)).toBe(3501);
    expect(costoPromedio({ cantidad: 10_000, costo: 200 }, { cantidad: 10_000, valor: 3600 })).toBe(280);
    expect(costoPromedio({ cantidad: -2_000, costo: 200 }, { cantidad: 10_000, valor: 3000 })).toBe(300);
    const u = await datosDePersona({ correo: " Ana@X.com ", celular: "6000-1111", nombre: "Ana María Gómez", contacto_id: "con_1" });
    expect(u.em).toEqual([await sha256("ana@x.com")]);
    expect(u.ph).toEqual([await sha256("50760001111")]);
    const e = eventoCompra({ event_id: "pedido-1", event_time: 1_700_000_000_000, total: 4334, numero: "VEN-1", contenidos: [{ id: "P1", quantity: 3, item_price: 1250 }], persona: u, navegador: {} });
    expect(e).toMatchObject({ event_name: "Purchase", event_id: "pedido-1", action_source: "website", custom_data: { value: 43.34, currency: "USD" } });
  });
});

describe("Fase 3 · pantallas", () => {
  it("inventario, compras, envíos y la tienda web abren en el panel y la llave sale una sola vez", async () => {
    const t = await empresa();
    const g = await persona("prueba", "gerencia", { con2fa: true });
    const nav = navegadorPrueba();
    await nav.entrar(g);
    for (const ruta of ["/inventario", "/inventario?filtro=bajo_minimo", "/inventario/reponer", "/inventario/movimientos", "/inventario/bodegas", "/compras", "/compras?estado=abiertas", "/compras/nueva", "/envios", "/envios/nueva", "/envios/ruta", "/envios/zonas", "/envios/repartidores", "/web", "/web/meta", "/web/ajustes"]) {
      const r = await nav.ir(ruta);
      expect(r.status, ruta).toBe(200);
      const txt = await r.text();
      expect(txt, ruta).not.toMatch(/100vh|min-width:\s*\d+px/);
    }
    const r = await nav.enviar("/web/llave", {});
    expect(r.status).toBe(200);
    const pag = await r.text();
    const llave = /value="(jweb_[A-Za-z0-9_-]+)"/.exec(pag)?.[1];
    expect(llave).toBeTruthy();
    expect(r.headers.get("cache-control")).toContain("no-store");
    const despues = await (await nav.ir("/web/ajustes")).text();
    expect(despues).not.toContain(llave!);
    void t;
  });

  it("todo lo nuevo también es herramienta de MCP", async () => {
    const t = await empresa();
    const llave = datos<{ llave: string }>(await hacer(ctxDe("prueba", t.admin.usuario), "llaves.crear", { nombre: "fase3" })).llave;
    const lista = await mcp(PR, llave, "tools/list");
    const nombres = lista.cuerpo!.result!.tools!.map((x) => x.name);
    for (const n of ["inventario_existencias", "inventario_kardex", "inventario_contar", "inventario_merma", "inventario_reponer", "inventario_valor", "compras_crear", "compras_recibir", "envios_crear", "envios_ruta", "envios_cargar_en_venta", "web_pedidos", "web_registrar_pedido", "meta_configurar", "meta_eventos"]) expect(nombres, n).toContain(n);
    // La llave de la tienda no se genera por MCP.
    expect(nombres).not.toContain("web_generar_llave");
  });
});
