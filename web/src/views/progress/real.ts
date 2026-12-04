// Pure helpers for the Real view of Progress (docs/plans/real-interview-lessons.md, gate G27). No React, no DOM.
import type { ProgressSession, RepeatedQuestion } from "../../../../server/types.ts";
import { countedSessions, plural } from "./derive.ts";

export type ProgressMode = "practice" | "real";
export const VIEWS = ["practice", "real"] as const;

/** Real interviews with enough signal needed before the patterns are worth showing (G27). */
export const REAL_MIN_COUNTED = 3;

export const REAL_TABS = ["competencies", "delivery", "stories", "repeated"] as const;
export type RealTabKey = typeof REAL_TABS[number];

/** The Sessions Real tab with the "Add a real interview" Sheet open (G9, G18). */
export const ADD_REAL_HREF = "#/sessions?tab=real&add=1";

export const FILLERS_NOT_COUNTED_LINE = "Not counted for uploaded interviews";

export function realReady(sessions: ProgressSession[]): boolean {
  return countedSessions(sessions).length >= REAL_MIN_COUNTED;
}

/** The empty-state sentence: how many are still needed. */
export function realEmptyBody(sessions: ProgressSession[]): string {
  const have = countedSessions(sessions).length;
  const need = Math.max(0, REAL_MIN_COUNTED - have);
  const base = `Patterns across your real interviews show up after ${REAL_MIN_COUNTED} of them. They are counted apart from practice.`;
  if (sessions.length === 0) return base;
  return `${base} You have ${plural(have, "real interview")} with enough signal so far; ${need} more to go.`;
}

/** Total recorded minutes over the sessions (call_minutes is the transcript's length). */
export function recordedMinutes(sessions: ProgressSession[]): number {
  return Math.round(sessions.reduce((n, s) => n + (s.delivery?.call_minutes ?? 0), 0));
}

/** "45 min", "2 h 5 min"; "" for none. */
export function fmtRecorded(min: number): string {
  if (!(min > 0)) return "";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** "asked in 3 interviews · 2 companies" */
export function repeatedLine(q: Pick<RepeatedQuestion, "count" | "jobs">): string {
  return `asked in ${plural(q.count, "interview")} · ${plural(q.jobs, "company", "companies")}`;
}

/** Repeated questions, most often asked first (stable on the server's order); entries with fewer than two interviews dropped. */
export function repeatedList(list: RepeatedQuestion[] | undefined): RepeatedQuestion[] {
  const out = (list ?? []).filter((q) => q.count >= 2 && q.session_ids.length > 0);
  return out.map((q, i) => ({ q, i })).sort((a, b) => b.q.count - a.q.count || a.i - b.i).map((x) => x.q);
}

/** True when every session's um/uh rate is null (an uploaded recording: the transcriber drops them). */
export function fillersNotCounted(sessions: ProgressSession[]): boolean {
  return sessions.length > 0 && sessions.every((s) => s.delivery?.fillers_per_min == null && s.delivery?.fillers_total == null);
}
