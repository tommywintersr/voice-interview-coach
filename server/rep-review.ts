// Review of a generic-drill take (docs/plans/generic-drills.md §6, Gate 19). A repeat is compared blind with the
// previous take of the same wording through drill-compare.ts `compareDrill`, unedited. A first take gets a short
// quote-checked check against the target. Called by flows.finishJob for a rep, after delivery.json is written.
// Claude gets the question, the intent, the round rubric and the answer turns only (no JD, resume or Progress data).
// Logging: ids, counts and ms only. Never question text, quotes or transcript text.
import { REP_MIN_ANSWER_WORDS, RepCheckOutput, RepSpec as RepSpecSchema } from "./types.ts";
import type { DeliveryMetrics, RepPoint, RepResult, RepSpec, Session, Turn } from "./types.ts";
import { complete } from "./llm.ts";
import { llmProgress } from "./jobs.ts";
import { getSession, updateSession, writeArtifact } from "./store.ts";
import { sessionTurns } from "./handoff.ts";
import { quoteMatches } from "./feedback.ts";
import { resolveJob } from "./planner.ts";
import { ROUNDS } from "./rounds.ts";
import { wordCount } from "./drill.ts";
import { afterIdxOf, afterSide, answerStats, beforeSide, compareDrill, cutWords, printSide, questionDrift, type CompleteFn, type Side } from "./drill-compare.ts";
import { asDrillSpec, previousTake, repRefs, type RepRef } from "./rep.ts";

export const REP_CHECK_SYSTEM =
  "You check one spoken answer to an interview question, taken from a speech-recognition transcript, against a stated target. You are exact and neutral: every strength you name cites the candidate's own words. Return only the JSON object the schema describes.";
const MAX_POINTS = 5;
const MAX_MISSING = 3;
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

// ---------- Check pass (first take) ----------

export function buildCheckPrompt(session: Session, spec: RepSpec, a: Side, note: string | null): string {
  const round = ROUNDS[session.input.round];
  const job = resolveJob(session.input);
  const s: string[] = [];
  s.push(`# Question
- Round: ${round.label}
- Company: ${job.company ?? "(not given)"}; role: ${job.role ?? "(not given)"}
- Question: "${squash(spec.question_text)}"
- What a strong answer shows: ${spec.intent.trim() || "own action, how they decided, and a measurable result"}`);
  s.push(`# Target\nNo specific target was set. Judge against what a strong answer shows (above) and what this round tests:\n${round.rubric}`);
  s.push(`# Answer A (speech recognition; [A n] is the turn)\n${printSide(a, "A")}`);
  s.push(`# Rules
- Judge only against the target. Do not reward an answer because it is longer, more fluent or more confident. A longer answer that still misses the target does not meet it.
- Credit only what the candidate said. The interviewer's follow-ups are context; credit the candidate only for what they said in reply.
- Never add facts and do not judge whether a claim is true.
- The transcript may contain mis-heard words, names and numbers. Do not treat an odd word as a claim.
- Quotes: copy one contiguous span of the candidate's words from the given turn, character for character, 5 to 25 words. No ellipses, no added or changed words, no merging of two places. A quote must come from a Candidate turn in Answer A.`);
  s.push(`# Fields
- answered: true if the answer contains a real answer to the question, not only a request to repeat or "I don't have an example".
- target_met: "yes", "partly" or "no": how fully the answer meets the target.
- points: two to five, most important first. kind = "strength" (something the answer does for the target) or "missing" (something the target needs that the answer leaves out). aspect = 2 to 5 words. note = at most 15 words. turn and quote = the turn number n from [A n] and 5 to 25 verbatim words from that Candidate turn that show it. Every strength must have its quote filled; a missing point may use null and "".
- missing: up to three short phrases naming what the answer still leaves out of the target; [] if nothing.`);
  if (note) s.push(`# Note\n${note}`);
  return s.join("\n\n");
}

