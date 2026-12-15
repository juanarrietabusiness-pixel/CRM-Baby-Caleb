/** Tailwind solo aporta utilidades de maquetación; los colores son los tokens de src/ui/estilos.css. */
module.exports = {
  content: ["./src/**/*.ts", "./public/os.js"],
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
