// pnpm exec tsx scripts/check-ai-screen.ts [--real | --real-plan]: offline checks for the AI-screen rehearsal round
// (docs/plans/competitor-features.md feature 7, Gate G3, G9, G10, G11, G12, G13).
// --real: one runFeedback call (claude -p, no Phonic) on an invented AI-screen transcript.
// --real-plan: one runPlanner call (claude -p, no Phonic) on an invented AI-screen job description.
// Prints PASS/FAIL, ids and counts only: never prompt, transcript or quote text. Writes nothing, except two temporary
// sessions in section 5 (created and deleted in the same run) to test chain eligibility through the real store.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { Feedback as FeedbackSchema, Plan as PlanSchema, SetupInput } from "../server/types.ts";
import type { Feedback, LevelRead, MinQual, Plan, PlannerOutput, Session, SessionMode, Turn } from "../server/types.ts";
import { createSession, deleteSessionDir, getSession, listSessions, readJsonArtifact, updateSession, writeArtifact } from "../server/store.ts";
import { ROUNDS } from "../server/rounds.ts";
import {
  AI_SCREEN_CONSENT, aiScreenWelcomeMessage, composeConversation, composeSystemPrompt, DIFFICULTY_RULES, PROMPT_BUDGET, roundPhrase,
  welcomeMessage,
} from "../server/prompt.ts";
import {
  AI_SCREEN_INTERVIEWER, AiScreenPlannerOutput, buildPlannerPrompt, cleanMinQuals, MIN_QUALS_MAX, PLANNER_FIELD_LABELS,
  postProcessForCheck, resolveJob, runPlanner, shrinkToFit,
} from "../server/planner.ts";
import {
  buildFeedbackPrompt, computeDelivery, feedbackLlmSchema, quoteMatches, renderFeedbackMarkdown, runFeedback, SCREEN_CAPTION, SCREEN_RULE,
  screenReportField, verify, type ScreenReportRaw,
} from "../server/feedback.ts";
import { assertChainable } from "../server/handoff.ts";
import { FEEDBACK_FIELD_LABELS } from "../server/jobs.ts";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REAL = process.argv.includes("--real");
const REAL_PLAN = process.argv.includes("--real-plan");
const MODES: SessionMode[] = ["web", "call_me", "call_in"];
let fails = 0;
function ok(cond: boolean, label: string, extra = ""): void {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
  if (!cond) fails++;
}
const note = (s: string) => console.log(`NOTE  ${s}`);
const readFixture = <T>(name: string): T => JSON.parse(fs.readFileSync(path.join(repo, "data/fixtures", name), "utf8")) as T;
const count = (hay: string, needle: string) => hay.split(needle).length - 1;

const fx = readFixture<{ session: Session; plan: Plan; turns: Turn[] }>("progress-feedback.json");
const asRound = (s: Session, round: Session["input"]["round"], extra: Partial<Session["input"]> = {}): Session =>
  ({ ...s, input: { ...s.input, round, ...extra } });
const QUALS: MinQual[] = [
  { requirement: "five or more years of product management experience", jd_quote: "5+ years of product management experience" },
  { requirement: "authorization to work in Canada", jd_quote: "Authorized to work in Canada" },
  { requirement: "the ability to work hybrid from Toronto three days a week", jd_quote: "Hybrid, three days a week in our Toronto office" },
];

// ===================== 1. Round entry =====================
console.log("\n# 1. ROUNDS.ai_screen");
{
  const r = ROUNDS.ai_screen;
  ok(r.label === "AI screen" && !/hirevue|chakra/i.test(r.label + r.rubric), 'label "AI screen", no vendor names in label or rubric');
  ok(r.turn_taking === "patient" && r.turn_taking_web === "patient" && r.has_case === false, "turn_taking patient (phone and web), has_case false");
  ok(r.rubric.split("\n").length === 5 && /question asked first/i.test(r.rubric) && /must-have/i.test(r.rubric) && /two minutes/i.test(r.rubric) && /question about the role/i.test(r.rubric),
    "rubric: answer first, evidence per topic, must-haves, under two minutes, a real question");
  ok(roundPhrase("AI screen") === "AI screen" && roundPhrase("Hiring manager interview") === "hiring manager interview"
    && roundPhrase("Recruiter screen") === "recruiter screen" && roundPhrase("Behavioral") === "behavioral interview"
    && roundPhrase("Product sense") === "product sense interview", 'roundPhrase keeps "AI"; older labels unchanged');
}

