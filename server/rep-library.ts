// Generic-drill library (docs/plans/generic-drills.md §3.3, §4, Gate 3, 7, 10, 17, 22).
// Core drills are the curated constant below (in git). Generated sets live in data/reps/library.json (git-ignored),
// written atomically by this module. Set generation is one `claude -p` call through the flows LLM queue, injected by
// the routes (this module never imports flows.ts). The checks in code (`checkGenerated`) are pure and exported.
// Logging: ids, counts and ms only. Never question, anchor, JD, resume or career-history text.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.ts";
import { Competency as CompetencySchema, Feedback as FeedbackSchema, Plan as PlanSchema, REP_ITEM_ID_RE, REP_MAX_PRIORITIES, REP_SET_MAX_ITEMS, RepItem as RepItemSchema, RepLibraryFile as RepLibraryFileSchema, RepRound as RepRoundSchema, RepSetOutput } from "./types.ts";
import type { Competency, Feedback, Plan, PlanQuestion, RealRound, RepItem, RepLibraryFile, RepOverview, RepRound, RepSet, RepSetRequest, Session, Turn } from "./types.ts";
import { getSession, HttpError, readJsonArtifact } from "./store.ts";
import { getJd, readCareerHistory, readResumeText } from "./sources.ts";
import { filterCareerHistory, movesGrounded, normalizeForMatch } from "./planner.ts";
import { blockedText, numbersInQuote, sessionTurns } from "./handoff.ts";
import { sanitizeForPrompt } from "./prompt.ts";
import { COMPETENCY_INFO } from "./competencies.ts";
import { levelFromTitle, plannerLevelRule } from "./levels.ts";
import { complete } from "./llm.ts";
import { resolveSpec, wordCount } from "./drill.ts";
import { cutWords } from "./drill-compare.ts";
import { buildProgress } from "./progress.ts";
import { weakSpots } from "./rep-suggest.ts";

// ---------- Core library (§3.3; edit this list to taste) ----------
// An edited question gets a new question_sha, so takes of the old wording are never compared with the new one.

const core = (
  id: string, competencies: Competency[], round: RepRound, label: string, text: string, intent: string,
  follow_ups: string[], alternate: string | null,
): RepItem => ({ id, origin: "core", competencies, round, label, text, intent, follow_ups, alternate, anchor: null, keywords: [] });

