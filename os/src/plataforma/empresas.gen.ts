// GENERADO por scripts/config.mjs desde empresas.json — no lo edites a mano.
export interface EmpresaRegistrada {
  slug: string;
  d1: string;
  r2: string;
  hosts: string[];
  etapa: "canario" | "general";
  /** La empresa que alquila el sistema: solo ella ve «Mis clientes». */
  plataforma: boolean;
  /** De la agencia misma (pruebas, demostración): no es un cliente que atender. */
  propia: boolean;
}

export const EMPRESAS: readonly EmpresaRegistrada[] = [
  {
    "slug": "agencia",
    "d1": "DB_AGENCIA",
    "r2": "ARCHIVOS_AGENCIA",
    "hosts": [
      "agenciacrm.juancitoads.com"
    ],
    "etapa": "general",
    "plataforma": true,
    "propia": false
  },
  {
    "slug": "prueba",
    "d1": "DB_PRUEBA",
    "r2": "ARCHIVOS_PRUEBA",
    "hosts": [
      "pruebacrm.juancitoads.com"
    ],
    "etapa": "canario",
    "plataforma": false,
    "propia": true
  },
  {
    "slug": "demo",
    "d1": "DB_DEMO",
    "r2": "ARCHIVOS_DEMO",
    "hosts": [
      "democrm.juancitoads.com"
    ],
    "etapa": "general",
    "plataforma": false,
    "propia": true
  }
];
