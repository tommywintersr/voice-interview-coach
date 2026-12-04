// Pure helpers for the Sessions list (ui-shell-wizard.md §9.2, Gate 22). No React, no DOM, no network.
import type { SessionListItem, SessionStatus } from "../../../../server/types.ts";
import { OUTCOME_LABEL, OUTCOME_TONE } from "../../util.ts";

export type StatusGroup = "upcoming" | "in_progress" | "done" | "error";
export type StatusFilter = "all" | StatusGroup;

export const STATUS_GROUP_LABEL: Record<StatusGroup, string> = {
  upcoming: "Upcoming", in_progress: "In progress", done: "Done", error: "Error",
};
export const STATUS_FILTERS: StatusFilter[] = ["all", "upcoming", "in_progress", "done", "error"];

/** Search and the status filter only render above this many sessions. */
export const FILTER_MIN_SESSIONS = 8;

export function statusGroup(status: SessionStatus): StatusGroup {
  switch (status) {
    case "draft": case "planning": case "ready": return "upcoming";
    case "live": case "wrapping_up": case "analyzing": case "needs_input": return "in_progress";
    case "done": return "done";
    case "error": return "error";
  }
}

/** The list polls while anything is running on the server (or live). */
export function needsPoll(items: SessionListItem[] | null): boolean {
  return !!items?.some((i) => i.status === "planning" || i.status === "live" || i.status === "wrapping_up" || i.status === "analyzing");
}

export type PillTone = "neutral" | "accent" | "success" | "warning" | "danger";
export interface StatePill { label: string; tone: PillTone; icon: "spinner" | "dot" | "alert" | null }

export function statusPill(item: Pick<SessionListItem, "status" | "outcome">): StatePill {
  switch (item.status) {
    case "draft": return { label: "Draft", tone: "neutral", icon: null };
    case "planning": return { label: "Planning", tone: "accent", icon: "spinner" };
    case "ready": return { label: "Ready", tone: "accent", icon: null };
    case "live": return { label: "Live", tone: "success", icon: "dot" };
    case "wrapping_up": return { label: "Fetching transcript", tone: "accent", icon: "spinner" };
    case "analyzing": return { label: "Writing notes", tone: "accent", icon: "spinner" };
    case "done":
      return item.outcome
        ? { label: OUTCOME_LABEL[item.outcome] ?? "Notes ready", tone: OUTCOME_TONE[item.outcome] ?? "neutral", icon: null }
        : { label: "Notes ready", tone: "success", icon: null };
    case "error": return { label: "Error", tone: "danger", icon: "alert" };
    case "needs_input": return { label: "Pick your voice", tone: "warning", icon: null };
  }
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** "Today", "Yesterday", the weekday within 6 days, else "Mon D" (with the year when not this year). */
export function dayBucket(iso: string, now: Date): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Earlier";
  const diff = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (diff <= 0) return "Today";
  if (diff === 1) return "Yesterday";
  if (diff <= 6) return d.toLocaleDateString(undefined, { weekday: "long" });
  const opts: Intl.DateTimeFormatOptions = d.getFullYear() === now.getFullYear()
    ? { month: "short", day: "numeric" }
    : { month: "short", day: "numeric", year: "numeric" };
  return d.toLocaleDateString(undefined, opts);
}

export interface DayGroup { label: string; items: SessionListItem[] }

/** Newest first; consecutive items with the same bucket label share a group. */
export function groupByDay(items: SessionListItem[], now: Date): DayGroup[] {
  const sorted = [...items].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const groups: DayGroup[] = [];
  for (const it of sorted) {
    const label = dayBucket(it.created_at, now);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(it);
    else groups.push({ label, items: [it] });
  }
  return groups;
}

// ---------- kind chips (ui-overhaul.md §7.1, P7) ----------
export type SessionKind = "practice" | "drills";
export type KindFilter = "all" | "review" | SessionKind;
export const KIND_FILTERS: readonly KindFilter[] = ["all", "review", "practice", "drills"];
export const KIND_LABEL: Record<KindFilter, string> = { all: "All", review: "Needs review", practice: "Practice", drills: "Drills" };

/** The page's two sections (real-interview-lessons.md G7): real = an uploaded recording or a debrief call. */
export type SessionSection = "practice" | "real";
export function sectionOf(i: Pick<SessionListItem, "real" | "debrief">): SessionSection {
  return i.real || i.debrief ? "real" : "practice";
}

type KindItem = Pick<SessionListItem, "drill_of" | "rep_item">;
/** Drills = a re-take (`drill_of`) or a generic drill (`rep_item`); Practice = everything else (practice section only). */
export function kindOf(i: KindItem): SessionKind {
  if (i.drill_of || i.rep_item) return "drills";
  return "practice";
}

/** "Mon D, YYYY" for a stored YYYY-MM-DD real date; "" when it is missing or not a date. */
export function realDay(date: string | null | undefined): string {
  const m = date?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "";
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** `isReview` is shell/attention.ts needsReview bound to the seen list (the sidebar count's predicate). */
export function matchesKind(i: SessionListItem, kind: KindFilter, isReview: (i: SessionListItem) => boolean): boolean {
  if (kind === "all") return true;
  if (kind === "review") return isReview(i);
  return kindOf(i) === kind;
}

/** Counts over the Practice section only; real-section items never count here. */
export function countByKind(all: SessionListItem[], isReview: (i: SessionListItem) => boolean): Record<KindFilter, number> {
  const items = all.filter((i) => sectionOf(i) === "practice");
  const c: Record<KindFilter, number> = { all: items.length, review: 0, practice: 0, drills: 0 };
  for (const i of items) {
    c[kindOf(i)]++;
    if (isReview(i)) c.review++;
  }
  return c;
}

export function applyFilters(
  items: SessionListItem[], query: string, status: StatusFilter,
  kind: KindFilter = "all", isReview: (i: SessionListItem) => boolean = () => false, section?: SessionSection,
): SessionListItem[] {
  const q = query.trim().toLowerCase();
  return items.filter((i) => (!section || sectionOf(i) === section) && (status === "all" || statusGroup(i.status) === status) && (!q || i.title.toLowerCase().includes(q)) && matchesKind(i, kind, isReview));
}

export function countByGroup(items: SessionListItem[]): Record<StatusFilter, number> {
  const c: Record<StatusFilter, number> = { all: items.length, upcoming: 0, in_progress: 0, done: 0, error: 0 };
  for (const i of items) c[statusGroup(i.status)]++;
  return c;
}

export function timeOfDay(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}
