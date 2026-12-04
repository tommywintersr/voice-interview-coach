// pnpm exec tsx scripts/check-debrief.ts [--real]   (competitor-features.md feature 8a, "Checks that must pass")
// Offline checks for the real-interview debrief: the create contract, the stub plan, the G16 privacy rules for the
// composed Phonic config and the planner history, the notes verify rules, finishDebrief, and the places that must
// skip a debrief (progress, chaining). Uses a temporary data dir (config.dataDir is pointed at it before any store
// call), so nothing under data/ is read or written. --real adds one `claude -p` notes pass on the fixture transcript
// (no Phonic). Prints PASS/FAIL, counts and keys only: never prompt, transcript, quote or note text.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "../server/config.ts";
import { Debrief as DebriefSchema, DebriefCreate, Feedback as FeedbackSchema, Plan as PlanSchema, SetupInput } from "../server/types.ts";
import type { Feedback, Plan, Session, SessionMode, Turn } from "../server/types.ts";
import { createSession, deleteSessionDir, getSession, HttpError, listSessions, readJsonArtifact, readTextArtifact, updateSession, writeArtifact } from "../server/store.ts";
import {
  composeConversation, composeSystemPrompt, DEBRIEF_FIRST_QUESTION, DEBRIEF_TIME_CHECKS, welcomeMessage,
} from "../server/prompt.ts";
import { buildOutboundConfig, buildWebConfig } from "../server/phonic.ts";
import { buildDebriefPlan, createDebrief, DEBRIEF_TOPIC, debriefView } from "../server/debrief.ts";
import {
  buildDebriefPrompt, DEBRIEF_MAX_FACTS, DEBRIEF_MAX_FOCUS, DEBRIEF_MAX_OUTLINE, DEBRIEF_MAX_POINTS, DEBRIEF_MAX_QUESTIONS,
  DEBRIEF_STEPS, DebriefRaw, finishDebrief, runDebrief, verifyDebrief,
} from "../server/debrief-notes.ts";
import { practiceHistory, sameTarget, type PracticeHistory } from "../server/history.ts";
import { buildPlannerPrompt, HISTORY_GUARD_RE, historyGuardHit, resolveJob } from "../server/planner.ts";
import { buildProgress } from "../server/progress.ts";
import { assertChainable, chainCandidates } from "../server/handoff.ts";
import { quoteMatches } from "../server/feedback.ts";
import { DEBRIEF_FIELD_LABELS } from "../server/jobs.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "check-debrief-"));
(config as { dataDir: string }).dataDir = tmp;
// A two-word fixture name: only the first word may reach Phonic (G16).
(config as { candidateName: string }).candidateName = "Testy McTestface";

let fails = 0;
function ok(cond: boolean, label: string, extra = ""): void {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
  if (!cond) fails++;
}
const codeOf = (f: () => unknown): string => {
  try { f(); return "ok"; } catch (e) { return e instanceof HttpError ? e.code : `throw:${(e as Error).message.slice(0, 60)}`; }
};
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const pause = () => new Promise((r) => setTimeout(r, 15));
const MODES: SessionMode[] = ["web", "call_me", "call_in"];

const COMPANY = "Northwind Payments";
const ROLE = "Senior Product Manager, Platform";
const TITLE = "VP of Zebra Platforms";   // the interviewer title: local and Claude only
const createBody = (over: Record<string, unknown> = {}) => ({
  company: COMPANY, role: ROLE, real_round: "hiring_manager", real_date: "2026-11-25", interviewer_title: TITLE,
  voice_id: "nolan", check_against_career_history: false, consent: true, ...over,
});

