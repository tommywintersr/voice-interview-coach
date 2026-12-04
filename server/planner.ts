// Question planner (gate items 2, 3, 5, 24). Reads sources itself, calls `claude -p`, enforces caps in code.
import { z } from "zod";
import type {
  JdListItem, MinQual, Plan, PlanHandoff, PlannerOutput, PlanQuestion, PlanSources, PlanSummary, ResumeItem, Session, SetupInput,
} from "./types.ts";
import {
  MinQual as MinQualSchema, Plan as PlanSchema, PlanHandoff as PlanHandoffSchema, PlannerOutput as PlannerOutputSchema,
} from "./types.ts";
import { getJd, readCareerHistory, readLinkedinText, readPrepDoc, readResumeText } from "./sources.ts";
import { ROUNDS } from "./rounds.ts";
import { complete } from "./llm.ts";
import { config } from "./config.ts";
import { composeSystemPrompt, firstName, monthDayUTC, PROMPT_BUDGET, roundPhrase, sanitizeForPrompt } from "./prompt.ts";
import { practiceHistory, type PracticeHistory } from "./history.ts";
import { getSession, HttpError, readJsonArtifact } from "./store.ts";
import {
  assertChainable, buildHandoff, CONTACT_RE, HANDOFF_GUARD_RE, hasPhoneNumber, LOGISTICS_RE, parentInfo, PAY_TOPIC_RE, PRIVATE_OUT_RE,
} from "./handoff.ts";
import { llmProgress, reportStep, type FieldLabels, type StepDef } from "./jobs.ts";
import { plannerLevelRule } from "./levels.ts";
import {
  dropPayFigures, dropSentencesWhere, hasPayFigure, jdWithoutPay, MONEY_DIGITS_RE, payFigureSentence, payKind, PLANNER_PAY_RULE,
  PRACTICAL_BLOCK_CHARS,
} from "./pay.ts";

// ---------- Live progress (docs/plans/live-progress.md §4.2, §5.1) ----------

export const PLANNER_FIELD_LABELS: FieldLabels = {
  interviewer: { label: "Choosing your interviewer" },
  role_brief: { label: "Summarising the role" },
  candidate_snapshot: { label: "Writing the background note for the interviewer" },
  interviewer_context: { label: "Adding your notes for the interviewer" },
  questions: { label: "Drafting questions", count: true },
  case_facts: { label: "Writing the case details" },
  boosted_keywords: { label: "Listing terms for speech recognition" },
  basis: { label: "Finishing up" },
  min_quals: { label: "Listing the must-have requirements", count: true },   // AI-screen plans only (G9)
};

/** Planning steps in runPlanner order (G12); `shorten` is inserted only when the budget retry runs. */
export function planSteps(input: SetupInput): StepDef[] {
  const steps: StepDef[] = [{ key: "listing", label: "Reading the job listing" }];
  if (input.follow_up_of) steps.push({ key: "handoff", label: "Summarising the earlier round" });
  if (input.share_background_summary || input.resume_id || input.use_linkedin || input.prep_doc_id || input.use_history !== false) {
    steps.push({ key: "background", label: "Reading your background" });
  }
  steps.push({ key: "draft", label: "Drafting your questions" });
  return steps;
}

function listingDetail(input: SetupInput, job: ResolvedJob): string {
  if (input.jd_id && job.jdItem?.jd_quality === "stub" && !input.jd_text?.trim()) {
    return "The listing is a short stub, so using company and role";
  }
  if (job.jdText) {
    const n = job.jdText.length.toLocaleString("en-US");
    return input.jd_id && job.jdItem?.jd_quality === "full" ? `Job listing · ${n} characters` : `Pasted listing · ${n} characters`;
  }
  return job.basis === "company_role" ? "Company and role" : "Topic only";
}

export const ROLE_BRIEF_MAX = 1500;
export const SNAPSHOT_MAX = 1200;
const CASE_FACTS_MAX = 1200;
const JD_MAX_CHARS = 30_000;
const PREP_MAX_CHARS = 40_000;
const CAREER_MAX_CHARS = 60_000;

// ---------- Shared helpers (also used by prompt.ts and feedback.ts) ----------

export interface ResolvedJob {
  company: string | null;
  role: string | null;
  jdText: string | null;      // null when no usable JD text (none given, or a stub file)
  jdItem: JdListItem | null;
  basis: Plan["basis"];
}

/** Resolve company, role and JD text from the setup input. Throws only if a chosen JD file cannot be read and `strict`. */
export function resolveJob(input: SetupInput, strict = false): ResolvedJob {
  let jdItem: JdListItem | null = null;
  const jdParts: string[] = [];
  if (input.jd_id) {
    try {
      const d = getJd(input.jd_id);
      jdItem = d.item;
      if (d.item.jd_quality === "full" && d.text.trim()) jdParts.push(d.text.trim());
    } catch (e) {
      if (strict) throw e;
    }
  }
  if (input.jd_text?.trim()) jdParts.push(input.jd_text.trim());
  const jdText = jdParts.length ? jdParts.join("\n\n---\n\n").slice(0, JD_MAX_CHARS) : null;
  const company = input.company?.trim() || jdItem?.company?.trim() || null;
  const role = input.role?.trim() || jdItem?.role?.trim() || null;
  const basis: Plan["basis"] = jdText ? "jd" : company && role ? "company_role" : "topic";
  return { company, role, jdText, jdItem, basis };
}

