// Filter tabs (review-player.md §8, Gate 15): APG tabs, automatic activation, ←/→/Home/End, one tab stop. The one nested
// tablist on the Notes page (ui-overhaul.md R10), inside the Recording tab; it wears the kit's line-tab classes.
import { memo, useRef } from "react";
import type { KeyboardEvent } from "react";
import Pill from "../../../components/Pill.tsx";
import type { PillTone } from "../../../components/Pill.tsx";
import { toneToStatus } from "../../../components/status.ts";
import "../../../components/kit.css";
import type { ReviewTab } from "./model.ts";

export interface TabSpec { key: ReviewTab; label: string; count: string | number | null; sr: string; tone?: PillTone }

export default memo(function ReviewTabs({ tabs, active, onSelect }: { tabs: TabSpec[]; active: ReviewTab; onSelect: (t: ReviewTab) => void }) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKeyDown = (e: KeyboardEvent) => {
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
    <div className="tabs rp-tabs" role="tablist" aria-label="Show in the transcript" onKeyDown={onKeyDown}>
      {tabs.map((t, k) => {
        const sel = t.key === active;
        return (
          <button
            key={t.key} ref={(el) => { refs.current[k] = el; }}
            type="button" role="tab" id={`rp-tab-${t.key}`} className="tabs-tab rp-tab"
            aria-selected={sel} aria-controls="rp-panel" tabIndex={sel ? 0 : -1}
            onClick={() => onSelect(t.key)}
          >
            <span>{t.label}</span>
            {t.count !== null && (t.tone && t.tone !== "neutral"
              ? <Pill size="sm" status={toneToStatus(t.tone)} srLabel={t.sr}>{t.count}</Pill>
              : <><span className="kit-count" aria-hidden="true">{t.count}</span><span className="sr-only">{t.sr}</span></>)}
          </button>
        );
      })}
    </div>
  );
});
