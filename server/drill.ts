// Re-take drills (docs/plans/drills.md §4.1, Gate review). A drill is a child session with `drill: DrillSpec`
// and a one-question plan built here in code (no planner, no Claude call).
// The core is pure so scripts/check-drills.ts can feed it fixtures; IO wrappers sit on top.
// Logging: ids, counts and ms only. Never question text, quotes or improvement text.
import {
  Debrief as DebriefSchema, DRILL_MAX_ATTEMPTS, DrillResult as DrillResultSchema, DrillSpec as DrillSpecSchema, Feedback as FeedbackSchema,
  Plan as PlanSchema, SetupInput,
} from "./types.ts";
import type {
  Debrief, DebriefQuestion, DrillAttempt, DrillOverview, DrillResult, DrillSource, DrillSpec, DrillTarget, DrillView, Feedback, Plan,
  PlanQuestion, Session, Turn, VoiceId,
} from "./types.ts";
import { createSession, deleteSessionDir, getSession, HttpError, listSessions, readJsonArtifact, updateSession, writeArtifact } from "./store.ts";
import { HISTORY_GUARD_RE, summarizePlan } from "./planner.ts";
import { questionLabel } from "./feedback.ts";
import { filterPrivateTurns, HANDOFF_GUARD_RE, PRIVATE_OUT_RE, privateTurnsFor, sessionTurns } from "./handoff.ts";
import { hasPayFigure } from "./pay.ts";
import { ROUNDS } from "./rounds.ts";
import { buildDebriefPlan, DEBRIEF_TOPIC } from "./debrief.ts";
import { REAL_TOPIC } from "./real.ts";

// ---------- Pure helpers ----------