function stripQuote(q: string): string {
  return q.trim().replace(/^["'“”‘’«»\s]+|["'“”‘’«»\s]+$/g, "");
}

export interface VerifiedCheck { points: RepPoint[]; still_missing: string[]; checked: number; removed: number }

/** Same quote rules as verifyDrillCompare: >= 4 words, a Candidate turn of this side, quoteMatches. A strength with no
 *  verified quote is dropped; a missing point keeps its note without a quote, and a failed quote clears its note. */
export function verifyRepCheck(raw: RepCheckOutput, side: Side): VerifiedCheck {
  let checked = 0;
  let removed = 0;
  const points: RepPoint[] = [];
  for (const p of raw.points) {
    let quote: RepPoint["quote"] = null;
    let failed = false;
    if (p.quote.trim()) {
      checked++;
      const line = p.turn === null ? undefined : side.lines.find((l) => l.n === p.turn);
      const q = stripQuote(p.quote);
      if (line && line.turn.role === "user" && wordCount(q) >= 4 && quoteMatches(q, line.turn.text)) quote = { turn_idx: line.turn.idx, quote: q };
      else { removed++; failed = true; }
    }
    if (p.kind === "strength" && !quote) continue;
    if (points.length >= MAX_POINTS) continue;
    points.push({ kind: p.kind, aspect: cutWords(p.aspect, 60), note: failed ? "" : cutWords(p.note, 140), quote });
  }
  const still_missing = raw.missing.map((m) => cutWords(m, 140)).filter(Boolean).slice(0, MAX_MISSING);
  return { points, still_missing, checked, removed };
}

export type CheckCompleteFn = (opts: { system: string; prompt: string }) => Promise<RepCheckOutput>;
const defaultCheckComplete = (session: Session): CheckCompleteFn => ({ system, prompt }) =>
  complete({ system, prompt, schema: RepCheckOutput, effort: "medium", timeoutMs: 120_000, onProgress: llmProgress(session.id, {}) });

export interface RepStats { ms: number; prompt_chars: number; checked: number; removed: number; llm_calls: number }

/** One answer against the target. Retries once with the quote-check note when more than half of the quotes fail. */
export async function checkRep(session: Session, spec: RepSpec, after: Side, opts: {
  run?: <T>(fn: () => Promise<T>) => Promise<T>; complete?: CheckCompleteFn;
} = {}): Promise<{ answered: boolean; check: NonNullable<RepResult["check"]>; stats: RepStats }> {
  const t0 = Date.now();
  const stats: RepStats = { ms: 0, prompt_chars: 0, checked: 0, removed: 0, llm_calls: 0 };
  const run = opts.run ?? (<T>(fn: () => Promise<T>) => fn());
  const call = opts.complete ?? defaultCheckComplete(session);
  const attempt = async (note: string | null) => {
    const prompt = buildCheckPrompt(session, spec, after, note);
    stats.prompt_chars = prompt.length;
    stats.llm_calls++;
    const raw = await run(() => call({ system: REP_CHECK_SYSTEM, prompt }));
    return { raw, v: verifyRepCheck(raw, after) };
  };
  let best = await attempt(null);
  if (best.v.checked > 0 && best.v.removed * 2 > best.v.checked) {
    const retry = await attempt(
      `A previous attempt failed the quote check: ${best.v.removed} of ${best.v.checked} quotes were not exact copies of the candidate's words in the cited turn. Copy every quote character for character from the cited Candidate turn.`,
    );
    if (retry.v.removed < best.v.removed) best = retry;
  }
  stats.checked = best.v.checked;
  stats.removed = best.v.removed;
  stats.ms = Date.now() - t0;
  return {
    answered: best.raw.answered,
    check: { target_met: best.raw.target_met, points: best.v.points, still_missing: best.v.still_missing, removed_count: best.v.removed },
    stats,
  };
}

// ---------- Finish ----------

export interface ReviewOpts {
  refs?: RepRef[];                                     // injected for checks; default: every rep session on disk
  checkComplete?: CheckCompleteFn;
  compareComplete?: CompleteFn;
  order?: "before_first" | "after_first";
}

/** Pure apart from the model calls: the RepResult for this take. */
export async function reviewRep(session: Session, turns: Turn[], delivery: DeliveryMetrics | null,
  enqueue: <T>(fn: () => Promise<T>) => Promise<T>, opts: ReviewOpts = {}): Promise<{ result: RepResult; stats: RepStats }> {
  const t0 = Date.now();
  const spec = RepSpecSchema.parse(session.rep);
  const afterIdx = afterIdxOf(turns, delivery);
  const after = afterSide(turns, afterIdx);
  const answer = answerStats(after);
  const drift = questionDrift(asDrillSpec(spec, { id: session.id, turn_idxs: afterIdx.length ? afterIdx : [0] }), turns, afterIdx);
  const base = { generated_at: new Date().toISOString(), answer, question_drift: drift };
  const none: RepStats = { ms: 0, prompt_chars: 0, checked: 0, removed: 0, llm_calls: 0 };

  if (answer.words < REP_MIN_ANSWER_WORDS) {
    return { result: { ...base, mode: "not_answered", check: null, compare: null, compared_with: null }, stats: { ...none, ms: Date.now() - t0 } };
  }

  // Gate 19: a previous take whose folder or transcript has gone falls back to the check pass.
  const prev = previousTake(session, opts.refs ?? repRefs());
  const prevTurns = prev ? sessionTurns(prev.session) : null;   // read from disk: null once the folder has gone
  if (prev && prev.result && prevTurns?.length) {
    const ds = asDrillSpec(spec, { id: prev.session.id, turn_idxs: prev.result.answer.turn_idxs });
    if (beforeSide(ds, prevTurns).lines.some((l) => l.turn.role === "user")) {
      const { result, stats } = await compareDrill(session, ds, prevTurns, turns, delivery, { run: enqueue, order: opts.order, complete: opts.compareComplete });
      return {
        result: { ...base, mode: "compare", answer: result.after, question_drift: result.question_drift, check: null, compare: result, compared_with: prev.session.id },
        stats: { ms: Date.now() - t0, prompt_chars: stats.prompt_chars, checked: stats.checked, removed: stats.removed, llm_calls: stats.llm_calls },
      };
    }
  }

  const c = await checkRep(session, spec, after, { run: enqueue, complete: opts.checkComplete });
  return {
    result: c.answered
      ? { ...base, mode: "check", check: c.check, compare: null, compared_with: null }
      : { ...base, mode: "not_answered", check: null, compare: null, compared_with: null },
    stats: { ...c.stats, ms: Date.now() - t0 },
  };
}

/** Called by flows.finishJob for a rep. Failures throw (finishJob's catch sets the error at stage "feedback"). */
export async function finishRep(
  session: Session, turns: Turn[], delivery: DeliveryMetrics, enqueue: <T>(fn: () => Promise<T>) => Promise<T>, opts: ReviewOpts = {},
): Promise<void> {
  const { result, stats } = await reviewRep(session, turns, delivery, enqueue, opts);
  if (!getSession(session.id)) return;   // deleted while reviewing
  writeArtifact(session.id, "rep_result.json", result);
  updateSession(session.id, { status: "done", outcome: null, error: null });
  console.log(`[rep] session=${session.id} mode=${result.mode} ms=${stats.ms} checked=${stats.checked} removed=${stats.removed} verdict=${result.compare?.verdict ?? "-"} drift=${result.question_drift ? 1 : 0}`);
}
