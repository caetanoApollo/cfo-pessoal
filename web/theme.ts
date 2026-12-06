import { useCallback, useEffect, useState } from "react";

/** "system" segue o aparelho; os outros dois fixam. Fica salvo neste navegador. */
export type ThemeChoice = "system" | "light" | "dark";
const KEY = "cfo.theme";

function read(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

function apply(t: ThemeChoice) {
  const root = document.documentElement;
  if (t === "system") delete root.dataset.theme;
  else root.dataset.theme = t;
}

/** Aplica antes da primeira pintura, para a tela não piscar no tema errado. */
export function applyStoredTheme() {
  apply(read());
}

export const THEME_LABEL: Record<ThemeChoice, string> = { system: "Tema do sistema", light: "Tema claro", dark: "Tema escuro" };
const NEXT: Record<ThemeChoice, ThemeChoice> = { system: "light", light: "dark", dark: "system" };

export function useTheme() {
  const [theme, setTheme] = useState<ThemeChoice>(read);
  useEffect(() => apply(theme), [theme]);
  const cycle = useCallback(() => {
    setTheme((t) => {
      const n = NEXT[t];
      try {
        if (n === "system") localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, n);
      } catch {
        /* sem armazenamento: vale só nesta sessão */
      }
      return n;
    });
  }, []);
  return { theme, cycle };
}
