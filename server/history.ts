// Practice history for the planner (improvements B2). Reads past sessions through store.ts exports only.
// Real-interview debriefs (competitor-features.md G17) feed it too: their recalled questions go to the front of
// asked_before and their weak ones to the front of items. Private (pay, logistics) questions never do.
// Uploaded real interviews (real-interview-lessons.md G25) are collected the same way: their found questions and their
// improvements go to the front. A job with no real interview or debrief gives exactly the practice-only result.
import { Debrief as DebriefSchema, Feedback } from "./types.ts";
import type { Debrief, Plan, Session } from "./types.ts";
import { getSession, listSessions, readJsonArtifact } from "./store.ts";
import { PRIVATE_OUT_RE, privateTurnsFor, sessionTurns } from "./handoff.ts";

export interface PracticeHistory {
  items: Array<{ problem: string; change: string; asked_as: string | null }>;
  asked_before: string[];
}

const MAX_ITEMS = 3;
const MAX_ASKED = 10;
const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

export function sameTarget(a: Session, b: Session): boolean {
  if (a.input.jd_id && a.input.jd_id === b.input.jd_id) return true;
  const ca = norm(a.input.company);
  return !!ca && ca === norm(b.input.company);
}

/** An improvement about pay or logistics (or one whose amounts were masked): left out of practice history, as is one
 *  on a private turn. handoff.ts imports sameTarget from here; its exports are read at call time only. */
export function privateHistoryItem(problem: string, change: string): boolean {
  return [problem, change].some((s) => PRIVATE_OUT_RE.test(s ?? "") || (s ?? "").includes("[amount]"));
}

const DEBRIEF_FALLBACK_CHANGE = "Answer with one specific example: your own action, how you decided and the result";
const endTrim = (s: string) => s.replace(/\s+/g, " ").trim().replace(/[\s.!?;:]+$/, "");

/** What one finished debrief adds to the planner's history (G17). Private questions never; weak ones become items
 *  only when the recap cleared the notes floor. Pure. */
export function debriefHistoryParts(d: Debrief): { asked: string[]; items: PracticeHistory["items"] } {
  const pub = d.questions.filter((q) => !q.private && q.text.trim());
  return {
    asked: pub.map((q) => q.text.trim()),
    items: d.enough_signal
      ? pub.filter((q) => q.status === "weak" && q.assessment.trim()).map((q) => ({
          problem: endTrim(q.assessment),
          change: endTrim(q.better_outline[0] ?? "") || DEBRIEF_FALLBACK_CHANGE,
          asked_as: q.text.trim(),
        }))
      : [],
  };
}

/** What one uploaded real interview adds to the planner's history (G25): its found questions (never private ones) and,
 *  once its notes are done with enough signal, its improvements under the practice filters, each list capped as
 *  practice is. Reads plan.json, feedback.json and the transcript. */
export function realHistoryParts(s: Session): { asked: string[]; items: PracticeHistory["items"] } {
  const asked: string[] = [];
  const items: PracticeHistory["items"] = [];
  const plan = readJsonArtifact<Plan>(s.id, "plan.json");
  const seen = new Set<string>();
  for (const q of plan?.questions ?? []) {
    const t = (q.text ?? "").trim();
    const k = norm(t);
    if (!k || seen.has(k) || PRIVATE_OUT_RE.test(t) || asked.length >= MAX_ASKED) continue;
    seen.add(k);
    asked.push(t);
  }
  if (s.status !== "done") return { asked, items };
  const parsed = Feedback.safeParse(readJsonArtifact<unknown>(s.id, "feedback.json"));
  if (!parsed.success || !parsed.data.enough_signal) return { asked, items };
  let priv: Set<number> | null = null;
  for (const imp of parsed.data.improvements) {
    if (items.length >= MAX_ITEMS) break;
    if (privateHistoryItem(imp.problem, imp.change)) continue;
    if (!priv) { const t = sessionTurns(s); priv = new Set(t ? privateTurnsFor(s, t).omitted : []); }
    if (priv.has(imp.turn_idx)) continue;
    const asked_as = imp.question_id ? plan?.questions?.find((q) => q.id === imp.question_id)?.text.trim() ?? null : null;
    if (asked_as && PRIVATE_OUT_RE.test(asked_as)) continue;
    items.push({ problem: imp.problem.trim(), change: imp.change.trim(), asked_as });
  }
  return { asked, items };
}

export function practiceHistory(current: Session): PracticeHistory | null {
  let items: PracticeHistory["items"] = [];
  let asked: string[] = [];
  const seen = new Set<string>();
  const realAsked: string[] = [];
  const realItems: PracticeHistory["items"] = [];
  for (const li of listSessions()) {
    if (li.drill_of || li.rep_item || li.id === current.id || li.created_at >= current.created_at) continue;
    if (li.debrief) {
      // G17: debriefs never enter the plan/feedback loop below, so their stub question is never listed.
      if (li.status !== "done") continue;
      const s = getSession(li.id);
      if (!s || !sameTarget(current, s)) continue;
      const d = DebriefSchema.safeParse(readJsonArtifact<unknown>(s.id, "debrief.json"));
      if (!d.success) continue;
      const parts = debriefHistoryParts(d.data);
      realAsked.push(...parts.asked);
      realItems.push(...parts.items);
      continue;
    }
    if (li.real) {
      // real-interview-lessons.md G25: uploaded real interviews are collected like debriefs (front of both lists).
      const s = getSession(li.id);
      if (!s || !sameTarget(current, s)) continue;
      const parts = realHistoryParts(s);
      realAsked.push(...parts.asked);
      realItems.push(...parts.items);
      continue;
    }
    const s = getSession(li.id);
    if (!s) continue;
    const plan = readJsonArtifact<Plan>(s.id, "plan.json");
    if (plan?.questions && sameTarget(current, s)) {
      for (const q of plan.questions) {
        const k = norm(q.text);
        if (k && !seen.has(k) && asked.length < MAX_ASKED) { seen.add(k); asked.push(q.text.trim()); }
      }
    }
    if (s.status !== "done" || items.length >= MAX_ITEMS) continue;
    const parsed = Feedback.safeParse(readJsonArtifact<unknown>(s.id, "feedback.json"));
    if (!parsed.success || !parsed.data.enough_signal) continue;
    let priv: Set<number> | null = null;
    for (const imp of parsed.data.improvements) {
      if (items.length >= MAX_ITEMS) break;
      // pay-rehearsal.md change 7: pay coaching never steers later plans (by its words, or by the turn it is about).
      if (privateHistoryItem(imp.problem, imp.change)) continue;
      if (!priv) { const t = sessionTurns(s); priv = new Set(t ? privateTurnsFor(s, t).omitted : []); }
      if (priv.has(imp.turn_idx)) continue;
      const asked_as = imp.question_id ? plan?.questions?.find((q) => q.id === imp.question_id)?.text.trim() ?? null : null;
      items.push({ problem: imp.problem.trim(), change: imp.change.trim(), asked_as });
    }
  }
  // Real questions first (they are what the company actually asks), within the same caps. No debrief: unchanged.
  if (realAsked.length || realItems.length) {
    const merged: string[] = [];
    const mseen = new Set<string>();
    for (const t of [...realAsked, ...asked]) {
      const k = norm(t);
      if (k && !mseen.has(k) && merged.length < MAX_ASKED) { mseen.add(k); merged.push(t); }
    }
    asked = merged;
    items = [...realItems, ...items].slice(0, MAX_ITEMS);
  }
  return items.length || asked.length ? { items, asked_before: asked } : null;
}
