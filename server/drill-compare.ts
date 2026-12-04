// Before/after comparison of a re-take (docs/plans/drills.md §4.3, Gate review changes 2, 10, 11, 15).
// Blind: the two answers go to Claude as A and B in random order, renumbered per side; code maps them back.
// Logging: ids, counts and ms only. Never question text, quotes or transcript text.
import crypto from "node:crypto";
import { DrillCompareOutput, DrillSpec as DrillSpecSchema } from "./types.ts";
import type { AnswerStats, DeliveryMetrics, DrillDelta, DrillResult, DrillSpec, DrillVerdict, Session, Turn } from "./types.ts";
import { complete } from "./llm.ts";
import { llmProgress } from "./jobs.ts";
import { getSession, updateSession, writeArtifact } from "./store.ts";
import { sessionTurns } from "./handoff.ts";
import { quoteMatches } from "./feedback.ts";
import { resolveJob } from "./planner.ts";
import { speechStats } from "./speech.ts";
import { ROUNDS } from "./rounds.ts";
import { contentOverlap, contentWords, wordCount } from "./drill.ts";

export const DRILL_SYSTEM =
  "You compare two spoken answers to the same interview question, taken from speech-recognition transcripts. You are exact and neutral: every point you make cites the candidate's own words. Return only the JSON object the schema describes.";

export const REVEAL_RE = /\b(again|re-?take|last time|first time|this time|earlier)\b/i;
const MIN_AFTER_WORDS = 20;
const MAX_DELTAS = 5;
const MAX_MISSING = 3;

export type Order = "before_first" | "after_first";
type Letter = "A" | "B";

// ---------- Sides ----------

export interface SideLine { n: number; turn: Turn }
export interface Side { lines: SideLine[] }

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** Turns with idx from `from` through `to` (inclusive, by position), renumbered 1..n. */
function sideOf(turns: Turn[], from: number, to: number): Side {
  const a = turns.findIndex((t) => t.idx === from);
  const b = turns.findIndex((t) => t.idx === to);
  if (a < 0 || b < a) return { lines: [] };
  return { lines: turns.slice(a, b + 1).filter((t) => squash(t.text ?? "")).map((turn, i) => ({ n: i + 1, turn })) };
}

export function beforeSide(spec: DrillSpec, parentTurns: Turn[]): Side {
  const ids = spec.source_turn_idxs;
  return sideOf(parentTurns, ids[0], ids[ids.length - 1]);
}

export function afterIdxOf(drillTurns: Turn[], delivery: DeliveryMetrics | null): number[] {
  const fromDelivery = (delivery?.answers ?? []).map((a) => a.turn_idx).filter((i) => drillTurns.some((t) => t.idx === i && t.role === "user"));
  if (fromDelivery.length) return fromDelivery;
  return drillTurns.filter((t) => t.role === "user" && wordCount(t.text ?? "") > 3).map((t) => t.idx);
}

export function afterSide(drillTurns: Turn[], afterIdx: number[]): Side {
  if (!afterIdx.length) return { lines: [] };
  return sideOf(drillTurns, Math.min(...afterIdx), Math.max(...afterIdx));
}

export function printSide(side: Side, letter: Letter): string {
  return side.lines.map(({ n, turn }) => {
    if (turn.role === "user") return `[${letter} ${n}] Candidate: ${squash(turn.text)}`;
    const t = squash(turn.text);
    return `[${letter} ${n}] Interviewer: ${REVEAL_RE.test(t) ? "(follow-up question)" : t}`;
  }).join("\n");
}

// ---------- Stats and drift ----------

export function answerStats(side: Side): AnswerStats {
  const user = side.lines.map((l) => l.turn).filter((t) => t.role === "user");
  let words = 0;
  let seconds = 0;
  let estimated = false;
  for (const t of user) {
    const w = wordCount(t.text);
    words += w;
    const d = t.duration_ms;
    const wpm = d && d > 0 ? w / (d / 60_000) : null;
    if (d !== null && d > 0 && wpm !== null && wpm >= 40 && wpm <= 400) seconds += Math.round(d / 1000);
    else { seconds += Math.round((w / 150) * 60); estimated = true; }
  }
  const f = speechStats(user).fillers;
  return { turn_idxs: user.map((t) => t.idx), words, seconds, estimated, fillers: Object.values(f).reduce((n, v) => n + v, 0) };
}

