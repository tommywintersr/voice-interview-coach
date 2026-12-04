// Saved-listing picker (ui-shell-wizard.md §4.3, §6, Gate 14). The list is one tab stop: a roving set made of
// the selectable row buttons and the stub rows' "Paste the JD" buttons, in DOM order.
import { useRef, useState } from "react";
import { Check, Search } from "lucide-react";
import type { JdListItem } from "../../../../server/types.ts";
import type { SetupForm } from "./useSetupForm.ts";

export default function JdPicker(props: {
  f: SetupForm;
  invalid?: { "aria-invalid"?: true; "aria-describedby"?: string };
  onPasteStub: (j: JdListItem) => void;
}) {
  const { f } = props;
  const listRef = useRef<HTMLUListElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [activeId, setActiveId] = useState<string | null>(null);

  const items = f.jds ?? [];
  const ids = items.map((j) => j.id);
  const current = activeId && ids.includes(activeId)
    ? activeId
    : f.jd && ids.includes(f.jd.id) ? f.jd.id : ids[0] ?? null;

  const focusAt = (i: number) => {
    const els = listRef.current?.querySelectorAll<HTMLElement>("[data-roving]");
    const el = els?.[i];
    if (el) { setActiveId(el.dataset.roving ?? null); el.focus(); }
  };

  const onRowKey = (e: React.KeyboardEvent, index: number) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const last = items.length - 1;
    switch (e.key) {
      case "ArrowDown": focusAt(Math.min(index + 1, last)); break;
      case "ArrowUp": if (index === 0) searchRef.current?.focus(); else focusAt(index - 1); break;
      case "Home": focusAt(0); break;
      case "End": focusAt(last); break;
      default: return;
    }
    e.preventDefault();
  };

  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return; // Ctrl/Cmd+Enter bubbles to the form (Continue)
    if (e.key === "ArrowDown") {
      if (items.length) { e.preventDefault(); focusAt(0); }
    } else if (e.key === "Escape") {
      if (f.q) { e.preventDefault(); f.setQ(""); }
    } else if (e.key === "Enter") {
      e.preventDefault(); // never advances the step from the search box
      const selectable = items.filter((j) => j.jd_quality !== "stub");
      if (selectable.length === 1) f.setJd(selectable[0]);
    }
  };

  return (
    <div className="wz-jd">
      <div className="wz-jd-controls">
        <div className="wz-search">
          <Search className="wz-search-icon" size={16} aria-hidden="true" />
          <input
            ref={searchRef} id="wz-jd-search" data-wz-first="" type="search" aria-label="Search job listings"
            placeholder="Search company or role" value={f.q} onChange={(e) => f.setQ(e.target.value)}
            onKeyDown={onSearchKey} {...props.invalid}
          />
        </div>
        <label className="check wz-check-inline">
          <input type="checkbox" checked={f.raw} onChange={(e) => f.setRaw(e.target.checked)} /> Show raw pulls
        </label>
      </div>
      {f.jdErr && <p className="error wz-error" role="alert">{f.jdErr}</p>}
      {f.jd && (
        <div className="wz-selected">
          <Check size={16} aria-hidden="true" className="wz-selected-icon" />
          <span className="wz-selected-text">Selected: <strong>{f.jd.company} · {f.jd.role}</strong></span>
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => f.setJd(null)}>Clear</button>
        </div>
      )}
      <ul ref={listRef} className="wz-jd-list" aria-label="Job listings" aria-busy={f.jds === null ? true : undefined}>
        {f.jds === null && [0, 1, 2].map((i) => (
          <li key={i} className="wz-jd-skel" aria-hidden="true">
            <span className="skeleton wz-jd-skel-a" />
            <span className="skeleton wz-jd-skel-b" />
          </li>
        ))}
        {f.jds?.length === 0 && <li className="wz-jd-empty muted">No matching listings.</li>}
        {items.map((j, index) => {
          const where = [j.date, j.location].filter(Boolean).join(" · ");
          const tabIndex = current === j.id ? 0 : -1;
          if (j.jd_quality === "stub") {
            return (
              <li key={j.id} className="wz-jd-item wz-jd-item--stub">
                <div className="wz-jd-stub">
                  <span className="wz-jd-main">{j.company} · {j.role}</span>
                  {where && <span className="wz-jd-sub">{where}</span>}
                  <span className="small warn-text">no JD text, paste instead</span>
                </div>
                <button
                  type="button" className="btn btn-sm wz-jd-paste" data-roving={j.id} tabIndex={tabIndex}
                  onKeyDown={(e) => onRowKey(e, index)} onFocus={() => setActiveId(j.id)}
                  onClick={() => props.onPasteStub(j)}
                >
                  Paste the JD
                </button>
              </li>
            );
          }
          const selected = f.jd?.id === j.id;
          return (
            <li key={j.id} className="wz-jd-item">
              <button
                type="button" className="wz-jd-row" aria-pressed={selected} data-roving={j.id} tabIndex={tabIndex}
                onKeyDown={(e) => onRowKey(e, index)} onFocus={() => setActiveId(j.id)} onClick={() => f.setJd(j)}
              >
                <span className="wz-jd-text">
                  <span className="wz-jd-main">{j.company} · {j.role}</span>
                  {where && <span className="wz-jd-sub">{where}</span>}
                </span>
                {selected && <Check className="wz-jd-check" size={16} aria-hidden="true" strokeWidth={2.5} />}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