// ---------- Fixture debrief transcript (invented) ----------
const at = (s: number) => new Date(Date.UTC(2026, 10, 26, 12, 0, s)).toISOString();
const T = (idx: number, role: Turn["role"], text: string): Turn => ({ idx, role, text, started_at: at(idx * 15), duration_ms: null, source: "client" });
const TURNS: Turn[] = [
  T(0, "assistant", "Hi Testy, how did the hiring manager interview with Northwind Payments go? Let's capture it while it's fresh."),
  T(1, "user", "Honestly I think it went pretty well overall, though I rambled a bit on the second question about prioritisation."),
  T(2, "assistant", "Got it. What did they ask first?"),
  T(3, "user", "She asked me to walk her through a platform product I owned end to end and what the result was."),
  T(4, "assistant", "Give me your answer in about a minute."),
  T(5, "user", "I talked about the billing platform migration at my last company. I said I led the migration across three teams, I split it into phases by risk, and failed payments dropped by forty percent after the second phase."),
  T(6, "assistant", "Any follow-ups? How did it land?"),
  T(7, "user", "She asked what I personally decided. I think it landed well, she nodded and moved on quickly."),
  T(8, "assistant", "What did they ask next?"),
  T(9, "user", "Then she asked how I prioritise when two big customers want conflicting features. I answered in a vague way, I said I look at impact and effort but I did not give a real example."),
  T(10, "assistant", "Okay. What did they ask next?"),
  T(11, "user", "At the end she asked about my salary expectations and I said around one fifty base."),
  T(12, "assistant", "Got it. What did they tell you about the team, the process or next steps?"),
  T(13, "user", "She said the team is six engineers and a designer, and the next step is a product sense case round with the director in two weeks."),
  T(14, "assistant", "What did you ask them?"),
  T(15, "user", "I asked how they measure success for the platform team in the first year."),
  T(16, "assistant", "Anything you'd change?"),
  T(17, "user", "I would bring a concrete prioritisation story with real numbers."),
];
const Q_GOOD = "Walk me through a platform product you owned end to end, and the result.";
const Q_WEAK = "How do you prioritise when two big customers want conflicting features?";
const Q_PAY = "What are your salary expectations?";
type RawQ = DebriefRaw["questions"][number];
const rq = (text: string, recap_turn_idx: number, quote: string, status: RawQ["status"], outline: string[] = [], facts: RawQ["facts_used"] = []): RawQ =>
  ({ text, recap_turn_idx, quote, status, assessment: "From your recap, the answer had an example.", better_outline: outline, facts_used: facts });
const RAW: DebriefRaw = {
  gut_read: "You felt it went well overall.",
  questions: [
    rq(Q_GOOD, 5, "I led the migration across three teams, I split it into phases by risk", "solid",
      ["Situation: billing migration across three teams", "Action: split it into phases by risk", "Result: grew revenue 73% in a year", "Result: failed payments dropped by forty percent", "Lesson: phase by risk", "Extra six", "Extra seven"],
      [{ fact: "led the migration across three teams", source: "transcript" }, { fact: "Senior PM at a bank", source: "career_history" }]),
    { ...rq(Q_WEAK, 9, "I said I look at impact and effort but I did not give a real example", "weak", ["Pick one real conflict", "Say who you chose and why"]), assessment: "From your recap, the answer stayed general with no example." },
    rq("Tell me about a pricing launch.", 9, "I gave a crisp story about the pricing launch", "solid"),        // quote not in the turn -> dropped
    rq("What did they ask next?", 8, "What did they ask next", "unsure"),                                       // a Partner turn -> dropped
    rq(Q_PAY, 11, "she asked about my salary expectations", "unsure"),                                           // pay turn -> private
  ],
  process_facts: [
    { fact: "The team is six engineers and a designer.", turn_idx: 13, quote: "the team is six engineers and a designer" },
    { fact: "Next is a product sense case round with the director.", turn_idx: 13, quote: "the next step is a product sense case round with the director" },
    { fact: "They offered the job.", turn_idx: 13, quote: "they offered me the job on the spot" },                    // dropped
  ],
  follow_up_points: ["Thank her for the platform discussion", "Mention the billing migration", "Ask about success metrics", "Four", "Five"],
  next_round: { likely_round: "product_sense", focus: ["Prioritisation story", "Metrics", "Case structure", "Four", "Five"] },
};

