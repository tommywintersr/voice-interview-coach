// pnpm check:chaining (second half): offline checks for round chaining (docs/plans/round-chaining.md §11.1 items 1, 4-7)
// and, with --real, the one real planner run (§11.2: two `claude -p` calls, no Phonic).
// Prints PASS/FAIL, counts, lengths and turn numbers only: never prompt, transcript, note or resume text.
// Never imports phonic.ts or phoneline.ts. Reads JOB_APPS_DIR, never writes there.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../server/config.ts";
import { Feedback as FeedbackSchema, Plan as PlanSchema, SetupInput } from "../server/types.ts";
import type { Feedback, HandoffDraft, Plan, PlanHandoff, Session, SessionMode, Turn } from "../server/types.ts";
import { createSession, deleteSessionDir, getSession, listSessions, readJsonArtifact } from "../server/store.ts";
import { buildSessionDetail } from "../server/detail.ts";
import { composeSystemPrompt, welcomeMessage } from "../server/prompt.ts";
import { buildFeedbackPrompt, computeDelivery, verify, type FeedbackChain } from "../server/feedback.ts";
import { answerTagsField, taggableTurns } from "../server/competencies.ts";
import { getJd, readCareerHistory, readLinkedinText, readResumeText } from "../server/sources.ts";
import { sessionTitle } from "../server/rounds.ts";
import {
  assembleHandoff, assertChainable, blockedText, chainCandidates, checkDraft, composeHandoffNote, filterPrivateTurns,
  LOGISTICS_RE, PAY_TOPIC_RE, PRIVATE_OUT_RE, sessionTurns, type ParentInfo,
} from "../server/handoff.ts";
import {
  cleanInterviewerContext, cleanNotes, historyGuardHit, movesGrounded, normalizeForMatch, runPlanner, shrinkToFit,
  truncateAtSentence,
} from "../server/planner.ts";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CAREER_FIXTURE = fs.readFileSync(path.join(repo, "scripts/fixtures/career-history-fixture.md"), "utf8");
const REAL = process.argv.includes("--real");
const PARENT_ID = process.env.CHECK_SESSION_ID ?? "20260101-000000-0000";   // optional: a finished session in your own data/ (set CHECK_SESSION_ID); absent = those checks are skipped

let fails = 0;
function ok(cond: boolean, label: string, extra = ""): void {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
  if (!cond) fails++;
}
const note = (s: string) => console.log(`NOTE  ${s}`);
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const readFixture = <T>(name: string): T => JSON.parse(fs.readFileSync(path.join(repo, "data/fixtures", name), "utf8")) as T;
const words = (s: string) => (s.trim().match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) ?? []).length;
const MODES: SessionMode[] = ["web", "call_me", "call_in"];

