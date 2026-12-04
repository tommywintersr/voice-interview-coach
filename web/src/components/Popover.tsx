// Popover (ui-overhaul.md §4.1, R7, R9): a button that opens an anchored panel. Uses the native `popover="auto"`
// attribute where supported (top layer, Escape and outside click close it, focus returns to the button), else a
// fixed-position panel with the same behaviour done by hand. Base of InfoTip, the Filter popover and Menu.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ButtonHTMLAttributes, FocusEvent, MouseEvent, PointerEvent, ReactNode, RefObject } from "react";
import "./kit.css";

export const supportsPopover = typeof HTMLElement !== "undefined" && "popover" in HTMLElement.prototype;

export type PopoverAlign = "start" | "end";

/** Places a fixed panel under (or above, when there is no room) its trigger, kept inside the viewport. */
export function placePanel(trigger: HTMLElement, panel: HTMLElement, align: PopoverAlign): void {
  const r = trigger.getBoundingClientRect();
  const pw = panel.offsetWidth;
  const ph = panel.offsetHeight;
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  const gap = 6;
  const pad = 8;
  let left = align === "end" ? r.right - pw : r.left;
  left = Math.max(pad, Math.min(left, vw - pw - pad));
  let top = r.bottom + gap;
  if (top + ph > vh - pad && r.top - gap - ph >= pad) top = r.top - gap - ph;
  panel.style.left = `${Math.round(left)}px`;
  panel.style.top = `${Math.round(Math.max(pad, top))}px`;
}

function isShown(panel: HTMLElement | null): boolean {
  if (!panel) return false;
  if (supportsPopover) {
    try { return panel.matches(":popover-open"); } catch { return false; }
  }
  return !panel.hidden;
}

export interface AnchoredPanel {
  open: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
  panelRef: RefObject<HTMLDivElement | null>;
  panelId: string;
  show: () => void;
  hide: (returnFocus?: boolean) => void;
  /** Spread on the trigger button (merges with the caller's own handlers). */
  triggerHandlers: {
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => void;
    onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  };
  /** Spread on the panel element. */
  panelAttrs: { id: string; popover?: "auto"; hidden?: boolean };
}

/**
 * Shared open/close, positioning and dismissal for Popover and Menu. `onShown` runs right after the panel is
 * shown and placed (move focus there).
 */