// ===================== 2. Interviewer prompt =====================
console.log("\n# 2. Interviewer prompt (G10)");
const aiSession = asRound(fx.session, "ai_screen", { length_min: 10 });
const aiPlan: Plan = { ...fx.plan, interviewer: { ...AI_SCREEN_INTERVIEWER }, questions: fx.plan.questions.filter((q) => q.priority === "core"), min_quals: QUALS };
{
  let named = true, consentWeb = true, consentPhone = true, listed = true, noDiff = true, braces = true, oneFu = true, same = true, tt = true, noBase = true;
  for (const m of MODES) {
    const sp = composeSystemPrompt(aiSession, aiPlan, m);
    const w = welcomeMessage(aiSession, aiPlan, m);
    const c = composeConversation(aiSession, aiPlan, m);
    if (!sp.includes("You are an AI interviewer") || !w.includes("AI interviewer")) named = false;
    if (m === "web" && !(w.endsWith(AI_SCREEN_CONSENT) && w.includes("recorded") && sp.includes(`asked: "${AI_SCREEN_CONSENT}"`))) consentWeb = false;
    if (m !== "web" && !(sp.includes(`When they confirm, say: "${AI_SCREEN_CONSENT}"`) && !w.includes(AI_SCREEN_CONSENT))) consentPhone = false;
    const step = sp.split("\n").findIndex((l) => /^\d\. Must-haves: /.test(l));
    const lines = sp.split("\n");
    if (step < 0 || !lines[step].includes('"Just to confirm, do you have <requirement>?"')
      || !QUALS.every((q, i) => lines[step + 1 + i] === `   - ${q.requirement}`)) listed = false;
    if (Object.values(DIFFICULTY_RULES).some((d) => sp.includes(d))) noDiff = false;
    if (sp.includes("{{") || w.includes("{{")) braces = false;
    if (aiPlan.questions.some((q) => q.follow_ups.length > 1 && sp.includes(q.follow_ups.slice(0, 2).join(" | ")))) oneFu = false;
    if (c.system_prompt !== sp || c.welcome_message !== w) same = false;
    if (c.turn_taking !== "patient") tt = false;
    if (sp.includes("that you are an AI practice tool") || sp.includes("How you probe\n- If an answer is vague")) noBase = false;
  }
  ok(named, "every mode: the prompt and the welcome name an AI interviewer");
  ok(consentWeb, "web: the welcome ends with the consent sentence and says it is recorded; step 1 refers to it");
  ok(consentPhone, "call_me, call_in: the consent sentence is the first step after the identity check, not the welcome");
  ok(listed, "every mode: the confirm step lists each min_quals requirement, in order");
  ok(noDiff, "no difficulty line in any mode (all three difficulties checked)");
  ok(braces, "no {{ in any prompt or welcome");
  ok(oneFu, "at most one follow-up per topic is shown");
  ok(same, "composeConversation uses the dispatched prompt and welcome");
  ok(tt, "turn_taking is patient in every mode");
  ok(noBase, "the base skeleton (AI-practice-tool rule, two-follow-up probe) is not used");
  const ph = composeSystemPrompt(aiSession, aiPlan, "call_in");
  ok(ph.includes("go straight to the must-have confirmations, then candidate questions"), "phone clock line: must-haves before candidate questions");
  ok(ph.includes('"Do you have any questions for me about the role or the team?"') && ph.includes("Answer up to two briefly"), "candidate questions: up to two, worded so the notes' Q&A detection sees them");
  ok(ph.includes('"Thank you. The hiring team will review and follow up."'), "close: the hiring team will review and follow up");
  const tc = composeConversation(aiSession, aiPlan, "web").time_checks;
  ok(tc.length === 3 && tc[1].message.includes("must-have confirmations") && tc[2].message.includes("hiring team will review"), "time checks: 80% mentions the must-haves, 100% the close");

  const none: Plan = { ...aiPlan, min_quals: [] };
  const absent: Plan = { ...aiPlan };
  delete absent.min_quals;
  ok(MODES.every((m) => [none, absent].every((p) => {
    const sp = composeSystemPrompt(aiSession, p, m);
    return !sp.includes("Just to confirm") && !sp.includes("Must-haves") && !sp.includes("quick confirmations") && !sp.includes("must-have confirmations");
  })), "empty or absent min_quals: no confirm step and no mention of confirmations");
  ok(!composeConversation(aiSession, none, "web").time_checks[1].message.includes("must-have"), "empty min_quals: time check has no must-have line");

  const withHandoff: Plan = { ...aiPlan, handoff: { from_session_id: "20261120-100000-abcd", from_name: "Priya Raman", from_title: "Recruiter", from_round: "recruiter", from_date: "2026-11-20", note: "A note that must never appear.", summary: "", covered: [], claims: [], open_questions: [], shared: true, dropped: 0 } };
  ok(MODES.every((m) => !composeSystemPrompt(aiSession, withHandoff, m).includes("Handoff from")), "a handoff on the plan is never composed (G11)");
  const braced: Plan = { ...aiPlan, role_brief: "The team {{secret}} ships.", min_quals: [{ requirement: "a {{var}} credential", jd_quote: "x" }] };
  ok(MODES.every((m) => !composeSystemPrompt(aiSession, braced, m).includes("{{")), "braces in the brief or a requirement are sanitised");

  // Maximum fixture: 30 minutes, longest fields, 7 core + 2 optional (legacy) questions, 4 requirements of 80 characters.
  const fill = (unit: string, n: number) => (unit + " ").repeat(Math.ceil(n / (unit.length + 1))).slice(0, n).trim();
  const q = (i: number, priority: "core" | "optional") => ({
    id: `q${i}`, priority,
    text: `Tell me about a time you led platform change number ${i} across several teams with competing priorities and a fixed deadline.`,
    intent: `Platform leadership: names the conflict, own decisions and the measurable result for change ${i}.`,
    jd_requirement: null,
    follow_ups: ["What did you personally decide when the scope changed?", "Who disagreed?", "How did you measure it?"],
    alternate: "Tell me about a smaller internal tool you improved for another team.",
  });
  const maxPlan: Plan = {
    interviewer: { ...AI_SCREEN_INTERVIEWER },
    role_brief: fill("The platform team owns billing APIs that every product team builds on.", 1500),
    candidate_snapshot: fill("Leads the platform team at Acme Cloud and owns the shared billing API.", 1200),
    interviewer_context: fill("You care about how the candidate works with finance on billing changes.", 300),
    questions: [...Array.from({ length: 7 }, (_, i) => q(i + 1, "core")), q(8, "optional"), q(9, "optional")],
    case_facts: null, boosted_keywords: ["Northwind"], basis: "company_role",
    min_quals: Array.from({ length: 4 }, (_, i) => ({ requirement: fill(`requirement ${i} with a long spoken form`, 80), jd_quote: "x" })),
  };
  const maxSession = asRound(aiSession, "ai_screen", { length_min: 30, share_background_summary: true });
  let rawNote = "";
  try { rawNote = `compose alone ${composeSystemPrompt(maxSession, maxPlan, "call_in").length} chars`; } catch { rawNote = "compose alone throws (as the base prompt does)"; }
  // The planner's path: shrinkToFit (measured on call_in, the longest mode), then compose.
  let maxLen = 0, threw = false, kept = 0;
  try {
    const shrunk = shrinkToFit(maxSession, maxPlan);
    kept = shrunk.questions.length;
    for (const m of MODES) for (const bg of [true, false]) maxLen = Math.max(maxLen, composeSystemPrompt(maxSession, shrunk, m, { includeBackground: bg }).length);
    ok((shrunk.min_quals ?? []).length === 4 && composeSystemPrompt(maxSession, shrunk, "web").includes(`   - ${shrunk.min_quals![3].requirement}`), "after shrinking, all four must-haves are still in the confirm step");
  } catch { threw = true; }
  ok(!threw && maxLen <= PROMPT_BUDGET, "maximum fixture fits under 8,000 in every mode, with and without background", `${rawNote}; after shrinkToFit max ${maxLen} chars, ${kept} questions`);

  const anonW = aiScreenWelcomeMessage({ ...aiSession, input: { ...aiSession.input, company: undefined, role: undefined, topic: "pricing" } }, "web");
  ok(anonW.includes("for a practice screen on pricing") && anonW.endsWith(AI_SCREEN_CONSENT), "topic-only welcome still introduces the AI and asks consent");
}