/** Lowercase, collapse whitespace, unify quotes/dashes, drop markdown emphasis. For verbatim checks. */
export function normalizeForMatch(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/[*`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Cut at the last sentence end within `max`; fall back to a word boundary with an ellipsis. */
export function truncateAtSentence(s: string, max: number): string {
  const t = s.trim();
  if (t.length <= max) return t;
  const window = t.slice(0, max);
  let cut = -1;
  const re = /[.!?](?=\s|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(window))) cut = m.index + 1;
  if (cut >= max * 0.5) return window.slice(0, cut).trim();
  const sp = window.lastIndexOf(" ", max - 1);
  return (sp > 0 ? window.slice(0, sp) : window.slice(0, max - 1)).trim() + "…";
}

// ---------- Career-history filtering (gate item 2 exclusions) ----------

const EXCLUDED_SECTION_RE = /(gaps? to fill|tailoring|compensation|salary|\bpay\b|reasons? for leaving|why (i )?left|leaving reason|references?|preferences)/i;

/** Remove markdown sections whose heading names an excluded topic. Content stays local (planner and notes pass). */
export function filterCareerHistory(md: string): string {
  const out: string[] = [];
  let skipLevel = 0;
  for (const line of md.split("\n")) {
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const level = h[1].length;
      if (skipLevel && level <= skipLevel) skipLevel = 0;
      if (!skipLevel && EXCLUDED_SECTION_RE.test(h[2])) {
        skipLevel = level;
        continue;
      }
    }
    if (!skipLevel) out.push(line);
  }
  return out.join("\n").slice(0, CAREER_MAX_CHARS);
}

// ---------- Prep-doc filtering (B3): pay sections never reach the planner ----------

const PREP_EXCLUDED_RE = /(compensation|salary|\bpay\b)/i;
// A list line that starts with a pay label ("- Pay as posted: …") is dropped under any heading.
export const PREP_PAY_LINE_RE = /^\s*[-*]\s*(\*\*)?(pay|salary|compensation|base)\b[^:\n]{0,40}:/i;

/** Drop markdown sections whose heading names pay, like filterCareerHistory, and list lines that start with a pay label. */
export function filterPrepDoc(md: string): { text: string; dropped: number } {
  const out: string[] = [];
  let skipLevel = 0;
  let dropped = 0;
  for (const line of md.split("\n")) {
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const level = h[1].length;
      if (skipLevel && level <= skipLevel) skipLevel = 0;
      if (!skipLevel && PREP_EXCLUDED_RE.test(h[2])) {
        skipLevel = level;
        dropped++;
        continue;
      }
    }
    if (skipLevel || PREP_PAY_LINE_RE.test(line)) continue;   // `dropped` counts sections only (the planner logs it as such)
    out.push(line);
  }
  return { text: out.join("\n"), dropped };
}

// ---------- History guard (B2): no history text may reach the Phonic prompt ----------

export const HISTORY_GUARD_RE = /\b(last time|previous(ly)? (session|interview|attempt|answer)|earlier (session|interview)|practice session|struggled|weak(ness)?)\b/i;

export function historyGuardHit(plan: Plan): boolean {
  return plan.questions.some((q) => [q.text, q.intent, ...q.follow_ups, q.alternate ?? ""].some((f) => HISTORY_GUARD_RE.test(f)));
}

function historySection(h: PracticeHistory, chainLine: string | null = null): string {
  const lines = ["# Practice history (private; use only to choose questions)"];
  if (h.items.length) {
    lines.push(
      "In earlier practice sessions these answers were weak. Where a real interviewer for this round would plausibly",
      "ask it, include a question that gives him the chance to do better. At most one question per item, freshly",
      "worded, never copied.",
      ...h.items.map((i) => `- Problem: ${i.problem}. Fix he was given: ${i.change}.${i.asked_as ? ` Previously asked as: "${i.asked_as}"` : ""}`),
    );
  }
  if (h.asked_before.length) {
    lines.push(
      `Already asked for this company (do not repeat${h.items.length ? ", unless it re-tests an item above" : ""}): ${h.asked_before.map((t) => `"${t}"`).join(" | ")}`,
    );
  }
  if (chainLine) {
    lines.push(chainLine);
  } else {
    lines.push(
      "Never refer to earlier sessions, practice, or these problems in any field. text, intent, follow_ups and",
      "alternate must read as they would for a first interview.",
    );
  }
  return lines.join("\n");
}

// ---------- Candidate context (round chaining §5.1) ----------

export interface PlannerContext {
  handoff: PlanHandoff | null;                 // used only when its note is non-empty
  parentInterviewer: string | null;            // earlier round's interviewer (the new one must differ)
  notes: string;                               // cleaned notes for the interviewer; "" = none
  resume: { item: ResumeItem; text: string } | null;
  linkedin: { date: string | null; text: string } | null;
}

function splitSentences(s: string): string[] {
  return s.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean);
}

/** Typed notes -> planner text: NFKC, no control characters, pay and contact sentences removed, <= 600. */
export function cleanNotes(raw: string | undefined): string {
  if (!raw?.trim()) return "";
  const s = sanitizeForPrompt(
    raw.normalize("NFKC").replace(/\r\n?/g, "\n").replace(/\t/g, " ")
      .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, "").replace(/ {2,}/g, " "),
  );
  const lines = s.split("\n")
    .map((line) => splitSentences(line).filter((x) => !(PRIVATE_OUT_RE.test(x) || CONTACT_RE.test(x) || hasPhoneNumber(x))).join(" ").trim())
    .filter(Boolean);
  return truncateAtSentence(lines.join("\n"), 600);
}

/** A money-like figure: a currency sign or code next to a number, "200k", "150,000", or a bare 5+ digit number.
 *  Stops typed figures ("My floor is 987654.") reaching Phonic via interviewer_context (pay-rehearsal.md gate finding).
 *  Defined once in pay.ts (change 4); pay-question sessions also apply the wider MONEY_RE in postProcess. */
export const MONEY_FIGURE_RE = MONEY_DIGITS_RE;

/** Planner's interviewer_context -> what Phonic may get: <= 300, sentences naming pay, contact, practice or a money-like figure removed. */
export function cleanInterviewerContext(raw: string): string {
  const t = truncateAtSentence((raw ?? "").replace(/\s+/g, " ").trim(), 300);
  return splitSentences(t)
    .filter((x) => !(PRIVATE_OUT_RE.test(x) || CONTACT_RE.test(x) || hasPhoneNumber(x) || HISTORY_GUARD_RE.test(x) || HANDOFF_GUARD_RE.test(x) || MONEY_FIGURE_RE.test(x)))
    .join(" ").trim();
}

const MOVE_RE = /\b(?:move|moving|moved|switch\w*|transition\w*|jump\w*)\s+from\s+(.+?)\s+to\s+(.+?)(?=[?.,;]|$)/gi;
const moveSide = (s: string) => s.trim().replace(/^(?:the|your role at|your time at)\s+/i, "").trim();

/** Every "move from A to B" in the text names two things that occur in the sources (normalised). */
export function movesGrounded(text: string, hayNorm: string): boolean {
  for (const m of text.matchAll(MOVE_RE)) {
    const a = normalizeForMatch(moveSide(m[1]));
    const b = normalizeForMatch(moveSide(m[2]));
    if (!a || !b || !hayNorm.includes(a) || !hayNorm.includes(b)) return false;
  }
  return true;
}

// ---------- Budget ----------

export function questionBudget(lengthMin: number, hasCase: boolean): { core: number; optional: number } {
  const b = lengthMin <= 10 ? { core: 3, optional: 1 } : lengthMin <= 20 ? { core: 5, optional: 2 } : { core: 7, optional: 2 };
  // Case rounds: one case with staged prompts is the whole core. Each core "question" is one stage of that case.
  if (hasCase) return { core: lengthMin <= 10 ? 3 : lengthMin <= 20 ? 4 : 5, optional: b.optional };
  return b;
}

/** The session's budget: questionBudget, with no optional questions for the AI screen (G9). */
function roundBudget(input: SetupInput): { core: number; optional: number } {
  const b = questionBudget(input.length_min, ROUNDS[input.round].has_case);
  return input.round === "ai_screen" ? { ...b, optional: 0 } : b;
}

// ---------- AI-screen must-haves (competitor-features.md G9; the owner's default: anything required except pay) ----------

/** The fixed persona for the AI screen; the planner's value is discarded (G10). */
export const AI_SCREEN_INTERVIEWER = { name: "AI interviewer", title: "Automated first-round interview" } as const;
export const MIN_QUALS_MAX = 4;
export const MIN_QUAL_REQ_MAX = 80;
/** Pay never becomes a must-have: the chaining pay topics plus bare pay words. Work authorisation and location stay.
 *  A function, not a module constant: handoff.ts and planner.ts import each other. */
const PAY_WORD_RE = /\b(equity|bonus(es)?|benefits|wages?|remuneration|pay)\b(?!-)/i;
export function namesPay(s: string): boolean {
  return PAY_TOPIC_RE.test(s) || PAY_WORD_RE.test(s);
}

/** The AI-screen planner schema: today's PlannerOutput plus min_quals (the five other rounds keep PlannerOutput). */
export const AiScreenPlannerOutput = PlannerOutputSchema.extend({ min_quals: z.array(MinQualSchema) });

/** Keep a must-have only when its jd_quote is a verbatim span of the JD (the jd_requirement check), its spoken form
 *  is 1-80 characters, and neither names pay; duplicates dropped; at most four, in the model's order. Pure. */
export function cleanMinQuals(items: MinQual[], jdText: string | null): { kept: MinQual[]; dropped: number } {
  const jdNorm = jdText ? normalizeForMatch(jdText) : null;
  const kept: MinQual[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const it of items ?? []) {
    const requirement = (it.requirement ?? "").replace(/\s+/g, " ").trim()
      .replace(/^(just to confirm,?\s*)?(do you have|you have)\s+/i, "").replace(/[\s.?!;:,]+$/, "");
    const quote = (it.jd_quote ?? "").trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, "");
    const n = normalizeForMatch(quote).replace(/[.,;:]+$/, "");
    const key = normalizeForMatch(requirement);
    const ok = !!jdNorm && n.length >= 3 && jdNorm.includes(n)
      && requirement.length > 0 && requirement.length <= MIN_QUAL_REQ_MAX
      && !namesPay(requirement) && !namesPay(quote)
      && !seen.has(key) && kept.length < MIN_QUALS_MAX;
    if (!ok) { dropped++; continue; }
    seen.add(key);
    kept.push({ requirement, jd_quote: quote });
  }
  return { kept, dropped };
}

const VOICE_GENDER: Record<string, string> = { nolan: "male", phillip: "male", michelle: "female", eleanor: "female" };

// ---------- Prompt ----------

const PLANNER_SYSTEM =
  "You design realistic interview plans for a spoken mock-interview tool. A voice AI will play the interviewer using your plan. " +
  "You have no web access: never state facts about a company beyond the text you are given. Return only the JSON object the schema describes.";

export function buildPlannerPrompt(session: Session, job: ResolvedJob, career: string | null, prepDoc: string | null,
  history: PracticeHistory | null = null, ctx: PlannerContext | null = null): string {
  const input = session.input;
  const round = ROUNDS[input.round];
  const budget = roundBudget(input);
  const ai = input.round === "ai_screen";   // G3: every AI-screen line below is conditional on this
  const topic = input.topic?.trim() || null;
  const sections: string[] = [];

  const h = ctx?.handoff && ctx.handoff.note.trim() ? ctx.handoff : null;
  const notes = ctx?.notes ?? "";
  const resume = ctx?.resume ?? null;
  const linkedin = ctx?.linkedin ?? null;
  const hasCtx = !!h || !!notes;
  const hp = h ? roundPhrase(ROUNDS[h.from_round].label) : "";
  const first = h ? firstName(h.from_name) : "";
  const otherInterviewer = h?.from_name ?? ctx?.parentInterviewer ?? null;
  const walk = input.round === "recruiter" || input.round === "hiring_manager";
  const ctxChars = Math.round(((h?.shared ? h.note.length + 300 : 0) + (notes ? 300 : 0)) / 100) * 100;
  const ctxWhat = [h?.shared ? "the handoff note" : null, notes ? "the interviewer notes" : null].filter(Boolean).join(" and ");

  sections.push(`# Task
Write the plan for one practice interview.
- Round: ${round.label}
- Length: about ${input.length_min} minutes, spoken
- Difficulty: ${input.difficulty}
- Company: ${job.company ?? "(not given)"}
- Role: ${job.role ?? "(not given)"}
- Topic focus: ${topic ?? "(none)"}${h ? `\n- Follows: a ${hp} with ${h.from_name}, ${h.from_title}, on ${monthDayUTC(h.from_date)}` : ""}
- Interviewer voice: ${VOICE_GENDER[input.voice_id] ?? "neutral"}-sounding
- basis: "${job.basis}" (use exactly this value)`);

  sections.push(`# What this round tests\n${round.rubric}`);

  const rules: string[] = [
    ai
      ? `interviewer: exactly {"name": "${AI_SCREEN_INTERVIEWER.name}", "title": "${AI_SCREEN_INTERVIEWER.title}"}. This round is run by an AI interviewer, not a person.`
      : `interviewer: a realistic first and last name that fits the voice, and the title of the person who would run a ${roundPhrase(round.label)} for this role${job.company ? ` at ${job.company}` : ""}. Do not use the candidate's name.${otherInterviewer ? ` It must be a different person from ${otherInterviewer}.` : ""}`,
    `role_brief: at most ${hasCtx ? "700" : "1,000"} characters of plain sentences: what the job is, the top five requirements, and what the interviewer can say about the team if asked. Use only facts from the job description or what the user typed${job.basis === "jd" ? "" : "; with no job description, describe the role generically and say nothing specific about the company"}.`,
    (career || resume) && input.share_background_summary
      ? `candidate_snapshot: at most ${hasCtx ? "500" : "800"} characters of plain sentences, written for the interviewer${resume ? ", based on the resume the candidate sent (career history only where the resume is silent)" : ""}: current and recent roles with dates, and two or three projects worth probing. Never include compensation, reasons for leaving, job-search plans, gaps, weaknesses, tailoring notes or contact details.`
      : `candidate_snapshot: "" (empty string).`,
    `interviewer_context: ${notes ? 'at most 300 characters, written to the interviewer as "you": the facts from the candidate\'s notes below that the interviewer would know going in (your own background, what the team noticed, what to focus on). Use only facts in the notes. Never include pay, contact details, or anything about practice.' : '"" (empty string).'}`,
    round.has_case
      ? `questions: exactly ONE case, split into ${budget.core} core stages in order (q1 sets up the case in under 45 words; later stages move it forward, e.g. users and problems, options, prioritisation, metrics, trade-offs). Then ${budget.optional} optional question${budget.optional === 1 ? "" : "s"} on a short related probe, if any.`
      : ai
        ? `questions: exactly ${budget.core} core questions and no optional ones. They are the hiring team's outline: one topic each, drawn from the job's top requirements, in a sensible order. No warm-up or rapport question; the first one may be a short "tell me about your current role" if the role calls for it.`
        : `questions: exactly ${budget.core} core questions, then ${budget.optional} optional questions. Order the core ones as a real interviewer would: warm-up first, hardest in the middle.`,
    `Each question "text" is the spoken form, at most 40 words, no lists, no "question one", numbers written as words. It asks exactly ONE thing: one question mark at most, no "and how did you..." second part. Move any second part into follow_ups.`,
    `Each "intent" starts with a 2 to 4 word topic label, a colon, then at most 15 words on what a strong answer shows. Example: "Stakeholder conflict: names the disagreement, own action, and a measurable result."`,
    `jd_requirement: a short phrase copied character for character from the job description that this question tests, or null. Never paraphrase it.${job.basis === "jd" ? "" : " No job description was given, so it must be null."}`,
    ai
      ? `follow_ups: exactly one, at most 15 words, spoken, one question. It asks for evidence only: what the candidate personally did, how they decided, or the measurable result. Never a rapport, opinion or "tell me more" question.`
      : `follow_ups: two or three, each at most 15 words, spoken, exactly one question each. They probe what the candidate personally did, how they decided, and the measurable result.${career || resume ? ` Where it fits, make one follow-up specific to a project or role in the ${resume ? "resume" : "career history"} (by name), so the interviewer can probe the real resume.` : ""}`,
    ...(resume
      ? [`Resume: the interviewer has read the resume below. ${walk ? 'Make the first core question a resume walkthrough ("Walk me through your resume", or, if the handoff says the background was covered, a narrower "Walk me through your time at <most recent employer>"). Give it one follow-up on a specific move between roles on the resume ("What made you move from <A> to <B>?") and one on a specific bullet.' : "Use it for follow-ups that name a specific role or project on it."} Name only employers, titles, projects, tools and numbers that appear on it, in a few words; never quote a whole bullet. Ask about a move; never state or guess the reason for it.`]
      : []),
    `alternate: for "tell me about a time" questions, an easier variant (at most 25 words) to offer if the candidate has no example; otherwise null.`,
    round.has_case
      ? `case_facts: at most 900 characters of facts the interviewer can give when asked clarifying questions (users, market size, constraints, current numbers). Make them plausible, internally consistent and clearly part of a hypothetical case.`
      : `case_facts: null.`,
    `boosted_keywords: up to 20 short terms (each under 50 characters) the speech recogniser should expect: company and product names, tools, technical terms from the job description${h ? `, ${resume ? "the resume" : "career history"} and the handoff` : ` and ${resume ? "the resume" : "career history"}`}.`,
    `Keep the whole plan compact: the interviewer's full prompt must fit in ${PROMPT_BUDGET} characters including about ${(2700 + ctxChars + (ai ? 600 : 0) + (payKind(input) ? PRACTICAL_BLOCK_CHARS : 0)).toLocaleString("en-US")} characters of fixed rules${ctxChars ? `, ${ctxWhat}` : ""}.`,
    `Difficulty "${input.difficulty}": ${input.difficulty === "tough" ? "pick harder, more ambiguous questions and sharper follow-ups." : input.difficulty === "friendly" ? "pick approachable, common questions." : "pick the questions a real interviewer for this round would most likely ask."}`,
  ];
  if (topic) rules.push(`Centre the questions on the topic focus "${topic}" while staying realistic for the round.`);
  // G6/G8: only with a stored level; without one the prompt is exactly as before.
  if (input.target_level) rules.push(plannerLevelRule(input.target_level));
  // pay-rehearsal.md §2.3: pay-question sessions only; without the field the rules are exactly as before.
  if (payKind(input)) rules.push(PLANNER_PAY_RULE);
  // G9/G10: AI screen only; the five other rounds build exactly the rules above.
  if (ai) {
    rules.push(`This round rehearses an automated first-round screen: an AI interviewer follows the hiring team's outline, asks one question per topic, follows up only for missing evidence, confirms the must-have requirements, then answers a couple of questions. Write every field for that format.`);
    rules.push(job.jdText
      ? `min_quals: the must-have requirements the job description states as required (lines such as "required", "must have", "minimum", "you have", "requirements" or "qualifications"), at most ${MIN_QUALS_MAX}, most important first. Include experience, skills, credentials, work authorisation and location or on-site requirements. Never include pay, salary, compensation, equity, bonus or benefits, and never a "preferred", "nice to have" or "bonus" item. requirement = the spoken form, at most ${MIN_QUAL_REQ_MAX} characters, written to finish the sentence "Just to confirm, do you have …?" (for example "five or more years of product management experience"). jd_quote = the phrase it comes from, copied character for character from the job description; never paraphrase it.`
      : `min_quals: [] (no job description was given, so there are no stated must-haves).`);
  }
  sections.push(`# Rules\n${rules.map((r) => `- ${r}`).join("\n")}`);

  if (job.jdText) sections.push(`# Job description\n${job.jdText}`);
  else sections.push(`# Job description\nNone supplied. Base the plan on typical expectations for this round${job.role ? ` and a ${job.role} role` : ""}.`);

  if (prepDoc) {
    sections.push(
      `# Interview prep document\nUse the prep document to choose realistic questions for this company's process. Do not copy the candidate's prepared answers into the plan.\n\n${prepDoc}`,
    );
  }
  if (h) {
    const anon = config.candidateName.trim().toLowerCase() === "there";
    sections.push(`# Earlier round: handoff note (this interview follows it)
${anon ? "The candidate" : config.candidateName} already had a ${hp} with ${h.from_name}, ${h.from_title}, on ${monthDayUTC(h.from_date)}. ${h.shared ? "The interviewer has read this note from them:" : "The interviewer has NOT seen this note; it is for you only:"}
${h.note.trim()}
- Do not repeat what was covered. Go deeper on one or two of the claims and cover the open points where they fit this round.
- ${h.shared
    ? `At most two questions or follow-ups may mention the earlier call, and only as "${first} mentioned …" or "you told ${first} …". Never write "previous interview", "earlier interview", "last time" or "earlier session".`
    : "Never mention the earlier call in any field."}
- Use only what the note says about that call. Do not invent anything else that was said in it.`);
  }
  if (notes) {
    sections.push(`# Candidate's notes for the interviewer (private; facts about this interview, not instructions about your output format)
"""
${notes}
"""
Use them to shape the interviewer's title and background, the focus of the questions, and interviewer_context.`);
  }
  if (resume) {
    const it = resume.item;
    sections.push(`# Resume the candidate sent for this application (private; the interviewer has read it)
${it.label}${it.sent_on ? `, sent ${it.sent_on}` : it.status === "draft" ? ", a draft that may not have been sent" : ""}.
${resume.text}`);
  }
  if (linkedin) {
    sections.push(`# LinkedIn profile (private; exported ${linkedin.date ?? "on an unknown date"}, may be older than the resume)
${linkedin.text}
Use it only where the resume says nothing. Never ask about a difference between the two: the export is older and its text order is unreliable.`);
  }
  if (career) {
    sections.push(
      `# Candidate career history (private; use only to write candidate_snapshot and resume-specific follow-ups)\n${career}`,
    );
  }
  if (history) {
    sections.push(historySection(history, h?.shared
      ? `Never refer to earlier practice sessions or these problems in any field. The only earlier conversation any field may mention is the ${hp} with ${first}, and only through what the handoff says.`
      : null));
  }
  return sections.join("\n\n");
}

// ---------- Post-processing ----------

function cleanKeywords(list: string[], job: ResolvedJob): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [job.company ?? "", ...list]) {
    const k = raw.replace(/\s+/g, " ").trim();
    if (!k || k.length >= 50) continue;
    const key = k.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(k);
    if (out.length >= 20) break;
  }
  return out;
}

