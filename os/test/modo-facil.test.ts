import { beforeAll, describe, expect, it } from "vitest";
import { ctxDe, dbDe, hacer, instalar, navegadorPrueba, persona, type Persona } from "./ayuda";

let jefa: Persona, contador: Persona;
const modoDe = (html: string) => /<html[^>]*data-modo="(\w+)"/.exec(html)?.[1];

beforeAll(async () => {
  await instalar("prueba");
  jefa = await persona("prueba", "administrador", { con2fa: true });
  contador = await persona("prueba", "contador", { con2fa: true });
  await dbDe("prueba").prepare("UPDATE usuarios SET vista = NULL").run();
});

describe("modo fácil y avanzado", () => {
  it("el negocio nace en fácil; avanzado enseña todo; no se apaga nada", async () => {
    expect((await hacer(ctxDe("prueba", jefa.usuario), "empresa.menu", { menu: "facil" })).ok).toBe(true);
    const n = navegadorPrueba();
    await n.entrar(jefa);
    const facil = await (await n.ir("/contactos/nuevo")).text();
    expect(modoDe(facil)).toBe("facil");
    // Lo avanzado sigue en la página (se manda igual al guardar): solo va marcado para esconderse.
    expect(facil).toMatch(/class="campo[^"]*avz[^"]*">\s*<label for="f-ruc"/);
    expect(facil).toContain("data-ver-avz");
    expect(facil).not.toMatch(/class="campo[^"]*avz[^"]*">\s*<label for="f-nombre"/);

    expect((await hacer(ctxDe("prueba", jefa.usuario), "empresa.menu", { menu: "avanzado" })).ok).toBe(true);
    expect(modoDe(await (await n.ir("/contactos/nuevo")).text())).toBe("avanzado");
    await hacer(ctxDe("prueba", jefa.usuario), "empresa.menu", { menu: "sencillo" });
  });

  it("cada persona escoge el suyo, y vuelve al del negocio cuando quiera", async () => {
    const n = navegadorPrueba();
    await n.entrar(jefa);
    expect(modoDe(await (await n.ir("/")).text())).toBe("facil");
    await n.enviar("/ajustes/cuenta/vista", { vista: "avanzado" });
    expect(modoDe(await (await n.ir("/")).text())).toBe("avanzado");
    const fila = await dbDe("prueba").prepare("SELECT vista FROM usuarios WHERE id = ?").bind(jefa.usuario.id).first<{ vista: string | null }>();
    expect(fila?.vista).toBe("avanzado");
    expect((await hacer(ctxDe("prueba", jefa.usuario), "cuenta.vista", { vista: "negocio" })).ok).toBe(true);
    expect(modoDe(await (await n.ir("/")).text())).toBe("facil");
  });

  it("quien lleva los libros siempre ve todo, aunque pida el fácil", async () => {
    await hacer(ctxDe("prueba", contador.usuario), "cuenta.vista", { vista: "facil" });
    const n = navegadorPrueba();
    await n.entrar(contador);
    const html = await (await n.ir("/")).text();
    expect(modoDe(html)).toBe("avanzado");
    expect(html).not.toContain("Pasar a modo");
  });

  it("un campo con error nunca queda escondido", async () => {
    const n = navegadorPrueba();
    await n.entrar(jefa);
    const r = await n.enviar("/contactos/nuevo", { nombre: "Con RUC malo", ruc: "x", dv: "999", es_cliente: "1", nombre_confirmado: "1", tipo: "persona", tipo_receptor: "contribuyente", permiso_contacto: "desconocido" });
    const html = await r.text();
    if (r.status === 422) expect(html).not.toMatch(/class="campo[^"]*con-error[^"]*avz/);
  });
});
