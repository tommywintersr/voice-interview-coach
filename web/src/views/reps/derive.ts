// Pure helpers for the Drills pages (docs/plans/generic-drills.md, UI "Drills", code "rep"). No React, no fetch, no DOM.
// The web never imports server values, so the few constants it needs are mirrored here;
// check-reps-ui.ts asserts they stay equal to server/types.ts and server/competencies.ts.
import type {
  Competency, DrillVerdict, RepItemView, RepOverview, RepSetRequest, RepSuggestion, RepTake, RepView, SessionStatus, VoiceId,
} from "../../../../server/types.ts";
import type { PillTone } from "../../components/Pill.tsx";
import { verdictPill } from "../drill/verdict.ts";

/** Mirrors REP_DAILY_SOFT_CAP in server/types.ts. */
export const REP_DAILY_SOFT_CAP = 12;
/** Mirrors DRILL_SHOWN_MIN. */
export const REP_SHOWN_MIN = 4;
/** Upper bound of one drill in dollars (300 s at the list price), from the plan's cost line. */
export const REP_MAX_COST = 0.35;

export const REP_COST_LINE = "Each drill uses about 2 to 5 minutes of Phonic time (up to about $0.35).";
export const REP_BUILD_CAPTION = "Read on this computer by Claude. The questions it writes may name employers, projects and numbers from your resume, and those questions are sent to Phonic when you start a drill.";
export const REP_VOICE_KEY = "reps:voice";
export const REP_QUEUE_KEY = "reps:set";
export const DEFAULT_VOICE: VoiceId = "michelle";

/** Mirror of COMPETENCY_INFO (server/competencies.ts), in the same fixed order. */
export const COMPETENCY_LABEL: Record<Competency, string> = {
  motivation_fit: "Motivation & fit",
  communication: "Communication",
  ownership_impact: "Ownership & impact",
  stakeholder_influence: "Stakeholder influence",
  prioritisation_execution: "Prioritisation & execution",
  product_sense: "Product sense",
  metrics_analytics: "Metrics & analytics",
  technical_depth: "Technical depth",
  self_awareness: "Self-awareness",
};
export const COMPETENCY_ORDER = Object.keys(COMPETENCY_LABEL) as Competency[];

