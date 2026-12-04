// npx tsx scripts/check-drills.ts [--record-baseline | --llm]   (docs/plans/drills.md §7.1, §7.2; no package.json script)
// Offline checks for re-take drills. --record-baseline writes data/fixtures/drill-compose-baseline.json (refuses if it
// exists; never touches prompt-baseline.json). --llm adds the Claude-only compare checks (claude -p; no Phonic).
// Prints PASS/FAIL, counts, lengths, keys and turn numbers only: never prompt, transcript, quote or improvement text.
// Never imports phonic.ts or phoneline.ts. Reads JOB_APPS_DIR only through the shared helpers, never writes there.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../server/config.ts";
import {
  DRILL_MAX_ATTEMPTS, DRILL_MAX_SEC, DRILL_SHOWN_MIN, DrillResult as DrillResultSchema, Feedback as FeedbackSchema, Plan as PlanSchema, SetupInput,
} from "../server/types.ts";
import type { Debrief, DebriefSpec, DrillCompareOutput, DrillSpec, Feedback, Plan, Session, SessionMode, Turn } from "../server/types.ts";
import { createSession, deleteSessionDir, getSession, HttpError, listSessions, readJsonArtifact, updateSession, writeArtifact } from "../server/store.ts";
import { composeConversation, DRILL_TIME_CHECKS, welcomeMessage } from "../server/prompt.ts";
import { computeDelivery } from "../server/feedback.ts";
import { assertChainable, HANDOFF_GUARD_RE, sessionTurns } from "../server/handoff.ts";
import { practiceHistory } from "../server/history.ts";
import { HISTORY_GUARD_RE, normalizeForMatch } from "../server/planner.ts";
import {
  buildDrillPlan, createDrill, deleteDrillsOf, drillInput, drillOverview, drillTargets, drillView, overviewFrom, resolveSpec,
  type DrillRef,
  beforeTurns, DEBRIEF_RETAKE_NOTICE, DEBRIEF_RETAKE_TOPIC, debriefDrillInput, debriefProblem, debriefTargets, drillPlanFor, resolveDebriefSpec,
} from "../server/drill.ts";
import { buildDebriefPlan, DEBRIEF_INTERVIEWER, DEBRIEF_TOPIC } from "../server/debrief.ts";
import {
  afterIdxOf, afterSide, beforeSide, buildComparePrompt, compareDrill, mapCompare, printSide, verdictFor, verifyDrillCompare,
} from "../server/drill-compare.ts";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE = path.join(repo, "data/fixtures/drill-compose-baseline.json");
const MODES: SessionMode[] = ["web", "call_me", "call_in"];
const PARENT_ID = process.env.CHECK_SESSION_ID ?? "20260101-000000-0000";   // optional: a finished session in your own data/ (set CHECK_SESSION_ID); absent = those checks are skipped
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

let fails = 0;
function ok(cond: boolean, label: string, extra = ""): void {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
  if (!cond) fails++;
}
const note = (s: string) => console.log(`NOTE  ${s}`);
const codeOf = (f: () => unknown): string => {
  try { f(); return "ok"; } catch (e) { return e instanceof HttpError ? e.code : `throw:${(e as Error).message.slice(0, 60)}`; }
};
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ---------- Fixtures ----------

function smokeFixture(): { session: Session; plan: Plan } {
  const q = (id: string, priority: "core" | "optional", text: string, intent: string, fu: string[], alt: string | null) => ({
    id, priority, text, intent, jd_requirement: null, follow_ups: fu, alternate: alt,
  });
  const session: Session = {
    id: "20261126-000000-5a5a", created_at: "2026-11-26T00:00:00.000Z", updated_at: "2026-11-26T00:00:00.000Z",
    input: { company: "Northwind Payments", role: "Senior Product Manager, Platform", round: "hiring_manager", difficulty: "realistic",
      length_min: 10, voice_id: "nolan", share_background_summary: true, check_against_career_history: false },
    title: "Smoke test · Northwind Payments · Hiring manager", status: "live", error: null, mode: "web", conversation_id: null,
    started_at: null, ended_at: null, plan_summary: null, outcome: null, transcript_source: null, phonic_deleted: false,
  };
  const plan: Plan = {
    interviewer: { name: "Dana Reyes", title: "Director of Product, Platform" },
    role_brief: "Northwind Payments runs billing, invoicing and payment APIs used by every product team.",
    candidate_snapshot: "Product manager with about eight years in B2B software.",
    interviewer_context: "",
    questions: [
      q("q1", "core", "Tell me about a platform product you owned end to end. What problem did it solve for its users?", "Clear ownership, a real user problem, and a measurable outcome.", ["What did you personally decide, as opposed to the team?", "How did you measure whether it worked?", "What would you do differently now?"], "Tell me about any internal tool you improved."),
      q("q2", "core", "Walk me through a migration you led. How did you keep other teams on board?", "Planning, risk management, stakeholder alignment, sequencing.", ["What was the biggest risk and how did you reduce it?", "Who pushed back, and how did you handle it?", "How did you decide what to cut?"], "Tell me about a large change you had to roll out across teams."),
      q("q3", "optional", "Tell me about a decision you got wrong. What did you learn?", "Self-awareness, learning, accountability.", ["What signal did you miss?", "What do you do differently now?"], null),
    ],
    case_facts: null, boosted_keywords: ["Northwind", "billing API"], basis: "company_role",
  };
  return { session, plan };
}

type Case = { id: string; mode: SessionMode; bg: boolean; sha256: string };
function composeCases(): Case[] {
  const out: Case[] = [];
  const add = (id: string, s: Session, plan: Plan) => {
    for (const mode of MODES) for (const bg of [true, false]) {
      let text: string;
      try { text = JSON.stringify(composeConversation(s, plan, mode, { includeBackground: bg })); } catch (e) { text = `THROW:${(e as Error).message}`; }
      out.push({ id, mode, bg, sha256: sha(text) });
    }
  };
  const dir = path.join(config.dataDir, "sessions");
  for (const n of fs.readdirSync(dir).sort()) {
    const s = getSession(n);
    const plan = s ? readJsonArtifact<Plan>(n, "plan.json") : null;
    if (s && plan && !s.drill) add(n, s, plan);
  }
  const fx = smokeFixture();
  add("smoke-fixture", fx.session, fx.plan);
  return out;
}

if (process.argv.includes("--record-baseline")) {
  if (fs.existsSync(BASELINE)) { console.log("drill-compose-baseline.json exists; refusing to overwrite"); process.exit(1); }
  const cases = composeCases();
  fs.mkdirSync(path.dirname(BASELINE), { recursive: true });
  fs.writeFileSync(BASELINE, JSON.stringify({ candidate_name: config.candidateName, recorded_at: new Date().toISOString(), cases }, null, 2));
  console.log(`baseline written: ${cases.length} cases, ${new Set(cases.map((c) => c.id)).size} plans`);
  process.exit(0);
}

/** A drill session (in memory) built the way createDrill builds one. */
function drillSessionFor(parent: Session, spec: DrillSpec): Session {
  return { ...parent, id: "20261126-000000-d0d0", input: drillInput(parent.input), drill: spec, status: "ready", started_at: null, mode: null, call_in: null };
}

function loadParent(id: string): { s: Session; plan: Plan; turns: Turn[]; fb: Feedback } | null {
  const s = getSession(id);
  if (!s) return null;
  const plan = PlanSchema.safeParse(readJsonArtifact<unknown>(id, "plan.json"));
  const fb = FeedbackSchema.safeParse(readJsonArtifact<unknown>(id, "feedback.json"));
  const turns = sessionTurns(s);
  return plan.success && fb.success && turns ? { s, plan: plan.data, turns, fb: fb.data } : null;
}

function windows30(text: string): string[] {
  const n = normalizeForMatch(text);
  const out: string[] = [];
  for (let i = 0; i + 30 <= n.length; i += 5) out.push(n.slice(i, i + 30));
  return out;
}

