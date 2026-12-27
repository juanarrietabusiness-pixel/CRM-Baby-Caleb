import { beforeAll, describe, expect, it } from "vitest";
import { ctxDe, dbDe, hacer, instalar, mcp, navegadorAgencia, persona, type Persona } from "./ayuda";
import type { Resultado } from "../src/acciones/ejecutar";

const AG = "https://agencia.juancitoads.com";
const porConfirmar = (r: Resultado) => (r.ok && "porConfirmar" in r ? r.porConfirmar : null);

describe("qué pide aprobación: lo decide cada empresa (por defecto, sí)", () => {
  let admin: Persona;
  let llave = "";

  beforeAll(async () => {
    await instalar("agencia");
    admin = await persona("agencia", "administrador", { con2fa: true });
    const panel = ctxDe("agencia", admin.usuario);
    for (const m of ["gastos", "nomina", "ventas"]) expect((await hacer(panel, "modulos.cambiar", { modulo: m, encendido: true })).ok).toBe(true);
    await hacer(panel, "aprobaciones.ajustar", { gastos: true, nomina: true, igualas: true, modulos: true });
    const k = await hacer(panel, "llaves.crear", { nombre: "Claude" });
    if (!k.ok || !("datos" in k)) throw new Error("no se creó la llave");
    llave = (k.datos as { llave: string }).llave;
  });

  it("por MCP o el agente, gastos, salarios, igualas y módulos quedan por confirmar; en el panel salen", async () => {
    const maquina = ctxDe("agencia", admin.usuario, "mcp");
    const pedidas: [string, unknown][] = [
      ["gastos.registrar", { categoria: "software", descripcion: "Suscripción por MCP", subtotal: 20, metodo: "tarjeta" }],
      ["gastos.pagar", { id: "gas_x", metodo: "transferencia" }],
      ["empleados.crear", { nombre: "Ana Pérez", cedula: "8-123-456", salario_mensual: 900, fecha_ingreso: "2027-01-01" }],
      ["nomina.guardar_ajustes", {}],
      ["igualas.actualizar", { id: "igu_x", precio: 450 }],
      ["modulos.cambiar", { modulo: "contactos", encendido: false }],
      ["empresa.cambiar_modo", { modo: "productos" }],
    ];
    for (const [id, args] of pedidas) {
      const r = await hacer(maquina, id, args);
      expect(porConfirmar(r), `${id}: ${JSON.stringify(r)}`).not.toBeNull();
    }
    const resumen = (await dbDe("agencia").prepare("SELECT resumen FROM acciones_por_confirmar WHERE accion = 'gastos.registrar' ORDER BY creada_en DESC LIMIT 1").first<{ resumen: string }>())!.resumen;
    expect(resumen).toContain("Suscripción por MCP");
    expect(resumen).toContain("$20.00");
    // No se hizo nada todavía.
    expect((await dbDe("agencia").prepare("SELECT COUNT(*) AS n FROM gastos WHERE descripcion = 'Suscripción por MCP'").first<{ n: number }>())!.n).toBe(0);
    // Una persona lo aprueba y entonces sí.
    const id = porConfirmar(await hacer(maquina, "gastos.registrar", { categoria: "software", descripcion: "Aprobado por Gerencia", subtotal: 15, metodo: "tarjeta" }))!.id;
    const panel = ctxDe("agencia", admin.usuario);
    expect((await hacer(panel, "por_confirmar.decidir", { id, aprobar: true })).ok).toBe(true);
    expect((await dbDe("agencia").prepare("SELECT COUNT(*) AS n FROM gastos WHERE descripcion = 'Aprobado por Gerencia'").first<{ n: number }>())!.n).toBe(1);
    // Desde el panel, sin aprobación.
    const directo = await hacer(panel, "gastos.registrar", { categoria: "software", descripcion: "Hecho en el panel", subtotal: 5, metodo: "efectivo" });
    expect(directo.ok && "datos" in directo).toBe(true);
  });

  it("la empresa la quita por tipo en Ajustes, y una máquina no puede quitársela sola", async () => {
    const maquina = ctxDe("agencia", admin.usuario, "mcp");
    // Pedido por MCP, el cambio mismo queda por confirmar y no cambia nada.
    expect(porConfirmar(await hacer(maquina, "aprobaciones.ajustar", { gastos: false }))).not.toBeNull();
    const ver = await hacer(maquina, "aprobaciones.ver", {});
    const grupos = (ver as { datos: { grupos: { id: string; pide_aprobacion: boolean }[] } }).datos.grupos;
    expect(grupos.every((g) => g.pide_aprobacion)).toBe(true);
    expect(grupos.map((g) => g.id)).toEqual(["gastos", "nomina", "igualas", "modulos"]);

    // El administrador la quita en el panel, solo para gastos.
    const nav = navegadorAgencia();
    await nav.entrar(admin);
    const pag = await (await nav.ir("/ajustes?s=aprobaciones")).text();
    expect(pag).toContain("Qué pide aprobación");
    expect(pag).not.toMatch(/100vh|min-width:\s*\d+px/);
    const r = await nav.enviar("/ajustes/aprobaciones", { nomina: "1", igualas: "1", modulos: "1" });
    expect(r.status).toBe(303);

    const g = await hacer(maquina, "gastos.registrar", { categoria: "software", descripcion: "Directo sin aprobación", subtotal: 9, metodo: "tarjeta" });
    expect(g.ok && "datos" in g).toBe(true);
    expect(porConfirmar(await hacer(maquina, "empleados.crear", { nombre: "Beto Ruiz", cedula: "8-222-333", salario_mensual: 800, fecha_ingreso: "2027-01-01" }))).not.toBeNull();

    // MCP lo dice en la lista de herramientas.
    const tl = await mcp(AG, llave, "tools/list");
    const desc = (n: string) => (tl.cuerpo!.result!.tools as unknown as { name: string; description: string }[]).find((t) => t.name === n)?.description ?? "";
    expect(desc("gastos_registrar")).not.toContain("SENSIBLE");
    expect(desc("empleados_crear")).toContain("SENSIBLE");
    expect(desc("aprobaciones_ajustar")).toContain("SENSIBLE");

    const bit = await dbDe("agencia").prepare("SELECT despues FROM bitacora WHERE accion = 'aprobaciones' ORDER BY id DESC LIMIT 1").first<{ despues: string }>();
    expect(JSON.parse(bit!.despues)).toMatchObject({ gastos: false, nomina: true });
    await hacer(ctxDe("agencia", admin.usuario), "aprobaciones.ajustar", { gastos: true });
  });
});