// ===================== 1. Regression =====================
console.log("\n# 1. Regression");
{
  const base = readFixture<{ candidate_name: string; cases: Array<{ session_id: string; variant: string; mode: SessionMode; include_background: boolean;
    prompt_length: number; prompt_sha256: string; welcome_length: number; welcome_sha256: string }> }>("prompt-baseline.json");
  if (base.candidate_name !== config.candidateName) note("CANDIDATE_NAME differs from the baseline; prompt hashes cannot match");
  let compared = 0;
  let mismatched = 0;
  const gone = new Set<string>();
  for (const c of base.cases) {
    const s = getSession(c.session_id);
    const plan = readJsonArtifact<Plan>(c.session_id, "plan.json");
    if (!s || !plan) { gone.add(c.session_id); continue; }
    const p = composeSystemPrompt(s, plan, c.mode, { includeBackground: c.include_background });
    const w = welcomeMessage(s, plan, c.mode);
    const same = p.length === c.prompt_length && sha(p) === c.prompt_sha256 && w.length === c.welcome_length && sha(w) === c.welcome_sha256;
    if (!same) { mismatched++; console.log(`      mismatch ${c.session_id} ${c.variant}: len ${p.length} vs ${c.prompt_length}`); }
    compared++;
  }
  for (const id of gone) note(`baseline session ${id} no longer on disk; skipped`);
  ok(compared > 0 && mismatched === 0, "composeSystemPrompt + welcomeMessage byte-identical to prompt-baseline.json", `${compared} compared, ${mismatched} mismatched`);

  const snap = readFixture<{ plan: Plan; cases: Array<{ session: Session; system_prompt: string; welcome_message: string }> }>("prompt-web-snapshot.json");
  const snapOk = snap.cases.every((c) => composeSystemPrompt(c.session, snap.plan, "web") === c.system_prompt && welcomeMessage(c.session, snap.plan, "web") === c.welcome_message);
  ok(snapOk, "web prompts still match prompt-web-snapshot.json", `${snap.cases.length} cases`);

  let plans = 0, planBad = 0, fbs = 0, fbBad = 0, turnSets = 0, turnDiff = 0;
  for (const li of listSessions()) {
    const s = getSession(li.id);
    if (!s) continue;
    const rawPlan = readJsonArtifact<unknown>(s.id, "plan.json");
    if (rawPlan !== null) { plans++; if (!PlanSchema.safeParse(rawPlan).success) planBad++; }
    const rawFb = readJsonArtifact<unknown>(s.id, "feedback.json");
    if (rawFb !== null) { fbs++; if (!FeedbackSchema.safeParse(rawFb).success) fbBad++; }
    if (s.real) continue;   // real sessions mask pay turns in detail only (real-interview-lessons Gate G22)
    turnSets++;
    if (JSON.stringify(sessionTurns(s)) !== JSON.stringify(buildSessionDetail(s).transcript)) turnDiff++;
  }
  ok(planBad === 0, "Plan.parse accepts every existing plan.json", `${plans} plans`);
  ok(fbBad === 0, "Feedback.safeParse accepts every existing feedback.json", `${fbs} files`);
  ok(turnDiff === 0, "handoff sessionTurns picks the same turns as detail.ts", `${turnSets} sessions`);

  const fbBase = readFixture<{ cases: Array<{ session_id: string; note: boolean; prompt_length: number; prompt_sha256: string }> }>("feedback-prompt-baseline.fixture.json");
  let fc = 0, fm = 0;
  for (const c of fbBase.cases) {
    const s = getSession(c.session_id);
    const plan = readJsonArtifact<Plan>(c.session_id, "plan.json");
    const turns = s ? sessionTurns(s) : null;
    if (!s || !plan || !turns) continue;
    const user = turns.filter((t) => t.role === "user");
    const enough = user.length >= 3 && user.reduce((n, t) => n + words(t.text), 0) >= 150;
    // A fixed, invented career history (scripts/fixtures/career-history-fixture.md), so the baseline does not move when
    // the live career-history.md grows. Recorded 2026-12-01 (feedback-prompt-baseline.fixture.json) after proving the
    // code reproduced the original feedback-prompt-baseline.json, which stays untouched.
    const career = s.input.check_against_career_history ? CAREER_FIXTURE : null;
    const delivery = computeDelivery(turns, plan, { candidate_interruptions: null, interruptions_both_directions: null, call_minutes: null });
    const p = buildFeedbackPrompt(s, plan, turns, delivery, career, enough, c.note ? "NOTE" : null);
    // progress.md §4.3: the answer_tags line is the only change; it occurs once, and the prompt without it is the baseline.
    const line = "\n- " + answerTagsField(enough ? taggableTurns(delivery, new Set(filterPrivateTurns(turns).omitted)) : [], []);
    const stripped = p.replace(line, "");
    if (p.split(line).length !== 2 || stripped.length !== c.prompt_length || sha(stripped) !== c.prompt_sha256) fm++;
    fc++;
  }
  ok(fc > 0 && fm === 0, "unchained feedback prompt byte-identical to feedback-prompt-baseline.fixture.json", `${fc} compared, ${fm} mismatched`);
}

