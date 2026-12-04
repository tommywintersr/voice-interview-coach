// Pure maths for the animated stats (review-player.md §4.4). No React, Node-testable.

export function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

/** Ease-out cubic; t is clamped to [0,1]. */
export function easeOutCubic(t: number): number {
  const c = clamp01(t);
  return 1 - Math.pow(1 - c, 3);
}

/** Value between from and to after elapsedMs of durationMs (clamped; a zero duration jumps to `to`). */
export function tweenAt(from: number, to: number, elapsedMs: number, durationMs: number): number {
  if (!(durationMs > 0)) return to;
  return from + (to - from) * easeOutCubic(elapsedMs / durationMs);
}

export interface RingArc { dash: number; gap: number; offset: number }

/**
 * Arcs for stroke-dasharray / stroke-dashoffset on circles that all start at 12 o'clock and are rotated by the caller.
 * Each arc is shortened by gapPx (when there is more than one non-empty segment) so neighbours do not touch.
 * `offset` is the negative of the arc's start distance along the circumference (dashoffset moves the pattern back).
 */
export function ringArcs(values: number[], total: number, circumference: number, gapPx = 0): RingArc[] {
  const safeTotal = total > 0 ? total : 1;
  const nonEmpty = values.filter((v) => v > 0).length;
  const gap = nonEmpty > 1 ? Math.max(0, gapPx) : 0;
  let start = 0;
  return values.map((v) => {
    const frac = clamp01(v / safeTotal);
    const len = frac * circumference;
    const dash = frac > 0 ? Math.max(0, len - gap) : 0;
    const arc: RingArc = { dash, gap: Math.max(0, circumference - dash), offset: -start };
    start += len;
    return arc;
  });
}
