import { describe, expect, it } from "vitest";
import { TAREAS } from "../src/ui/guia";
import { CATALOGO } from "../src/acciones/catalogo";
import { nombreMcp } from "../src/acciones/registro";
import { MODULOS } from "../src/nucleo/modulos";

describe("la Guía", () => {
  it("cada tarea apunta a una herramienta MCP que existe y a un módulo real", () => {
    const herramientas = new Set(CATALOGO.map((a) => nombreMcp(a.id)));
    const modulos = new Set(MODULOS.map((m) => m.id));
    for (const t of TAREAS) {
      if (t.herramienta) expect(herramientas.has(t.herramienta), `${t.titulo} → ${t.herramienta}`).toBe(true);
      expect(modulos.has(t.modulo), `${t.titulo} → ${t.modulo}`).toBe(true);
    }
  });
});
