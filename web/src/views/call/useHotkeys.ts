// Single-key call shortcuts (M, T, E, ?) plus Esc, with the guards from call-ui.md §6.
import { useEffect, useRef } from "react";
import type { InterviewPhase } from "../../phonic/client.ts";

export type CallScreenName = "greenroom" | "call" | "ended";

export interface KeyGuardContext {
  dialogOpen: boolean;
  shortcutsEnabled: boolean;
  screen: CallScreenName;
  phase: InterviewPhase | null;
}

/** The subset of KeyboardEvent the guard reads (so it can be checked without a DOM). */
export interface KeyLike {
  key: string;
  defaultPrevented?: boolean;
  repeat?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  isComposing?: boolean;
  target?: unknown;
  composedPath?: () => unknown[];
}

const ACTIVE_PHASES: ReadonlySet<InterviewPhase> = new Set(["live", "reconnecting", "ending"]);
const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"]';

interface ElementLike {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (n: string) => string | null;
  closest?: (sel: string) => unknown;
}

export function isEditableTarget(t: unknown): boolean {
  if (!t || typeof t !== "object") return false;
  const el = t as ElementLike;
  const tag = (el.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el.isContentEditable) return true;
  const ce = el.getAttribute?.("contenteditable");
  if (ce !== null && ce !== undefined && ce !== "false") return true;
  if (typeof el.closest === "function" && el.closest(EDITABLE_SELECTOR)) return true;
  return false;
}

/** True when a character-key shortcut must not run for this event. */
export function shouldIgnoreKey(e: KeyLike, ctx: KeyGuardContext): boolean {
  if (e.defaultPrevented || e.repeat || e.isComposing) return true;
  if (e.ctrlKey || e.metaKey || e.altKey) return true;
  const path = typeof e.composedPath === "function" ? e.composedPath() : [];
  const target = path.length > 0 ? path[0] : e.target;
  if (isEditableTarget(target)) return true;
  if (ctx.dialogOpen || !ctx.shortcutsEnabled) return true;
  if (ctx.screen !== "call") return true;
  if (!ctx.phase || !ACTIVE_PHASES.has(ctx.phase)) return true;
  return false;
}

export interface HotkeyHandlers {
  mute(): void;
  transcript(): void;
  hangUp(): void;
  help(): void;
  /** Esc when no dialog is open: close the drawer, then ShortcutHelp. */
  escape(): void;
}

export function useHotkeys(ctx: KeyGuardContext, handlers: HotkeyHandlers): void {
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const hRef = useRef(handlers);
  hRef.current = handlers;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const c = ctxRef.current;
      if (e.key === "Escape") {
        // Not a character key (WCAG 2.1.4 does not apply); the native <dialog> handles its own Esc.
        if (c.dialogOpen || e.defaultPrevented || e.isComposing || c.screen !== "call") return;
        hRef.current.escape();
        return;
      }
      if (shouldIgnoreKey(e, c)) return;
      switch (e.key.toLowerCase()) {
        case "m": e.preventDefault(); hRef.current.mute(); break;
        case "t": e.preventDefault(); hRef.current.transcript(); break;
        case "e": e.preventDefault(); hRef.current.hangUp(); break;
        case "?": e.preventDefault(); hRef.current.help(); break;
        default: break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
