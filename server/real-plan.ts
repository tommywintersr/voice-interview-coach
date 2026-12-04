// Finding the questions of an uploaded real interview (docs/plans/real-interview-lessons.md, Gate review G19).
// One `claude -p` call reads the interviewer turns and names the questions actually asked; verifyRealPlan keeps only
// verbatim spans of interviewer turns that askedQuestionId finds again, so delivery, the review player and re-takes
// see the session like a finished practice interview. The result is written once as plan.json (re-run reuses it).
// Logging: ids, counts and ms only. Never question text, transcript text, the company or a name.
import { z } from "zod";
import { Plan as PlanSchema } from "./types.ts";
import type { Plan, RealSpec, Session, Turn } from "./types.ts";
import { complete } from "./llm.ts";
import { llmProgress, type FieldLabels } from "./jobs.ts";
import { quoteMatches } from "./feedback.ts";
import { askedQuestionId, contentWords, trailingQuestion } from "./drill.ts";
import { filterPrivateTurns, PRIVATE_OUT_RE } from "./handoff.ts";
import { hasPayFigure } from "./pay.ts";
import { HISTORY_GUARD_RE, resolveJob } from "./planner.ts";
import { debriefRoundLabel } from "./prompt.ts";

export const REAL_PLAN_MAX = 12;   // PlannerOutput.questions max
export const REAL_FOLLOW_UPS_MAX = 3;
export const REAL_MIN_CONTENT_WORDS = 3;   // = askedQuestionId's floor
export const REAL_FALLBACK_FOLLOW_UP = "What did you personally do?";
export const REAL_NO_QUESTIONS = "No interview questions were found. The voices may be swapped: pick your voice again.";
export const REAL_INTERVIEWER_NAME = "Interviewer";
const CANDIDATE_WORDS = 20;

/** LLM output (G19). No caps: code caps. */
export const RealPlanRaw = z.object({
  questions: z.array(z.object({
    asked_turn_idx: z.number().int(),
    text: z.string(),
    intent: z.string(),
    follow_ups: z.array(z.object({ turn_idx: z.number().int(), text: z.string() })),
  })),
});
export type RealPlanRaw = z.infer<typeof RealPlanRaw>;