export function useAnchoredPanel(align: PopoverAlign, onShown?: (panel: HTMLDivElement) => void, onOpenChange?: (open: boolean) => void): AnchoredPanel {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const wasOpenAtPointer = useRef(false);
  const onShownRef = useRef(onShown);
  onShownRef.current = onShown;
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const panelId = useId();

  const place = useCallback(() => {
    if (triggerRef.current && panelRef.current) placePanel(triggerRef.current, panelRef.current, align);
  }, [align]);

  const show = useCallback(() => {
    const panel = panelRef.current;
    if (!panel) return;
    if (supportsPopover) {
      if (!isShown(panel)) {
        try { panel.showPopover(); } catch { return; }
      }
      place();
      setOpen(true);
      onShownRef.current?.(panel);
    } else {
      setOpen(true);
    }
  }, [place]);

  const hide = useCallback((returnFocus = true) => {
    const panel = panelRef.current;
    if (supportsPopover && panel && isShown(panel)) {
      try { panel.hidePopover(); } catch { /* already hidden */ }
    }
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  }, []);

  // Native popovers close themselves (Escape, outside click): mirror that into state.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel || !supportsPopover) return;
    const onToggle = (e: Event) => {
      const next = (e as Event & { newState?: string }).newState === "open";
      setOpen(next);
    };
    panel.addEventListener("toggle", onToggle);
    return () => panel.removeEventListener("toggle", onToggle);
  }, []);

  const reported = useRef(false);
  useEffect(() => {
    if (!reported.current && !open) return;   // no report for the initial closed state
    reported.current = true;
    onOpenChangeRef.current?.(open);
  }, [open]);

  // Fallback: place and focus after the panel renders.
  useLayoutEffect(() => {
    if (supportsPopover || !open || !panelRef.current) return;
    place();
    onShownRef.current?.(panelRef.current);
  }, [open, place]);

  // While open: follow the trigger on scroll and resize; the fallback also closes on outside press and Escape.
  useEffect(() => {
    if (!open) return;
    const onMove = () => place();
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    let onDown: ((e: globalThis.PointerEvent) => void) | null = null;
    let onKey: ((e: KeyboardEvent) => void) | null = null;
    if (!supportsPopover) {
      onDown = (e) => {
        const t = e.target as Node;
        if (panelRef.current?.contains(t) || triggerRef.current?.contains(t)) return;
        setOpen(false);
      };
      onKey = (e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        hide(true);
      };
      document.addEventListener("pointerdown", onDown, true);
      document.addEventListener("keydown", onKey);
    }
    return () => {
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
      if (onDown) document.removeEventListener("pointerdown", onDown, true);
      if (onKey) document.removeEventListener("keydown", onKey);
    };
  }, [open, place, hide]);

  const triggerHandlers = {
    onPointerDown: () => { wasOpenAtPointer.current = isShown(panelRef.current); },
    onClick: () => {
      // A pointer press on the trigger light-dismisses an open native popover before the click lands; do not reopen.
      if (wasOpenAtPointer.current) {
        wasOpenAtPointer.current = false;
        if (isShown(panelRef.current)) hide(false);
        else setOpen(false);
        return;
      }
      if (isShown(panelRef.current)) hide(false);
      else show();
    },
  };

  const panelAttrs = supportsPopover ? { id: panelId, popover: "auto" as const } : { id: panelId, hidden: !open };
  return { open, triggerRef, panelRef, panelId, show, hide, triggerHandlers, panelAttrs };
}

export type PopoverTrigger = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & { children: ReactNode };

export interface PopoverProps {
  trigger: PopoverTrigger;                                   // the button's props; className defaults to "btn"
  label: string;                                             // the panel's accessible name
  children: ReactNode | ((close: () => void) => ReactNode);  // a function gets `close` (focus returns to the button)
  align?: PopoverAlign;                                      // default "start"
  className?: string;                                        // extra class on the panel
  onOpenChange?: (open: boolean) => void;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export default function Popover({ trigger, label, children, align = "start", className, onOpenChange }: PopoverProps) {
  const a = useAnchoredPanel(align, (panel) => {
    const first = panel.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? panel).focus({ preventScroll: true });
  }, onOpenChange);
  const { children: triggerChildren, className: triggerClass, onClick, onPointerDown, ...rest } = trigger;

  // Tabbing out of the panel closes it (focus has already moved on).
  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    const next = e.relatedTarget as Node | null;
    if (!next) return;
    if (a.panelRef.current?.contains(next) || a.triggerRef.current?.contains(next)) return;
    a.hide(false);
  };

  return (
    <span className="pop-wrap">
      <button
        type="button" {...rest} ref={a.triggerRef} className={triggerClass ?? "btn"}
        aria-haspopup="dialog" aria-expanded={a.open} aria-controls={a.panelId}
        onPointerDown={(e) => { onPointerDown?.(e); a.triggerHandlers.onPointerDown(e); }}
        onClick={(e) => { onClick?.(e); if (!e.defaultPrevented) a.triggerHandlers.onClick(e); }}
      >
        {triggerChildren}
      </button>
      <div
        {...a.panelAttrs} ref={a.panelRef} role="dialog" aria-label={label} tabIndex={-1}
        className={`pop${className ? ` ${className}` : ""}`} onBlur={onBlur}
      >
        {typeof children === "function" ? children(() => a.hide(true)) : children}
      </div>
    </span>
  );
}

export { Popover };
