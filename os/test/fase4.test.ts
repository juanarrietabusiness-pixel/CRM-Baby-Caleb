import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { ctxDe, dbDe, hacer, instalar, mcp, navegadorPrueba, persona, unico, type Persona } from "./ayuda";
import type { Resultado } from "../src/acciones/ejecutar";
import { TASAS_INICIALES, calcularLinea, impuestoAnual, isrQuincena, periodoDecimo, quincenaDe, vacacionesGanadas } from "../src/nomina/calculo";
import { conversar, type CerebroAgente, type PasoCerebro } from "../src/agente/motor";
import { leerEmpresa } from "../src/nucleo/empresa";
import { enviarTandasCampanas, personalizar } from "../src/acciones/marketing";
import { acreditarPuntos } from "../src/acciones/socios";
import { tareasDeCadaHora } from "../src/bot/cron";
import { prueba } from "./ayuda";
import { E } from "./ayuda";

const PR = "https://prueba.juancitoads.com";

function datos<T = Record<string, unknown>>(r: Resultado): T {
  if (!r.ok) throw new Error(`falló: ${r.mensaje}`);
  if ("porConfirmar" in r) throw new Error(`quedó por confirmar: ${r.porConfirmar.resumen}`);
  return r.datos as T;
}

let preparado: { admin: Persona; gerencia: Persona; contador: Persona; vendedor: Persona } | null = null;

/** La empresa «prueba» con los módulos de la fase 4 encendidos. */
async function empresa() {
  if (preparado) return preparado;
  await instalar("prueba");
  const admin = await persona("prueba", "administrador");
  const gerencia = await persona("prueba", "gerencia");
  const contador = await persona("prueba", "contador");
  const vendedor = await persona("prueba", "vendedor");
  const adm = ctxDe("prueba", admin.usuario);
  for (const m of ["ventas", "facturacion", "crm", "contabilidad", "marketing", "agente", "nomina", "socios"]) datos(await hacer(adm, "modulos.cambiar", { modulo: m, encendido: true }));
  preparado = { admin, gerencia, contador, vendedor };
  return preparado;
}

// ── El cálculo de la nómina, puro ──────────────────────────────────────────
describe("Fase 4 · el cálculo de la planilla de Panamá", () => {
  it("ISR por tramos: exento hasta 11 000, 15 % hasta 50 000 y 25 % encima (5 850 en 50 000)", () => {
    const t = TASAS_INICIALES.isr_tramos;
    expect(impuestoAnual(1_100_000, t)).toBe(0);
    expect(impuestoAnual(5_000_000, t)).toBe(585_000);
    expect(impuestoAnual(6_000_000, t)).toBe(585_000 + 250_000);
    // Quincena de $1 000 al mes: renta 13 000 al año → (2 000 × 15 %) / 24.
    expect(isrQuincena(50_000, 0, t)).toBe(Math.round(30_000 / 24));
    expect(isrQuincena(40_000, 0, t)).toBe(0);
  });

  it("una quincena: CSS 9.75 %, SE 1.25 %, cuotas del patrono y el décimo que se acumula", () => {
    const l = calcularLinea({ tipo: "quincenal", salario_mensual: 100_000, dias: 15, horas_extra: 0, bono: 0, vacaciones_dias: 0, otros_ingresos: 0, sin_cuotas: 0, decimo_pendiente: 0, adelantos_disponible: 0, otras_deducciones: 0 }, { ...TASAS_INICIALES, riesgo: 98 });
    expect(l.salario).toBe(50_000);
    expect(l.css_empleado).toBe(4_875);
    expect(l.se_empleado).toBe(625);
    expect(l.css_patrono).toBe(6_625);
    expect(l.se_patrono).toBe(750);
    expect(l.riesgo).toBe(490);
    expect(l.neto).toBe(l.bruto - l.css_empleado - l.se_empleado - l.isr);
    expect(l.provision_decimo).toBe(Math.round(50_000 / 12));
  });

  it("el décimo paga solo CSS (7.25 %), sin seguro educativo ni ISR", () => {
    const l = calcularLinea({ tipo: "decimo", salario_mensual: 100_000, dias: 0, horas_extra: 0, bono: 0, vacaciones_dias: 0, otros_ingresos: 0, sin_cuotas: 0, decimo_pendiente: 33_333, adelantos_disponible: 0, otras_deducciones: 0 }, TASAS_INICIALES);
    expect(l.decimo).toBe(33_333);
    expect(l.css_empleado).toBe(Math.round(33_333 * 0.0725));
    expect(l.se_empleado).toBe(0);
    expect(l.isr).toBe(0);
  });

  it("fechas: quincenas, partidas del décimo y vacaciones (1 día por cada 11)", () => {
    expect(quincenaDe("2026-11-20")).toEqual({ desde: "2026-11-16", hasta: "2026-11-30" });
    expect(quincenaDe("2026-02-03")).toEqual({ desde: "2026-02-01", hasta: "2026-02-15" });
    expect(periodoDecimo("2026-12-15")).toEqual({ desde: "2026-08-16", hasta: "2026-12-15" });
    expect(vacacionesGanadas("2026-01-01", "2026-01-11")).toBe(1);
  });
});

