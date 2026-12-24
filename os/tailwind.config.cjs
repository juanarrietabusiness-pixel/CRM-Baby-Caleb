/** Tailwind solo aporta utilidades de maquetación; los colores son los tokens de src/ui/estilos.css. */
module.exports = {
  content: ["./src/**/*.ts", "./public/os.js"],
  // Clases que se arman con una variable (`ins-${tono}`): Tailwind no las ve en el código.
  safelist: ["ins-acento", "ins-ok", "ins-warn", "ins-bad", "ins-info", "ins-dim", "ins-naranja", "aviso-bad", "aviso-ok", "aviso-warn", "aviso-info"],
  corePlugins: { preflight: true },
  theme: {
    extend: {
      colors: {
        bg: "var(--bg)", panel: "var(--panel)", panel2: "var(--panel2)", raise: "var(--raise)", line: "var(--line)",
        linelit: "var(--linelit)", accent: "var(--accent)", accent2: "var(--accent-2)", cream: "var(--cream)", muted: "var(--muted)",
        dim: "var(--dim)", ok: "var(--ok)", info: "var(--info)", warn: "var(--warn)", bad: "var(--bad)",
      },
      fontFamily: { display: ["Inter", "system-ui", "sans-serif"], sans: ["Hanken Grotesk", "system-ui", "sans-serif"], mono: ["JetBrains Mono", "monospace"] },
    },
  },
};