export function isCompetency(v: string | null | undefined): v is Competency {
  return !!v && Object.prototype.hasOwnProperty.call(COMPETENCY_LABEL, v);
}
export function competencyLabel(id: string): string {
  return isCompetency(id) ? COMPETENCY_LABEL[id] : id;
}
export function isVoice(v: unknown): v is VoiceId {
  return v === "nolan" || v === "michelle" || v === "phillip" || v === "eleanor";
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** m:ss */
export function fmtSeconds(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function dollars(n: number): string {
  return `$${(Math.round(n * 100) / 100).toFixed(2)}`;
}

/* ---------------- route query (Gate 23) ---------------- */

export interface DrillsQuery { competency: Competency | null; jd: string | null }

export function parseDrillsQuery(q: URLSearchParams | null | undefined): DrillsQuery {
  const c = q?.get("competency") ?? null;
  const clean = (v: string | null) => (v && v.trim() ? v.trim() : null);
  return { competency: isCompetency(c) ? c : null, jd: clean(q?.get("jd") ?? null) };
}

/** `#/drills` with an optional query; everything stays after the `#`. */
export function drillsHref(q?: { competency?: string; jd?: string }): string {
  const p = new URLSearchParams();
  if (q?.competency) p.set("competency", q.competency);
  if (q?.jd) p.set("jd", q.jd);
  const s = p.toString();
  return s ? `#/drills?${s}` : "#/drills";
}

/* ---------------- lists ---------------- */

export function allItemViews(o: Pick<RepOverview, "core" | "sets">): RepItemView[] {
  return [...o.core, ...o.sets.flatMap((s) => s.items)];
}
export function findItemView(o: Pick<RepOverview, "core" | "sets">, itemId: string | null | undefined): RepItemView | null {
  if (!itemId) return null;
  return allItemViews(o).find((v) => v.item.id === itemId) ?? null;
}

/** A filter keeps an item that carries the competency in either of its tags. */
export function filterViews(views: RepItemView[], competency: Competency | null): RepItemView[] {
  return competency ? views.filter((v) => v.item.competencies.includes(competency)) : views;
}

/** Groups by the item's first competency (its one priority), in fixed competency order; empty groups are left out. */
export function groupByCompetency(views: RepItemView[]): Array<{ competency: Competency; label: string; views: RepItemView[] }> {
  const out: Array<{ competency: Competency; label: string; views: RepItemView[] }> = [];
  for (const c of COMPETENCY_ORDER) {
    const vs = views.filter((v) => v.item.competencies[0] === c);
    if (vs.length) out.push({ competency: c, label: COMPETENCY_LABEL[c], views: vs });
  }
  return out;
}

/** Start / Continue / disabled "In progress" (plan §7.3). */
export function rowAction(v: Pick<RepItemView, "pending_id" | "busy">): { kind: "start" | "continue" | "busy"; label: string } {
  if (v.busy) return { kind: "busy", label: "In progress" };
  if (v.pending_id) return { kind: "continue", label: "Continue" };
  return { kind: "start", label: "Start" };
}

export function originLabel(origin: string): string | null {
  if (origin === "job") return "From the job";
  if (origin === "background") return "From your background";
  if (origin === "real") return "From a real interview";
  return null;
}

/* ---------------- take chips and pills ---------------- */

export function targetPill(t: "yes" | "partly" | "no" | null): { label: string; tone: PillTone } {
  switch (t) {
    case "yes": return { label: "Target met", tone: "success" };
    case "partly": return { label: "Partly met", tone: "accent" };
    case "no": return { label: "Not met", tone: "warning" };
  }
  return { label: "No target read", tone: "neutral" };
}

/** The pill for one take: the verdict for a repeat, the target read for a first take. */
export function takePill(t: Pick<RepTake, "result" | "verdict" | "target_met" | "status">): { label: string; tone: PillTone } {
  switch (t.result) {
    case "compare": return verdictPill(t.verdict, t.status);
    case "check": return targetPill(t.target_met);
    case "not_answered": return { label: "No answer", tone: "neutral" };
  }
  const st: SessionStatus = t.status;
  if (st === "error") return { label: "Not reviewed", tone: "warning" };
  if (st === "live" || st === "ready") return { label: "In progress", tone: "neutral" };
  return { label: "Reviewing…", tone: "neutral" };
}

export function takeChip(t: RepTake, n: number): { label: string; tone: PillTone; text: string } {
  const p = takePill(t);
  const time = t.seconds != null && t.result !== "not_answered" ? ` · ${fmtSeconds(t.seconds)}` : "";
  return { label: p.label, tone: p.tone, text: `#${n} ${p.label}${time}` };
}

/** A take better than the one before it: a verdict of improved or partly (Gate 14). */
export function isBetter(verdict: DrillVerdict | null): boolean {
  return verdict === "improved" || verdict === "partly";
}

/* ---------------- relation labels (Gate 13) ---------------- */

export const RELATION_LABEL: Record<RepView["relation"], string> = {
  first: "First take",
  same_question: "Same question, again",
  new_question: "New question, same skill",
};
export const MEMORY_LINE = "Doing better on a question you've answered before can be memory. A new question on the same skill shows whether it carries over.";
export const SAME_SKILL_LINE = "A different question on the same skill. No model compared the two; the target reads sit side by side.";

export function relationNote(r: RepView["relation"]): string | null {
  if (r === "same_question") return MEMORY_LINE;
  if (r === "new_question") return SAME_SKILL_LINE;
  return null;
}

export const PREP_FIRST = "First take: you'll get a short check against the target. Next time, it's compared with this one.";
export const PREP_REPEAT = "This take will be compared with it, blind.";

/** One priority per drill: the first missing point is "Next time"; any others sit in a closed block (Gate 12). */
export function splitMissing(list: string[]): { next: string | null; rest: string[] } {
  const clean = list.map((m) => m.trim()).filter(Boolean);
  return { next: clean[0] ?? null, rest: clean.slice(1) };
}

/* ---------------- suggestions and mixed sets ---------------- */

export function suggestionReason(s: Pick<RepSuggestion, "basis" | "sessions" | "to_fix" | "praised">): string {
  if (s.basis === "not_observed") return "No answer has been tagged with this yet";
  return `${s.to_fix} to fix, ${s.praised} praised over ${plural(s.sessions, "session")}`;
}

/** The Progress callout. It never says "weakest" without the counts; a skill nobody tagged yet is not called weak. */
export function calloutText(s: Pick<RepSuggestion, "competency" | "basis" | "sessions" | "to_fix" | "praised">): string {
  const label = competencyLabel(s.competency);
  if (s.basis === "not_observed") return `Not seen in your notes yet: ${label}.`;
  return `Weakest right now: ${label} (${suggestionReason(s)}).`;
}

export function mixMinutes(count: number): number { return count * REP_SHOWN_MIN; }
export function mixCost(count: number): string { return dollars(count * REP_MAX_COST); }

export function mixCopy(count: number): string {
  return `Mixed set: ${plural(count, "drill")} on ${plural(count, "skill")}, about ${mixMinutes(count)} minutes, up to about ${mixCost(count)} of Phonic time. Mixing skills feels harder than repeating one. That is expected, and it is what makes the practice carry over.`;
}
export const MIX_LOCKED = "Mixed sets open up once you've done a drill on two different skills.";

/* ---------------- the web-only mixed-set queue (Gate 11) ---------------- */

export interface RepQueue { item_ids: string[]; next: number }
export interface StorageLike { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }

function defaultStorage(kind: "local" | "session"): StorageLike | null {
  try {
    const g = globalThis as unknown as { localStorage?: StorageLike; sessionStorage?: StorageLike };
    return (kind === "local" ? g.localStorage : g.sessionStorage) ?? null;
  } catch { return null; }
}

export function parseQueue(raw: string | null | undefined): RepQueue | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { item_ids?: unknown; next?: unknown };
    if (!Array.isArray(v.item_ids) || !v.item_ids.every((x) => typeof x === "string") || v.item_ids.length < 2) return null;
    if (typeof v.next !== "number" || !Number.isInteger(v.next) || v.next < 1 || v.next > v.item_ids.length) return null;
    return { item_ids: v.item_ids as string[], next: v.next };
  } catch { return null; }
}
export function readQueue(st: StorageLike | null = defaultStorage("session")): RepQueue | null {
  try { return parseQueue(st?.getItem(REP_QUEUE_KEY)); } catch { return null; }
}
export function writeQueue(q: RepQueue, st: StorageLike | null = defaultStorage("session")): void {
  try { st?.setItem(REP_QUEUE_KEY, JSON.stringify(q)); } catch { /* storage unavailable: the set just is not remembered */ }
}
export function clearQueue(st: StorageLike | null = defaultStorage("session")): void {
  try { st?.removeItem(REP_QUEUE_KEY); } catch { /* ignore */ }
}

