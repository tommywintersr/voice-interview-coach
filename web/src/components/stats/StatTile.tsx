// One labelled number: <div class="st-tile"><dt/><dd/></div>; the parent is <dl class="st-grid">.
import type { ReactNode } from "react";
import "./stats.css";

export interface StatTileProps {
  label: string;                         // <dt>
  value: ReactNode | null;               // null -> `empty`
  empty?: { text: string; why: string }; // both visible: "None" + "No answers detected"
  caption?: ReactNode;                   // small muted line under the value
  extra?: ReactNode;                     // e.g. a TimeRef
  compare?: ReactNode;                   // R13: target or previous-period line, only when the app already has one
  href?: string;                         // makes the whole tile a link when a detail exists
  chart?: ReactNode;                     // a small chart under the number (MiniCharts.tsx); not shown when empty
}

export default function StatTile({ label, value, empty, caption, extra, compare, href, chart }: StatTileProps) {
  const isEmpty = value === null || value === undefined;
  return (
    <div className={`st-tile${href ? " st-tile--link" : ""}`}>
      <dt className="st-label">{href ? <a className="st-link" href={href}>{label}</a> : label}</dt>
      <dd className="st-dd">
        {isEmpty ? (
          <>
            <span className="st-value st-value--empty">{empty?.text ?? "None"}</span>
            <span className="st-caption">{empty?.why ?? "Not measured"}</span>
          </>
        ) : (
          <>
            <span className="st-value">{value}{extra ? <span className="st-extra">{extra}</span> : null}</span>
            {compare ? <span className="st-compare">{compare}</span> : null}
            {caption ? <span className="st-caption">{caption}</span> : null}
            {chart ? <div className="st-chart">{chart}</div> : null}
          </>
        )}
      </dd>
    </div>
  );
}