// ===================== 3. Other rounds unaffected =====================
console.log("\n# 3. Other rounds (byte-identical prompts are pinned by pnpm check:chaining)");
{
  let base = true;
  for (const r of ["recruiter", "hiring_manager", "behavioral", "product_sense", "technical"] as const) {
    const s = asRound(fx.session, r);
    for (const m of MODES) {
      const sp = composeSystemPrompt(s, aiPlan, m);
      const w = welcomeMessage(s, aiPlan, m);
      if (sp.includes("You are an AI interviewer") || sp.includes("Just to confirm") || w.includes(AI_SCREEN_CONSENT)
        || !sp.includes("that you are an AI practice tool")) base = false;
    }
  }
  ok(base, "five other rounds: base skeleton, no AI-screen text even with min_quals on the plan");
}

// ===================== 4. Planner =====================
console.log("\n# 4. Planner (G9)");
{
  const JD = [
    "Senior Product Manager, Platform at Northwind Payments.",
    "Requirements:",
    "- 5+ years of product management experience",
    "- Authorized to work in Canada",
    "- Hybrid, three days a week in our Toronto office",
    "- Experience with payments or billing APIs",
    "- Strong written communication",
    "Compensation: base salary range of 160,000 to 190,000 plus equity",
    "Nice to have: experience with Kafka",
  ].join("\n");
  const items: MinQual[] = [
    { requirement: "five or more years of product management experience", jd_quote: "5+ years of product management experience" },
    { requirement: "Do you have authorization to work in Canada?", jd_quote: "Authorized to work in Canada" },
    { requirement: "a salary expectation within our range", jd_quote: "base salary range of 160,000 to 190,000" },
    { requirement: "comfort with equity-heavy pay", jd_quote: "Hybrid, three days a week in our Toronto office" },
    { requirement: "a deep love of distributed systems", jd_quote: "Deep love of distributed systems" },
    { requirement: "the ability to work hybrid from Toronto three days a week", jd_quote: "Hybrid, three days a week in our Toronto office" },
    { requirement: "five or more years of product management experience", jd_quote: "5+ years of product management experience" },
    { requirement: "x".repeat(81), jd_quote: "Strong written communication" },
    { requirement: "experience with payments or billing APIs", jd_quote: "- Experience with payments or billing APIs" },
    { requirement: "strong written communication", jd_quote: "Strong written communication" },
  ];
  const r = cleanMinQuals(items, JD);
  const reqs = r.kept.map((k) => k.requirement);
  ok(r.kept.length === MIN_QUALS_MAX && r.dropped === items.length - MIN_QUALS_MAX, "at most four kept; the rest counted as dropped", `${r.kept.length} kept, ${r.dropped} dropped`);
  ok(reqs[0] === items[0].requirement && reqs[1] === "authorization to work in Canada", 'kept in order; a "Do you have …?" wrapper is stripped');
  ok(reqs.includes("the ability to work hybrid from Toronto three days a week"), "work authorisation and location are kept (the owner's default)");
  ok(!reqs.some((x) => /salary|equity|\bpay\b/i.test(x)) && !r.kept.some((k) => /salary/i.test(k.jd_quote)), "an item naming pay (in the requirement or the quote) is dropped");
  ok(!reqs.includes("a deep love of distributed systems"), "an item whose jd_quote is not in the JD is dropped");
  ok(reqs.filter((x) => x === items[0].requirement).length === 1 && !reqs.some((x) => x.length > 80), "duplicates and requirements over 80 characters are dropped");
  ok(reqs[3] === "experience with payments or billing APIs" && !reqs.includes("strong written communication"), "the fifth valid item is dropped (cap 4)");
  ok(r.kept.every((k) => JD.toLowerCase().includes(k.jd_quote.replace(/^- /, "").toLowerCase())), "every kept jd_quote is a verbatim span of the JD");
  ok(cleanMinQuals(items, null).kept.length === 0, "no JD text: no must-haves");

  const raw = (mq: MinQual[]): PlannerOutput & { min_quals: MinQual[] } => ({
    interviewer: { name: "Dana Reyes", title: "Recruiter" },
    role_brief: "Brief.", candidate_snapshot: "", interviewer_context: "",
    questions: [1, 2, 3, 4, 5].map((i) => ({
      id: `x${i}`, priority: i <= 3 ? "core" as const : "optional" as const, text: `Question ${i}?`, intent: `Topic ${i}: shows evidence.`,
      jd_requirement: null, follow_ups: ["What did you personally do?", "How did you decide?", "What was the result?"], alternate: null,
    })),
    case_facts: null, boosted_keywords: [], basis: "jd", min_quals: mq,
  });
  const aiPlanSession = asRound(fx.session, "ai_screen", { length_min: 10, jd_text: JD });
  const p = postProcessForCheck(raw(items), aiPlanSession);
  ok(p.interviewer.name === AI_SCREEN_INTERVIEWER.name && p.interviewer.title === AI_SCREEN_INTERVIEWER.title, "interviewer is set in code; the planner's value is discarded");
  ok(p.questions.every((q) => q.follow_ups.length === 1) && !p.questions.some((q) => q.priority === "optional") && p.questions.length === 3, "one follow-up per question, no optional questions (budget 0)", `${p.questions.length} questions`);
  ok(p.min_quals?.length === 4 && PlanSchema.safeParse(p).success, "min_quals attached and the plan parses");
  const hm = postProcessForCheck(raw(items), asRound(fx.session, "hiring_manager", { length_min: 10, jd_text: JD }));
  ok(!("min_quals" in hm) && hm.interviewer.name === "Dana Reyes" && hm.questions.some((q) => q.follow_ups.length === 3) && hm.questions.some((q) => q.priority === "optional"),
    "hiring_manager: no min_quals key, planner interviewer kept, three follow-ups, optional kept");

  const job = resolveJob(aiPlanSession.input);
  const pp = buildPlannerPrompt(aiPlanSession, job, null, null, null, null);
  ok(pp.includes("- min_quals: the must-have requirements") && pp.includes("Never include pay") && pp.includes("work authorisation and location"), "AI-screen planner prompt asks for min_quals, excludes pay, includes work authorisation and location");
  ok(pp.includes(`"name": "${AI_SCREEN_INTERVIEWER.name}"`) && pp.includes("no optional ones") && pp.includes("follow_ups: exactly one") && !pp.includes("then 0 optional"), "fixed interviewer, no optional questions, one evidence follow-up");
  ok(!/hirevue/i.test(pp), "no vendor names in the planner prompt");
  const noJd = buildPlannerPrompt(asRound(fx.session, "ai_screen"), resolveJob(fx.session.input), null, null, null, null);
  ok(noJd.includes("- min_quals: [] (no job description was given"), "no JD: min_quals must be []");
  let clean = true;
  for (const rr of ["recruiter", "hiring_manager", "behavioral", "product_sense", "technical"] as const) {
    const s = asRound(fx.session, rr, { jd_text: JD });
    const t = buildPlannerPrompt(s, resolveJob(s.input), null, null, null, null);
    if (/min_quals|AI interviewer|automated first-round/i.test(t) || t.includes("no optional ones")) clean = false;
  }
  ok(clean, "five other rounds: no AI-screen text in the planner prompt");
  const js = (s: z.ZodType) => z.toJSONSchema(s, { io: "output" }) as { required?: string[]; properties?: Record<string, unknown> };
  ok((js(AiScreenPlannerOutput).required ?? []).includes("min_quals"), "AI-screen planner schema requires min_quals");
  ok(PLANNER_FIELD_LABELS.min_quals?.label === "Listing the must-have requirements" && PLANNER_FIELD_LABELS.min_quals.count === true, "planner field label for min_quals (count)");
}

