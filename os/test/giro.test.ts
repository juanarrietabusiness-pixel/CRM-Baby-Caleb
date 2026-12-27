import { describe, expect, it } from "vitest";
import { ctxDe, hacer, instalar, mcp, navegadorAgencia, persona } from "./ayuda";
import { leerEmpresa } from "../src/nucleo/empresa";
import { modulosDe } from "../src/nucleo/modulos";
import { TAREAS } from "../src/ui/guia";
import { cabeEnModo, decir } from "../src/nucleo/giro";
import { datosVivos } from "../src/bot/motor";
import { sistema, contexto } from "../src/bot/cerebro";

/**
 * Cada negocio ve solo lo suyo. Estas pruebas recorren las pantallas, la Guía
 * y las herramientas de verdad: si alguien agrega un texto que nombra lo que
 * el negocio no vende, se cae aquí.
 */
const PROHIBIDO = { productos: /\b(servicios?|igualas?)\b/i, servicios: /\b(productos?|inventarios?|existencias?|bodegas?|mercanc[ií]a|env[ií]os|kits?)\b/i } as const;
/** Aquí sí se nombran los tres giros: es donde se escoge. */
const ESCOGER = /empresa_(ver_)?cambi(o_de|ar)_modo|empresa_ver$/;

const texto = (html: string): string => {
  const cuerpo = html.replace(/<(script|style|svg|template)[\s\S]*?<\/\1>/g, " ");
  const atributos = [...cuerpo.matchAll(/(?:placeholder|aria-label|title)="([^"]*)"/g)].map((m) => m[1]);
  return `${atributos.join(" | ")} ${cuerpo.replace(/<[^>]+>/g, " | ")}`.replace(/&[a-z#0-9]+;/g, " ").replace(/\s+/g, " ");
};
const alrededor = (t: string, r: RegExp): string => {
  const i = t.search(r);
  return i < 0 ? "" : `…${t.slice(Math.max(0, i - 70), i + 70)}…`;
};

describe("cada negocio ve solo lo suyo", () => {
  it("el menú, la Guía y los módulos hablan como el negocio", () => {
    for (const modo of ["productos", "servicios"] as const) {
      for (const m of modulosDe(modo)) {
        expect(`${m.nombre} ${m.descripcion} ${m.menu.map((x) => x.etiqueta).join(" ")}`, m.id).not.toMatch(PROHIBIDO[modo]);
      }
      const requiereProductos = new Set(["inventario", "compras", "envios"]);
      for (const t of TAREAS) {
        if (!cabeEnModo(t.solo, modo) || (modo === "servicios" && requiereProductos.has(t.modulo)) || t.herramienta?.includes("modo")) continue;
        expect(decir(modo, `${t.titulo} · ${t.como}`), t.titulo).not.toMatch(PROHIBIDO[modo]);
      }
    }
  });

  it("las pantallas y las herramientas, de punta a punta, en los dos giros", async () => {
    await instalar("agencia");
    const admin = await persona("agencia", "administrador", { con2fa: true });
    const ctx = ctxDe("agencia", admin.usuario);
    const llave = ((await hacer(ctx, "llaves.crear", { nombre: "giro" })) as { datos: { llave: string } }).datos.llave;
    for (const m of modulosDe("ambos")) if (!m.fijo) await hacer(ctx, "modulos.cambiar", { modulo: m.id, encendido: true });
    const nav = navegadorAgencia();
    await nav.entrar(admin);
    const rutas = ["/", "/articulos", "/articulos/nuevo", "/ventas", "/ventas/nueva", "/facturas", "/facturas/nueva", "/facturas/repetir", "/cobros", "/contactos", "/contactos/nuevo", "/gastos/nuevo", "/conversaciones", "/bot", "/conocimiento", "/conocimiento/nueva", "/conocimiento/reglas", "/conocimiento/banco", "/ajustes?app=articulos", "/ajustes?app=ventas", "/ajustes/conexiones", "/ajustes", "/ajustes/por-confirmar", "/guia", "/web", "/web/ajustes", "/marketing", "/estadisticas", "/dinero", "/contabilidad", "/contabilidad/cuentas", "/agente", "/oportunidades", "/buscar?q=crear"];
    const fallas: string[] = [];
    for (const modo of ["productos", "servicios"] as const) {
      expect((await hacer(ctx, "empresa.cambiar_modo", { modo })).ok).toBe(true);
      for (const r of rutas) {
        const p = await nav.ir(r);
        if (p.status !== 200) { fallas.push(`${modo} ${r}: ${p.status}`); continue; }
        const t = texto(await p.text());
        const limpio = r === "/ajustes" ? t.replace(/Solo servicios|Solo productos|Productos y servicios/g, "") : t;
        const x = alrededor(limpio, PROHIBIDO[modo]);
        if (x) fallas.push(`${modo} ${r}: ${x}`);
      }
      const lista = await mcp("https://agencia.juancitoads.com", llave, "tools/list");
      for (const h of lista.cuerpo!.result!.tools! as { name: string; title?: string; description?: string }[]) {
        if (ESCOGER.test(h.name)) continue;
        const x = alrededor(`${h.title} · ${h.description}`, PROHIBIDO[modo]);
        if (x) fallas.push(`${modo} MCP ${h.name}: ${x}`);
      }
    }
    await hacer(ctx, "empresa.cambiar_modo", { modo: "ambos" });
    expect(fallas).toEqual([]);
  }, 120_000);

  it("al cambiar de giro dice qué se esconde; lo que ya no se vende no se ofrece ni se convierte", async () => {
    const admin = await persona("agencia", "administrador", { con2fa: true });
    const ctx = ctxDe("agencia", admin.usuario);
    await hacer(ctx, "empresa.cambiar_modo", { modo: "ambos" });
    const taza = ((await hacer(ctx, "articulos.crear", { nombre: "Taza azul grande", tipo: "producto", precio: 5 })) as { datos: { id: string } }).datos;
    await hacer(ctx, "articulos.crear", { nombre: "Diseño de taza azul", tipo: "servicio", precio: 25 });
    const v = ((await hacer(ctx, "empresa.ver_cambio_de_modo", { modo: "servicios" })) as { datos: { se_esconde: string[]; articulos_fuera: number; ejemplos: string[] } }).datos;
    expect(v.se_esconde).toContain("Productos y kits");
    expect(v.articulos_fuera).toBe(1);
    expect(v.ejemplos).toEqual(["Taza azul grande"]);

    const nav = navegadorAgencia();
    await nav.entrar(admin);
    // Desde el panel no cambia hasta que la persona diga que sí.
    const r = await nav.enviar("/ajustes/modo", { modo: "servicios" });
    expect(r.headers.get("location") ?? "").toContain("/ajustes/modo?a=servicios");
    expect((await leerEmpresa(ctx.db)).modo).toBe("ambos");
    await nav.enviar("/ajustes/modo", { modo: "servicios", seguro: "1" });
    expect((await leerEmpresa(ctx.db)).modo).toBe("servicios");

    const { datos, resto } = await datosVivos(ctx.db, "¿Cuánto cuesta la taza azul?", [], false, "servicios");
    expect([...datos, ...resto].map((d) => d.nombre)).toEqual(["Diseño de taza azul"]);
    // Guardar la ficha vieja no la convierte en servicio.
    expect(((await hacer(ctx, "articulos.actualizar", { id: taza.id, tipo: "producto", nombre: "Taza azul" })) as { datos: { tipo: string } }).datos.tipo).toBe("producto");
    expect(await (await nav.ir(`/articulos/${taza.id}`)).text()).toContain("ahora vende solo servicios");

    await hacer(ctx, "empresa.cambiar_modo", { modo: "productos" });
    expect((await nav.ir("/igualas")).status).toBe(404);
    expect((await hacer(ctx, "igualas.buscar", {})).ok).toBe(false);
    await hacer(ctx, "empresa.cambiar_modo", { modo: "ambos" });
  });

  it("al bot se le dice qué vende el negocio", () => {
    const base = { empresa: "X", descripcion: "", trato: "usted" as const, historial: [], pregunta: "?", fichas: [], datos: [{ articulo_id: "a", nombre: "Cosa", tipo: "servicio", precio: 100, con_impuesto: 107, disponible: true }], siempre: [], pasarSi: [] };
    expect(sistema({ ...base, modo: "productos" })).toContain("vende solo productos");
    expect(sistema({ ...base, modo: "servicios" })).toContain("vende solo servicios");
    expect(contexto({ ...base, modo: "servicios" })).not.toContain("disponible");
  });
});