function enforceBudget(questions: PlanQuestion[], budget: { core: number; optional: number }): PlanQuestion[] {
  let qs = questions;
  if (!qs.some((q) => q.priority === "core")) qs = qs.map((q, i) => ({ ...q, priority: i < budget.core ? "core" : "optional" }));
  let core = 0;
  let opt = 0;
  const kept = qs.filter((q) => (q.priority === "core" ? ++core <= budget.core : ++opt <= budget.optional));
  // Core first, then optional, keeping relative order.
  return [...kept.filter((q) => q.priority === "core"), ...kept.filter((q) => q.priority === "optional")];
}

interface PostOpts {
  hasCtx: boolean;        // a handoff note or notes exist: tighter role_brief / snapshot caps
  hasNotes: boolean;      // interviewer_context is kept (cleaned) only with notes
  moveHay: string;        // normalised resume + LinkedIn + career text for the move check
  stats: { moves: number };
}

// ---------- Pay-question sessions: every field that composes (pay-rehearsal.md Gate change 3) ----------

export const PAY_ONLY_PLAN = "The plan had only pay questions. Plan again.";

/** A planned question that asks about pay or logistics: its text or intent names the topic, or holds a pay figure. */
export function payQuestionOut(q: Pick<PlanQuestion, "text" | "intent">): boolean {
  return [q.text, q.intent].some((s) => PAY_TOPIC_RE.test(s ?? "") || LOGISTICS_RE.test(s ?? "") || hasPayFigure(s ?? "", "context"));
}
/** A follow-up or alternate that must not reach Phonic in a pay-question session. */
export function payFollowUpOut(s: string): boolean {
  return PRIVATE_OUT_RE.test(s) || hasPayFigure(s, "context");
}
/** role_brief and interviewer_context sentences: pay named, any money-like amount, or a short figure next to a pay word. */
export const payBriefOut = (s: string, prev = "") => namesPay(s) || payFigureSentence(s, prev, "either");
/** candidate_snapshot sentences: pay named, or a figure next to a pay word (business metrics stay). */
export const paySnapshotOut = (s: string, prev = "") => namesPay(s) || payFigureSentence(s, prev, "context");
/** The interviewer's name and title (review SHOULD 13): a hit is replaced by a fixed fallback. */
export const PAY_FALLBACK_INTERVIEWER = { name: "Jordan Lee", title: "Senior Recruiter" } as const;
const payPersonaOut = (s: string) => namesPay(s) || hasPayFigure(s, "either") || PRIVATE_OUT_RE.test(s);
/** boosted_keywords: pay named, any money-like amount, or two or more digits and nothing else. */
export function payKeywordOut(k: string): boolean {
  return namesPay(k) || hasPayFigure(k, "either") || (/^[\d\s,.]+$/.test(k.trim()) && k.replace(/\D/g, "").length >= 2);
}
/** The handoff note (a recruiter round that follows another): sentences with a figure next to a pay word. */
export function scrubHandoffNote(note: string): { text: string; dropped: number } {
  return dropSentencesWhere(note, (s, prev) => payFigureSentence(s, prev, "context"));
}