// ===================== 5. No chaining (G11) =====================
console.log("\n# 5. No chaining");
{
  const input = { ...fx.session.input, round: "ai_screen" as const };
  const withParent = SetupInput.safeParse({ ...input, follow_up_of: "20261120-100000-abcd" });
  ok(!withParent.success && withParent.error.issues.some((i) => /AI screen cannot follow/.test(i.message)), "SetupInput refuses ai_screen with follow_up_of");
  ok(SetupInput.safeParse(input).success && SetupInput.safeParse({ ...fx.session.input, follow_up_of: "20261120-100000-abcd" }).success, "ai_screen alone and hiring_manager with follow_up_of still parse");

  const made: string[] = [];
  try {
    const mk = (round: Session["input"]["round"]) => {
      const s = createSession({ ...fx.session.input, round }, `check-ai-screen temp · ${round}`);
      made.push(s.id);
      writeArtifact(s.id, "plan.json", fx.plan);
      writeArtifact(s.id, "transcript.json", fx.turns);
      updateSession(s.id, { status: "done", transcript_source: "phonic" });
      return s.id;
    };
    const aiId = mk("ai_screen");
    const ctlId = mk("recruiter");
    const code = (id: string) => { try { assertChainable(id, { company: fx.session.input.company }); return "chainable"; } catch (e) { return (e as { code?: string }).code ?? "error"; } };
    ok(code(ctlId) === "chainable", "control: the same files under round recruiter are chainable");
    ok(code(aiId) === "not_chainable", "chainState refuses an AI-screen session (assertChainable -> not_chainable)", code(aiId));
  } finally {
    for (const id of made) deleteSessionDir(id);
    ok(made.every((id) => getSession(id) === null), "temporary sessions deleted", `${made.length}`);
  }
}

