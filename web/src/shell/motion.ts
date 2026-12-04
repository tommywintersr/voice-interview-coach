// In-app "Reduce animation" preference (research TODO: display prefs). "reduce" sets <html data-motion="reduce">,
// which styles.css treats like the system's prefers-reduced-motion; "system" removes it and the OS setting applies.
// index.html applies the stored value before first paint, as it does for the theme.
import { useEffect, useState } from "react";

export type MotionPref = "system" | "reduce";
const KEY = "app.motion";
export const MOTION_EVENT = "app:motionchange";
const QUERY = "(prefers-reduced-motion: reduce)";

export function getMotionPref(): MotionPref {
  try {
    return window.localStorage.getItem(KEY) === "reduce" ? "reduce" : "system";
  } catch {
    return "system";
  }
}

function applyMotionPref(p: MotionPref): void {
  const el = document.documentElement;
  if (p === "reduce") el.dataset.motion = "reduce";
  else delete el.dataset.motion;
}

export function setMotionPref(p: MotionPref): void {
  try {
    if (p === "reduce") window.localStorage.setItem(KEY, "reduce");
    else window.localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: the choice lasts for this page view only */
  }
  applyMotionPref(p);
  window.dispatchEvent(new Event(MOTION_EVENT));
}

/** True when animation should be cut: the in-app switch, or the system setting. Safe outside a browser. */
export function prefersReducedMotion(): boolean {
  try {
    if (typeof document !== "undefined" && document.documentElement.dataset.motion === "reduce") return true;
    return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(QUERY).matches;
  } catch {
    return false;
  }
}

/** Live value of prefersReducedMotion(): follows the switch, other tabs and the OS setting. */
export function useReducedMotionPref(): boolean {
  const [reduced, setReduced] = useState(prefersReducedMotion);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const on = () => setReduced(prefersReducedMotion());
    const onStorage = (e: StorageEvent) => { if (e.key === KEY || e.key === null) { applyMotionPref(getMotionPref()); on(); } };
    const mq = typeof window.matchMedia === "function" ? window.matchMedia(QUERY) : null;
    on();
    mq?.addEventListener("change", on);
    window.addEventListener(MOTION_EVENT, on);
    window.addEventListener("storage", onStorage);
    return () => {
      mq?.removeEventListener("change", on);
      window.removeEventListener(MOTION_EVENT, on);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return reduced;
}
