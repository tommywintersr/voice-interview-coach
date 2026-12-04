// Tabs (ui-overhaul.md §4.1, R10): line tabs for separate content. APG tabs with automatic activation (arrows,
// Home/End, one tab stop); the current tab has a 2px underline in --text and weight 500, never the accent. The
// owner keeps the key in the hash (?tab=). Panels stay mounted and use `hidden` (print shows all). An overflowing
// tablist scrolls sideways and keeps the current tab in view.
import { useEffect, useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import "./kit.css";

export interface TabSpec<K extends string = string> {
  key: K;
  label: string;
  count?: number | string | null;   // small muted counter after the label
  srCount?: string;                 // screen-reader wording for the count ("3 answers")
}

export interface TabsProps<K extends string = string> {
  tabs: TabSpec<K>[];
  active: K;
  onSelect: (key: K) => void;
  idBase: string;                   // ids: `${idBase}-tab-${key}` and `${idBase}-panel-${key}`
  label?: string;                   // the tablist's accessible name (default "Sections")
  className?: string;
}

export const tabId = (idBase: string, key: string) => `${idBase}-tab-${key}`;
export const panelId = (idBase: string, key: string) => `${idBase}-panel-${key}`;

export default function Tabs<K extends string = string>({ tabs, active, onSelect, idBase, label = "Sections", className }: TabsProps<K>) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  // Keep the current tab visible in a sideways-scrolling list without scrolling the page.
  useEffect(() => {
    const list = listRef.current;
    const k = tabs.findIndex((t) => t.key === active);
    const el = refs.current[k];
    if (!list || !el || list.scrollWidth <= list.clientWidth) return;
    const left = el.offsetLeft - list.offsetLeft;
    const right = left + el.offsetWidth;
    if (left < list.scrollLeft) list.scrollLeft = left - 8;
    else if (right > list.scrollLeft + list.clientWidth) list.scrollLeft = right - list.clientWidth + 8;
  }, [active, tabs]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const k = tabs.findIndex((t) => t.key === active);
    let n = k;
    if (e.key === "ArrowRight") n = (k + 1) % tabs.length;
    else if (e.key === "ArrowLeft") n = (k - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") n = 0;
    else if (e.key === "End") n = tabs.length - 1;
    else return;
    e.preventDefault();
    onSelect(tabs[n].key);
    refs.current[n]?.focus();
  };

  return (
    <div ref={listRef} className={`tabs${className ? ` ${className}` : ""}`} role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {tabs.map((t, i) => {
        const sel = t.key === active;
        const hasCount = t.count !== undefined && t.count !== null && t.count !== "";
        return (
          <button
            key={t.key} ref={(el) => { refs.current[i] = el; }}
            type="button" role="tab" id={tabId(idBase, t.key)} className="tabs-tab"
            aria-selected={sel} aria-controls={panelId(idBase, t.key)} tabIndex={sel ? 0 : -1}
            onClick={() => onSelect(t.key)}
          >
            <span>{t.label}</span>
            {hasCount ? (
              t.srCount
                ? <><span className="kit-count" aria-hidden="true">{t.count}</span><span className="sr-only">{t.srCount}</span></>
                : <span className="kit-count">{t.count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export interface TabPanelProps {
  idBase: string;
  k: string;          // this panel's tab key
  active: string;     // the current tab key
  children: ReactNode;
  className?: string;
}

/** A tab's panel, kept mounted; hidden unless it is the active one. */
export function TabPanel({ idBase, k, active, children, className }: TabPanelProps) {
  return (
    <div
      role="tabpanel" id={panelId(idBase, k)} aria-labelledby={tabId(idBase, k)} tabIndex={0}
      hidden={k !== active} className={`tabs-panel${className ? ` ${className}` : ""}`}
    >
      {children}
    </div>
  );
}

export { Tabs };