// ===================== 6. Notes prompt and schema (G12) =====================
console.log("\n# 6. Notes prompt and LLM schema");
const delivery = computeDelivery(fx.turns, fx.plan, { candidate_interruptions: null, interruptions_both_directions: null, call_minutes: null });
{
  const js = (chained: boolean, opts?: { level?: boolean; screen?: boolean }) =>
    z.toJSONSchema(feedbackLlmSchema(chained, opts), { io: "output" }) as { required?: string[]; properties?: Record<string, unknown> };
  const off = js(false);
  ok(!Object.keys(off.properties ?? {}).includes("screen_report") && JSON.stringify(js(false, { screen: false })) === JSON.stringify(off), "default LLM schema has no screen_report; { screen: false } equals the default");
  for (const chained of [false, true]) {
    const r = js(chained, { screen: true }).required ?? [];
    ok(r[r.length - 1] === "answer_tags" && r[r.length - 2] === "screen_report", `{ screen: true } (chained=${chained}): screen_report required, just before answer_tags (still last)`);
  }
  const both = js(false, { level: true, screen: true }).required ?? [];
  ok(both.slice(-3).join(",") === "level_read,screen_report,answer_tags", "with a level too: level_read, screen_report, answer_tags");
  const props = js(false, { screen: true }).properties as Record<string, { properties?: Record<string, { items?: { properties?: Record<string, unknown> } }> }>;
  const mqItem = Object.keys(props.screen_report?.properties?.min_quals?.items?.properties ?? {});
  ok(mqItem.includes("index") && !mqItem.includes("requirement"), "the model returns a min_quals index, not requirement text");

  const sAi = asRound(fx.session, "ai_screen");
  const plan: Plan = { ...fx.plan, min_quals: QUALS };
  for (const enough of [true, false]) {
    const pAi = buildFeedbackPrompt(sAi, plan, fx.turns, delivery, null, enough, null);
    const pHm = buildFeedbackPrompt(fx.session, plan, fx.turns, delivery, null, enough, null);
    const qualsSection = `\n\n# Must-have requirements (the interviewer was told to confirm each one; [m n] is the index)\n${QUALS.map((m, i) => `[m${i}] ${m.requirement} (job description: "${m.jd_quote}")`).join("\n")}`;
    const pieces = [qualsSection, "\n- " + SCREEN_RULE, "\n- " + screenReportField(QUALS.length, enough)];
    const once = pieces.every((x) => count(pAi, x) === 1);
    const back = pieces.reduce((s, x) => s.replace(x, ""), pAi)
      .replace("- Round: AI screen", `- Round: ${ROUNDS.hiring_manager.label}`)
      .replace(ROUNDS.ai_screen.rubric, ROUNDS.hiring_manager.rubric)
      .replace("product sense, technical or AI screen", "product sense or technical");
    ok(once && back === pHm, `notes prompt (enough=${enough}): only the must-haves section, the rule, the field line, the round and the suggested-round list differ`, `${pHm.length} vs ${pAi.length}`);
    ok(!/screen_report|hiring team|Must-have requirements|AI screen/.test(pHm), `a hiring_manager notes prompt has no screen text even with min_quals on the plan (enough=${enough})`);
  }
  const pAi = buildFeedbackPrompt(sAi, plan, fx.turns, delivery, null, true, null);
  ok(pAi.indexOf("- screen_report:") < pAi.indexOf("- answer_tags:") && pAi.indexOf("- screen_report:") > pAi.indexOf("- next_practice:"), "screen_report field line sits before answer_tags");
  const pNone = buildFeedbackPrompt(sAi, { ...fx.plan, min_quals: [] }, fx.turns, delivery, null, true, null);
  ok(!pNone.includes("# Must-have requirements") && pNone.includes("min_quals = [] (no must-have requirements"), "no min_quals: no must-haves section; the field asks for []");
  ok(SCREEN_RULE.includes("third person") && SCREEN_RULE.includes("no advice") && SCREEN_RULE.includes("no numeric score"), "screen rule: third person, no advice, no score");
}

