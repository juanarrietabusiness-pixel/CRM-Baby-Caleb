// GENERADO por scripts/config.mjs desde empresas.json — no lo edites a mano.
export interface EmpresaRegistrada {
  slug: string;
  d1: string;
  r2: string;
  hosts: string[];
  etapa: "canario" | "general";
}

export const EMPRESAS: readonly EmpresaRegistrada[] = [
  {
    "slug": "agencia",
    "d1": "DB_AGENCIA",
    "r2": "ARCHIVOS_AGENCIA",
    "hosts": [
      "agenciacrm.juancitoads.com"
    ],
    "etapa": "general"
  },
  {
    "slug": "prueba",
    "d1": "DB_PRUEBA",
    "r2": "ARCHIVOS_PRUEBA",
    "hosts": [
      "pruebacrm.juancitoads.com"
    ],
    "etapa": "canario"
  },
  {
    "slug": "demo",
    "d1": "DB_DEMO",
    "r2": "ARCHIVOS_DEMO",
    "hosts": [
      "democrm.juancitoads.com"
    ],
    "etapa": "general"
  }
];