/**
 * Where a finished drill sits in the active queue. `null` when there is no queue or this drill is not the one the queue
 * last started (leaving the flow drops it). `nextItemId` is null after the last drill.
 */
export function queuePosition(q: RepQueue | null, itemId: string): { position: number; total: number; nextItemId: string | null } | null {
  if (!q || q.item_ids[q.next - 1] !== itemId) return null;
  return { position: q.next, total: q.item_ids.length, nextItemId: q.item_ids[q.next] ?? null };
}

/* ---------------- stored voice ---------------- */

export function readVoice(st: StorageLike | null = defaultStorage("local")): VoiceId {
  try {
    const v = st?.getItem(REP_VOICE_KEY);
    return isVoice(v) ? v : DEFAULT_VOICE;
  } catch { return DEFAULT_VOICE; }
}
export function storeVoice(v: VoiceId, st: StorageLike | null = defaultStorage("local")): void {
  try { st?.setItem(REP_VOICE_KEY, v); } catch { /* storage unavailable */ }
}

/* ---------------- daily soft cap (Gate 15) ---------------- */

export function todayLine(today: { started: number; cap: number }): string {
  return `${today.started} of ${today.cap} today`;
}
export function capPrompt(started: number = REP_DAILY_SOFT_CAP): string {
  return `You've started ${started} drills in the last 24 hours (up to about ${dollars(started * REP_MAX_COST)}). Start another?`;
}

/* ---------------- build panel ---------------- */

export function resumeForJd<R extends { id: string; jd_id: string | null }>(resumes: R[], jdId: string): R | null {
  if (!jdId) return null;
  return resumes.find((r) => r.jd_id === jdId) ?? null;
}

/** null until something is chosen (the server refuses an empty request). The career-history box only counts without a resume. */
export function buildSetRequest(jdId: string, resumeId: string, useCareer: boolean): RepSetRequest | null {
  const body: RepSetRequest = { use_career_history: useCareer && !resumeId };
  if (jdId) body.jd_id = jdId;
  if (resumeId) body.resume_id = resumeId;
  return body.jd_id || body.resume_id || body.use_career_history ? body : null;
}

/* ---------------- Progress: drills section (Gate 14) ---------------- */

export interface DrillRow {
  id: Competency; label: string;
  takes: number; repeats: number; better: number;
  last: { label: string; tone: PillTone } | null;
}

export function betterLine(r: Pick<DrillRow, "takes" | "repeats" | "better">): string {
  const base = plural(r.takes, "take");
  return r.repeats > 0 ? `${base} · better in ${r.better} of ${plural(r.repeats, "repeat")}` : base;
}

/** One row per competency with takes in the last `days` days. Counts only; no averages, no percentages. */
export function drillRows(o: Pick<RepOverview, "core" | "sets">, nowMs: number, days = 30): DrillRow[] {
  const cutoff = nowMs - days * 86_400_000;
  const by = new Map<Competency, Array<{ t: RepTake }>>();
  for (const v of allItemViews(o)) {
    const c = v.item.competencies[0];
    for (const t of v.takes) {
      const at = Date.parse(t.created_at);
      if (t.result === null || !Number.isFinite(at) || at < cutoff) continue;
      by.set(c, [...(by.get(c) ?? []), { t }]);
    }
  }
  const rows: DrillRow[] = [];
  for (const c of COMPETENCY_ORDER) {
    const list = by.get(c);
    if (!list?.length) continue;
    const repeats = list.filter((x) => x.t.result === "compare");
    const newest = [...list].sort((a, b) => Date.parse(b.t.created_at) - Date.parse(a.t.created_at))[0].t;
    rows.push({
      id: c, label: COMPETENCY_LABEL[c], takes: list.length, repeats: repeats.length,
      better: repeats.filter((x) => isBetter(x.t.verdict)).length, last: takePill(newest),
    });
  }
  return rows;
}
