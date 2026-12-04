// Post-interview feedback (gate item 7): delivery metrics in code, JSON notes from `claude -p`,
// deterministic verbatim checks, markdown rendering.
import { z } from "zod";
import type {
  AnswerTag, ConsistencyItem, DeliveryMetrics, Feedback, LevelRead as LevelReadT, MinQual, PayQuestion, Plan, PmLevel, PracticalReview, ScreenReport,
  Session, Turn,
} from "./types.ts";
import { Feedback as FeedbackSchema, FeedbackChained, LevelRead, Plan as PlanSchema } from "./types.ts";
import { LEVEL_ONLY_RULE, LEVEL_READ_CAPTION, levelBlock, levelReadField, levelReadHeadline, verifyLevelRead } from "./levels.ts";
import { complete } from "./llm.ts";
import { FEEDBACK_FIELD_LABELS, fmtDuration, llmProgress, quoteCheckDetail, reportStep } from "./jobs.ts";
import { readCareerHistory } from "./sources.ts";
import { getSession, readJsonArtifact } from "./store.ts";
import { ROUNDS } from "./rounds.ts";
import { filterCareerHistory, normalizeForMatch, resolveJob } from "./planner.ts";
import { debriefRoundLabel, monthDayUTC, roundPhrase } from "./prompt.ts";
import { chainTranscript, filterPrivateTurns, PRIVATE_OUT_RE, privateTurnsFor } from "./handoff.ts";
import { askedPractical, maskFeedback, PAY_QUESTIONS, payKind, spokenFigures } from "./pay.ts";
import { speechStats, speechText } from "./speech.ts";
import {
  REAL_FILLERS_MD_NOTE, REAL_FILLERS_PROMPT_NOTE, REAL_OVERALL_FIELD, REAL_QUESTIONS_HEADING, REAL_RULES, realHeader, realMarkdownTitle,
} from "./real-notes.ts";
import { AnswerTagRaw, answerTagsField, taggableTurns, verifyAnswerTags } from "./competencies.ts";
import { knownStoryLabels } from "./stories.ts";

const JD_MAX_CHARS = 15_000;
const HEDGES = ["kind of", "sort of", "I guess", "you know", "basically"] as const;
const LONG_SEC = 150;
const SHORT_SEC = 20;

// ---------- Delivery ----------

function wordCount(s: string): number {
  const m = s.trim().match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu);
  return m ? m.length : 0;
}