// ===================== 1. DebriefCreate and createDebrief =====================
console.log("\n# 1. DebriefCreate and createDebrief");
const created: string[] = [];
{
  const { consent: _c, ...noConsent } = createBody();
  ok(!DebriefCreate.safeParse(noConsent).success, "DebriefCreate refuses a body without consent");
  ok(!DebriefCreate.safeParse(createBody({ consent: false })).success, "DebriefCreate refuses consent: false");
  ok(!DebriefCreate.safeParse(createBody({ company: undefined, role: undefined })).success, "DebriefCreate refuses a body with no job listing and no company");
  ok(!DebriefCreate.safeParse(createBody({ company: "   " })).success, "DebriefCreate refuses a blank company with no listing");
  ok(DebriefCreate.safeParse(createBody({ role: undefined })).success, "DebriefCreate accepts a company alone");
  ok(codeOf(() => createDebrief(createBody({ consent: false }) as never)) === "consent_required", "createDebrief refuses without consent: 400 consent_required");

  const r = createDebrief(DebriefCreate.parse(createBody()));
  created.push(r.id);
  const s = getSession(r.id)!;
  ok(!!s && s.status === "ready" && !!s.debrief && !s.drill, "the debrief session is created ready, with debrief set");
  ok(!!s.debrief && s.debrief.interviewer_title === TITLE && !Number.isNaN(Date.parse(s.debrief.consent_at)) && s.debrief.real_date === "2026-11-25",
    "DebriefSpec stores the title, the date and consent_at (ISO)");
  ok(!JSON.stringify(s.input).includes("Zebra") && !s.title.includes("Zebra"), "the interviewer title is in neither the setup input nor the title");
  ok(s.title === `Debrief · ${COMPANY} · ${ROLE} · Hiring manager interview`, "title: Debrief · company · role · round label", `${s.title.length} chars`);
  ok(s.input.round === "hiring_manager" && s.input.difficulty === "realistic" && s.input.length_min === 10 && !s.input.share_background_summary && SetupInput.safeParse(s.input).success,
    "input: round, realistic, length 10, background off, passes SetupInput");
  const plan = readJsonArtifact<unknown>(r.id, "plan.json");
  const pp = PlanSchema.safeParse(plan);
  ok(pp.success, "the code-built plan.json passes Plan.parse");
  if (pp.success) {
    ok(pp.data.interviewer.name === "Debrief" && pp.data.interviewer.title === "Debrief partner" && pp.data.role_brief === "" && pp.data.candidate_snapshot === ""
      && pp.data.questions.length === 1 && pp.data.questions[0].text === DEBRIEF_FIRST_QUESTION && eq(pp.data.boosted_keywords, [COMPANY]),
      "stub plan: Debrief partner, empty brief and snapshot, one question, the company as keyword");
    ok(!JSON.stringify(pp.data).includes("Zebra"), "the stub plan holds no interviewer title");
  }
  ok(!!s.plan_summary && s.plan_summary.core_count === 1, "plan_summary is set");
  ok(listSessions().find((li) => li.id === r.id)?.debrief === true, "listSessions marks it debrief: true");

  const other = createDebrief(DebriefCreate.parse(createBody({ company: "Acme Robotics", role: undefined, real_round: "other", interviewer_title: undefined })));
  created.push(other.id);
  const so = getSession(other.id)!;
  ok(so.input.round === "hiring_manager" && so.input.topic === DEBRIEF_TOPIC && SetupInput.safeParse(so.input).success && so.debrief?.interviewer_title === null,
    "company alone, round other: filed as hiring manager, topic fallback, passes SetupInput, title null");
  ok(so.title === "Debrief · Acme Robotics · Interview", "round other reads as Interview in the title", so.title);
  ok(PlanSchema.safeParse(buildDebriefPlan(so.input)).success, "company-only stub plan passes Plan.parse");

  ok(codeOf(() => debriefView(other.id)) === "ok" && debriefView(other.id).debrief === null, "debriefView before the notes: debrief null");
  const plain = createSession(SetupInput.parse({ company: COMPANY, role: ROLE, round: "behavioral", difficulty: "realistic", length_min: 10, voice_id: "nolan", share_background_summary: false, check_against_career_history: false }), "plain");
  created.push(plain.id);
  ok(codeOf(() => debriefView(plain.id)) === "not_debrief", "GET /debrief on an interview: 409 not_debrief");
  ok(codeOf(() => debriefView("20990101-000000-0000")) === "not_found", "GET /debrief on a missing id: 404 not_found");
}

