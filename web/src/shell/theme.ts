// Theme preference (ui-shell-wizard.md §3.2). light/dark set <html data-theme>; system removes it so the
// prefers-color-scheme token block applies. index.html applies the stored value before first paint.
import { useEffect, useState } from "react";

export type ThemePref = "system" | "light" | "dark";
const KEY = "app.theme";
const EVENT = "app:themechange";

export function getThemePref(): ThemePref {
  try {
    const v = window.localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

function applyThemePref(p: ThemePref): void {
  const el = document.documentElement;
  if (p === "system") delete el.dataset.theme;
  else el.dataset.theme = p;
}

export function setThemePref(p: ThemePref): void {
  try {
    if (p === "system") window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, p);
  } catch {
    /* storage unavailable: the choice lasts for this page view only */
  }
  applyThemePref(p);
  window.dispatchEvent(new Event(EVENT));
}

/** Current preference, kept in sync across switches on the page and across tabs. */
export function useThemePref(): [ThemePref, (p: ThemePref) => void] {
  const [pref, setPref] = useState<ThemePref>(() => {
    const ds = typeof document !== "undefined" ? document.documentElement.dataset.theme : undefined;
    return ds === "light" || ds === "dark" ? ds : getThemePref();
  });
  useEffect(() => {
    const onLocal = () => {
      const ds = document.documentElement.dataset.theme;
      setPref(ds === "light" || ds === "dark" ? ds : "system");
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key !== KEY && e.key !== null) return;
      const p = getThemePref();
      applyThemePref(p);
      setPref(p);
    };
    window.addEventListener(EVENT, onLocal);
    window.addEventListener("storage", onStorage);
    return () => { window.removeEventListener(EVENT, onLocal); window.removeEventListener("storage", onStorage); };
  }, []);
  return [pref, setThemePref];
}
