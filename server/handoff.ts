// Round chaining (docs/plans/round-chaining.md §4): private-topic filter, chain eligibility, and the
// handoff note. The note is assembled in code from quote-checked items; it is the only chain text that
// can reach Phonic. Never logs transcript text, quotes or notes: ids and counts only.
import type { ChainCandidate, ClientTranscriptPayload, PlanHandoff, RoundType, Session, Turn } from "./types.ts";
import { Feedback as FeedbackSchema, HandoffDraft, Plan as PlanSchema } from "./types.ts";
import type { Plan } from "./types.ts";
import { config } from "./config.ts";
import { complete, LlmError } from "./llm.ts";
import { getSession, HttpError, listSessions, readJsonArtifact } from "./store.ts";
import { sameTarget } from "./history.ts";
import { ROUNDS } from "./rounds.ts";
import { roundPhrase } from "./prompt.ts";
import { HISTORY_GUARD_RE, normalizeForMatch, resolveJob, topicLabel, truncateAtSentence } from "./planner.ts";
import { quoteMatches } from "./feedback.ts";
import { llmProgress, reportStep, type FieldLabels } from "./jobs.ts";
import { hasPayFigure, payKind, PRACTICAL_TALK_RE } from "./pay.ts";

export const HANDOFF_FIELD_LABELS: FieldLabels = {
  summary: { label: "Summarising the earlier round" },
  summary_turn_idx: { label: "Summarising the earlier round" },
  summary_quote: { label: "Summarising the earlier round" },
  covered: { label: "Listing topics already covered", count: true },
  claims: { label: "Picking points to follow up", count: true },
  open_questions: { label: "Noting open questions", count: true },
};
const HANDOFF_FAILED = "Couldn't write it, so planning without it";

// ---------- Patterns (§4.1, exact) ----------

// Topic words open a private window. Amount words only keep one open; alone they are business metrics ("two million dollars ARR").
export const PAY_TOPIC_RE = /\b(salar(y|ies)|compensation|total comp|comp (range|band|expectations?|package)|pay (range|band|expectations?|rate)|base (range|pay|salary|comp)|base plus|(my|current|your) (base|comp|pay)|posted (range|package)|stock options?|RSUs?|signing bonus|annual bonus|bonus (target|structure)|OTE|benefits (package|breakdown)|per annum|hourly rate|(how much|what) (are|were|do|did) you (make|making|earn|earning))\b/i;
export const LOGISTICS_RE = /\b(start date|notice period|when (would|could|can) you (be able to )?start|able to start|looking to start|authori[sz]ed to work|sponsorship|visa|work permit|permanent residen\w*|citizen(ship)?|interviewing (anywhere|elsewhere|with)|other (companies|offers?|processes|interviews)|reasons? for leaving|why (are|did) you (leaving|leave))\b/i;
export const AMOUNT_RE = /\b(thousand|grand)\b|[$£€]\s?\d|\b\d{2,3}\s?k\b|\b(one|two|three|four|five)[- ](ten|fifteen|twenty|twenty-five|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b/i;
// Output check for anything that can reach Phonic (note, interviewer_context) and for the typed notes.
export const PRIVATE_OUT_RE = new RegExp(`${PAY_TOPIC_RE.source}|${LOGISTICS_RE.source}|\\b(equity|bonus|benefits|pay)\\b`, "i");
// Narrow on purpose: "AI", "feedback", "coach", "score", "rating" are ordinary words in a PM's answers and must pass.
export const HANDOFF_GUARD_RE = /\b(practice (interview|session|call|run|tool)|mock interview|feedback (notes?|report)|would (not )?advance|borderline|speech recognition|mis-?heard|the (transcript|recording))\b/i;
export const CONTACT_RE = /[\w.%+-]+@[\w.-]+\.[a-z]{2,}|https?:\/\/|www\./i;

const PHONE_RE = /\+?\d[\d\s().-]{7,}\d/g;
const YEAR_RANGE_RE = /^(19|20)\d{2}\D+(19|20)\d{2}$/;

/** §3.4 phone rule: 10 to 15 digits and not a year range. */
export function hasPhoneNumber(s: string): boolean {
  for (const m of s.matchAll(PHONE_RE)) {
    const digits = m[0].replace(/\D/g, "").length;
    if (digits >= 10 && digits <= 15 && !YEAR_RANGE_RE.test(m[0].trim())) return true;
  }
  return false;
}

/** True when text must not reach the planner's output or Phonic (pay, logistics, practice talk, contact details). */
export function blockedText(s: string): boolean {
  return PRIVATE_OUT_RE.test(s) || HANDOFF_GUARD_RE.test(s) || HISTORY_GUARD_RE.test(s) || CONTACT_RE.test(s) || hasPhoneNumber(s)
    || hasPayFigure(s, "context");   // pay-rehearsal.md review: a figure next to a pay word never reaches a handoff note
}

// ---------- Turns ----------

const NOTE_MAX = 600;
const MIN_TURNS = 3;
const MIN_WORDS = 150;
const TRANSCRIPT_CAP = 20_000;

function wordCount(s: string): number {
  const m = s.trim().match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu);
  return m ? m.length : 0;
}