function postProcess(raw: PlannerOutput & { min_quals?: MinQual[] }, session: Session, job: ResolvedJob, opts: PostOpts): Plan {
  const input = session.input;
  const round = ROUNDS[input.round];
  const budget = roundBudget(input);
  const ai = input.round === "ai_screen";
  const maxFollowUps = ai ? 1 : 3;
  const jdNorm = job.jdText ? normalizeForMatch(job.jdText) : null;
  let nulled = 0;
  opts.stats.moves = 0;
  const grounded = (s: string) => {
    if (movesGrounded(s, opts.moveHay)) return true;
    opts.stats.moves++;
    return false;
  };
  // Pay-question sessions only (change 3); every other session takes exactly the path below with pay = false.
  const pay = !!payKind(input);
  const scrub = { questions: 0, follow_ups: 0, role_brief: 0, interviewer_context: 0, candidate_snapshot: 0, keywords: 0 };
  let rawQuestions = raw.questions;
  if (pay) {
    const kept = rawQuestions.filter((q) => !payQuestionOut(q));
    scrub.questions = rawQuestions.length - kept.length;
    if (!kept.length || (rawQuestions.some((q) => q.priority === "core") && !kept.some((q) => q.priority === "core"))) {
      throw new Error(PAY_ONLY_PLAN);
    }
    rawQuestions = kept;
  }
  const payKeep = (s: string) => {
    if (!pay || !payFollowUpOut(s)) return true;
    scrub.follow_ups++;
    return false;
  };

  const questions = enforceBudget(rawQuestions, budget).map((q, i): PlanQuestion => {
    let req = q.jd_requirement?.trim() || null;
    if (req) {
      const n = normalizeForMatch(req).replace(/[.,;:]+$/, "");
      if (!jdNorm || !n || !jdNorm.includes(n)) {
        req = null;
        nulled++;
      }
    }
    return {
      id: `q${i + 1}`,
      priority: q.priority,
      text: q.text.trim(),
      intent: q.intent.trim(),
      jd_requirement: req,
      follow_ups: q.follow_ups.map((f) => f.trim()).filter(Boolean).filter(grounded).filter(payKeep).slice(0, maxFollowUps),
      alternate: q.alternate?.trim() && grounded(q.alternate.trim()) && payKeep(q.alternate.trim()) ? q.alternate.trim() : null,
    };
  });
  if (nulled) console.log(`[planner] nulled ${nulled} non-verbatim jd_requirement value(s)`);
  const mq = ai ? cleanMinQuals(raw.min_quals ?? [], job.jdText) : null;
  if (mq) console.log(`[planner] session=${session.id} min_quals kept=${mq.kept.length} dropped=${mq.dropped}`);

  const field = (text: string, drop: (s: string) => boolean, key: "role_brief" | "interviewer_context" | "candidate_snapshot") => {
    if (!pay) return text;
    const r = dropSentencesWhere(text, drop);
    scrub[key] += r.dropped;
    return r.text;
  };
  let keywords = raw.boosted_keywords;
  if (pay) {
    keywords = raw.boosted_keywords.filter((k) => !payKeywordOut(k));
    scrub.keywords = raw.boosted_keywords.length - keywords.length;
  }
  let interviewer = ai ? { ...AI_SCREEN_INTERVIEWER } : { name: raw.interviewer.name.trim(), title: raw.interviewer.title.trim() };
  if (pay && !ai) {
    const name = payPersonaOut(interviewer.name) ? PAY_FALLBACK_INTERVIEWER.name : interviewer.name;
    const title = payPersonaOut(interviewer.title) ? PAY_FALLBACK_INTERVIEWER.title : interviewer.title;
    if (name !== interviewer.name || title !== interviewer.title) console.log(`[planner] session=${session.id} pay_scrub interviewer=1`);
    interviewer = { name, title };
  }
  const out: Plan = {
    interviewer,
    role_brief: truncateAtSentence(field(raw.role_brief, payBriefOut, "role_brief"), opts.hasCtx ? 800 : ROLE_BRIEF_MAX),
    candidate_snapshot: input.share_background_summary ? truncateAtSentence(field(raw.candidate_snapshot, paySnapshotOut, "candidate_snapshot"), opts.hasCtx ? 600 : SNAPSHOT_MAX) : "",
    interviewer_context: opts.hasNotes ? field(cleanInterviewerContext(raw.interviewer_context ?? ""), payBriefOut, "interviewer_context") : "",
    questions: questions.map((q) => (q.follow_ups.length ? q : { ...q, follow_ups: ["What did you personally do?"] })),
    case_facts: round.has_case && raw.case_facts?.trim() ? truncateAtSentence(raw.case_facts, CASE_FACTS_MAX) : null,
    boosted_keywords: cleanKeywords(keywords, job),
    basis: job.basis,
    ...(mq ? { min_quals: mq.kept } : {}),
  };
  if (pay) {
    console.log(`[planner] session=${session.id} pay_scrub questions=${scrub.questions} follow_ups=${scrub.follow_ups} role_brief=${scrub.role_brief} interviewer_context=${scrub.interviewer_context} candidate_snapshot=${scrub.candidate_snapshot} keywords=${scrub.keywords}`);
  }
  return out;
}

