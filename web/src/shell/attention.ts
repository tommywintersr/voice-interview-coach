// Sidebar attention counts (docs/plans/ui-overhaul.md §5.5, R6; gate M3). The Sessions count, Home's "Needs your
// attention" and the Sessions "Needs review" chip all use needsReview(). Per browser: seen ids live in localStorage.
import type { SessionListItem } from "../../../server/types.ts";
import { readPref, writePref } from "./persist.ts";

export const SEEN_KEY = "app.seen";
export const SINCE_KEY = "app.seen.since";
export const SEEN_CAP = 500;
export const REVIEW_WINDOW_DAYS = 14;
/** Fired on window after markSeen, so the shell recounts without a refetch. */
export const SEEN_EVENT = "app:seenchange";

const DAY_MS = 86_400_000;

export type AttentionItem = Pick<SessionListItem, "id" | "status" | "created_at" | "drill_of" | "rep_item" | "debrief">;
export type AttentionReason = "error" | "input" | "review";

/**
 * Why an item needs attention, or null. "error": any session in error (every kind). "input": a real interview waiting
 * for "Which voice is you?" (always counted, however old). "review": a finished interview (not a drill take, rep or
 * debrief) created in the last 14 days, after `since`, and not yet seen.
 */
export function attentionReason(item: AttentionItem, seen: ReadonlySet<string>, since: number | null, now: number): AttentionReason | null {
  if (item.status === "error") return "error";
  if (item.status === "needs_input") return "input";
  if (item.drill_of || item.rep_item || item.debrief) return null;
  if (item.status !== "done") return null;
  const created = Date.parse(item.created_at);
  if (!Number.isFinite(created)) return null;
  if (now - created > REVIEW_WINDOW_DAYS * DAY_MS) return null;
  if (since !== null && created < since) return null;
  return seen.has(item.id) ? null : "review";
}

/** Pure predicate (§5.5). */
export function needsReview(item: AttentionItem, seen: ReadonlySet<string>, since: number | null, now: number): boolean {
  return attentionReason(item, seen, since, now) !== null;
}

export function attentionCount(items: readonly AttentionItem[], seen: ReadonlySet<string>, since: number | null, now: number): number {
  let n = 0;
  for (const it of items) if (needsReview(it, seen, since, now)) n += 1;
  return n;
}

/* ---------------- storage (try/catch lives in persist.ts) ---------------- */

export function readSeen(): Set<string> {
  const v = readPref<unknown[]>(SEEN_KEY, []);
  return new Set(v.filter((x): x is string => typeof x === "string"));
}

/** The first-run time in ms, or null when none is stored. */
export function readSince(): number | null {
  const v = readPref<number | null>(SINCE_KEY, null);
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Reads `since`, storing now on the first run (so old sessions never flood the count). */
export function ensureSince(now: number = Date.now()): number {
  const v = readSince();
  if (v !== null) return v;
  writePref(SINCE_KEY, now);
  return now;
}

/** Marks a session seen (newest last, capped at SEEN_CAP) and tells the shell to recount. */
export function markSeen(id: string): void {
  const prev = readPref<unknown[]>(SEEN_KEY, []).filter((x): x is string => typeof x === "string");
  if (prev[prev.length - 1] === id) return;
  const next = prev.filter((x) => x !== id);
  next.push(id);
  writePref(SEEN_KEY, next.slice(-SEEN_CAP));
  try { window.dispatchEvent(new Event(SEEN_EVENT)); } catch { /* no window (checks) */ }
}
