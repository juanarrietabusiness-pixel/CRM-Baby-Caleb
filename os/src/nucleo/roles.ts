/**
 * Roles fijos. Un rol por persona. Pocos y claros, como pide la regla 7 de
 * facturas y pagos: Vendedor, Caja, Contador, Gerencia, Administrador y Agente.
 */
export const ROLES = ["vendedor", "caja", "contador", "gerencia", "administrador", "agente"] as const;
export type Rol = (typeof ROLES)[number];

export const NOMBRE_ROL: Record<Rol, string> = {
  vendedor: "Vendedor(a)",
  caja: "Caja",
  contador: "Contador(a)",
  gerencia: "Gerencia",
  administrador: "Administrador(a)",
  agente: "Agente (IA)",
};

export const DESCRIPCION_ROL: Record<Rol, string> = {
  vendedor: "Atiende clientes, arma cotizaciones y ventas. Descuentos hasta su tope.",
  caja: "Registra y valida cobros. Ve todas las ventas.",
  contador: "Ve facturas, gastos y reportes. No vende ni cobra.",
  gerencia: "Ve todo, aprueba lo sensible y los descuentos grandes.",
  administrador: "Todo lo de Gerencia, más usuarios, módulos y ajustes del sistema.",
  agente: "La IA. Entra solo por llave; lo sensible que pida espera a una persona.",
};

/** Grupos de uso frecuente para declarar quién puede hacer una acción. */
export const TODOS: readonly Rol[] = ROLES;
export const PERSONAS: readonly Rol[] = ["vendedor", "caja", "contador", "gerencia", "administrador"];
export const OPERAN: readonly Rol[] = ["vendedor", "caja", "gerencia", "administrador", "agente"];
export const MANDAN: readonly Rol[] = ["gerencia", "administrador"];
export const ADMIN: readonly Rol[] = ["administrador"];
export const MANDAN_Y_AGENTE: readonly Rol[] = ["gerencia", "administrador", "agente"];

/** Roles que deben tener 2FA para entrar. */
export const EXIGEN_2FA: readonly Rol[] = ["gerencia", "administrador"];

export const esRol = (x: unknown): x is Rol => typeof x === "string" && (ROLES as readonly string[]).includes(x);