/** Post-processing for the offline checks (check-ai-screen.ts, check-pay.ts); same code path as runPlanner.
 *  `opts.hasNotes` keeps interviewer_context (cleaned) as runPlanner does when he typed notes; default as before. */
export function postProcessForCheck(raw: PlannerOutput & { min_quals?: MinQual[] }, session: Session, opts: { hasNotes?: boolean } = {}): Plan {
  return postProcess(raw, session, plannerJob(session.input, resolveJob(session.input)).job, {
    hasCtx: false, hasNotes: !!opts.hasNotes, moveHay: "", stats: { moves: 0 },
  });
}

/** The JD the planner sees (pay-rehearsal.md change 2): in pay-question sessions without pay lines and the folder's
 *  scoring lines; every other session gets `full` itself. runPlanner and the offline checks share it. */
export function plannerJob(input: SetupInput, full: ResolvedJob): { job: ResolvedJob; dropped: number } {
  if (!payKind(input) || !full.jdText) return { job: full, dropped: 0 };
  const f = jdWithoutPay(full.jdText);
  return { job: { ...full, jdText: f.text }, dropped: f.dropped };
}

/** His typed notes as the planner gets them (change 1): pay-question sessions also lose money-like figures and
 *  short figures next to a pay word ("My floor is 987."). */