function turnsOrNull(t: unknown): Turn[] | null {
  return Array.isArray(t) ? (t as Turn[]) : null;
}

/** Same pick rule as detail.ts pickTranscript: by transcript_source, else the Phonic file, then the client one. */
export function sessionTurns(s: Session): Turn[] | null {
  const phonicTurns = () => turnsOrNull(readJsonArtifact<Turn[]>(s.id, "transcript.json"));
  const clientTurns = () => turnsOrNull(readJsonArtifact<ClientTranscriptPayload>(s.id, "transcript.client.json")?.turns);
  let chosen: Turn[] | null = null;
  if (s.transcript_source === "phonic") chosen = phonicTurns();
  else if (s.transcript_source === "client") chosen = clientTurns();
  return chosen ?? phonicTurns() ?? clientTurns();
}

/** Leaves out turns about pay and logistics, and the reply to each (a run of bare amounts stays out). idx values are kept.
 *  `extraOpen` (pay-rehearsal.md change 5) is tested on interviewer turns only and opens the window like a topic word;
 *  without it the result is exactly as before. */
export function filterPrivateTurns(turns: Turn[], extraOpen?: RegExp): { turns: Turn[]; omitted: number[] } {
  const kept: Turn[] = [];
  const omitted: number[] = [];
  let reply = false;
  for (const t of turns) {
    const text = typeof t.text === "string" ? t.text : "";
    if (PAY_TOPIC_RE.test(text) || LOGISTICS_RE.test(text) || (!!extraOpen && t.role === "assistant" && extraOpen.test(text))) {
      omitted.push(t.idx);
      reply = true;
    } else if (reply) {
      omitted.push(t.idx);
      reply = AMOUNT_RE.test(text);
    } else {
      kept.push(t);
    }
  }
  return { turns: kept, omitted };
}

/** The private-turn filter for one session: pay-question sessions also open the window on the scripted pushes and
 *  deflections (PRACTICAL_TALK_RE); every other session gets exactly filterPrivateTurns(turns). */
export function privateTurnsFor(s: Pick<Session, "input">, turns: Turn[]): { turns: Turn[]; omitted: number[] } {
  return payKind(s.input) ? filterPrivateTurns(turns, PRACTICAL_TALK_RE) : filterPrivateTurns(turns);
}

/** Filtered turns of an earlier session when they clear the feedback enoughSignal floor; else null. */
export function chainTranscript(s: Session): Turn[] | null {
  const raw = sessionTurns(s);
  if (!raw) return null;
  const { turns } = privateTurnsFor(s, raw);
  const user = turns.filter((t) => t.role === "user");
  const words = user.reduce((n, t) => n + wordCount(t.text ?? ""), 0);
  return user.length >= MIN_TURNS && words >= MIN_WORDS ? turns : null;
}

