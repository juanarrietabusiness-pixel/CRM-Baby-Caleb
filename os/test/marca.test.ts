import { beforeAll, describe, expect, it } from "vitest";
import { ctxDe, dbDe, hacer, instalar, mcp, navegadorAgencia, persona, type Navegador, type Persona } from "./ayuda";
import { paletaDePixeles, paletaDeSvg, pixelesDeBase64, pixelesDePng } from "../src/nucleo/paleta";

const AG = "https://agencia.juancitoads.com";

/** Píxeles RGBA de prueba: n de cada color. */
function pixeles(partes: [number[], number][]): Uint8Array {
  const out: number[] = [];
  for (const [rgba, n] of partes) for (let i = 0; i < n; i++) out.push(...rgba);
  return Uint8Array.from(out);
}

/** Un PNG RGBA de verdad (deflate con CompressionStream), con filtros distintos por fila. */
async function png(ancho: number, alto: number, color: (x: number, y: number) => number[]): Promise<Uint8Array> {
  const filas: number[] = [];
  for (let y = 0; y < alto; y++) {
    const filtro = y % 3 === 0 ? 0 : y % 3 === 1 ? 1 : 2;
    filas.push(filtro);
    for (let x = 0; x < ancho; x++) {
      const px = color(x, y);
      const izq = x > 0 ? color(x - 1, y) : [0, 0, 0, 0];
      const arr = y > 0 ? color(x, y - 1) : [0, 0, 0, 0];
      for (let k = 0; k < 4; k++) filas.push(filtro === 0 ? px[k]! : ((px[k]! - (filtro === 1 ? izq[k]! : arr[k]!)) & 255));
    }
  }
  const comprimido = new Uint8Array(await new Response(new Blob([Uint8Array.from(filas)]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  const trozo = (nombre: string, cuerpo: Uint8Array) => {
    const b = new Uint8Array(12 + cuerpo.length);
    const v = new DataView(b.buffer);
    v.setUint32(0, cuerpo.length);
    b.set([...nombre].map((ch) => ch.charCodeAt(0)), 4);
    b.set(cuerpo, 8);
    return b; // el CRC no se revisa al leer
  };
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, ancho);
  new DataView(ihdr.buffer).setUint32(4, alto);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const partes = [Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), trozo("IHDR", ihdr), trozo("IDAT", comprimido), trozo("IEND", new Uint8Array())];
  return new Uint8Array(await new Blob(partes).arrayBuffer());
}

// Un logo de prueba: fondo blanco, una franja naranja y letras negras.
const NARANJA = [228, 87, 46, 255];
const logoDePrueba = (x: number, y: number) => (y < 10 ? NARANJA : x < 6 ? [10, 10, 12, 255] : [255, 255, 255, 255]);

describe("los colores de un logo (sin base de datos)", () => {
  it("de píxeles: el fondo blanco no cuenta, el negro no es principal y el color sí", () => {
    const p = paletaDePixeles(pixeles([[[255, 255, 255, 255], 600], [NARANJA, 300], [[12, 12, 12, 255], 100], [[0, 0, 0, 0], 500]]));
    expect(p.propuesto).toBe("#E4572E");
    expect(p.colores).toContain("#E4572E");
    expect(p.colores.some((c) => c === "#FFFFFF")).toBe(false);
  });

  it("un logo solo blanco y negro no propone color principal", () => {
    const p = paletaDePixeles(pixeles([[[255, 255, 255, 255], 500], [[0, 0, 0, 255], 500]]));
    expect(p.propuesto).toBeNull();
    expect(p.colores).toEqual(["#000000"]);
  });

  it("lee un PNG de verdad (con filtros) y un SVG", async () => {
    const px = await pixelesDePng(await png(20, 30, logoDePrueba));
    expect(px).not.toBeNull();
    expect(px!.length).toBe(20 * 30 * 4);
    expect(paletaDePixeles(px!).propuesto).toBe("#E4572E");
    expect(paletaDeSvg('<svg><path fill="#1e90ff"/><path fill="#1E90FF"/><text style="fill:rgb(5,13,31)"/><rect fill="#fff"/></svg>').propuesto).toBe("#1E90FF");
    expect(await pixelesDePng(new Uint8Array([1, 2, 3]))).toBeNull();
  });

  it("los píxeles del navegador se aceptan solo si son razonables", () => {
    expect(pixelesDeBase64(btoa("\x00\x00\x00\xff"))).toHaveLength(4);
    expect(pixelesDeBase64("no es base64!")).toBeNull();
    expect(pixelesDeBase64(btoa("abc"))).toBeNull();
    expect(pixelesDeBase64("A".repeat(60_000))).toBeNull();
  });
});

describe("subir el logo propone el color del panel; la persona decide", () => {
  let admin: Persona;
  let llave = "";
  let nav: Navegador;

  beforeAll(async () => {
    await instalar("agencia");
    admin = await persona("agencia", "administrador", { con2fa: true });
    const k = await hacer(ctxDe("agencia", admin.usuario), "llaves.crear", { nombre: "Claude" });
    if (!k.ok || !("datos" in k)) throw new Error("no se creó la llave");
    llave = (k.datos as { llave: string }).llave;
    nav = navegadorAgencia();
    await nav.entrar(admin);
  });

  it("sin JavaScript: el servidor lee el PNG al subirlo, guarda la propuesta y no cambia el color", async () => {
    const antes = (await dbDe("agencia").prepare("SELECT color_acento FROM empresa WHERE id = 1").first<{ color_acento: string }>())!.color_acento;
    const f = new FormData();
    f.set("color_acento", antes);
    f.set("logo", new File([await png(20, 30, logoDePrueba)], "logo.png", { type: "image/png" }));
    const r = await nav.ir("/ajustes/marca", { method: "POST", body: f });
    expect(r.status).toBe(303);
    const e = (await dbDe("agencia").prepare("SELECT color_acento, ajustes FROM empresa WHERE id = 1").first<{ color_acento: string; ajustes: string }>())!;
    expect(e.color_acento).toBe(antes);
    expect(JSON.parse(e.ajustes).marca).toMatchObject({ propuesto: "#E4572E" });
    // La pantalla lo propone, con una muestra por color.
    const pantalla = await (await nav.ir("/ajustes")).text();
    expect(pantalla).toContain("Colores de su logo");
    expect(pantalla).toContain('value="#E4572E"');
  });

  it("con JavaScript: los píxeles del navegador dan la propuesta antes de guardar", async () => {
    const px = pixeles([[[255, 255, 255, 255], 2000], [[30, 144, 255, 255], 1500], [[0, 0, 0, 0], 596]]);
    const r = await nav.enviar("/ajustes/marca/colores", { pixeles: btoa(String.fromCharCode(...px)) });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ propuesto: "#1E90FF" });
    expect((await nav.enviar("/ajustes/marca/colores", { pixeles: "esto no es base64!" })).status).toBe(422);
  });

  it("por MCP: ver los colores y usar el propuesto; un color que no es del logo se rechaza", async () => {
    const v = await mcp(AG, llave, "tools/call", { name: "marca_colores_del_logo", arguments: {} });
    expect(v.cuerpo?.result?.isError).not.toBe(true);
    expect(v.cuerpo?.result?.content?.[0]?.text).toContain("#E4572E");
    const malo = await mcp(AG, llave, "tools/call", { name: "marca_usar_color_del_logo", arguments: { color: "#123456" } });
    expect(malo.cuerpo?.result?.isError).toBe(true);
    const u = await mcp(AG, llave, "tools/call", { name: "marca_usar_color_del_logo", arguments: {} });
    expect(u.cuerpo?.result?.isError).not.toBe(true);
    expect((await dbDe("agencia").prepare("SELECT color_acento FROM empresa WHERE id = 1").first<{ color_acento: string }>())!.color_acento).toBe("#E4572E");
  });

  it("en el panel: tocar una muestra lo pone, y el asistente también ofrece los colores", async () => {
    const r = await nav.enviar("/ajustes/marca/usar", { color: "#E4572E", volver: "/asistente?paso=2" });
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("/asistente?paso=2");
    const paso2 = await (await nav.ir("/asistente?paso=2")).text();
    expect(paso2).toContain("data-colores-logo");
    expect(paso2).toContain("El panel ya usa el que proponemos");
  });
});
