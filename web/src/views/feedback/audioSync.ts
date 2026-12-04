// Pure sync math between transcript turns and the recording (docs/plans/audio.md D6). No React, Node-testable.
import type { Turn } from "../../../../server/types.ts";

export const RATES = [1, 1.25, 1.5] as const;
export const PREROLL_SEC = 0.6;   // candidate speech starts up to ~0.5 s before Turn.started_at (audio.md §6 probe)
export const END_GAP_SEC = 0.15;

export type TurnStart = [idx: number, sec: number];

/** Seconds into the recording for each *linked* turn: -1 <= sec <= duration; [-1, 0) clamps to 0. Others are left out. */
export function turnStarts(turns: Turn[], t0: string | null, durationSec: number): Map<number, number> {
  const out = new Map<number, number>();
  if (!t0) return out;
  const base = Date.parse(t0);
  if (!Number.isFinite(base)) return out;
  for (const t of turns) {
    const at = Date.parse(t.started_at);
    if (!Number.isFinite(at)) continue;
    const sec = (at - base) / 1000;
    if (sec < -1) continue;
    if (durationSec > 0 && sec > durationSec) continue;
    out.set(t.idx, Math.max(0, sec));
  }
  return out;
}

/** Linked starts as an array sorted by time, for binary search. */
export function sortedStarts(starts: Map<number, number>): TurnStart[] {
  return [...starts.entries()].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}

/** The last linked turn whose start is <= t, or null before the first one. */
export function turnAt(starts: TurnStart[], t: number): number | null {
  let lo = 0;
  let hi = starts.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid][1] <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found < 0 ? null : starts[found][0];
}

/** Play window for one answer: starts PREROLL early, ends where the next turn starts (minus a small gap) or at the end of the file. */
export function answerWindow(
  turns: Turn[], idx: number, starts: Map<number, number>, durationSec: number,
): { from: number; to: number } | null {
  const start = starts.get(idx);
  if (start === undefined) return null;
  const from = Math.max(0, start - PREROLL_SEC);
  const pos = turns.findIndex((t) => t.idx === idx);
  const next = pos >= 0 ? turns[pos + 1] : undefined;
  const nextStart = next ? starts.get(next.idx) : undefined;
  let to = nextStart !== undefined ? nextStart - END_GAP_SEC : durationSec;
  if (!(to > from)) to = durationSec > from ? durationSec : from + 1;
  return { from, to };
}
