import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        shell: "rgb(var(--color-surface-muted) / <alpha-value>)",
        ink: "rgb(var(--color-text) / <alpha-value>)",
        ember: "rgb(var(--color-primary) / <alpha-value>)",
        moss: "rgb(var(--color-text-muted) / <alpha-value>)"
      },
      fontFamily: {
        sans: ["var(--font-sans)"],
        mono: ["var(--font-mono)"]
      }
    }
  },
  plugins: []
};

export default config;