// ── Listo cuando (1): la planilla quincenal cuadra ─────────────────────────
describe("Fase 4 · Listo cuando: la planilla quincenal cuadra", () => {
  it("empleados, tasas confirmadas, bono y adelanto, aprobar, asiento, pagar y el décimo", async () => {
    const t = await empresa();
    const cont = ctxDe("prueba", t.contador.usuario);
    const db = dbDe("prueba");

    const ana = datos<{ id: string; codigo: string }>(await hacer(cont, "empleados.crear", { nombre: "Ana Pérez", cedula: "8-123-456", fecha_ingreso: "2026-01-05", salario_mensual: 1000, correo: "ana@ejemplo.test" }));
    const luis = datos<{ id: string }>(await hacer(cont, "empleados.crear", { nombre: "Luis Gómez", fecha_ingreso: "2026-01-05", salario_mensual: "1500" }));
    expect(ana.codigo).toMatch(/^EMP-/);

    // Sin la tasa de riesgos ni la confirmación, no se aprueba.
    const borrador = datos<{ id: string; lineas: unknown[] }>(await hacer(cont, "planillas.crear", { tipo: "quincenal", fecha: "2026-11-05" }));
    expect(borrador.lineas.length).toBeGreaterThanOrEqual(2);
    const sinTasas = await hacer(cont, "planillas.aprobar", { id: borrador.id });
    expect(sinTasas.ok).toBe(false);

    // El riesgo lo escribe la empresa; la confirmación es solo desde el panel.
    datos(await hacer(cont, "nomina.guardar_ajustes", { riesgo: "0.98", fuente_riesgo: "Planilla CSS de la empresa" }));
    expect((await hacer(ctxDe("prueba", t.contador.usuario, "mcp"), "nomina.confirmar_tasas", {})).ok).toBe(false);
    datos(await hacer(cont, "nomina.confirmar_tasas", {}));

    // Un adelanto (desde el panel no pide confirmación) y un bono por meta con su motivo.
    datos(await hacer(cont, "adelantos.crear", { empleado_id: ana.id, monto: 100, cuota: 25, fecha: "2026-11-02" }));
    expect((await hacer(cont, "planillas.editar_linea", { planilla_id: borrador.id, empleado_id: luis.id, bono: 50 })).ok).toBe(false);
    datos(await hacer(cont, "planillas.editar_linea", { planilla_id: borrador.id, empleado_id: luis.id, bono: 50, bono_motivo: "Meta de ventas de octubre" }));
    datos(await hacer(cont, "planillas.recalcular", { id: borrador.id }));

    const aprobada = datos<{ numero: string; estado: string; neto: number }>(await hacer(cont, "planillas.aprobar", { id: borrador.id }));
    expect(aprobada.estado).toBe("aprobada");
    expect(aprobada.numero).toMatch(/^PL-/);

    // La planilla cuadra: líneas, totales y asiento (debe = haber, sueldos por pagar = neto).
    const cuadre = datos<{ cuadra: boolean; problemas: string[]; asiento: { debe: number; haber: number; sueldos_por_pagar: number } | null }>(await hacer(cont, "planillas.cuadre", { id: borrador.id }));
    expect(cuadre.problemas).toEqual([]);
    expect(cuadre.cuadra).toBe(true);
    expect(cuadre.asiento!.debe).toBe(cuadre.asiento!.haber);
    expect(cuadre.asiento!.sueldos_por_pagar).toBe(aprobada.neto);

    const v = datos<{ lineas: { empleado_id: string; adelantos: number; bono: number }[] }>(await hacer(cont, "planillas.ver", { id: borrador.id }));
    expect(v.lineas.find((l) => l.empleado_id === ana.id)!.adelantos).toBe(2_500);
    expect(v.lineas.find((l) => l.empleado_id === luis.id)!.bono).toBe(5_000);

    // Aprobada no se cambia (la base lo impide).
    await expect(db.prepare("UPDATE planillas_lineas SET neto = 1 WHERE planilla_id = ?").bind(borrador.id).run()).rejects.toThrow();
    expect((await hacer(cont, "planillas.editar_linea", { planilla_id: borrador.id, empleado_id: luis.id, bono: 60, bono_motivo: "x" })).ok).toBe(false);

    // Pagar: sale del banco y sueldos por pagar queda en cero para esta planilla.
    datos(await hacer(cont, "planillas.pagar", { id: borrador.id, metodo: "transferencia", fecha: "2026-11-15" }));
    const pago = await db
      .prepare("SELECT SUM(l.debe) AS debe, SUM(l.haber) AS haber, SUM(CASE WHEN l.cuenta = '2140' THEN l.debe - l.haber ELSE 0 END) AS spp FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id WHERE a.origen_tipo = 'planilla' AND a.origen_id = ? AND a.evento = 'pago' AND a.revertido = 0")
      .bind(borrador.id)
      .first<{ debe: number; haber: number; spp: number }>();
    expect(pago!.debe).toBe(pago!.haber);
    expect(pago!.spp).toBe(aprobada.neto);

    // El comprobante y su envío por correo (simulado).
    const comp = datos<{ texto: string }>(await hacer(cont, "planillas.comprobante", { planilla_id: borrador.id, empleado_id: ana.id }));
    expect(comp.texto).toContain("Ana Pérez");
    const env = datos<{ enviados: number; sin_correo: number }>(await hacer(cont, "planillas.enviar_comprobantes", { id: borrador.id }));
    expect(env.enviados).toBe(1);
    expect(env.sin_correo).toBeGreaterThanOrEqual(1);

    // El décimo de la partida de diciembre sale de lo acumulado y también cuadra.
    const dec = datos<{ id: string; lineas: { empleado_id: string; decimo: number; se_empleado: number; isr: number }[] }>(await hacer(cont, "planillas.crear", { tipo: "decimo", fecha_pago: "2026-12-15" }));
    const lAna = dec.lineas.find((l) => l.empleado_id === ana.id)!;
    expect(lAna.decimo).toBe(Math.round(50_000 / 12));
    expect(lAna.se_empleado).toBe(0);
    expect(lAna.isr).toBe(0);
    datos(await hacer(cont, "planillas.aprobar", { id: dec.id }));
    expect(datos<{ cuadra: boolean }>(await hacer(cont, "planillas.cuadre", { id: dec.id })).cuadra).toBe(true);

    // Por MCP, aprobar una planilla queda por confirmar.
    const otra = datos<{ id: string }>(await hacer(cont, "planillas.crear", { tipo: "quincenal", fecha: "2026-11-20" }));
    const porMcp = await hacer(ctxDe("prueba", t.contador.usuario, "mcp"), "planillas.aprobar", { id: otra.id });
    expect(porMcp.ok && "porConfirmar" in porMcp).toBe(true);
  });
});