// ===================== 7. verify (G12) =====================
console.log("\n# 7. verify: screen_report");
{
  const users = fx.turns.filter((t) => t.role === "user" && t.text.split(/\s+/).length >= 12);
  const span = (t: Turn, from = 0) => t.text.split(/\s+/).slice(from, from + 8).join(" ");
  const [ta, tb, tc] = users;
  const iv = fx.turns.find((t) => t.role === "assistant")!;
  const planIds = new Set(fx.plan.questions.map((q) => q.id));
  const base: Feedback = {
    enough_signal: true,
    overall: { read: "r", outcome: "borderline", reason: "r" },
    went_well: [{ point: "p", turn_idx: ta.idx, quote: span(ta) }],
    gaps: [], improvements: [], accuracy: [], asked_questions: true,
    next_practice: { drills: [], suggested_setup: "" },
  };
  const rawReport = (p: Partial<ScreenReportRaw> = {}): ScreenReportRaw => ({
    summary: " The candidate showed platform ownership. ",
    pros: ["a", "b", "c", "d", "e"], cons: ["f", "g", "h", "i", "j"],
    topics: [
      { question_id: "q3", rating: "partial", finding: "f3", turn_idx: tc.idx },
      { question_id: "q1", rating: "meets", finding: "f1", turn_idx: ta.idx },
      { question_id: "q99", rating: "meets", finding: "unknown", turn_idx: ta.idx },
      { question_id: "q2", rating: "not_shown", finding: "f2", turn_idx: iv.idx },
      { question_id: "q1", rating: "partial", finding: "duplicate", turn_idx: ta.idx },
    ],
    min_quals: [
      { index: 0, confirmed: "yes", turn_idx: ta.idx, quote: span(ta) },
      { index: 1, confirmed: "yes", turn_idx: tb.idx, quote: "nothing like this was ever said here" },
      { index: 7, confirmed: "yes", turn_idx: ta.idx, quote: span(ta) },
    ],
    questions_asked: [
      { turn_idx: ta.idx, quote: span(ta), note: "n" }, { turn_idx: tb.idx, quote: span(tb), note: "n" },
      { turn_idx: tc.idx, quote: span(tc), note: "n" }, { turn_idx: tb.idx, quote: "an invented question about the team?", note: "n" },
      { turn_idx: tc.idx, quote: span(tc, 2), note: "n" },
    ],
    ...p,
  });
  const run = (report: ScreenReportRaw | undefined, screen: MinQual[] | null, extra: Partial<Feedback> = {}) =>
    verify({ ...base, ...extra, ...(report ? { screen_report: report as unknown as Feedback["screen_report"] } : {}) }, fx.turns, null, true, planIds, null, null, null, screen);

  ok(!!ta && !!tb && !!tc && quoteMatches(span(ta), ta.text), "fixture: three long Candidate turns and a valid span");
  const r = run(rawReport(), QUALS);
  const sr = r.fb.screen_report;
  ok(!!sr && sr.topics.map((t) => t.question_id).join(",") === "q1,q2,q3", "unknown question_id and duplicate dropped; topics in plan order", sr?.topics.map((t) => t.question_id).join(","));
  ok(sr?.topics.find((t) => t.question_id === "q2")?.turn_idx === null, "a topic citing an Interviewer turn gets turn_idx null");
  ok(sr?.min_quals.length === QUALS.length && sr.min_quals.every((m, i) => m.requirement === QUALS[i].requirement), "one must-have row per plan item, in plan order, requirement text from the plan");
  ok(sr?.min_quals[0].confirmed === "yes" && sr.min_quals[0].quote === span(ta) && sr.min_quals[0].turn_idx === ta.idx, "a yes with a verbatim quote is kept");
  ok(sr?.min_quals[1].confirmed === "unclear" && sr.min_quals[1].quote === null, "a yes whose quote fails becomes unclear with quote null");
  ok(sr?.min_quals[2].confirmed === "unclear" && sr.min_quals[2].turn_idx === null && sr.min_quals[2].quote === null, "a must-have the model did not return is filled as unclear");
  ok(sr?.questions_asked.length === 3 && sr.questions_asked.every((q) => quoteMatches(q.quote, fx.turns.find((t) => t.idx === q.turn_idx)!.text)), "questions_asked: invented quote dropped, at most three kept");
  ok(sr?.pros.length === 4 && sr.cons.length === 4 && sr.summary === "The candidate showed platform ownership.", "pros and cons capped at four; summary trimmed");
  ok(r.screen_removed === 5, "screen_removed counts unknown id, duplicate, bad index, failed yes, invented question", `${r.screen_removed}`);
  const plain = run(undefined, QUALS);
  ok(r.removed === plain.removed && r.checked === plain.checked, "report drops do not change removed or checked (no retry)");
  const noFail = run(rawReport({ min_quals: [{ index: 0, confirmed: "no", turn_idx: tb.idx, quote: "not said anywhere at all" }] }), QUALS);
  ok(noFail.fb.screen_report?.min_quals[0].confirmed === "unclear", "a no whose quote fails also becomes unclear (no false claim reaches the hiring team view)");
  ok(run(rawReport(), null).fb.screen_report === undefined, "not an ai_screen session: a model-written screen_report is dropped");
  ok(run(undefined, QUALS).fb.screen_report === undefined, "ai_screen but no screen_report from the model: field stays absent");
  ok(run(rawReport({ min_quals: [] }), []).fb.screen_report?.min_quals.length === 0, "ai_screen with no must-haves: min_quals []");
  ok(FeedbackSchema.safeParse(r.fb).success, "verified output parses as Feedback");
  const lr: LevelRead = { target: "senior", verdict: "at", confidence: "low", supports: null, evidence: [{ turn_idx: ta.idx, quote: span(ta), signal: "s" }], to_reach_bar: [] };
  const ordered = verify({ ...base, level_read: lr, screen_report: rawReport() as unknown as Feedback["screen_report"], answer_tags: [] }, fx.turns, null, true, planIds, null, new Set(), "senior", QUALS);
  const keys = Object.keys(ordered.fb);
  ok(keys.indexOf("level_read") < keys.indexOf("screen_report") && keys.indexOf("screen_report") === keys.length - 2 && keys[keys.length - 1] === "answer_tags", "stored order: level_read, screen_report, answer_tags");
}