// Local copy of feedback.ts's contentWords and STOP list (that file is shared with progress and stays unedited).
const STOP = new Set("about tell time that what with your have this were when would there their which from them they then than into been just like make made does more most some such very also only over once each".split(" "));
export function contentWords(s: string): string[] {
  return (s.toLowerCase().match(/[a-z][a-z']+/g) ?? []).filter((w) => w.length > 3 && !STOP.has(w));
}

/** Share of b's content words found in a (0 when b has none). */
export function contentOverlap(a: string, b: string): number {
  const need = contentWords(b);
  if (!need.length) return 0;
  const have = new Set(contentWords(a));
  return need.filter((w) => have.has(w)).length / need.length;
}

export function wordCount(s: string): number {
  const m = s.trim().match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu);
  return m ? m.length : 0;
}

/** The plan question whose text or alternate overlaps this interviewer turn >= 0.5 (needs >= 3 content words). */
export function askedQuestionId(text: string, plan: Plan): string | null {
  let best: string | null = null;
  let bestScore = 0;
  for (const q of plan.questions) {
    for (const src of [q.text, q.alternate ?? ""]) {
      if (contentWords(src).length < 3) continue;
      const o = contentOverlap(text, src);
      if (o >= 0.5 && o > bestScore) { best = q.id; bestScore = o; }
    }
  }
  return best;
}

const QA_RE = /(questions? for me|questions? for us|anything you(?:'d| would) like to ask)/i;
const isUser = (t: Turn | undefined): t is Turn => !!t && t.role === "user";
const posOf = (turns: Turn[], idx: number) => turns.findIndex((t) => t.idx === idx);

/** Candidate turns (Turn.idx) from the turn with idx `startIdx` onward. Stops at an interviewer turn asking a different
 *  planned question, at the candidate-questions phase, or after 4 Candidate turns. Non-answers (<= 3 words) are skipped. */
export function answerSpan(turns: Turn[], plan: Plan, startIdx: number): number[] {
  const start = posOf(turns, startIdx);
  if (start < 0) return [];
  const own = (() => {
    for (let i = start - 1; i >= 0; i--) {
      if (turns[i].role === "assistant") { const id = askedQuestionId(turns[i].text, plan); if (id) return id; }
    }
    return null;
  })();
  const out: number[] = [];
  for (let i = start; i < turns.length && out.length < 4; i++) {
    const t = turns[i];
    if (t.role === "assistant") {
      if (i === start) continue;
      if (QA_RE.test(t.text)) break;
      const id = askedQuestionId(t.text, plan);
      if (id && id !== own) break;
      continue;
    }
    if (wordCount(t.text) <= 3) continue;
    out.push(t.idx);
  }
  return out;
}

/** Position of the first interviewer turn that asks planned question `qid`, or -1. */
function askingPos(turns: Turn[], plan: Plan, qid: string): number {
  return turns.findIndex((t) => t.role === "assistant" && askedQuestionId(t.text, plan) === qid);
}

/** Turn.idx of the first Candidate turn with > 3 words after position `pos`, before another planned question is asked. */
function firstAnswerAfter(turns: Turn[], plan: Plan, pos: number, qid: string): number | null {
  for (let i = pos + 1; i < turns.length; i++) {
    const t = turns[i];
    if (t.role === "assistant") {
      const id = askedQuestionId(t.text, plan);
      if ((id && id !== qid) || QA_RE.test(t.text)) return null;
      continue;
    }
    if (wordCount(t.text) > 3) return t.idx;
  }
  return null;
}

function planSpan(turns: Turn[], plan: Plan, qid: string): number[] {
  const p = askingPos(turns, plan, qid);
  if (p < 0) return [];
  const first = firstAnswerAfter(turns, plan, p, qid);
  return first === null ? [] : answerSpan(turns, plan, first);
}

/** Trailing run of question sentences of an interviewer turn ("Okay. How comfortable...?" -> "How comfortable...?"). */
export function trailingQuestion(text: string): string {
  const sentences = text.replace(/\s+/g, " ").trim().match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g)?.map((s) => s.trim()).filter(Boolean) ?? [];
  const run: string[] = [];
  for (let i = sentences.length - 1; i >= 0; i--) {
    if (!/\?["')\]]*$/.test(sentences[i])) break;
    run.unshift(sentences[i]);
  }
  return run.join(" ");
}

/** The follow-up question text when it reads as a question on its own; else null. */
export function standalone(prevText: string): string | null {
  const q = trailingQuestion(prevText);
  if (!q || q.length > 300 || contentWords(q).length < 4) return null;
  if (HISTORY_GUARD_RE.test(q) || HANDOFF_GUARD_RE.test(q)) return null;
  return q;
}

function mmss(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function answerAtLabel(turns: Turn[], idx: number): string {
  const t0 = Date.parse(turns[0]?.started_at ?? "");
  const t = Date.parse(turns.find((x) => x.idx === idx)?.started_at ?? "");
  return Number.isFinite(t0) && Number.isFinite(t) ? `Answer at ${mmss(t - t0)}` : "Answer";
}

function labelFor(plan: Plan, turns: Turn[], qid: string | null, idx: number): string {
  return questionLabel(plan, qid) ?? answerAtLabel(turns, idx);
}

/** pay-rehearsal.md change 7 (every session): a re-take never asks about pay or logistics. True when the planned
 *  question names pay or logistics, or a follow-up copied from the interviewer does (or holds a pay figure), or the
 *  planned question it came under does. */
export function privateRetakeText(spec: DrillSpec): boolean {
  if (PRIVATE_OUT_RE.test(spec.question_text)) return true;
  if (spec.question_origin === "follow_up") {
    if (hasPayFigure(spec.question_text, "any")) return true;
    if (spec.parent_question && PRIVATE_OUT_RE.test(spec.parent_question)) return true;
  }
  return false;
}

/** Resolved spec, or null when the source does not resolve or would re-take a pay or logistics answer (pure;
 *  `specFor` turns null into 409). Change 7: no source turn is ever private. An improvement on a private turn gives
 *  null; an answer span that runs on into a private exchange (the practical question follows the last core
 *  question) is cut before its first private turn, and null when nothing is left. */
export function resolveSpec(parent: Session, plan: Plan, turns: Turn[], fb: Feedback, source: DrillSource): DrillSpec | null {
  const spec = resolveSpecRaw(parent, plan, turns, fb, source);
  if (!spec) return null;
  const priv = new Set(privateTurnsFor(parent, turns).omitted);
  if (source.kind === "improvement" && priv.has(fb.improvements[source.index]?.turn_idx ?? -1)) return null;
  const cut: number[] = [];
  for (const i of spec.source_turn_idxs) {
    if (priv.has(i)) break;
    cut.push(i);
  }
  if (!cut.length) return null;
  const out = cut.length === spec.source_turn_idxs.length ? spec : { ...spec, source_turn_idxs: cut };
  return privateRetakeText(out) ? null : out;
}

function resolveSpecRaw(parent: Session, plan: Plan, turns: Turn[], fb: Feedback, source: DrillSource): DrillSpec | null {
  const round = ROUNDS[parent.input.round];
  const caseSetup = (qid: string | null) => (round.has_case && qid !== "q1" ? plan.questions[0]?.text ?? null : null);
  const byId = (id: string | null) => (id ? plan.questions.find((q) => q.id === id) ?? null : null);
  const base = { parent_id: parent.id, source };

  const planned = (q: PlanQuestion, span: number[], improvement: DrillSpec["improvement"]): DrillSpec | null => {
    if (!span.length) return null;
    return {
      ...base,
      target_key: `q:${q.id}`,
      label: labelFor(plan, turns, q.id, span[0]),
      question_id: q.id,
      question_text: q.text,
      question_origin: "plan",
      parent_question: null,
      case_setup: caseSetup(q.id),
      intent: q.intent ?? "",
      improvement,
      source_turn_idxs: span.slice(0, 4),
    };
  };

  if (source.kind === "question") {
    const q = byId(source.question_id);
    return q ? planned(q, planSpan(turns, plan, q.id), null) : null;
  }
  if (source.kind === "debrief") return null;   // only a debrief parent has recalled questions (resolveDebriefSpec)

  const im = fb.improvements[source.index];
  if (!im || !isUser(turns.find((t) => t.idx === im.turn_idx))) return null;
  const improvement = { problem: im.problem, change: im.change, better_outline: im.better_outline };
  const q = byId(im.question_id);
  if (q) {
    // Gate change 3: an improvement with a question_id always re-takes that planned question.
    let span = planSpan(turns, plan, q.id);
    if (!span.includes(im.turn_idx)) span = answerSpan(turns, plan, im.turn_idx);
    return planned(q, span, improvement);
  }

  // question_id null: re-ask the follow-up it answered, when that reads as a question on its own.
  const pos = posOf(turns, im.turn_idx);
  let prev: Turn | null = null;
  for (let i = pos - 1; i >= 0; i--) if (turns[i].role === "assistant") { prev = turns[i]; break; }
  let gov: PlanQuestion | null = null;
  for (let i = pos - 1; i >= 0 && !gov; i--) {
    if (turns[i].role !== "assistant") continue;
    gov = byId(askedQuestionId(turns[i].text, plan));
  }
  const text = prev ? standalone(prev.text) : null;
  if (text) {
    const span = answerSpan(turns, plan, im.turn_idx);
    if (!span.length) return null;
    return {
      ...base,
      target_key: `t:${im.turn_idx}`,
      label: gov ? `${questionLabel(plan, gov.id) ?? answerAtLabel(turns, im.turn_idx)} · follow-up` : answerAtLabel(turns, im.turn_idx),
      question_id: gov?.id ?? null,
      question_text: text,
      question_origin: "follow_up",
      parent_question: gov?.text ?? null,
      case_setup: caseSetup(gov?.id ?? null),
      intent: gov?.intent ?? "",
      improvement,
      source_turn_idxs: span.slice(0, 4),
    };
  }
  if (!gov) return null;
  let span = planSpan(turns, plan, gov.id);
  if (!span.includes(im.turn_idx)) span = answerSpan(turns, plan, im.turn_idx);
  return planned(gov, span, improvement);
}

export function specFor(parent: Session, plan: Plan, turns: Turn[], fb: Feedback, source: DrillSource): DrillSpec {
  const spec = resolveSpec(parent, plan, turns, fb, source);
  if (!spec) throw new HttpError(409, "not_drillable", "That answer cannot be re-taken.");
  return spec;
}

export type BaseTarget = Omit<DrillTarget, "attempts" | "pending_id" | "blocked">;

/** Improvements first (model order, folded by key), then every planned question not yet covered (plan order). */
export function drillTargets(parent: Session, plan: Plan, turns: Turn[], fb: Feedback): BaseTarget[] {
  if (!fb.enough_signal) return [];
  const out: BaseTarget[] = [];
  const seen = new Set<string>();
  const prio = (id: string | null) => plan.questions.find((q) => q.id === id)?.priority ?? null;
  fb.improvements.forEach((_, index) => {
    const source: DrillSource = { kind: "improvement", index };
    const spec = resolveSpec(parent, plan, turns, fb, source);
    if (!spec || seen.has(spec.target_key)) return;
    seen.add(spec.target_key);
    out.push({
      key: spec.target_key, label: spec.label, question_id: spec.question_id,
      priority: spec.question_origin === "plan" ? prio(spec.question_id) : null, source,
    });
  });
  for (const q of plan.questions) {
    const key = `q:${q.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const source: DrillSource = { kind: "question", question_id: q.id };
    const ok = /^q\d{1,2}$/.test(q.id) && !!resolveSpec(parent, plan, turns, fb, source);
    out.push({ key, label: questionLabel(plan, q.id) ?? q.id, question_id: q.id, priority: q.priority, source: ok ? source : null });
  }
  return out;
}

/** Same persona and job; no chain, notes, extra sources, background or career check; length 10 for token TTL only.
 *  No pay question (a re-take is one question); phonic_auto_delete is kept (pay-rehearsal.md §2.4). */
export function drillInput(parent: SetupInput): SetupInput {
  const {
    follow_up_of: _a, share_handoff: _b, interviewer_notes: _c, resume_id: _d, use_linkedin: _e, prep_doc_id: _f, use_history: _g,
    pay_question: _h,
    ...rest
  } = parent;
  return SetupInput.parse({ ...rest, share_background_summary: false, check_against_career_history: false, length_min: 10 });
}

const FALLBACK_FOLLOW_UP = "What did you personally do?";

export function buildDrillPlan(parentPlan: Plan, spec: DrillSpec, round: Session["input"]["round"]): Plan {
  const pq = spec.question_id ? parentPlan.questions.find((q) => q.id === spec.question_id) ?? null : null;
  const clean = (s: string) => !!s.trim() && !HISTORY_GUARD_RE.test(s);
  let follow_ups = (pq?.follow_ups ?? []).filter(clean);
  if (spec.question_origin === "follow_up") follow_ups = follow_ups.filter((f) => contentOverlap(spec.question_text, f) < 0.5);
  if (!follow_ups.length) follow_ups = [FALLBACK_FOLLOW_UP];
  const alternate = spec.question_origin === "plan" && pq?.alternate && clean(pq.alternate) ? pq.alternate : null;
  return {
    interviewer: parentPlan.interviewer,
    role_brief: "",
    candidate_snapshot: "",
    questions: [{
      id: "q1", priority: "core", text: spec.question_text,
      intent: spec.intent || "Answer: own action, decision and result.",
      jd_requirement: null, follow_ups: follow_ups.slice(0, 3), alternate,
    }],
    case_facts: ROUNDS[round].has_case ? parentPlan.case_facts : null,
    boosted_keywords: parentPlan.boosted_keywords,
    basis: parentPlan.basis,
  };
}

// ---------- Re-takes from a debrief (competitor-features.md feature 8b, Gate G16, G20) ----------
// The parent is a done debrief; the target is one question he recalled (`d:<index>` in debrief.json order). The
// "before" side is his recap turn. Private (pay and logistics) questions are never re-taken. What reaches Phonic is
// the recalled question, a persona named after the voice, and the job facts every drill carries. Never the
// interviewer title, the assessment or outline, the debrief partner's persona or any other recalled question.

/** Shown to him before a debrief re-take (the owner's decision 2): the question he recalled goes to Phonic. */
export const DEBRIEF_RETAKE_NOTICE = "A re-take puts the question, as you recalled it, into the interviewer's prompt at Phonic.";
/** The drill's topic when the debrief had no role (DEBRIEF_TOPIC itself never reaches Phonic). */
export const DEBRIEF_RETAKE_TOPIC = "a question from a real interview";
const DEBRIEF_CHANGE = "Answer it the way you wish you had: one specific example, what you personally did, how you decided, and the result.";
const VOICE_NAME: Record<VoiceId, string> = { nolan: "Nolan", michelle: "Michelle", phillip: "Phillip", eleanor: "Eleanor" };

export type DebriefProblem = "no_question" | "private" | "no_turn";
const DEBRIEF_REFUSAL: Record<DebriefProblem, string> = {
  no_question: "That question is not in this debrief.",
  private: "Pay and logistics questions stay out of practice, so they can't be re-taken.",
  no_turn: "Your recap of that answer is not in the transcript, so there is nothing to compare with.",
};

const squash = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

/** G16: the stored flag, re-checked against the patterns (an older or hand-edited debrief.json cannot widen it). */
export function isPrivateDebriefQuestion(q: DebriefQuestion, turns: Turn[]): boolean {
  return q.private || PRIVATE_OUT_RE.test(q.text) || PRIVATE_OUT_RE.test(q.quote) || filterPrivateTurns(turns).omitted.includes(q.recap_turn_idx);
}

/** Why debrief question `index` cannot be re-taken, or null when it can. Pure. */
export function debriefProblem(d: Debrief, turns: Turn[], index: number): DebriefProblem | null {
  const q = d.questions[index];
  if (!q || !squash(q.text)) return "no_question";
  if (isPrivateDebriefQuestion(q, turns)) return "private";
  if (!isUser(turns.find((t) => t.idx === q.recap_turn_idx))) return "no_turn";
  return null;
}

export const debriefLabel = (index: number) => `Question ${index + 1}`;

/** Resolved spec for a debrief parent, or null (pure; `debriefSpecFor` turns null into a 409 with the reason). */
export function resolveDebriefSpec(parent: Session, d: Debrief, turns: Turn[], source: DrillSource): DrillSpec | null {
  if (source.kind !== "debrief" || debriefProblem(d, turns, source.index)) return null;
  const q = d.questions[source.index];
  const assessment = squash(q.assessment);
  return {
    parent_id: parent.id,
    source,
    target_key: `d:${source.index}`,
    label: debriefLabel(source.index),
    question_id: null,                 // the debrief plan's q1 is the partner's stub, never a re-take question
    question_text: squash(q.text),
    question_origin: "plan",
    parent_question: null,
    case_setup: null,
    intent: "",
    improvement: assessment ? { problem: assessment, change: DEBRIEF_CHANGE, better_outline: q.better_outline } : null,   // local only
    source_turn_idxs: [q.recap_turn_idx],
  };
}

export function debriefSpecFor(parent: Session, d: Debrief, turns: Turn[], source: DrillSource): DrillSpec {
  if (source.kind !== "debrief") throw new HttpError(409, "not_drillable", "Re-takes from a debrief use the questions you recalled.");
  const problem = debriefProblem(d, turns, source.index);
  if (problem) throw new HttpError(409, "not_drillable", DEBRIEF_REFUSAL[problem]);
  return resolveDebriefSpec(parent, d, turns, source)!;
}

/** One target per recalled question, in debrief order. Private questions are left out entirely (G16). */
export function debriefTargets(parent: Session, d: Debrief, turns: Turn[]): BaseTarget[] {
  const out: BaseTarget[] = [];
  d.questions.forEach((_, index) => {
    const problem = debriefProblem(d, turns, index);
    if (problem === "private" || problem === "no_question") return;
    const source: DrillSource = { kind: "debrief", index };
    out.push({ key: `d:${index}`, label: debriefLabel(index), question_id: null, priority: null, source: problem ? null : source });
  });
  return out;
}

/** drillInput, plus: a company-only debrief's placeholder topic is replaced (it would read oddly in the persona line). */
export function debriefDrillInput(parent: SetupInput): SetupInput {
  const d = drillInput(parent);
  return d.topic === DEBRIEF_TOPIC ? SetupInput.parse({ ...d, topic: DEBRIEF_RETAKE_TOPIC }) : d;
}

// ---------- Re-takes from an uploaded real interview (real-interview-lessons.md G23) ----------

/** Shown as visible text wherever a re-take starts from a real parent, and on DrillPrep (G23). */
export const REAL_RETAKE_NOTICE = "A re-take sends this one question, as the interviewer asked it, to Phonic.";

/** drillInput, plus: a company-only real interview's placeholder topic is replaced, as for a debrief. */
export function realDrillInput(parent: SetupInput): SetupInput {
  const d = drillInput(parent);
  return d.topic === REAL_TOPIC ? SetupInput.parse({ ...d, topic: DEBRIEF_RETAKE_TOPIC }) : d;
}

/** The drill plan for any parent kind. A debrief's own persona is a debrief partner and a real interview's is the real
 *  interviewer, so a re-take from either gets an interviewer named after the chosen voice. Its title is generic:
 *  interviewer_title never reaches Phonic (G16, G23). */
export function drillPlanFor(parent: Session, parentPlan: Plan, spec: DrillSpec): Plan {
  const base = parent.debrief || parent.real ? { ...parentPlan, interviewer: { name: VOICE_NAME[parent.input.voice_id], title: "Interviewer" } } : parentPlan;
  return buildDrillPlan(base, spec, parent.input.round);
}

const ACTIVE = new Set(["live", "wrapping_up", "analyzing"]);
export interface DrillRef { session: Session; result: DrillResult | null }

const byCreated = (a: DrillRef, b: DrillRef) =>
  a.session.created_at < b.session.created_at ? -1 : a.session.created_at > b.session.created_at ? 1 : a.session.id.localeCompare(b.session.id);
const isPending = (s: Session) => s.status === "ready" && !s.started_at;

/** Started attempts on one target key, oldest first, numbered 1..n. */
export function attemptsFor(drills: DrillRef[], key: string): DrillAttempt[] {
  return drills
    .filter((d) => d.session.drill?.target_key === key && !!d.session.started_at)
    .sort(byCreated)
    .map((d, i) => ({
      id: d.session.id, created_at: d.session.created_at, status: d.session.status, mode: d.session.mode,
      attempt: i + 1, verdict: d.result?.verdict ?? null, after_sec: d.result ? d.result.after.seconds : null,
    }));
}

interface KeyState { attempts: DrillAttempt[]; pending: Session | null; busy: Session | null; cap: boolean }
function keyState(drills: DrillRef[], key: string): KeyState {
  const mine = drills.filter((d) => d.session.drill?.target_key === key).sort(byCreated);
  const attempts = attemptsFor(drills, key);
  const pending = mine.find((d) => isPending(d.session))?.session ?? null;
  const busy = mine.find((d) => ACTIVE.has(d.session.status))?.session ?? null;
  return { attempts, pending, busy, cap: attempts.length >= DRILL_MAX_ATTEMPTS && !pending };
}

export function overviewFrom(targets: BaseTarget[], drills: DrillRef[]): DrillTarget[] {
  return targets.map((t) => {
    const st = keyState(drills, t.key);
    const blocked: DrillTarget["blocked"] = !t.source ? "not_asked" : st.busy ? "busy" : st.cap ? "cap" : null;
    return { ...t, attempts: st.attempts, pending_id: st.pending?.id ?? null, blocked };
  });
}

// ---------- IO ----------

function drillsOf(parentId: string): DrillRef[] {
  const out: DrillRef[] = [];
  for (const li of listSessions()) {
    if (li.drill_of !== parentId) continue;
    const s = getSession(li.id);
    if (!s?.drill) continue;
    const r = DrillResultSchema.safeParse(readJsonArtifact<unknown>(s.id, "drill_result.json"));
    out.push({ session: s, result: r.success ? r.data : null });
  }
  return out;
}

interface ParentState { plan: Plan; turns: Turn[]; fb: Feedback }

/** Parent plan, turns and notes when the parent can be re-taken; else null. */
function parentState(parent: Session): ParentState | null {
  const statusOk = parent.status === "done" || (parent.status === "error" && parent.error?.stage === "feedback");
  if (!statusOk) return null;
  const fb = FeedbackSchema.safeParse(readJsonArtifact<unknown>(parent.id, "feedback.json"));
  const plan = PlanSchema.safeParse(readJsonArtifact<unknown>(parent.id, "plan.json"));
  const turns = sessionTurns(parent);
  if (!fb.success || !fb.data.enough_signal || !plan.success || !turns?.length) return null;
  return { plan: plan.data, turns, fb: fb.data };
}

interface DebriefState { d: Debrief; plan: Plan; turns: Turn[] }

/** A done debrief's notes, stub plan and turns; else null. */
function debriefState(parent: Session): DebriefState | null {
  if (parent.status !== "done") return null;
  const d = DebriefSchema.safeParse(readJsonArtifact<unknown>(parent.id, "debrief.json"));
  const turns = sessionTurns(parent);
  if (!d.success || !turns?.length) return null;
  const plan = PlanSchema.safeParse(readJsonArtifact<unknown>(parent.id, "plan.json"));
  return { d: d.data, plan: plan.success ? plan.data : buildDebriefPlan(parent.input), turns };
}

function needParent(parentId: string): Session {
  const parent = getSession(parentId);
  if (!parent) throw new HttpError(404, "not_found", "Session not found.");
  if (parent.drill) throw new HttpError(409, "is_drill", "A re-take cannot be re-taken. Start again from the original session.");
  return parent;
}

/** The spec and the parent plan the drill plan is built from, for either parent kind (throws the 409s). */
function resolveForCreate(parent: Session, source: DrillSource): { spec: DrillSpec; parentPlan: Plan } {
  if (parent.debrief) {
    const st = debriefState(parent);
    if (!st) throw new HttpError(409, "parent_not_done", "Re-takes need a finished debrief.");
    return { spec: debriefSpecFor(parent, st.d, st.turns, source), parentPlan: st.plan };
  }
  const st = parentState(parent);
  if (!st) throw new HttpError(409, "parent_not_done", "Re-takes need a finished session with notes.");
  return { spec: specFor(parent, st.plan, st.turns, st.fb, source), parentPlan: st.plan };
}

/** Synchronous from the checks to the last write (no await), so two POSTs cannot both create a drill. */
export function createDrill(parentId: string, source: DrillSource): { id: string; reused: boolean } {
  const parent = needParent(parentId);
  const { spec, parentPlan } = resolveForCreate(parent, source);
  const ks = keyState(drillsOf(parent.id), spec.target_key);
  if (ks.pending) {
    console.log(`[drill] parent=${parent.id} reused=${ks.pending.id}`);
    return { id: ks.pending.id, reused: true };
  }
  if (ks.busy) throw new HttpError(409, "drill_busy", "A re-take of this question is still in progress.");
  if (ks.cap) throw new HttpError(409, "drill_cap", "You've re-taken this question 3 times. Try it fresh in your next session.");

  const plan = drillPlanFor(parent, parentPlan, DrillSpecSchema.parse(spec));
  const title = `Re-take · ${spec.label} · ${parent.title}`.slice(0, 160);
  const s = createSession(parent.debrief ? debriefDrillInput(parent.input) : parent.real ? realDrillInput(parent.input) : drillInput(parent.input), title);
  writeArtifact(s.id, "plan.json", plan);
  updateSession(s.id, { drill: spec, status: "ready", plan_summary: summarizePlan(plan) });
  console.log(`[drill] parent=${parent.id} created=${s.id} attempts=${ks.attempts.length}${parent.debrief ? " from=debrief" : parent.real ? " from=real" : ""}`);
  return { id: s.id, reused: false };
}

export function drillOverview(parentId: string): DrillOverview {
  const parent = needParent(parentId);
  let targets: BaseTarget[];
  if (parent.debrief) {
    const st = debriefState(parent);
    targets = st ? debriefTargets(parent, st.d, st.turns) : [];
  } else {
    const st = parentState(parent);
    targets = st ? drillTargets(parent, st.plan, st.turns, st.fb) : [];
  }
  return { parent_id: parent.id, cap: DRILL_MAX_ATTEMPTS, targets: overviewFrom(targets, drillsOf(parent.id)) };
}

/** Parent turns from the interviewer turn before the first source turn through the last source turn.
 *  A debrief re-take shows only his recap turn (the turn before it is the debrief partner, not an interviewer). */
export function beforeTurns(parentTurns: Turn[], spec: DrillSpec): Turn[] {
  if (spec.source.kind === "debrief") return parentTurns.filter((t) => spec.source_turn_idxs.includes(t.idx));
  const first = posOf(parentTurns, spec.source_turn_idxs[0]);
  const last = posOf(parentTurns, spec.source_turn_idxs[spec.source_turn_idxs.length - 1]);
  if (first < 0 || last < first) return [];
  let from = first;
  for (let i = first - 1; i >= 0; i--) if (parentTurns[i].role === "assistant") { from = i; break; }
  return parentTurns.slice(from, last + 1);
}

export function drillView(drillId: string): DrillView {
  const s = getSession(drillId);
  if (!s) throw new HttpError(404, "not_found", "Session not found.");
  if (!s.drill) throw new HttpError(409, "not_drill", "This session is not a re-take.");
  const spec = DrillSpecSchema.parse(s.drill);
  const parent = getSession(spec.parent_id);
  const parentTurns = parent ? sessionTurns(parent) : null;
  const r = DrillResultSchema.safeParse(readJsonArtifact<unknown>(s.id, "drill_result.json"));
  return {
    spec,
    parent: parent
      ? { id: parent.id, title: parent.title, created_at: parent.created_at, ...(parent.real ? { real: true, real_date: parent.real.real_date } : {}) }
      : null,
    before_turns: parentTurns ? beforeTurns(parentTurns, spec) : [],
    result: r.success ? r.data : null,
    attempts: attemptsFor(drillsOf(spec.parent_id), spec.target_key),
  };
}

/** Deletes every re-take of a parent. Refuses (and deletes nothing) while one is live. `beforeDelete` runs for every
 *  child, then `beforeLocalDelete` (the parent's own Phonic delete), and only then is any folder removed: a refusal
 *  in either removes nothing (pay-rehearsal.md review SHOULD 8). */
export async function deleteDrillsOf(parentId: string, beforeDelete: (childId: string) => Promise<void>,
  beforeLocalDelete: () => Promise<void> = async () => undefined): Promise<void> {
  const children = listSessions().filter((li) => li.drill_of === parentId);
  if (children.some((c) => c.status === "live")) {
    throw new HttpError(409, "drill_live", "A re-take of this session is live. End it first.");
  }
  for (const c of children) await beforeDelete(c.id);
  await beforeLocalDelete();
  for (const c of children) deleteSessionDir(c.id);
  if (children.length) console.log(`[drill] parent=${parentId} deleted_children=${children.length}`);
}
