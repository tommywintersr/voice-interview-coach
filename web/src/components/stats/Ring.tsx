// Segmented ring (SVG circles). Arcs grow from 0 once in view; reduced motion draws the final state.
import { useRef } from "react";
import type { ReactNode } from "react";
import "./stats.css";
import { ringArcs } from "./math";
import { useInViewOnce, useReducedMotion } from "./motion";

export type StatTone = "primary" | "success" | "warning" | "danger" | "info" | "muted";
export interface RingSegment { value: number; tone: StatTone; label: string }
export interface RingProps {
  segments: RingSegment[];          // in drawing order, clockwise from 12 o'clock
  total?: number;                   // default 1
  size?: number;                    // px, default 72
  thickness?: number;               // px, default 8
  label: string;                    // accessible name, role="img"
  children?: ReactNode;             // centre content, aria-hidden
}

export default function Ring({ segments, total = 1, size = 72, thickness = 8, label, children }: RingProps) {
  const ref = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const inView = useInViewOnce(ref, 0.5);
  const drawn = reduced || inView;
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  const arcs = ringArcs(segments.map((s) => s.value), total, c, 2);
  const mid = size / 2;
  return (
    <div ref={ref} className="st-ring" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label}>
        <g transform={`rotate(-90 ${mid} ${mid})`} fill="none" strokeWidth={thickness}>
          <circle className="st-ring-track" cx={mid} cy={mid} r={r} />
          {segments.map((s, i) => {
            const a = arcs[i];
            return (
              <circle
                key={i}
                className={`st-ring-arc st-tone--${s.tone}`}
                cx={mid} cy={mid} r={r}
                strokeLinecap="butt"
                strokeDasharray={drawn ? `${a.dash} ${a.gap}` : `0 ${c}`}
                strokeDashoffset={a.offset}
              />
            );
          })}
        </g>
      </svg>
      {children ? <div className="st-ring-center" aria-hidden="true">{children}</div> : null}
    </div>
  );
}