// ===================== Chain eligibility =====================
console.log("\n# Chain eligibility");
{
  const parent = getSession(PARENT_ID);
  if (!parent) note(`${PARENT_ID} not on disk; real-data checks skipped`);
  else {
    let okChain = false;
    try { assertChainable(PARENT_ID, { jd_id: parent.input.jd_id, company: parent.input.company }); okChain = true; } catch { okChain = false; }
    ok(okChain, "recruiter screen session is chainable for its own job");
    let code = "";
    try { assertChainable(PARENT_ID, { company: "Nonexistent Example Co" }); } catch (e) { code = (e as { code?: string }).code ?? ""; }
    ok(code === "chain_mismatch", "different job -> 409 chain_mismatch", code);
    const cands = chainCandidates({ jd_id: parent.input.jd_id, company: parent.input.company });
    ok(cands.some((c) => c.id === PARENT_ID) && cands.every((c) => c.user_turns >= 3), "chainCandidates offers it", `${cands.length} candidate(s)`);
    ok(chainCandidates({}).length === 0, "no job given -> no candidates");
  }
  let code404 = "";
  try { assertChainable("20000101-000000-0000", {}); } catch (e) { code404 = (e as { code?: string }).code ?? ""; }
  ok(code404 === "not_found", "unknown id -> 404", code404);
  const others = listSessions().filter((li) => li.id !== PARENT_ID).map((li) => {
    try { assertChainable(li.id, {}); return "chainable"; } catch (e) { return (e as { code?: string }).code ?? "error"; }
  });
  note(`other sessions: ${others.join(", ") || "none"}`);
}

// ===================== 4. Private-topic filter =====================
console.log("\n# 4. Private-topic filter");
const payFx = readFixture<{ expect_omitted: number[]; turns: Turn[] }>("chain-pay.json");
const payFiltered = filterPrivateTurns(payFx.turns);
{
  const parent = getSession(PARENT_ID);
  const raw = parent ? sessionTurns(parent) : null;
  if (raw) {
    const f = filterPrivateTurns(raw);
    ok(f.turns.every((t) => !PAY_TOPIC_RE.test(t.text) && !LOGISTICS_RE.test(t.text)), "no kept turn names a pay or logistics topic");
    const cu = f.turns.filter((t) => t.role === "user");
    note(`kept ${cu.length} candidate turns, ${cu.reduce((n, t) => n + words(t.text), 0)} candidate words`);
  }
  ok(JSON.stringify(payFiltered.omitted) === JSON.stringify(payFx.expect_omitted), "fixture: exactly the expected turns left out", `omitted ${payFiltered.omitted.join(",")}`);
  const om = new Set(payFiltered.omitted);
  ok([5, 9, 13].every((i) => om.has(i)), 'fixture: "around two hundred", "one eighty to two ten", "low twos I think" left out');
  ok([17, 18, 19].every((i) => om.has(i)), "fixture: three-turn run of bare amounts left out");
  ok([21, 22, 23, 24].every((i) => om.has(i)), "fixture: candidate opening the topic is left out with the reply");
  ok([3, 7, 15].every((i) => !om.has(i)), 'fixture: "two million dollars", "forty k monthly users", "benefits of that approach", "AI agents on customer feedback" kept');
  const solo: Turn[] = [
    { ...payFx.turns[4] },
    { ...payFx.turns[17], idx: 99 },
    { ...payFx.turns[6], idx: 100 },
  ];
  ok(filterPrivateTurns(solo).omitted.join(",") === "4,99,100", '"one fifty" keeps the window open for the next turn');
}

