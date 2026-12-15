import { describe, expect, it } from "vitest";
import { E, agencia, ctxDe, dbDe, hacer, persona } from "./ayuda";
import { hacerRespaldo, leerRespaldo, restaurar, volcar } from "../src/plataforma/respaldos";

describe("respaldos", () => {
  it("respalda, lo lee de vuelta y lo puede restaurar en una base vacía", async () => {
    const admin = await persona("agencia", "administrador");
    const ctx = ctxDe("agencia", admin.usuario);
    await hacer(ctx, "contactos.crear", { nombre: "Cliente a respaldar", celular: "6999-0000" });
    const r = await hacerRespaldo(E, agencia, Date.now());
    expect(r.verificado).toBe(true);
    const v = await leerRespaldo(E, r.clave_r2);
    expect(v?.tablas.contactos?.some((c) => (c as { nombre: string }).nombre === "Cliente a respaldar")).toBe(true);

    // Restaurar en la base de prueba (vacía de contactos).
    const destino = dbDe("prueba");
    await restaurar(destino, v!);
    const n = await destino.prepare("SELECT COUNT(*) AS n FROM contactos WHERE nombre = 'Cliente a respaldar'").first<{ n: number }>();
    expect(n?.n).toBe(1);
    const otra = await volcar(destino, "prueba", Date.now());
    expect(otra.tablas.usuarios?.length).toBeGreaterThan(0);
  });
});