export const CORE_REPS: RepItem[] = [
  core("core-resume-walkthrough", ["motivation_fit", "communication"], "recruiter", "Resume walkthrough",
    "Walk me through your resume.",
    "Career story: a clear, brief arc from role to role that leads to this kind of role.",
    ["What made you choose your most recent role?", "Which result on your resume are you proudest of?"], null),
  core("core-whats-next", ["motivation_fit"], "recruiter", "What you want next",
    "What are you looking for in your next role?",
    "Motivation: specific about the work, team and scope wanted, and why it fits now.",
    ["What would make a role a poor fit for you?", "How does that build on what you do today?"], null),
  core("core-exec-explainer", ["communication"], "hiring_manager", "Explain it to an exec",
    "Explain the most complex product you've worked on as if I were a new executive on the team.",
    "Clarity: plain words, the big picture first, and why the product matters to the business.",
    ["What should an executive remember about it above all?", "How would you sum up its main risk in a sentence?"], null),
  core("core-best-at", ["communication", "self_awareness"], "recruiter", "What you're best at",
    "In about a minute, what are you best at?",
    "Self-knowledge: a clear strength, backed by a short real example and its result.",
    ["Can you give me a recent example of that?", "How would a colleague describe that strength?"], null),
  core("core-proudest-result", ["ownership_impact"], "behavioral", "Proudest result",
    "Tell me about the result you're proudest of from the last two years.",
    "Ownership: own actions, the scope, and a measurable result that clearly mattered.",
    ["What did you personally do, as opposed to the team?", "How did you measure the result?"],
    "Tell me about a project result you were glad to have delivered."),
  core("core-end-to-end", ["ownership_impact"], "hiring_manager", "Owned end to end",
    "Tell me about something you owned end to end, from the problem to the outcome.",
    "End-to-end ownership: frames the problem, drives decisions and delivery, and reports the outcome.",
    ["What was the hardest decision you made along the way?", "What happened after it launched?"],
    "Tell me about a smaller piece of work you saw through yourself."),
  core("core-influence-no-authority", ["stakeholder_influence"], "behavioral", "Influence without authority",
    "Tell me about a time you influenced a decision without having authority over the people involved.",
    "Influence: understands the other side, uses evidence, and gets a decision without authority.",
    ["How did you find out what the other people cared about?", "What changed in the decision because of you?"],
    "Tell me about a time you persuaded a peer to change their plan."),
  core("core-disagree-eng", ["stakeholder_influence"], "behavioral", "Disagreeing with engineering",
    "Tell me about a time you disagreed with your engineering lead.",
    "Conflict: names the disagreement, handles it with respect, and reaches a clear outcome.",
    ["How did you raise the disagreement?", "What did each of you give up in the end?"],
    "Tell me about a time you and a colleague saw a problem differently."),
  core("core-said-no", ["prioritisation_execution", "stakeholder_influence"], "behavioral", "Saying no",
    "Tell me about a time you had to say no to an important stakeholder.",
    "Trade-offs: says no with reasons, offers an option, and keeps the relationship working.",
    ["How did you decide it was the right call?", "How did the stakeholder react?"],
    "Tell me about a request you turned down or pushed back on."),
  core("core-cut-scope", ["prioritisation_execution"], "hiring_manager", "Cutting scope",
    "Tell me about a time you cut scope to hit a date.",
    "Prioritisation: chooses what to cut with clear criteria and explains the impact.",
    ["How did you decide what stayed in?", "How did you explain the cut to the people affected?"],
    "Tell me about a time you had to shrink the plan for a project."),
  core("core-found-problem", ["product_sense"], "hiring_manager", "A problem you found",
    "Tell me about a user problem you found that nobody had asked you to solve.",
    "Problem finding: spots a real user problem, checks it with evidence, and acts on it.",
    ["How did you know it was a real problem for users?", "What did you do first about it?"],
    "Tell me about a user need you noticed before anyone asked."),
  core("core-change-product", ["product_sense"], "hiring_manager", "Improve a product",
    "Pick a product you use often. What would you change about it first?",
    "Product sense: picks a user, names a problem, weighs options, and makes a choice.",
    ["Who is the user you would build that for?", "How would you know the change worked?"], null),
  core("core-define-success", ["metrics_analytics"], "hiring_manager", "Defining success",
    "For a product you worked on, how did you decide what success meant?",
    "Metrics: picks a success metric tied to the goal and explains the trade-offs.",
    ["Why that metric over the others you considered?", "What did the numbers show in the end?"], null),
  core("core-data-changed-mind", ["metrics_analytics", "self_awareness"], "behavioral", "Data changed your mind",
    "Tell me about a time data changed your mind.",
    "Use of data: holds a view, reads the evidence fairly, and changes course openly.",
    ["What did you believe before you saw the data?", "What did you do differently after?"],
    "Tell me about a time a number surprised you."),
  core("core-tech-tradeoff", ["technical_depth"], "hiring_manager", "A technical trade-off",
    "Walk me through a technical trade-off you helped make.",
    "Technical depth: explains the options, the constraints and why the chosen path won.",
    ["What were the main options on the table?", "What did the choice cost you later?"],
    "Tell me about a technical decision you had a say in."),
  core("core-explain-system", ["technical_depth", "communication"], "hiring_manager", "Explain a system",
    "Explain how a system you worked on fits together, for someone outside engineering.",
    "Technical clarity: describes the main parts and how they connect, in plain words.",
    ["Which part of it is hardest to change?", "How does a request move through it?"], null),
  core("core-got-it-wrong", ["self_awareness"], "behavioral", "A decision you got wrong",
    "Tell me about a decision you got wrong.",
    "Self-awareness: owns the mistake, explains the cause, and shows what changed after.",
    ["When did you realise it was the wrong call?", "What do you do differently now?"],
    "Tell me about a small call you would make differently today."),
  core("core-hard-feedback", ["self_awareness"], "behavioral", "Hard feedback",
    "Tell me about the hardest feedback you've received.",
    "Handling feedback: hears it openly, acts on it, and shows a real change.",
    ["How did you react at first?", "What did you change because of it?"],
    "Tell me about a piece of feedback that changed how you work."),
];

// ---------- Question themes (Gate 10): hints for the set generator only ----------

export const REP_SEEDS: Array<{ theme: string; competency: Competency; hints: string[]; ai_only?: boolean }> = [
  { theme: "influence", competency: "stakeholder_influence", hints: ["an engineering lead disagrees with your call", "saying no to an executive"] },
  { theme: "strategy", competency: "product_sense", hints: ["a three-year vision for a product area", "entering a new market"] },
  { theme: "execution", competency: "prioritisation_execution", hints: ["recovering a late project"] },
  { theme: "metrics", competency: "metrics_analytics", hints: ["diagnosing a fifteen percent engagement drop", "two metrics that conflict"] },
  { theme: "ai", competency: "technical_depth", hints: ["a model that is confident but wrong", "an agent that acts for users", "speed against safety on a launch"], ai_only: true },
];

