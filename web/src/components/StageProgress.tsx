// Step list for background jobs (ui-shell-wizard.md §7 and Gate 18). Steps are the server's JobStep, rendered in
// array order and never sorted. No percentages, no invented timings: a duration shows only when the server gave
// the timestamps it needs. One polite live region speaks on step transitions only; the `live` line is silent.
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Circle, CircleCheck, CircleX, LoaderCircle } from "lucide-react";
import type { JobStep } from "../../../server/types.ts";
import { fmtDuration } from "../util.ts";
import "./stage-progress.css";

export interface StageProgressProps {
  steps: JobStep[];
  live: string | null;          // shown under the active row; never announced
  title?: string;               // h2 card heading; also the <ol> aria-label
  startedAt?: string | null;    // header clock; omitted = no clock
  note?: ReactNode;             // muted line under the heading
}

type Shown = "pending" | "active" | "done" | "error";
const known = (s: string): Shown => (s === "active" || s === "done" || s === "error" ? s : "pending");

function secBetween(a: string | null, b: number): number | null {
  if (!a) return null;
  const t = Date.parse(a);
  return Number.isFinite(t) ? Math.max(0, Math.round((b - t) / 1000)) : null;
}
function shortDur(sec: number): string {
  return sec < 60 ? `${sec}s` : fmtDuration(sec);
}
function spokenDur(sec: number): string {
  if (sec < 60) return `${sec} second${sec === 1 ? "" : "s"}`;
  const m = Math.floor(sec / 60);
  const r = sec % 60;
  return `${m} minute${m === 1 ? "" : "s"}${r ? ` ${r} second${r === 1 ? "" : "s"}` : ""}`;
}

export default function StageProgress({ steps, live, title, startedAt, note }: StageProgressProps) {
  const anyActive = steps.some((s) => known(s.state) === "active");
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!anyActive) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [anyActive]);

  // Announce transitions only (never ticks, never the live line).
  const prev = useRef<Map<string, Shown> | null>(null);
  const [announce, setAnnounce] = useState("");
  useEffect(() => {
    const cur = new Map(steps.map((s) => [s.key, known(s.state)] as const));
    const before = prev.current;
    prev.current = cur;
    if (!before) return;
    const parts: string[] = [];
    for (const s of steps) {
      const was = before.get(s.key);
      const is = cur.get(s.key)!;
      if (was === is) continue;
      if (is === "done") parts.push(`${s.label}: done.`);
      else if (is === "active") parts.push(`${s.label}: started.`);
      else if (is === "error") parts.push(`${s.label}: failed.`);
    }
    if (parts.length) setAnnounce(parts.join(" "));
  }, [steps]);

  const doneCount = steps.filter((s) => known(s.state) === "done").length;
  const clock = startedAt ? secBetween(startedAt, now) : null;

  return (
    <div className="card sp">
      {(title || clock !== null) && (
        <div className="sp-head">
          {title && <h2 className="sp-title">{title}</h2>}
          {clock !== null && <span className="sp-clock" aria-hidden="true">{fmtDuration(clock)}</span>}
        </div>
      )}
      {note && <p className="sp-note">{note}</p>}
      <ol className="sp-list" aria-label={title ?? "Progress"}>
        {steps.map((s) => {
          const st = known(s.state);
          const dur =
            st === "active" ? secBetween(s.started_at, now)
              : (st === "done" || st === "error") && s.started_at && s.ended_at
                ? Math.max(0, Math.round((Date.parse(s.ended_at) - Date.parse(s.started_at)) / 1000))
                : null;
          const durOk = dur !== null && Number.isFinite(dur);
          const Icon = st === "done" ? CircleCheck : st === "error" ? CircleX : st === "active" ? LoaderCircle : Circle;
          const state =
            st === "done" ? (durOk ? `done, took ${spokenDur(dur!)}` : "done")
              : st === "active" ? "in progress"
                : st === "error" ? "failed"
                  : "not started";
          return (
            <li key={s.key} className={`sp-row sp-row--${st}`} aria-current={st === "active" ? "step" : undefined}>
              <Icon className={`sp-icon${st === "active" ? " sp-spin" : ""}`} size={18} aria-hidden="true" />
              <div className="sp-main">
                <div className="sp-label">
                  <span>{s.label}</span>
                  <span className="sr-only">, {state}</span>
                </div>
                {s.detail ? <div className="sp-detail">{s.detail}</div> : null}
                {st === "active" && live ? <div className="sp-live">{live}</div> : null}
              </div>
              {durOk ? <span className="sp-dur" aria-hidden="true">{shortDur(dur!)}</span> : null}
            </li>
          );
        })}
      </ol>
      {steps.length > 1 && <p className="sp-count">{doneCount} of {steps.length} steps done</p>}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announce}</div>
    </div>
  );
}
