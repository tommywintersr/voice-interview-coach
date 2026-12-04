// Pure helpers that turn dated records into MiniBars points. No React.
import type { BarPoint } from "./MiniCharts.tsx";

const DAY_MS = 86_400_000;
const monthDay = (d: Date) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Monday 00:00 local of the week holding `d`. */
export function mondayOf(d: Date): Date {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}

/** Counts per calendar week (Monday on), oldest first, the current week last and marked current. */
export function weeklyCounts(isoDates: string[], now: Date, weeks = 8, noun: [string, string?] = ["session"]): BarPoint[] {
  const thisMonday = mondayOf(now);
  const starts: Date[] = [];
  for (let i = weeks - 1; i >= 0; i--) { const s = new Date(thisMonday); s.setDate(s.getDate() - 7 * i); starts.push(s); }
  const counts = new Array<number>(weeks).fill(0);
  const first = starts[0].getTime();
  for (const iso of isoDates) {
    const t = Date.parse(iso);
    if (!Number.isFinite(t) || t < first || t > now.getTime() + DAY_MS) continue;
    const i = Math.min(weeks - 1, Math.floor((mondayOf(new Date(t)).getTime() - first) / (7 * DAY_MS) + 0.01));
    if (i >= 0) counts[i]++;
  }
  return counts.map((n, i) => ({
    value: n,
    title: `${i === weeks - 1 ? "This week" : `Week of ${monthDay(starts[i])}`}: ${plural(n, noun[0], noun[1])}`,
    tone: i === weeks - 1 ? "current" : "base",
  }));
}

/** One bar per session's call minutes, oldest first, at most `max`, newest marked current. `sinceMs` drops older ones. */
export function sessionMinutes(sessions: Array<{ created_at: string; delivery: { call_minutes: number | null } | null }>, max = 12, sinceMs?: number): BarPoint[] {
  const rows = sessions
    .filter((s) => s.delivery?.call_minutes != null && (sinceMs === undefined || Date.parse(s.created_at) >= sinceMs))
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .slice(-max);
  return rows.map((s, i) => {
    const m = Math.round(s.delivery!.call_minutes!);
    return { value: m, title: `${monthDay(new Date(s.created_at))}: ${m} min`, tone: i === rows.length - 1 ? "current" : "base" };
  });
}