// ── Listo cuando (2): el agente arma y manda una cotización con aprobación ──
/** Un cerebro de guion: arma la cotización, toma su id del resultado y la manda. */
function cerebroGuion(contactoId: string, conversacionId: string, articuloId: string): CerebroAgente {
  return {
    nombre: "guion",
    async pensar({ pasos }): Promise<PasoCerebro> {
      if (pasos.length === 0) return { texto: "", llamadas: [{ id: "1", nombre: "buscar_herramientas", argumentos: { texto: "cotizacion venta crear" } }] };
      if (pasos.length === 1) {
        return { texto: "", llamadas: [{ id: "2", nombre: "usar_herramienta", argumentos: { nombre: "ventas_crear", argumentos: { contacto_id: contactoId, lineas: [{ articulo_id: articuloId, cantidad: 2 }] } } }] };
      }
      if (pasos.length === 2) {
        const r = JSON.parse(pasos[1]!.resultados[0]!.contenido) as { datos: { id: string } };
        return { texto: "", llamadas: [{ id: "3", nombre: "usar_herramienta", argumentos: { nombre: "conversaciones_enviar_documento", argumentos: { id: conversacionId, venta_id: r.datos.id, mensaje: "Le comparto su cotización." } } }] };
      }
      return { texto: "Armé la cotización y quedó por confirmar el envío: Gerencia lo aprueba en Telegram.", llamadas: [] };
    },
  };
}