/** True when the question asked in the drill kept < 30% of question_text's content words. */
export function questionDrift(spec: DrillSpec, drillTurns: Turn[], afterIdx: number[]): boolean {
  if (!afterIdx.length || contentWords(spec.question_text).length < 3) return false;
  const first = drillTurns.findIndex((t) => t.idx === Math.min(...afterIdx));
  let asked: Turn | null = null;
  for (let i = first - 1; i >= 0; i--) if (drillTurns[i].role === "assistant") { asked = drillTurns[i]; break; }
  if (!asked) return false;
  return contentOverlap(asked.text, spec.question_text) < 0.3;
}

// ---------- Prompt ----------

export function buildComparePrompt(session: Session, spec: DrillSpec, a: Side, b: Side, note: string | null): string {
  const round = ROUNDS[session.input.round];
  const job = resolveJob(session.input);
  const s: string[] = [];
  s.push(`# Question
- Round: ${round.label}
- Company: ${job.company ?? "(not given)"}; role: ${job.role ?? "(not given)"}
- Question: "${squash(spec.question_text)}"
- What a strong answer shows: ${spec.intent.trim() || "own action, how they decided, and a measurable result"}`);
  s.push(spec.source.kind === "improvement" && spec.improvement
    ? `# Target\nA strong answer to this question does the following:\n- ${squash(spec.improvement.change)}`
    : `# Target\nNo specific target was set. Judge against what a strong answer shows (above) and what this round tests:\n${round.rubric}`);
  s.push(`# Answer A (speech recognition; [A n] is the turn)\n${printSide(a, "A")}`);
  s.push(`# Answer B (speech recognition; [B n] is the turn)\n${printSide(b, "B")}`);
  s.push(`# Rules
- A and B are two attempts by the same candidate at the same question, in no particular order. Judge each on its own words.
- Judge only against the target. Do not prefer an answer because it is longer, more fluent or more confident. A longer answer that still misses the target is not better.
- Credit only what the candidate said. The interviewer's follow-ups are context; credit the candidate only for what they said in reply.
- Never add facts and do not judge whether a claim is true.
- The transcript may contain mis-heard words, names and numbers. Do not treat an odd word as a claim.
- Quotes: copy one contiguous span of the candidate's words from the given turn, character for character, 5 to 25 words. No ellipses, no added or changed words, no merging of two places. An A quote must come from a Candidate turn in Answer A, a B quote from a Candidate turn in Answer B.`);
  s.push(`# Fields
- answered: a / b = true if that attempt contains a real answer to the question, not only a request to repeat or "I don't have an example".
- target_met: a / b = "yes", "partly" or "no": how fully that attempt meets the target.
- deltas: two to five aspects of the target where A and B differ most, most important first (for example own decision, measurable result, structure, length, the example chosen). aspect = 2 to 5 words. favours = "A", "B" or "neither". a_note and b_note = at most 15 words each on what that attempt does for this aspect. a_turn and a_quote = the turn number n from [A n] and the verbatim words from A that show it, or null and "" if A has nothing to quote for it; the same for b_turn and b_quote. The answer you favour must have its quote filled.
- missing: a / b = up to three short phrases naming what that attempt still leaves out of the target; [] if nothing.`);
  if (note) s.push(`# Note\n${note}`);
  return s.join("\n\n");
}

// ---------- Verification ----------