// ===================== 8. Markdown and labels =====================
console.log("\n# 8. Markdown and labels");
{
  const fb: Feedback = {
    enough_signal: true, overall: { read: "r", outcome: "borderline", reason: "r" },
    went_well: [], gaps: [], improvements: [], accuracy: [], asked_questions: false, next_practice: { drills: [], suggested_setup: "" },
  };
  const s = { ...asRound(fx.session, "ai_screen"), id: "20000101-000000-ffff" };
  const report: NonNullable<Feedback["screen_report"]> = {
    summary: "The candidate showed ownership.", pros: ["Named a product"], cons: ["Did not confirm years"],
    topics: [{ question_id: "q1", rating: "meets", finding: "Clear result.", turn_idx: 3 }],
    min_quals: [{ requirement: QUALS[0].requirement, confirmed: "yes", turn_idx: 9, quote: "Yes, I do" }, { requirement: QUALS[1].requirement, confirmed: "unclear", turn_idx: null, quote: null }],
    questions_asked: [{ turn_idx: 11, quote: "How does the team decide?", note: "Shows interest." }],
  };
  const lr: LevelRead = { target: "staff", verdict: "below", confidence: "low", supports: "senior", evidence: [], to_reach_bar: [] };
  const m0 = renderFeedbackMarkdown(s, fb, delivery, 0);
  const m1 = renderFeedbackMarkdown(s, { ...fb, screen_report: report }, delivery, 0);
  const m2 = renderFeedbackMarkdown(s, { ...fb, level_read: lr, screen_report: report }, delivery, 0);
  ok(!m0.includes("## What the hiring team would see"), "no screen_report: no hiring-team section");
  const iO = m1.indexOf("## Overall"), iS = m1.indexOf("## What the hiring team would see"), iW = m1.indexOf("## What went well");
  ok(iO >= 0 && iO < iS && iS < iW, "## What the hiring team would see sits after ## Overall, before What went well");
  ok(m2.indexOf("## Level read") < m2.indexOf("## What the hiring team would see"), "after ## Level read when both exist");
  ok(m1.includes(`_${SCREEN_CAPTION}_`) && SCREEN_CAPTION === "One model's estimate, written the way a recruiter-facing summary reads. Real tools differ by vendor and setup.", "caption present, exact gate wording");
  ok(m1.includes("✓ Confirmed") && m1.includes("? Unclear") && m1.includes("| Topic | Rating | Finding | Turn |") && m1.includes("**Pros**") && m1.includes("**Cons**"), "pros, cons, topic table and must-have marks rendered");
  ok(FEEDBACK_FIELD_LABELS.screen_report?.label === "Writing the hiring team's view", "jobs.ts field label for screen_report");

  let n = 0, bad = 0, plans = 0, planBad = 0;
  for (const li of listSessions()) {
    const raw = readJsonArtifact<unknown>(li.id, "feedback.json");
    if (raw !== null) { n++; if (!FeedbackSchema.safeParse(raw).success) bad++; }
    const p = readJsonArtifact<unknown>(li.id, "plan.json");
    if (p !== null) { plans++; if (!PlanSchema.safeParse(p).success) planBad++; }
  }
  ok(bad === 0 && planBad === 0, "every feedback.json and plan.json on disk still parses", `${n} notes, ${plans} plans`);
}

// ===================== 9. Real runs (optional, claude -p only) =====================
const realSession = (): Session => ({
  id: "20261126-235959-a1a1", created_at: "2026-11-26T00:00:00.000Z", updated_at: "2026-11-26T00:00:00.000Z",
  input: {
    company: "Northwind Payments", role: "Senior Product Manager, Platform", round: "ai_screen", difficulty: "realistic",
    length_min: 10, voice_id: "michelle", share_background_summary: false, check_against_career_history: false, use_history: false,
  },
  title: "Northwind Payments · Senior Product Manager, Platform · AI screen",
  status: "analyzing", error: null, mode: "web", conversation_id: null, started_at: null, ended_at: null, plan_summary: null,
  outcome: null, transcript_source: "client", phonic_deleted: false,
});