// ===================== 1. Existing prompts byte-identical =====================
console.log("\n# 1. Existing prompts byte-identical");
{
  if (!fs.existsSync(BASELINE)) ok(false, "drill-compose-baseline.json exists (run --record-baseline before editing prompt.ts)");
  else {
    const base = JSON.parse(fs.readFileSync(BASELINE, "utf8")) as { candidate_name: string; cases: Case[] };
    if (base.candidate_name !== config.candidateName) note("CANDIDATE_NAME differs from the baseline; hashes cannot match");
    const now = new Map(composeCases().map((c) => [`${c.id}|${c.mode}|${c.bg}`, c.sha256]));
    let compared = 0, mismatched = 0, gone = 0;
    for (const c of base.cases) {
      const h = now.get(`${c.id}|${c.mode}|${c.bg}`);
      if (h === undefined) { gone++; continue; }
      compared++;
      if (h !== c.sha256) { mismatched++; console.log(`      mismatch ${c.id} ${c.mode} bg=${c.bg}`); }
    }
    if (gone) note(`${gone} baseline case(s) no longer on disk; skipped`);
    ok(compared > 0 && mismatched === 0, "composeConversation byte-identical to drill-compose-baseline.json", `${compared} compared, ${mismatched} mismatched`);
  }
}

// ===================== 2. Frozen client files =====================
console.log("\n# 2. Frozen client files");
{
  const want: Record<string, string> = {
    "web/src/phonic/client.ts": "e9beac2b7008480f26e7da4fe5d7ea70091e29f4b6a8ca5b2fc2de42303b8bc9", // client-hold-fix.md
    "web/src/phonic/audio.ts": "43d9c9aa54de1fd8494779f1d4aadf4be390904913b12b709c55cf51da922673",
    "web/public/mic-worklet.js": "f2c3cc373d7bafb4cac1c257a9882eed926eeac7e89099ded3b2aaf2088c692a",
    "web/public/player-worklet.js": "187e2a50376dbe647204671bc6f6928b97181f1e6c94cbe48ef326d25fa88dd0",
  };
  const bad = Object.entries(want).filter(([f, h]) => {
    try { return crypto.createHash("sha256").update(fs.readFileSync(path.join(repo, f))).digest("hex") !== h; } catch { return true; }
  }).map(([f]) => f);
  ok(bad.length === 0, "client.ts, audio.ts and both worklets match call-ui.md §0", bad.join(", "));
  const src = fs.readFileSync(path.join(repo, "web/src/phonic/client.ts"), "utf8");
  const marked = src.split("\n").filter((l) => l.endsWith("// hold-fix"));
  ok(marked.length === 2 && sha(src.split("\n").filter((l) => !l.endsWith("// hold-fix")).join("\n")) === "4b2355873d36f087bbda91765e4080d388d619e0f13a160d7319252db844c235",
    "client.ts minus its 2 '// hold-fix' lines is the frozen file (client-hold-fix.md §3.2)", `${marked.length} marked`);
}

// ===================== 3. Targets on real data =====================
console.log("\n# 3. Targets on real data");
{
  const p = loadParent(PARENT_ID);
  if (!p) note(`${PARENT_ID} not on disk; real-data target checks skipped`);
  else {
    const targets = drillTargets(p.s, p.plan, p.turns, p.fb);
    for (const t of targets) {
      const spec = t.source ? resolveSpec(p.s, p.plan, p.turns, p.fb, t.source) : null;
      console.log(`      ${t.key.padEnd(6)} ${t.source ? `${t.source.kind}` : "not_asked"} origin=${spec?.question_origin ?? "-"} qid=${t.question_id} prio=${t.priority} span=[${spec?.source_turn_idxs.join(",") ?? ""}] label_chars=${t.label.length}`);
    }
    const asked = targets.filter((t) => t.source !== null);
    ok(asked.every((t) => { const sp = resolveSpec(p.s, p.plan, p.turns, p.fb, t.source!); return !sp || sp.source_turn_idxs.length > 0; }), "every re-takeable target resolves to at least one source turn", `${asked.length} targets`);
    const unasked = targets.filter((t) => t.source === null);
    ok(overviewFrom(unasked, []).every((t) => t.blocked === "not_asked"), "overview marks never-asked questions blocked: not_asked", `${unasked.length} not asked`);
  }
  let shortChecked = 0;
  for (const li of listSessions()) {
    const s = getSession(li.id);
    const fb = FeedbackSchema.safeParse(readJsonArtifact<unknown>(li.id, "feedback.json"));
    if (!s || s.drill || s.status !== "done" || !fb.success || fb.data.enough_signal) continue;
    const plan = PlanSchema.parse(readJsonArtifact<unknown>(li.id, "plan.json"));
    const turns = sessionTurns(s) ?? [];
    const c = codeOf(() => createDrill(s.id, { kind: "improvement", index: 0 }));
    ok(drillTargets(s, plan, turns, fb.data).length === 0 && c === "parent_not_done", `not_enough_signal ${s.id}: no targets, createDrill -> 409 parent_not_done`, c);
    shortChecked++;
  }
  if (!shortChecked) note("no not_enough_signal sessions on disk");
}

