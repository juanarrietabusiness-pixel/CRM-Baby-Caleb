/** Un error que se le puede enseñar a la persona tal cual (en español sencillo). */
export class ErrorUsuario extends Error {
  constructor(
    message: string,
    public codigo: "invalido" | "no_encontrado" | "prohibido" | "conflicto" | "apagado" | "bloqueado" = "invalido",
  ) {
    super(message);
    this.name = "ErrorUsuario";
  }
  get status(): number {
    return { invalido: 400, no_encontrado: 404, prohibido: 403, conflicto: 409, apagado: 404, bloqueado: 423 }[this.codigo];
  }
}