if (REAL) {
  console.log("\n# 9a. Real runFeedback on an AI screen (claude -p, no Phonic)");
  const s = realSession();
  const plan: Plan = {
    interviewer: { ...AI_SCREEN_INTERVIEWER },
    role_brief: "Northwind Payments runs the billing and payment APIs every product team uses. This Senior PM owns the platform roadmap.",
    candidate_snapshot: "", interviewer_context: "",
    questions: [
      { id: "q1", priority: "core", text: "Tell me about a platform product you owned end to end, and the result it had.", intent: "Platform ownership: names the product, own decisions and a measurable result.", jd_requirement: null, follow_ups: ["What did you personally decide, as opposed to the team?"], alternate: null },
      { id: "q2", priority: "core", text: "Tell me about a time you said no to a senior stakeholder.", intent: "Stakeholder pushback: the request, the evidence used and the outcome.", jd_requirement: null, follow_ups: ["What data did you use to make the call?"], alternate: null },
      { id: "q3", priority: "core", text: "How do you decide what goes on a platform roadmap?", intent: "Prioritisation: a clear method and an explicit trade-off.", jd_requirement: null, follow_ups: ["Give me one trade-off you made."], alternate: null },
    ],
    case_facts: null, boosted_keywords: ["Northwind Payments"], basis: "company_role",
    min_quals: [
      { requirement: "five or more years of product management experience", jd_quote: "5+ years of product management experience" },
      { requirement: "authorization to work in Canada", jd_quote: "Authorized to work in Canada" },
    ],
  };
  const T = (idx: number, role: Turn["role"], text: string): Turn => ({ idx, role, text, started_at: `2026-11-26T10:00:${String(idx * 4).padStart(2, "0")}.000Z`, duration_ms: null, source: "client" });
  const turns: Turn[] = [
    T(0, "assistant", `Hi. I'm an AI interviewer for the Senior Product Manager, Platform role at Northwind Payments. ${AI_SCREEN_CONSENT}`),
    T(1, "user", "Yes, that's fine."),
    T(2, "assistant", "Thank you. There are three topics and a few quick confirmations. First, tell me about a platform product you owned end to end, and the result it had."),
    T(3, "user", "Sure. At my last company I owned our billing platform end to end. I wrote the migration plan from the old invoicing system, ran weekly reviews with three engineering teams, and we cut failed payments by about forty percent over two quarters. I've been a product manager for about eight years now, mostly on platform and API products."),
    T(4, "assistant", "What did you personally decide, as opposed to the team?"),
    T(5, "user", "I decided to migrate our largest customers first instead of the smallest. The team wanted to start small to lower risk, but the large accounts had most of the failures, so moving them first is what got the failure rate down quickly."),
    T(6, "assistant", "Thank you. Next, tell me about a time you said no to a senior stakeholder."),
    T(7, "user", "Our head of sales wanted a custom invoicing feature for one big prospect. I said no for that quarter because it would have delayed the migration. I showed her the failure data and we agreed to revisit it after the migration, and we did ship a general version later."),
    T(8, "assistant", "Got it. How do you decide what goes on a platform roadmap?"),
    T(9, "user", "I guess it depends. We look at what teams ask for and try to balance things, and we talk about it as a group."),
    T(10, "assistant", "Just to confirm, do you have authorization to work in Canada?"),
    T(11, "user", "Yes, I do."),
    T(12, "assistant", "Do you have any questions for me about the role or the team?"),
    T(13, "user", "Yes. How does the platform team decide what goes on the roadmap each quarter, and who has the final say?"),
    T(14, "assistant", "The hiring team can follow up on that. Thank you. The hiring team will review and follow up. Goodbye."),
  ];
  const d = computeDelivery(turns, plan, { candidate_interruptions: null, interruptions_both_directions: null, call_minutes: null });
  const t0 = Date.now();
  try {
    const r = await runFeedback(s, plan, turns, d);
    const sr = r.feedback.screen_report;
    const byIdx = new Map(turns.map((t) => [t.idx, t]));
    ok(!!sr, "screen_report present");
    ok(!!sr && sr.min_quals.length === 2 && sr.min_quals.every((m, i) => m.requirement === plan.min_quals![i].requirement), "two must-have rows, in plan order, with plan text");
    ok(!!sr && sr.min_quals.every((m) => m.quote === null || (m.turn_idx !== null && byIdx.get(m.turn_idx)?.role === "user" && quoteMatches(m.quote, byIdx.get(m.turn_idx)!.text))), "every kept must-have quote verifies");
    ok(!!sr && sr.topics.every((t) => ["q1", "q2", "q3"].includes(t.question_id)) && sr.questions_asked.length <= 3 && sr.pros.length <= 4 && sr.cons.length <= 4, "topic ids from the plan; caps hold");
    ok(!!sr && sr.questions_asked.every((q) => byIdx.get(q.turn_idx)?.role === "user" && quoteMatches(q.quote, byIdx.get(q.turn_idx)!.text)), "every questions_asked quote verifies");
    ok(FeedbackSchema.safeParse(r.feedback).success && r.markdown.includes("## What the hiring team would see"), "result parses; Markdown has the hiring-team block");
    note(`ms ${Date.now() - t0}, topics ${sr?.topics.length ?? 0} (${sr?.topics.map((t) => `${t.question_id}:${t.rating}`).join(",")}), must-haves ${sr?.min_quals.map((m) => m.confirmed).join(",")}, questions ${sr?.questions_asked.length ?? 0}, pros ${sr?.pros.length ?? 0}, cons ${sr?.cons.length ?? 0}, removed ${r.removed}, outcome ${r.feedback.overall.outcome}`);
  } catch (e) {
    ok(false, "runFeedback completed", (e as Error).message.slice(0, 160));
  }
}

if (REAL_PLAN) {
  console.log("\n# 9b. Real runPlanner on an AI screen (claude -p, no Phonic)");
  const JD = [
    "Senior Product Manager, Platform", "Northwind Payments · Toronto (hybrid)",
    "About the role: you will own the roadmap for our billing and payments APIs used by every product team.",
    "What you'll bring:", "- 5+ years of product management experience, including platform or API products",
    "- Authorized to work in Canada", "- Hybrid, three days a week in our Toronto office",
    "- Experience leading migrations across several engineering teams", "- Clear written communication",
    "Nice to have:", "- Experience with Kafka or event-driven systems",
    "Compensation: the base salary range for this role is 160,000 to 190,000 CAD, plus equity and benefits.",
  ].join("\n");
  const s = realSession();
  s.input = { ...s.input, jd_text: JD };
  const t0 = Date.now();
  try {
    const plan = await runPlanner(s);
    const jdLow = JD.toLowerCase();
    ok(plan.interviewer.name === AI_SCREEN_INTERVIEWER.name, "interviewer fixed in code");
    ok((plan.min_quals?.length ?? 0) >= 1 && (plan.min_quals?.length ?? 0) <= 4, "one to four must-haves", `${plan.min_quals?.length ?? 0}`);
    ok((plan.min_quals ?? []).every((m) => jdLow.includes(m.jd_quote.toLowerCase().replace(/^- /, "")) && !/salary|equity|benefit|compensation|kafka/i.test(m.requirement + m.jd_quote)), "every must-have quote is in the JD; none is pay or a nice-to-have");
    ok(plan.questions.every((q) => q.follow_ups.length <= 1 && q.priority === "core"), "one follow-up each, core only", `${plan.questions.length} questions`);
    ok(MODES.every((m) => composeSystemPrompt(s, plan, m).length <= PROMPT_BUDGET), "composes under 8,000 in every mode");
    note(`ms ${Date.now() - t0}, questions ${plan.questions.length}, must-haves ${plan.min_quals?.length ?? 0}`);
  } catch (e) {
    ok(false, "runPlanner completed", (e as Error).message.slice(0, 160));
  }
}

console.log(fails ? `\n${fails} check(s) FAILED` : "\nall AI-screen checks passed");
process.exit(fails ? 1 : 0);
