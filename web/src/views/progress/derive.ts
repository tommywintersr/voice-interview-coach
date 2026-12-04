// Pure helpers for the Progress page (docs/plans/progress.md §5.1). No React, no DOM.
import type { CompetencyObs, CompetencySignal, ProgressPayload, ProgressSession, ProgressStory } from "../../../../server/types.ts";

export const MAX_COLUMNS = 12;

export const SIGNAL_WORD: Record<CompetencySignal, string> = {
  praised: "Praised", mixed: "Mixed", to_fix: "To fix", none: "No comment",
};

export const ROUND_SHORT: Record<string, string> = {
  recruiter: "Rec", hiring_manager: "HM", behavioral: "Beh", product_sense: "PS", technical: "Tech",
};

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function monthDay(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** m:ss */
export function fmtLen(sec: number | null | undefined): string {
  if (sec == null) return "—";
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "praised in 1 answer, 2 to fix" */
export function obsWords(o: CompetencyObs): string {
  return `praised in ${plural(o.praised, "answer")}, ${o.to_fix} to fix`;
}

/** Keeps only the sessions of one job; story counts are recomputed from the surviving uses. */
export function filterByJob(p: ProgressPayload, key: string | null): ProgressPayload {
  if (!key) return p;
  const sessions = p.sessions.filter((s) => s.job_key === key);
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const stories: ProgressStory[] = [];
  for (const st of p.stories) {
    const uses = st.uses.filter((u) => byId.has(u.session_id));
    if (uses.length === 0) continue;
    const ids = new Set(uses.map((u) => u.session_id));
    const jobs = new Set([...ids].map((id) => byId.get(id)!.job_key));
    stories.push({ ...st, uses, session_count: ids.size, job_count: jobs.size });
  }
  stories.sort((a, b) => b.session_count - a.session_count);
  return { ...p, sessions, jobs: p.jobs.filter((j) => j.key === key), stories };
}

/** Sessions that count toward competencies, delivery and stories. */
export function countedSessions(sessions: ProgressSession[]): ProgressSession[] {
  return sessions.filter((s) => s.enough_signal);
}

/** The last MAX_COLUMNS, oldest left. */
export function lastColumns<T>(items: T[]): T[] {
  return items.length > MAX_COLUMNS ? items.slice(items.length - MAX_COLUMNS) : items;
}

export type MetricKey = "length" | "talk" | "fillers" | "pace";

export function metricValue(s: ProgressSession, m: MetricKey): number | null {
  const d = s.delivery;
  if (!d) return null;
  switch (m) {
    case "length": return d.median_answer_sec;
    case "talk": return d.talk_ratio == null ? null : d.talk_ratio * 100;
    case "fillers": return d.fillers_per_min;
    case "pace": return d.wpm_median;
  }
}

export function metricSeries(sessions: ProgressSession[], m: MetricKey): Array<number | null> {
  return sessions.map((s) => metricValue(s, m));
}

/** Latest non-null value and the one before it (indexes into the series). */
export function latestAndPrevious(series: Array<number | null>): { latest: number | null; previous: number | null; latestIdx: number } {
  const idx: number[] = [];
  series.forEach((v, i) => { if (v != null) idx.push(i); });
  const li = idx.length ? idx[idx.length - 1]! : -1;
  const pi = idx.length > 1 ? idx[idx.length - 2]! : -1;
  return { latest: li >= 0 ? series[li]! : null, previous: pi >= 0 ? series[pi]! : null, latestIdx: li };
}

export function fmtMetric(m: MetricKey, v: number | null): string {
  if (v == null) return "—";
  switch (m) {
    case "length": return fmtLen(v);
    case "talk": return `${Math.round(v)}%`;
    case "fillers": return v.toFixed(1);
    case "pace": return String(Math.round(v));
  }
}
