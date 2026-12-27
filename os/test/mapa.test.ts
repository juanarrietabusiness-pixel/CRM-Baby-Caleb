import { describe, expect, it } from "vitest";
import { MAPA } from "../src/ui/mapa.gen";
import { BOTONES_APARTE, NO_SON_PANTALLAS, PANTALLAS } from "../src/ui/pantallas";
import { explicarPantalla, pantallaDe, rutaParaLlegar, rutaPermitida, todoElMapa } from "../src/ui/mapa";
import { buscarEnGuia } from "../src/ui/guia";
import { CATALOGO } from "../src/acciones/catalogo";
import { MODULOS } from "../src/nucleo/modulos";
import { leerEmpresa } from "../src/nucleo/empresa";
import { ejecutarAccion } from "../src/acciones/ejecutar";
import { conversar, type CerebroAgente } from "../src/agente/motor";
import { ctxDe, dbDe, instalar, navegadorAgencia, persona } from "./ayuda";

describe("el mapa del panel no deja nada sin explicar", () => {
  it("cada pantalla dice qué es y para qué sirve", () => {
    const explicadas = new Set([...PANTALLAS.map((p) => p.ruta), ...NO_SON_PANTALLAS]);
    const faltan = MAPA.filter((r) => r.metodo === "get" && !explicadas.has(r.ruta)).map((r) => `${r.ruta} (${r.archivo})`);
    expect(faltan, "Explíquelas en src/ui/pantallas.ts").toEqual([]);
    const existen = new Set(MAPA.map((r) => r.ruta));
    expect(PANTALLAS.filter((p) => !existen.has(p.ruta)).map((p) => p.ruta), "Ya no existen").toEqual([]);
    const modulos = new Set(MODULOS.map((m) => m.id));
    for (const p of PANTALLAS) expect(modulos.has(p.modulo), p.ruta).toBe(true);
  });

  it("cada botón dice qué hace y sale en alguna pantalla", () => {
    const acciones = new Map(CATALOGO.map((a) => [a.id, a]));
    const enPantalla = new Set(MAPA.flatMap((r) => (r.botones ?? []).map((b) => b.ruta)));
    const sinExplicar = MAPA.filter((r) => r.metodo !== "get" && !BOTONES_APARTE[r.ruta] && !r.acciones.some((id) => (acciones.get(id)?.descripcion.length ?? 0) > 15)).map((r) => r.ruta);
    expect(sinExplicar, "Una acción con descripción, o src/ui/pantallas.ts › BOTONES_APARTE").toEqual([]);
    expect(MAPA.filter((r) => r.metodo !== "get" && !enPantalla.has(r.ruta)).map((r) => r.ruta)).toEqual([]);
  });

  it("«Llévame ahí» siempre lleva a una pantalla de verdad", () => {
    for (const p of PANTALLAS) expect(pantallaDe(rutaParaLlegar(p)), p.ruta).toBeTruthy();
    expect(pantallaDe("/facturas/nueva")?.nombre).toBe("Nueva factura");
    expect(pantallaDe("/facturas/fac_123?x=1")?.nombre).toBe("Una factura");
  });
});

