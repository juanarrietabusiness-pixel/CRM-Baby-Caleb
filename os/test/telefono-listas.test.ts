import { beforeAll, describe, expect, it } from "vitest";
import { ctxDe, hacer, instalar, navegadorPrueba, persona, unico, type Persona } from "./ayuda";

let jefa: Persona;
beforeAll(async () => {
  await instalar("prueba");
  jefa = await persona("prueba", "administrador", { con2fa: true });
  await hacer(ctxDe("prueba", jefa.usuario), "contactos.crear", { nombre: unico("Lista "), es_cliente: true, nombre_confirmado: true });
});

describe("listas en el teléfono", () => {
  it("cada registro lleva su nombre y su cifra en el primer renglón", async () => {
    const n = navegadorPrueba();
    await n.entrar(jefa);
    const html = await (await n.ir("/contactos")).text();
    expect(html).toMatch(/<td data-label=""><a class="fila-enlace"/);
    expect(html).toMatch(/<td data-label="Debe" class="[^"]*tc-der/);
  });
});