function stripQuote(q: string): string {
  return q.trim().replace(/^["'“”‘’«»\s]+|["'“”‘’«»\s]+$/g, "");
}

/** Cut at a word boundary. */
export function cutWords(s: string, max: number): string {
  const t = squash(s);
  if (t.length <= max) return t;
  const sp = t.lastIndexOf(" ", max);
  return (sp > 0 ? t.slice(0, sp) : t.slice(0, max)).replace(/[\s,;:.-]+$/, "");
}

export interface VerifiedQuote { n: number; quote: string }
export interface VerifiedDelta {
  aspect: string; favours: "A" | "B" | "neither";
  a_note: string; b_note: string;
  a: VerifiedQuote | null; b: VerifiedQuote | null;
}
export interface Verified { deltas: VerifiedDelta[]; checked: number; removed: number }

function checkQuote(side: Side, n: number | null, quote: string): VerifiedQuote | null {
  if (n === null) return null;
  const line = side.lines.find((l) => l.n === n);
  const q = stripQuote(quote);
  if (!line || line.turn.role !== "user" || wordCount(q) < 4 || !quoteMatches(q, line.turn.text)) return null;
  return { n, quote: q };
}

export function verifyDrillCompare(raw: DrillCompareOutput, a: Side, b: Side): Verified {
  let checked = 0;
  let removed = 0;
  const kept: VerifiedDelta[] = [];
  for (const d of raw.deltas) {
    const one = (side: Side, n: number | null, quote: string, note: string) => {
      if (!quote.trim()) return { q: null as VerifiedQuote | null, note, failed: false };
      checked++;
      const q = checkQuote(side, n, quote);
      if (!q) { removed++; return { q: null, note: "", failed: true }; }
      return { q, note, failed: false };
    };
    const ra = one(a, d.a_turn, d.a_quote, d.a_note);
    const rb = one(b, d.b_turn, d.b_quote, d.b_note);
    const keep = d.favours === "A" ? !!ra.q : d.favours === "B" ? !!rb.q : !!(ra.q || rb.q);
    if (!keep || kept.length >= MAX_DELTAS) continue;
    kept.push({
      aspect: cutWords(d.aspect, 60), favours: d.favours,
      a_note: cutWords(ra.note, 140), b_note: cutWords(rb.note, 140), a: ra.q, b: rb.q,
    });
  }
  return { deltas: kept, checked, removed };
}

// ---------- Mapping and verdict ----------

const R = { no: 0, partly: 1, yes: 2 } as const;
type Met = keyof typeof R;

export function verdictFor(met: { before: Met; after: Met }, answeredAfter: boolean, deltas: Pick<DrillDelta, "direction">[]): DrillVerdict {
  if (!answeredAfter) return "not_answered";
  const better = deltas.filter((d) => d.direction === "better").length;
  const worse = deltas.filter((d) => d.direction === "worse").length;
  const rb = R[met.before];
  const ra = R[met.after];
  if (ra > rb && better >= 1) return met.after === "yes" ? "improved" : "partly";
  if (ra < rb && worse >= 1) return "worse";
  if (ra === rb && better - worse >= 2) return "partly";
  if (ra === rb && worse - better >= 2) return "worse";
  return "same";
}

export interface CompareOutcome {
  deltas: DrillDelta[]; target_met: { before: Met; after: Met }; verdict: DrillVerdict; still_missing: string[];
}

export function mapCompare(raw: DrillCompareOutput, v: Verified, order: Order, before: Side, after: Side): CompareOutcome {
  const bL: Letter = order === "before_first" ? "A" : "B";
  const aL: Letter = bL === "A" ? "B" : "A";
  const key = (l: Letter) => (l === "A" ? "a" : "b") as "a" | "b";
  const realIdx = (side: Side, q: VerifiedQuote | null) => {
    if (!q) return null;
    const line = side.lines.find((l) => l.n === q.n);
    return line ? { turn_idx: line.turn.idx, quote: q.quote } : null;
  };
  const deltas: DrillDelta[] = v.deltas.map((d) => ({
    aspect: d.aspect,
    direction: d.favours === aL ? "better" : d.favours === bL ? "worse" : "same",
    before_note: bL === "A" ? d.a_note : d.b_note,
    after_note: aL === "A" ? d.a_note : d.b_note,
    before: realIdx(before, bL === "A" ? d.a : d.b),
    after: realIdx(after, aL === "A" ? d.a : d.b),
  }));
  const target_met = { before: raw.target_met[key(bL)], after: raw.target_met[key(aL)] };
  return {
    deltas, target_met,
    verdict: verdictFor(target_met, raw.answered[key(aL)], deltas),
    still_missing: raw.missing[key(aL)].map((m) => cutWords(m, 140)).filter(Boolean).slice(0, MAX_MISSING),
  };
}

// ---------- Core ----------

export type CompleteFn = (opts: { system: string; prompt: string }) => Promise<DrillCompareOutput>;
const defaultComplete = (session: Session): CompleteFn => ({ system, prompt }) =>
  complete({ system, prompt, schema: DrillCompareOutput, effort: "medium", timeoutMs: 120_000, onProgress: llmProgress(session.id, {}) });

export interface CompareStats { ms: number; prompt_chars: number; checked: number; removed: number; llm_calls: number }

/** Compare a re-take with its first answer. Pure apart from the LLM call (injected for checks). */
export async function compareDrill(
  session: Session, spec: DrillSpec, parentTurns: Turn[], drillTurns: Turn[], delivery: DeliveryMetrics | null,
  opts: { order?: Order; run?: <T>(fn: () => Promise<T>) => Promise<T>; complete?: CompleteFn } = {},
): Promise<{ result: DrillResult; stats: CompareStats }> {
  const t0 = Date.now();
  const before = beforeSide(spec, parentTurns);
  const afterIdx = afterIdxOf(drillTurns, delivery);
  const after = afterSide(drillTurns, afterIdx);
  const bStats = answerStats(before);
  const aStats = answerStats(after);
  const drift = questionDrift(spec, drillTurns, afterIdx);
  const order: Order = opts.order ?? (crypto.randomInt(2) ? "after_first" : "before_first");
  const stats: CompareStats = { ms: 0, prompt_chars: 0, checked: 0, removed: 0, llm_calls: 0 };

  if (aStats.words < MIN_AFTER_WORDS) {
    stats.ms = Date.now() - t0;
    return {
      stats,
      result: {
        generated_at: new Date().toISOString(), verdict: "not_answered", target_met: null, deltas: [], still_missing: [],
        before: bStats, after: aStats, removed_count: 0, question_drift: drift, order,
      },
    };
  }

  const [A, B] = order === "before_first" ? [before, after] : [after, before];
  const run = opts.run ?? (<T>(fn: () => Promise<T>) => fn());
  const call = opts.complete ?? defaultComplete(session);
  const attempt = async (note: string | null) => {
    const prompt = buildComparePrompt(session, spec, A, B, note);
    stats.prompt_chars = prompt.length;
    stats.llm_calls++;
    const raw = await run(() => call({ system: DRILL_SYSTEM, prompt }));
    return { raw, v: verifyDrillCompare(raw, A, B) };
  };
  let best = await attempt(null);
  if (best.v.checked > 0 && best.v.removed * 2 > best.v.checked) {
    const retry = await attempt(
      `A previous attempt failed the quote check: ${best.v.removed} of ${best.v.checked} quotes were not exact copies of the candidate's words in the cited turn. Copy every quote character for character from the cited Candidate turn.`,
    );
    if (retry.v.removed < best.v.removed) best = retry;
  }
  const m = mapCompare(best.raw, best.v, order, before, after);
  stats.checked = best.v.checked;
  stats.removed = best.v.removed;
  stats.ms = Date.now() - t0;
  return {
    stats,
    result: {
      generated_at: new Date().toISOString(), verdict: m.verdict, target_met: m.target_met, deltas: m.deltas,
      still_missing: m.still_missing, before: bStats, after: aStats, removed_count: best.v.removed, question_drift: drift, order,
    },
  };
}

/** Called by flows.finishJob for a drill, after delivery.json is written. Failures throw (finishJob's catch sets the error). */
export async function finishDrill(
  session: Session, turns: Turn[], delivery: DeliveryMetrics, enqueue: <T>(fn: () => Promise<T>) => Promise<T>,
): Promise<void> {
  const spec = DrillSpecSchema.parse(session.drill);
  const parent = getSession(spec.parent_id);
  if (!parent) throw new Error("The original session was deleted, so there is nothing to compare with.");
  const parentTurns = sessionTurns(parent);
  if (!parentTurns?.length) throw new Error("The original session has no transcript, so there is nothing to compare with.");
  const { result, stats } = await compareDrill(session, spec, parentTurns, turns, delivery, { run: enqueue });
  if (!getSession(session.id)) return;   // deleted while comparing
  writeArtifact(session.id, "drill_result.json", result);
  updateSession(session.id, { status: "done", outcome: null, error: null });
  console.log(`[drill] session=${session.id} ms=${stats.ms} prompt_chars=${stats.prompt_chars} checked=${stats.checked} removed=${stats.removed} verdict=${result.verdict} drift=${result.question_drift ? 1 : 0}`);
}