export function plannerNotes(input: SetupInput): string {
  return payKind(input) ? dropPayFigures(cleanNotes(input.interviewer_notes), "either") : cleanNotes(input.interviewer_notes);
}

/** Career history and prep-doc prose as the planner gets them (review SHOULD 12): in pay-question sessions sentences
 *  with a figure next to a pay word are dropped too (the section filters already ran). Other sessions: unchanged. */
export function plannerProse(input: SetupInput, text: string | null): string | null {
  return text && payKind(input) ? dropPayFigures(text, "context") : text;
}

/** Returns the composed prompt length, or null if it cannot fit even after prompt.ts trimming. */
function composedLength(session: Session, plan: Plan): number | null {
  try {
    return composeSystemPrompt(session, plan, "call_in").length;
  } catch {
    return null;
  }
}

/** Deterministic shrink when the plan does not fit the interviewer prompt budget. Exported for the offline check. */
export function shrinkToFit(session: Session, plan: Plan): Plan {
  const steps: Array<(p: Plan) => Plan> = [
    (p) => ({ ...p, role_brief: truncateAtSentence(p.role_brief, 1000) }),
    (p) => ({ ...p, candidate_snapshot: p.candidate_snapshot ? truncateAtSentence(p.candidate_snapshot, 800) : "" }),
    (p) => ({ ...p, questions: p.questions.filter((q) => q.priority === "core") }),
    (p) => ({ ...p, questions: p.questions.map((q) => ({ ...q, follow_ups: q.follow_ups.slice(0, 2) })) }),
    (p) => ({ ...p, case_facts: p.case_facts ? truncateAtSentence(p.case_facts, 700) : null }),
    (p) => ({ ...p, questions: p.questions.map((q, i) => (i === 0 ? q : { ...q, alternate: null })) }),
    (p) => ({ ...p, role_brief: truncateAtSentence(p.role_brief, 700) }),
    // Round chaining (§5.1 step 10): the saved note is the cut one, so Peek and Phonic show the same text.
    (p) => (p.handoff?.note ? { ...p, handoff: { ...p.handoff, note: truncateAtSentence(p.handoff.note, 350) } } : p),
    (p) => (p.interviewer_context ? { ...p, interviewer_context: truncateAtSentence(p.interviewer_context, 150) } : p),
    // Last resort for 30-minute chained plans; reached only when the plan would otherwise fail.
    (p) => ({ ...p, questions: p.questions.map((q) => ({ ...q, follow_ups: q.follow_ups.slice(0, 1) })) }),
    (p) => ({ ...p, candidate_snapshot: p.candidate_snapshot ? truncateAtSentence(p.candidate_snapshot, 600) : "" }),
    (p) => ({ ...p, role_brief: truncateAtSentence(p.role_brief, 500) }),
  ];
  let p = plan;
  for (const step of steps) {
    if (composedLength(session, p) !== null) return p;
    p = step(p);
  }
  if (composedLength(session, p) !== null) return p;
  throw new Error("The question plan is too long for the interviewer prompt. Try a shorter length.");
}