// ===================== 5. Handoff checks =====================
console.log("\n# 5. Handoff checks");
{
  const T = payFiltered.turns;
  const good: HandoffDraft = {
    summary: "Alex leads the platform team at Acme Cloud.",
    summary_turn_idx: 3,
    summary_quote: "I lead the platform team at Acme Cloud",
    covered: ["Platform scope", "AI agents", "Team coaching"],
    claims: [
      { claim: "Says he built AI agents that route support tickets; ask what he owned.", turn_idx: 7, quote: "I built AI agents on customer feedback that route support tickets" },
      { claim: "Says the agents run on customer feedback; ask how that data was cleaned.", turn_idx: 7, quote: "AI agents on customer feedback that route support tickets automatically" },
      { claim: "Says he is coaching two PMs on discovery; ask how he measures progress.", turn_idx: 15, quote: "I have been coaching two PMs on discovery" },
      { claim: "Says they saved two million dollars a year on billing; ask what he owned.", turn_idx: 3, quote: "we saved two million dollars a year by moving billing onto one shared API" },
      // dropped:
      { claim: "Says he rewrote reporting in a week; ask how.", turn_idx: 25, quote: "we rewrote the reporting stack in a week" },
      { claim: "Says his current setup is fine; ask more.", turn_idx: 23, quote: "My base right now is fine and I am flexible" },
      { claim: "Says his salary needs are flexible; ask about the range.", turn_idx: 25, quote: "We dropped the reporting rewrite to ship the billing API on time" },
      { claim: "Mentions a start date next month; ask about timing.", turn_idx: 25, quote: "We dropped the reporting rewrite to ship the billing API on time" },
      { claim: "Holds a work permit already; confirm the details.", turn_idx: 25, quote: "We dropped the reporting rewrite to ship the billing API on time" },
      { claim: "He struggled to explain the tradeoff; ask again.", turn_idx: 25, quote: "We dropped the reporting rewrite to ship the billing API on time" },
      { claim: "Says he retired five old systems; ask which ones.", turn_idx: 3, quote: "moving billing onto one shared API and retiring three old systems" },
      { claim: "Says 40k users adopted it; ask about retention.", turn_idx: 7, quote: "the self-serve product now has forty k monthly users" },
    ],
    open_questions: ["No number yet for the routing accuracy.", "Send the deck to someone@example.com before the call."],
  };
  const c = checkDraft(good, T);
  const kept = c.draft.claims.map((x) => x.claim);
  const has = (s: string) => kept.some((k) => k.includes(s));
  ok(c.draft.claims.length === 4 && c.claimsDropped === 8, "4 claims kept, 8 dropped", `${c.draft.claims.length} kept, ${c.claimsDropped} dropped`);
  ok(has("AI agents") && has("customer feedback") && has("coaching two PMs") && has("two million"), 'kept: "AI agents", "customer feedback", "coaching two PMs", number words in quote');
  ok(!has("rewrote") && !has("current setup") && !has("salary") && !has("start date") && !has("work permit") && !has("struggled") && !has("five") && !has("40k"),
    "dropped: wrong quote, left-out turn, pay, start date, work permit, struggled, number word and digit run not in quote");
  ok(c.draft.open_questions.length === 1 && !c.draft.open_questions.some((q) => q.includes("@")), "email in an open question dropped");
  ok(c.draft.summary === good.summary, "verified summary kept");

  const badSummary = checkDraft({ ...good, summary_quote: "I run the data science team at Acme" }, T);
  ok(badSummary.draft.summary === "", "summary whose quote is not in its turn becomes empty");

  const info: ParentInfo = { id: "20261120-100000-abcd", from_name: "Priya Raman", from_title: "Senior Recruiter", from_round: "recruiter", from_date: "2026-11-20" };
  const h = assembleHandoff(c, info, true);
  ok(!!h && h.note.length > 0 && h.note.length <= 600, "note between 1 and 600 characters", `${h?.note.length ?? 0} chars`);
  const n = h?.note ?? "";
  const order = [n.indexOf("Alex leads"), n.indexOf("Covered:"), n.indexOf("Worth digging into:"), n.indexOf("Still open:")];
  ok(order.every((x, i) => x >= 0 && (i === 0 || x > order[i - 1])), "note keeps the part order");
  ok(!blockedText(n), "note matches no guard regex");

  const allFail: HandoffDraft = { ...good, summary_quote: "not in any turn at all here", claims: good.claims.slice(4) };
  ok(assembleHandoff(checkDraft(allFail, T), info, true) === null, "draft where every item fails gives null (status failed)");

  const long = (s: string, len: number) => (s + " ").repeat(Math.ceil(len / (s.length + 1))).slice(0, len).trim();
  const big: HandoffDraft = {
    summary: long("Alex leads the platform team at Acme Cloud.", 200), summary_turn_idx: 3, summary_quote: "",
    covered: ["Platform scope", "AI agents", "Team coaching", "Billing API", "Roadmap"],
    claims: Array.from({ length: 5 }, (_, i) => ({ claim: long(`Claim ${"abcde"[i]} says he owned the billing API work.`, 140), turn_idx: 3, quote: "" })),
    open_questions: [long("No number yet for the routing result.", 100), long("Scope of the team is unclear.", 100), long("Unclear who owned launch.", 100)],
  };
  const bn = composeHandoffNote(big);
  ok(bn.length > 0 && bn.length <= 600, "oversized draft still composes to <= 600", `${bn.length} chars`);
}

