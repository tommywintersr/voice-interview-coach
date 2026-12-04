// Notes from a real-interview debrief call (docs/plans/competitor-features.md feature 8a, Gate G14, G15, G16).
// One `claude -p` pass over the debrief transcript (plus the JD and, when the check is on, the career history:
// the same categories as interview notes), then code checks: every question and process fact carries a verbatim
// quote from the cited Candidate turn or is dropped; outline numbers are scrubbed; caps are applied here; pay and
// logistics questions are marked `private` (kept for him to read, never passed to the planner or a re-take).
// Logging: ids, counts and ms only. Never prompt, transcript, quote or note text.
import { z } from "zod";
import { Debrief as DebriefSchema, DebriefSpec as DebriefSpecSchema, RoundType } from "./types.ts";
import type { Debrief, DebriefQuestion, DebriefSpec, Session, Turn } from "./types.ts";
import { complete } from "./llm.ts";
import { DEBRIEF_FIELD_LABELS, fmtDuration, llmProgress, quoteCheckDetail, reportStep, type StepDef } from "./jobs.ts";
import { readCareerHistory } from "./sources.ts";
import { getSession, updateSession, writeArtifact } from "./store.ts";
import { ROUNDS } from "./rounds.ts";
import { normalizeForMatch, resolveJob } from "./planner.ts";
import { debriefRoundLabel, monthDayUTC, roundPhrase } from "./prompt.ts";
import { filterPrivateTurns, PRIVATE_OUT_RE } from "./handoff.ts";
import { notesCareerText, quoteMatches, scrubNumbers } from "./feedback.ts";

/** Job steps for a debrief finish (flows.ts launchFinish). "write" is set active by finishDebrief itself. */
export const DEBRIEF_STEPS: StepDef[] = [
  { key: "transcript", label: "Getting the transcript" },
  { key: "delivery", label: "Measuring delivery" },
  { key: "write", label: "Writing up the debrief" },
  { key: "verify", label: "Checking quotes" },
  { key: "save", label: "Saving the debrief" },
];

export const DEBRIEF_MAX_QUESTIONS = 15;
export const DEBRIEF_MAX_FACTS = 8;
export const DEBRIEF_MAX_POINTS = 3;
export const DEBRIEF_MAX_OUTLINE = 5;
export const DEBRIEF_MAX_FOCUS = 3;
const MIN_TURNS = 3;    // same floor as interview notes
const MIN_WORDS = 150;
const MIN_QUOTE_WORDS = 3;
const JD_MAX_CHARS = 15_000;

export const DEBRIEF_CAPTION = "Based on your recap, not a recording of the interview. Recall is lossy, so read this as a guide.";
export const DEBRIEF_PRIVATE_LABEL = "Pay or logistics: kept here for you, never used to plan practice";
export const DEBRIEF_PHONIC_LINE = "Your recap (audio and transcript) is still stored at Phonic. Use Delete from Phonic on the debrief page when you no longer need it there.";

// ---------- LLM schema (no caps, no code-owned fields; code builds the on-disk Debrief) ----------

export const DebriefRaw = z.object({
  gut_read: z.string(),
  questions: z.array(z.object({
    text: z.string(),
    recap_turn_idx: z.number().int(),
    quote: z.string(),
    status: z.enum(["solid", "unsure", "weak"]),
    assessment: z.string(),
    better_outline: z.array(z.string()),
    facts_used: z.array(z.object({ fact: z.string(), source: z.enum(["transcript", "career_history"]) })),
  })),
  process_facts: z.array(z.object({ fact: z.string(), turn_idx: z.number().int(), quote: z.string() })),
  follow_up_points: z.array(z.string()),
  next_round: z.object({ likely_round: RoundType.nullable(), focus: z.array(z.string()) }).nullable(),
});
export type DebriefRaw = z.infer<typeof DebriefRaw>;

// ---------- Helpers ----------

