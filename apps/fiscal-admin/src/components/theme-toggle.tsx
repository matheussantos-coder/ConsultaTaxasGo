"use client";

import { useThemeStore } from "../stores/theme-store";

export function ThemeToggle() {
  const theme = useThemeStore((state) => state.theme);
  const toggleTheme = useThemeStore((state) => state.toggleTheme);

  return (
    <button
      type="button"
      onClick={toggleTheme}
      className="ui-button ui-button-secondary gap-2 px-3 py-2 text-xs"
      aria-label={theme === "light" ? "Ativar tema escuro" : "Ativar tema claro"}
    >
      <span className="text-ink/60">Tema</span>
      <span className="font-semibold text-ink">{theme === "light" ? "Claro" : "Escuro"}</span>
    </button>
  );
}
