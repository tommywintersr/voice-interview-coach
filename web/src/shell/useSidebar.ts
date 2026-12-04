// Sidebar collapse state (docs/plans/ui-overhaul.md §5.2). "expanded" | "rail", remembered under app.sidebar. With
// nothing stored: expanded at >= 1024 px, rail at 768-1023 px (follows the width until he toggles once).
// ⌘B / Ctrl+B toggles, ignored while focus is in a field or contenteditable.
import { useCallback, useEffect, useRef, useState } from "react";
import { readPref, writePref } from "./persist.ts";
import { useMedia } from "./useMedia.ts";

export type SidebarState = "expanded" | "rail";
export const SIDEBAR_KEY = "app.sidebar";

const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"]';

/** Copied from views/call/useHotkeys.ts isEditableTarget (not imported: the call screen's module stays its own). */
export function isEditableTarget(t: unknown): boolean {
  if (!t || typeof t !== "object") return false;
  const el = t as { tagName?: string; isContentEditable?: boolean; getAttribute?: (n: string) => string | null; closest?: (s: string) => unknown };
  const tag = (el.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el.isContentEditable) return true;
  const ce = el.getAttribute?.("contenteditable");
  if (ce !== null && ce !== undefined && ce !== "false") return true;
  if (typeof el.closest === "function" && el.closest(EDITABLE_SELECTOR)) return true;
  return false;
}

/** The event's real target, through shadow roots. */
export function eventTarget(e: Event): unknown {
  const path = typeof e.composedPath === "function" ? e.composedPath() : [];
  return path.length > 0 ? path[0] : e.target;
}

export function isMacLike(): boolean {
  try {
    const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
    const p = nav.userAgentData?.platform ?? nav.platform ?? "";
    return /mac|iphone|ipad|ipod/i.test(p);
  } catch { return false; }
}

const readStored = (): SidebarState | null => {
  const v = readPref<string | null>(SIDEBAR_KEY, null);
  return v === "expanded" || v === "rail" ? v : null;
};

/** `enabled` is false on phone widths (no sidebar there; ⌘B does nothing). */
export function useSidebar(enabled: boolean): { state: SidebarState; toggle: () => void } {
  const large = useMedia("(min-width: 1024px)");
  const [stored, setStored] = useState<SidebarState | null>(readStored);
  const state: SidebarState = stored ?? (large ? "expanded" : "rail");

  const stateRef = useRef(state);
  stateRef.current = state;
  const toggle = useCallback(() => {
    const next: SidebarState = stateRef.current === "expanded" ? "rail" : "expanded";
    setStored(next);
    writePref(SIDEBAR_KEY, next);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.isComposing || e.altKey || e.shiftKey) return;
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "b") return;
      if (isEditableTarget(eventTarget(e))) return;
      if (document.querySelector(".call-root")) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, toggle]);

  return { state, toggle };
}