describe("Fase 4 · Listo cuando: el agente arma y manda una cotización con aprobación por Telegram", () => {
  it("cotización armada por el agente, envío por confirmar, botón en Telegram, Gerencia aprueba y sale", async () => {
    const t = await empresa();
    const adm = { ...ctxDe("prueba", t.admin.usuario), origen: PR };
    const db = dbDe("prueba");

    // Un cliente que escribió por el canal de prueba (así tiene su conversación).
    const cel = `5076${Math.floor(1_000_000 + Math.random() * 8_999_999)}`;
    datos(await hacer(ctxDe("prueba", t.vendedor.usuario), "canales.simular_mensaje", { de: cel, nombre: "Cliente Agente", texto: "Hola, quiero una cotización" }));
    const conv = (await db.prepare("SELECT c.id, c.contacto_id FROM conversaciones c JOIN contactos k ON k.id = c.contacto_id WHERE c.externo = ? OR k.celular LIKE ? ORDER BY c.rowid DESC LIMIT 1").bind(cel, `%${cel.slice(-7)}`).first<{ id: string; contacto_id: string }>())!;
    expect(conv).toBeTruthy();
    const art = datos<{ id: string }>(await hacer(adm, "articulos.crear", { nombre: unico("Consultoría "), tipo: "servicio", precio: 40 }));

    // El Telegram del equipo (simulado) y la gerente vinculada.
    let tg = await db.prepare("SELECT id, secreto FROM canales WHERE tipo = 'telegram'").first<{ id: string; secreto: string }>();
    if (!tg) {
      datos(await hacer(adm, "canales.crear", { tipo: "telegram" }));
      tg = (await db.prepare("SELECT id, secreto FROM canales WHERE tipo = 'telegram'").first<{ id: string; secreto: string }>())!;
    }
    const chat = String(Math.floor(Math.random() * 1e9));
    await db.prepare("UPDATE usuarios SET telegram_chat_id = ? WHERE id = ?").bind(chat, t.gerencia.usuario.id).run();

    // El vendedor le pide al agente; el agente arma la cotización y pide mandarla.
    const emp = await leerEmpresa(db);
    const r = await conversar({ ...ctxDe("prueba", t.vendedor.usuario), origen: PR }, emp, { texto: "Arma una cotización de 2 consultorías para el cliente y mándasela" }, cerebroGuion(conv.contacto_id, conv.id, art.id));
    expect(r.herramientas.map((h) => h.nombre)).toEqual(["ventas.crear", "conversaciones.enviar_documento"]);
    expect(r.por_confirmar).toHaveLength(1);
    const venta = (await db.prepare("SELECT id, estado, total FROM ventas WHERE contacto_id = ? ORDER BY creada_en DESC LIMIT 1").bind(conv.contacto_id).first<{ id: string; estado: string; total: number }>())!;
    expect(venta.estado).toBe("cotizacion");
    expect(venta.total).toBe(8_560); // 2 × $40 + ITBMS 7 %

    // Quedó registrado, con su aviso a Gerencia que salió por Telegram con botones.
    const cnf = r.por_confirmar[0]!;
    const av = await db.prepare("SELECT tipo, telegram FROM avisos WHERE entidad = 'por_confirmar' AND entidad_id = ?").bind(cnf).first<{ tipo: string; telegram: string }>();
    expect(av).toEqual({ tipo: "por_confirmar", telegram: "enviado" });
    const reg = (await db.prepare("SELECT COUNT(*) AS n FROM agente_mensajes m JOIN agente_hilos h ON h.id = m.hilo_id WHERE h.id = ? AND m.autor = 'herramienta'").bind(r.hilo_id).first<{ n: number }>())!.n;
    expect(reg).toBe(3);

    // Alguien que no es Gerencia toca el botón: no pasa nada.
    const ajeno = String(Math.floor(Math.random() * 1e9));
    await db.prepare("UPDATE usuarios SET telegram_chat_id = ? WHERE id = ?").bind(ajeno, t.vendedor.usuario.id).run();
    const boton = (de: string, datosBoton: string) =>
      SELF.fetch(`${PR}/w/prueba/${tg!.secreto}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ callback_query: { id: unico("cb"), data: datosBoton, from: { id: Number(de), first_name: "X" }, message: { chat: { id: Number(de) } } } }) });
    expect((await boton(ajeno, `cnf:${cnf}:si`)).status).toBe(200);
    expect((await db.prepare("SELECT estado FROM acciones_por_confirmar WHERE id = ?").bind(cnf).first<{ estado: string }>())!.estado).toBe("pendiente");

    // La gerente aprueba con un toque: la cotización sale por el chat y queda «enviada».
    expect((await boton(chat, `cnf:${cnf}:si`)).status).toBe(200);
    expect((await db.prepare("SELECT estado FROM acciones_por_confirmar WHERE id = ?").bind(cnf).first<{ estado: string }>())!.estado).toBe("aprobada");
    expect((await db.prepare("SELECT estado FROM ventas WHERE id = ?").bind(venta.id).first<{ estado: string }>())!.estado).toBe("enviada");
    const salio = await db.prepare("SELECT texto FROM mensajes WHERE conversacion_id = ? AND texto LIKE '%cotización%' ORDER BY creado_en DESC LIMIT 1").bind(conv.id).first<{ texto: string }>();
    expect(salio?.texto).toContain(`${PR}/doc/prueba/`);
    expect((await db.prepare("SELECT atendido FROM avisos WHERE entidad = 'por_confirmar' AND entidad_id = ?").bind(cnf).first<{ atendido: number }>())!.atendido).toBe(1);

    // Con el freno de emergencia puesto, el agente no cambia nada.
    datos(await hacer(ctxDe("prueba", t.admin.usuario), "sistema.freno", { puesto: true, motivo: "prueba" }));
    const frenado = await conversar(ctxDe("prueba", t.vendedor.usuario), await leerEmpresa(db), { texto: "otra" }, cerebroGuion(conv.contacto_id, conv.id, art.id));
    expect(frenado.por_confirmar).toHaveLength(0);
    datos(await hacer(ctxDe("prueba", t.admin.usuario), "sistema.freno", { puesto: false }));
  });

  it("el agente no ve lo que el rol no permite ni los módulos apagados; el cerebro simulado usa la Guía", async () => {
    const t = await empresa();
    const emp = await leerEmpresa(dbDe("prueba"));
    const r = await conversar(ctxDe("prueba", t.vendedor.usuario), emp, { texto: "/usar planillas_aprobar {\"id\":\"x\"}" });
    expect(r.texto).toMatch(/No tiene la herramienta|no/i);
    const g = await conversar(ctxDe("prueba", t.vendedor.usuario), emp, { texto: "¿cómo hago una cotización?" });
    expect(g.texto.toLowerCase()).toContain("cotizaci");
  });
});

// ── Marketing: una campaña sale de a poco y cuenta los clics ───────────────
describe("Fase 4 · marketing", () => {
  it("campaña por WhatsApp a quienes dieron permiso: tanda del día, enlace corto con clics", async () => {
    const t = await empresa();
    const g = { ...ctxDe("prueba", t.gerencia.usuario), origen: PR };
    const db = dbDe("prueba");
    for (let i = 0; i < 3; i++) datos(await hacer(g, "contactos.crear", { nombre: `Socia Campaña ${i}`, celular: `6${Math.floor(1_000_000 + Math.random() * 8_999_999)}`, es_cliente: true, permiso_contacto: "si" }));
    datos(await hacer(g, "contactos.crear", { nombre: "No me escriban", celular: `6${Math.floor(1_000_000 + Math.random() * 8_999_999)}`, permiso_contacto: "no" }));
    expect((await hacer(g, "campanas.crear", { nombre: "Sin destino", canal: "whatsapp", mensaje: "Hola {nombre}, mire {enlace}" })).ok).toBe(false);
    const c = datos<{ id: string }>(await hacer(g, "campanas.crear", { nombre: "Navidad", canal: "whatsapp", mensaje: "Hola {nombre}, mire {enlace}", enlace_destino: "https://ejemplo.test/navidad", por_dia: 20 }));
    const v = datos<{ alcance: number }>(await hacer(g, "campanas.ver", { id: c.id }));
    expect(v.alcance).toBeGreaterThanOrEqual(3);

    // Por MCP, lanzar queda por confirmar; desde el panel sale.
    const mcpL = await hacer({ ...g, canal: "mcp" }, "campanas.lanzar", { id: c.id });
    expect(mcpL.ok && "porConfirmar" in mcpL).toBe(true);
    const lanzada = datos<{ estado: string; enlace_corto: string; total: number; enlace_codigo: string }>(await hacer(g, "campanas.lanzar", { id: c.id }));
    expect(lanzada.estado).toBe("enviando");
    expect(lanzada.enlace_corto).toBe(`${PR}/l/${lanzada.enlace_codigo}`);
    const sinPermiso = await db.prepare("SELECT COUNT(*) AS n FROM campanas_envios e JOIN contactos k ON k.id = e.contacto_id WHERE e.campana_id = ? AND k.permiso_contacto <> 'si'").bind(c.id).first<{ n: number }>();
    expect(sinPermiso!.n).toBe(0);

    // La tanda de la hora: 20 al día → 2 por tanda.
    const emp = await leerEmpresa(db);
    const r = await enviarTandasCampanas({ ...g, ahora: Date.now() }, emp);
    expect(r.enviados).toBe(2);
    const r2 = await tareasDeCadaHora(E, prueba, Date.now());
    expect(r.enviados + r2.enviados).toBe(Math.min(lanzada.total, 4));

    // El enlace corto cuenta el clic y lleva al destino.
    const clic = await SELF.fetch(`${PR}/l/${lanzada.enlace_codigo}`, { redirect: "manual" });
    expect(clic.status).toBe(302);
    expect(clic.headers.get("location")).toBe("https://ejemplo.test/navidad");
    expect((await SELF.fetch(`${PR}/l/noexiste123`, { redirect: "manual" })).status).toBe(404);
    expect(personalizar("Hola {nombre}", "Ana María López", "")).toBe("Hola Ana");

    const tablero = datos<{ contactos_con_permiso: number; campanas: unknown[] }>(await hacer(g, "marketing.tablero", {}));
    expect(tablero.contactos_con_permiso).toBeGreaterThanOrEqual(3);
    const fin = datos<{ estado: string }>(await hacer(g, "campanas.ver", { id: c.id }));
    if (fin.estado === "enviando") datos(await hacer(g, "campanas.cancelar", { id: c.id }));
    else expect(fin.estado).toBe("terminada");
  });
});

// ── Socios con puntos ─────────────────────────────────────────────────────
describe("Fase 4 · socios con puntos", () => {
  it("sin los números de la dueña no se reparte nada; con ellos, una vez por factura cobrada, y el referido", async () => {
    const t = await empresa();
    const g = ctxDe("prueba", t.gerencia.usuario);
    const db = dbDe("prueba");
    const cli = datos<{ id: string }>(await hacer(g, "contactos.crear", { nombre: "Socia Puntos", es_cliente: true }));
    const ref = datos<{ id: string }>(await hacer(g, "contactos.crear", { nombre: "Vendedora Externa" }));
    const art = datos<{ id: string }>(await hacer(g, "articulos.crear", { nombre: unico("Paquete "), tipo: "servicio", precio: 100, impuesto: "exento" }));
    const v = datos<{ id: string }>(await hacer(g, "ventas.crear", { contacto_id: cli.id, lineas: [{ articulo_id: art.id }] }));
    datos(await hacer(g, "ventas.poner_referido", { venta_id: v.id, contacto_id: ref.id }));
    datos(await hacer(g, "ventas.cambiar_estado", { id: v.id, estado: "confirmada" }));
    const f = datos<{ id: string }>(await hacer(g, "ventas.facturar", { id: v.id }));
    datos(await hacer(g, "facturas.publicar", { id: f.id }));
    datos(await hacer(g, "cobros.registrar", { factura_id: f.id, monto: 100, metodo: "efectivo" }));

    const emp0 = await leerEmpresa(db);
    expect(await acreditarPuntos({ ...g, ahora: Date.now() }, emp0)).toBe(0);
    datos(await hacer(g, "socios.guardar_ajustes", { puntos_por_dolar: 2, valor_punto: 0.05, referido_por_dolar: 1 }));
    const emp = await leerEmpresa(db);
    expect(await acreditarPuntos({ ...g, ahora: Date.now() }, emp)).toBeGreaterThanOrEqual(2);
    await acreditarPuntos({ ...g, ahora: Date.now() }, emp);
    const s = datos<{ saldo: number; valor: number }>(await hacer(g, "socios.saldo", { contacto_id: cli.id }));
    expect(s.saldo).toBe(200);
    expect(s.valor).toBe(1_000);
    expect(datos<{ saldo: number }>(await hacer(g, "socios.saldo", { contacto_id: ref.id })).saldo).toBe(100);

    // Canjear no deja saldo negativo, y los movimientos no se borran.
    expect((await hacer(g, "socios.canjear", { contacto_id: cli.id, puntos: 500, motivo: "Regalo" })).ok).toBe(false);
    expect(datos<{ saldo: number }>(await hacer(g, "socios.canjear", { contacto_id: cli.id, puntos: 50, motivo: "Descuento" })).saldo).toBe(150);
    await expect(db.prepare("DELETE FROM puntos_movimientos WHERE contacto_id = ?").bind(cli.id).run()).rejects.toThrow();
  });
});

// ── Soporte, pantallas y MCP ──────────────────────────────────────────────
describe("Fase 4 · soporte, pantallas y MCP", () => {
  it("un pedido de ayuda avisa a Administración y se responde", async () => {
    const t = await empresa();
    const tk = datos<{ id: string; numero: string }>(await hacer(ctxDe("prueba", t.vendedor.usuario), "soporte.crear", { asunto: "No me sale la factura", pantalla: "/facturas" }));
    expect(tk.numero).toMatch(/^SOP-/);
    const av = await dbDe("prueba").prepare("SELECT para_roles FROM avisos WHERE entidad = 'soporte' AND entidad_id = ?").bind(tk.id).first<{ para_roles: string }>();
    expect(av!.para_roles).toBe("administrador");
    expect((await hacer(ctxDe("prueba", t.vendedor.usuario), "soporte.responder", { ticket_id: tk.id, respuesta: "x" })).ok).toBe(false);
    expect(datos<{ estado: string }>(await hacer(ctxDe("prueba", t.admin.usuario), "soporte.responder", { ticket_id: tk.id, respuesta: "Ya quedó.", cerrar: true })).estado).toBe("cerrado");
  });

  it("las pantallas nuevas responden en el teléfono y en la computadora", async () => {
    const t = await empresa();
    const nav = navegadorPrueba();
    await nav.entrar(await persona("prueba", "administrador", { con2fa: true }));
    const cont = ctxDe("prueba", t.admin.usuario);
    const pl = datos<{ id: string }[]>(await hacer(cont, "planillas.buscar", {}))[0];
    const em = datos<{ id: string }[]>(await hacer(cont, "empleados.buscar", {}))[0];
    const ca = datos<{ id: string }[]>(await hacer(cont, "campanas.buscar", {}))[0];
    const rutas = ["/nomina", "/nomina/empleados", "/nomina/adelantos", "/nomina/ajustes", "/marketing", "/marketing/campanas", "/marketing/campanas/nueva", "/marketing/correo", "/agente", "/agente/registro", "/agente/consumo", "/socios", "/socios/ajustes", "/soporte"];
    if (pl) rutas.push(`/nomina/planillas/${pl.id}`);
    if (em) rutas.push(`/nomina/empleados/${em.id}`);
    if (ca) rutas.push(`/marketing/campanas/${ca.id}`);
    for (const ruta of rutas) {
      const r = await nav.ir(ruta);
      expect(r.status, ruta).toBe(200);
      const html = await r.text();
      expect(html, ruta).toContain('name="viewport"');
      expect(html, ruta).not.toMatch(/100vh|min-width:\s*\d+px/);
    }
    // El agente desde el panel (cerebro simulado) y el pedido de ayuda.
    const a = await nav.enviar("/agente", { texto: "¿dónde hago una planilla?" });
    expect(a.status).toBe(303);
    expect(a.headers.get("location")).toMatch(/^\/agente\?hilo=agh/);
    expect((await nav.enviar("/soporte", { asunto: "Prueba desde el panel" })).status).toBe(303);
  });

  it("todo lo nuevo también es herramienta de MCP (menos lo que es solo del panel)", async () => {
    const t = await empresa();
    const { llave } = datos<{ llave: string }>(await hacer(ctxDe("prueba", t.admin.usuario), "llaves.crear", { nombre: "fase4" }));
    const r = await mcp(PR, llave, "tools/list");
    const nombres = (r.cuerpo?.result?.tools ?? []).map((x) => x.name);
    for (const n of ["planillas_crear", "planillas_aprobar", "planillas_cuadre", "empleados_crear", "adelantos_crear", "nomina_ajustes", "campanas_crear", "campanas_lanzar", "marketing_tablero", "socios_saldo", "socios_canjear", "soporte_crear", "ia_consumo", "agente_registro", "correo_ajustes"]) expect(nombres, n).toContain(n);
    for (const n of ["nomina_confirmar_tasas", "agente_conversar"]) expect(nombres, n).not.toContain(n);
  });
});