// ===================== 2. Composed Phonic config (G16 privacy) =====================
console.log("\n# 2. Composed Phonic config (G16 privacy)");
{
  const D = getSession(created[0])!;
  const stub = readJsonArtifact<Plan>(D.id, "plan.json")!;
  // A poisoned plan and input: nothing from them may reach Phonic. The debrief composer reads neither.
  const poisoned: Plan = {
    ...stub,
    role_brief: "ROLEBRIEF-SENTINEL Northwind runs billing.",
    candidate_snapshot: "SNAPSHOT-SENTINEL eight years in B2B.",
    interviewer_context: "CONTEXT-SENTINEL notes.",
    handoff: {
      from_session_id: D.id, from_name: "Dana Reyes", from_title: "Director", from_round: "recruiter", from_date: "2026-11-20",
      note: "HANDOFF-SENTINEL he led billing.", summary: "", covered: [], claims: [], open_questions: [], shared: true, dropped: 0,
    },
    case_facts: "CASE-SENTINEL facts.",
    boosted_keywords: ["KEYWORD-SENTINEL", "Zebra"],
  };
  const poisonedSession: Session = { ...D, input: { ...D.input, jd_text: "JDTEXT-SENTINEL Requirements: five years.", interviewer_notes: "NOTES-SENTINEL" } };
  const BANNED = ["Zebra", TITLE, "McTestface", "ROLEBRIEF-SENTINEL", "SNAPSHOT-SENTINEL", "CONTEXT-SENTINEL", "HANDOFF-SENTINEL",
    "CASE-SENTINEL", "KEYWORD-SENTINEL", "JDTEXT-SENTINEL", "NOTES-SENTINEL", "Role brief", "Candidate background", "Handoff from",
    "Job description", "What you know going in"];
  let combos = 0;
  const hits: string[] = [];
  const bad: string[] = [];
  for (const [label, sess, plan] of [["stub", D, stub], ["poisoned", poisonedSession, poisoned]] as const) {
    for (const mode of MODES) for (const bg of [true, false]) {
      combos++;
      const c = composeConversation(sess, plan, mode, { includeBackground: bg });
      const all = JSON.stringify(c) + JSON.stringify(buildWebConfig(sess, c)) + JSON.stringify(buildOutboundConfig(sess, c));
      for (const b of BANNED) if (all.includes(b)) hits.push(`${label}/${mode}/${b.slice(0, 12)}`);
      if (c.max_conversation_duration_sec !== 900) bad.push(`${label}/${mode}: duration ${c.max_conversation_duration_sec}`);
      if (c.turn_taking !== "very_patient") bad.push(`${label}/${mode}: turn_taking ${c.turn_taking}`);
      if (c.system_prompt.length > 8000 || c.system_prompt.includes("{{")) bad.push(`${label}/${mode}: size or {{`);
      if (!c.system_prompt.includes("debrief partner") || !c.system_prompt.includes(DEBRIEF_FIRST_QUESTION) || !c.system_prompt.includes("Never ask for anyone's name")) bad.push(`${label}/${mode}: skeleton`);
      if (!c.system_prompt.includes(COMPANY) || !c.system_prompt.includes(ROLE) || !c.system_prompt.includes("hiring manager interview") || !c.system_prompt.includes("Testy")) bad.push(`${label}/${mode}: allowed facts missing`);
      if (!c.boosted_keywords.every((k) => k === COMPANY || k === "Testy")) bad.push(`${label}/${mode}: keywords`);
      if (c.system_prompt !== composeSystemPrompt(sess, plan, mode) || c.welcome_message !== welcomeMessage(sess, plan, mode)) bad.push(`${label}/${mode}: dispatch`);
      if (/great answer|well done|you should|I'd suggest|next time/i.test(c.system_prompt + c.welcome_message)) bad.push(`${label}/${mode}: coaching words`);
    }
  }
  ok(hits.length === 0, "prompt, welcome, keywords, WS config and outbound config hold no interviewer title, surname, brief, background, handoff, notes, keywords or JD", hits.slice(0, 6).join(", ") || `${combos} configs`);
  ok(bad.length === 0, "every mode: 900 s, very_patient, <= 8,000 chars, no {{, the debrief skeleton, only company / role / round / first name, dispatch, no coaching words", bad.slice(0, 4).join("; ") || `${combos} configs`);
  const web = composeConversation(D, stub, "web");
  ok(web.welcome_message === `Hi Testy, how did the hiring manager interview with ${COMPANY} go? Let's capture it while it's fresh.`, "web welcome: the gate's opening line");
  ok(composeConversation(D, stub, "call_in").welcome_message === "Hi, this is your debrief partner. Is this Testy?", "call_in keeps the who-is-calling check");
  ok(eq(web.time_checks.map((t) => t.at_sec), [300, 480, 600]) && eq(web.time_checks, DEBRIEF_TIME_CHECKS), "time messages at 5, 8 and 10 minutes");

  const realAi: Session = { ...D, input: { ...D.input, round: "ai_screen" }, debrief: { ...D.debrief!, real_round: "ai_screen" } };
  const ai = composeConversation(realAi, stub, "web");
  ok(ai.system_prompt.includes("debrief partner") && !ai.system_prompt.includes("You are an AI interviewer") && ai.welcome_message.includes("AI screen"),
    "a debrief of a real AI screen composes the debrief prompt, not the AI-screen one");
  const evil: Session = { ...D, input: { ...D.input, company: "Acme {{evil}}", role: "PM }}" } };
  const ce = composeConversation(evil, stub, "call_me");
  ok(!ce.system_prompt.includes("{{") && !ce.welcome_message.includes("{{") && !ce.system_prompt.includes("}}"), "company and role are sanitised for {{ }}");
  const anon = (config as { candidateName: string }).candidateName;
  (config as { candidateName: string }).candidateName = "there";
  const ca = composeConversation(D, stub, "web");
  ok(ca.welcome_message.startsWith("Hi, how did the") && ca.system_prompt.includes("debrief partner for the candidate"), "unset candidate name: no-name forms");
  (config as { candidateName: string }).candidateName = anon;

  // Interviews are untouched by the dispatch: debrief absent or null composes the same.
  const iv: Session = { ...D, debrief: undefined, input: { ...D.input, round: "hiring_manager" } };
  const ivPlan: Plan = { ...poisoned, handoff: null };
  const a = JSON.stringify(composeConversation(iv, ivPlan, "web"));
  const b = JSON.stringify(composeConversation({ ...iv, debrief: null }, ivPlan, "web"));
  ok(a === b && a.includes("ROLEBRIEF-SENTINEL") && !a.includes("debrief partner"), "a non-debrief session composes the interview prompt (debrief absent = null)");
}

// ===================== 3. Notes verify rules =====================
console.log("\n# 3. Notes verify rules");
{
  const v = verifyDebrief(RAW, TURNS, null, true);
  const qs = v.body.questions;
  ok(qs.length === 3 && v.checked === 8 && v.removed === 3, "3 of 5 questions and 2 of 3 facts kept; 8 checked, 3 removed", `${qs.length} kept, ${v.checked}/${v.removed}`);
  ok(!qs.some((q) => q.text.includes("pricing launch")), "a quote not in the cited turn drops the question");
  ok(!qs.some((q) => q.recap_turn_idx === 8), "a question citing a Partner turn is dropped");
  const pay = qs.find((q) => q.text === Q_PAY);
  ok(!!pay && pay.private === true, "a question recalled in a pay turn is kept and marked private");
  ok(qs.filter((q) => q.private).length === 1 && qs.find((q) => q.text === Q_WEAK)?.private === false, "the other questions are not private");
  const good = qs.find((q) => q.text === Q_GOOD)!;
  ok(good.better_outline.length === DEBRIEF_MAX_OUTLINE && good.better_outline.some((b) => b.includes("[add your real number]")) && !good.better_outline.some((b) => b.includes("73")),
    "outline capped at 5; a number in no source becomes the placeholder", `${good.better_outline.length} bullets`);
  ok(good.facts_used.length === 1 && good.facts_used[0].source === "transcript", "career-history facts dropped when the check is off");
  ok(qs.every((q) => quoteMatches(q.quote, TURNS.find((t) => t.idx === q.recap_turn_idx)!.text)), "every kept quote matches its Candidate turn");
  ok(v.body.process_facts.length === 2 && v.body.follow_up_points.length === DEBRIEF_MAX_POINTS && v.body.next_round?.focus.length === DEBRIEF_MAX_FOCUS && v.body.next_round?.likely_round === "product_sense",
    "facts verified; follow-up points capped at 3; focus capped at 3; likely round kept");

  const many: DebriefRaw = {
    ...RAW,
    questions: Array.from({ length: 20 }, () => RAW.questions[0]),
    process_facts: Array.from({ length: 11 }, () => RAW.process_facts[0]),
  };
  const vm = verifyDebrief(many, TURNS, null, true);
  ok(vm.body.questions.length === DEBRIEF_MAX_QUESTIONS && vm.body.process_facts.length === DEBRIEF_MAX_FACTS && vm.removed === 0, "caps: 15 questions, 8 facts; caps are not removals");

  const short = TURNS.slice(0, 4);
  const vs = verifyDebrief({ ...RAW, questions: [rq(Q_GOOD, 3, "walk her through a platform product I owned end to end", "solid")] }, short, null, false);
  ok(vs.body.questions[0]?.status === "unsure", "under the signal floor every status is unsure");

  const prompt = buildDebriefPrompt({ ...getSession(created[0])! }, getSession(created[0])!.debrief!, TURNS, null, true, null);
  ok(prompt.includes("based on the recap") && prompt.includes("Never quote the Partner") && prompt.includes("Partner:") && prompt.includes("Candidate:"),
    "notes prompt: recap framing, Partner / Candidate labels, quote rule", `${prompt.length} chars`);
  const keys = Object.keys(DebriefRaw.shape);
  ok(keys.every((k) => Object.prototype.hasOwnProperty.call(DEBRIEF_FIELD_LABELS, k)), "DEBRIEF_FIELD_LABELS covers every field of the notes schema", keys.join(","));
  ok(eq(DEBRIEF_STEPS.map((s) => s.key), ["transcript", "delivery", "write", "verify", "save"]), "DEBRIEF_STEPS: transcript, delivery, write, verify, save");
}

// ===================== 4. runDebrief and finishDebrief =====================
console.log("\n# 4. runDebrief and finishDebrief (injected model)");
{
  const D = getSession(created[0])!;
  let calls = 0;
  const r = await runDebrief(D, TURNS, { complete: async () => { calls++; return RAW; } });
  ok(calls === 1 && DebriefSchema.safeParse(r.debrief).success && r.debrief.enough_signal && r.debrief.removed_count === 3 && !r.debrief.career_checked,
    "one call; result parses as Debrief; enough_signal; removed 3; career not checked", `${r.stats.prompt_chars} prompt chars`);
  ok(r.markdown.includes("based on your recap") && r.markdown.includes("Delete from Phonic") && r.markdown.includes("never used to plan practice"),
    "debrief.md: 'based on your recap', the Phonic line, the private label");

  const mostlyBad: DebriefRaw = { ...RAW, questions: [RAW.questions[0], RAW.questions[2], RAW.questions[3], RAW.questions[2]], process_facts: [] };
  let calls2 = 0;
  const r2 = await runDebrief(D, TURNS, { complete: async () => { calls2++; return calls2 === 1 ? mostlyBad : RAW; } });
  ok(calls2 === 2 && r2.stats.llm_calls === 2 && r2.debrief.questions.length === 3, "more than half the quotes fail -> one retry; the better try is kept");

  let calls3 = 0;
  const shortRaw: DebriefRaw = { ...RAW, questions: [rq(Q_GOOD, 3, "walk her through a platform product I owned end to end", "solid")], process_facts: [] };
  const r3 = await runDebrief(D, TURNS.slice(0, 4), { complete: async () => { calls3++; return shortRaw; } });
  ok(calls3 === 1 && r3.debrief.enough_signal === false && r3.markdown.includes("Too short to debrief"), "under the floor: enough_signal false, 'Too short to debrief'");

  let calls4 = 0;
  const r4 = await runDebrief(D, TURNS.filter((t) => t.role === "assistant"), { complete: async () => { calls4++; return RAW; } });
  ok(calls4 === 0 && !r4.debrief.enough_signal && r4.debrief.questions.length === 0, "no Candidate turns: no model call, an empty debrief");

  await finishDebrief(D, TURNS, (fn) => fn(), { complete: async () => RAW });
  const after = getSession(D.id)!;
  const saved = DebriefSchema.safeParse(readJsonArtifact<unknown>(D.id, "debrief.json"));
  ok(after.status === "done" && after.outcome === null && after.error === null && saved.success && (readTextArtifact(D.id, "debrief.md") ?? "").startsWith("# Debrief:"),
    "finishDebrief writes debrief.json and debrief.md, status done, outcome null");
  const view = debriefView(D.id);
  ok(view.spec.interviewer_title === TITLE && !!view.debrief && !!view.markdown, "debriefView returns the spec, the debrief and the markdown");
  const plainId = created[2];
  let threw = "";
  try { await finishDebrief(getSession(plainId)!, TURNS, (fn) => fn(), { complete: async () => RAW }); } catch (e) { threw = (e as Error).message; }
  ok(!!threw && !readTextArtifact(plainId, "debrief.json"), "finishDebrief throws on a session without debrief and writes nothing");
}

// ===================== 5. Planner history (G16, G17) =====================
console.log("\n# 5. Planner history");

/** practiceHistory exactly as before feature 8a (the legacy loop), for the no-debrief comparison. */
function legacyPracticeHistory(current: Session): PracticeHistory | null {
  const items: PracticeHistory["items"] = [];
  const asked: string[] = [];
  const seen = new Set<string>();
  const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
  for (const li of listSessions()) {
    if (li.drill_of || li.id === current.id || li.created_at >= current.created_at) continue;
    const s = getSession(li.id);
    if (!s) continue;
    const plan = readJsonArtifact<Plan>(s.id, "plan.json");
    if (plan?.questions && sameTarget(current, s)) {
      for (const q of plan.questions) {
        const k = norm(q.text);
        if (k && !seen.has(k) && asked.length < 10) { seen.add(k); asked.push(q.text.trim()); }
      }
    }
    if (s.status !== "done" || items.length >= 3) continue;
    const parsed = FeedbackSchema.safeParse(readJsonArtifact<unknown>(s.id, "feedback.json"));
    if (!parsed.success || !parsed.data.enough_signal) continue;
    for (const imp of parsed.data.improvements) {
      if (items.length >= 3) break;
      const asked_as = imp.question_id ? plan?.questions?.find((q) => q.id === imp.question_id)?.text.trim() ?? null : null;
      items.push({ problem: imp.problem.trim(), change: imp.change.trim(), asked_as });
    }
  }
  return items.length || asked.length ? { items, asked_before: asked } : null;
}

{
  const D = getSession(created[0])!;   // done, with debrief.json from section 4
  const input = (company: string) => SetupInput.parse({ company, role: ROLE, round: "hiring_manager", difficulty: "realistic", length_min: 10, voice_id: "nolan", share_background_summary: false, check_against_career_history: false });
  const longTurns: Turn[] = TURNS.map((t) => ({ ...t, role: t.idx % 2 ? "user" : "assistant" }));
  const practicePlan = (text: string): Plan => ({
    ...buildDebriefPlan(input(COMPANY)), interviewer: { name: "Dana Reyes", title: "Director of Product" },
    questions: [{ id: "q1", priority: "core", text, intent: "Roadmap: how they decide.", jd_requirement: null, follow_ups: ["What did you decide?"], alternate: null }],
  });
  const fb = (problem: string): Feedback => ({
    enough_signal: true, overall: { read: "x", outcome: "borderline", reason: "x" }, went_well: [], gaps: [],
    improvements: [{ question_id: "q1", turn_idx: 1, problem, change: "Practice change.", better_outline: [], facts_used: [] }],
    accuracy: [], asked_questions: false, next_practice: { drills: [], suggested_setup: "" },
  });
  const mkPractice = (company: string, qText: string, problem: string): string => {
    const s = createSession(input(company), `Practice · ${company}`);
    created.push(s.id);
    writeArtifact(s.id, "plan.json", practicePlan(qText));
    writeArtifact(s.id, "transcript.json", longTurns);
    writeArtifact(s.id, "feedback.json", fb(problem));
    updateSession(s.id, { status: "done", transcript_source: "phonic" });
    return s.id;
  };
  // D (created first) is older than these; the practice sessions, then the current ones.
  writeArtifact(D.id, "transcript.json", longTurns);
  updateSession(D.id, { transcript_source: "phonic" });
  await pause();
  const P = mkPractice(COMPANY, "Tell me about your roadmap process for the platform team?", "Practice problem one.");
  await pause();
  const P2 = mkPractice("Contoso Widgets", "Tell me how you run discovery with customers?", "Practice problem two.");
  await pause();
  const C = createSession(input(COMPANY), "Current Northwind");
  created.push(C.id);
  const C2 = createSession(input("Contoso Widgets"), "Current Contoso");
  created.push(C2.id);

  const d = DebriefSchema.parse(readJsonArtifact<unknown>(D.id, "debrief.json"));
  const pub = d.questions.filter((q) => !q.private).map((q) => q.text);
  const h = practiceHistory(getSession(C.id)!);
  const asked = h?.asked_before ?? [];
  ok(eq(asked.slice(0, pub.length), pub) && asked.includes("Tell me about your roadmap process for the platform team?"),
    "real questions first in asked_before (debrief order), then practice questions", `${asked.length} asked_before`);
  ok(h?.items[0]?.asked_as === Q_WEAK && h.items[0].problem.startsWith("From your recap") && h.items.some((i) => i.problem === "Practice problem one."),
    "the weak real question is first in items, practice items follow", `${h?.items.length ?? 0} items`);
  ok(!asked.includes(Q_PAY) && !(h?.items ?? []).some((i) => i.asked_as === Q_PAY || i.problem.includes("salary")), "a private question is in neither asked_before nor items");
  ok(!asked.includes(DEBRIEF_FIRST_QUESTION), "the debrief's stub question is nowhere");
  ok(asked.length <= 10 && (h?.items.length ?? 0) <= 3, "caps of 10 and 3 hold");
  const histJson = JSON.stringify(h);
  ok(!histJson.includes("Zebra") && !histJson.includes("salary"), "the history holds no interviewer title and no pay text");
  const cs = getSession(C.id)!;
  const pp = buildPlannerPrompt(cs, resolveJob(cs.input), null, null, h);
  ok(!pp.includes("Zebra") && !pp.includes(Q_PAY) && pp.includes(Q_WEAK), "the planner prompt carries the real question, never the title or the private question");
  ok(eq(practiceHistory(getSession(C2.id)!), legacyPracticeHistory(getSession(C2.id)!)), "a job with no debrief: practiceHistory equals the legacy result");
  ok(!eq(h, legacyPracticeHistory(cs)), "a job with a debrief differs from the legacy result (sanity)");

  // A debrief of an earlier job that is not done yet contributes nothing.
  updateSession(D.id, { status: "analyzing" });
  ok(eq(practiceHistory(getSession(C.id)!)?.asked_before.slice(0, 1), ["Tell me about your roadmap process for the platform team?"]), "an unfinished debrief contributes nothing");
  updateSession(D.id, { status: "done" });

  // ===================== 6. Code that assumes an interview skips debriefs =====================
  console.log("\n# 6. Progress and chaining skip debriefs");
  const prog = buildProgress();
  ok(!prog.sessions.some((s) => s.id === D.id) && prog.sessions.some((s) => s.id === P), "buildProgress lists the practice session, not the debrief", `${prog.sessions.length} sessions`);
  const cands = chainCandidates({ company: COMPANY });
  ok(!cands.some((c) => c.id === D.id) && cands.some((c) => c.id === P), "chainCandidates lists the practice session, not the debrief (same transcript)", `${cands.length} candidates`);
  ok(codeOf(() => assertChainable(D.id, { company: COMPANY })) === "not_chainable", "a done debrief is not chainable: 409 not_chainable");
  ok(P2.length > 0, "fixture sessions created", `${created.length}`);
}

// ===================== 7. History guard untouched =====================
console.log("\n# 7. History guard");
{
  ok(HISTORY_GUARD_RE.source === String.raw`\b(last time|previous(ly)? (session|interview|attempt|answer)|earlier (session|interview)|practice session|struggled|weak(ness)?)\b`,
    "HISTORY_GUARD_RE unchanged");
  ok(historyGuardHit({ ...buildDebriefPlan(getSession(created[0])!.input), questions: [{ id: "q1", priority: "core", text: "Last time you struggled. Why?", intent: "x: y", jd_requirement: null, follow_ups: ["z?"], alternate: null }] }),
    "historyGuardHit still catches history words");
}

// ===================== --real: one Claude notes pass (no Phonic) =====================
if (process.argv.includes("--real")) {
  console.log("\n# Real notes pass (claude -p, no Phonic)");
  const D = getSession(created[0])!;
  try {
    const r = await runDebrief(D, TURNS);
    const dq = r.debrief.questions;
    const quotesOk = dq.every((q) => quoteMatches(q.quote, TURNS.find((t) => t.idx === q.recap_turn_idx && t.role === "user")?.text ?? ""))
      && r.debrief.process_facts.every((f) => quoteMatches(f.quote, TURNS.find((t) => t.idx === f.turn_idx && t.role === "user")?.text ?? ""));
    console.log(`      ms=${r.stats.ms} calls=${r.stats.llm_calls} prompt_chars=${r.stats.prompt_chars} questions=${dq.length} statuses=${dq.map((q) => q.status).join(",")} private=${dq.filter((q) => q.private).length} facts=${r.debrief.process_facts.length} points=${r.debrief.follow_up_points.length} next=${r.debrief.next_round?.likely_round ?? "null"} checked=${r.stats.checked} removed=${r.stats.removed} scrubbed=${r.stats.scrubbed}`);
    ok(DebriefSchema.safeParse(r.debrief).success && dq.length >= 3 && quotesOk, "Debrief parses; at least 3 questions; every kept quote verifies");
    ok(r.stats.removed * 2 <= Math.max(1, r.stats.checked), "at most half the quotes dropped");
    const payQ = dq.filter((q) => /salary/i.test(q.text) || q.recap_turn_idx === 11);
    ok(payQ.every((q) => q.private), "a recalled pay question, if listed, is private", `${payQ.length} listed`);
    ok(dq.some((q) => q.status === "weak" || q.status === "unsure"), "the vague prioritisation answer is not read as solid");
  } catch (e) {
    ok(false, "notes pass ran", (e as Error).message.slice(0, 160));
  }
}

// ---------- Cleanup ----------
for (const id of created) deleteSessionDir(id);
ok(created.every((id) => getSession(id) === null), "temporary sessions deleted", `${created.length}`);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(fails ? `\n${fails} check(s) FAILED` : "\nall debrief checks passed");
process.exit(fails ? 1 : 0);