// ===================== 6. Prompt with maximum context =====================
console.log("\n# 6. Prompt with maximum context");
const fakeSession = (input: Partial<Session["input"]>): Session => ({
  id: "20261126-000000-0c0c", created_at: "2026-11-26T00:00:00.000Z", updated_at: "2026-11-26T00:00:00.000Z",
  input: {
    company: "Northwind Payments", role: "Senior Product Manager, Platform", round: "hiring_manager", difficulty: "realistic",
    length_min: 30, voice_id: "michelle", share_background_summary: true, check_against_career_history: false, ...input,
  } as Session["input"],
  title: "Northwind Payments · Senior Product Manager, Platform · Hiring manager interview",
  status: "ready", error: null, mode: null, conversation_id: null, started_at: null, ended_at: null, plan_summary: null,
  outcome: null, transcript_source: null, phonic_deleted: false,
});
{
  const sentences = (pool: string[], max: number) => {
    const out: string[] = [];
    for (let i = 0; ; i++) {
      const next = [...out, pool[i % pool.length]].join(" ");
      if (next.length > max) break;
      out.push(pool[i % pool.length]);
    }
    return out.join(" ");
  };
  const role_brief = sentences([
    "The platform team owns the billing and payments APIs that every product team builds on.",
    "The role sets the roadmap for reliability, developer experience and partner integrations.",
    "Top requirements are platform ownership, API design judgment, stakeholder alignment and clear writing.",
    "The team is twelve engineers and two designers spread across two time zones.",
  ], 1500);
  const candidate_snapshot = sentences([
    "Leads the platform team at Acme Cloud since early last year and owns the shared billing API.",
    "Before that he ran the self-serve onboarding product at a mid-size analytics company for three years.",
    "Worth probing: the billing consolidation, the support-routing agents and how he coaches junior PMs.",
  ], 1200);
  const q = (i: number, priority: "core" | "optional") => ({
    id: `q${i}`, priority,
    text: `Tell me about a time you led a platform change number ${i} across several teams with competing priorities, where the deadline was fixed and the scope kept moving under you.`,
    intent: `Platform leadership: names the conflict, own decisions, what was cut and the measurable result for change ${i}.`,
    jd_requirement: null,
    follow_ups: [
      "What did you personally decide when the scope changed under you?",
      "Who disagreed with that call, and how did you bring them along?",
      "How did you measure whether the change actually worked for users?",
    ],
    alternate: "Tell me about a smaller internal tool you improved for another team.",
  });
  const handoffNote = sentences([
    "Alex leads the platform team at Acme Cloud and wants a bigger platform remit.",
    "Covered: platform scope, AI agents, team coaching.",
    "Worth digging into: Says he built AI agents that route support tickets; ask what he owned.",
    "Says he is coaching two PMs on discovery; ask how he measures progress.",
    "Says they saved two million dollars a year on billing; ask what he owned.",
    "Still open: No number yet for the routing accuracy.",
    "Unclear who owned the launch plan.",
    "Unclear how the partner team was involved.",
  ], 600);
  const ctxText = truncateAtSentence("You are ex-Hooli and ran the payments platform there. The team flagged the candidate's AI agent work on support routing, so spend time on how those agents were evaluated. You care about how the candidate works with finance on billing changes and how incidents are handled in production.", 300);
  const handoff: PlanHandoff = {
    from_session_id: "20261120-100000-abcd", from_name: "Priya Raman", from_title: "Senior Technical Recruiter", from_round: "recruiter",
    from_date: "2026-11-20", note: handoffNote, summary: "", covered: [], claims: [], open_questions: [], shared: true, dropped: 0,
  };
  const plan: Plan = {
    interviewer: { name: "Dana Whitfield", title: "Director of Product, Platform" },
    role_brief, candidate_snapshot, interviewer_context: ctxText,
    questions: [...Array.from({ length: 7 }, (_, i) => q(i + 1, "core")), q(8, "optional"), q(9, "optional")],
    case_facts: null, boosted_keywords: ["Northwind Payments", "billing API"], basis: "company_role",
    handoff,
    sources: { resume_id: null, resume_label: null, resume_sent_on: null, linkedin_date: null, notes_chars: 60, handoff_status: "ok" },
  };
  note(`fixture: role_brief ${role_brief.length}, snapshot ${candidate_snapshot.length}, note ${handoffNote.length}, context ${ctxText.length}, 7+2 questions x3 follow-ups`);
  const s6 = fakeSession({});
  let threw = false;
  let rawLen = 0;
  try { rawLen = composeSystemPrompt(s6, plan, "call_in").length; } catch { threw = true; }
  ok(threw || rawLen <= 8000, "compose loop alone throws or trims as today", threw ? "threw" : `${rawLen} chars`);

  let shrunk: Plan | null = null;
  try { shrunk = shrinkToFit(s6, plan); } catch (e) { note(`shrinkToFit threw: ${(e as Error).message.slice(0, 80)}`); }
  ok(!!shrunk, "shrinkToFit finds a plan that fits");
  if (shrunk) {
    const p = composeSystemPrompt(s6, shrunk, "call_in");
    ok(p.length <= 8000, "call_in with background <= 8,000", `${p.length} chars`);
    ok(p.includes("Candidate background (probe it, do not recite it)") && !!shrunk.candidate_snapshot.trim(), "snapshot still present");
    ok(!!shrunk.handoff && p.includes(shrunk.handoff.note), "note in the returned plan equals the note in the composed prompt", `note ${shrunk.handoff?.note.length ?? 0} chars`);
    let allOk = true, allHandoff = true, noBraces = true, allCtx = true;
    for (const m of MODES) for (const bg of [true, false]) {
      try {
        const t = composeSystemPrompt(s6, shrunk, m, { includeBackground: bg });
        if (!t.includes("Handoff from Priya Raman, Senior Technical Recruiter (recruiter screen, November 20)")) allHandoff = false;
        if (!t.includes("What you know going in")) allCtx = false;
        if (t.includes("{{")) noBraces = false;
      } catch { allOk = false; }
    }
    ok(allOk, "web, call_me, call_in with and without background compose without throwing");
    ok(allHandoff && allCtx, "every mode has the handoff and context sections when shared");
    const unshared: Plan = { ...shrunk, handoff: { ...shrunk.handoff!, shared: false } };
    ok(MODES.every((m) => !composeSystemPrompt(s6, unshared, m).includes("Handoff from")), "no handoff section when shared is false");
    const braces: Plan = { ...shrunk, interviewer_context: "You saw {{secret}} in the notes." };
    ok(noBraces && !composeSystemPrompt(s6, braces, "web").includes("{{"), "no {{ in any composed prompt");
    const pfb = FeedbackSchema.safeParse(readJsonArtifact<unknown>(PARENT_ID, "feedback.json"));
    const problems = pfb.success ? pfb.data.improvements.map((i) => i.problem.trim()).filter((x) => x.length > 10) : [];
    ok(MODES.every((m) => problems.every((pr) => !composeSystemPrompt(s6, shrunk!, m).includes(pr))), "no parent improvements[].problem string in any composed prompt", `${problems.length} problems checked`);
  }
  const N = "The hiring manager is ex-Hooli; they flagged my AI agent work.";
  ok(cleanInterviewerContext(N) === N && cleanNotes(N) === N, 'notes "...flagged my AI agent work." survive the notes and context filters');
  ok(cleanNotes("My base salary is two hundred. The team flagged my AI agent work. Reach me at someone@example.com.") === "The team flagged my AI agent work.", "notes: pay and contact sentences removed");
  ok(cleanInterviewerContext("You know he did a mock interview with us. He leads platform at Acme.") === "He leads platform at Acme.", "context: practice sentences removed");
  ok(movesGrounded("What made you move from Acme Cloud to Northwind?", normalizeForMatch("Acme Cloud ... Northwind")) && !movesGrounded("What made you move from Globex to Initech?", normalizeForMatch("Acme Cloud")), "move check");
}

