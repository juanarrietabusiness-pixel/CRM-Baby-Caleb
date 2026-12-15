import { describe, expect, it } from "vitest";
import { dbDe, instalar, navegadorAgencia, persona } from "./ayuda";

describe("el panel, de punta a punta", () => {
  it("crea un cliente y un servicio desde los formularios, y los encuentra con Ctrl K", async () => {
    await instalar("agencia");
    const g = await persona("agencia", "gerencia", { con2fa: true });
    const nav = navegadorAgencia();
    await nav.entrar(g);

    const c = await nav.enviar("/contactos/nuevo", { tipo: "empresa", nombre: "Cliente Ejemplo S.A.", celular: "6555-0000", correo: "", es_cliente: "1", nombre_confirmado: "1", etiquetas: "iguala, vip" });
    expect(c.status).toBe(303);
    const ficha = await (await nav.ir(c.headers.get("location")!)).text();
    expect(ficha).toContain("Cliente Ejemplo S.A.");
    expect(ficha).toContain("Notas y actividades");

    const s = await nav.enviar("/articulos/nuevo", { tipo: "iguala", nombre: "Iguala mensual de contenido", precio: "450.00", impuesto: "itbms7", periodicidad: "mensual" });
    expect(s.status).toBe(303);

    const busca = await (await nav.ir("/buscar?q=Ejemplo")).text();
    expect(busca).toContain("Cliente Ejemplo S.A.");
    const busca2 = await (await nav.ir("/buscar?q=Iguala")).text();
    expect(busca2).toContain("Iguala mensual de contenido");

    const csv = await nav.ir("/contactos/descargar?f=clientes");
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(await csv.text()).toContain("Cliente Ejemplo S.A.");
  });

  it("un formulario con error vuelve con el error y lo escrito, sin perder nada", async () => {
    await instalar("agencia");
    const g = await persona("agencia", "gerencia", { con2fa: true });
    const nav = navegadorAgencia();
    await nav.entrar(g);
    const r = await nav.enviar("/contactos/nuevo", { nombre: "Pedro", celular: "12", es_cliente: "1", nombre_confirmado: "1" });
    expect(r.status).toBe(422);
    const t = await r.text();
    expect(t).toContain("celular");
    expect(t).toContain('value="Pedro"');
  });

  it("la nota del hilo queda con el nombre de quien la escribió", async () => {
    await instalar("agencia");
    const v = await persona("agencia", "vendedor");
    const nav = navegadorAgencia();
    await nav.entrar(v);
    const c = await nav.enviar("/contactos/nuevo", { nombre: "Cliente Hilo", nombre_confirmado: "1" });
    const ruta = c.headers.get("location")!;
    const id = ruta.split("/").pop()!;
    await nav.enviar("/notas", { entidad: "contacto", entidad_id: id, texto: "Llamar el lunes", tipo: "tarea", vence: "2027-01-04", volver: ruta });
    const f = await dbDe("agencia").prepare("SELECT quien, tipo FROM notas_actividades WHERE entidad_id = ?").bind(id).first<{ quien: string; tipo: string }>();
    expect(f).toEqual({ quien: v.usuario.nombre, tipo: "tarea" });
    expect(await (await nav.ir("/")).text()).toContain("Llamar el lunes");
  });

  it("las pantallas principales responden en el teléfono y en la computadora", async () => {
    await instalar("agencia");
    const a = await persona("agencia", "administrador", { con2fa: true });
    const nav = navegadorAgencia();
    await nav.entrar(a);
    for (const ruta of ["/", "/guia", "/contactos", "/contactos?vista=tablero", "/contactos/listas", "/contactos/nuevo", "/articulos", "/articulos/nuevo", "/ajustes", "/ajustes?app=ventas", "/ajustes/usuarios", "/ajustes/cuenta", "/ajustes/por-confirmar", "/ajustes/bitacora", "/ajustes/bitacora?vista=accesos", "/ajustes/respaldos", "/asistente", "/asistente?paso=5"]) {
      const r = await nav.ir(ruta);
      expect(r.status, ruta).toBe(200);
      const t = await r.text();
      expect(t, ruta).toContain('name="viewport"');
      expect(t, ruta).not.toMatch(/100vh|min-width:\s*\d+px/);
    }
  });
});