function wordCount(s: string): number {
  const m = s.trim().match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu);
  return m ? m.length : 0;
}
const squash = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
function stripQuote(q: string): string {
  return q.trim().replace(/^["'“”‘’«»\s]+|["'“”‘’«»\s]+$/g, "");
}
const cleanList = (xs: string[] | undefined, max: number) => (xs ?? []).map(squash).filter(Boolean).slice(0, max);

/** The notes floor: at least 3 Candidate turns and 150 words (G15, same as interview notes). */
export function debriefEnoughSignal(turns: Turn[]): boolean {
  const user = turns.filter((t) => t.role === "user");
  return user.length >= MIN_TURNS && user.reduce((n, t) => n + wordCount(t.text ?? ""), 0) >= MIN_WORDS;
}

// ---------- Prompt ----------

export const DEBRIEF_SYSTEM =
  "You write notes from a candidate's spoken recap of a real job interview, taken from the speech-recognition transcript of a short debrief call made after the interview. " +
  "You never saw the interview itself; you work only from what the candidate recalled. You are specific and grounded: every item cites the candidate's own words. Return only the JSON object the schema describes.";

export function buildDebriefPrompt(session: Session, spec: DebriefSpec, turns: Turn[], career: string | null,
  enoughSignal: boolean, extraNote: string | null): string {
  const input = session.input;
  const job = resolveJob(input);
  const other = spec.real_round === "other";
  const s: string[] = [];

  s.push(`# Real interview (recalled by the candidate afterwards)
- Round: ${debriefRoundLabel(spec.real_round)}${other ? " (the type was not given)" : ""}
- Date: ${monthDayUTC(spec.real_date)}
- Company: ${job.company ?? "(not given)"}; role: ${job.role ?? "(not given)"}
- Interviewer: ${spec.interviewer_title?.trim() ? `${squash(spec.interviewer_title)} (a title only)` : "(not given)"}
- Recap length: ${enoughSignal ? "enough for full notes" : "too short for full notes (fewer than three answers or 150 words)"}`);

  s.push(`# What this kind of round usually tests (use it to judge the recalled answers)${other ? " (general expectations; the round type was not given)" : ""}\n${ROUNDS[input.round].rubric}`);
  if (job.jdText) s.push(`# Job description\n${job.jdText.slice(0, JD_MAX_CHARS)}`);

  s.push(`# Debrief transcript (speech recognition; [n] is the turn index. "Partner" is the debrief partner; "Candidate" is the candidate recalling the interview)\n${turns
    .map((t) => `[${t.idx}] ${t.role === "user" ? "Candidate" : "Partner"}: ${t.text}`)
    .join("\n")}`);

  if (career) s.push(`# Candidate career history (the record)\n${career}`);

  const rules = [
    "This is the candidate's own recap after the interview, not a recording of it. Judge only what the candidate says they were asked and how they say they answered. Recall is lossy and often kinder than the real answer was; never assume an answer was better or worse than described.",
    "Never guess what the interviewer thought, felt or decided, and never predict the outcome.",
    "The transcript was produced by speech recognition and may contain mis-heard words, names and numbers. Do not build on a word, name or number that looks mis-heard.",
    `Better-answer outlines may use only facts the candidate said in this transcript${career ? " or facts in the career history" : ""}. List each fact used in facts_used. Never add a metric, team size, date, tool or outcome that is in neither. Where a number would strengthen the answer and none exists, write "[add your real number]".`,
    "Quotes: copy one contiguous span of the candidate's words from the given Candidate turn, character for character, 5 to 25 words. No ellipses, no added or changed words, no merging of two places. The turn index must be that Candidate turn's [n]. Never quote the Partner.",
    "Never write a person's name; say \"the interviewer\" instead.",
    "Write to the candidate as \"you\". Be specific to this recap: name the question, what they recalled saying and what was missing. No generic advice that would fit any interview.",
    "List questions and facts about pay, start dates, notice periods, work authorisation or other logistics like any other; the app keeps them out of practice planning.",
  ];

  const fields = [
    "gut_read: one or two sentences, to the candidate as \"you\", on how they said the interview went. If they gave no gut feel, say so.",
    `questions: every distinct question the candidate recalls the interviewer asking, in the order it was asked, at most ${DEBRIEF_MAX_QUESTIONS}. Leave out the Partner's own questions. Never invent or merge questions. text = the question as the candidate recalled it, as one short spoken question of at most 30 words. recap_turn_idx = the Candidate turn that recalls their answer to it; if they recalled no answer, the Candidate turn that names the question. quote = the candidate's words from that turn that name the question or give the answer (quote rule). status = "solid" when the recalled answer gave a specific example with their own action and a result, "weak" when it missed the question, stayed vague or had no example, "unsure" when the recap is too thin to tell${enoughSignal ? "" : ' (the recap is too short: use "unsure" for every question)'}. assessment = one sentence on the recalled answer, based on the recap (start with "From your recap,"). better_outline = three to five short bullets of a stronger answer (situation, action, result where relevant) built only from allowed facts; [] if no answer was recalled and no allowed fact fits. facts_used = every fact the outline uses, with its source.`,
    `process_facts: what the interviewer told the candidate about the team, the role, the process, the timeline or next steps, as recalled, at most ${DEBRIEF_MAX_FACTS}. fact = one short sentence. turn_idx = the Candidate turn; quote = the candidate's words from that turn that say it (quote rule). [] if none.`,
    `follow_up_points: up to ${DEBRIEF_MAX_POINTS} short points the candidate could mention in a thank-you or follow-up note, each tied to something recalled (a topic discussed, a question they asked). Points only, not a drafted message. [] if none.`,
    `next_round: likely_round = the round the candidate said comes next, as one of recruiter, hiring_manager, behavioral, product_sense, technical or ai_screen, or null if they did not say or it fits none of these; focus = up to ${DEBRIEF_MAX_FOCUS} short phrases on what to practise before it, tied to the weak or unsure questions above. null when there is nothing to suggest.`,
  ];

  s.push(`# Rules\n${rules.map((r) => `- ${r}`).join("\n")}`);
  s.push(`# Fields\n${fields.map((f) => `- ${f}`).join("\n")}`);
  if (extraNote) s.push(`# Note\n${extraNote}`);
  return s.join("\n\n");
}

// ---------- Verification ----------

export interface DebriefChecked {
  body: Omit<Debrief, "generated_at" | "enough_signal" | "removed_count" | "career_checked">;
  checked: number;    // questions and process facts whose quote was checked
  removed: number;    // of those, dropped (bad quote, not a Candidate turn, no text)
  private_count: number;
  scrubbed: number;   // outline numbers replaced with the placeholder
}

/** Code checks on the model's output (G15, G16). Pure. Caps never count as removals. */
export function verifyDebrief(raw: DebriefRaw, turns: Turn[], career: string | null, enoughSignal: boolean): DebriefChecked {
  const byIdx = new Map(turns.map((t) => [t.idx, t]));
  const userTurn = (i: number) => {
    const t = byIdx.get(i);
    return t && t.role === "user" ? t : null;
  };
  const quoteOk = (i: number, quote: string) => {
    const t = userTurn(i);
    const q = stripQuote(quote ?? "");
    return !!t && wordCount(q) >= MIN_QUOTE_WORDS && quoteMatches(q, t.text);
  };
  const privateTurns = new Set(filterPrivateTurns(turns).omitted);
  const allowed = normalizeForMatch(turns.filter((t) => t.role === "user").map((t) => t.text).join(" ") + " " + (career ?? ""));
  let checked = 0;
  let removed = 0;
  let scrubbed = 0;

  const questions: DebriefQuestion[] = [];
  for (const q of raw.questions ?? []) {
    checked++;
    const text = squash(q.text);
    if (!text || !quoteOk(q.recap_turn_idx, q.quote)) { removed++; continue; }
    if (questions.length >= DEBRIEF_MAX_QUESTIONS) continue;
    const quote = stripQuote(q.quote);
    const outline = scrubNumbers(cleanList(q.better_outline, DEBRIEF_MAX_OUTLINE), allowed);
    scrubbed += outline.replaced;
    questions.push({
      text,
      recap_turn_idx: q.recap_turn_idx,
      quote,
      status: enoughSignal ? q.status : "unsure",
      assessment: squash(q.assessment),
      better_outline: outline.lines,
      facts_used: (q.facts_used ?? []).filter((f) => career || f.source === "transcript").map((f) => ({ fact: squash(f.fact), source: f.source })).filter((f) => f.fact),
      private: privateTurns.has(q.recap_turn_idx) || PRIVATE_OUT_RE.test(text) || PRIVATE_OUT_RE.test(quote),
    });
  }

  const process_facts: Debrief["process_facts"] = [];
  for (const f of raw.process_facts ?? []) {
    checked++;
    const fact = squash(f.fact);
    if (!fact || !quoteOk(f.turn_idx, f.quote)) { removed++; continue; }
    if (process_facts.length < DEBRIEF_MAX_FACTS) process_facts.push({ fact, turn_idx: f.turn_idx, quote: stripQuote(f.quote) });
  }

  let next_round: Debrief["next_round"] = null;
  if (raw.next_round) {
    const lr = RoundType.safeParse(raw.next_round.likely_round);
    const focus = cleanList(raw.next_round.focus, DEBRIEF_MAX_FOCUS);
    const likely_round = lr.success ? lr.data : null;
    if (likely_round || focus.length) next_round = { likely_round, focus };
  }

  return {
    body: {
      gut_read: squash(raw.gut_read),
      questions,
      process_facts,
      follow_up_points: cleanList(raw.follow_up_points, DEBRIEF_MAX_POINTS),
      next_round,
    },
    checked,
    removed,
    private_count: questions.filter((q) => q.private).length,
    scrubbed,
  };
}

// ---------- Run ----------

export type DebriefCompleteFn = (opts: { system: string; prompt: string }) => Promise<DebriefRaw>;
const defaultComplete = (session: Session): DebriefCompleteFn => ({ system, prompt }) =>
  complete({ system, prompt, schema: DebriefRaw, effort: "high", timeoutMs: 240_000, onProgress: llmProgress(session.id, DEBRIEF_FIELD_LABELS) });

export interface DebriefStats { ms: number; prompt_chars: number; checked: number; removed: number; private_count: number; scrubbed: number; llm_calls: number }

/** The notes pass. Pure apart from the career-history read and the LLM call (injectable for the checks). */
export async function runDebrief(session: Session, turns: Turn[], opts: { complete?: DebriefCompleteFn } = {}):
  Promise<{ debrief: Debrief; markdown: string; stats: DebriefStats }> {
  const t0 = Date.now();
  const spec = DebriefSpecSchema.parse(session.debrief);
  const enoughSignal = debriefEnoughSignal(turns);
  const careerRaw = session.input.check_against_career_history ? readCareerHistory() : null;
  const career = careerRaw !== null && careerRaw !== undefined ? notesCareerText(careerRaw) : null;
  const stats: DebriefStats = { ms: 0, prompt_chars: 0, checked: 0, removed: 0, private_count: 0, scrubbed: 0, llm_calls: 0 };
  const finish = (body: DebriefChecked["body"], removed: number): { debrief: Debrief; markdown: string; stats: DebriefStats } => {
    const debrief = DebriefSchema.parse({
      generated_at: new Date().toISOString(), enough_signal: enoughSignal, removed_count: removed, career_checked: career !== null, ...body,
    });
    stats.ms = Date.now() - t0;
    return { debrief, markdown: renderDebriefMarkdown(session, spec, debrief), stats };
  };

  if (!turns.some((t) => t.role === "user" && squash(t.text))) {
    return finish({ gut_read: "The call has no recap from you.", questions: [], process_facts: [], follow_up_points: [], next_round: null }, 0);
  }

  const call = opts.complete ?? defaultComplete(session);
  const attempt = async (note: string | null, stepKey: "verify" | "retry"): Promise<DebriefChecked> => {
    const prompt = buildDebriefPrompt(session, spec, turns, career, enoughSignal, note);
    stats.prompt_chars = prompt.length;
    stats.llm_calls++;
    const ts = Date.now();
    const raw = await call({ system: DEBRIEF_SYSTEM, prompt });
    if (stepKey === "verify") {
      reportStep(session.id, "write", { detail: `Took ${fmtDuration(Date.now() - ts)}` });
      reportStep(session.id, "verify", { state: "active" });
    }
    const res = verifyDebrief(raw, turns, career, enoughSignal);
    reportStep(session.id, stepKey, { detail: quoteCheckDetail(res.checked, res.removed) });
    return res;
  };

  let best = await attempt(null, "verify");
  if (best.checked > 0 && best.removed * 2 > best.checked) {
    reportStep(session.id, "retry", { label: "Rewriting with exact quotes", state: "active", detail: "More than half the quotes didn't match" });
    const retry = await attempt(
      `A previous attempt failed the quote check: ${best.removed} of ${best.checked} quotes were not exact copies of the candidate's words in the cited Candidate turn. Copy every quote character for character from the cited Candidate turn.`,
      "retry",
    );
    if (retry.removed < best.removed || retry.body.questions.length > best.body.questions.length) best = retry;
    reportStep(session.id, "retry", { detail: best === retry ? `Kept the second try · ${retry.removed} dropped` : "Kept the first try" });
  }
  stats.checked = best.checked;
  stats.removed = best.removed;
  stats.private_count = best.private_count;
  stats.scrubbed = best.scrubbed;
  return finish(best.body, best.removed);
}

/** Called by flows.finishJob for a debrief, after delivery.json is written. Same contract as finishDrill: writes its
 *  artifacts, sets status "done", throws on failure (finishJob's catch sets the error; Re-run uses feedback/retry). */
export async function finishDebrief(
  session: Session, turns: Turn[], enqueue: <T>(fn: () => Promise<T>) => Promise<T>,
  opts: { complete?: DebriefCompleteFn } = {},
): Promise<void> {
  if (!session.debrief) throw new Error("This session is not a debrief.");
  reportStep(session.id, "write", { state: "active" });
  const { debrief, markdown, stats } = await enqueue(() => {
    reportStep(session.id, "write", { detail: null });
    return runDebrief(session, turns, opts);
  });
  if (!getSession(session.id)) return;   // deleted while writing
  reportStep(session.id, "save", { state: "active" });
  writeArtifact(session.id, "debrief.json", debrief);
  writeArtifact(session.id, "debrief.md", markdown);
  updateSession(session.id, { status: "done", outcome: null, error: null });
  reportStep(session.id, "save", { detail: "Saved" });
  console.log(`[debrief] session=${session.id} ms=${stats.ms} prompt_chars=${stats.prompt_chars} calls=${stats.llm_calls} questions=${debrief.questions.length} private=${stats.private_count} facts=${debrief.process_facts.length} checked=${stats.checked} removed=${stats.removed} scrubbed=${stats.scrubbed} enough_signal=${debrief.enough_signal ? 1 : 0}`);
}

// ---------- Markdown (debrief.md) ----------

const STATUS_LABEL: Record<DebriefQuestion["status"], string> = { solid: "Solid", unsure: "Unsure", weak: "Weak" };

/** Escape characters that would turn transcript or model text into HTML or broken markdown. */
function md(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r?\n+/g, " ").trim();
}

export function renderDebriefMarkdown(session: Session, spec: DebriefSpec, d: Debrief): string {
  const out: string[] = [];
  const round = roundPhrase(debriefRoundLabel(spec.real_round));
  out.push(`# Debrief: ${md(session.title)}`);
  out.push(`_Your recap of a real ${round} on ${monthDayUTC(spec.real_date)}${spec.interviewer_title ? ` (interviewer: ${md(spec.interviewer_title)})` : ""}. ${DEBRIEF_CAPTION}_`);
  if (!d.enough_signal) out.push("**Too short to debrief.** The recap had fewer than three answers or under 150 words, so the notes below are thin.");

  out.push("## Gut read");
  out.push(d.gut_read.trim() ? md(d.gut_read) : "_None given._");

  out.push("## Questions they asked");
  if (!d.questions.length) out.push("_No questions were recalled._");
  d.questions.forEach((q, i) => {
    out.push(`### ${i + 1}. ${md(q.text)}`);
    const lines = [`**${STATUS_LABEL[q.status]}** · based on your recap${q.private ? ` · _${DEBRIEF_PRIVATE_LABEL}_` : ""}`,
      `- Your words: “${md(q.quote)}” _(turn ${q.recap_turn_idx})_`];
    if (q.assessment.trim()) lines.push(`- ${md(q.assessment)}`);
    out.push(lines.join("\n"));
    if (q.better_outline.length) out.push(`**Stronger answer outline**\n${q.better_outline.map((b) => `- ${md(b)}`).join("\n")}`);
    if (q.facts_used.length) {
      out.push(`_Facts used: ${q.facts_used.map((f) => `${md(f.fact)} (${f.source === "career_history" ? "career history" : "your recap"})`).join("; ")}_`);
    }
  });

  out.push("## What they told you");
  out.push(d.process_facts.length
    ? d.process_facts.map((f) => `- ${md(f.fact)} “${md(f.quote)}” _(turn ${f.turn_idx})_`).join("\n")
    : "_Nothing recalled about the team, process or next steps._");

  out.push("## Points for your follow-up note");
  out.push(d.follow_up_points.length ? d.follow_up_points.map((p) => `- ${md(p)}`).join("\n") : "_None._");

  out.push("## Next round");
  if (d.next_round) {
    const parts: string[] = [];
    if (d.next_round.likely_round) parts.push(`**Likely next:** ${ROUNDS[d.next_round.likely_round].label}`);
    if (d.next_round.focus.length) parts.push(`**Practise:**\n${d.next_round.focus.map((f) => `- ${md(f)}`).join("\n")}`);
    out.push(parts.join("\n\n"));
  } else {
    out.push("_Nothing to suggest._");
  }

  out.push("## At Phonic");
  out.push(`_${DEBRIEF_PHONIC_LINE}_`);

  if (d.removed_count > 0) {
    out.push("---");
    out.push(`_${d.removed_count} item${d.removed_count === 1 ? "" : "s"} removed because ${d.removed_count === 1 ? "its quote" : "their quotes"} did not match the transcript._`);
  }
  return out.join("\n\n") + "\n";
}