// ===================== 7. Consistency verify() =====================
console.log("\n# 7. Consistency verify()");
{
  const cur = readFixture<{ turns: Turn[] }>("chain-current.json").turns;
  const base: Feedback = {
    enough_signal: true,
    overall: { read: "x", outcome: "borderline", reason: "x" },
    went_well: [{ point: "Named the team", turn_idx: 3, quote: "At Acme Cloud I lead the platform team" }],
    gaps: [], improvements: [], accuracy: [], asked_questions: false,
    next_practice: { drills: [], suggested_setup: "" },
  };
  const mk = (turn_idx: number, quote: string, earlier_turn_idx: number, earlier_quote: string) =>
    ({ kind: "contradicts" as const, turn_idx, quote, earlier_turn_idx, earlier_quote, note: "x" });
  const items = [
    mk(3, "we saved five million dollars a year by moving billing", 3, "we saved two million dollars a year by moving billing"),
    mk(9, "I mentor four PMs now", 15, "I mentor three PMs on discovery"),
  ];
  const r1 = verify({ ...base, consistency: items }, cur, null, true, new Set(), payFiltered.turns);
  ok(r1.fb.consistency?.length === 1 && r1.consistency_removed === 1, "1 contradicted number kept, 1 invented earlier quote removed", `${r1.fb.consistency?.length} kept, ${r1.consistency_removed} removed`);
  const r2 = verify({ ...base, consistency: [mk(7, "I built the AI agents myself over one summer", 23, "My base right now is fine and I am flexible")] }, cur, null, true, new Set(), payFiltered.turns);
  ok(r2.fb.consistency?.length === 0, "item citing a left-out earlier turn removed (fixture)");
  const parent = getSession(PARENT_ID);
  const praw = parent ? sessionTurns(parent) : null;
  const t25 = praw?.find((t) => t.idx === 25);
  if (praw && t25) {
    const q25 = t25.text.trim().split(/\s+/).slice(0, 8).join(" ");
    const r3 = verify({ ...base, consistency: [mk(7, "I built the AI agents myself over one summer", 25, q25)] }, cur, null, true, new Set(), filterPrivateTurns(praw).turns);
    ok(r3.fb.consistency?.length === 0, "item citing earlier turn 25 (left out) removed (real recruiter screen)", `turn 25 is ${t25.role}`);
  }
  const r4 = verify({ ...base, consistency: [mk(5, "I would say one ninety for the base", 3, "we saved two million dollars a year by moving billing")] }, cur, null, true, new Set(), payFiltered.turns);
  ok(r4.fb.consistency?.length === 0, "item citing a current turn the filter leaves out removed");
  const r5 = verify({ ...base, consistency: items.map((i) => ({ ...i, quote: "nothing like this was said" })) }, cur, null, true, new Set(), payFiltered.turns);
  ok(r5.removed === 0 && r5.checked === 1 && !(r5.checked > 0 && r5.removed * 2 > r5.checked) && r5.consistency_removed === 2, "removing every consistency item does not trigger the feedback retry");
  const r6 = verify({ ...base, consistency: items }, cur, null, true, new Set(), null);
  ok(r6.fb.consistency === undefined, "unchained verify leaves consistency undefined");

  const s7 = fakeSession({ follow_up_of: "20261120-100000-abcd" });
  const plan7 = readFixture<{ plan: Plan }>("prompt-web-snapshot.json").plan;
  const delivery = computeDelivery(cur, plan7, { candidate_interruptions: null, interruptions_both_directions: null, call_minutes: null });
  const chain: FeedbackChain = { round_label: "Recruiter screen", from_name: "Priya Raman", from_date: "2026-11-20", shared: true, turns: payFiltered.turns };
  const fp = buildFeedbackPrompt(s7, plan7, cur, delivery, null, true, null, chain);
  ok(fp.includes("[E3] Candidate:") && !fp.includes("[E23]") && !fp.includes("[E5]") && fp.includes("- consistency: compare"), "chained feedback prompt has the earlier round, minus left-out turns, and the consistency rule");
  ok(!buildFeedbackPrompt(s7, plan7, cur, delivery, null, true, null).includes("consistency"), "no consistency text without a chain");
}

