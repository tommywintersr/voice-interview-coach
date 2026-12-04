// Small charts that sit under a StatTile's number (StatTile `chart` prop). Plain HTML boxes, no chart library.
// One series each, so no legend box: the tile's label names it. Every mark carries a hover title (the tooltip) and the
// whole figure has role="img" with a summary, so colour is never the only signal. Static: nothing animates.
// Colours: history in --mark-muted, the current period in --viz-1, over a guide in --warning; see stats.css (.mc-*).
import type { CSSProperties } from "react";
import "./stats.css";

export interface BarPoint {
  value: number;                         // >= 0; 0 draws a baseline stub only
  title: string;                         // hover text, e.g. "Week of Nov 24: 3 sessions"
  tone?: "base" | "current" | "warn";
}

const pct = (v: number, max: number) => (max > 0 ? Math.max(0, Math.min(100, (v / max) * 100)) : 0);

/** A row of thin bars (a bar sparkline): history, the latest period, or one bar per answer. */
export function MiniBars({ points, label, guide, max, height = 36 }: {
  points: BarPoint[];
  label: string;                         // accessible summary of the whole chart
  guide?: { value: number; title: string };   // a dashed line, e.g. the 2:30 answer guide
  max?: number;                          // scale top; default the largest value (and the guide)
  height?: number;
}) {
  if (points.length === 0) return null;
  const top = Math.max(max ?? 0, ...points.map((p) => p.value), guide ? guide.value * 1.15 : 0) || 1;
  return (
    <div className="mc-bars" role="img" aria-label={label} style={{ "--mc-h": `${height}px` } as CSSProperties}>
      {points.map((p, i) => (
        <span key={i} className="mc-col" title={p.title}>
          <span className={`mc-bar mc-bar--${p.tone ?? "base"}${p.value <= 0 ? " mc-bar--zero" : ""}`} style={{ height: p.value > 0 ? `${pct(p.value, top)}%` : undefined }} />
        </span>
      ))}
      {guide && <span className="mc-guide" style={{ bottom: `${pct(guide.value, top)}%` }} title={guide.title} aria-hidden="true" />}
    </div>
  );
}

/** One ratio against a limit (drills today of the soft cap, sessions that counted). */
export function Meter({ value, max, label, tone = "current" }: { value: number; max: number; label: string; tone?: "current" | "warn" }) {
  const w = pct(value, max);
  return (
    <div className="mc-meter" role="img" aria-label={label} title={label}>
      <span className={`mc-meter-fill mc-meter-fill--${tone}`} style={{ width: `${w}%` }} />
    </div>
  );
}

/** One whole split in two (your share of the words vs the interviewer's), with an optional tick for last time. */
export function SplitBar({ share, label, youTitle, themTitle, marker }: {
  share: number;                         // 0..1, the first part
  label: string;
  youTitle: string;
  themTitle: string;
  marker?: { value: number; title: string };   // 0..1
}) {
  const a = pct(share, 1);
  return (
    <div className="mc-split-wrap" role="img" aria-label={label}>
      <div className="mc-split">
        {a > 0 && <span className="mc-split-part mc-split-part--you" style={{ width: `${a}%` }} title={youTitle} />}
        {a < 100 && <span className="mc-split-part mc-split-part--them" style={{ width: `${100 - a}%` }} title={themTitle} />}
      </div>
      {marker && <span className="mc-tick" style={{ left: `${pct(marker.value, 1)}%` }} title={marker.title} />}
    </div>
  );
}

/** A value on a scale with a typical band (pace in words a minute), with an optional tick for last time. */
export function RangeBar({ value, min, max, band, label, valueTitle, bandTitle, marker }: {
  value: number; min: number; max: number;
  band: [number, number];
  label: string;
  valueTitle: string;
  bandTitle: string;
  marker?: { value: number; title: string };
}) {
  const at = (v: number) => pct(v - min, max - min);
  return (
    <div className="mc-range" role="img" aria-label={label}>
      <span className="mc-range-track" />
      <span className="mc-range-band" style={{ left: `${at(band[0])}%`, width: `${at(band[1]) - at(band[0])}%` }} title={bandTitle} />
      {marker && <span className="mc-tick" style={{ left: `${at(marker.value)}%` }} title={marker.title} />}
      <span className="mc-range-dot" style={{ left: `${at(value)}%` }} title={valueTitle} />
    </div>
  );
}

/** Earlier take against this one: two labelled bars on one scale. */
export function PairBars({ before, after, beforeLabel = "Before", afterLabel = "Now", label, fmt = String }: {
  before: number; after: number; beforeLabel?: string; afterLabel?: string; label: string;
  fmt?: (n: number) => string;           // hover text for each value
}) {
  const top = Math.max(before, after) || 1;
  return (
    <div className="mc-pair" role="img" aria-label={label}>
      <span className="mc-pair-name" aria-hidden="true">{beforeLabel}</span>
      <span className="mc-pair-track" title={`${beforeLabel}: ${fmt(before)}`}><span className="mc-pair-bar mc-pair-bar--base" style={{ width: `${pct(before, top)}%` }} /></span>
      <span className="mc-pair-name" aria-hidden="true">{afterLabel}</span>
      <span className="mc-pair-track" title={`${afterLabel}: ${fmt(after)}`}><span className="mc-pair-bar mc-pair-bar--current" style={{ width: `${pct(after, top)}%` }} /></span>
    </div>
  );
}