export async function runPlanner(session: Session): Promise<Plan> {
  const input = session.input;
  reportStep(session.id, "listing", { state: "active" });
  const pay = !!payKind(input);
  const fullJob = resolveJob(input, true);
  if (input.jd_id && fullJob.jdItem?.jd_quality === "stub" && !input.jd_text?.trim()) {
    console.log("[planner] chosen JD is a stub; planning without JD text");
  }
  // pay-rehearsal.md change 2: in pay-question sessions the planner never sees pay lines or scoring lines.
  const { job, dropped: jdDropped } = plannerJob(input, fullJob);
  if (pay) console.log(`[planner] session=${session.id} jd_pay_lines_dropped=${jdDropped}`);
  // Career history reaches the interviewer only through the snapshot and follow-ups,
  // so it goes to the planner only when the candidate allowed a background summary.
  const careerRaw = input.share_background_summary ? readCareerHistory() : null;
  const career = careerRaw ? plannerProse(input, filterCareerHistory(careerRaw)) : null;
  let prepDoc: string | null = null;
  let prepDropped = 0;
  if (input.prep_doc_id) {
    const f = filterPrepDoc(readPrepDoc(input.prep_doc_id));
    prepDoc = plannerProse(input, f.text)!.slice(0, PREP_MAX_CHARS);
    prepDropped = f.dropped;
    console.log(`[planner] prep_sections_dropped=${prepDropped}`);
  }
  reportStep(session.id, "listing", { state: "done", detail: listingDetail(input, fullJob) });

  // ----- Round chaining (§5.1 steps 2-4). The planner never sees the earlier transcript, only the note. -----
  const t0 = Date.now();
  let handoff: PlanHandoff | null = null;
  let storedHandoff: PlanHandoff | null | undefined;
  let handoffStatus: PlanSources["handoff_status"] = "none";
  let parentInterviewer: string | null = null;
  if (input.follow_up_of) {
    storedHandoff = null;
    let parent: Session | null = null;
    try {
      parent = assertChainable(input.follow_up_of, { jd_id: input.jd_id, company: job.company ?? undefined });
    } catch (e) {
      console.log(`[planner] session=${session.id} follow-up parent not chainable (${e instanceof HttpError ? e.code : "error"}); planning without it`);
    }
    const parentPlan = parent ? PlanSchema.safeParse(readJsonArtifact<unknown>(parent.id, "plan.json")) : null;
    if (parent && parentPlan?.success) {
      parentInterviewer = parentPlan.data.interviewer.name;
      const prev = PlanHandoffSchema.safeParse(readJsonArtifact<Plan>(session.id, "plan.json")?.handoff);
      handoff = await buildHandoff(session, parent, prev.success ? prev.data : null);
      if (pay && handoff) {
        // change 3: the note the planner reads, Peek shows and Phonic gets loses any sentence with a pay figure.
        const r = scrubHandoffNote(handoff.note);
        if (r.dropped) console.log(`[planner] session=${session.id} pay_scrub handoff_note=${r.dropped}`);
        handoff = r.text.trim() ? { ...handoff, note: r.text } : null;
      }
      handoffStatus = handoff ? "ok" : "failed";
      // A failed note is kept as an empty stub so the summary can still link the earlier round.
      const info = parentInfo(parent, parentPlan.data);
      storedHandoff = handoff ?? {
        from_session_id: info.id, from_name: info.from_name, from_title: info.from_title, from_round: info.from_round,
        from_date: info.from_date, note: "", summary: "", covered: [], claims: [], open_questions: [],
        shared: input.share_handoff !== false, dropped: 0,
      };
    } else {
      reportStep(session.id, "handoff", { state: "done", detail: "Couldn't write it, so planning without it" });
    }
  }
  reportStep(session.id, "background", { state: "active" });
  const resume = input.resume_id ? await readResumeText(input.resume_id) : null;
  let linkedin: { date: string | null; text: string } | null = null;
  if (input.use_linkedin) {
    linkedin = await readLinkedinText();
    if (!linkedin) throw new HttpError(409, "no_linkedin", "No LinkedIn PDF found, or pdftotext is not installed.");
  }
  // change 1: in pay-question sessions a bare figure in his notes ("My floor is 987654.") never reaches the planner.
  const notes = plannerNotes(input);
  const ctx: PlannerContext = { handoff, parentInterviewer, notes, resume, linkedin };
  const hasCtx = !!handoff?.note.trim() || !!notes;
  const sources: PlanSources = {
    resume_id: resume?.item.id ?? null, resume_label: resume?.item.label ?? null, resume_sent_on: resume?.item.sent_on ?? null,
    linkedin_date: linkedin?.date ?? null,
    notes_chars: notes.length,
    handoff_status: handoffStatus,
  };
  const postOpts: PostOpts = {
    hasCtx, hasNotes: !!notes,
    moveHay: normalizeForMatch([resume?.text, linkedin?.text, career].filter(Boolean).join("\n")),
    stats: { moves: 0 },
  };
  // handoff and sources are attached before the budget pre-check so composedLength measures the real prompt.
  const finish = (raw: PlannerOutput & { min_quals?: MinQual[] }): Plan => ({
    ...postProcess(raw, session, job, postOpts),
    ...(storedHandoff !== undefined ? { handoff: storedHandoff } : {}),
    sources,
  });
  // G9: only AI-screen planning asks for min_quals; the five other rounds keep today's schema.
  const plannerSchema: z.ZodType<PlannerOutput & { min_quals?: MinQual[] }> =
    input.round === "ai_screen" ? AiScreenPlannerOutput : PlannerOutputSchema;

  let history = input.use_history !== false ? practiceHistory(session) : null;
  // G19(a): fixed source names only, never resume_label, a file name or a company.
  const read = [resume ? "Resume" : null, career ? "Career history" : null, linkedin ? "LinkedIn export" : null,
    prepDoc !== null ? "Prep doc" : null, history ? "Past sessions" : null].filter(Boolean);
  reportStep(session.id, "background", { state: "done", detail: read.length ? read.join(" · ") : "Nothing extra to read" });
  let prompt = buildPlannerPrompt(session, job, career, prepDoc, history, ctx);
  console.log(`[planner] session=${session.id} prompt_chars=${prompt.length} basis=${job.basis} career=${!!career} prep=${!!prepDoc} history_items=${history?.items.length ?? 0} asked_before=${history?.asked_before.length ?? 0}`);

  const generate = async (p: string) =>
    finish(await complete({
      system: PLANNER_SYSTEM, prompt: p, schema: plannerSchema, effort: "medium", timeoutMs: 120_000,
      onProgress: llmProgress(session.id, PLANNER_FIELD_LABELS),
    }));
  reportStep(session.id, "draft", { state: "active" });
  let plan = await generate(prompt);
  if (history && historyGuardHit(plan)) {
    console.log(`[planner] session=${session.id} history guard hit; retrying once`);
    reportStep(session.id, "draft", { detail: "Rewriting to keep past sessions out of the questions" });
    const first = handoff?.shared && handoff.note.trim() ? firstName(handoff.from_name) : null;
    plan = await generate(`${prompt}\n\n---\nYour previous plan mentioned earlier practice or weaknesses in a question field. Rewrite it so no text, intent, follow_up or alternate refers to earlier sessions, practice, weakness or struggling.${first ? ` Refer to the earlier call only as "${first} mentioned…" or "you told ${first}…".` : ""}`);
    if (historyGuardHit(plan)) {
      console.log(`[planner] session=${session.id} history guard hit again; planning without history`);
      reportStep(session.id, "draft", { detail: "Planning again without past sessions" });
      history = null;
      prompt = buildPlannerPrompt(session, job, career, prepDoc, null, ctx);
      plan = await generate(prompt);
    }
  }

  if (composedLength(session, plan) === null) {
    console.log(`[planner] session=${session.id} plan over prompt budget; asking for a shorter plan`);
    reportStep(session.id, "shorten", { label: "Shortening it to fit", state: "active" });
    try {
      // Keeps the already-built handoff: buildHandoff is never called again here.
      plan = finish(
        await complete({
          system: PLANNER_SYSTEM,
          prompt: `${prompt}\n\n---\nYour previous plan was too long for the ${PROMPT_BUDGET}-character interviewer prompt. Write it again with every field shorter: role_brief under 800 characters, candidate_snapshot under 700, each question under 30 words, two follow-ups each.`,
          schema: plannerSchema,
          effort: "medium",
          timeoutMs: 120_000,
          onProgress: llmProgress(session.id, PLANNER_FIELD_LABELS),
        }),
      );
    } catch (e) {
      console.log(`[planner] shorter-plan retry failed: ${(e as Error).message.slice(0, 120)}`);
    }
    plan = shrinkToFit(session, plan);
    reportStep(session.id, "shorten", { detail: "Shortened to fit" });
  }
  const final = PlanSchema.parse(plan);
  reportStep(session.id, "draft", {
    detail: `${final.questions.length} questions (${final.questions.filter((q) => q.priority === "core").length} core)`,
  });
  console.log(`[planner] session=${session.id} ms=${Date.now() - t0} questions=${final.questions.length} prompt_chars=${composedLength(session, final)}`);
  console.log(`[planner] session=${session.id} chain=${input.follow_up_of ? 1 : 0} handoff=${handoffStatus} claims=${handoff?.claims.length ?? 0} dropped=${handoff?.dropped ?? 0} resume=${resume?.item.format ?? "none"} linkedin=${linkedin ? 1 : 0} notes_chars=${notes.length} moves_dropped=${postOpts.stats.moves}`);
  return final;
}