const ACK_RE =
  /^(yes|yeah|yep|yup|sure|okay|ok|alright|all right|no|nope|great|perfect|thanks|thank you|sounds good|i can hear you|i can|loud and clear|hi|hello|hey|got it|right|mm-?hmm|uh-?huh|of course|absolutely|definitely|ready|i'm ready|good|fine)\b/i;
const CLARIFY_RE =
  /(repeat (that|the question|it)|say (that|it) again|come again|what do you mean|could you clarify|can you clarify|didn't (quite )?catch|one more time|rephrase|sorry,? what|pardon|let me think|give me a (second|sec|moment|minute)|take a (second|moment)|one (second|moment))/i;
const CANDIDATE_QA_RE = /(questions? for me|questions? for us|anything you(?:'d| would) like to ask|anything you want to ask)/i;

/** A reply that is not an answer: greeting reply, acknowledgement, clarification request, thinking pause. */
function isNonAnswer(text: string, words: number): boolean {
  const t = text.trim();
  if (words <= 3) return true;
  if (words <= 12 && (ACK_RE.test(t) || CLARIFY_RE.test(t))) return true;
  if (words <= 25 && /\?\s*$/.test(t) && CLARIFY_RE.test(t)) return true;
  return false;
}

const STOP = new Set("about tell time that what with your have this were when would there their which from them they then than into been just like make made does more most some such very also only over once each".split(" "));
function contentWords(s: string): string[] {
  return (s.toLowerCase().match(/[a-z][a-z']+/g) ?? []).filter((w) => w.length > 3 && !STOP.has(w));
}
const PROMPT_RE = /\b(tell me about|walk me through|talk me through|describe (a|the|how)|give me an example|how would you|what would you|imagine|let's say)\b/i;

/** True if an interviewer turn asks one of the planned questions (or its alternate), possibly paraphrased. */
function asksPlanQuestion(text: string, plan: Plan): boolean {
  const have = new Set(contentWords(text));
  for (const q of plan.questions) {
    for (const src of [q.text, q.alternate ?? ""]) {
      const need = contentWords(src);
      if (need.length >= 3 && need.filter((w) => have.has(w)).length / need.length >= 0.5) return true;
    }
  }
  return contentWords(text).length >= 6 && PROMPT_RE.test(text);
}

/** True when the turn's last question ("Do you have any questions for me?") invites the candidate's questions.
 *  An opening outline ("…leave time for anything you want to ask me. Let's start…") is a statement, not the hand-over,
 *  and a later question in the same turn means the interview is still going. */
export function invitesCandidateQuestions(text: string): boolean {
  const questions = text.split(/(?<=[.!?…])\s+|\n+/).map((x) => x.trim()).filter((x) => /\?["'”’)]*$/.test(x));
  const last = questions[questions.length - 1];
  return !!last && CANDIDATE_QA_RE.test(last);
}

/** User turns that answer an interviewer prompt (Turn.idx -> whether that prompt was a planned question). */
function answerTurns(turns: Turn[], plan: Plan): Map<number, boolean> {
  const out = new Map<number, boolean>();
  let firstAssistantSeen = false;
  let prevAssistant: Turn | null = null;
  let qaPhase = false;
  for (const t of turns) {
    if (t.role === "assistant") {
      const isWelcome = !firstAssistantSeen;
      firstAssistantSeen = true;
      if (invitesCandidateQuestions(t.text)) qaPhase = true;
      prevAssistant = isWelcome ? null : t;
      continue;
    }
    // Skip replies to the greeting, the candidate's own questions at the end, and non-answers.
    if (qaPhase || !prevAssistant) continue;
    if (isNonAnswer(t.text, wordCount(t.text))) continue;
    out.set(t.idx, asksPlanQuestion(prevAssistant.text, plan));
  }
  return out;
}

function countHedges(text: string): Record<string, number> {
  const res: Record<string, number> = {};
  for (const h of HEDGES) {
    const re = new RegExp(`\\b${h.replace(/ /g, "\\s+")}\\b`, "gi");
    let n = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      // "do you know", "if you know" are questions/conditions, not hedges.
      if (h === "you know" && /\b(do|did|if|would|as|don't|didn't)\s+$/i.test(text.slice(Math.max(0, m.index - 8), m.index))) continue;
      n++;
    }
    res[h] = n;
  }
  return res;
}

export function computeDelivery(
  turns: Turn[],
  plan: Plan,
  extras: { candidate_interruptions: number | null; interruptions_both_directions: number | null; call_minutes: number | null },
): DeliveryMetrics {
  const answerIdx = answerTurns(turns, plan);
  let userWords = 0;
  let allWords = 0;
  const hedges: Record<string, number> = Object.fromEntries(HEDGES.map((h) => [h, 0]));
  const answers: DeliveryMetrics["answers"] = [];

  for (const t of turns) {
    const words = wordCount(t.text);
    allWords += words;
    if (t.role !== "user") continue;
    userWords += words;
    for (const [k, v] of Object.entries(countHedges(t.text))) hedges[k] += v;
    if (!answerIdx.has(t.idx)) continue;

    let seconds: number;
    let estimated: boolean;
    const d = t.duration_ms;
    const wpm = d && d > 0 ? words / (d / 60_000) : null;
    if (d !== null && d > 0 && wpm !== null && wpm >= 40 && wpm <= 400) {
      seconds = Math.round(d / 1000);
      estimated = false;
    } else {
      seconds = Math.round((words / 150) * 60);
      estimated = true;
    }
    // Long applies to any answer; short only to answers to planned questions (not follow-ups or replies).
    const flag = seconds > LONG_SEC ? "long" : seconds < SHORT_SEC && answerIdx.get(t.idx) ? "short" : null;
    answers.push({ turn_idx: t.idx, words, seconds, estimated, flag });
  }

  return {
    answers,
    talk_ratio: allWords ? Math.round((userWords / allWords) * 100) / 100 : 0,
    candidate_interruptions: extras.candidate_interruptions,
    interruptions_both_directions: extras.interruptions_both_directions,
    hedges,
    call_minutes: extras.call_minutes,
    speech: speechStats(turns),
  };
}

// ---------- Feedback prompt ----------

/** Turns about pay and logistics (and their replies): never tagged, never listed for tags. Pay-question sessions use
 *  the wider window (pay-rehearsal.md change 5); every other session exactly filterPrivateTurns(turns). */
function privateTurnSet(session: Pick<Session, "input">, turns: Turn[]): Set<number> {
  return new Set(privateTurnsFor(session, turns).omitted);
}

// ---------- Recruiter pay question: the practical card (pay-rehearsal.md change 23). Pay-question sessions only. ----------

/** LLM shape of the practical card; code builds the stored PracticalReview (kind, asked, checks, mask). */
export const PracticalRaw = z.object({
  rating: z.enum(["strong", "ok", "weak", "not_asked"]),
  note: z.string(),
  turn_idx: z.number().int().nullable(),
  quote: z.string(),
  try_next: z.string(),
});
export type PracticalRaw = z.infer<typeof PracticalRaw>;

export const PAY_NOTES_RULE =
  "Never write a pay amount (salary, rate, bonus, equity value or a range of them) in any field. Say 'the number you gave' or 'your range'. Never suggest a figure, a market rate or what to ask for. Judge technique only. Do not list pay, notice-period or work-authorisation statements under accuracy.";

const PRACTICAL_RUBRIC: Record<PayQuestion, string> = {
  expectations: `"strong" = gave a number or range once, plainly, without apologising or hedging, or deliberately deferred and asked for their range, and held that through the push; "ok" = answered, but hedged, over-explained or gave a wide range; "weak" = gave way at once, apologised, rambled, or walked a number back`,
  current: `"strong" = handled it on their own terms, either declining politely and steering to expectations or answering briefly, and stayed consistent through the push; "ok" = answered, but hedged or over-explained; "weak" = flustered, or contradicted themselves`,
  logistics: `"strong" = a direct, specific answer (a date or a number of weeks; a clear yes or no on sponsorship) in one or two sentences; "ok" = answered, but vaguely or at length; "weak" = no clear answer`,
};

export function practicalField(kind: PayQuestion): string {
  return `practical: how the candidate handled the interviewer's practical question ("${PAY_QUESTIONS[kind]}"). rating = ${PRACTICAL_RUBRIC[kind]}; "not_asked" if the interviewer never asked it. note = one sentence on technique. turn_idx = the Candidate turn that answers it, or null. quote = the candidate's words from that turn (quote rule). try_next = one sentence on technique for next time. No pay amount in any of these.`;
}

/** The stored card: kind from the input, asked from the interviewer turns, turn_idx a private Candidate turn,
 *  quote verified on the raw turn (a failed quote clears note and quote). Never feeds the whole-notes retry. Pure. */
export function verifyPractical(raw: PracticalRaw | undefined, kind: PayQuestion, turns: Turn[], privateSet: Set<number>): PracticalReview {
  const asked = askedPractical(turns, kind);
  if (!asked || !raw) {
    return { kind, asked, rating: "not_asked", note: "", turn_idx: null, quote: "", try_next: "" };
  }
  const t = raw.turn_idx === null ? undefined : turns.find((x) => x.idx === raw.turn_idx);
  const onPrivate = !!t && t.role === "user" && privateSet.has(t.idx);
  let note = (raw.note ?? "").trim();
  let quote = onPrivate ? stripQuote(raw.quote ?? "") : "";
  if (onPrivate && quote && !quoteMatches(quote, t!.text)) { note = ""; quote = ""; }
  return { kind, asked, rating: raw.rating, note, turn_idx: onPrivate ? raw.turn_idx : null, quote, try_next: (raw.try_next ?? "").trim() };
}

/** The model's hiring-team view (G12): plan question ids and min_quals indexes, not free text; no caps.
 *  verifyScreenReport turns it into the on-disk ScreenReport (requirement text from the plan, quotes checked, caps). */
export const ScreenReportRaw = z.object({
  summary: z.string(),
  pros: z.array(z.string()),
  cons: z.array(z.string()),
  topics: z.array(z.object({
    question_id: z.string(),
    rating: z.enum(["meets", "partial", "not_shown"]),
    finding: z.string(),
    turn_idx: z.number().int().nullable(),
  })),
  min_quals: z.array(z.object({
    index: z.number().int(),
    confirmed: z.enum(["yes", "no", "unclear"]),
    turn_idx: z.number().int().nullable(),
    quote: z.string().nullable(),
  })),
  questions_asked: z.array(z.object({ turn_idx: z.number().int(), quote: z.string(), note: z.string() })),
});
export type ScreenReportRaw = z.infer<typeof ScreenReportRaw>;

/** LLM schema: today's notes schema plus answer_tags, written last; no caps (verifyAnswerTags caps in code).
 *  level_read is left out unless `level` (the session has input.target_level); then it is required, just before answer_tags.
 *  screen_report likewise, only with `screen` (round ai_screen): required, after level_read and before answer_tags. */
export function feedbackLlmSchema(chained: boolean, opts: { level?: boolean; screen?: boolean; practical?: boolean } = {}) {
  const base = (chained ? FeedbackChained : FeedbackSchema).omit({ level_read: true, screen_report: true, practical: true, answer_tags: true });
  const answer_tags = z.array(AnswerTagRaw);
  return base.extend({
    ...(opts.level ? { level_read: LevelRead } : {}),
    ...(opts.screen ? { screen_report: ScreenReportRaw } : {}),
    // pay-rehearsal.md change 23: pay-question sessions only, after level_read and before answer_tags.
    ...(opts.practical ? { practical: PracticalRaw } : {}),
    answer_tags,
  });
}

const FEEDBACK_SYSTEM =
  "You are an exacting interview coach writing post-interview notes from a speech-recognition transcript. " +
  "You are specific, direct and grounded: every claim points to what the candidate actually said. Return only the JSON object the schema describes.";

function fmtSec(s: number): string {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The earlier round a chained session is checked against (round-chaining §6). turns are already filtered. */
export interface FeedbackChain {
  round_label: string;
  from_name: string;
  from_date: string;      // YYYY-MM-DD
  shared: boolean;
  turns: Turn[];
}

const EARLIER_CAP = 15_000;

function earlierLines(turns: Turn[]): string {
  const line = (t: Turn) => `[E${t.idx}] ${t.role === "user" ? "Candidate" : "Interviewer"}: ${t.text}`;
  let lines = turns.map(line);
  const size = (ls: string[]) => ls.reduce((n, l) => n + l.length + 1, 0);
  if (size(lines) > EARLIER_CAP) lines = turns.filter((t) => t.role === "user").map(line);
  const out: string[] = [];
  let n = 0;
  for (const l of lines) {
    if (n + l.length + 1 > EARLIER_CAP) break;
    out.push(l);
    n += l.length + 1;
  }
  return out.join("\n");
}

// ---------- AI screen: the hiring team's view (competitor-features.md feature 7, G12). Only round ai_screen. ----------

export const SCREEN_CAPTION = "One model's estimate, written the way a recruiter-facing summary reads. Real tools differ by vendor and setup.";
export const SCREEN_PROS_MAX = 4;
export const SCREEN_CONS_MAX = 4;
export const SCREEN_QUESTIONS_MAX = 3;

export const SCREEN_RULE =
  "screen_report is written for the hiring team, in the third person (\"The candidate…\"), with no advice and no numeric score. It may read harsher than the coaching fields; that is intended. Every other field is written to the candidate as \"you\", exactly as for any round.";

function screenQualsSection(quals: MinQual[]): string {
  return `# Must-have requirements (the interviewer was told to confirm each one; [m n] is the index)\n${quals
    .map((m, i) => `[m${i}] ${m.requirement} (job description: "${m.jd_quote}")`).join("\n")}`;
}

export function screenReportField(qualCount: number, enoughSignal: boolean): string {
  return [
    `screen_report: the page an automated screening tool would show the hiring team after this call.`,
    `summary = two or three sentences on what the candidate showed against the outline.`,
    `pros = up to ${SCREEN_PROS_MAX} short points the hiring team would read as strengths; cons = up to ${SCREEN_CONS_MAX} short points they would read as concerns (for example a must-have not confirmed, an answer with no example, no stated result).`,
    `topics = one entry per planned question that was asked, in plan order: question_id = its id; rating = "meets" (specific evidence: own action and a result), "partial" (some evidence, but the action or the result is missing) or "not_shown"; finding = one sentence on what the answer showed or lacked; turn_idx = the Candidate turn of the main answer, or null. Leave out a topic that was never asked.`,
    qualCount
      ? `min_quals = one entry per must-have requirement above: index = its n from [m n]; confirmed = "yes" when the candidate clearly said they have it, "no" when they said they do not, "unclear" otherwise (not asked, or a vague answer); turn_idx = the Candidate turn where they said it, or null; quote = the candidate's words that say it, copied character for character from that turn (a short "Yes, I do" is fine here), or null.`
      : `min_quals = [] (no must-have requirements were set for this screen).`,
    `questions_asked = up to ${SCREEN_QUESTIONS_MAX} real questions the candidate asked about the role, team or company: turn_idx = the Candidate turn, quote = the question as said (quote rule), note = at most 15 words on what it tells the hiring team. [] if none.`,
    ...(enoughSignal ? [] : [`enough_signal is false: say in summary that the call was too short to judge; pros, cons and topics may be empty.`]),
  ].join(" ");
}

export function buildFeedbackPrompt(session: Session, plan: Plan, turns: Turn[], delivery: DeliveryMetrics,
  career: string | null, enoughSignal: boolean, extraNote: string | null, chain: FeedbackChain | null = null,
  knownStories: string[] = []): string {
  const input = session.input;
  const round = ROUNDS[input.round];
  const job = resolveJob(input);
  const real = session.real ?? null;   // real-interview-lessons.md G20: absent = practice, prompt byte-identical to before
  const level = real ? null : input.target_level ?? null;   // G3/G6: absent = no level text, prompt byte-identical to before
  const screen = !real && input.round === "ai_screen";   // G3/G12: other rounds get no screen text
  const quals = screen ? plan.min_quals ?? [] : [];
  const s: string[] = [];

  if (real) {
    s.push(realHeader({ roundLabel: debriefRoundLabel(real.real_round), real, company: job.company, role: job.role, enoughSignal }));
  } else s.push(`# Interview
- Round: ${round.label}
- Difficulty: ${input.difficulty}; planned length ${input.length_min} minutes
- Company: ${job.company ?? "(not given)"}; role: ${job.role ?? "(not given)"}${input.topic?.trim() ? `; topic: ${input.topic.trim()}` : ""}
- Plan basis: ${plan.basis}${plan.basis === "jd" ? "" : " (no job description was supplied)"}
- enough_signal: ${enoughSignal} (computed from the transcript; use exactly this value)${chain
    ? `\n- Follows: a ${roundPhrase(chain.round_label)} with ${chain.from_name} on ${monthDayUTC(chain.from_date)} (handoff ${chain.shared ? "shared with" : "not shown to"} the interviewer)`
    : ""}`);

  s.push(`# What this round tests\n${round.rubric}`);
  if (level) s.push(levelBlock(level));

  s.push(`${real ? REAL_QUESTIONS_HEADING : "# Planned questions"}\n${plan.questions
    .map((q) => `${q.id} (${q.priority}): ${q.text}\n  Strong answer: ${q.intent}${q.jd_requirement ? `\n  JD requirement: "${q.jd_requirement}"` : ""}`)
    .join("\n")}${plan.case_facts ? `\nCase facts given to the interviewer: ${plan.case_facts}` : ""}`);
  if (quals.length) s.push(screenQualsSection(quals));

  if (plan.basis === "jd" && job.jdText) s.push(`# Job description\n${job.jdText.slice(0, JD_MAX_CHARS)}`);

  s.push(`# Transcript (speech recognition; [n] is turn_idx)\n${turns
    .map((t) => `[${t.idx}] ${t.role === "user" ? "Candidate" : "Interviewer"}: ${t.text}`)
    .join("\n")}`);

  if (chain) {
    s.push(`# Earlier round: ${chain.round_label} with ${chain.from_name} on ${monthDayUTC(chain.from_date)} ([E n] is earlier_turn_idx; turns about pay and logistics are left out)\n${earlierLines(chain.turns)}`);
  }

  const speech = speechText(delivery.speech);
  const hedgeList = Object.entries(delivery.hedges).filter(([, n]) => n > 0).map(([h, n]) => `"${h}" x${n}`).join(", ") || "none";
  s.push(`# Delivery facts (computed in code; do not recompute, cite them where relevant)
${delivery.answers.map((a) => `- turn ${a.turn_idx}: ${a.words} words, ${fmtSec(a.seconds)}${a.estimated ? " (estimated)" : ""}${a.flag ? `, flagged ${a.flag}` : ""}`).join("\n") || "- no answers detected"}
- Talk ratio (candidate words / all words): ${delivery.talk_ratio}
- Hedge phrases: ${hedgeList}${delivery.candidate_interruptions !== null ? `\n- Candidate cut in on the interviewer ${delivery.candidate_interruptions} times` : ""}${speech ? `\n- Speech: ${speech} ${delivery.speech?.fillers_unreliable ? REAL_FILLERS_PROMPT_NOTE : "(filler counts are a lower bound: the recogniser may drop some; no target applies)"}` : ""}`);

  if (career) s.push(`# Candidate career history (the record)\n${career}`);

  const rules: string[] = [
    career
      ? `The transcript was produced by speech recognition and may contain mis-heard words, names and numbers. Do not treat an odd word as a claim. If a number or name looks wrong, list it under accuracy with kind "possible_mishearing".`
      : `The transcript was produced by speech recognition and may contain mis-heard words, names and numbers. Do not treat an odd word as a claim. If a number or name looks wrong, do not build on it.`,
    `Better-answer outlines may use only facts the candidate said in this transcript${career ? " or facts in the career history" : ""}. List each fact used in facts_used. Never add a metric, team size, date, tool or outcome that is in neither. Where a number would strengthen the answer and none exists, write "[add your real number]".`,
    `Judge only what was said. Do not infer nervousness, tone or confidence from text.`,
    `Quotes: copy one contiguous span of the candidate's words from the given turn, character for character, 5 to 25 words. No ellipses, no added or changed words, no merging of two places. turn_idx must be that Candidate turn's [n].`,
    `Be specific to this transcript. Name the question, the example the candidate used and what was missing. No generic advice that would fit any interview. Write to the candidate as "you".`,
    `In prose, refer to a question by its topic ("the prioritisation question"), never by its id (q1). Ids go only in question_id.`,
    `Judge the candidate, not the interviewer: never list a gap or improvement for a planned question that was not asked.`,
  ];
  if (career) rules.splice(3, 0, `"not_in_record" means the career history does not mention it. It does not mean it is false. Say so.`);
  if (level) rules.push(LEVEL_ONLY_RULE);
  if (screen) rules.push(SCREEN_RULE);
  const pq = real ? null : payKind(input);   // pay-rehearsal.md §2.5, change 22: absent = no pay text, prompt byte-identical to before
  if (pq) rules.push(PAY_NOTES_RULE);
  if (real) rules.push(...REAL_RULES, PAY_NOTES_RULE);   // G20: real interviews only

  const fields: string[] = [
    real
      ? REAL_OVERALL_FIELD
      : `overall: read = two or three sentences on how this round went, naming the strongest and weakest answers. outcome = your estimate for this round${enoughSignal ? "" : ' (must be "not_enough_signal")'}. reason = one sentence that points to specific answers.`,
    `went_well: three to five points (fewer if the transcript does not support more). point = at most 15 words naming the behaviour; quote = the verbatim words that show it. Spread them across answers where the transcript allows.`,
    plan.basis === "jd"
      ? `gaps: two to five requirements from the job description, or signals this round tests, that the candidate did not show ("not_shown") or showed weakly ("weak"). requirement = a short phrase from the job description or rubric. evidence = one sentence on what was said or missing. turn_idx = the most relevant Candidate turn, or null.`
      : `gaps: no job description was supplied. List two to five signals this round typically tests (from the rubric above) that the candidate did not show ("not_shown") or showed weakly ("weak"). Do not invent job requirements or company facts. evidence = one sentence on what was said or missing. turn_idx = the most relevant Candidate turn, or null.`,
    `improvements: one entry for each weak answer (two to four, the most important first). question_id = the planned question id it answers, or null. turn_idx = the Candidate turn. problem = what was weak, concretely. change = what to do differently. better_outline = three to six short bullets of a stronger answer (situation, task, action, result where relevant) built only from allowed facts. facts_used = every fact the outline uses, with its source.`,
    career
      ? `accuracy: claims in the candidate's answers (titles, employers, dates, team sizes, metrics, tools, outcomes) that contradict the career history ("contradicts_record"), are not in it ("not_in_record"), or look mis-heard ("possible_mishearing"). quote = verbatim from the Candidate turn. record_excerpt = an exact copy of the relevant career-history text, or null. note = one sentence; for not_in_record say it may still be true and to be ready to back it up. Return [] if nothing qualifies.`
      : `accuracy: return [] (no career history was supplied for this session).`,
    `asked_questions: true if the candidate asked the interviewer any real question about the role, team or company.`,
    `next_practice: drills = two or three concrete things to practise, each tied to an answer above. suggested_setup = one line naming a round type (${screen ? "recruiter, hiring manager, behavioral, product sense, technical or AI screen" : "recruiter, hiring manager, behavioral, product sense or technical"}), a difficulty, a length (10, 20 or 30 minutes) and a focus.`,
  ];
  if (chain) {
    fields.push(`consistency: compare what the candidate said in this interview with what they said in the earlier round above. List only real differences in facts: titles, employers, dates, team sizes, numbers, scope, who did what, or the reason given for wanting this role. kind "contradicts" = both cannot be true; kind "shifted" = the detail changed (a bigger number, a wider scope, "I" became "we") but both could be true. quote = verbatim from this interview's Candidate turn [n]; earlier_quote = verbatim from the earlier Candidate turn [E n], and earlier_turn_idx = that n. note = one sentence on what differs and how to tell it the same way next time; if the difference could be a speech-recognition error, say so. Never compare pay, start dates, notice periods, work authorisation or other applications. At most four items. Return [] if the stories match.`);
  }
  // Before answer_tags, matching the output schema's property order.
  if (level) fields.push(levelReadField(level, enoughSignal));
  // After level_read, before answer_tags, matching the output schema's property order (G12).
  if (screen) fields.push(screenReportField(quals.length, enoughSignal));
  // After level_read and screen_report, before answer_tags, matching the output schema's property order (change 23).
  if (pq) fields.push(practicalField(pq));
  // Last, matching the output schema's property order (docs/plans/progress.md §4.3).
  fields.push(answerTagsField(enoughSignal ? taggableTurns(delivery, privateTurnSet(session, turns)) : [], knownStories));

  s.push(`# Rules\n${rules.map((r) => `- ${r}`).join("\n")}`);
  s.push(`# Fields\n${fields.map((f) => `- ${f}`).join("\n")}`);
  if (extraNote) s.push(`# Note\n${extraNote}`);
  return s.join("\n\n");
}

// ---------- Verification ----------

function stripQuote(q: string): string {
  return q.trim().replace(/^["'“”‘’«»\s]+|["'“”‘’«»\s]+$/g, "");
}

export function quoteMatches(quote: string, turnText: string): boolean {
  const q = normalizeForMatch(stripQuote(quote)).replace(/^[.,;:!?-]+|[.,;:!?-]+$/g, "").trim();
  if (q.length < 3) return false;
  return normalizeForMatch(turnText).includes(q);
}

/** Replace numbers in outline bullets that appear in no allowed source with the placeholder. */
export function scrubNumbers(lines: string[], allowedNorm: string): { lines: string[]; replaced: number } {
  let replaced = 0;
  const out = lines.map((line) =>
    line.replace(/(?:[$£€])?\d[\d,.]*(?:\s?(?:%|percent|x|k|m|bn|million|billion|thousand))?/gi, (tok) => {
      const digits = tok.match(/\d[\d,.]*/)?.[0].replace(/[,.]+$/, "") ?? "";
      if (!digits) return tok;
      const bare = digits.replace(/,/g, "");
      if (allowedNorm.includes(digits) || allowedNorm.includes(bare)) return tok;
      replaced++;
      return "[add your real number]";
    }),
  );
  return { lines: out, replaced };
}

export interface Checked {
  fb: Feedback; removed: number; checked: number; consistency_removed: number; tags_dropped: number;
  level_removed: number;   // level_read evidence whose quote failed; never feeds the retry
  screen_removed: number;  // screen_report items dropped or downgraded; never feeds the retry
  pay_masked?: number;     // pay-question sessions: strings changed by the amount mask (change 22)
  pay_dropped?: number;    // pay-question sessions: accuracy and consistency items on a private turn removed
}

/** Pay-question sessions only: the practical card's kind and the wider private-turn set (change 5). */
export interface PayVerify { kind: PayQuestion; privateSet: Set<number> }

/** Consistency items: both quotes verbatim, neither turn private, neither quote about pay or logistics. */
function verifyConsistency(items: ConsistencyItem[], turns: Turn[], parentTurns: Turn[], privateSet: Set<number> | null = null): { kept: ConsistencyItem[]; removed: number } {
  const cur = new Map(turns.filter((t) => t.role === "user").map((t) => [t.idx, t]));
  const privateNow = privateSet ?? new Set(filterPrivateTurns(turns).omitted);
  const earlier = new Map(parentTurns.filter((t) => t.role === "user").map((t) => [t.idx, t]));
  let removed = 0;
  const kept: ConsistencyItem[] = [];
  for (const c of items) {
    const t = cur.get(c.turn_idx);
    const e = earlier.get(c.earlier_turn_idx);
    const ok = !!t && !privateNow.has(c.turn_idx) && quoteMatches(c.quote, t.text)
      && !!e && quoteMatches(c.earlier_quote, e.text)
      && !PRIVATE_OUT_RE.test(c.quote) && !PRIVATE_OUT_RE.test(c.earlier_quote);
    if (ok && kept.length < 4) kept.push({ ...c, quote: stripQuote(c.quote), earlier_quote: stripQuote(c.earlier_quote) });
    else removed++;
  }
  return { kept, removed };
}

/** The hiring team's view after the code checks (G12). `removed` counts dropped or downgraded items; it never feeds
 *  the whole-notes retry. planIds is in plan order; quals is the plan's min_quals (one output row each, in order). */
export function verifyScreenReport(raw: ScreenReportRaw, ctx: {
  planIds: Set<string>;
  quals: MinQual[];
  userTurn: (i: number | null | undefined) => Turn | null;
}): { report: ScreenReport; removed: number } {
  let removed = 0;
  const order = [...ctx.planIds];
  const clean = (xs: string[] | undefined, max: number) => (xs ?? []).map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, max);

  const seen = new Set<string>();
  const topics: ScreenReport["topics"] = [];
  for (const t of raw.topics ?? []) {
    if (!ctx.planIds.has(t.question_id) || seen.has(t.question_id)) { removed++; continue; }
    seen.add(t.question_id);
    topics.push({ question_id: t.question_id, rating: t.rating, finding: t.finding.trim(), turn_idx: ctx.userTurn(t.turn_idx) ? t.turn_idx : null });
  }
  topics.sort((a, b) => order.indexOf(a.question_id) - order.indexOf(b.question_id));

  const rows = raw.min_quals ?? [];
  removed += rows.filter((r) => r.index < 0 || r.index >= ctx.quals.length).length;
  const min_quals: ScreenReport["min_quals"] = ctx.quals.map((m, i) => {
    const r = rows.find((x) => x.index === i);
    if (!r) return { requirement: m.requirement, confirmed: "unclear", turn_idx: null, quote: null };
    const t = ctx.userTurn(r.turn_idx);
    const quoteOk = !!t && !!r.quote && quoteMatches(r.quote, t.text);
    // A yes or a no the candidate's own words do not back becomes unclear (the hiring team would see a false claim).
    if (!quoteOk && r.confirmed !== "unclear") removed++;
    return {
      requirement: m.requirement,
      confirmed: quoteOk ? r.confirmed : "unclear",
      turn_idx: t ? r.turn_idx : null,
      quote: quoteOk ? stripQuote(r.quote!) : null,
    };
  });

  const questions_asked: ScreenReport["questions_asked"] = [];
  for (const q of raw.questions_asked ?? []) {
    const t = ctx.userTurn(q.turn_idx);
    if (!t || !quoteMatches(q.quote, t.text)) { removed++; continue; }
    if (questions_asked.length < SCREEN_QUESTIONS_MAX) questions_asked.push({ turn_idx: q.turn_idx, quote: stripQuote(q.quote), note: q.note.trim() });
  }

  return {
    report: {
      summary: (raw.summary ?? "").trim(),
      pros: clean(raw.pros, SCREEN_PROS_MAX),
      cons: clean(raw.cons, SCREEN_CONS_MAX),
      topics, min_quals, questions_asked,
    },
    removed,
  };
}

/** parentTurns: the earlier round's FILTERED turns when the session is chained and checked; else null.
 *  taggable: the allowed answer-tag turns; null leaves answer_tags out of the result (callers from before progress tracking).
 *  level: the session's input.target_level; null leaves level_read out of the result even if the model wrote one.
 *  screen: the plan's min_quals for an ai_screen session ([] when none); null leaves screen_report out (G12).
 *  pay: pay-question sessions only; builds the practical card and masks amounts after every quote check (change 22, 23).
 *  null leaves practical out and the notes exactly as before. */
export function verify(raw: Feedback, turns: Turn[], career: string | null, enoughSignal: boolean, planIds: Set<string>,
  parentTurns: Turn[] | null = null, taggable: Set<number> | null = null, level: PmLevel | null = null,
  screen: MinQual[] | null = null, pay: PayVerify | null = null): Checked {
  const byIdx = new Map(turns.map((t) => [t.idx, t]));
  const userTurn = (i: number | null | undefined) => {
    const t = i === null || i === undefined ? undefined : byIdx.get(i);
    return t && t.role === "user" ? t : null;
  };
  const careerNorm = career ? normalizeForMatch(career) : "";
  let removed = 0;
  let checked = 0;

  const went_well = raw.went_well.filter((w) => {
    checked++;
    const t = userTurn(w.turn_idx);
    const ok = !!t && quoteMatches(w.quote, t.text);
    if (!ok) removed++;
    return ok;
  }).map((w) => ({ ...w, quote: stripQuote(w.quote) }));

  const accuracy = career
    ? raw.accuracy.filter((a) => {
        checked++;
        const t = userTurn(a.turn_idx);
        let ok = !!t && quoteMatches(a.quote, t.text);
        if (ok && a.record_excerpt !== null && a.record_excerpt.trim()) {
          ok = careerNorm.includes(normalizeForMatch(stripQuote(a.record_excerpt)));
        }
        if (!ok) removed++;
        return ok;
      }).map((a) => ({ ...a, quote: stripQuote(a.quote), record_excerpt: a.record_excerpt?.trim() ? stripQuote(a.record_excerpt) : null }))
    : [];

  // Numbers in better outlines must come from the transcript (or the record when it was supplied).
  const allowed = normalizeForMatch(turns.filter((t) => t.role === "user").map((t) => t.text).join(" ") + " " + (career ?? ""));
  let scrubbed = 0;
  const improvements = raw.improvements
    .filter((im) => !!userTurn(im.turn_idx))
    .map((im) => {
      const r = scrubNumbers(im.better_outline, allowed);
      scrubbed += r.replaced;
      return {
        ...im,
        question_id: im.question_id && planIds.has(im.question_id) ? im.question_id : null,
        better_outline: r.lines,
        facts_used: career ? im.facts_used : im.facts_used.filter((f) => f.source === "transcript"),
      };
    });
  if (scrubbed) console.log(`[feedback] replaced ${scrubbed} unsupported number(s) in outlines`);

  const gaps = raw.gaps.map((g) => ({ ...g, turn_idx: userTurn(g.turn_idx) ? g.turn_idx : null }));

  // Consistency removals are counted on their own and never feed the whole-feedback retry.
  // Answer tags likewise: taken out of raw so unverified tags never reach fb; drops never feed the retry.
  // The level read likewise (G8): its own drop count; without a session level it never reaches fb.
  // The hiring team's view likewise (G12): its own count; outside an ai_screen session it never reaches fb.
  const { consistency: rawConsistency, answer_tags: rawTags, level_read: rawLevel, screen_report: rawScreen, practical: rawPractical, ...rest } = raw;
  const cons = parentTurns ? verifyConsistency(rawConsistency ?? [], turns, parentTurns, pay?.privateSet ?? null) : null;
  const tags = taggable !== null && rawTags !== undefined
    ? verifyAnswerTags(rawTags as AnswerTag[], turns, { allowed: taggable, isPrivateText: (s) => PRIVATE_OUT_RE.test(s) })
    : null;
  const lvl = level && rawLevel
    ? verifyLevelRead(rawLevel, {
        target: level,
        enoughSignal,
        quoteOk: (i, q) => { const t = userTurn(i); return !!t && quoteMatches(q, t.text); },
        cleanQuote: stripQuote,
        scrub: (lines) => scrubNumbers(lines, allowed).lines,
      })
    : null;
  const scr = screen && rawScreen
    ? verifyScreenReport(rawScreen as unknown as ScreenReportRaw, { planIds, quals: screen, userTurn })
    : null;

  const fb: Feedback = {
    ...rest,
    enough_signal: enoughSignal,
    overall: enoughSignal ? raw.overall : { ...raw.overall, outcome: "not_enough_signal" },
    went_well,
    gaps,
    improvements,
    accuracy,
    ...(cons ? { consistency: cons.kept } : {}),
    ...(lvl ? { level_read: lvl.read } : {}),
    ...(scr ? { screen_report: scr.report } : {}),
    ...(pay ? { practical: verifyPractical(rawPractical as unknown as PracticalRaw | undefined, pay.kind, turns, pay.privateSet) } : {}),
    ...(tags ? { answer_tags: tags.kept } : {}),
  };
  const base: Checked = {
    fb, removed, checked, consistency_removed: cons?.removed ?? 0, tags_dropped: tags?.dropped ?? 0, level_removed: lvl?.removed ?? 0,
    screen_removed: scr?.removed ?? 0,
  };
  if (!pay) return base;
  // Quotes were verified on the raw turns above; only now are amounts masked (change 22).
  const heard = spokenFigures(turns.filter((t) => t.role === "user" && pay.privateSet.has(t.idx)).map((t) => t.text));
  const masked = maskFeedback(fb, pay.privateSet, heard);
  return { ...base, fb: masked.fb, pay_masked: masked.masked, pay_dropped: masked.dropped };
}

/** The earlier round to check against, or null (unchained, parent deleted, too little signal on either side). */
function feedbackChain(session: Session, plan: Plan, enoughSignal: boolean): FeedbackChain | null {
  const id = session.input.follow_up_of;
  if (!id || !enoughSignal) return null;
  const parent = getSession(id);
  if (!parent) return null;
  const turns = chainTranscript(parent);
  if (!turns) return null;
  const h = plan.handoff;
  const pp = PlanSchema.safeParse(readJsonArtifact<unknown>(parent.id, "plan.json"));
  return {
    round_label: ROUNDS[parent.input.round].label,
    from_name: h?.from_name || (pp.success ? pp.data.interviewer.name : "the earlier interviewer"),
    from_date: h?.from_date || (parent.started_at ?? parent.created_at).slice(0, 10),
    shared: !!(h?.shared && h.note.trim()),
    turns,
  };
}

// ---------- Run ----------

/** Career history as the notes pass sees it: the planner's filter (pay, reasons for leaving, etc. removed). */
export function notesCareerText(raw: string): string {
  return filterCareerHistory(raw);
}

/** The single LLM entry point, injectable so offline checks can pass a fake (real-interview-lessons.md G29). */
export type CompleteFn = typeof complete;

/** Real interviews only (G20): the outcome is never predicted, and amounts said in pay and logistics turns are masked
 *  after the quote checks, exactly as pay-question practice does. Pure. */
export function realFinish(fb: Feedback, turns: Turn[]): { fb: Feedback; masked: number; dropped: number } {
  const privateSet = new Set(filterPrivateTurns(turns).omitted);
  const heard = spokenFigures(turns.filter((t) => t.role === "user" && privateSet.has(t.idx)).map((t) => t.text));
  const forced: Feedback = { ...fb, overall: { ...fb.overall, outcome: "not_enough_signal" } };
  return maskFeedback(forced, privateSet, heard);
}

export async function runFeedback(session: Session, plan: Plan, turns: Turn[], delivery: DeliveryMetrics, opts: { llm?: CompleteFn } = {}):
  Promise<{ feedback: Feedback; markdown: string; removed: number; career_checked: boolean; chain_checked: boolean }> {
  const llm = opts.llm ?? complete;
  const real = !!session.real;
  const userTurns = turns.filter((t) => t.role === "user");
  const userWords = userTurns.reduce((n, t) => n + wordCount(t.text), 0);
  const enoughSignal = userTurns.length >= 3 && userWords >= 150;
  // Pay, reasons-for-leaving and the other excluded sections are stripped exactly as for the planner.
  const careerRaw = session.input.check_against_career_history ? readCareerHistory() : null;
  const career = careerRaw !== null && careerRaw !== undefined ? notesCareerText(careerRaw) : null;
  const planIds = new Set(plan.questions.map((q) => q.id));

  if (userTurns.length === 0) {
    const feedback: Feedback = {
      enough_signal: false,
      overall: { read: "The transcript has no answers from you.", outcome: "not_enough_signal", reason: "No candidate turns were recorded." },
      went_well: [], gaps: [], improvements: [], accuracy: [], asked_questions: false,
      next_practice: { drills: ["Run the session again and answer at least three questions."], suggested_setup: "" },
    };
    return { feedback, markdown: renderWithPlan(session, feedback, delivery, 0, plan), removed: 0, career_checked: false, chain_checked: false };
  }

  const chain = real ? null : feedbackChain(session, plan, enoughSignal);
  const level = real ? null : session.input.target_level ?? null;
  const screen = !real && session.input.round === "ai_screen" ? plan.min_quals ?? [] : null;   // G12; never on a real interview (G20)
  const pq = real ? null : payKind(session.input);   // pay-rehearsal.md change 23: the practical card and the mask, pay-question sessions only
  const schema = feedbackLlmSchema(chain !== null, { level: level !== null, screen: screen !== null, practical: pq !== null }) as unknown as z.ZodType<Feedback>;
  const known = knownStoryLabels(session);
  const privateSet = privateTurnSet(session, turns);
  const allowed = new Set(enoughSignal ? taggableTurns(delivery, privateSet) : []);
  const pay: PayVerify | null = pq ? { kind: pq, privateSet } : null;
  const call = async (note: string | null, stepKey: "verify" | "retry" = "verify"): Promise<Checked> => {
    const prompt = buildFeedbackPrompt(session, plan, turns, delivery, career, enoughSignal, note, chain, known);
    const t0 = Date.now();
    const raw = await llm({
      system: FEEDBACK_SYSTEM, prompt, schema, effort: "high", timeoutMs: 240_000,
      onProgress: llmProgress(session.id, FEEDBACK_FIELD_LABELS),
    });
    if (stepKey === "verify") {
      reportStep(session.id, "analyze", { detail: `Took ${fmtDuration(Date.now() - t0)}` });
      reportStep(session.id, "verify", { state: "active" });
    }
    const checked = verify(raw, turns, career, enoughSignal, planIds, chain?.turns ?? null, allowed, level, screen, pay);
    // G20: after verify, a real interview's outcome is forced and its pay and logistics turns are masked.
    const fin = real ? realFinish(checked.fb, turns) : null;
    const res: Checked = fin ? { ...checked, fb: fin.fb, pay_masked: fin.masked, pay_dropped: fin.dropped } : checked;
    reportStep(session.id, stepKey, {
      detail: quoteCheckDetail(res.checked, res.removed, chain ? { removed: res.consistency_removed, total: (res.fb.consistency?.length ?? 0) + res.consistency_removed } : null),
    });
    console.log(`[feedback] session=${session.id} ms=${Date.now() - t0} prompt_chars=${prompt.length} checked=${res.checked} removed=${res.removed}${chain ? ` consistency=${res.fb.consistency?.length ?? 0} consistency_removed=${res.consistency_removed}` : ""} tags=${res.fb.answer_tags?.length ?? 0} tags_dropped=${res.tags_dropped}${level ? ` level=${level} level_evidence=${res.fb.level_read?.evidence.length ?? 0} level_removed=${res.level_removed}` : ""}${screen ? ` screen=${res.fb.screen_report ? 1 : 0} screen_topics=${res.fb.screen_report?.topics.length ?? 0} screen_quals_yes=${res.fb.screen_report?.min_quals.filter((m) => m.confirmed === "yes").length ?? 0}/${screen.length} screen_removed=${res.screen_removed}` : ""}${pay ? ` practical=${res.fb.practical?.rating ?? "none"} asked=${res.fb.practical?.asked ? 1 : 0} pay_masked=${res.pay_masked ?? 0} pay_dropped=${res.pay_dropped ?? 0} private_turns=${pay.privateSet.size}` : ""}${real ? ` real=1 pay_masked=${res.pay_masked ?? 0} pay_dropped=${res.pay_dropped ?? 0}` : ""}`);
    return res;
  };

  let best = await call(null);
  if (best.checked > 0 && best.removed * 2 > best.checked) {
    reportStep(session.id, "retry", { label: "Rewriting with exact quotes", state: "active", detail: "More than half the quotes didn't match" });
    const retry = await call(
      `A previous attempt failed the quote check: ${best.removed} of ${best.checked} quotes were not exact copies of the candidate's words in the cited turn${career ? " or the record excerpt was not an exact copy of the career history" : ""}. Copy every quote character for character from the cited Candidate turn.`,
      "retry",
    );
    if (retry.removed < best.removed || retry.fb.went_well.length > best.fb.went_well.length) best = retry;
    reportStep(session.id, "retry", { detail: best === retry ? `Kept the second try · ${retry.removed} dropped` : "Kept the first try" });
  }
  return {
    feedback: best.fb, markdown: renderWithPlan(session, best.fb, delivery, best.removed, plan), removed: best.removed,
    career_checked: career !== null,
    chain_checked: chain !== null,
  };
}

// ---------- Markdown ----------

const OUTCOME_LABEL: Record<Feedback["overall"]["outcome"], string> = {
  would_advance: "Would advance",
  borderline: "Borderline",
  would_not_advance: "Would not advance",
  not_enough_signal: "Not enough signal",
};
const ACCURACY_LABEL: Record<Feedback["accuracy"][number]["kind"], string> = {
  contradicts_record: "Contradicts your record",
  not_in_record: "Not in your record",
  possible_mishearing: "Possible mishearing",
};

/** Escape characters that would turn transcript or model text into HTML or broken markdown. */
function md(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r?\n+/g, " ").trim();
}
function cell(s: string): string {
  return md(s).replace(/\|/g, "\\|");
}

export function questionLabel(plan: Plan | null, id: string | null): string | null {
  if (!plan || !id) return null;
  const q = plan.questions.find((x) => x.id === id);
  if (!q) return null;
  const m = q.intent.match(/^([^:]{2,40}):/);
  return m ? m[1].trim() : q.text.split(/\s+/).slice(0, 8).join(" ") + "…";
}

/** "## Consistency with your …" block for chained sessions only (§6). */
function consistencyMarkdown(session: Session, fb: Feedback, plan: Plan | null): string[] {
  const parent = session.input.follow_up_of ? getSession(session.input.follow_up_of) : null;
  const h = plan?.handoff ?? null;
  const round = parent?.input.round ?? h?.from_round ?? null;
  const date = h?.from_date || (parent ? (parent.started_at ?? parent.created_at).slice(0, 10) : null);
  const what = round ? roundPhrase(ROUNDS[round].label) : "earlier round";
  const out = [`## Consistency with your ${what}${date ? ` (${monthDayUTC(date)})` : ""}`];
  if (fb.consistency !== undefined) {
    out.push(fb.consistency.length
      ? fb.consistency.map((c) => `- **${c.kind === "contradicts" ? "Contradicts" : "Shifted"}:** now “${md(c.quote)}” _(turn ${c.turn_idx})_ · then “${md(c.earlier_quote)}” _(earlier turn ${c.earlier_turn_idx})_ ${md(c.note)}`).join("\n")
      : "Your story matched the earlier round.");
  } else if (!parent) {
    out.push("_The earlier round was deleted, so consistency was not checked._");
  } else {
    out.push("_Consistency was not checked: one of the two rounds was too short to compare._");
  }
  return out;
}

/** "## Level read" block (G8): only on sessions with a target level. */
function levelReadMarkdown(r: LevelReadT): string[] {
  const out = ["## Level read", `**${md(levelReadHeadline(r))}.**`];
  if (r.evidence.length) out.push(r.evidence.map((e) => `- ${e.signal.trim() ? `**${md(e.signal)}** ` : ""}“${md(e.quote)}” _(turn ${e.turn_idx})_`).join("\n"));
  if (r.to_reach_bar.length) out.push(`**To reach the bar**\n${r.to_reach_bar.map((x) => `- ${md(x)}`).join("\n")}`);
  out.push(`_${LEVEL_READ_CAPTION}_`);
  return out;
}

const SCREEN_RATING_LABEL: Record<ScreenReport["topics"][number]["rating"], string> = { meets: "Meets", partial: "Partial", not_shown: "Not shown" };
const SCREEN_CONFIRM_MARK: Record<ScreenReport["min_quals"][number]["confirmed"], string> = { yes: "✓ Confirmed", no: "✗ Not met", unclear: "? Unclear" };

/** "## What the hiring team would see" block (G12): only on ai_screen sessions with a screen_report. */
function screenReportMarkdown(r: ScreenReport, plan: Plan | null): string[] {
  const out = ["## What the hiring team would see"];
  if (r.summary.trim()) out.push(md(r.summary));
  if (r.pros.length) out.push(`**Pros**\n${r.pros.map((x) => `- ${md(x)}`).join("\n")}`);
  if (r.cons.length) out.push(`**Cons**\n${r.cons.map((x) => `- ${md(x)}`).join("\n")}`);
  if (r.topics.length) {
    out.push(["**Topics**", "", "| Topic | Rating | Finding | Turn |", "|---|---|---|---|",
      ...r.topics.map((t) => `| ${cell(questionLabel(plan, t.question_id) ?? t.question_id)} | ${SCREEN_RATING_LABEL[t.rating]} | ${cell(t.finding)} | ${t.turn_idx ?? ""} |`),
    ].join("\n"));
  }
  if (r.min_quals.length) {
    out.push(`**Must-haves**\n${r.min_quals.map((m) => `- ${SCREEN_CONFIRM_MARK[m.confirmed]}: ${md(m.requirement)}${m.quote ? ` “${md(m.quote)}”` : ""}${m.turn_idx !== null ? ` _(turn ${m.turn_idx})_` : ""}`).join("\n")}`);
  }
  out.push(r.questions_asked.length
    ? `**Questions the candidate asked**\n${r.questions_asked.map((q) => `- “${md(q.quote)}” _(turn ${q.turn_idx})_${q.note.trim() ? ` ${md(q.note)}` : ""}`).join("\n")}`
    : "**Questions the candidate asked:** none.");
  out.push(`_${SCREEN_CAPTION}_`);
  return out;
}

const PRACTICAL_RATING_LABEL: Record<PracticalReview["rating"], string> = { strong: "Strong", ok: "OK", weak: "Weak", not_asked: "Not asked" };

/** "## Pay question" block (change 23): only on pay-question sessions; rendered from the masked notes. */
function practicalMarkdown(p: PracticalReview): string[] {
  const out = ["## Pay question", `**${PRACTICAL_RATING_LABEL[p.rating]}.** _${md(PAY_QUESTIONS[p.kind])}_`];
  if (!p.asked) {
    out.push("_The interviewer did not ask the practical question in this call._");
    return out;
  }
  if (p.note.trim()) out.push(md(p.note));
  if (p.quote.trim()) out.push(`“${md(p.quote)}”${p.turn_idx !== null ? ` _(turn ${p.turn_idx})_` : ""}`);
  if (p.try_next.trim()) out.push(`**Try next:** ${md(p.try_next)}`);
  return out;
}

function renderWithPlan(session: Session, fb: Feedback, d: DeliveryMetrics, removed: number, plan: Plan | null): string {
  const out: string[] = [];
  out.push(session.real ? realMarkdownTitle(md(session.title)) : `# Interview notes: ${md(session.title)}`);

  out.push("## Overall");
  if (!fb.enough_signal) {
    out.push("Too short to judge.");
  } else if (session.real) {
    out.push(md(fb.overall.read));   // G20/G21: no estimate line and no "one model's estimate" line
  } else {
    out.push(`**Estimate: ${OUTCOME_LABEL[fb.overall.outcome]}.** ${md(fb.overall.reason)}`);
    out.push(md(fb.overall.read));
    out.push("_This is one model's estimate from the transcript, not a prediction._");
  }

  if (fb.level_read) out.push(...levelReadMarkdown(fb.level_read));
  if (fb.screen_report) out.push(...screenReportMarkdown(fb.screen_report, plan));
  if (fb.practical) out.push(...practicalMarkdown(fb.practical));

  out.push("## What went well");
  out.push(fb.went_well.length
    ? fb.went_well.map((w) => `- **${md(w.point)}** “${md(w.quote)}” _(turn ${w.turn_idx})_`).join("\n")
    : "_Nothing to quote._");

  const basis = plan?.basis ?? resolveJob(session.input).basis;
  if (basis === "jd") {
    out.push("## Gaps");
  } else {
    out.push("## Gaps against typical expectations for this round");
    out.push("_No job description was supplied; these expectations are assumed._");
  }
  out.push(fb.gaps.length
    ? fb.gaps.map((g) => `- **${md(g.requirement)}** (${g.status === "not_shown" ? "not shown" : "weak"}): ${md(g.evidence)}${g.turn_idx !== null ? ` _(turn ${g.turn_idx})_` : ""}`).join("\n")
    : "_No gaps found._");

  out.push("## Improvements");
  if (!fb.improvements.length) out.push("_No improvements listed._");
  for (const im of fb.improvements) {
    const label = questionLabel(plan, im.question_id);
    out.push(`### ${label ? md(label) : "Answer"} (turn ${im.turn_idx})`);
    out.push(`- **Problem:** ${md(im.problem)}\n- **Change:** ${md(im.change)}`);
    if (im.better_outline.length) out.push(`**Better outline**\n${im.better_outline.map((b) => `- ${md(b)}`).join("\n")}`);
    if (im.facts_used.length) {
      out.push(`_Facts used: ${im.facts_used.map((f) => `${md(f.fact)} (${f.source === "career_history" ? "career history" : "transcript"})`).join("; ")}_`);
    }
  }

  out.push("## Accuracy check");
  if (!session.input.check_against_career_history) {
    out.push("_Skipped: the career-history check was off for this session._");
  } else if (!fb.accuracy.length) {
    out.push("No claims found that contradict or go beyond your career history.");
  } else {
    out.push(fb.accuracy.map((a) => {
      let line = `- **${ACCURACY_LABEL[a.kind]}:** “${md(a.quote)}” _(turn ${a.turn_idx})_ ${md(a.note)}`;
      if (a.record_excerpt) line += `\n  - Record: “${md(a.record_excerpt)}”`;
      return line;
    }).join("\n"));
    if (fb.accuracy.some((a) => a.kind === "not_in_record")) {
      out.push("_“Not in your record” means your career history does not mention it, not that it is false._");
    }
  }

  if (session.input.follow_up_of) out.push(...consistencyMarkdown(session, fb, plan));

  out.push("## Delivery");
  if (d.answers.length) {
    out.push(["| Turn | Length | Words | Note |", "|---|---|---|---|",
      ...d.answers.map((a) => `| ${a.turn_idx} | ${a.estimated ? "~" : ""}${fmtSec(a.seconds)}${a.estimated ? " (est.)" : ""} | ${a.words} | ${a.flag === "long" ? "Long (over 2:30)" : a.flag === "short" ? "Short (under 0:20)" : ""} |`),
    ].join("\n"));
  } else {
    out.push("_No answers to interview questions were detected._");
  }
  const facts: string[] = [`- Talk ratio: ${Math.round(d.talk_ratio * 100)}% of the words were yours.`];
  const hedges = Object.entries(d.hedges).filter(([, n]) => n > 0);
  facts.push(`- Hedge phrases: ${hedges.length ? hedges.map(([h, n]) => `“${h}” ×${n}`).join(", ") : "none detected"}.`);
  const speech = speechText(d.speech);
  if (speech) facts.push(`- Speech: ${speech} ${d.speech?.fillers_unreliable ? REAL_FILLERS_MD_NOTE : "(speech recognition may drop some fillers)"}.`);
  if (d.candidate_interruptions !== null) facts.push(`- You cut in on the interviewer ${d.candidate_interruptions} time${d.candidate_interruptions === 1 ? "" : "s"}.`);
  if (d.interruptions_both_directions !== null) facts.push(`- Interruptions (both directions): ${d.interruptions_both_directions}.`);
  facts.push(`- Asked the interviewer questions: ${fb.asked_questions ? "yes" : "no"}.`);
  if (d.call_minutes !== null) facts.push(`- Call length: ${Math.round(d.call_minutes * 10) / 10} minutes.`);
  out.push(facts.join("\n"));
  if (d.answers.some((a) => a.estimated)) out.push("_~ = estimated from word count at 150 words per minute._");

  out.push("## Next practice");
  const np: string[] = fb.next_practice.drills.map((x) => `- ${md(x)}`);
  if (fb.next_practice.suggested_setup.trim()) np.push(`\n**Suggested next session:** ${md(fb.next_practice.suggested_setup)}`);
  out.push(np.join("\n") || "_None._");

  if (removed > 0) {
    out.push("---");
    out.push(`_${removed} item${removed === 1 ? "" : "s"} removed because ${removed === 1 ? "its quote" : "their quotes"} did not match the transcript._`);
  }
  return out.join("\n\n") + "\n";
}

export function renderFeedbackMarkdown(session: Session, fb: Feedback, delivery: DeliveryMetrics, removed: number): string {
  let plan: Plan | null = null;
  try {
    plan = readJsonArtifact<Plan>(session.id, "plan.json");
  } catch {
    plan = null;
  }
  return renderWithPlan(session, fb, delivery, removed, plan);
}
