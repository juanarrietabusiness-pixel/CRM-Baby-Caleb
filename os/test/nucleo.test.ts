import { describe, expect, it } from "vitest";
import { ctxDe, dbDe, hacer, persona } from "./ayuda";
import { NUMERO_TOMADO, subirContador } from "../src/nucleo/secuencias";
import { exigirPeriodoAbierto, periodoAbierto } from "../src/nucleo/empresa";
import { aCentavos, formatoDinero, impuestoDe } from "../src/nucleo/dinero";
import { normalizarCelular } from "../src/nucleo/formatos";

describe("secuencias sin huecos", () => {
  it("diez artículos a la vez reciben ART-0001…ART-0010, sin repetir ni saltar", async () => {
    const admin = await persona("agencia", "administrador");
    const ctx = ctxDe("agencia", admin.usuario);
    const rs = await Promise.all(
      Array.from({ length: 10 }, (_, i) => hacer(ctx, "articulos.crear", { nombre: `Servicio ${i}`, tipo: "servicio", precio: "10" })),
    );
    expect(rs.every((r) => r.ok)).toBe(true);
    const codigos = (await dbDe("agencia").prepare("SELECT codigo FROM articulos ORDER BY codigo").all<{ codigo: string }>()).results.map((x) => x.codigo);
    expect(codigos).toEqual(Array.from({ length: 10 }, (_, i) => `ART-${String(i + 1).padStart(4, "0")}`));
  });

  it("si el documento falla, el número no se gasta (el batch se deshace entero)", async () => {
    const db = dbDe("prueba");
    const antes = (await db.prepare("SELECT siguiente FROM secuencias WHERE serie = 'articulo'").first<{ siguiente: number }>())!.siguiente;
    await expect(
      db.batch([
        subirContador(db, "articulo"),
        // tipo inválido: viola el CHECK y hace fallar la transacción.
        db.prepare(`INSERT INTO articulos (id, codigo, nombre, tipo, precio, creado_en, actualizado_en) VALUES ('x', ${NUMERO_TOMADO}, 'malo', 'nada', 1, 0, 0)`).bind("articulo"),
      ]),
    ).rejects.toThrow();
    const despues = (await db.prepare("SELECT siguiente FROM secuencias WHERE serie = 'articulo'").first<{ siguiente: number }>())!.siguiente;
    expect(despues).toBe(antes);
  });
});

describe("bitácora y candado de fechas", () => {
  it("la bitácora no se edita ni se borra", async () => {
    const admin = await persona("agencia", "administrador");
    await hacer(ctxDe("agencia", admin.usuario), "contactos.crear", { nombre: "Cliente Bitácora" });
    const db = dbDe("agencia");
    const f = await db.prepare("SELECT id FROM bitacora ORDER BY id DESC LIMIT 1").first<{ id: number }>();
    expect(f).toBeTruthy();
    await expect(db.prepare("UPDATE bitacora SET accion = 'otra' WHERE id = ?").bind(f!.id).run()).rejects.toThrow();
    await expect(db.prepare("DELETE FROM bitacora WHERE id = ?").bind(f!.id).run()).rejects.toThrow();
  });

  it("cada cambio queda con quién, por dónde, antes y después", async () => {
    const admin = await persona("agencia", "administrador");
    const ctx = ctxDe("agencia", admin.usuario);
    const r = await hacer(ctx, "contactos.crear", { nombre: "Ana Pérez", celular: "6000-1111" });
    const id = (r as { datos: { id: string } }).datos.id;
    await hacer(ctx, "contactos.actualizar", { id, nombre: "Ana María Pérez" });
    const f = await dbDe("agencia").prepare("SELECT * FROM bitacora WHERE entidad = 'contacto' AND entidad_id = ? AND accion = 'actualizado'").bind(id).first<{ quien: string; canal: string; antes: string; despues: string }>();
    expect(f?.canal).toBe("panel");
    expect(f?.quien).toBe(admin.usuario.nombre);
    expect(JSON.parse(f!.antes)).toEqual({ nombre: "Ana Pérez" });
    expect(JSON.parse(f!.despues)).toEqual({ nombre: "Ana María Pérez" });
  });

  it("con fecha de bloqueo, lo de ese periodo ya no se toca", () => {
    const e = { fecha_bloqueo: "2026-01-31" };
    expect(periodoAbierto(e, "2026-01-15")).toBe(false);
    expect(periodoAbierto(e, "2026-02-01")).toBe(true);
    expect(() => exigirPeriodoAbierto(e, "2026-01-31")).toThrow(/cerrado/);
    expect(periodoAbierto({ fecha_bloqueo: null }, "2020-01-01")).toBe(true);
  });
});

describe("dinero y formatos", () => {
  it("centavos exactos, ITBMS redondeado y celulares de Panamá", () => {
    expect(aCentavos("1,250.50")).toBe(125050);
    expect(aCentavos("25,5")).toBe(2550);
    expect(aCentavos("abc")).toBeNull();
    expect(formatoDinero(125050)).toBe("$1,250.50");
    expect(impuestoDe(1999, "itbms7")).toBe(140);
    expect(impuestoDe(1999, "exento")).toBe(0);
    expect(normalizarCelular("6000-1111")).toBe("50760001111");
    expect(normalizarCelular("+507 6000 1111")).toBe("50760001111");
  });
});
