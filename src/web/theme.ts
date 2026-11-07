import { useCallback, useEffect, useState } from "react";

/**
 * Theme state (docs/10): dark default, light via a `.light` class on <html>.
 * Persisted in localStorage so the choice survives reloads.
 */

const STORAGE_KEY = "mentor.theme";

function apply(theme: "dark" | "light"): void {
  document.documentElement.classList.toggle("light", theme === "light");
}

function initialTheme(): "dark" | "light" {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // storage unavailable (private mode): default dark
  }
  return "dark";
}

export function useTheme(): { theme: "dark" | "light"; toggle: () => void } {
  const [theme, setTheme] = useState<"dark" | "light">(initialTheme);

  useEffect(() => {
    apply(theme);
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // ignore persist failures; the class still flips for this page
    }
  }, [theme]);

  const toggle = useCallback(() => {
    setTheme((current) => (current === "dark" ? "light" : "dark"));
  }, []);

  return { theme, toggle };
}