/** The `ai` theme is offered only for a JD that mentions AI (AI, ML, LLM case-sensitive). */
export function jdMentionsAi(jdText: string | null): boolean {
  if (!jdText) return false;
  return /\b(AI|ML|LLMs?)\b/.test(jdText) || /\b(machine learning|generative|agentic|agents?)\b/i.test(jdText);
}

// ---------- Library file (data/reps/library.json) ----------

export const libraryPath = (): string => path.join(config.dataDir, "reps", "library.json");
const EMPTY = (): RepLibraryFile => ({ version: 1, sets: [] });

function atomicWrite(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, file);
}

/** Missing file: empty. Unreadable or invalid file: renamed to library.json.bad-<ts> (never overwritten), then empty. */
export function readLibrary(file: string = libraryPath()): RepLibraryFile {
  let raw: string;
  try { raw = fs.readFileSync(file, "utf8"); } catch { return EMPTY(); }
  let json: unknown = null;
  try { json = JSON.parse(raw); } catch { /* corrupt */ }
  const parsed = RepLibraryFileSchema.safeParse(json);
  if (parsed.success) return parsed.data;
  const sets = Array.isArray((json as { sets?: unknown } | null)?.sets) ? ((json as { sets: unknown[] }).sets.length) : 0;
  const aside = `${file}.bad-${new Date().toISOString().replace(/[:.]/g, "-")}-${crypto.randomBytes(2).toString("hex")}`;   // never over an older copy
  try { fs.renameSync(file, aside); } catch { /* keep going: the bad file stays where it is and is still never overwritten below */ }
  console.log(`[reps] library unreadable; moved aside sets=${sets}`);
  return EMPTY();
}

export function writeLibrary(lib: RepLibraryFile, file: string = libraryPath()): void {
  atomicWrite(file, JSON.stringify(RepLibraryFileSchema.parse(lib), null, 2));
}

/** Adds a set (newest last in the file). Refuses to write over a file that exists but could not be read. */
export function addSet(set: RepSet, file: string = libraryPath()): void {
  const lib = readLibrary(file);
  if (fs.existsSync(file) && !RepLibraryFileSchema.safeParse(safeJson(file)).success) throw new Error("The drill library file could not be read.");
  writeLibrary({ version: 1, sets: [...lib.sets.filter((s) => s.id !== set.id), set] }, file);
}

/** Removes the set's library entry only; its takes keep their RepSpec snapshot. False when there was no such set. */
export function deleteSet(id: string, file: string = libraryPath()): boolean {
  const lib = readLibrary(file);
  if (!lib.sets.some((s) => s.id === id)) return false;
  writeLibrary({ version: 1, sets: lib.sets.filter((s) => s.id !== id) }, file);
  return true;
}