// ===================== 11.2 Real planner run =====================
if (REAL) {
  console.log("\n# 11.2 Real planner run (claude -p, no Phonic)");
  const parent = getSession(PARENT_ID);
  const parentPlan = readJsonArtifact<Plan>(PARENT_ID, "plan.json");
  if (!parent || !parentPlan) {
    ok(false, `${PARENT_ID} with plan.json is needed for the real run`);
  } else {
    let llmCalls = 0;
    const origLog = console.log;
    console.log = (...a: unknown[]) => {
      if (typeof a[0] === "string" && a[0].startsWith("[llm] attempt=")) llmCalls++;
      origLog(...a);
    };
    const jdId = "2026-11-21-fernscale-pm-platform-projects.md";
    const input = SetupInput.parse({
      jd_id: jdId, round: "hiring_manager", difficulty: "realistic", length_min: 20, voice_id: "michelle",
      share_background_summary: true, check_against_career_history: false,
      follow_up_of: PARENT_ID, share_handoff: true,
      resume_id: "json:2026-11-21-fernscale-pm-platform-projects.content.json", use_linkedin: true,
      interviewer_notes: "The hiring manager is ex-Hooli; they flagged my AI agent work.",
    });
    const tmp = createSession(input, sessionTitle(input, getJd(jdId).item));
    const t0 = Date.now();
    try {
      const plan = await runPlanner(tmp);
      const ms = Date.now() - t0;
      console.log = origLog;
      const h = plan.handoff ?? null;
      ok(!!h && h.note.length >= 1 && h.note.length <= 600 && h.claims.length >= 2, "handoff note 1-600 chars with >= 2 checked claims",
        `note ${h?.note.length ?? 0} chars, ${h?.claims.length ?? 0} claims, ${h?.dropped ?? 0} dropped, status ${plan.sources?.handoff_status}`);
      ok(!historyGuardHit(plan), "historyGuardHit is false");
      const outTexts = [h?.note ?? "", h?.summary ?? "", ...(h?.claims.map((c) => c.claim) ?? []), ...(h?.open_questions ?? []), plan.interviewer_context ?? ""];
      ok(outTexts.every((t) => !PRIVATE_OUT_RE.test(t)), "no PRIVATE_OUT_RE hit in note, summary, claims, open questions, interviewer_context");
      const qFields = plan.questions.flatMap((q) => [q.text, q.intent, ...q.follow_ups, q.alternate ?? ""]);
      note(`PRIVATE_OUT_RE hits: role_brief ${PRIVATE_OUT_RE.test(plan.role_brief) ? 1 : 0}, question fields ${qFields.filter((t) => PRIVATE_OUT_RE.test(t)).length}`);
      ok(!(h?.claims ?? []).some((c) => c.turn_idx >= 24 && c.turn_idx <= 31), "no claim cites a turn in 24-31", `cited ${(h?.claims ?? []).map((c) => c.turn_idx).join(",")}`);
      const ic = plan.interviewer_context ?? "";
      ok(ic.length > 0 && ic.length <= 300, "interviewer_context non-empty and <= 300", `${ic.length} chars`);
      ok(plan.questions.slice(0, 2).some((q) => /walk me through/i.test(q.text)), "q1 or q2 is a walkthrough");
      const resume = await readResumeText(input.resume_id!);
      const li = await readLinkedinText();
      const hay = normalizeForMatch([resume.text, li?.text ?? "", readCareerHistory() ?? ""].join("\n"));
      const moveFields = plan.questions.flatMap((q) => [...q.follow_ups, q.alternate ?? ""]);
      const moves = moveFields.filter((t) => /\b(move|moving|moved|switch\w*|transition\w*|jump\w*)\s+from\b/i.test(t));
      ok(moveFields.every((t) => movesGrounded(t, hay)), "every move from A to B names something in the sources", `${moves.length} move question(s)`);
      ok(plan.interviewer.name.trim().toLowerCase() !== parentPlan.interviewer.name.trim().toLowerCase(), "interviewer differs from the earlier round's");
      const withBg = composeSystemPrompt(tmp, plan, "call_in");
      const noBg = composeSystemPrompt(tmp, plan, "call_in", { includeBackground: false });
      ok(withBg.length <= 8000 && noBg.length <= 8000 && !!h && withBg.includes(h.note) && noBg.includes(h.note), "call_in <= 8,000 with and without background, includes the note",
        `${withBg.length} / ${noBg.length} chars`);
      const pfb = FeedbackSchema.safeParse(readJsonArtifact<unknown>(PARENT_ID, "feedback.json"));
      const problems = pfb.success ? pfb.data.improvements.map((i) => i.problem.trim()).filter((x) => x.length > 10) : [];
      ok(problems.every((pr) => !withBg.includes(pr)), "no parent improvements[].problem in the composed prompt");
      note(`wall ${ms} ms, claude -p calls ${llmCalls} (expected 2), questions ${plan.questions.length}, role_brief ${plan.role_brief.length}, snapshot ${plan.candidate_snapshot.length}`);
    } catch (e) {
      console.log = origLog;
      ok(false, "runPlanner completed", (e as Error).message.slice(0, 160));
    } finally {
      console.log = origLog;
      deleteSessionDir(tmp.id);
      ok(getSession(tmp.id) === null, "temporary session deleted");
    }
  }
}

console.log(fails ? `\n${fails} check(s) FAILED` : "\nall chaining checks passed");
process.exit(fails ? 1 : 0);