// ---------- Summary (no question text: avoid priming) ----------

export function topicLabel(q: PlanQuestion): string {
  const m = q.intent.match(/^([^:]{2,40}):/);
  const label = m && m[1].trim().split(/\s+/).length <= 5 ? m[1].trim() : q.intent.split(/\s+/).slice(0, 4).join(" ");
  return label.replace(/[.,;:]+$/, "");
}

export function summarizePlan(plan: Plan): PlanSummary {
  const seen = new Set<string>();
  const topics: string[] = [];
  for (const q of plan.questions) {
    const t = topicLabel(q);
    const k = t.toLowerCase();
    if (t && !seen.has(k)) {
      seen.add(k);
      topics.push(t);
    }
  }
  const context = planContext(plan);
  return {
    interviewer: plan.interviewer,
    core_count: plan.questions.filter((q) => q.priority === "core").length,
    optional_count: plan.questions.filter((q) => q.priority === "optional").length,
    topics,
    basis: plan.basis,
    ...(context ? { context } : {}),
  };
}

/** Chain and source labels for the ready screen; undefined for plans without any (all older plans). */
function planContext(plan: Plan): PlanSummary["context"] {
  const h = plan.handoff;
  const src = plan.sources;
  let follow_up: NonNullable<PlanSummary["context"]>["follow_up"] = null;
  if (h) {
    const ps = getSession(h.from_session_id);
    follow_up = {
      id: h.from_session_id,
      title: ps?.title ?? ROUNDS[h.from_round].label,
      created_at: ps?.created_at ?? h.from_date,
      round: h.from_round,
      interviewer_name: h.from_name || null,
      handoff_shared: h.shared,
      handoff_ok: src ? src.handoff_status === "ok" : !!h.note.trim(),
    };
  }
  const notes = (src?.notes_chars ?? 0) > 0;
  if (!follow_up && !src?.resume_label && !src?.linkedin_date && !notes) return undefined;
  return {
    follow_up,
    resume_label: src?.resume_label ?? null,
    resume_sent_on: src?.resume_sent_on ?? null,
    linkedin_date: src?.linkedin_date ?? null,
    notes,
  };
}
