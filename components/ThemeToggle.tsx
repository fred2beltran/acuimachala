"use client";

import { useEffect, useState } from "react";
import { IconMoon, IconSun } from "./icons";

type Theme = "light" | "dark";

export function ThemeToggle({ floating = false }: { floating?: boolean }) {
  const [theme, setTheme] = useState<Theme>("light");

  useEffect(() => {
    const current = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    setTheme(current);
  }, []);

  const toggle = () => {
    const next: Theme = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { window.localStorage.setItem("zoraaqua-theme", next); } catch {}
    setTheme(next);
  };

  return (
    <button
      type="button"
      className={`icon-btn theme-toggle${floating ? " theme-toggle-floating" : ""}`}
      aria-label={theme === "dark" ? "Activar modo claro" : "Activar modo oscuro"}
      aria-pressed={theme === "dark"}
      title={theme === "dark" ? "Modo claro" : "Modo oscuro"}
      onClick={toggle}
    >
      {theme === "dark" ? <IconSun /> : <IconMoon />}
    </button>
  );
}
