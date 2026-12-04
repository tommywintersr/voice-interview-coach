// Toast (ui-overhaul.md §4.1, R6, R15): one polite live region (role="status") inside a popover="manual" element
// that is shown while it holds toasts, so it sits in the top layer above open modal dialogs (re-shown on every new
// toast to stay on top). Bottom-right on desktop, bottom-centre on phone, 5 s each, at most 3, newest on top, paused
// while hovered or focused. Never the only record of an error. `ToastProvider` wraps the app (AppShell mounts it).
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { supportsPopover } from "./Popover.tsx";
import "./kit.css";

export type ToastFn = (text: string) => void;
/** `useToast()` returns the toast function itself; `const { toast } = useToast()` also works. */
export type ToastApi = ToastFn & { toast: ToastFn };

const DURATION_MS = 5000;
const MAX = 3;

interface Item { id: number; text: string }

const noop: ToastFn = () => {};
const NOOP_API: ToastApi = Object.assign(noop, { toast: noop });
const ToastContext = createContext<ToastApi>(NOOP_API);

export function useToast(): ToastApi {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Item[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, number>());
  const deadlines = useRef(new Map<number, number>());
  const paused = useRef(false);
  const pausedAt = useRef(0);
  const regionRef = useRef<HTMLDivElement | null>(null);
  const shownCount = useRef(0);

  const dismiss = useCallback((id: number) => {
    const t = timers.current.get(id);
    if (t !== undefined) window.clearTimeout(t);
    timers.current.delete(id);
    deadlines.current.delete(id);
    setItems((cur) => cur.filter((x) => x.id !== id));
  }, []);

  const arm = useCallback((id: number, ms: number) => {
    const old = timers.current.get(id);
    if (old !== undefined) window.clearTimeout(old);
    deadlines.current.set(id, Date.now() + ms);
    timers.current.set(id, window.setTimeout(() => dismiss(id), ms));
  }, [dismiss]);

  const toast = useCallback<ToastFn>((text) => {
    const id = nextId.current++;
    setItems((cur) => {
      const next = [{ id, text }, ...cur];
      for (const dropped of next.slice(MAX)) {
        const t = timers.current.get(dropped.id);
        if (t !== undefined) window.clearTimeout(t);
        timers.current.delete(dropped.id);
        deadlines.current.delete(dropped.id);
      }
      return next.slice(0, MAX);
    });
    if (paused.current) deadlines.current.set(id, pausedAt.current + DURATION_MS);
    else arm(id, DURATION_MS);
  }, [arm]);

  const pause = () => {
    if (paused.current) return;
    paused.current = true;
    pausedAt.current = Date.now();
    for (const t of timers.current.values()) window.clearTimeout(t);
    timers.current.clear();
  };
  const resume = () => {
    if (!paused.current) return;
    paused.current = false;
    for (const [id, deadline] of [...deadlines.current]) arm(id, Math.max(1500, deadline - pausedAt.current));
  };

  // Show the top-layer region while it holds toasts; re-show on a new toast so it sits above a newer dialog.
  useLayoutEffect(() => {
    const el = regionRef.current;
    if (!el) return;
    const n = items.length;
    if (supportsPopover) {
      const isOpen = (() => { try { return el.matches(":popover-open"); } catch { return false; } })();
      try {
        if (n === 0) { if (isOpen) el.hidePopover(); }
        else if (!isOpen) el.showPopover();
        else if (n > shownCount.current) { el.hidePopover(); el.showPopover(); }
      } catch { /* not connected yet */ }
    }
    shownCount.current = n;
  }, [items]);

  useEffect(() => () => { for (const t of timers.current.values()) window.clearTimeout(t); }, []);

  const api = useMemo<ToastApi>(() => Object.assign((text: string) => toast(text), { toast }), [toast]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        ref={regionRef} className="toast-region" popover={supportsPopover ? "manual" : undefined}
        hidden={supportsPopover ? undefined : items.length === 0}
        onMouseEnter={pause} onMouseLeave={resume} onFocus={pause} onBlur={resume}
      >
        <div role="status" aria-live="polite" className="toast-list">
          {items.map((t) => (
            <div key={t.id} className="toast" onClick={() => dismiss(t.id)}>{t.text}</div>
          ))}
        </div>
      </div>
    </ToastContext.Provider>
  );
}

export default ToastProvider;