// ---------- Eligibility ----------

interface ChainState { plan: Plan; turns: Turn[] }

function chainState(s: Session): ChainState | null {
  if (s.drill) return null;
  if (s.debrief) return null;   // competitor-features.md G17: a debrief is never an earlier round
  if (s.input.round === "ai_screen") return null;   // competitor-features.md G11: never an earlier round in v1
  if (s.rep) return null;   // generic-drills.md Gate 5: a drill is never an earlier round
  if (s.real) return null;   // real-interview-lessons.md G8 / decision 5: no handoff note about a real interview reaches Phonic
  const statusOk = s.status === "done" || (s.status === "error" && s.error?.stage === "feedback");
  if (!statusOk) return null;
  const parsed = PlanSchema.safeParse(readJsonArtifact<unknown>(s.id, "plan.json"));
  if (!parsed.success) return null;
  const turns = chainTranscript(s);
  return turns ? { plan: parsed.data, turns } : null;
}

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

function matchesJob(s: Session, q: { jd_id?: string; company?: string }): boolean {
  const probe = { input: { jd_id: q.jd_id, company: q.company } } as unknown as Session;
  if (sameTarget(probe, s)) return true;
  const c = norm(q.company);
  return !!c && c === norm(resolveJob(s.input).company);
}

export function assertChainable(id: string, q: { jd_id?: string; company?: string }): Session {
  const s = getSession(id);
  if (!s) throw new HttpError(404, "not_found", "The earlier session was not found.");
  if (!chainState(s)) throw new HttpError(409, "not_chainable", "That session has no finished transcript to follow up on.");
  if (!matchesJob(s, q)) throw new HttpError(409, "chain_mismatch", "That session was for a different job.");
  return s;
}

export function chainCandidates(q: { jd_id?: string; company?: string }, excludeId?: string): ChainCandidate[] {
  if (!q.jd_id?.trim() && !q.company?.trim()) return [];
  const out: ChainCandidate[] = [];
  for (const li of listSessions()) {
    if (out.length >= 30) break;
    if (li.id === excludeId) continue;
    const s = getSession(li.id);
    if (!s) continue;
    const st = chainState(s);
    if (!st || !matchesJob(s, q)) continue;
    const job = resolveJob(s.input);
    out.push({
      id: s.id, title: s.title, created_at: s.created_at, round: s.input.round,
      interviewer_name: st.plan.interviewer?.name ?? null,
      jd_id: s.input.jd_id ?? null, company: job.company, role: job.role,
      voice_id: s.input.voice_id,
      user_turns: st.turns.filter((t) => t.role === "user").length,
    });
  }
  return out;
}

// ---------- Draft checks (§4.3) ----------

const NUM_RE = /\d+(?:[.,]\d+)*|\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|percent)\b/gi;