// ===================== 4. Drill prompts =====================
console.log("\n# 4. Drill prompts");
{
  let combos = 0, maxLen = 0, sessionsSeen = 0, exempt = 0;
  const failsBy: Record<string, number> = {};
  const bump = (k: string) => { failsBy[k] = (failsBy[k] ?? 0) + 1; };
  for (const li of listSessions()) {
    const p = loadParent(li.id);
    if (!p || p.s.drill || p.s.status !== "done") continue;
    sessionsSeen++;
    // A window that also occurs in the parent plan's question fields was already in the parent's Phonic prompt
    // (an improvement may quote the question or a follow-up); only the rest counts as improvement text.
    const planText = normalizeForMatch(p.plan.questions.flatMap((q) => [q.text, q.intent, ...q.follow_ups, q.alternate ?? ""]).join(" \n "));
    const allWin = p.fb.improvements.flatMap((im) => [im.problem, im.change, ...im.better_outline]).flatMap(windows30);
    const banned = allWin.filter((w) => !planText.includes(w));
    exempt += allWin.length - banned.length;
    for (const t of drillTargets(p.s, p.plan, p.turns, p.fb)) {
      if (!t.source) continue;
      const spec = resolveSpec(p.s, p.plan, p.turns, p.fb, t.source)!;
      const plan = buildDrillPlan(p.plan, spec, p.s.input.round);
      if (!PlanSchema.safeParse(plan).success) bump("Plan.parse");
      const ds = drillSessionFor(p.s, spec);
      const q0 = plan.questions[0];
      const variable = [spec.question_text, q0.intent, ...q0.follow_ups, q0.alternate ?? "", spec.parent_question ?? "", spec.case_setup ?? ""];
      if (variable.some((v) => HISTORY_GUARD_RE.test(v) || HANDOFF_GUARD_RE.test(v))) bump("guard regex in variable text");
      for (const mode of MODES) {
        combos++;
        let c;
        try { c = composeConversation(ds, plan, mode); } catch { bump("compose threw"); continue; }
        const sp = c.system_prompt;
        maxLen = Math.max(maxLen, sp.length);
        if (sp.length > 8000) bump("over 8000");
        if (sp.includes("{{")) bump("{{");
        if (!sp.includes(spec.question_text)) bump("question_text missing");
        const n = normalizeForMatch(sp);
        if (banned.some((w) => n.includes(w))) bump("improvement text window");
        if (c.max_conversation_duration_sec !== DRILL_MAX_SEC || c.turn_taking !== "very_patient") bump("duration/turn_taking");
        if (c.time_checks.length !== (mode === "web" ? 2 : 0)) bump("time checks");
        if (mode === "call_in" && c.welcome_message !== welcomeMessage(ds, plan, "call_in")) bump("call_in welcome");
        if (mode === "web" && !/it's .+ again\. Ready to take one question again\?$/.test(c.welcome_message)) bump("web welcome");
        if (!sp.includes("Let's take that one again.") || sp.includes("Candidate background") || sp.includes("Role brief")) bump("skeleton");
      }
    }
  }
  ok(sessionsSeen > 0 && combos > 0, "drill prompts composed for every target of every done session x 3 modes", `${sessionsSeen} sessions, ${combos} prompts`);
  ok(Object.keys(failsBy).length === 0, "length <= 8,000, no {{, question present, no improvement window, guards clean, 300 s, very_patient, time checks, welcomes",
    Object.entries(failsBy).map(([k, v]) => `${k} x${v}`).join("; ") || `max ${maxLen} chars; ${exempt} windows also in the parent's questions exempt`);
  ok(DRILL_TIME_CHECKS.map((t) => t.at_sec).join(",") === "180,240", "DRILL_TIME_CHECKS at 180 s and 240 s");

  // Case round and follow-up wording (synthetic: no case-round session exists on disk).
  const fx = smokeFixture();
  const caseParent: Session = { ...fx.session, input: { ...fx.session.input, round: "product_sense" } };
  const casePlan: Plan = { ...fx.plan, case_facts: "Northwind has four regions and two million monthly checkouts." };
  const fbx: Feedback = {
    enough_signal: true, overall: { read: "", outcome: "borderline", reason: "" }, went_well: [], gaps: [], improvements: [],
    accuracy: [], asked_questions: false, next_practice: { drills: [], suggested_setup: "" },
  };
  const caseTurns: Turn[] = [
    { idx: 0, role: "assistant", text: "Hi, thanks for joining.", started_at: "2026-11-26T00:00:00.000Z", duration_ms: 2000, source: "client" },
    { idx: 1, role: "user", text: "Happy to be here today.", started_at: "2026-11-26T00:00:03.000Z", duration_ms: 2000, source: "client" },
    { idx: 2, role: "assistant", text: casePlan.questions[1].text, started_at: "2026-11-26T00:00:06.000Z", duration_ms: 4000, source: "client" },
    { idx: 3, role: "user", text: "We moved billing in three phases and kept every team in a weekly review.", started_at: "2026-11-26T00:00:11.000Z", duration_ms: 8000, source: "client" },
  ];
  const cs = resolveSpec(caseParent, casePlan, caseTurns, fbx, { kind: "question", question_id: "q2" });
  ok(!!cs && cs.case_setup === casePlan.questions[0].text, "case round, stage q2: case_setup = q1 text");
  if (cs) {
    const cp = buildDrillPlan(casePlan, cs, "product_sense");
    const sp = composeConversation(drillSessionFor(caseParent, cs), cp, "web").system_prompt;
    ok(sp.includes("Case\nThis question is one stage of a case you set up earlier:") && sp.includes(`Case facts\n${casePlan.case_facts}`) && cp.case_facts === casePlan.case_facts,
      "case block carries the setup sentence and the unchanged case facts", `${sp.length} chars`);
    ok(sp.includes("If they say they have no example, offer the alternate version once."), "alternate sentence when the question has one");
    const phone = composeConversation(drillSessionFor(caseParent, cs), cp, "call_in").system_prompt;
    ok(phone.includes("This is a phone call.") && phone.includes("Keep the whole re-take to about four minutes"), "phone modes: phone line and phone clock line");
  }
}

// ===================== 5. drillInput =====================
console.log("\n# 5. drillInput");
{
  const full = SetupInput.parse({
    company: "Northwind Payments", role: "Senior PM", round: "behavioral", difficulty: "tough", length_min: 30, voice_id: "eleanor",
    share_background_summary: true, check_against_career_history: true, prep_doc_id: "x.md", use_history: true,
    follow_up_of: "20261120-100000-abcd", share_handoff: true, resume_id: "json:x.json", use_linkedin: true, interviewer_notes: "notes",
  });
  const d = drillInput(full);
  const stripped = ["follow_up_of", "share_handoff", "interviewer_notes", "resume_id", "use_linkedin", "prep_doc_id", "use_history"].every((k) => !(k in d));
  ok(stripped, "drops the seven chain/notes/source fields");
  ok(d.voice_id === "eleanor" && d.company === full.company && d.round === "behavioral" && d.difficulty === "tough", "keeps voice, job, round, difficulty");
  ok(d.length_min === 10 && !d.share_background_summary && !d.check_against_career_history, "length_min 10 (from 30), background and career check off");
  ok(SetupInput.safeParse(d).success, "result passes SetupInput.parse");
}

// ===================== 6. Cap logic =====================
console.log("\n# 6. Cap logic");
{
  const base = { key: "q:q1", label: "x", question_id: "q1", priority: "core" as const, source: { kind: "question" as const, question_id: "q1" } };
  let n = 0;
  const ref = (status: Session["status"], started: boolean, verdict: DrillRef["result"] = null): DrillRef => {
    n++;
    const id = `20261126-0000${String(n).padStart(2, "0")}-aaaa`;
    return {
      session: { id, created_at: `2026-11-26T00:00:${String(n).padStart(2, "0")}.000Z`, status, started_at: started ? "2026-11-26T01:00:00.000Z" : null,
        mode: started ? "web" : null, drill: { target_key: "q:q1" } } as unknown as Session,
      result: verdict,
    };
  };
  const t3 = overviewFrom([base], [ref("done", true), ref("done", true), ref("error", true)])[0];
  ok(t3.blocked === "cap" && t3.attempts.length === 3 && eq(t3.attempts.map((a) => a.attempt), [1, 2, 3]), "3 started attempts -> cap, numbered 1..3");
  const t2 = overviewFrom([base], [ref("done", true), ref("done", true), ref("ready", false)])[0];
  ok(t2.blocked === null && !!t2.pending_id && t2.attempts.length === 2, "2 started + 1 ready-unstarted -> pending_id set, not blocked");
  const tb = overviewFrom([base], [ref("done", true), ref("analyzing", true)])[0];
  ok(tb.blocked === "busy", "one analyzing -> busy");
  const t0 = overviewFrom([base], [])[0];
  ok(t0.blocked === null && t0.pending_id === null && t0.attempts.length === 0, "no attempts -> open");
}

// ===================== 7. Compare verification =====================
console.log("\n# 7. Compare verification");
const at = (s: number) => new Date(Date.UTC(2026, 10, 26, 0, 0, s)).toISOString();
const T = (idx: number, role: Turn["role"], text: string, durMs: number | null = null): Turn => ({ idx, role, text, started_at: at(idx * 10), duration_ms: durMs, source: "client" });
const PARENT_TURNS: Turn[] = [
  T(0, "assistant", "Hi, welcome. Can you hear me okay?"),
  T(1, "user", "Yes, thanks, happy to be here today."),
  T(2, "assistant", "Walk me through a migration you led. How did you keep other teams on board?"),
  T(3, "user", "We moved the billing system to the new platform and the team did a lot of planning work together over two quarters.", 9000),
  T(4, "assistant", "What did you personally decide?"),
  T(5, "user", "Um, I decided to split the migration into three phases so that each team could test their part separately.", 8000),
  T(6, "assistant", "Tell me about a decision you got wrong. What did you learn?"),
  T(7, "user", "I shipped a pricing page too early and learned to test with five customers first.", 7000),
];
const DRILL_TURNS: Turn[] = [
  T(0, "assistant", "Hi Alex, it's Dana again. Ready to take one question again?"),
  T(1, "user", "Yes, ready."),
  T(2, "assistant", "Let's take that one again. Walk me through a migration you led, and how you kept other teams on board."),
  T(3, "user", "I led the billing migration. I decided to run it in three phases and I set a rollback rule for each phase, and we cut failed checkouts by forty percent.", 12000),
  T(4, "assistant", "How did you choose the order of the phases this time?"),
  T(5, "user", "I looked at which teams had the most risk and I sequenced them from lowest to highest risk.", 6000),
  T(6, "assistant", "Thanks, that's all for this one."),
  T(7, "user", "Thanks, bye."),
];
const fxSmoke = smokeFixture();
const FX_PARENT: Session = { ...fxSmoke.session, status: "done" };
const FX_IMPROVEMENT = {
  problem: "The answer stayed at the team level with no personal decision and no result for the migration.",
  change: "Say what you personally decided, how you chose it, and the measurable result.",
  better_outline: ["Situation: billing migration across three teams", "Action: I split it into three phases"],
};
const FX_SPEC: DrillSpec = {
  parent_id: "20261126-000000-5a5a", source: { kind: "improvement", index: 0 }, target_key: "q:q2", label: "Planning",
  question_id: "q2", question_text: fxSmoke.plan.questions[1].text, question_origin: "plan", parent_question: null, case_setup: null,
  intent: fxSmoke.plan.questions[1].intent, improvement: FX_IMPROVEMENT, source_turn_idxs: [3, 5],
};
type RawDelta = DrillCompareOutput["deltas"][number];
const dl = (favours: RawDelta["favours"], a_turn: number | null, a_quote: string, b_turn: number | null, b_quote: string, aspect = "aspect", a_note = "a note", b_note = "b note"): RawDelta =>
  ({ aspect, favours, a_note, b_note, a_turn, a_quote, b_turn, b_quote });
// Written for order before_first: A = first answer, B = re-take.
const RAW_BF: DrillCompareOutput = {
  answered: { a: true, b: true },
  target_met: { a: "partly", b: "yes" },
  deltas: [
    dl("B", 1, "the team did a lot of planning work", 1, "I decided to run it in three phases", "own decision", "team planned", "own phased call"), // kept
    dl("B", null, "", 1, "we cut failed checkouts by forty percent", "measurable result", "no result given", "forty percent"),            // kept, no A quote
    dl("B", null, "", 1, "the team did a lot of planning work"),                       // B quote cited with an A turn -> dropped
    dl("B", null, "", 1, "by forty percent I looked at which teams"),                  // merges two turns -> dropped
    dl("neither", 1, "nothing like this was said at all", 3, "nor anything like this one here"), // both fail -> dropped
    dl("A", 3, "made up words that are not in the turn", 3, "I sequenced them from lowest to highest risk"), // favoured fails -> dropped
    dl("B", 3, "split the migration into banana phases", 3, "sequenced them from lowest to highest risk", "sequencing", "has phases", "risk order"), // kept, a_note cleared
    dl("B", null, "", 1, "I led the"),                                                 // 3-word quote -> dropped
    dl("B", null, "", 2, "How did you choose the order of the phases"),                // interviewer turn -> dropped
  ],
  missing: { a: ["measurable result"], b: [] },
};
function swapAB(r: DrillCompareOutput): DrillCompareOutput {
  return {
    answered: { a: r.answered.b, b: r.answered.a },
    target_met: { a: r.target_met.b, b: r.target_met.a },
    deltas: r.deltas.map((d) => ({
      aspect: d.aspect, favours: d.favours === "A" ? "B" : d.favours === "B" ? "A" : "neither",
      a_note: d.b_note, b_note: d.a_note, a_turn: d.b_turn, a_quote: d.b_quote, b_turn: d.a_turn, b_quote: d.a_quote,
    })),
    missing: { a: r.missing.b, b: r.missing.a },
  };
}
{
  const delivery = computeDelivery(DRILL_TURNS, buildDrillPlan(fxSmoke.plan, FX_SPEC, "hiring_manager"), { candidate_interruptions: null, interruptions_both_directions: null, call_minutes: null });
  const afterIdx = afterIdxOf(DRILL_TURNS, delivery);
  ok(eq(afterIdx, [3, 5]), "after side answers from delivery: turns [3, 5] (greeting reply and goodbye left out)", afterIdx.join(","));
  const before = beforeSide(FX_SPEC, PARENT_TURNS);
  const after = afterSide(DRILL_TURNS, afterIdx);
  ok(eq(before.lines.map((l) => l.turn.idx), [3, 4, 5]) && eq(after.lines.map((l) => l.turn.idx), [3, 4, 5]), "each side is its answer turns only, renumbered 1..3");

  const v = verifyDrillCompare(RAW_BF, before, after);
  ok(v.deltas.length === 3 && v.checked === 13 && v.removed === 8, "3 deltas kept, 13 quotes checked, 8 removed", `${v.deltas.length} kept, ${v.checked}/${v.removed}`);
  ok(!v.deltas.some((d) => d.b?.quote === "the team did a lot of planning work"), "a B quote cited with an A turn is dropped");
  ok(!v.deltas.some((d) => d.b?.quote.startsWith("by forty percent")), "a quote that merges two turns is dropped");
  ok(!v.deltas.some((d) => d.favours === "neither"), "a delta with both quotes failing is dropped");
  ok(!v.deltas.some((d) => d.favours === "A"), "a delta whose favoured quote fails is dropped although the other passed");
  const seq = v.deltas.find((d) => d.aspect === "sequencing");
  ok(!!seq && seq.a === null && seq.a_note === "" && seq.b_note === "risk order", "a failed side's note is cleared; the passing side keeps its note");
  ok(!v.deltas.some((d) => d.b?.quote === "I led the"), "a 3-word quote fails");
  const res = v.deltas.find((d) => d.aspect === "measurable result");
  ok(!!res && res.a === null && res.a_note === "no result given", "a side with no quote offered keeps its note (claim of absence)");

  const mBF = mapCompare(RAW_BF, v, "before_first", before, after);
  const vAF = verifyDrillCompare(swapAB(RAW_BF), after, before);
  const mAF = mapCompare(swapAB(RAW_BF), vAF, "after_first", before, after);
  ok(eq(mBF, mAF), "before_first and after_first give the same before/after assignment");
  ok(mBF.verdict === "improved" && mBF.deltas.every((d) => d.direction === "better") && eq(mBF.target_met, { before: "partly", after: "yes" }), "mapped: all better, partly -> yes = improved");
  const own = mBF.deltas.find((d) => d.aspect === "own decision")!;
  const sq = mBF.deltas.find((d) => d.aspect === "sequencing")!;
  ok(own.before?.turn_idx === 3 && own.after?.turn_idx === 3 && sq.after?.turn_idx === 5 && sq.before === null && sq.before_note === "", "local numbers map back to real Turn.idx");

  const prompt = buildComparePrompt(FX_PARENT, FX_SPEC, before, after, null);
  ok(prompt.includes(FX_IMPROVEMENT.change) && !windows30(FX_IMPROVEMENT.problem).some((w) => normalizeForMatch(prompt).includes(w)), "improvement prompt has change, no 30-char window of problem");
  ok(!FX_IMPROVEMENT.better_outline.some((b) => prompt.includes(b)), "no better_outline bullet in the prompt");
  const printed = printSide(after, "B");
  ok(!/again\. Ready|take that one again|that's all for this one|Thanks, bye/.test(prompt), "no printed turn holds the welcome, the asking turn or the close");
  ok(printed.includes("[B 2] Interviewer: (follow-up question)") && printSide(before, "A").includes("[A 2] Interviewer: What did you personally decide?"), "interviewer line with a reveal word prints as (follow-up question)");
  ok(!/\[A [4-9]\]|\[B [4-9]\]/.test(prompt) && prompt.includes("[A 1] Candidate:") && prompt.includes("[B 3] Candidate:"), "turns renumbered per side (no real indexes)");

  const qSpec: DrillSpec = { ...FX_SPEC, source: { kind: "question", question_id: "q2" }, improvement: null };
  const qp = buildComparePrompt(FX_PARENT, qSpec, before, after, null);
  ok(qp.includes("No specific target was set.") && qp.includes("Ownership: what the candidate personally did"), "question source: intent plus round rubric as the target");

  // Verdict table.
  const mets = ["no", "partly", "yes"] as const;
  const R = { no: 0, partly: 1, yes: 2 };
  let rows = 0, bad = 0;
  for (const b of mets) for (const a of mets) {
    const met = { before: b, after: a };
    const up = R[a] > R[b], down = R[a] < R[b];
    const withD = up ? [{ direction: "better" as const }] : down ? [{ direction: "worse" as const }] : [];
    const expWith = up ? (a === "yes" ? "improved" : "partly") : down ? "worse" : "same";
    if (verdictFor(met, true, withD) !== expWith) bad++;
    if (verdictFor(met, true, []) !== "same") bad++;
    if (up && verdictFor(met, true, [{ direction: "worse" }]) !== "same") bad++;
    rows += 2;
  }
  const tie = { before: "partly" as const, after: "partly" as const };
  const tieOk = verdictFor(tie, true, [{ direction: "better" }, { direction: "better" }, { direction: "same" }]) === "partly"
    && verdictFor(tie, true, [{ direction: "worse" }, { direction: "worse" }]) === "worse"
    && verdictFor(tie, true, [{ direction: "better" }, { direction: "better" }, { direction: "worse" }]) === "same";
  ok(bad === 0, "verdict table: 9 target_met pairs with and without a supporting delta", `${rows} rows, ${bad} wrong`);
  ok(tieOk, "tie-break rows: net +2 -> partly, net -2 -> worse, net +1 -> same");
  ok(verdictFor({ before: "no", after: "yes" }, false, [{ direction: "better" }]) === "not_answered", "unanswered re-take -> not_answered");

  // Core with an injected model: retry rule, short re-take, result shape.
  let calls = 0;
  const run = await compareDrill(FX_PARENT, FX_SPEC, PARENT_TURNS, DRILL_TURNS, delivery, { order: "before_first", complete: async () => { calls++; return RAW_BF; } });
  ok(calls === 2 && run.stats.llm_calls === 2, "removed * 2 > checked -> one retry, then the result with fewer removed is kept", `${calls} calls`);
  ok(DrillResultSchema.safeParse(run.result).success && run.result.verdict === "improved" && run.result.removed_count === 8, "result parses as DrillResult; verdict improved; removed 8");
  ok(run.result.before.words > 0 && run.result.after.words > 0 && run.result.before.fillers === 1 && eq(run.result.after.turn_idxs, [3, 5]), "stats computed in code (words, fillers lower bound, turn idxs)",
    `before ${run.result.before.words}w ${run.result.before.seconds}s, after ${run.result.after.words}w ${run.result.after.seconds}s`);
  ok(run.result.question_drift === false, "light rephrasing is not drift");
  const drifted = DRILL_TURNS.map((t) => (t.idx === 2 ? { ...t, text: "Let's take that one again. What is your favourite programming language?" } : t));
  const rd = await compareDrill(FX_PARENT, FX_SPEC, PARENT_TURNS, drifted, delivery, { order: "after_first", complete: async () => swapAB(RAW_BF) });
  ok(rd.result.question_drift === true && rd.result.verdict === "improved", "a different question sets question_drift; after_first mapping still improved");
  const short = DRILL_TURNS.slice(0, 4).map((t) => (t.idx === 3 ? { ...t, text: "I am not sure, sorry." } : t));
  let shortCalls = 0;
  const rs = await compareDrill(FX_PARENT, FX_SPEC, PARENT_TURNS, short, null, { complete: async () => { shortCalls++; return RAW_BF; } });
  ok(shortCalls === 0 && rs.result.verdict === "not_answered" && rs.result.target_met === null && rs.result.deltas.length === 0, "re-take under 20 words: no LLM call, not_answered, target_met null");
}

// ===================== 8. IO: handoff, history, create, delete =====================
console.log("\n# 8. Handoff, history, create and delete (temporary sessions)");
{
  const tmp: string[] = [];
  const pause = () => new Promise((r) => setTimeout(r, 15));
  const company = `Drillcheck Example Co ${crypto.randomBytes(2).toString("hex")}`;
  const input = SetupInput.parse({ company, role: "Senior PM", round: "behavioral", difficulty: "realistic", length_min: 10, voice_id: "nolan", share_background_summary: false, check_against_career_history: false });
  const mkPlan = (text: string): Plan => ({ ...fxSmoke.plan, role_brief: "", candidate_snapshot: "", questions: [{ ...fxSmoke.plan.questions[0], text }] });
  const turns3: Turn[] = [
    T(0, "assistant", "Hi, it's Dana again. Ready to take one question again?"),
    T(1, "user", "Yes, ready to go."),
    T(2, "assistant", "Let's take that one again."),
    T(3, "user", "I led the billing migration across three teams over two quarters and I decided to phase it by risk, starting with the lowest risk team, and we cut failed checkouts by forty percent. I personally owned the rollback plan, wrote the weekly status note, ran the reviews, and the finance team signed off on every phase before we moved on to the next one, which kept the launch on schedule. Looking back, the hardest part was getting the payments team to accept a slower first phase, so I built a shared dashboard of error rates that everyone could see, and that moved the discussion from opinions to numbers within two weeks.", 40000),
    T(4, "user", "That is all from me on this one, and thanks for the time today, it was useful to talk it through again in detail with you.", 8000),
    T(5, "user", "One more note: the support team also saw fewer tickets after the second phase, about a third fewer by the end of that quarter.", 8000),
  ];
  try {
    // Fixture parent (done, enough signal) + a drill child.
    const parent = createSession(input, "Drillcheck parent");
    tmp.push(parent.id);
    writeArtifact(parent.id, "plan.json", fxSmoke.plan);
    writeArtifact(parent.id, "transcript.json", PARENT_TURNS);
    const fb: Feedback = {
      enough_signal: true, overall: { read: "x", outcome: "borderline", reason: "x" }, went_well: [], gaps: [],
      improvements: [{ question_id: "q2", turn_idx: 3, problem: FX_IMPROVEMENT.problem, change: FX_IMPROVEMENT.change, better_outline: FX_IMPROVEMENT.better_outline, facts_used: [] }],
      accuracy: [], asked_questions: false, next_practice: { drills: [], suggested_setup: "" },
    };
    writeArtifact(parent.id, "feedback.json", fb);
    updateSession(parent.id, { status: "done", transcript_source: "phonic" });

    const c1 = createDrill(parent.id, { kind: "improvement", index: 0 });
    tmp.push(c1.id);
    const c2 = createDrill(parent.id, { kind: "improvement", index: 0 });
    ok(!c1.reused && c2.reused && c2.id === c1.id, "createDrill creates once, then reuses the pending drill");
    const child = getSession(c1.id)!;
    ok(child.status === "ready" && child.drill?.parent_id === parent.id && child.drill.target_key === "q:q2" && child.input.length_min === 10 && !!child.plan_summary,
      "child: ready, linked, q:q2, length 10, plan summary");
    ok(PlanSchema.safeParse(readJsonArtifact<unknown>(c1.id, "plan.json")).success, "child plan.json passes Plan.parse");
    ok(listSessions().find((li) => li.id === c1.id)?.drill_of === parent.id, "listSessions item carries drill_of");
    const ov = drillOverview(parent.id);
    ok(ov.targets[0]?.pending_id === c1.id && ov.cap === DRILL_MAX_ATTEMPTS, "overview shows the pending drill on its target");
    ok(codeOf(() => drillOverview(c1.id)) === "is_drill" && codeOf(() => createDrill(c1.id, { kind: "question", question_id: "q1" })) === "is_drill", "a drill has no drills: 409 is_drill");
    ok(codeOf(() => drillView(parent.id)) === "not_drill", "GET /drill on an interview: 409 not_drill");
    const view = drillView(c1.id);
    ok(view.parent?.id === parent.id && eq(view.before_turns.map((t) => t.idx), [2, 3, 4, 5]) && view.attempts.length === 0 && view.result === null, "drillView: parent, before_turns from the asking turn, no attempts yet");
    ok(codeOf(() => createDrill(parent.id, { kind: "improvement", index: 9 })) === "not_drillable", "unknown improvement -> 409 not_drillable");
    ok(codeOf(() => createDrill(parent.id, { kind: "question", question_id: "q1" })) === "not_drillable", "question never asked -> 409 not_drillable");

    // busy, then cap.
    updateSession(c1.id, { status: "analyzing", started_at: new Date().toISOString(), mode: "web" });
    ok(codeOf(() => createDrill(parent.id, { kind: "question", question_id: "q2" })) === "drill_busy", "same target while analyzing -> 409 drill_busy (question source folds onto q:q2)");
    updateSession(c1.id, { status: "done" });
    for (let i = 0; i < 2; i++) {
      const c = createDrill(parent.id, { kind: "question", question_id: "q2" });
      tmp.push(c.id);
      updateSession(c.id, { status: "done", started_at: new Date().toISOString(), mode: "web" });
      await pause();
    }
    ok(codeOf(() => createDrill(parent.id, { kind: "improvement", index: 0 })) === "drill_cap", "after 3 started attempts -> 409 drill_cap");
    const v2 = drillView(c1.id);
    ok(eq(v2.attempts.map((a) => a.attempt), [1, 2, 3]) && v2.attempts[0].id === c1.id, "attempts numbered 1..3 by created_at");

    // Handoff and history on a done drill.
    const d = getSession(c1.id)!;
    const dplan = mkPlan(`Drillcheck unique drill question ${crypto.randomBytes(3).toString("hex")} about the rollout?`);
    writeArtifact(d.id, "plan.json", dplan);
    writeArtifact(d.id, "transcript.json", turns3);
    updateSession(d.id, { transcript_source: "phonic" });
    ok(codeOf(() => assertChainable(d.id, { company })) === "not_chainable", "a done drill with 3 answers is not chainable (409 not_chainable)");
    const control = createSession(input, "Drillcheck control");
    tmp.push(control.id);
    const ctext = `Drillcheck control question ${crypto.randomBytes(3).toString("hex")} about the rollout?`;
    writeArtifact(control.id, "plan.json", mkPlan(ctext));
    writeArtifact(control.id, "transcript.json", turns3);
    updateSession(control.id, { status: "done", transcript_source: "phonic" });
    ok(codeOf(() => assertChainable(control.id, { company })) === "ok", "control: the same files without drill are chainable");
    await pause();
    const later = createSession(input, "Drillcheck later");
    tmp.push(later.id);
    const hist = practiceHistory(getSession(later.id)!);
    const asked = hist?.asked_before ?? [];
    ok(asked.includes(ctext) && !asked.includes(dplan.questions[0].text), "practiceHistory lists the control's question, not the drill's", `${asked.length} asked_before`);

    // deleteDrillsOf.
    const childIds = listSessions().filter((li) => li.drill_of === parent.id).map((li) => li.id);
    updateSession(childIds[0], { status: "live" });
    let released: string[] = [];
    let code = "";
    try { await deleteDrillsOf(parent.id, async (id) => { released.push(id); }); } catch (e) { code = (e as HttpError).code; }
    ok(code === "drill_live" && released.length === 0 && childIds.every((id) => !!getSession(id)), "a live child -> 409 drill_live, nothing deleted");
    updateSession(childIds[0], { status: "done" });
    released = [];
    await deleteDrillsOf(parent.id, async (id) => { released.push(id); });
    ok(released.length === 3 && childIds.every((id) => getSession(id) === null), "deleteDrillsOf calls the callback for each child, then deletes it", `${released.length} released`);
  } finally {
    for (const id of tmp) deleteSessionDir(id);
    ok(tmp.every((id) => getSession(id) === null), "temporary sessions deleted", `${tmp.length}`);
  }
}

// ===================== 9. Web constants =====================
console.log("\n# 9. Web constants");
{
  const f = path.join(repo, "web/src/views/drill/constants.ts");
  if (!fs.existsSync(f)) ok(false, "web/src/views/drill/constants.ts exists");
  else {
    const m = (await import(f)) as { RETAKE_SHOWN_MIN?: number; RETAKE_CAP?: number };
    ok(m.RETAKE_SHOWN_MIN === DRILL_SHOWN_MIN && m.RETAKE_CAP === DRILL_MAX_ATTEMPTS, "RETAKE_SHOWN_MIN === DRILL_SHOWN_MIN, RETAKE_CAP === DRILL_MAX_ATTEMPTS");
  }
}

// ===================== 10. Re-takes from a debrief (feature 8b) =====================
console.log("\n# 10. Re-takes from a debrief (feature 8b)");
{
  const TITLE = `Staff Partner Zq${crypto.randomBytes(2).toString("hex")}`;   // interviewer_title: must never reach a composed prompt
  const dInput = SetupInput.parse({ company: "Northwind Payments", role: "Senior PM, Platform", round: "hiring_manager", difficulty: "realistic",
    length_min: 10, voice_id: "michelle", share_background_summary: false, check_against_career_history: true });
  const dSpec: DebriefSpec = { real_round: "hiring_manager", real_date: "2026-11-25", interviewer_title: TITLE, consent_at: "2026-11-26T00:00:00.000Z" };
  const DEB_TURNS: Turn[] = [
    T(0, "assistant", "Hi, this is your debrief partner. Is this Testy?"),
    T(1, "user", "Yes, it's me. It went okay, I think, but I rambled a bit.", 4000),
    T(2, "assistant", "What did they ask first?"),
    T(3, "user", "They asked me to walk through a migration I led, and I said we moved billing in three phases with the other teams, but I never gave the result.", 11000),
    T(4, "assistant", "Any follow-ups?"),
    T(5, "user", "Then they asked what salary range I was expecting, and I gave them my number.", 5000),
    T(6, "assistant", "What else did they ask?"),
    T(7, "user", "They asked how I prioritise a roadmap when sales and engineering disagree, and I talked about a scoring model.", 8000),
  ];
  const dq = (text: string, recap: number, quote: string, priv: boolean, assessment = "", outline: string[] = []): Debrief["questions"][number] => ({
    text, recap_turn_idx: recap, quote, status: "weak", assessment, better_outline: outline, facts_used: [], private: priv,
  });
  const ASSESS = "From your recap, you named the phases but never said what you personally decided or what changed afterwards.";
  const OUTLINE = ["Situation: the billing platform move touched three product groups", "Action: you sequenced the phases by risk yourself", "Result: [add your real number]"];
  const DEB: Debrief = {
    generated_at: "2026-11-26T00:00:00.000Z", enough_signal: true, removed_count: 0, career_checked: false, gut_read: "You felt it went okay.",
    questions: [
      dq("Walk me through a migration you led and how you kept other teams on board.", 3, "we moved billing in three phases with the other teams", false, ASSESS, OUTLINE),
      dq("What salary range are you expecting for this role?", 5, "they asked what salary range I was expecting", true),
      dq("How do you prioritise a roadmap when sales and engineering disagree?", 7, "how I prioritise a roadmap when sales and engineering disagree", false, "From your recap, the scoring model came without an example."),
      dq("What notice period would you need before you could join?", 7, "how I prioritise a roadmap when sales and engineering", false),   // flag off (an old file): the pattern still refuses it
      dq("Tell me about a launch that went wrong and what you learned.", 99, "a launch that went wrong", false),                         // recap turn missing
    ],
    process_facts: [], follow_up_points: [], next_round: null,
  };
  const PRIVATE_TEXTS = [DEB.questions[1].text, DEB.questions[3].text, DEB_TURNS.find((t) => t.idx === 5)!.text];
  const debParent: Session = { ...FX_PARENT, id: "20261126-000000-dbdb", input: dInput, title: "Debrief · Northwind Payments · Senior PM, Platform · Hiring manager",
    debrief: dSpec, transcript_source: "phonic" };
  const stub = buildDebriefPlan(dInput);
  const retakeSession = (parent: Session, spec: DrillSpec): Session =>
    ({ ...parent, id: "20261126-000000-d1d1", input: debriefDrillInput(parent.input), drill: spec, debrief: null, status: "ready", started_at: null, mode: null, call_in: null });

  // Pure: resolve, refuse, targets.
  const s0 = resolveDebriefSpec(debParent, DEB, DEB_TURNS, { kind: "debrief", index: 0 });
  ok(!!s0 && s0.target_key === "d:0" && s0.question_text === DEB.questions[0].text && s0.question_origin === "plan" && s0.question_id === null
    && eq(s0.source_turn_idxs, [3]) && s0.case_setup === null && s0.parent_question === null && s0.label === "Question 1",
    "debrief question 0 -> key d:0, the recalled text, origin plan, question_id null, source_turn_idxs [recap_turn_idx]");
  ok(s0?.improvement?.problem === ASSESS && eq(s0.improvement.better_outline, OUTLINE), "improvement (local only) carries the assessment and outline");
  ok(resolveDebriefSpec(debParent, DEB, DEB_TURNS, { kind: "debrief", index: 2 })?.target_key === "d:2", "debrief question 2 -> key d:2");
  ok(debriefProblem(DEB, DEB_TURNS, 1) === "private" && resolveDebriefSpec(debParent, DEB, DEB_TURNS, { kind: "debrief", index: 1 }) === null, "a private question does not resolve");
  ok(debriefProblem(DEB, DEB_TURNS, 3) === "private", "private: false but a logistics question -> still private (pattern re-check)");
  ok(debriefProblem(DEB, DEB_TURNS, 9) === "no_question" && debriefProblem(DEB, DEB_TURNS, 4) === "no_turn", "bad index -> no_question; recap turn missing -> no_turn");
  ok(resolveDebriefSpec(debParent, DEB, DEB_TURNS, { kind: "improvement", index: 0 }) === null, "an improvement source on a debrief does not resolve");
  ok(resolveSpec(FX_PARENT, fxSmoke.plan, PARENT_TURNS, {
    enough_signal: true, overall: { read: "", outcome: "borderline", reason: "" }, went_well: [], gaps: [],
    improvements: [{ question_id: "q2", turn_idx: 3, problem: "p", change: "c", better_outline: [], facts_used: [] }],
    accuracy: [], asked_questions: false, next_practice: { drills: [], suggested_setup: "" },
  }, { kind: "debrief", index: 0 }) === null, "a debrief source on an interview parent does not resolve (never read as an improvement)");
  const dt = debriefTargets(debParent, DEB, DEB_TURNS);
  ok(eq(dt.map((t) => t.key), ["d:0", "d:2", "d:4"]) && dt[2].source === null && dt.every((t) => t.question_id === null && t.priority === null),
    "targets: d:0, d:2 drillable, d:4 not (no turn); private d:1 and d:3 left out", dt.map((t) => t.key).join(","));

  // Drill plan and compose: the recalled question, never the title, the partner, the assessment or a private item.
  const banned = [ASSESS, ...OUTLINE.slice(0, 2)].flatMap(windows30);
  let combos = 0, maxLen = 0;
  const failsBy: Record<string, number> = {};
  const bump = (k: string) => { failsBy[k] = (failsBy[k] ?? 0) + 1; };
  for (const index of [0, 2]) {
    const spec = resolveDebriefSpec(debParent, DEB, DEB_TURNS, { kind: "debrief", index })!;
    const plan = drillPlanFor(debParent, stub, spec);
    if (!PlanSchema.safeParse(plan).success) bump("Plan.parse");
    if (plan.interviewer.name !== "Michelle" || plan.interviewer.title !== "Interviewer") bump("interviewer");
    if (plan.questions.length !== 1 || plan.questions[0].text !== spec.question_text || eq(plan.questions[0].follow_ups, stub.questions[0].follow_ups)) bump("plan question");
    if (plan.case_facts !== null) bump("case_facts");
    const others = DEB.questions.filter((_, i) => i !== index).map((q) => q.text);
    for (const mode of MODES) {
      combos++;
      let c;
      try { c = composeConversation(retakeSession(debParent, spec), plan, mode); } catch { bump("compose threw"); continue; }
      const all = `${c.system_prompt}\n${c.welcome_message}\n${c.boosted_keywords.join("\n")}`;
      maxLen = Math.max(maxLen, c.system_prompt.length);
      if (!c.system_prompt.includes(spec.question_text)) bump("question missing");
      if (all.includes(TITLE)) bump("interviewer_title");
      if (PRIVATE_TEXTS.some((p) => all.includes(p))) bump("private item");
      if (others.some((o) => all.includes(o))) bump("another recalled question");
      if (all.includes(DEBRIEF_INTERVIEWER.title) || all.includes("debrief partner") || all.includes(DEBRIEF_TOPIC)) bump("debrief persona or topic");
      if (banned.some((w) => normalizeForMatch(all).includes(w))) bump("assessment/outline window");
      if (!c.system_prompt.startsWith("You are Michelle, Interviewer at Northwind Payments.")) bump("persona line");
      if (!c.system_prompt.includes("Let's take that one again.") || c.system_prompt.includes("Case\n")) bump("skeleton");
      if (c.system_prompt.length > 8000 || all.includes("{{")) bump("budget/braces");
      if (c.max_conversation_duration_sec !== DRILL_MAX_SEC || c.turn_taking !== "very_patient" || c.time_checks.length !== (mode === "web" ? 2 : 0)) bump("duration/turn_taking/time checks");
    }
  }
  ok(combos === 6 && Object.keys(failsBy).length === 0,
    "compose (2 questions x 3 modes): has the recalled question; no interviewer title, private item, other question, partner persona, assessment or outline",
    Object.entries(failsBy).map(([k, v]) => `${k} x${v}`).join("; ") || `max ${maxLen} chars`);

  // Company-only debrief: its placeholder topic is replaced. Case round: no case block.
  const coInput = SetupInput.parse({ company: "Northwind Payments", topic: DEBRIEF_TOPIC, round: "product_sense", difficulty: "realistic", length_min: 10,
    voice_id: "phillip", share_background_summary: false, check_against_career_history: false });
  const coParent: Session = { ...debParent, input: coInput };
  const coSpec = resolveDebriefSpec(coParent, DEB, DEB_TURNS, { kind: "debrief", index: 0 })!;
  const coPlan = drillPlanFor(coParent, buildDebriefPlan(coInput), coSpec);
  const co = composeConversation(retakeSession(coParent, coSpec), coPlan, "web").system_prompt;
  ok(debriefDrillInput(coInput).topic === DEBRIEF_RETAKE_TOPIC && !co.includes(DEBRIEF_TOPIC) && co.includes(DEBRIEF_RETAKE_TOPIC) && co.startsWith("You are Phillip,"),
    "company-only debrief: the drill topic replaces the placeholder; persona named after the voice");
  ok(coPlan.case_facts === null && !co.includes("Case\n") && coSpec.case_setup === null, "case round from a debrief: no case setup or case block");
  ok(eq(drillInput(dInput), debriefDrillInput(dInput)), "a debrief with a role keeps drillInput unchanged");

  // The notice he sees before a re-take.
  ok(/Phonic/.test(DEBRIEF_RETAKE_NOTICE) && /as you recalled it/.test(DEBRIEF_RETAKE_NOTICE) && DEBRIEF_RETAKE_NOTICE.length <= 120, "DEBRIEF_RETAKE_NOTICE names Phonic and the recalled question", `${DEBRIEF_RETAKE_NOTICE.length} chars`);
  try {
    const view = fs.readFileSync(path.join(repo, "web/src/views/debrief/DebriefView.tsx"), "utf8");
    if (!view.includes(DEBRIEF_RETAKE_NOTICE)) note("DebriefView.tsx does not show DEBRIEF_RETAKE_NOTICE word for word");
  } catch { note("DebriefView.tsx not found"); }

  // before side, compare prompt (injected model).
  ok(eq(beforeTurns(DEB_TURNS, s0!).map((t) => t.idx), [3]), "drillView before_turns: the recap turn only (no partner turn)");
  ok(eq(beforeSide(s0!, DEB_TURNS).lines.map((l) => l.turn.idx), [3]), "compare before side: the recap turn only");
  let seen = "";
  const cr = await compareDrill(retakeSession(debParent, s0!), s0!, DEB_TURNS, DRILL_TURNS, null, {
    order: "before_first",
    complete: async ({ prompt }) => { seen = prompt; return { answered: { a: true, b: true }, target_met: { a: "no", b: "yes" }, deltas: [], missing: { a: [], b: [] } }; },
  });
  ok(DrillResultSchema.safeParse(cr.result).success && eq(cr.result.before.turn_idxs, [3]), "compare runs unchanged on a debrief spec; result parses; before = recap turn");
  ok(seen.includes("No specific target was set.") && seen.includes(s0!.question_text) && !seen.includes(TITLE) && !PRIVATE_TEXTS.some((p) => seen.includes(p)) && !seen.includes(ASSESS),
    "compare prompt: rubric target, the recalled question; no interviewer title, private item or assessment");

  // IO: temporary debrief parent, children, refusals, overview, view, busy and cap.
  const tmp: string[] = [];
  const pause = () => new Promise((r) => setTimeout(r, 15));
  try {
    const parent = createSession(dInput, "Drillcheck debrief");
    tmp.push(parent.id);
    writeArtifact(parent.id, "plan.json", stub);
    writeArtifact(parent.id, "transcript.json", DEB_TURNS);
    updateSession(parent.id, { debrief: dSpec, status: "ready", transcript_source: "phonic" });
    ok(codeOf(() => createDrill(parent.id, { kind: "debrief", index: 0 })) === "parent_not_done" && drillOverview(parent.id).targets.length === 0,
      "debrief not done -> 409 parent_not_done; overview has no targets");
    updateSession(parent.id, { status: "done" });
    ok(codeOf(() => createDrill(parent.id, { kind: "debrief", index: 0 })) === "parent_not_done", "done without debrief.json -> 409 parent_not_done");
    writeArtifact(parent.id, "debrief.json", DEB);

    ok(codeOf(() => createDrill(parent.id, { kind: "debrief", index: 1 })) === "not_drillable", "private question -> 409 not_drillable");
    ok(codeOf(() => createDrill(parent.id, { kind: "debrief", index: 3 })) === "not_drillable", "logistics question with the flag off -> 409 not_drillable");
    ok(codeOf(() => createDrill(parent.id, { kind: "debrief", index: 9 })) === "not_drillable", "bad index -> 409 not_drillable");
    ok(codeOf(() => createDrill(parent.id, { kind: "debrief", index: 4 })) === "not_drillable", "recap turn missing -> 409 not_drillable");
    ok(codeOf(() => createDrill(parent.id, { kind: "improvement", index: 0 })) === "not_drillable"
      && codeOf(() => createDrill(parent.id, { kind: "question", question_id: "q1" })) === "not_drillable", "improvement or question source on a debrief -> 409 not_drillable");
    ok(listSessions().filter((li) => li.drill_of === parent.id).length === 0, "no refusal created a child");

    const c1 = createDrill(parent.id, { kind: "debrief", index: 0 });
    tmp.push(c1.id);
    const c2 = createDrill(parent.id, { kind: "debrief", index: 0 });
    ok(!c1.reused && c2.reused && c2.id === c1.id, "createDrill creates once, then reuses the pending debrief re-take");
    const child = getSession(c1.id)!;
    const cplan = PlanSchema.safeParse(readJsonArtifact<unknown>(c1.id, "plan.json"));
    ok(child.status === "ready" && child.drill?.parent_id === parent.id && child.drill.target_key === "d:0" && eq(child.drill.source_turn_idxs, [3])
      && child.drill.source.kind === "debrief" && !child.debrief && child.input.length_min === 10 && !child.input.check_against_career_history,
      "child: ready, linked, d:0, before = recap turn, not itself a debrief, length 10, career check off");
    ok(cplan.success && cplan.data.interviewer.name === "Michelle" && child.plan_summary?.interviewer.title === "Interviewer"
      && !JSON.stringify(cplan.data).includes(TITLE) && !child.title.includes(TITLE), "child plan: parses, voice-named interviewer, no interviewer title in plan or title");
    const onDisk = MODES.map((m) => JSON.stringify(composeConversation(child, cplan.success ? cplan.data : stub, m)));
    ok(onDisk.every((t) => t.includes(JSON.stringify(DEB.questions[0].text).slice(1, -1)) && !t.includes(TITLE) && !PRIVATE_TEXTS.some((p) => t.includes(p))),
      "the stored child composes with the recalled question and without the title or a private item (3 modes)");

    const ov = drillOverview(parent.id);
    ok(eq(ov.targets.map((t) => t.key), ["d:0", "d:2", "d:4"]) && ov.targets[0].pending_id === c1.id && ov.targets[2].blocked === "not_asked" && ov.cap === DRILL_MAX_ATTEMPTS,
      "overview: same DrillOverview shape, pending re-take on d:0, d:4 blocked, private ones absent");
    const view = drillView(c1.id);
    ok(view.parent?.id === parent.id && eq(view.before_turns.map((t) => t.idx), [3]) && view.attempts.length === 0 && view.result === null,
      "drillView: parent, before_turns = the recap turn, no attempts yet");

    updateSession(c1.id, { status: "analyzing", started_at: new Date().toISOString(), mode: "web" });
    ok(codeOf(() => createDrill(parent.id, { kind: "debrief", index: 0 })) === "drill_busy", "same question while analyzing -> 409 drill_busy");
    const other = createDrill(parent.id, { kind: "debrief", index: 2 });
    tmp.push(other.id);
    ok(!other.reused && getSession(other.id)?.drill?.target_key === "d:2", "another question is its own target (d:2)");
    updateSession(c1.id, { status: "done" });
    for (let i = 0; i < 2; i++) {
      await pause();
      const c = createDrill(parent.id, { kind: "debrief", index: 0 });
      tmp.push(c.id);
      updateSession(c.id, { status: "done", started_at: new Date().toISOString(), mode: "web" });
    }
    ok(codeOf(() => createDrill(parent.id, { kind: "debrief", index: 0 })) === "drill_cap", "after 3 started attempts on d:0 -> 409 drill_cap");
    ok(drillOverview(parent.id).targets[0].blocked === "cap" && eq(drillView(c1.id).attempts.map((a) => a.attempt), [1, 2, 3]), "overview d:0 blocked cap; attempts numbered 1..3");

    await deleteDrillsOf(parent.id, async () => {});
    ok(listSessions().filter((li) => li.drill_of === parent.id).length === 0, "deleteDrillsOf removes a debrief's re-takes");
  } finally {
    for (const id of tmp) deleteSessionDir(id);
    ok(tmp.every((id) => getSession(id) === null), "temporary debrief sessions deleted", `${tmp.length}`);
  }
}

// ===================== 7.2 Claude only =====================
if (process.argv.includes("--llm")) {
  console.log("\n# 7.2 Compare with Claude (claude -p; no Phonic)");
  const p = loadParent(PARENT_ID);
  if (!p) ok(false, `${PARENT_ID} is needed for the --llm checks`);
  else {
    const spec = resolveSpec(p.s, p.plan, p.turns, p.fb, { kind: "improvement", index: 0 })!;
    ok(spec.source_turn_idxs.length > 0, "the first improvement resolves to its source turns");
    const plan = buildDrillPlan(p.plan, spec, p.s.input.round);
    const ds = drillSessionFor(p.s, spec);
    const t0 = Date.parse("2026-11-26T12:00:00.000Z");
    const mk = (texts: Array<[Turn["role"], string]>): Turn[] =>
      texts.map(([role, text], i) => ({ idx: i, role, text, started_at: new Date(t0 + i * 20_000).toISOString(), duration_ms: null, source: "client" }));
    const ask = `Let's take that one again. ${spec.question_text}`;
    const outline = spec.improvement!.better_outline.map((b) => b.replace(/\s*\[add your real number\]\s*/g, " ").replace(/[.;]\s*$/, "")).join(". ");
    const improvedTurns = mk([["assistant", "Hi, it's Daniel again. Ready to take one question again?"], ["user", "Yes, ready."], ["assistant", ask],
      ["user", `Sure. ${outline}.`], ["assistant", "Thanks, that's all for this one."]]);
    const orig = (i: number) => p.turns.find((t) => t.idx === i)!.text;
    const sameTurns = mk([["assistant", "Hi, it's Daniel again. Ready to take one question again?"], ["user", "Yes, ready."], ["assistant", ask],
      ...spec.source_turn_idxs.map((i): [Turn["role"], string] => ["user", orig(i)]), ["assistant", "Thanks, that's all for this one."]]);
    const extras = { candidate_interruptions: null, interruptions_both_directions: null, call_minutes: null };
    const runOne = async (label: string, turns: Turn[], order: "before_first" | "after_first") => {
      const r = await compareDrill(ds, spec, p.turns, turns, computeDelivery(turns, plan, extras), { order });
      const better = r.result.deltas.filter((d) => d.direction === "better").length;
      console.log(`      ${label} order=${order} verdict=${r.result.verdict} deltas=${r.result.deltas.length} better=${better} checked=${r.stats.checked} removed=${r.stats.removed} calls=${r.stats.llm_calls} ms=${r.stats.ms} prompt_chars=${r.stats.prompt_chars}`);
      return r.result;
    };
    try {
      const a1 = await runOne("(a) improved", improvedTurns, "before_first");
      ok(["improved", "partly"].includes(a1.verdict) && a1.deltas.length >= 2 && a1.removed_count <= 1, "(a) synthetic improved re-take -> improved/partly, >= 2 verified deltas, removed <= 1");
      const b1 = await runOne("(b) unchanged", sameTurns, "after_first");
      ok(b1.verdict === "same" && !b1.deltas.some((d) => d.direction === "better"), "(b) original answer pasted as the re-take -> same, no better delta");
      const a2 = await runOne("(c) improved", improvedTurns, "after_first");
      ok(a2.verdict === a1.verdict, "(c) both fixed orders give the same verdict", `${a1.verdict} / ${a2.verdict}`);
    } catch (e) {
      ok(false, "compare ran", (e as Error).message.slice(0, 160));
    }
  }
}

console.log(fails ? `\n${fails} check(s) FAILED` : "\nall drill checks passed");
process.exit(fails ? 1 : 0);
