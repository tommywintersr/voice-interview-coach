// DetailsRail (ui-overhaul.md §4.1, §2.2 R3): status and housekeeping facts for an object page. Inside a Page with
// the rail slot: at >= 1100px it is a 280px side rail, open by default, toggled by `DetailsToggle` in the header's
// actions and remembered under `persistKey` (shell/persist.ts). Below 1100px it is a closed "Details" disclosure
// directly under the header (never remembered). `collapsed` shuts it for one view (the Notes Recording tab) without
// touching the remembered choice; the header toggle can still open it there for the moment.
import { ChevronDown, PanelRight } from "lucide-react";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { readPref, writePref } from "../shell/persist.ts";
import "./kit.css";

interface RailState { open: boolean; override: boolean | null }

const states = new Map<string, RailState>();
const listeners = new Map<string, Set<() => void>>();

function getState(key: string): RailState {
  let s = states.get(key);
  if (!s) {
    s = { open: readPref<boolean>(key, true), override: null };
    states.set(key, s);
  }
  return s;
}
function setState(key: string, next: RailState): void {
  states.set(key, next);
  listeners.get(key)?.forEach((f) => f());
}
function subscribe(key: string, f: () => void): () => void {
  let set = listeners.get(key);
  if (!set) { set = new Set(); listeners.set(key, set); }
  set.add(f);
  return () => { set!.delete(f); };
}

/** The rail's id for aria-controls, derived from the persist key. */
export const railId = (persistKey: string) => `drail-${persistKey.replace(/[^A-Za-z0-9_-]/g, "-")}`;

/** Wide-layout open state shared by DetailsRail and DetailsToggle: [open, toggle]. */
export function useDetailsRail(persistKey: string): [boolean, () => void] {
  const sub = useCallback((f: () => void) => subscribe(persistKey, f), [persistKey]);
  const snap = useCallback(() => getState(persistKey), [persistKey]);
  const s = useSyncExternalStore(sub, snap, snap);
  const open = s.override ?? s.open;
  const toggle = useCallback(() => {
    const cur = getState(persistKey);
    if (cur.override !== null) {
      setState(persistKey, { ...cur, override: !cur.override });
    } else {
      const next = !cur.open;
      writePref(persistKey, next);
      setState(persistKey, { ...cur, open: next });
    }
  }, [persistKey]);
  return [open, toggle];
}

export interface DetailsToggleProps {
  persistKey: string;     // the same key as the page's DetailsRail
  label?: string;         // default "Details"
}

/** The header's outlined "Details" button (shown only when the rail is a side column, >= 1100px). */
export function DetailsToggle({ persistKey, label = "Details" }: DetailsToggleProps) {
  const [open, toggle] = useDetailsRail(persistKey);
  return (
    <button type="button" className="btn drail-toggle" aria-expanded={open} aria-controls={railId(persistKey)} onClick={toggle}>
      <PanelRight size={16} strokeWidth={1.75} aria-hidden="true" />{label}
    </button>
  );
}

export interface DetailsFact { label: string; value: ReactNode }

export interface DetailsRailProps {
  facts: DetailsFact[];
  children?: ReactNode;    // extra blocks under the facts (e.g. the Phonic clean-up line)
  persistKey: string;      // e.g. "app.rail.notes"; remembered open/closed for the side rail
  collapsed?: boolean;     // shut for this view without changing the remembered choice
  title?: string;          // default "Details"
}

export default function DetailsRail({ facts, children, persistKey, collapsed, title = "Details" }: DetailsRailProps) {
  const [wideOpen] = useDetailsRail(persistKey);
  const [narrowOpen, setNarrowOpen] = useState(false);
  const id = railId(persistKey);

  // `collapsed` sets a per-view override; clearing it returns to the remembered choice.
  useEffect(() => {
    const cur = getState(persistKey);
    const override = collapsed ? false : null;
    if (cur.override !== override) setState(persistKey, { ...cur, override });
  }, [collapsed, persistKey]);
  useEffect(() => () => {
    const cur = states.get(persistKey);
    if (cur && cur.override !== null) setState(persistKey, { ...cur, override: null });
  }, [persistKey]);

  return (
    <aside className="drail" aria-labelledby={`${id}-h`} data-wide={wideOpen ? "open" : "closed"} data-narrow={narrowOpen ? "open" : "closed"}>
      <h2 className="drail-h" id={`${id}-h`}>
        <button type="button" className="drail-ntoggle" aria-expanded={narrowOpen} aria-controls={id} onClick={() => setNarrowOpen((v) => !v)}>
          <ChevronDown className="drail-chev" size={16} aria-hidden="true" />
          <span>{title}</span>
        </button>
        <span className="drail-wtitle">{title}</span>
      </h2>
      <div className="drail-body" id={id}>
        {facts.length > 0 ? (
          <dl className="drail-facts">
            {facts.map((f) => (
              <div key={f.label} className="drail-fact">
                <dt>{f.label}</dt>
                <dd>{f.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        {children ? <div className="drail-extra">{children}</div> : null}
      </div>
    </aside>
  );
}

export { DetailsRail };