export const REAL_PLAN_FIELD_LABELS: FieldLabels = {
  questions: { label: "Listing the questions the interviewer asked", count: true },
};

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const unquote = (s: string) => squash(s).replace(/^["'“”‘’«»\s]+|["'“”‘’«»\s]+$/g, "");

/** A label prefix the notes and re-takes can show ("Prioritisation: …"), the same shape questionLabel reads. */
const LABEL_RE = /^([^:]{2,40}):/;

function isPrivateText(s: string): boolean {
  return PRIVATE_OUT_RE.test(s) || hasPayFigure(s, "any");
}

export interface RealPlanCtx {
  interviewer_title: string | null;
  company: string | null;
  basis: Plan["basis"];
}

export interface RealPlanResult {
  plan: Plan | null;          // null when no question survived (G19 zero-questions error)
  kept: number;
  dropped: number;            // raw questions removed by the checks
  follow_ups_kept: number;
}

/**
 * Pure (G19). A question is kept only when its turn is an interviewer turn outside the private filter; its text is a
 * verbatim span of that turn with at least 4 content words (else the turn's trailing question, else dropped); it names
 * no pay or logistics and holds no pay figure; it is the first for its turn; and askedQuestionId finds it on its own
 * turn once the plan is built. Sorted by turn, capped at 12, ids q1…; the result passes Plan.parse.
 */
export function verifyRealPlan(raw: RealPlanRaw, turns: Turn[], ctx: RealPlanCtx): RealPlanResult {
  const byIdx = new Map(turns.map((t) => [t.idx, t]));
  const priv = new Set(filterPrivateTurns(turns).omitted);
  const interviewerTurn = (i: number) => {
    const t = byIdx.get(i);
    return t && t.role === "assistant" && !priv.has(t.idx) && typeof t.text === "string" ? t : null;
  };
  const rawQs = Array.isArray(raw?.questions) ? raw.questions : [];

  type Cand = { turn: Turn; text: string; intent: string; follow_ups: RealPlanRaw["questions"][number]["follow_ups"] };
  const seen = new Set<number>();
  let cands: Cand[] = [];
  for (const q of rawQs) {
    const t = interviewerTurn(q.asked_turn_idx);
    if (!t || seen.has(t.idx)) continue;   // one question per turn: the first
    let text = unquote(q.text ?? "");
    // Floor = askedQuestionId's own (3 content words). The gate said 4, which drops ordinary behavioural
    // questions such as "Tell me about a time you disagreed with an engineering lead.".
    if (!(text && quoteMatches(text, t.text) && contentWords(text).length >= REAL_MIN_CONTENT_WORDS)) {
      text = trailingQuestion(t.text);
      if (!text || contentWords(text).length < REAL_MIN_CONTENT_WORDS) continue;
    }
    if (isPrivateText(text)) continue;
    seen.add(t.idx);
    cands.push({ turn: t, text, intent: squash(q.intent ?? ""), follow_ups: Array.isArray(q.follow_ups) ? q.follow_ups : [] });
  }
  cands.sort((a, b) => a.turn.idx - b.turn.idx);
  cands = cands.slice(0, REAL_PLAN_MAX);

  const build = (list: Cand[]): Plan => {
    const questions = list.map((c, i) => {
      const nextIdx = list[i + 1]?.turn.idx ?? Number.POSITIVE_INFINITY;
      const fus: string[] = [];
      for (const f of c.follow_ups) {
        if (fus.length >= REAL_FOLLOW_UPS_MAX) break;
        const t = interviewerTurn(f.turn_idx);
        if (!t || t.idx <= c.turn.idx || t.idx >= nextIdx) continue;
        const ft = unquote(f.text ?? "");
        if (!ft || !quoteMatches(ft, t.text) || HISTORY_GUARD_RE.test(ft) || isPrivateText(ft)) continue;
        if (!fus.includes(ft)) fus.push(ft);
      }
      const n = i + 1;
      return {
        id: `q${n}`,
        priority: "core" as const,
        text: c.text,
        intent: LABEL_RE.test(c.intent) ? c.intent : `Question ${n}: own action, decision and result.`,
        jd_requirement: null,
        follow_ups: fus.length ? fus : [REAL_FALLBACK_FOLLOW_UP],
        alternate: null,
      };
    });
    return {
      interviewer: { name: REAL_INTERVIEWER_NAME, title: ctx.interviewer_title?.trim() || REAL_INTERVIEWER_NAME },
      role_brief: "",
      candidate_snapshot: "",
      questions,
      case_facts: null,
      boosted_keywords: ctx.company ? [ctx.company] : [],
      basis: ctx.basis,
    };
  };

  // askedQuestionId picks the best match per turn; drop any question it would not find on its own turn, until stable.
  for (let guard = 0; guard <= REAL_PLAN_MAX && cands.length; guard++) {
    const p = build(cands);
    const ok = cands.filter((c, i) => askedQuestionId(c.turn.text, p) === p.questions[i].id);
    if (ok.length === cands.length) break;
    cands = ok;
  }

  if (!cands.length) return { plan: null, kept: 0, dropped: rawQs.length, follow_ups_kept: 0 };
  const plan = PlanSchema.parse(build(cands));
  const follow_ups_kept = plan.questions.reduce((n, q) => n + (q.follow_ups[0] === REAL_FALLBACK_FOLLOW_UP && q.follow_ups.length === 1 ? 0 : q.follow_ups.length), 0);
  return { plan, kept: plan.questions.length, dropped: rawQs.length - plan.questions.length, follow_ups_kept };
}

// ---------- Prompt ----------

const REAL_PLAN_SYSTEM =
  "You find the questions an interviewer actually asked in the transcript of a real job interview. You copy their words exactly. Return only the JSON object the schema describes.";

function cut(s: string, words: number): string {
  const w = squash(s).split(" ");
  return w.length > words ? `${w.slice(0, words).join(" ")}…` : w.join(" ");
}

/** Interviewer turns in full, candidate turns cut to 20 words, pay and logistics turns left out (G19). */
export function buildRealPlanPrompt(session: Session, turns: Turn[]): string {
  const real = session.real as RealSpec;
  const job = resolveJob(session.input);
  const { turns: kept } = filterPrivateTurns(turns);
  const lines = kept.map((t) => `[${t.idx}] ${t.role === "user" ? "Candidate" : "Interviewer"}: ${t.role === "user" ? cut(t.text, CANDIDATE_WORDS) : squash(t.text)}`);
  return [
    `# Interview\n- A real ${debriefRoundLabel(real.real_round)} interview, transcribed from a recording by speech recognition.\n- Company: ${job.company ?? "(not given)"}; role: ${job.role ?? "(not given)"}`,
    `# Task
List the interview questions the interviewer asked the candidate, in the order asked.
- asked_turn_idx = the [n] of the Interviewer turn that asks it.
- text = the question exactly as the interviewer said it: one contiguous span of that turn, copied character for character, usually the question sentence itself. Do not rephrase, shorten inside, merge two places or fix grammar.
- One entry per turn: when a turn asks two things, take the main question only.
- Leave out greetings, small talk, "can you hear me", the interviewer describing the company or the role, and "do you have any questions for me".
- Leave out anything about pay, salary, bonus, equity, benefits, start dates, notice periods, visas, work authorisation, other interviews or reasons for leaving.
- intent = a two- or three-word topic, a colon, then what a strong answer shows (for example "Prioritisation: how you chose, who you told and what happened").
- follow_ups = the interviewer's follow-up questions on this question, from later Interviewer turns before the next question: turn_idx = that turn's [n]; text = the follow-up copied character for character from it. [] when there are none.
- Never write a person's name in intent.
- The transcript comes from speech recognition: copy mis-heard words as they are.`,
    `# Transcript ([n] is turn_idx; candidate turns are cut to ${CANDIDATE_WORDS} words; turns about pay and logistics are left out)\n${lines.join("\n")}`,
  ].join("\n\n");
}

export type CompleteFn = typeof complete;

/** One LLM call (effort medium, 120 s), then verifyRealPlan. The caller runs it through the LLM queue. */
export async function runRealPlan(session: Session, turns: Turn[], llm: CompleteFn = complete): Promise<RealPlanResult> {
  const real = session.real;
  if (!real) throw new Error("not a real interview");
  const job = resolveJob(session.input);
  const prompt = buildRealPlanPrompt(session, turns);
  const t0 = Date.now();
  const raw = await llm({
    system: REAL_PLAN_SYSTEM, prompt, schema: RealPlanRaw, effort: "medium", timeoutMs: 120_000,
    onProgress: llmProgress(session.id, REAL_PLAN_FIELD_LABELS),
  });
  const res = verifyRealPlan(raw, turns, { interviewer_title: real.interviewer_title, company: job.company, basis: job.basis });
  console.log(`[real] questions ${session.id} ms=${Date.now() - t0} prompt_chars=${prompt.length} raw=${raw.questions?.length ?? 0} kept=${res.kept} dropped=${res.dropped} follow_ups=${res.follow_ups_kept}`);
  return res;
}