function safeJson(file: string): unknown {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

// ---------- Set ids ----------

export function newSetId(now = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  const stamp = `${now.getUTCFullYear()}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}-${p(now.getUTCHours())}${p(now.getUTCMinutes())}${p(now.getUTCSeconds())}`;
  return `set-${stamp}-${crypto.randomBytes(2).toString("hex")}`;
}

/** "set-20261127-101500-ab12" -> "ab12-20261127101500" (item ids are gen-<suffix>-<n>, matching REP_ITEM_ID_RE). */
export function setSuffix(setId: string): string {
  const m = /^set-(\d{8})-(\d{6})-([0-9a-f]{4})$/.exec(setId);
  if (!m) throw new Error("Bad set id.");
  return `${m[3]}-${m[1]}${m[2]}`;
}

// ---------- Generation prompt (§4.2, Gate 7, 10, 12) ----------

export const REP_SET_SYSTEM =
  "You write one-question practice drills for a spoken mock-interview tool. A voice AI will ask each question. You have no web access: never state facts about a company beyond the text you are given. Return only the JSON object the schema describes.";

// The planner's own field rules (buildPlannerPrompt), word for word.
const PLANNER_TEXT_RULE = `Each question "text" is the spoken form, at most 40 words, no lists, no "question one", numbers written as words. It asks exactly ONE thing: one question mark at most, no "and how did you..." second part. Move any second part into follow_ups.`;
const PLANNER_INTENT_RULE = `Each "intent" starts with a 2 to 4 word topic label, a colon, then at most 15 words on what a strong answer shows. Example: "Stakeholder conflict: names the disagreement, own action, and a measurable result."`;
const PLANNER_ALTERNATE_RULE = `alternate: for "tell me about a time" questions, an easier variant (at most 25 words) to offer if the candidate has no example; otherwise null.`;

export interface RepSetContext {
  company: string | null;
  role: string | null;
  jdText: string | null;        // full listings only; a stub gives company and role
  background: string | null;    // resume text, else filtered career history, else null
  backgroundKind: "resume" | "career_history" | null;
  focus: Competency[];          // weak-spot ids, at most REP_MAX_PRIORITIES
}

export function buildRepSetPrompt(ctx: RepSetContext): string {
  const s: string[] = [];
  const basis = [ctx.jdText ? "the job description" : null, ctx.background ? "the background text" : null].filter(Boolean).join(" and ") || "company and role only";
  s.push(`# Task
Write up to 10 drills, each one spoken interview question that takes two to four minutes to answer.
- Company: ${ctx.company ?? "(not given)"}
- Role: ${ctx.role ?? "(not given)"}
- Based on: ${basis}`);
  s.push(`# Competencies\n${COMPETENCY_INFO.map((c) => `- ${c.id}: ${c.label} (${c.blurb})`).join("\n")}`);

  const rules: string[] = [
    `origin: "job" for a requirement in the job description, "background" for a specific line of the background text.${ctx.jdText ? "" : ' No job description was given, so never use "job".'}${ctx.background ? "" : ' No background text was given, so never use "background".'}`,
    "competencies: one or two ids from the list only.",
    'round: "recruiter", "hiring_manager" or "behavioral".',
    "label: 2 to 6 words, for a list.",
    PLANNER_TEXT_RULE,
    "Exception to the rule above: a number taken from the job description or background text is written exactly as it appears there. Do not add any other number or number word (one, two, ten and so on) that the source text does not have.",
    PLANNER_INTENT_RULE,
    "follow_ups: two or three, each at most 15 words, spoken, exactly one question each. They probe what the candidate personally did, how they decided, and the measurable result.",
    PLANNER_ALTERNATE_RULE,
    `anchor: copy, character for character, the 3 to 20 words of the job description (job) or background text (background) this drill comes from.`,
    "keywords: up to 5 names or terms from the anchor's source, for the speech recogniser.",
  ];
  if (ctx.jdText) rules.push("Job drills: one drill for each of the top three requirements in the job description, asked as a question about his past work.");
  if (ctx.background) {
    rules.push("Background drills: up to four 'go deeper' drills on specific lines; name only employers, titles, projects, tools and numbers that appear in the background text, in a few words; never quote a whole line; ask about a move, never state or guess the reason for it.");
  }
  rules.push("Always: never about pay, start dates, notice, visas, other applications or reasons for leaving; never mention practice, earlier sessions or weaknesses.");
  const level = levelFromTitle(ctx.role);
  if (level) rules.push(plannerLevelRule(level));
  s.push(`# Rules\n${rules.map((r) => `- ${r}`).join("\n")}`);

  const seeds = REP_SEEDS.filter((t) => !t.ai_only || jdMentionsAi(ctx.jdText));
  s.push(`# Question themes (hints, not scripts)
${seeds.map((t) => `- ${t.theme} (${t.competency}): ${t.hints.join("; ")}`).join("\n")}
Where a requirement in the job description or a line of the background fits a theme, you may shape that drill around it. Reword freely and never copy a hint. A drill with no anchor is not allowed, so never write one only because a theme is listed.`);

  const focus = ctx.focus.slice(0, REP_MAX_PRIORITIES);
  if (focus.length) s.push(`# Focus\nInclude at least one drill for each of: ${focus.join(", ")}.`);
  if (ctx.jdText) s.push(`# Job description\n${ctx.jdText}`);
  if (ctx.background) s.push(`# Background (private; the interviewer has NOT read it)\n${ctx.background}`);
  return s.join("\n\n");
}

// ---------- Checks in code (§4.3, Gate 17) ----------

export const FALLBACK_FOLLOW_UP = "What did you personally do?";
const squash = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const qmarks = (s: string) => (s.match(/\?/g) ?? []).length;
const normKey = (s: string) => normalizeForMatch(s).replace(/[^a-z0-9 ]+/g, "").replace(/\s+/g, " ").trim();

export interface CheckCtx {
  setId: string;
  company: string | null;
  jdText: string | null;
  background: string | null;
}
export interface CheckStats { raw: number; kept: number; dropped: number; reasons: Record<string, number> }

/** The two code-written job items, when the set has a company. */
export function templatedItems(setId: string, company: string): RepItem[] {
  const sfx = setSuffix(setId);
  return [
    {
      id: `gen-${sfx}-why-company`, origin: "job", competencies: ["motivation_fit"], round: "recruiter", label: "Why this company",
      text: `Why do you want to work at ${company}?`,
      intent: "Motivation: specific reasons tied to the company's product and the role, not generic praise.",
      follow_ups: ["What would you want to learn in your first year there?", "How does it fit with what you have done so far?"],
      alternate: null, anchor: null, keywords: [company].filter((k) => k.length < 50),
    },
    {
      id: `gen-${sfx}-why-role`, origin: "job", competencies: ["motivation_fit"], round: "hiring_manager", label: "Why this role",
      text: "Why this role?",
      intent: "Motivation: links past work and strengths to the main problems of this role.",
      follow_ups: ["Which part of the role would you start on first?", "What in your background prepares you best for it?"],
      alternate: null, anchor: null, keywords: [],
    },
  ];
}

/** Pure. Runs every raw item through the §4.3 and Gate 17 checks, puts the templated items first, caps the set. */
export function checkGenerated(raw: RepSetOutput, ctx: CheckCtx): { items: RepItem[]; dropped: number; stats: CheckStats } {
  const reasons: Record<string, number> = {};
  const drop = (why: string) => { reasons[why] = (reasons[why] ?? 0) + 1; };
  const sfx = setSuffix(ctx.setId);
  const jdNorm = ctx.jdText ? normalizeForMatch(ctx.jdText) : null;
  const bgNorm = ctx.background ? normalizeForMatch(ctx.background) : null;
  const moveHay = normalizeForMatch(`${ctx.background ?? ""}\n${ctx.jdText ?? ""}`);
  const templ = ctx.company?.trim() ? templatedItems(ctx.setId, ctx.company.trim()) : [];
  const seen = new Set(templ.map((t) => normKey(t.text)));
  const kept: RepItem[] = [];
  let n = 0;

  for (const r of raw.items) {
    // 1. origin and its source
    const origin = r.origin === "job" || r.origin === "background" ? r.origin : null;
    const srcText = origin === "job" ? ctx.jdText : origin === "background" ? ctx.background : null;
    const srcNorm = origin === "job" ? jdNorm : origin === "background" ? bgNorm : null;
    if (!origin || !srcText || !srcNorm) { drop("origin"); continue; }
    // 2. competencies
    const comps = [...new Set(r.competencies.map((c) => c.trim()).filter((c): c is Competency => CompetencySchema.safeParse(c).success))].slice(0, 2);
    if (!comps.length) { drop("competencies"); continue; }
    // 3. round
    const round: RepRound = RepRoundSchema.safeParse(r.round).success ? (r.round as RepRound) : "behavioral";
    // 4. text
    const text = squash(r.text);
    if (!text || wordCount(text) > 45 || qmarks(text) > 1) { drop("text_shape"); continue; }
    // 5. anchor verbatim in its source (kept locally, never composed into a prompt)
    const anchor = squash(r.anchor);
    const an = normalizeForMatch(anchor).replace(/^[.,;:!?"'-]+|[.,;:!?"'-]+$/g, "").trim();
    if (wordCount(anchor) < 3 || !an || !srcNorm.includes(an)) { drop("anchor"); continue; }
    // 6. Gate 17: blocked text, grounded moves, numbers that occur in the source
    const intent = squash(r.intent);
    const label = cutWords(squash(r.label).split(" ").slice(0, 6).join(" "), 60);
    if (!intent || !label) { drop("empty_field"); continue; }
    if (blockedText(text) || blockedText(intent) || blockedText(label)) { drop("blocked"); continue; }
    if (!movesGrounded(text, moveHay)) { drop("move"); continue; }
    if (!numbersInQuote(text, srcText) || !numbersInQuote(intent, srcText)) { drop("numbers"); continue; }
    let alternate: string | null = squash(r.alternate) || null;
    if (alternate && (blockedText(alternate) || !movesGrounded(alternate, moveHay) || !numbersInQuote(alternate, srcText) || wordCount(alternate) > 30 || qmarks(alternate) > 1)) alternate = null;
    let follow_ups = r.follow_ups.map(squash).filter((f) =>
      !!f && wordCount(f) <= 20 && qmarks(f) <= 1 && !blockedText(f) && movesGrounded(f, moveHay) && numbersInQuote(f, srcText)).slice(0, 3);
    if (!follow_ups.length) follow_ups = [FALLBACK_FOLLOW_UP];
    // 7. keywords
    const kw: string[] = [];
    for (const k of r.keywords) {
      const c = sanitizeForPrompt(k).replace(/\s+/g, " ").trim();
      if (!c || c.length >= 50 || blockedText(c) || kw.some((x) => x.toLowerCase() === c.toLowerCase())) continue;
      kw.push(c);
      if (kw.length >= 5) break;
    }
    // 8. dedupe by normalised text, also against the templated items
    const key = normKey(text);
    if (seen.has(key)) { drop("duplicate"); continue; }
    seen.add(key);
    n++;
    kept.push(RepItemSchema.parse({
      id: `gen-${sfx}-${n}`, origin, competencies: comps, round, label, text, intent, follow_ups, alternate, anchor, keywords: kw,
    }));
  }

  const all = [...templ, ...kept];
  const items = all.slice(0, REP_SET_MAX_ITEMS);
  const capped = all.length - items.length;
  if (capped) reasons.cap = capped;
  const dropped = raw.items.length - (items.length - templ.length);
  return { items, dropped, stats: { raw: raw.items.length, kept: items.length, dropped, reasons } };
}

// ---------- Drills from a real interview (real-interview-lessons.md G26) ----------
// Reverses generic-drills Gate 8 for uploaded real interviews only: a question the interviewer actually asked becomes a
// library item (origin "real"). Same text checks as generated items where they apply without a source text: blocked
// text (pay, logistics, practice talk, contact details) and the spoken shape (<= 45 words, at most one "?").

export const REAL_FALLBACK_COMPETENCY: Competency = "communication";
const REAL_DEFAULT_INTENT = "Real question: own action, how you decided and a clear result.";

/** Item id for a real-interview question; null when it would not match REP_ITEM_ID_RE. */
export function realItemId(sessionId: string, qid: string): string | null {
  const id = `gen-real-${sessionId}-${qid}`.toLowerCase();
  return REP_ITEM_ID_RE.test(id) ? id : null;
}

export function realRepRound(r: RealRound): RepRound {
  return r === "recruiter" || r === "hiring_manager" ? r : "behavioral";
}

/** Pure. One plan question to a RepItem, or null with the reason it was refused. */
export function realItem(
  sessionId: string, q: PlanQuestion, round: RepRound, competencies: Competency[],
): { item: RepItem } | { refused: string } {
  const id = realItemId(sessionId, q.id);
  if (!id) return { refused: "id" };
  const text = squash(q.text);
  if (!text || wordCount(text) > 45 || qmarks(text) > 1) return { refused: "text_shape" };
  if (blockedText(text)) return { refused: "blocked" };
  let intent = squash(q.intent);
  if (!intent || blockedText(intent)) intent = REAL_DEFAULT_INTENT;
  const pre = /^([^:]{2,60}):/.exec(intent)?.[1]?.trim() ?? "";
  const preWords = pre ? pre.split(" ").length : 0;
  let label = preWords >= 2 && preWords <= 6 && !/^question \d+$/i.test(pre) && pre !== "Real question" ? pre : "";
  if (!label) label = cutWords(text.replace(/[?.!]+$/, "").split(" ").slice(0, 6).join(" "), 60);
  if (!label || blockedText(label)) return { refused: "blocked" };
  let follow_ups = (q.follow_ups ?? []).map(squash).filter((f) => !!f && wordCount(f) <= 20 && qmarks(f) <= 1 && !blockedText(f)).slice(0, 3);
  if (!follow_ups.length) follow_ups = [FALLBACK_FOLLOW_UP];
  const comps = [...new Set(competencies.filter((c) => CompetencySchema.safeParse(c).success))].slice(0, 2);
  const parsed = RepItemSchema.safeParse({
    id, origin: "real", competencies: comps.length ? comps : [REAL_FALLBACK_COMPETENCY], round, label, text, intent,
    follow_ups, alternate: null, anchor: null, keywords: [],
  });
  return parsed.success ? { item: parsed.data } : { refused: "schema" };
}

/** Competencies per plan question: the answer_tags on that question's answer turns (the re-take span), private turns
 *  never. Questions with no tag are absent from the map. Pure. */
export function realQuestionCompetencies(s: Session, plan: Plan, turns: Turn[], fb: Feedback): Map<string, Competency[]> {
  const out = new Map<string, Competency[]>();
  if (!fb.answer_tags?.length) return out;
  for (const q of plan.questions) {
    const spec = resolveSpec(s, plan, turns, fb, { kind: "question", question_id: q.id });
    if (!spec) continue;
    const span = new Set(spec.source_turn_idxs);
    const comps: Competency[] = [];
    for (const t of fb.answer_tags) {
      if (!span.has(t.turn_idx)) continue;
      for (const c of t.competencies) if (!comps.includes(c as Competency)) comps.push(c as Competency);
    }
    if (comps.length) out.set(q.id, comps);
  }
  return out;
}

/** POST /api/reps/from-real. One set per source session: a second call rebuilds that set under the same set id, keeping
 *  earlier items for questions not named this time (so adding one answer after another never loses the first) and
 *  replacing the rest. `added` and `skipped` count this call's questions only; `dropped` on the set = `skipped`. */
export function addRealSet(
  sessionId: string, questionIds: string[] | undefined, file: string = libraryPath(),
): { set_id: string; added: number; skipped: number } {
  const s = getSession(sessionId);
  if (!s) throw new HttpError(404, "not_found", "Session not found.");
  if (!s.real) throw new HttpError(409, "not_real", "That session is not an uploaded real interview.");
  const planParsed = PlanSchema.safeParse(readJsonArtifact<unknown>(s.id, "plan.json"));
  if (s.status !== "done" || !planParsed.success) throw new HttpError(409, "not_done", "The notes for this interview are not ready yet.");
  const plan = planParsed.data;
  const fbParsed = FeedbackSchema.safeParse(readJsonArtifact<unknown>(s.id, "feedback.json"));
  const turns = sessionTurns(s) ?? [];
  const comps = fbParsed.success ? realQuestionCompetencies(s, plan, turns, fbParsed.data) : new Map<string, Competency[]>();
  const round = realRepRound(s.real.real_round);
  const wanted = questionIds ? new Set(questionIds) : null;
  const picked = plan.questions.filter((q) => !wanted || wanted.has(q.id));
  const items: RepItem[] = [];
  let skipped = (wanted ? [...wanted].filter((id) => !plan.questions.some((q) => q.id === id)).length : 0);
  for (const q of picked) {
    const r = realItem(s.id, q, round, comps.get(q.id) ?? []);
    if ("item" in r) items.push(r.item); else skipped++;
  }
  const lib = readLibrary(file);
  const prev = lib.sets.find((x) => x.source_session_id === s.id) ?? null;
  const pickedIds = new Set(picked.map((q) => realItemId(s.id, q.id)));
  const kept = prev && wanted ? prev.items.filter((i) => !pickedIds.has(i.id)) : [];
  const order = new Map(plan.questions.map((q, n) => [realItemId(s.id, q.id), n]));
  const all = [...kept, ...items].sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99));
  if (!all.length) throw new HttpError(409, "no_items", "None of those questions can be added to your drills.");
  const set: RepSet = {
    id: prev?.id ?? newSetId(), created_at: new Date().toISOString(),
    jd_id: s.input.jd_id ?? null, company: squash(s.input.company) || null, role: squash(s.input.role) || null,
    resume_id: null, resume_label: null, used_career_history: false,
    items: all, dropped: skipped, source_session_id: s.id,
  };
  // Any other set for this session (never expected) goes too, so there is exactly one.
  for (const x of lib.sets) if (x.source_session_id === s.id && x.id !== set.id) deleteSet(x.id, file);
  addSet(set, file);
  console.log(`[reps] real set=${set.id} session=${s.id} added=${items.length} skipped=${skipped} items=${all.length}`);
  return { set_id: set.id, added: items.length, skipped };
}

// ---------- Running a generation (§4.4; one at a time, state in memory) ----------

type GenState = RepOverview["generating"] & { set_id: string | null };
let gen: GenState = { state: "idle", started_at: null, message: null, set_id: null };

export function generatingState(): RepOverview["generating"] {
  return { state: gen.state, started_at: gen.started_at, message: gen.message };
}

const BG_CAP = 12_000;

/** Sources read up front (4xx before the 202); the same codes as POST /api/sessions for a bad listing or resume. */
export async function resolveSetSources(req: RepSetRequest): Promise<{
  jd_id: string | null; company: string | null; role: string | null; jdText: string | null;
  resume_id: string | null; resume_label: string | null; background: string | null; backgroundKind: RepSetContext["backgroundKind"];
}> {
  let company: string | null = null, role: string | null = null, jdText: string | null = null;
  if (req.jd_id) {
    const d = getJd(req.jd_id);
    company = squash(d.item.company) || null;
    role = squash(d.item.role) || null;
    jdText = d.item.jd_quality === "full" && d.text.trim() ? d.text.trim().slice(0, 30_000) : null;
  }
  let background: string | null = null;
  let backgroundKind: RepSetContext["backgroundKind"] = null;
  let resume_label: string | null = null;
  if (req.resume_id) {
    const r = await readResumeText(req.resume_id);
    resume_label = r.item.label;
    background = r.text.trim().slice(0, BG_CAP) || null;
    backgroundKind = background ? "resume" : null;
  } else if (req.use_career_history) {
    const raw = readCareerHistory();
    if (!raw) throw new HttpError(409, "no_career_history", "Your career history file was not found.");
    background = filterCareerHistory(raw).trim() || null;
    backgroundKind = background ? "career_history" : null;
  }
  if (!jdText && !background && !company) {
    throw new HttpError(409, "no_source_text", "That listing has no description and no background was chosen, so there is nothing to build drills from.");
  }
  return { jd_id: req.jd_id ?? null, company, role, jdText, resume_id: req.resume_id ?? null, resume_label, background, backgroundKind };
}

export type Enqueue = <T>(fn: () => Promise<T>) => Promise<T>;
export type SetCompleteFn = (opts: { system: string; prompt: string }) => Promise<RepSetOutput>;
const defaultSetComplete: SetCompleteFn = ({ system, prompt }) => complete({ system, prompt, schema: RepSetOutput, effort: "medium", timeoutMs: 120_000 });

/** Builds one set end to end (no state). Writes only `file` (library.json by default), and only after the checks. */
export async function buildSet(req: RepSetRequest, opts: {
  setId?: string; enqueue?: Enqueue; complete?: SetCompleteFn; file?: string; focus?: Competency[];
  sources?: Awaited<ReturnType<typeof resolveSetSources>>;
} = {}): Promise<{ set: RepSet; stats: CheckStats & { ms: number; prompt_chars: number } }> {
  const t0 = Date.now();
  const setId = opts.setId ?? newSetId();
  const src = opts.sources ?? await resolveSetSources(req);
  let focus = opts.focus;
  if (!focus) {
    try { focus = weakSpots(buildProgress()).map((w) => w.competency); } catch { focus = []; }
  }
  const prompt = buildRepSetPrompt({ company: src.company, role: src.role, jdText: src.jdText, background: src.background, backgroundKind: src.backgroundKind, focus });
  const run = opts.enqueue ?? (<T>(fn: () => Promise<T>) => fn());
  const call = opts.complete ?? defaultSetComplete;
  const raw = await run(() => call({ system: REP_SET_SYSTEM, prompt }));
  const { items, dropped, stats } = checkGenerated(raw, { setId, company: src.company, jdText: src.jdText, background: src.background });
  if (!items.length) throw new Error(`No drills passed the checks (${dropped} dropped). Try another listing or resume.`);
  const set: RepSet = {
    id: setId, created_at: new Date().toISOString(),
    jd_id: src.jd_id, company: src.company, role: src.role,
    resume_id: src.resume_id, resume_label: src.resume_label,
    used_career_history: src.backgroundKind === "career_history",
    items, dropped,
  };
  addSet(set, opts.file);
  const ms = Date.now() - t0;
  console.log(`[reps] set=${setId} ms=${ms} prompt_chars=${prompt.length} raw=${stats.raw} kept=${stats.kept} dropped=${stats.dropped}`);
  return { set, stats: { ...stats, ms, prompt_chars: prompt.length } };
}

/** POST /api/reps/sets: 409 while one runs; sources are read before the 202; the build runs in the background. */
export async function startGeneration(req: RepSetRequest, enqueue: Enqueue): Promise<{ set_id: string }> {
  if (gen.state === "running") throw new HttpError(409, "rep_generating", "Drills are already being built. Wait for that set to finish.");
  const setId = newSetId();
  const prev = gen;
  gen = { state: "running", started_at: new Date().toISOString(), message: null, set_id: setId };
  let sources: Awaited<ReturnType<typeof resolveSetSources>>;
  try {
    sources = await resolveSetSources(req);
  } catch (e) {
    gen = prev;
    throw e;
  }
  void buildSet(req, { setId, enqueue, sources })
    .then(() => { gen = { state: "idle", started_at: null, message: null, set_id: null }; })
    .catch((e) => {
      const m = e instanceof Error && e.message ? e.message : "Building drills failed.";
      console.log(`[reps] set=${setId} failed`);
      gen = { state: "error", started_at: null, message: m.slice(0, 300), set_id: null };
    });
  return { set_id: setId };
}
