// Lo nuevo del puente del OS: varias líneas, la llave de cada contenedor, el
// formato del OS (número o LID) y el reinicio por imagen nueva.
import { describe, expect, it } from "vitest";
import { bearer, deParaElOs, entranteParaElOs, imagenCambio, jidParaEnviar, lineaDe, lineaValida, llaveDeContenedor, tokenEsApto } from "../src/comun";

describe("las líneas", () => {
  it("una línea es <slug>.<id del canal>, y nada más entra", () => {
    expect(lineaDe("agencia", "can_0123456789")).toBe("agencia.can_0123456789");
    expect(lineaValida("agencia.can_0123456789")).toBe(true);
    expect(lineaValida("baby-caleb.can_abcdefghjk")).toBe(true);
    for (const mala of ["", "agencia", "agencia.can_", "../agencia.can_0123456789", "Agencia.can_0123456789", "agencia.can_01234;drop", "agencia.usr_0123456789", null, undefined]) {
      expect(lineaValida(mala as string)).toBe(false);
    }
  });

  it("cada contenedor tiene su propia llave: no abre las rutas de otra línea", async () => {
    const a = await llaveDeContenedor("clave-del-puente-0123456789abcdef", "agencia.can_0123456789");
    const b = await llaveDeContenedor("clave-del-puente-0123456789abcdef", "demo.can_0123456789");
    const otra = await llaveDeContenedor("otra-clave-0123456789abcdef-xyz", "agencia.can_0123456789");
    expect(a).not.toBe(b);
    expect(a).not.toBe(otra);
    expect(a).toBe(await llaveDeContenedor("clave-del-puente-0123456789abcdef", "agencia.can_0123456789"));
    // Viaja en una cabecera hacia el contenedor: tiene que ser ASCII y larga.
    expect(tokenEsApto(a).apto).toBe(true);
  });

  it("la clave del OS va como Bearer y sin él no hay clave", () => {
    expect(bearer(new Request("https://x/", { headers: { authorization: "Bearer abc" } }))).toBe("abc");
    expect(bearer(new Request("https://x/", { headers: { authorization: "abc" } }))).toBe("");
    expect(bearer(new Request("https://x/"))).toBe("");
  });
});

describe("el formato del OS: número o LID", () => {
  it("prefiere el número de teléfono, sin el sufijo de dispositivo", () => {
    expect(deParaElOs(["123456789@lid", "50760000000:12@s.whatsapp.net"])).toBe("50760000000");
    expect(deParaElOs(["50760000000@s.whatsapp.net"])).toBe("50760000000");
  });

  it("si solo hay LID, lo marca: un LID no es un teléfono", () => {
    expect(deParaElOs(["123456789@lid"])).toBe("lid:123456789");
    expect(deParaElOs([null, undefined, "nada"])).toBeNull();
  });

  it("para enviar: número → chat de persona; lid: → el mismo chat LID", () => {
    expect(jidParaEnviar("50760000000")).toBe("50760000000@s.whatsapp.net");
    expect(jidParaEnviar("+507 6000-0000")).toBe("50760000000@s.whatsapp.net");
    expect(jidParaEnviar("lid:123456789")).toBe("123456789@lid");
    expect(jidParaEnviar("123456789@lid")).toBe("123456789@lid");
    expect(jidParaEnviar("12")).toBeNull();
    expect(jidParaEnviar("")).toBeNull();
    expect(jidParaEnviar("lid:")).toBeNull();
  });

  it("ida y vuelta: lo que el OS recibe es lo que sirve para contestar", () => {
    for (const jids of [["50760000000@s.whatsapp.net"], ["99887766@lid"]]) {
      const de = deParaElOs(jids)!;
      expect(jidParaEnviar(de)).toBe(jids[0]);
    }
  });
});

describe("la imagen nueva se toma sola, una vez", () => {
  it("reinicia solo cuando la imagen desplegada es otra", () => {
    expect(imagenCambio("aaa", "bbb")).toBe(true);
    expect(imagenCambio("aaa", "aaa")).toBe(false);
  });
  it("sin dato no adivina: ni en desarrollo ni con un contenedor de antes", () => {
    expect(imagenCambio("aaa", "dev")).toBe(false);
    expect(imagenCambio("aaa", undefined)).toBe(false);
    expect(imagenCambio(null, "bbb")).toBe(false);
  });
});

describe("lo que se le pasa al OS", () => {
  it("la foto o la nota de voz viaja con el mensaje", () => {
    const m = entranteParaElOs({ jids: ["50760000000@s.whatsapp.net"], id: "A1", texto: "", tipo: "audio", media: { clase: "audio", mime: "audio/ogg", base64: "AAAA" } }, false);
    expect(m).toEqual({ de: "50760000000", texto: "", id: "A1", adjunto: "audio", media: { mime: "audio/ogg", base64: "AAAA" } });
  });
  it("si no se pudo descargar, avisa que hubo un archivo, sin inventarlo", () => {
    const m = entranteParaElOs({ jids: ["50760000000@s.whatsapp.net"], id: "A2", tipo: "imagen" }, true);
    expect(m).toEqual({ de: "50760000000", texto: "", id: "A2", adjunto: "imagen", desdeMi: true });
    expect(entranteParaElOs({ jids: [], texto: "x" }, false)).toBeNull();
  });
});
