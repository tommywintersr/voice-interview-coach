// CompareView (ui-overhaul.md §4.1, R18): before and after in one view. At >= 900px of its own width two columns
// labelled "Original · <date>" and "Re-take · <date>", with paired `rows` on the same line; below 900px a
// Before/After SegmentedControl shows one side at a time. Print shows both. Hosts `drill/compareParts.tsx` output.
import { useState } from "react";
import type { ReactNode } from "react";
import SegmentedControl from "./SegmentedControl.tsx";
import "./kit.css";

export interface CompareSide { label: ReactNode; children?: ReactNode }
export interface CompareRow { key: string; before: ReactNode; after: ReactNode }

export interface CompareViewProps {
  before: CompareSide;        // label e.g. "Original · 3 Nov"
  after: CompareSide;         // label e.g. "Re-take · 28 Nov"
  rows?: CompareRow[];        // matching points, one line each (from compareParts)
  summary?: ReactNode;        // the verdict pill
  label?: string;             // the region's name (default "Original and re-take")
  className?: string;
}

type Side = "before" | "after";

export default function CompareView({ before, after, rows, summary, label = "Original and re-take", className }: CompareViewProps) {
  const [side, setSide] = useState<Side>("after");
  return (
    <section className={`cv${className ? ` ${className}` : ""}`} data-side={side} aria-label={label}>
      <div className="cv-top">
        {summary ? <div className="cv-summary">{summary}</div> : null}
        <SegmentedControl<Side>
          className="cv-toggle" label="Show" value={side} onChange={setSide}
          options={[{ value: "before", label: "Before" }, { value: "after", label: "After" }]}
        />
      </div>
      <div className="cv-grid">
        <p className="cv-cell cv-cell--before cv-label">{before.label}</p>
        <p className="cv-cell cv-cell--after cv-label">{after.label}</p>
        {before.children !== undefined || after.children !== undefined ? (
          <>
            <div className="cv-cell cv-cell--before">{before.children}</div>
            <div className="cv-cell cv-cell--after">{after.children}</div>
          </>
        ) : null}
        {rows?.map((r) => (
          <div key={r.key} className="cv-pair">
            <div className="cv-cell cv-cell--before cv-row">{r.before}</div>
            <div className="cv-cell cv-cell--after cv-row">{r.after}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

export { CompareView };