describe("el ayudante", () => {
  it("cada puesto ve solo lo que puede abrir, y nadie sale del panel", async () => {
    await instalar("agencia");
    const g = await persona("agencia", "gerencia", { con2fa: true });
    const v = await persona("agencia", "vendedor");
    const ctx = ctxDe("agencia", v.usuario);
    const emp = await leerEmpresa(ctx.db);
    const vende = { rol: "vendedor" as const, empresa: emp }, manda = { rol: "gerencia" as const, empresa: emp };
    expect(rutaPermitida("/contabilidad", vende)).toBeNull();
    expect(rutaPermitida("/ajustes/usuarios", vende)).toBeNull();
    expect(rutaPermitida("/bot/ensenar", vende)).toBeNull();
    expect(rutaPermitida("/ajustes/cuenta", vende)).toBe("/ajustes/cuenta");
    expect(rutaPermitida("/contabilidad", manda)).toBe("/contabilidad");
    for (const mala of ["https://otra.com", "//otra.com", "javascript:alert(1)", "/no-existe", "/mis-clientes"]) expect(rutaPermitida(mala, manda), mala).toBeNull();
    expect(explicarPantalla("/facturas/fac_1", manda)!.botones.map((b) => b.titulo).join()).toMatch(/nota de crédito/i);
    expect(todoElMapa(vende).length).toBeLessThan(todoElMapa(manda).length);
    expect(g.usuario.rol).toBe("gerencia");
  });

  it("encuentra lo que la gente pregunta, con sus palabras", async () => {
    await instalar("agencia");
    const g = await persona("agencia", "gerencia", { con2fa: true });
    const ctx = ctxDe("agencia", g.usuario);
    const emp = await leerEmpresa(ctx.db);
    const primeras = (t: string) => buscarEnGuia(t, { rol: "gerencia", empresa: emp }).resultados.slice(0, 3).map((x) => `${x.titulo} ${x.ruta}`).join(" | ");
    for (const [pregunta, debe] of [
      ["cómo cobro una factura", /cobro|pago/i],
      ["cambiar un precio", /precio/i],
      ["quién me debe", /debe/i],
      ["conectar whatsapp", /conexiones/],
      ["olvidé la contraseña", /contraseña|cuenta/i],
      ["mandar una factura por whatsapp", /factura/i],
      ["hacer nota de crédito", /factura ya emitida|crédito/i],
      ["apagar el bot", /bot/i],
      ["cerrar el mes", /mes/i],
      ["poner mi logo", /logo|marca|ajustes/i],
    ] as const) expect(primeras(pregunta), pregunta).toMatch(debe);
  });

  it("sin llave de IA contesta con la Guía y el botón para llegar; el buscador encuentra facturas y chats", async () => {
    await instalar("agencia");
    const g = await persona("agencia", "gerencia", { con2fa: true });
    const nav = navegadorAgencia();
    await nav.entrar(g);
    expect(await (await nav.ir("/")).text()).toContain("data-abrir-ayudante");
    const abre = await (await nav.ir("/ayudante?ruta=/facturas/nueva")).text();
    expect(abre).toContain("Nueva factura");
    expect(abre).toContain("Qué hace cada botón");
    const resp = await (await nav.enviar("/ayudante", { texto: "¿cómo creo un cliente?", ruta: "/" })).text();
    expect(resp).toContain("Llévame ahí");
    expect(resp).toContain("/contactos/nuevo");

    const ctx = ctxDe("agencia", g.usuario);
    const c = await ejecutarAccion(ctx, "contactos.crear", { nombre: "Zulema Quirós", nombre_confirmado: true, es_cliente: true });
    const id = (c as { datos: { id: string } }).datos.id;
    const f = await ejecutarAccion(ctx, "facturas.crear_borrador", { contacto_id: id, lineas: [{ descripcion: "Asesoría", cantidad: 1, precio: 5000 }] });
    expect(f.ok, JSON.stringify(f)).toBe(true);
    const halla = await (await nav.ir("/buscar?q=Zulema")).text();
    expect(halla).toContain(">Contactos<");
    expect(halla).toContain(">Facturas<");
    const mcp = await ejecutarAccion({ ...ctx, canal: "mcp" }, "buscar.todo", { texto: "Zulema" });
    expect(JSON.stringify(mcp)).toContain("/facturas/");
  });

  it("con IA sabe dónde está la persona y pone botones, solo a pantallas permitidas", async () => {
    await instalar("agencia");
    const v = await persona("agencia", "vendedor");
    const ctx = ctxDe("agencia", v.usuario);
    const emp = await leerEmpresa(ctx.db);
    let oyo = "";
    let con: boolean | undefined;
    const cerebro: CerebroAgente = {
      nombre: "prueba",
      async pensar(e) {
        oyo = e.historial.at(-1)!.texto;
        con = e.conBotones;
        if (e.pasos.length) return { texto: "Ahí mismo.", llamadas: [] };
        return { texto: "", llamadas: [{ id: "1", nombre: "mostrar_boton", argumentos: { ruta: "/facturas/nueva", texto: "Facturar" } }, { id: "2", nombre: "mostrar_boton", argumentos: { ruta: "/contabilidad", texto: "Libros" } }] };
      },
    };
    const r = await conversar(ctx, emp, { texto: "¿dónde facturo?", pantalla: "/contactos" }, cerebro);
    expect(oyo).toContain("Está en la pantalla «Clientes»");
    expect(con).toBe(true);
    expect(r.enlaces).toEqual([{ ruta: "/facturas/nueva", texto: "Facturar" }]);
    const guardado = await dbDe("agencia").prepare("SELECT texto FROM agente_mensajes WHERE hilo_id = ? AND autor = 'persona'").bind(r.hilo_id).first<{ texto: string }>();
    expect(guardado!.texto).toBe("¿dónde facturo?");
  });
});
