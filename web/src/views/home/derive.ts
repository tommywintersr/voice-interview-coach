// Pure helpers for Home (docs/plans/ui-overhaul.md §6.1). No React, no DOM, no network. Home shows no pay figures,
// scores or URLs: job rows carry company, role, verdict, app status and dates only.
import type { ProgressPayload, RepItemView, RepOverview, RepSuggestion, SessionListItem } from "../../../../server/types.ts";

const DAY_MS = 86_400_000;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** "Good morning" / "Good afternoon" / "Good evening", with the first name when there is one. */
export function greeting(now: Date, name?: string | null): string {
  const h = now.getHours();
  const part = h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
  const first = (name ?? "").trim().split(/\s+/)[0] ?? "";
  return first ? `${part}, ${first}` : part;
}

/** Monday 00:00 local of the week holding `now`. */
export function weekStart(now: Date): Date {
  const d = startOfDay(now);
  const back = (d.getDay() + 6) % 7;   // Monday = 0
  d.setDate(d.getDate() - back);
  return d;
}

/** Sessions created this calendar week (Monday on) and last week; drafts are not counted. */
export function sessionsByWeek(items: Pick<SessionListItem, "created_at" | "status">[], now: Date): { thisWeek: number; lastWeek: number } {
  const ws = weekStart(now).getTime();
  const prev = new Date(ws);
  prev.setDate(prev.getDate() - 7);
  const ps = prev.getTime();
  let thisWeek = 0;
  let lastWeek = 0;
  for (const i of items) {
    if (i.status === "draft") continue;
    const t = Date.parse(i.created_at);
    if (!Number.isFinite(t)) continue;
    if (t >= ws) thisWeek++;
    else if (t >= ps) lastWeek++;
  }
  return { thisWeek, lastWeek };
}

/** Sum of call minutes over finished interviews of the last 30 days (ProgressSession.delivery.call_minutes). */
export function practiceMinutes(progress: Pick<ProgressPayload, "sessions">, now: Date, days = 30): number {
  const from = now.getTime() - days * DAY_MS;
  let sum = 0;
  for (const s of progress.sessions) {
    const t = Date.parse(s.created_at);
    if (!Number.isFinite(t) || t < from) continue;
    sum += s.delivery?.call_minutes ?? 0;
  }
  return Math.round(sum);
}

/** A date ("YYYY-MM-DD" or "YYYY-MM-DD HH:MM") as a local Date, or null. */
export function parseLocalDate(s: string | null | undefined): Date | null {
  const m = s?.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?/);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), m[4] ? Number(m[4]) : 0, m[5] ? Number(m[5]) : 0);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "Nov 27" for a YYYY-MM-DD day (with the year when it is not this year); "" when it does not parse. */
export function shortDay(s: string | null | undefined, now: Date): string {
  const d = parseLocalDate(s);
  if (!d) return "";
  const opts: Intl.DateTimeFormatOptions = d.getFullYear() === now.getFullYear() ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" };
  return d.toLocaleDateString(undefined, opts);
}

/** Whole local days from today to `d` (0 = today). */
export function daysUntil(d: Date, now: Date): number {
  return Math.round((startOfDay(d).getTime() - startOfDay(now).getTime()) / DAY_MS);
}

type Item = SessionListItem;
const isInterview = (i: Pick<Item, "drill_of" | "rep_item" | "debrief">) => !i.drill_of && !i.rep_item && !i.debrief;
const newest = (a: Item, b: Item) => b.created_at.localeCompare(a.created_at);

export type NextStep =
  | { kind: "ready"; item: Item }
  | { kind: "review"; item: Item }
  | { kind: "drill"; view: RepItemView }
  | { kind: "weakest"; suggestion: RepSuggestion }
  | { kind: "first" }
  | { kind: "none" };

export interface NextStepInput {
  items: Item[] | null;
  reps: Pick<RepOverview, "core" | "sets" | "suggestions"> | null;
  isReview: (i: Item) => boolean;
  now: Date;
}

/** The first that applies (§6.1): a ready interview never started, notes to review,
 *  a pending drill, the weakest competency; a first run (no sessions) gets the first-feedback card. */
export function pickNextStep({ items, reps, isReview }: NextStepInput): NextStep {
  const list = [...(items ?? [])].sort(newest);
  const ready = list.find((i) => i.status === "ready" && isInterview(i));
  if (ready) return { kind: "ready", item: ready };
  const review = list.find((i) => i.status === "done" && isInterview(i) && isReview(i));
  if (review) return { kind: "review", item: review };
  const pending = reps ? [...reps.core, ...reps.sets.flatMap((s) => s.items)].find((v) => v.pending_id && !v.busy) : undefined;
  if (pending) return { kind: "drill", view: pending };
  const weakest = reps?.suggestions[0];
  if (weakest) return { kind: "weakest", suggestion: weakest };
  if (items && items.length === 0) return { kind: "first" };
  return { kind: "none" };
}

/** "today's" / "yesterday's" / "Tuesday's" / "Nov 12's" for a review card. */
export function dayPossessive(iso: string, now: Date): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "your";
  const n = -daysUntil(d, now);
  if (n <= 0) return "today's";
  if (n === 1) return "yesterday's";
  if (n <= 6) return `${d.toLocaleDateString(undefined, { weekday: "long" })}'s`;
  return `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}'s`;
}