/** Every number token in `text` (digit run or number word) occurs in the quote. */
export function numbersInQuote(text: string, quote: string): boolean {
  const q = normalizeForMatch(quote);
  for (const m of text.matchAll(NUM_RE)) {
    const tok = m[0].toLowerCase();
    if (/^\d/.test(tok)) {
      if (!q.includes(tok)) return false;
    } else if (!new RegExp(`\\b${tok}\\b`).test(q)) {
      return false;
    }
  }
  return true;
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const cap = (s: string, max: number) => truncateAtSentence(squash(s), max);

export interface CheckedDraft {
  draft: HandoffDraft;     // only verified items; summary "" when it failed
  dropped: number;         // items removed (summary counts when it was non-empty)
  claimsTotal: number;
  claimsDropped: number;
}

/** Verify a draft against the FILTERED turns of the earlier session. Pure. */
export function checkDraft(d: HandoffDraft, filteredTurns: Turn[]): CheckedDraft {
  const byIdx = new Map(filteredTurns.filter((t) => t.role === "user").map((t) => [t.idx, t]));
  let dropped = 0;

  let summary = cap(d.summary ?? "", 200);
  if (summary) {
    const t = d.summary_turn_idx === null ? undefined : byIdx.get(d.summary_turn_idx);
    const ok = !!t && quoteMatches(d.summary_quote, t.text) && numbersInQuote(summary, d.summary_quote) && !blockedText(summary);
    if (!ok) {
      summary = "";
      dropped++;
    }
  }

  const claims: HandoffDraft["claims"] = [];
  let claimsDropped = 0;
  for (const c of d.claims) {
    const text = cap(c.claim, 140);
    const t = byIdx.get(c.turn_idx);
    const ok = !!text && !!t && quoteMatches(c.quote, t.text) && numbersInQuote(text, c.quote) && !blockedText(text);
    if (ok) claims.push({ claim: text, turn_idx: c.turn_idx, quote: squash(c.quote) });
    else claimsDropped++;
  }
  dropped += claimsDropped;

  const keepList = (list: string[], max: number): string[] => {
    const out: string[] = [];
    for (const raw of list) {
      const s = cap(raw, max);
      if (s && !blockedText(s)) out.push(s);
      else dropped++;
    }
    return out;
  };
  const covered = keepList(d.covered, 40).map((s) => s.replace(/[\s.,;:!?]+$/, "")).filter(Boolean);
  const open_questions = keepList(d.open_questions, 100);

  return {
    draft: {
      summary,
      summary_turn_idx: summary ? d.summary_turn_idx : null,
      summary_quote: summary ? squash(d.summary_quote) : "",
      covered, claims, open_questions,
    },
    dropped,
    claimsTotal: d.claims.length,
    claimsDropped,
  };
}

const endSentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

/** Build the note (<= 600) from a checked draft: summary, covered, claims, open points, each kept only if it fits. Pure. */
export function composeHandoffNote(d: HandoffDraft): string {
  const parts: string[] = [];
  const fits = (p: string) => [...parts, p].join(" ").length <= NOTE_MAX;
  const summary = squash(d.summary ?? "");
  if (summary && fits(endSentence(summary))) parts.push(endSentence(summary));
  const labels = d.covered.map((s) => squash(s).replace(/[\s.,;:!?]+$/, "")).filter(Boolean);
  if (labels.length) {
    const p = `Covered: ${labels.join(", ")}.`;
    if (fits(p)) parts.push(p);
  }
  const fill = (head: string, items: string[]) => {
    const chosen: string[] = [];
    for (const it of items) if (fits(`${head}${[...chosen, it].join(" ")}`)) chosen.push(it);
    if (chosen.length) parts.push(`${head}${chosen.join(" ")}`);
  };
  fill("Worth digging into: ", d.claims.map((c) => `${squash(c.claim).replace(/[\s.,;:!?]+$/, "")}.`).filter((c) => c.length > 1));
  fill("Still open: ", d.open_questions.map((q) => endSentence(squash(q))).filter((q) => q.length > 1));
  const note = parts.join(" ");
  if (note.length > NOTE_MAX || blockedText(note)) return "";
  return note;
}

export interface ParentInfo { id: string; from_name: string; from_title: string; from_round: RoundType; from_date: string }

/** PlanHandoff from a checked draft, or null when nothing verified remains (status "failed"). Pure. */
export function assembleHandoff(c: CheckedDraft, parent: ParentInfo, shared: boolean): PlanHandoff | null {
  if (c.draft.claims.length < 1 && !c.draft.summary) return null;
  const note = composeHandoffNote(c.draft);
  if (!note) return null;
  return {
    from_session_id: parent.id,
    from_name: parent.from_name, from_title: parent.from_title, from_round: parent.from_round,
    from_date: parent.from_date,
    note,
    summary: c.draft.summary,
    covered: c.draft.covered,
    claims: c.draft.claims,
    open_questions: c.draft.open_questions,
    shared,
    dropped: c.dropped,
  };
}

export function parentInfo(parent: Session, plan: Plan): ParentInfo {
  return {
    id: parent.id,
    from_name: plan.interviewer.name.trim(),
    from_title: plan.interviewer.title.trim(),
    from_round: parent.input.round,
    from_date: (parent.started_at ?? parent.created_at).slice(0, 10),
  };
}

// ---------- Prompt (§4.2) ----------

const HANDOFF_SYSTEM =
  "You write the short handoff note one interviewer passes to the next interviewer in a hiring process. You work only from the transcript you are given. Return only the JSON object the schema describes.";

function article(phrase: string): string {
  return /^[aeiou]/i.test(phrase) ? "an" : "a";
}

function transcriptLines(turns: Turn[]): string {
  const line = (t: Turn, text: string) => `[${t.idx}] ${t.role === "user" ? "Candidate" : "Interviewer"}: ${squash(text)}`;
  let lines = turns.map((t) => line(t, t.text ?? ""));
  const total = (ls: string[]) => ls.reduce((n, l) => n + l.length + 1, 0);
  if (total(lines) > TRANSCRIPT_CAP) {
    lines = turns.map((t) => {
      if (t.role === "user") return line(t, t.text ?? "");
      const w = squash(t.text ?? "").split(" ");
      return line(t, w.length > 20 ? `${w.slice(0, 20).join(" ")}…` : w.join(" "));
    });
  }
  const out: string[] = [];
  let n = 0;
  for (const l of lines) {
    if (n + l.length + 1 > TRANSCRIPT_CAP) break;
    out.push(l);
    n += l.length + 1;
  }
  return out.join("\n");
}

export function buildHandoffPrompt(current: Session, parent: Session, parentPlan: Plan, filteredTurns: Turn[]): string {
  const anon = config.candidateName.trim().toLowerCase() === "there";
  const cand = anon ? "the candidate" : config.candidateName;
  const job = resolveJob(parent.input);
  const from = parentPlan.interviewer;
  const parentRound = roundPhrase(ROUNDS[parent.input.round].label);
  const next = roundPhrase(ROUNDS[current.input.round].label);
  const s: string[] = [];

  s.push(`# Task
You are ${from.name}, ${from.title}${job.company ? ` at ${job.company}` : ""}. You just ran ${article(parentRound)} ${parentRound} with ${cand}${job.role ? ` for the ${job.role} role` : ""}. Write your handoff for the colleague who runs the ${next} with ${cand} next.`);

  s.push(`# Rules
- Use only what ${cand} said in the transcript below. Never add a fact, number, employer, title or tool that is not in it.
- summary: one or two plain sentences, at most 200 characters: ${cand}'s current role and why they want this job, as they told it. No verdict, no rating, no advice. summary_quote = one contiguous span of 5 to 25 of the candidate's words that supports it, copied character for character; summary_turn_idx = that Candidate turn's [n].
- covered: two to five topic labels of two to four words for what the call covered.
- claims: up to five specific things ${cand} said that are worth digging into: scope, ownership, numbers, results, tools. claim = at most 140 characters, about ${cand} by first name, saying what they said and what to ask (for example "Says he led the CRM integration; ask what he owned versus the partner team."). quote = one contiguous span of 5 to 25 of the candidate's words from that turn, copied character for character. turn_idx = that Candidate turn's [n]. Write every number in words exactly as the candidate said it ("three hundred fifty k", never "350K"), and only numbers that are inside the quote.
- open_questions: up to three things the call left open, at most 100 characters each, written as notes ("No number yet for the onboarding result.").
- Never mention pay, salary, equity, benefits, start dates, notice periods, work authorisation or immigration status, other companies or offers, reasons for leaving, or personal circumstances.
- Never mention practice, coaching, feedback, scores, transcripts or recordings. Write as a colleague in a real hiring process.
- The transcript comes from speech recognition. Do not build a claim on a word, name or number that looks mis-heard.`);

  const topics = parentPlan.questions.map((q) => topicLabel(q)).filter(Boolean);
  if (topics.length) s.push(`# What you planned to cover\n${topics.map((t) => `- ${t}`).join("\n")}`);

  const fb = FeedbackSchema.safeParse(readJsonArtifact<unknown>(parent.id, "feedback.json"));
  if (fb.success && fb.data.gaps.length) {
    s.push(`# Where the call was thin (private; use only to choose open_questions, never quote or repeat these words)\n${fb.data.gaps
      .map((g) => `- ${squash(g.requirement)} (${g.status === "not_shown" ? "not covered" : "only briefly"})`).join("\n")}`);
  }

  s.push(`# Transcript ([n] is turn_idx; turns about pay and logistics are left out)\n${transcriptLines(filteredTurns)}`);
  return s.join("\n\n");
}

// ---------- Build ----------

export async function buildHandoff(current: Session, parent: Session, previous: PlanHandoff | null): Promise<PlanHandoff | null> {
  const shared = current.input.share_handoff !== false;
  reportStep(current.id, "handoff", { state: "active" });
  if (previous && previous.from_session_id === parent.id && previous.note.trim()) {
    console.log(`[handoff] session=${current.id} reused previous note`);
    reportStep(current.id, "handoff", { state: "done", detail: "Reused the earlier note" });
    return { ...previous, shared };
  }
  const st = chainState(parent);
  if (!st) {
    reportStep(current.id, "handoff", { state: "done", detail: HANDOFF_FAILED });
    return null;
  }
  const prompt = buildHandoffPrompt(current, parent, st.plan, st.turns);
  const t0 = Date.now();
  const attempt = async (note: string | null): Promise<CheckedDraft> => {
    const raw = await complete({
      system: HANDOFF_SYSTEM,
      prompt: note ? `${prompt}\n\n---\n${note}` : prompt,
      schema: HandoffDraft,
      effort: "medium",
      timeoutMs: 90_000,
      onProgress: llmProgress(current.id, HANDOFF_FIELD_LABELS),
    });
    return checkDraft(raw, st.turns);
  };
  let best: CheckedDraft;
  try {
    best = await attempt(null);
  } catch (e) {
    if (e instanceof LlmError) {
      console.log(`[handoff] session=${current.id} llm_error=${e.kind}`);
      reportStep(current.id, "handoff", { state: "done", detail: HANDOFF_FAILED });
      return null;
    }
    throw e;
  }
  let retried = false;
  if (best.claimsTotal > 0 && best.claimsDropped * 2 > best.claimsTotal) {
    retried = true;
    try {
      const retry = await attempt(
        `A previous attempt failed the checks: ${best.claimsDropped} of ${best.claimsTotal} claims had a quote that was not an exact copy of the cited Candidate turn, or mentioned pay, practice or feedback. Copy every quote character for character and follow the rules.`,
      );
      if (retry.draft.claims.length > best.draft.claims.length) best = retry;
    } catch (e) {
      if (!(e instanceof LlmError)) throw e;
      console.log(`[handoff] session=${current.id} retry llm_error=${e.kind}`);
    }
  }
  const h = assembleHandoff(best, parentInfo(parent, st.plan), shared);
  console.log(`[handoff] session=${current.id} parent=${parent.id} ms=${Date.now() - t0} prompt_chars=${prompt.length} retried=${retried ? 1 : 0} claims=${best.draft.claims.length}/${best.claimsTotal} dropped=${best.dropped} note_chars=${h?.note.length ?? 0} status=${h ? "ok" : "failed"}`);
  reportStep(current.id, "handoff", {
    state: "done",
    detail: h ? `${best.draft.claims.length} of ${best.claimsTotal} points kept` : HANDOFF_FAILED,
  });
  return h;
}
