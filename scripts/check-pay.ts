// pnpm check:pay [--record-baseline]   (docs/plans/pay-rehearsal.md §5 and the Gate review, changes 1 to 23)
// Offline checks for the recruiter pay question and the Phonic clean-up core. No Phonic call, no claude -p call:
// the clean-up core runs against a fake client and a fake clock.
// --record-baseline writes scripts/fixtures/pay/pay-compose-baseline.json (tracked, so the synthetic half runs from a
// clean checkout; data/fixtures is git-ignored) and refuses if it exists. It never touches prompt-baseline.json
// (check-chaining) or drill-compose-baseline.json (check-drills).
// Prints PASS/FAIL, counts, lengths and keys only: never prompt, transcript, quote or note text.
// Every write goes to a temporary data dir or a temporary JOB_APPS_DIR fixture; both are removed in a finally.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { config } from "../server/config.ts";
import { Feedback as FeedbackSchema, Plan as PlanSchema } from "../server/types.ts";
import type {
  DeliveryMetrics, Feedback, LengthMin, Plan, PlanHandoff, PlannerOutput, RoundType, Session, SessionMode, SetupInput, Turn,
} from "../server/types.ts";
import { getSession, readJsonArtifact } from "../server/store.ts";
import { composeConversation, timeChecks } from "../server/prompt.ts";
import { buildFeedbackPrompt, computeDelivery, feedbackLlmSchema, renderFeedbackMarkdown, verify, type FeedbackChain } from "../server/feedback.ts";
import { taggableTurns } from "../server/competencies.ts";
import { chainTranscript, filterPrivateTurns, sessionTurns } from "../server/handoff.ts";
import {
  buildPlannerPrompt, cleanNotes, filterPrepDoc, postProcessForCheck, questionBudget, resolveJob, type PlannerContext,
} from "../server/planner.ts";
import { practiceHistory, type PracticeHistory } from "../server/history.ts";
import { drillTargets } from "../server/drill.ts";
import { buildArmPatch, buildOutboundConfig, buildWebConfig } from "../server/phonic.ts";
import { ROUNDS } from "../server/rounds.ts";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE = path.join(repo, "scripts/fixtures/pay/pay-compose-baseline.json");
const MODES: SessionMode[] = ["web", "call_me", "call_in"];
const ROUND_LIST: RoundType[] = ["recruiter", "hiring_manager", "behavioral", "product_sense", "technical", "ai_screen"];
const DIFFS = ["friendly", "realistic", "tough"] as const;
const LENGTHS: LengthMin[] = [10, 20, 30];
const VARIANTS = ["base", "no_optional", "handoff", "notes", "pace", "level", "jd", "anon"] as const;
type Variant = (typeof VARIANTS)[number];
const BASELINE_NAME = "Alex Morgan";   // fixed, so the hashes never depend on .env (and the tracked file holds no name)
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const words = (s: string) => (s.trim().match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) ?? []).length;

let fails = 0;
function ok(cond: boolean, label: string, extra = ""): void {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
  if (!cond) fails++;
}
const note = (s: string) => console.log(`NOTE  ${s}`);

/** Runs fn with console.log silenced (postProcess and friends log counts; the baseline output stays short). */
function quiet<T>(fn: () => T): T {
  const orig = console.log;
  console.log = () => undefined;
  try { return fn(); } finally { console.log = orig; }
}
function hashOf(fn: () => unknown): string {
  try {
    const v = quiet(fn);
    return sha(typeof v === "string" ? v : JSON.stringify(v));
  } catch (e) {
    return sha(`THROW:${(e as Error).message}`);
  }
}
function withName<T>(name: string, fn: () => T): T {
  const c = config as { candidateName: string };
  const prev = c.candidateName;
  c.candidateName = name;
  try { return fn(); } finally { c.candidateName = prev; }
}

// ---------- Synthetic fixtures (fictional company, synthetic numbers only) ----------

const SYN_CAREER = `# Career history
## Contoso Cloud, Senior Product Manager (2022 to now)
- Owned the shared billing API used by six product teams; led a team of eight engineers.
- Retired three legacy invoice systems; billing incidents down forty percent.
## Compensation
- Synthetic section that must never reach the planner.
## Northwind Analytics, Product Manager (2018 to 2022)
- Ran self-serve onboarding; grew activation from twenty to thirty-one percent.`;

const SYN_PREP = `# Prep: Fabrikam Analytics
## Process
- Recruiter screen, then hiring manager, then a panel.
- Pay as posted: synthetic line that is always dropped.
## Salary
- Synthetic section that is always dropped.
## Stories
- Billing API migration; reporting rebuild deferral.`;

const SYN_JD = `Senior Product Manager, Platform at Fabrikam Analytics.
You will own the billing and metering platform used by every product team.
Requirements: 5+ years of product management experience; platform or API products; strong written communication.
Nice to have: payments or usage-based billing experience.`;

const SYN_NOTES = "The hiring manager came from a payments company. Focus on the billing API migration.";

function at(i: number): string {
  return new Date(Date.UTC(2026, 10, 20, 15, 0, 0) + i * 30_000).toISOString();
}
const T = (idx: number, role: Turn["role"], text: string, duration_ms: number | null = null): Turn =>
  ({ idx, role, text, started_at: at(idx), duration_ms, source: "phonic" });

/** A recruiter-style call with a pay exchange (ask, deflect, push, number), notice, a conflict answer and candidate Q&A. */
export const SYN_TURNS: Turn[] = [
  T(0, "assistant", "Hi Alex, this is Jordan from Fabrikam Analytics. Thanks for making time today. Can you hear me okay?"),
  T(1, "user", "Yes, I can hear you fine, thanks.", 1500),
  T(2, "assistant", "Great. Tell me about a platform product you owned end to end."),
  T(3, "user", "At Contoso I owned the billing API that every product team used. I talked to six teams, found that invoices were built three different ways, and wrote a plan to move them onto one shared service. I personally ran the migration reviews each week, and after two quarters we retired three old systems and cut billing incidents by forty percent.", 26000),
  T(4, "assistant", "What did you personally decide when the scope changed?"),
  T(5, "user", "When finance asked for multi-currency halfway through, I decided to ship single currency first and add the rest in a second release. I wrote the trade-off down, got the finance lead to agree, and we still launched on the date we had promised to the sales team.", 19000),
  T(6, "assistant", "Okay. What are you looking for in terms of base compensation for this role?"),
  T(7, "user", "I'd like to hear the range for the role first, if that's okay.", 4000),
  T(8, "assistant", "Even a rough range helps me make sure we're aligned."),
  T(9, "user", "Somewhere around one fifty to one seventy for the base.", 4000),
  T(10, "assistant", "Okay, noted. When could you start, including any notice period with your current employer?"),
  T(11, "user", "I would need to give two weeks' notice, so about three weeks from an offer.", 5000),
  T(12, "assistant", "Got it. Tell me about a time you disagreed with an engineering lead."),
  T(13, "user", "Our engineering lead wanted to rebuild the reporting stack before the launch. I thought it would delay the billing work, so I pulled the incident data, showed that reporting caused two percent of tickets, and we agreed to defer it by one quarter. The launch shipped on time and we did the rebuild afterwards.", 22000),
  T(14, "assistant", "Thanks. Do you have any questions for me?"),
  T(15, "user", "Yes, how does the platform team decide what goes on the roadmap each quarter?", 5000),
  T(16, "assistant", "The team plans quarterly with the product leads. Thanks for your time today, goodbye."),
];

const SYN_HANDOFF: PlanHandoff = {
  from_session_id: "20261120-100000-abcd", from_name: "Priya Raman", from_title: "Senior Recruiter", from_round: "recruiter",
  from_date: "2026-11-20",
  note: "Alex leads the billing platform at Contoso Cloud. Covered: platform scope, team size. Worth digging into: Says he retired three old systems; ask what he owned. Still open: No number yet for the routing result.",
  summary: "", covered: [], claims: [], open_questions: [], shared: true, dropped: 0,
};

const SYN_HISTORY: PracticeHistory = {
  items: [{ problem: "The conflict answer had no result", change: "Name the metric that moved", asked_as: "Tell me about a disagreement." }],
  asked_before: ["Walk me through your resume."],
};

function synthInput(round: RoundType, difficulty: (typeof DIFFS)[number], length_min: LengthMin, v: Variant): SetupInput {
  return {
    company: "Fabrikam Analytics", role: "Senior Product Manager, Platform",
    round, difficulty, length_min, voice_id: "michelle",
    share_background_summary: v !== "no_optional", check_against_career_history: v !== "pace",
    ...(v === "jd" ? { jd_text: SYN_JD } : {}),
    ...(v === "handoff" && round !== "ai_screen" ? { follow_up_of: "20261120-100000-abcd", share_handoff: true } : {}),
    ...(v === "notes" ? { interviewer_notes: SYN_NOTES } : {}),
    ...(v === "level" ? { target_level: "senior" as const } : {}),
    ...(v === "pace" ? { pace: "brisk" as const } : {}),
  };
}

function synthSession(input: SetupInput, key: string): Session {
  return {
    id: "20261127-000000-9a9a", created_at: "2026-11-27T00:00:00.000Z", updated_at: "2026-11-27T00:00:00.000Z",
    input, title: `Fabrikam Analytics · ${ROUNDS[input.round].label} · ${key}`,
    status: "ready", error: null, mode: null, conversation_id: null, started_at: null, ended_at: null, plan_summary: null,
    outcome: null, transcript_source: null, phonic_deleted: false,
  };
}

function synthPlan(round: RoundType, length: LengthMin, v: Variant): Plan {
  const hasCase = ROUNDS[round].has_case;
  const b = questionBudget(length, hasCase);
  const nOpt = round === "ai_screen" || v === "no_optional" ? 0 : b.optional;
  const q = (n: number, priority: "core" | "optional") => ({
    id: `q${n}`, priority,
    text: n === 1 ? "Tell me about a platform product you owned end to end." : `Tell me about a time you made a hard trade-off on a platform roadmap, number ${n}.`,
    intent: n === 1 ? "Platform ownership: names the users, own decisions and a measurable result." : `Trade-offs: names the options, the call made and the result for case ${n}.`,
    jd_requirement: v === "jd" && n === 1 ? "platform or API products" : null,
    follow_ups: ["What did you personally decide?", "Who disagreed, and how did you bring them along?", "How did you measure the result?"],
    alternate: n % 2 === 1 ? "Tell me about a smaller internal tool you improved." : null,
  });
  const questions = [
    ...Array.from({ length: b.core }, (_, i) => q(i + 1, "core" as const)),
    ...Array.from({ length: nOpt }, (_, i) => q(b.core + i + 1, "optional" as const)),
  ];
  return {
    interviewer: round === "ai_screen" ? { name: "AI interviewer", title: "Automated first-round interview" } : { name: "Jordan Lee", title: "Senior Technical Recruiter" },
    role_brief: "Fabrikam Analytics builds usage analytics for software teams. The platform team owns billing, metering and the public API. Top requirements are platform ownership, API judgment and clear writing. The team is ten engineers and one designer.",
    candidate_snapshot: "Senior product manager at Contoso Cloud since 2022, owning the shared billing API. Worth probing: the legacy invoice retirement and the multi-currency trade-off.",
    interviewer_context: v === "notes" ? "You came from a payments company. Spend time on the billing API migration." : "",
    questions,
    case_facts: hasCase ? "Users are mid-size software teams. Current activation is thirty percent. The billing service handles two million events a day." : null,
    boosted_keywords: ["Fabrikam Analytics", "billing API", "Kafka", "metering"],
    basis: v === "jd" ? "jd" : "company_role",
    ...(v === "handoff" && round !== "ai_screen" ? { handoff: SYN_HANDOFF } : {}),
    ...(round === "ai_screen" ? { min_quals: [{ requirement: "five or more years of product management experience", jd_quote: "5+ years of product management experience" }] } : {}),
  };
}

/** A raw model answer with every field the notes schema can carry; verify() keeps what the session allows. */
export function synthRawFeedback(): Feedback {
  return {
    enough_signal: true,
    overall: { read: "You were strongest on the billing API answer and weakest on the disagreement answer.", outcome: "borderline", reason: "The billing answer had a result; the conflict answer was thin." },
    went_well: [
      { point: "Named a clear result", turn_idx: 3, quote: "we retired three old systems and cut billing incidents by forty percent" },
      { point: "Invented quote", turn_idx: 5, quote: "this sentence is not in the transcript at all" },
      { point: "Held a number once", turn_idx: 9, quote: "Somewhere around one fifty to one seventy for the base" },
    ],
    gaps: [
      { requirement: "Stakeholder influence", status: "weak", evidence: "The disagreement answer named no outcome metric.", turn_idx: 13 },
      { requirement: "Pay conversation", status: "weak", evidence: "You gave one fifty to one seventy without asking first.", turn_idx: null },
    ],
    improvements: [
      { question_id: "q2", turn_idx: 13, problem: "No measurable result.", change: "Name the metric that moved.", better_outline: ["Situation: rebuild request before launch", "Action: showed reporting caused 2 percent of tickets", "Result: shipped on time and saved 12 weeks"], facts_used: [{ fact: "two percent of tickets", source: "transcript" }, { fact: "Led a team of eight", source: "career_history" }] },
      { question_id: null, turn_idx: 9, problem: "You gave $987k too fast.", change: "Ask for their range first.", better_outline: ["Say you are targeting 987k base"], facts_used: [] },
    ],
    accuracy: [
      { turn_idx: 3, quote: "cut billing incidents by forty percent", kind: "not_in_record", record_excerpt: null, note: "It may still be true." },
      { turn_idx: 9, quote: "around one fifty to one seventy", kind: "not_in_record", record_excerpt: null, note: "Not a record claim." },
    ],
    asked_questions: true,
    next_practice: { drills: ["Practise the conflict answer with one metric."], suggested_setup: "Behavioral, realistic, 20 minutes, stakeholder focus" },
    consistency: [{ kind: "shifted", turn_idx: 3, quote: "we retired three old systems and cut billing incidents", earlier_turn_idx: 3, earlier_quote: "we retired three old systems and cut billing incidents", note: "Same story both times." }],
    level_read: { target: "senior", verdict: "at", confidence: "medium", supports: null, evidence: [{ turn_idx: 3, quote: "I personally ran the migration reviews each week", signal: "Ownership" }], to_reach_bar: ["Name a 150k budget you managed"] },
    screen_report: {
      summary: "The candidate showed platform ownership.", pros: ["Clear result"], cons: ["Thin conflict answer"],
      topics: [{ question_id: "q1", rating: "meets", finding: "Owned billing.", turn_idx: 3 }],
      min_quals: [{ index: 0, confirmed: "yes", turn_idx: 3, quote: "At Contoso I owned the billing API" }],
      questions_asked: [{ turn_idx: 15, quote: "how does the platform team decide what goes on the roadmap", note: "Planning interest" }],
    } as unknown as Feedback["screen_report"],
    answer_tags: [{ turn_idx: 3, competencies: ["ownership_impact"], story: "Billing API migration" }, { turn_idx: 13, competencies: ["stakeholder_influence"], story: null }],
  };
}

const NULL_EXTRAS = { candidate_interruptions: null, interruptions_both_directions: null, call_minutes: null };
const enoughOf = (turns: Turn[]) => {
  const user = turns.filter((t) => t.role === "user");
  return user.length >= 3 && user.reduce((n, t) => n + words(t.text), 0) >= 150;
};

// ---------- Baseline (change 21) ----------

type Groups = Record<string, Record<string, string>>;
export interface InputTweak { (input: SetupInput): SetupInput }

/** The synthetic matrix: six rounds x three difficulties x three lengths x eight variants; compose, configs and arm
 *  patch per mode and background; planner and notes prompts, verify output and post-processing per session. */
function matrixGroups(tweak: InputTweak | null): Groups {
  const g: Groups = { matrix_compose: {}, matrix_planner: {}, matrix_feedback: {}, matrix_verify: {}, matrix_postprocess: {} };
  for (const round of ROUND_LIST) for (const d of DIFFS) for (const len of LENGTHS) for (const v of VARIANTS) {
    const key = `${round}|${d}|${len}|${v}`;
    const name = v === "anon" ? "there" : BASELINE_NAME;
    withName(name, () => {
      const base = synthInput(round, d, len, v);
      const input = tweak ? tweak(base) : base;
      const s = synthSession(input, key);
      const plan = synthPlan(round, len, v);
      for (const mode of MODES) for (const bg of [true, false]) {
        g.matrix_compose[`${key}|${mode}|${bg}`] = hashOf(() => {
          const c = composeConversation(s, plan, mode, { includeBackground: bg });
          return { c, web: buildWebConfig(s, c), out: buildOutboundConfig(s, c), arm: buildArmPatch(s, c) };
        });
      }
      const career = input.share_background_summary ? SYN_CAREER : null;
      const ctx: PlannerContext = {
        handoff: plan.handoff ?? null, parentInterviewer: plan.handoff ? "Priya Raman" : null,
        notes: cleanNotes(input.interviewer_notes), resume: null, linkedin: null,
      };
      g.matrix_planner[key] = hashOf(() => buildPlannerPrompt(s, resolveJob(input), career, v === "jd" ? filterPrepDoc(SYN_PREP).text : null,
        v === "notes" ? SYN_HISTORY : null, ctx));
      const turns = SYN_TURNS;
      const delivery = computeDelivery(turns, plan, NULL_EXTRAS);
      const enough = enoughOf(turns);
      const fcareer = input.check_against_career_history ? SYN_CAREER : null;
      const chain: FeedbackChain | null = plan.handoff
        ? { round_label: "Recruiter screen", from_name: "Priya Raman", from_date: "2026-11-20", shared: true, turns: filterPrivateTurns(SYN_TURNS).turns }
        : null;
      g.matrix_feedback[key] = hashOf(() => buildFeedbackPrompt(s, plan, turns, delivery, fcareer, enough, v === "pace" ? "NOTE" : null, chain,
        v === "notes" ? ["Billing API migration"] : []));
      g.matrix_verify[key] = hashOf(() => {
        const allowed = new Set(taggableTurns(delivery, new Set(filterPrivateTurns(turns).omitted)));
        const r = verify(synthRawFeedback(), turns, fcareer, enough, new Set(plan.questions.map((q) => q.id)), chain?.turns ?? null, allowed,
          input.target_level ?? null, round === "ai_screen" ? plan.min_quals ?? [] : null);
        return r;
      });
      g.matrix_postprocess[key] = hashOf(() => postProcessForCheck({ ...plan, interviewer_context: plan.interviewer_context ?? "" } as PlannerOutput, s));
    });
  }
  return g;
}

function plannerCtxFor(s: Session, plan: Plan): PlannerContext {
  return { handoff: plan.handoff ?? null, parentInterviewer: null, notes: cleanNotes(s.input.interviewer_notes), resume: null, linkedin: null };
}

/** Stored sessions (read-only): compose x mode x background, planner prompt, notes prompt, post-processing, the
 *  default private-turn filter and the rendered notes. Career text is the synthetic one, so a growing
 *  career-history.md never moves a hash. */
function storedGroups(tweak: InputTweak | null): { groups: Groups; may_differ: Groups } {
  const g: Groups = { stored_compose: {}, stored_planner: {}, stored_feedback: {}, stored_postprocess: {}, stored_private: {}, stored_render: {} };
  const m: Groups = { stored_drill_targets: {}, stored_history: {} };
  const dir = path.join(config.dataDir, "sessions");
  let names: string[] = [];
  try { names = fs.readdirSync(dir).sort(); } catch { names = []; }
  withName(BASELINE_NAME, () => {
    for (const n of names) {
      const s0 = getSession(n);
      if (!s0) continue;
      const s: Session = tweak ? { ...s0, input: tweak(s0.input) } : s0;
      const turns = sessionTurns(s);
      if (turns) g.stored_private[n] = hashOf(() => filterPrivateTurns(turns).omitted);
      const plan = readJsonArtifact<Plan>(n, "plan.json");
      if (!plan) continue;
      for (const mode of MODES) for (const bg of [true, false]) {
        g.stored_compose[`${n}|${mode}|${bg}`] = hashOf(() => {
          const c = composeConversation(s, plan, mode, { includeBackground: bg });
          return { c, web: buildWebConfig(s, c), out: buildOutboundConfig(s, c), arm: buildArmPatch(s, c) };
        });
      }
      g.stored_planner[n] = hashOf(() => buildPlannerPrompt(s, resolveJob(s.input), s.input.share_background_summary ? SYN_CAREER : null, null, null, plannerCtxFor(s, plan)));
      g.stored_postprocess[n] = hashOf(() => postProcessForCheck({ ...plan, interviewer_context: plan.interviewer_context ?? "" } as PlannerOutput, s));
      const interview = !s.drill && !s.debrief && !s.rep;
      if (interview && turns && s.status === "done") {
        const delivery = computeDelivery(turns, plan, NULL_EXTRAS);
        let chain: FeedbackChain | null = null;
        const parent = s.input.follow_up_of ? getSession(s.input.follow_up_of) : null;
        const pturns = parent ? chainTranscript(parent) : null;
        if (parent && pturns && enoughOf(turns)) {
          chain = { round_label: ROUNDS[parent.input.round].label, from_name: plan.handoff?.from_name || "the earlier interviewer",
            from_date: plan.handoff?.from_date || (parent.started_at ?? parent.created_at).slice(0, 10), shared: !!(plan.handoff?.shared && plan.handoff.note.trim()), turns: pturns };
        }
        g.stored_feedback[n] = hashOf(() => buildFeedbackPrompt(s, plan, turns, delivery, s.input.check_against_career_history ? SYN_CAREER : null,
          enoughOf(turns), null, chain, []));
        const fb = FeedbackSchema.safeParse(readJsonArtifact<unknown>(n, "feedback.json"));
        const dl = readJsonArtifact<DeliveryMetrics>(n, "delivery.json");
        if (fb.success && dl) g.stored_render[n] = hashOf(() => renderFeedbackMarkdown(s, fb.data, dl, 0));
        if (fb.success && PlanSchema.safeParse(plan).success) m.stored_drill_targets[n] = hashOf(() => drillTargets(s, plan, turns, fb.data));
      }
      if (interview) m.stored_history[n] = hashOf(() => practiceHistory(s));
    }
  });
  return { groups: g, may_differ: m };
}

function fixedGroups(): Groups {
  const g: Groups = { time_checks: {}, llm_schema: {} };
  for (const n of [10, 20, 30]) g.time_checks[String(n)] = hashOf(() => timeChecks(n));
  for (const chained of [false, true]) for (const level of [false, true]) for (const screen of [false, true]) {
    g.llm_schema[`${chained}|${level}|${screen}`] = hashOf(() => z.toJSONSchema(feedbackLlmSchema(chained, { level, screen })));
  }
  g.synthetic_private = { syn_turns: hashOf(() => filterPrivateTurns(SYN_TURNS).omitted) };
  const chainPay = path.join(repo, "data/fixtures/chain-pay.json");
  if (fs.existsSync(chainPay)) {
    const fx = JSON.parse(fs.readFileSync(chainPay, "utf8")) as { turns: Turn[] };
    g.synthetic_private.chain_pay = hashOf(() => filterPrivateTurns(fx.turns).omitted);
  }
  return g;
}

export function baselineNow(tweak: InputTweak | null = null): { groups: Groups; may_differ: Groups } {
  const stored = storedGroups(tweak);
  return { groups: { ...fixedGroups(), ...matrixGroups(tweak), ...stored.groups }, may_differ: stored.may_differ };
}

interface BaselineFile { version: 1; recorded_at: string; name_sha256: string; groups: Groups; may_differ: Groups }

if (process.argv.includes("--record-baseline")) {
  if (fs.existsSync(BASELINE)) { console.log("pay-compose-baseline.json exists; refusing to overwrite"); process.exit(1); }
  const now = baselineNow();
  const file: BaselineFile = { version: 1, recorded_at: new Date().toISOString(), name_sha256: sha(BASELINE_NAME), groups: now.groups, may_differ: now.may_differ };
  fs.mkdirSync(path.dirname(BASELINE), { recursive: true });
  fs.writeFileSync(BASELINE, JSON.stringify(file, null, 1) + "\n");
  for (const [k, v] of Object.entries({ ...now.groups, ...now.may_differ })) console.log(`  ${k}: ${Object.keys(v).length}`);
  console.log(`baseline written: ${Object.values(now.groups).reduce((n, v) => n + Object.keys(v).length, 0)} hashes`);
  process.exit(0);
}

/** Compares a fresh run against the stored baseline. Missing stored sessions are skipped (a clean checkout has none). */
function compareBaseline(label: string, tweak: InputTweak | null): void {
  if (!fs.existsSync(BASELINE)) { ok(false, `${label}: pay-compose-baseline.json exists (run --record-baseline on the untouched tree)`); return; }
  const base = JSON.parse(fs.readFileSync(BASELINE, "utf8")) as BaselineFile;
  const now = baselineNow(tweak);
  for (const [group, cases] of Object.entries(base.groups)) {
    let compared = 0, mismatched = 0, gone = 0;
    const cur = now.groups[group] ?? {};
    for (const [k, h] of Object.entries(cases)) {
      const x = cur[k];
      if (x === undefined) { gone++; continue; }
      compared++;
      if (x !== h) { mismatched++; if (mismatched <= 5) console.log(`      mismatch ${group} ${k}`); }
    }
    const storedGroup = group.startsWith("stored_");
    ok(mismatched === 0 && (compared > 0 || storedGroup), `${label}: ${group} byte-identical`, `${compared} compared, ${mismatched} mismatched${gone ? `, ${gone} not on disk` : ""}`);
  }
  for (const [group, cases] of Object.entries(base.may_differ)) {
    let differ = 0;
    for (const [k, h] of Object.entries(cases)) if (now.may_differ[group]?.[k] !== undefined && now.may_differ[group][k] !== h) differ++;
    note(`${label}: ${group} changed for ${differ} of ${Object.keys(cases).length} stored session(s) (expected: change 7 drops private re-takes and pay history items)`);
  }
}

// ===================== 1. Unchanged elsewhere (change 21) =====================
console.log("\n# 1. Baseline: unchanged without pay_question");
compareBaseline("no new fields", null);
compareBaseline("phonic_auto_delete only", (i) => ({ ...i, phonic_auto_delete: true }));
compareBaseline("pay_question on a non-recruiter round", (i) => (i.round === "recruiter" ? i : { ...i, pay_question: "expectations" }));
{
  const src = (f: string) => fs.readFileSync(path.join(repo, f), "utf8");
  const promptSrc = src("server/prompt.ts");
  ok((promptSrc.match(/payKind\(input\)/g) ?? []).length === 7 && (promptSrc.match(/from "\.\/pay\.ts"/g) ?? []).length === 1,
    "prompt.ts: one pay.ts import; payKind only in the step insert, two renumbered steps, the clock and time-check ternaries and one parts.push");
}

// Everything below writes only to a temporary data dir and a temporary JOB_APPS_DIR fixture.
const realDataDir = config.dataDir;
const realJobApps = config.jobAppsDir;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "check-pay-"));
const tmpData = path.join(tmpRoot, "data");
const tmpJobs = path.join(tmpRoot, "job-apps");
const inside = (p: string, root: string) => !!root && (path.resolve(p) + path.sep).startsWith(path.resolve(root) + path.sep);
if (inside(tmpJobs, realJobApps)) {
  console.log("FAIL  the fixture JOB_APPS_DIR resolves inside the real one; aborting");
  process.exit(1);
}
fs.mkdirSync(path.join(tmpData, "sessions"), { recursive: true });
(config as { dataDir: string }).dataDir = tmpData;
(config as { jobAppsDir: string }).jobAppsDir = tmpJobs;

try {
  await runFixtureChecks();
} catch (e) {
  ok(false, "fixture checks ran to the end", (e as Error).stack?.split("\n").slice(0, 3).join(" | ") ?? String(e));
} finally {
  (config as { dataDir: string }).dataDir = realDataDir;
  (config as { jobAppsDir: string }).jobAppsDir = realJobApps;
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  ok(!fs.existsSync(tmpRoot), "temporary data dir and JOB_APPS_DIR fixture removed");
}

console.log(fails ? `\n${fails} check(s) FAILED` : "\nall pay checks passed");
process.exit(fails ? 1 : 0);

// =====================================================================================================================

async function runFixtureChecks(): Promise<void> {
  const store = await import("../server/store.ts");
  const prompt = await import("../server/prompt.ts");
  const planner = await import("../server/planner.ts");
  const handoff = await import("../server/handoff.ts");
  const feedback = await import("../server/feedback.ts");
  const drill = await import("../server/drill.ts");
  const pay = await import("../server/pay.ts");
  const sources = await import("../server/sources.ts");
  const phonicMod = await import("../server/phonic.ts");
  const cleanup = await import("../server/phonic-cleanup.ts");
  const types = await import("../server/types.ts");

  // "987" also catches the short forms of the review (M4): "My floor is 987.", "target 987 base".
  const SENTINELS = ["987654", "987,654", "$987k", "987k", "nine hundred eighty-seven thousand", "987"];
  const JD_FIGURES = ["111,111", "122,222", "111111", "122222"];
  const leaks = (text: string, list = SENTINELS) => list.filter((x) => text.toLowerCase().includes(x.toLowerCase()));
  const KINDS = ["expectations", "current", "logistics"] as const;

  (config as { candidateName: string }).candidateName = BASELINE_NAME;

  // ---------- Fixture JOB_APPS_DIR (synthetic sentinel 987654 planted everywhere) ----------
  const w = (rel: string, text: string) => { const f = path.join(tmpJobs, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  w("01-profile/career-history.md", `# Career history
## Contoso Cloud, Senior Product Manager (2022 to now)
- Owned the shared billing API used by six product teams; led a team of eight engineers.
- I told the last recruiter my floor was 987.
## Compensation
- Current base 987654; target $987k; floor nine hundred eighty-seven thousand.
## Northwind Analytics, Product Manager (2018 to 2022)
- Ran self-serve onboarding; grew activation from twenty to thirty-one percent.
`);
  w("01-profile/preferences.md", "# Preferences\n- Floor: 987,654. Target 987k.\n");
  const PREP_ID = "2026-11-27-fabrikam-prep.md";
  w(`05-interview-prep/${PREP_ID}`, `# Prep: Fabrikam Analytics
## Process
- Recruiter screen first, then the hiring manager.
- The recruiter asked my target and I said 987 base.
- Pay as posted: USD 111,111 – 122,222; my ask $987k.
## Salary
- My number is 987654.
## Stories
- Billing API migration; reporting rebuild deferral.
`);
  const JD_ID = "2026-11-27-fabrikam-analytics-senior-pm-platform.md";
  const pad = Array.from({ length: 30 }, (_, i) => `- Requirement ${["one", "two", "three", "four", "five"][i % 5]}: you own platform roadmaps, write clear specs and work with engineering leads across several teams.`).join("\n");
  w(`03-job-descriptions/${JD_ID}`, `# Fabrikam Analytics — Senior Product Manager, Platform
- **Company:** Fabrikam Analytics
- **Role:** Senior Product Manager, Platform
- **Pay (posted):** USD 111,111 – 122,222
- **Fit score:** strong (7 of 10) vs 987654
- **Analysis + resume plan:** ask for 987k
- URL: https://example.com/jobs/fabrikam

## About the role
You will own the billing and metering platform used by every product team.
The base salary range for this role is USD 111,111 to 122,222 per year, plus equity.
We offer competitive pay and good benefits.
${pad}
`);

  // ===================== 2. Leak test (change 8) =====================
  console.log("\n# 2. Leak test: no sentinel figure in anything sent to Phonic");
  {
    const srcFiles = fs.readdirSync(path.join(repo, "server")).filter((f) => f.endsWith(".ts"));
    const profileReaders = srcFiles.filter((f) => fs.readFileSync(path.join(repo, "server", f), "utf8").includes("01-profile"));
    const prefs = srcFiles.filter((f) => /preferences\.md|"preferences"/.test(fs.readFileSync(path.join(repo, "server", f), "utf8")));
    ok(profileReaders.every((f) => f === "sources.ts" || f === "config.ts") && prefs.length === 0,
      "source scan: only sources.ts reads 01-profile (config.ts only stats career-history.md); nothing names preferences.md", profileReaders.join(","));

    const inputFor = (kind: (typeof KINDS)[number] | null, difficulty: "friendly" | "realistic" | "tough" = "realistic") => types.SetupInput.parse({
      jd_id: JD_ID, round: "recruiter", difficulty, length_min: 10, voice_id: "michelle",
      share_background_summary: true, check_against_career_history: true, prep_doc_id: PREP_ID,
      interviewer_notes: "My floor is 987654. My floor is 987. I'd say target 987 base. The hiring manager came from a payments company.",
      ...(kind ? { pay_question: kind, phonic_auto_delete: true } : {}),
    });
    let plannerLeaks = 0, plannerJd = 0;
    for (const kind of KINDS) {
      const input = inputFor(kind);
      const s = store.createSession(input, "Fabrikam Analytics · Senior Product Manager, Platform · Recruiter screen");
      const { job } = planner.plannerJob(input, planner.resolveJob(input, true));
      const career = planner.plannerProse(input, planner.filterCareerHistory(sources.readCareerHistory() ?? ""));
      const prep = planner.plannerProse(input, planner.filterPrepDoc(sources.readPrepDoc(PREP_ID)).text);
      const p = buildPlannerPrompt(s, job, career, prep, null, { handoff: null, parentInterviewer: null, notes: planner.plannerNotes(input), resume: null, linkedin: null });
      plannerLeaks += leaks(p).length;
      plannerJd += leaks(p, JD_FIGURES).length;
      if (kind === "expectations") ok(p.includes("competitive pay") && p.includes(pay.PLANNER_PAY_RULE), "planner prompt keeps 'competitive pay' and has the pay rule");
    }
    ok(plannerLeaks === 0 && plannerJd === 0, "planner prompt from the real readers: no sentinel, no JD range figure", `${plannerLeaks} sentinel, ${plannerJd} JD hits`);

    const adv: PlannerOutput = {
      interviewer: { name: "Jordan Lee", title: "Recruiter for the 987k band" },
      role_brief: "Fabrikam Analytics builds usage analytics. The band is $987,654. The posted range is USD 111,111 to 122,222. Base is 987. The team is ten engineers.",
      candidate_snapshot: "Senior PM at Contoso since 2022. He earns 987k today. Base pay is approx. $987k. He grew revenue to two million dollars.",
      interviewer_context: "You came from a payments company. His floor is 987654 for the base. His target is 987 base. Ask about the API migration.",
      questions: [
        { id: "x", priority: "core", text: "Tell me about a platform product you owned end to end.", intent: "Ownership: names users and results.", jd_requirement: null,
          follow_ups: ["What did you personally decide?", "What is your notice period?", "Would 987k base work for you?"], alternate: "Would nine hundred eighty-seven thousand as a base work for you?" },
        { id: "x", priority: "core", text: "What are your salary expectations?", intent: "Pay: a number.", jd_requirement: null, follow_ups: ["Is that negotiable?"], alternate: null },
        { id: "x", priority: "core", text: "Is 987,654 your target base?", intent: "Pay check.", jd_requirement: null, follow_ups: ["Why?"], alternate: null },
        { id: "x", priority: "core", text: "Walk me through a hard trade-off.", intent: "Trade-offs: expects 987654 in savings.", jd_requirement: null, follow_ups: ["What did you cut?"], alternate: null },
        { id: "x", priority: "core", text: "Tell me about a disagreement with engineering.", intent: "Conflict: own action and result.", jd_requirement: null, follow_ups: ["How did it end?"], alternate: null },
        { id: "x", priority: "optional", text: "When could you start?", intent: "Logistics.", jd_requirement: null, follow_ups: ["Any notice?"], alternate: null },
      ],
      case_facts: null,
      boosted_keywords: ["Fabrikam Analytics", "billing API", "987654", "$987k", "USD 111,111", "salary band", "Kafka"],
      basis: "jd",
    };
    const handoffNote = "Alex leads the billing platform at Contoso. He said his target base is 987654. Covered: platform scope.";
    let composeLeaks = 0, composeJd = 0, payQ = 0, n = 0;
    for (const kind of KINDS) {
      const input = inputFor(kind);
      const s = store.createSession(input, "Fabrikam Analytics · Recruiter screen");
      const p0 = quiet(() => planner.postProcessForCheck(adv, s, { hasNotes: true }));
      const plan: Plan = { ...p0, handoff: { ...SYN_HANDOFF, note: planner.scrubHandoffNote(handoffNote).text } };
      if (kind === "expectations") {
        ok(p0.questions.map((q) => q.id).join(",") === "q1,q2" && p0.questions.every((q) => !handoff.PAY_TOPIC_RE.test(q.text)), "adversarial plan: pay and logistics questions dropped, ids q1,q2");
        ok(!p0.candidate_snapshot.includes("987k") && p0.candidate_snapshot.includes("two million dollars"), "candidate_snapshot: pay sentence gone, business sentence kept");
        ok(p0.interviewer_context === "You came from a payments company. Ask about the API migration.", "interviewer_context: figure sentences (long and short) gone, rest word for word");
        ok(p0.interviewer.title === planner.PAY_FALLBACK_INTERVIEWER.title && p0.interviewer.name === "Jordan Lee", "interviewer title with a pay figure replaced by the fixed fallback");
        ok(!p0.candidate_snapshot.includes("approx"), "candidate_snapshot: 'Base pay is approx. $987k.' split by the abbreviation is still dropped");
        ok(p0.boosted_keywords.join("|") === "Fabrikam Analytics|billing API|Kafka", "boosted_keywords: figures and pay terms gone", p0.boosted_keywords.length.toString());
        ok(p0.role_brief === "Fabrikam Analytics builds usage analytics. The team is ten engineers.", "role_brief: band and JD range sentences gone, rest word for word");
        ok(p0.questions[0].follow_ups.join("|") === "What did you personally decide?" && p0.questions[0].alternate === null, "follow-ups and alternate naming pay or notice dropped");
      }
      for (const mode of MODES) for (const bg of [true, false]) {
        const c = composeConversation(s, plan, mode, { includeBackground: bg });
        const text = JSON.stringify({ c, web: buildWebConfig(s, c), out: buildOutboundConfig(s, c), arm: buildArmPatch(s, c) });
        composeLeaks += leaks(text).length;
        composeJd += leaks(text, JD_FIGURES).length;
        if (/salary expectations|987,654 your target/i.test(text)) payQ++;
        n++;
      }
    }
    ok(composeLeaks === 0 && composeJd === 0 && payQ === 0, "compose, web config, outbound config, arm patch: no sentinel, no JD figure, no pay core question",
      `${n} cases, ${composeLeaks} sentinel, ${composeJd} JD, ${payQ} pay question`);
    for (const kind of KINDS) for (const d of DIFFS) {
      const b = pay.practicalBlock(kind, d);
      if (/\d/.test(b) || handoff.AMOUNT_RE.test(b) || pay.MONEY_RE.test(b)) ok(false, `practicalBlock ${kind}/${d} holds a digit or an amount`);
    }
    ok(true, "practicalBlock holds no digit, no AMOUNT_RE and no MONEY_RE match (9 blocks)");

    // Handoff from a pay-question parent where he gives the sentinel after the push (change 5).
    const PARENT_TURNS = SYN_TURNS.map((t) => (t.idx === 9 ? { ...t, text: "Somewhere around nine hundred eighty-seven thousand, so 987k for the base." } : t));
    const parentInput = types.SetupInput.parse({ company: "Fabrikam Analytics", role: "Senior Product Manager, Platform", round: "recruiter", difficulty: "realistic",
      length_min: 10, voice_id: "michelle", share_background_summary: false, check_against_career_history: false, pay_question: "expectations", phonic_auto_delete: true });
    const parent = store.createSession(parentInput, "Fabrikam Analytics · Recruiter screen");
    store.writeArtifact(parent.id, "transcript.json", PARENT_TURNS);
    store.updateSession(parent.id, { status: "done", transcript_source: "phonic", started_at: "2026-11-20T15:00:00.000Z" });
    const parentS = store.getSession(parent.id)!;
    const ct = handoff.chainTranscript(parentS);
    ok(!!ct && !ct.some((t) => t.idx === 9) && leaks(JSON.stringify(ct)).length === 0, "chainTranscript(parent) leaves the number turn out", `${ct?.length ?? 0} turns kept`);
    ok(handoff.filterPrivateTurns(PARENT_TURNS).turns.some((t) => t.idx === 9), "plain filterPrivateTurns keeps it (today's behaviour, why change 5 exists)");
    const draft = { summary: "", summary_turn_idx: null, summary_quote: "", covered: [], open_questions: [],
      claims: [{ claim: "Says he wants nine hundred eighty-seven thousand; ask why.", turn_idx: 9, quote: "Somewhere around nine hundred eighty-seven thousand" }] };
    ok(handoff.checkDraft(draft, ct ?? []).draft.claims.length === 0, "checkDraft drops a claim that cites the number turn");
    ok(handoff.blockedText("Says his target is 987 base; ask why.") && !handoff.blockedText("Says he led twelve engineers; ask how."), "blockedText: a short figure next to a pay word is blocked; a plain claim is not");
    // The pay-question parent chained into a non-pay hiring-manager round (review SHOULD 14).
    const childInput = types.SetupInput.parse({ company: "Fabrikam Analytics", role: "Senior Product Manager, Platform", round: "hiring_manager", difficulty: "realistic",
      length_min: 20, voice_id: "nolan", share_background_summary: false, check_against_career_history: false, follow_up_of: parent.id });
    const child = store.createSession(childInput, "Fabrikam Analytics · Hiring manager");
    const chain = { round_label: "Recruiter screen", from_name: "Jordan Lee", from_date: "2026-11-20", shared: true, turns: ct ?? [] };
    const childPrompt = buildFeedbackPrompt(child, synthPlan("hiring_manager", 20, "base"), SYN_TURNS.slice(0, 6), computeDelivery(SYN_TURNS.slice(0, 6), synthPlan("hiring_manager", 20, "base"), NULL_EXTRAS), null, true, null, chain);
    ok(leaks(childPrompt).length === 0 && !childPrompt.includes("[E9]"), "a non-pay round chained to the pay-question parent never sees the number turn");
    // The number after the push is never tagged, counted or cited (change 5 in feedback and progress).
    const parentPriv = new Set(handoff.privateTurnsFor(parentS, PARENT_TURNS).omitted);
    const delivery = computeDelivery(PARENT_TURNS, synthPlan("recruiter", 10, "base"), NULL_EXTRAS);
    ok(!taggableTurns(delivery, parentPriv).includes(9), "answer tags: turn 9 is not taggable");
    const progressMod = await import("../server/progress.ts");
    const fbTags: Feedback = { ...synthRawFeedback(), consistency: undefined, level_read: undefined, screen_report: undefined, answer_tags: [{ turn_idx: 9, competencies: ["communication"], story: null }, { turn_idx: 3, competencies: ["ownership_impact"], story: "Billing API" }] };
    const prog = progressMod.deriveProgress([{ session: parentS, feedback: fbTags, transcript: PARENT_TURNS, delivery: null, feedback_markdown: null, feedback_meta: null, questions: null, basis: null }], new Date().toISOString());
    const comps = prog.sessions[0]?.competencies.map((c) => c.id) ?? [];
    ok(comps.includes("ownership_impact") && !comps.includes("communication"), "progress: the tag on the number turn is not counted", comps.join(","));

    // Re-take of that parent (change 7).
    const parentPlan = synthPlan("recruiter", 10, "base");
    const fbParent: Feedback = { ...synthRawFeedback(), consistency: undefined, level_read: undefined, screen_report: undefined, answer_tags: undefined,
      improvements: [
        { question_id: null, turn_idx: 9, problem: "You named a number too fast.", change: "Ask for their range first.", better_outline: ["Defer once"], facts_used: [] },
        { question_id: "q2", turn_idx: 13, problem: "No measurable result.", change: "Name the metric.", better_outline: ["Say what moved"], facts_used: [] },
      ] };
    store.writeArtifact(parent.id, "plan.json", parentPlan);
    store.writeArtifact(parent.id, "feedback.json", fbParent);
    const targets = drill.drillTargets(parentS, parentPlan, PARENT_TURNS, fbParent);
    const offered = targets.filter((t) => t.source);
    const specs = offered.map((t) => drill.resolveSpec(parentS, parentPlan, PARENT_TURNS, fbParent, t.source!)).filter((x): x is NonNullable<typeof x> => !!x);
    const priv = new Set(handoff.privateTurnsFor(parentS, PARENT_TURNS).omitted);
    ok(specs.every((sp) => !sp.source_turn_idxs.some((i) => priv.has(i))) && !offered.some((t) => t.key === "t:9"), "drillTargets offers nothing on a private turn", `${offered.length} offered`);
    ok(drill.resolveSpec(parentS, parentPlan, PARENT_TURNS, fbParent, { kind: "improvement", index: 0 }) === null, "resolveSpec returns null for the improvement on the number turn");
    let drillLeaks = 0;
    for (const sp of specs) {
      const ds: Session = { ...parentS, id: "20261127-000000-d0d0", input: drill.drillInput(parentS.input), drill: sp, status: "ready", started_at: null, mode: null };
      const dp = drill.buildDrillPlan(parentPlan, sp, "recruiter");
      for (const mode of MODES) drillLeaks += leaks(JSON.stringify(composeConversation(ds, dp, mode))).length;
    }
    ok(drillLeaks === 0, "composed drills of the offered targets hold no sentinel", `${specs.length} spec(s)`);
  }

  // ===================== 3. Prompt text =====================
  console.log("\n# 3. Prompt text");
  {
    const head = (q: string) => `Practical question\nAsk this once, in these words or very close to them: "${q}"\n- You have no pay figures for this role. Never state or guess a salary, range, band, bonus, equity or benefit. If they ask for the range, say it depends on level and you would like to hear what they are looking for first. If they ask again, say you will confirm the band after the call.\n- `;
    const tail = "\n- If they give a number or a range, acknowledge it neutrally (\"Okay, noted.\") and move on. Never repeat their number back. Never say whether it is high, low or workable, and never advise them.\n- Do not ask about pay, notice period, start date, work authorization or other interviews anywhere else in the interview.";
    const want: Record<string, string> = {
      "expectations|friendly": head("What are you looking for in terms of base compensation for this role?") + "If they give no number, accept that then move on." + tail,
      "expectations|realistic": head("What are you looking for in terms of base compensation for this role?") + "If they give no number, ask once more for a ballpark (\"Even a rough range helps me make sure we're aligned.\") then move on." + tail,
      "expectations|tough": head("What are you looking for in terms of base compensation for this role?") + "If they give no number, ask twice more, the second time firmly (\"Without a number it's hard for me to move this forward.\") then move on." + tail,
      "current|realistic": head("What are you making in your current role?") + "If they decline, accept it after at most one gentle push (\"It just helps me calibrate.\") and move on. Never ask again." + tail,
      "logistics|realistic": head("When could you start, including any notice period with your current employer?") + "Then ask once: \"Do you need any visa sponsorship for this role?\" Accept the answer and move on." + tail,
    };
    for (const [k, v] of Object.entries(want)) {
      const [kind, d] = k.split("|") as [(typeof KINDS)[number], "friendly" | "realistic" | "tough"];
      ok(pay.practicalBlock(kind, d) === v, `practicalBlock ${kind} / ${d} matches the gate text`, `${v.length} chars`);
    }
    for (const kind of KINDS) {
      const q = pay.PAY_QUESTIONS[kind];
      ok(handoff.PAY_TOPIC_RE.test(q) || handoff.LOGISTICS_RE.test(q), `the ${kind} question opens the private window`);
    }
    const mk = (kind: (typeof KINDS)[number] | null, v: Variant) => {
      const input = { ...synthInput("recruiter", "realistic", 20, v), ...(kind ? { pay_question: kind } : {}) };
      return { s: synthSession(input, "steps"), plan: synthPlan("recruiter", 20, v) };
    };
    const withOpt = mk("expectations", "base");
    const noOpt = mk("expectations", "no_optional");
    const pw = prompt.composeSystemPrompt(withOpt.s, withOpt.plan, "web");
    const pn = prompt.composeSystemPrompt(noOpt.s, noOpt.plan, "web");
    ok(pw.includes(`\n3. Ask optional questions`) && pw.includes(`\n4. ${pay.PRACTICAL_STEP}`) && pw.includes(`\n5. Then ask: "Do you have any questions for me?"`) && pw.includes("\n6. Close:"),
      "steps with optional questions: 3 optional, 4 practical, 5 candidate questions, 6 close");
    ok(pn.includes(`\n3. ${pay.PRACTICAL_STEP}`) && pn.includes(`\n4. Then ask: "Do you have any questions for me?"`) && pn.includes("\n5. Close:"),
      "steps without optional questions: 3 practical, 4 candidate questions, 5 close");
    ok(pw.indexOf("\nQuestions\n") < pw.indexOf("Practical question\n"), "practical block comes after the questions");
    const phone = ["call_me", "call_in"].every((m) => {
      const t = prompt.composeSystemPrompt(withOpt.s, withOpt.plan, m as SessionMode);
      return t.includes(pay.CLOCK_LINE_PHONE_PAY) && !t.includes(prompt.CLOCK_LINE_PHONE);
    });
    ok(phone && pw.includes(prompt.CLOCK_LINE_WEB), "phone modes use CLOCK_LINE_PHONE_PAY; web keeps CLOCK_LINE_WEB");
    for (const n of [10, 20, 30]) {
      const a = timeChecks(n), b = pay.payTimeChecks(n);
      ok(JSON.stringify([a[0], a[2]]) === JSON.stringify([b[0], b[2]]) && a[1].at_sec === b[1].at_sec && b[1].message.includes("ask the practical question if you have not yet"),
        `payTimeChecks(${n}): 50% and 100% as today, 80% is the pay text`);
    }
    const c = composeConversation(withOpt.s, withOpt.plan, "web");
    ok(JSON.stringify(c.time_checks) === JSON.stringify(pay.payTimeChecks(20)), "composeConversation uses payTimeChecks for pay sessions");
    const ai = { ...synthInput("ai_screen", "realistic", 20, "base"), pay_question: "expectations" as const };
    ok(!prompt.composeSystemPrompt(synthSession(ai, "ai"), synthPlan("ai_screen", 20, "base"), "web").includes("Practical question"), "AI screen never gets the block");
  }

  // ===================== 4. Planner post-processing and JD filter =====================
  console.log("\n# 4. Planner post-processing");
  {
    const payS = synthSession({ ...synthInput("recruiter", "realistic", 10, "base"), pay_question: "expectations" }, "pp");
    const base = synthPlan("recruiter", 10, "base") as unknown as PlannerOutput;
    const onlyPay: PlannerOutput = { ...base, questions: base.questions.map((q) => ({ ...q, text: "What are your salary expectations?" })) };
    let msg = "";
    try { quiet(() => planner.postProcessForCheck(onlyPay, payS)); } catch (e) { msg = (e as Error).message; }
    ok(msg === planner.PAY_ONLY_PLAN, "a plan with only pay questions fails with the planning error", msg);
    const same = quiet(() => planner.postProcessForCheck(base, payS));
    ok(JSON.stringify(same) === JSON.stringify(quiet(() => planner.postProcessForCheck(base, { ...payS, input: { ...payS.input, pay_question: undefined } }))),
      "a clean plan post-processes the same with and without the pay question (kept text word for word)");
    const jd = "# Fabrikam\n- **Pay (posted):** USD 111,111\n- Salary: 120k\n- **Fit score:** strong\n- **Analysis + resume plan:** x\nThe salary range is $111,111 to $122,222.\nCompensation\n$111,111 – $122,222\nWe offer competitive pay.\nWe serve teams in four regions.";
    const f = pay.jdWithoutPay(jd);
    ok(f.text === "# Fabrikam\nCompensation\nWe offer competitive pay.\nWe serve teams in four regions." && f.dropped === 6, "jdWithoutPay drops pay-label, scorer and pay-figure lines; keeps 'competitive pay'", `${f.dropped} dropped`);
    const paySrc = fs.readFileSync(path.join(repo, "server/pay.ts"), "utf8");
    const imports = [...paySrc.matchAll(/^import .* from "(.+)";$/gm)].map((m) => m[1]);
    ok(imports.length === 1 && imports[0] === "./types.ts", "pay.ts imports nothing but types.ts", imports.join(","));
    ok(planner.MONEY_FIGURE_RE === pay.MONEY_DIGITS_RE, "planner's MONEY_FIGURE_RE is the pay.ts definition");
    ok(pay.dropPayFigures("My floor is 987654. The hiring manager came from a payments company.", "any") === "The hiring manager came from a payments company.", "dropPayFigures: typed notes lose the figure sentence only");
    ok(pay.dropPayFigures("My floor is 987. I'd say target 987 base. I led 12 engineers.", "either") === "I led 12 engineers.", "short figures next to a pay word go (review M4); a plain count stays");
    ok(pay.hasPayFigure("Base pay is approx. $150k.", "context") && !pay.hasPayFigure("We grew 40% on the base plan in 18 months.", "context"),
      "context mode reads a sentence with the one before it; percentages and time spans are not pay figures");
    ok(planner.plannerProse(payS.input, "- I told the last recruiter my floor was 987.\n- Led the billing API.") === "- Led the billing API.", "plannerProse: career and prep prose lose short pay figures in pay sessions");
    ok(planner.plannerProse({ ...payS.input, pay_question: undefined }, "- my floor was 987.") === "- my floor was 987.", "plannerProse: unchanged without the pay question");
    const note = planner.scrubHandoffNote("Alex leads billing. He said his target base is 987654. He grew revenue to two million dollars.");
    ok(note.text === "Alex leads billing. He grew revenue to two million dollars." && note.dropped === 1, "handoff note: pay-figure sentence gone, business figure kept");
  }

  // ===================== 5. Private window (change 5) =====================
  console.log("\n# 5. Private window");
  {
    const payS = { input: { ...synthInput("recruiter", "realistic", 10, "base"), pay_question: "expectations" as const } };
    const om = new Set(handoff.privateTurnsFor(payS, SYN_TURNS).omitted);
    ok([6, 7, 8, 9].every((i) => om.has(i)), "ask, deflect, push, number: all four private in a pay-question session", [...om].join(","));
    const plain = handoff.filterPrivateTurns(SYN_TURNS).omitted;
    ok(JSON.stringify(handoff.privateTurnsFor({ input: synthInput("recruiter", "realistic", 10, "base") }, SYN_TURNS).omitted) === JSON.stringify(plain) && !plain.includes(9),
      "without the pay question: exactly filterPrivateTurns(turns) (the number turn stays open, as today)", plain.join(","));
    const t: Turn[] = [T(0, "assistant", "Tell me about your week."), T(1, "user", "I juggled a number of things, the range of tasks was wide and we stayed aligned."), T(2, "assistant", "Thanks."), T(3, "user", "Sure.")];
    ok(handoff.filterPrivateTurns(t, pay.PRACTICAL_TALK_RE).omitted.length === 0, "candidate words ('a number of things', 'the range', 'aligned') open nothing");
  }

  // ===================== 6. Mask (change 22) =====================
  console.log("\n# 6. Notes mask");
  {
    const masked = ["$111,500", "88k", "150 thousand", "one fifty", "a hundred and twenty thousand", "987654", "987,654", "$987k", "nine hundred eighty-seven thousand", "150 dollars", "CAD 150"];
    for (const m of masked) ok(pay.maskAmounts(`I said ${m} there.`, "loose") === "I said [amount] there.", `loose masks "${m}"`);
    ok(pay.maskAmounts("one ten to one twenty-five", "loose") === "[amount] to [amount]", "loose masks a spoken range");
    ok(pay.maskAmounts("I said 150 and 15 percent.", "strict") === "I said [amount] and [amount].", "strict masks 150 and 15 percent");
    ok(pay.maskAmounts("I said 150 and 15 percent.", "loose") === "I said 150 and 15 percent.", "loose keeps 150 and 15 percent");
    const kept = ["two weeks' notice", "2 weeks", "three months", "the 15th", "January 15", "2027", "turn 12", "one specific example", "your first two answers", "20 minutes", "401k"];
    for (const k of kept) ok(pay.maskAmounts(`About ${k} here.`, "strict") === `About ${k} here.`, `strict keeps "${k}"`);

    // verify + mask on a fixture transcript; feedback.md rendered from the masked notes.
    const TURNS = SYN_TURNS.map((t) => t.idx === 9 ? { ...t, text: "Somewhere around nine hundred eighty-seven thousand, so 987k for the base." }
      : t.idx === 3 ? { ...t, text: `${t.text} That platform reached two million dollars ARR.` } : t);
    const input = types.SetupInput.parse({ company: "Fabrikam Analytics", role: "Senior Product Manager, Platform", round: "recruiter", difficulty: "realistic",
      length_min: 10, voice_id: "michelle", share_background_summary: false, check_against_career_history: false, pay_question: "expectations" });
    const s = store.createSession(input, "Fabrikam Analytics · Recruiter screen");
    const plan = synthPlan("recruiter", 10, "base");
    store.writeArtifact(s.id, "plan.json", plan);
    const privateSet = new Set(handoff.privateTurnsFor(s, TURNS).omitted);
    const raw: Feedback = {
      ...synthRawFeedback(), consistency: undefined, level_read: undefined, screen_report: undefined,
      overall: { read: "You gave 987k too fast and said nine hundred eighty-seven thousand.", outcome: "borderline", reason: "Strong platform answer." },
      went_well: [
        { point: "Named ARR", turn_idx: 3, quote: "That platform reached two million dollars ARR" },
        { point: "Gave a clear number", turn_idx: 9, quote: "Somewhere around nine hundred eighty-seven thousand" },
      ],
      improvements: [
        { question_id: null, turn_idx: 9, problem: "You said 987k at once.", change: "Defer once.", better_outline: ["Say 987,654 only after their range"], facts_used: [] },
        { question_id: "q2", turn_idx: 13, problem: "No result.", change: "Name it.", better_outline: ["Two percent of tickets"], facts_used: [] },
      ],
      gaps: [
        { requirement: "Logistics", status: "weak", evidence: "You said two weeks' notice but not a start date.", turn_idx: 11 },
        { requirement: "Conflict", status: "weak", evidence: "You came back to 987k in this answer too.", turn_idx: 13 },
      ],
      accuracy: [{ turn_idx: 9, quote: "nine hundred eighty-seven thousand", kind: "not_in_record", record_excerpt: null, note: "x" }],
      next_practice: { drills: ["Practise naming 987k later."], suggested_setup: "Recruiter screen, realistic, 10 minutes" },
      practical: { rating: "ok", note: "You gave 987k right away.", turn_idx: 9, quote: "Somewhere around nine hundred eighty-seven thousand", try_next: "Ask for the band before saying 987654." } as unknown as Feedback["practical"],
    };
    const delivery = computeDelivery(TURNS, plan, NULL_EXTRAS);
    const allowed = new Set(taggableTurns(delivery, privateSet));
    const r = verify(raw, TURNS, null, true, new Set(plan.questions.map((q) => q.id)), null, allowed, null, null, { kind: "expectations", privateSet });
    const unmasked = verify(raw, TURNS, null, true, new Set(plan.questions.map((q) => q.id)), null, allowed, null, null, null);
    const md = renderFeedbackMarkdown(s, r.fb, delivery, r.removed);
    const j = JSON.stringify(r.fb);
    ok(leaks(j).length === 0 && leaks(md).length === 0, "feedback.json and feedback.md hold no sentinel form", `${leaks(j).length}/${leaks(md).length}`);
    ok(j.includes("two million dollars ARR") && md.includes("two million dollars ARR"), "a non-private item keeps 'two million dollars ARR'");
    ok(JSON.stringify(r.fb.went_well[0]) === JSON.stringify(unmasked.fb.went_well[0]), "an item on a non-private turn is unchanged byte for byte");
    ok(r.fb.gaps[1]?.evidence === "You came back to [amount] in this answer too.", "a figure he said in a private turn is masked in a non-private item too (review SHOULD 15)", r.fb.gaps[1]?.evidence);
    ok(pay.spokenFigures(["Somewhere around nine hundred eighty-seven thousand, so 987k.", "About 20 minutes and two weeks."]).join("|") === "nine hundred eighty-seven thousand|987k",
      "spokenFigures: his amounts, not time spans");
    ok(r.fb.went_well.length === 2 && r.fb.went_well[1].quote === "Somewhere around [amount]", "a private-turn quote passed the raw check and is stored masked", r.fb.went_well[1]?.quote);
    ok(r.fb.accuracy.length === 0 && unmasked.fb.accuracy.length === 0, "accuracy on a private turn is gone (and needs a career check anyway)");
    ok(r.fb.practical?.quote === "Somewhere around [amount]" && r.fb.practical.asked && r.fb.practical.turn_idx === 9, "practical quote verified on the raw turn, stored masked");
    ok(md.includes("## Pay question") && md.indexOf("## Pay question") < md.indexOf("## What went well"), "feedback.md has the Pay question block before What went well");
    ok(r.removed === unmasked.removed, "the mask never changes the quote-check counts (retry rule unchanged)");
    ok(privateSet.has(11) && r.fb.gaps[0]?.evidence === "You said two weeks' notice but not a start date.", "a private-turn item keeps \"two weeks' notice\" under the strict mask");
  }

  // ===================== 7. Practical field (change 23) and asked detection =====================
  console.log("\n# 7. Practical field");
  {
    const priv = new Set([6, 7, 8, 9, 10, 11]);
    const rawP = { rating: "strong" as const, note: "Clear.", turn_idx: 9, quote: "Somewhere around one fifty to one seventy", try_next: "Defer once." };
    const noAsk = SYN_TURNS.filter((t) => ![6, 8, 10].includes(t.idx));
    const p0 = feedback.verifyPractical(rawP, "expectations", noAsk, priv);
    ok(!p0.asked && p0.rating === "not_asked" && p0.note === "" && p0.turn_idx === null && p0.quote === "", "not asked: rating not_asked, strings empty (the model's rating is overwritten)");
    const p1 = feedback.verifyPractical({ ...rawP, quote: "words he never said at all" }, "expectations", SYN_TURNS, priv);
    ok(p1.asked && p1.note === "" && p1.quote === "" && p1.turn_idx === 9, "a failed quote clears note and quote");
    const p2 = feedback.verifyPractical({ ...rawP, turn_idx: 3 }, "expectations", SYN_TURNS, priv);
    ok(p2.turn_idx === null && p2.quote === "" && p2.note === "Clear.", "turn_idx on a non-private turn becomes null, quote cleared");
    const asked = (kind: (typeof KINDS)[number], text: string) => pay.askedPractical([T(0, "assistant", text), T(1, "user", "ok")], kind);
    ok(asked("expectations", pay.PAY_QUESTIONS.expectations) && asked("current", pay.PAY_QUESTIONS.current) && asked("logistics", pay.PAY_QUESTIONS.logistics),
      "askedPractical finds each variant's question");
    ok(!asked("expectations", "Tell me about a platform you built.") && !asked("logistics", "What are you looking for in a team?") && !pay.askedPractical([T(0, "user", pay.PAY_QUESTIONS.current)], "current"),
      "askedPractical ignores other questions and candidate turns");
    const sch = (o: { practical?: boolean }) => Object.keys((feedbackLlmSchema(false, o) as unknown as { shape: Record<string, unknown> }).shape);
    const keys = sch({ practical: true });
    ok(keys.includes("practical") && !sch({}).includes("practical") && keys.indexOf("practical") === keys.length - 2, "LLM schema has practical only for pay sessions, just before answer_tags");
    const fpPay = buildFeedbackPrompt(synthSession({ ...synthInput("recruiter", "realistic", 10, "base"), pay_question: "current" }, "fp"), synthPlan("recruiter", 10, "base"),
      SYN_TURNS, computeDelivery(SYN_TURNS, synthPlan("recruiter", 10, "base"), NULL_EXTRAS), null, true, null);
    ok(fpPay.includes(feedback.PAY_NOTES_RULE) && fpPay.includes("- practical: ") && fpPay.indexOf("- practical: ") < fpPay.indexOf("- answer_tags"), "notes prompt: pay rule and the practical field before answer_tags");
  }

  // ===================== 8. Gates =====================
  console.log("\n# 8. Gates");
  {
    const base = { company: "Fabrikam", role: "Senior PM", difficulty: "realistic", length_min: 10, voice_id: "nolan", share_background_summary: false, check_against_career_history: false };
    ok(!types.SetupInput.safeParse({ ...base, round: "hiring_manager", pay_question: "expectations" }).success
      && types.SetupInput.safeParse({ ...base, round: "recruiter", pay_question: "expectations", phonic_auto_delete: true }).success
      && types.SetupInput.safeParse({ ...base, round: "behavioral", phonic_auto_delete: true }).success, "SetupInput: pay_question only with recruiter; auto-delete with any round");
    const di = drill.drillInput(types.SetupInput.parse({ ...base, round: "recruiter", pay_question: "logistics", phonic_auto_delete: true }));
    ok(di.pay_question === undefined && di.phonic_auto_delete === true, "drillInput strips pay_question and keeps phonic_auto_delete");
    // practiceHistory: an earlier same-company session with a pay improvement.
    const old = store.createSession(types.SetupInput.parse({ ...base, round: "recruiter" }), "old");
    store.writeArtifact(old.id, "plan.json", synthPlan("recruiter", 10, "base"));
    store.writeArtifact(old.id, "feedback.json", { ...synthRawFeedback(), consistency: undefined, level_read: undefined, screen_report: undefined, answer_tags: undefined,
      improvements: [
        { question_id: null, turn_idx: 9, problem: "You gave your salary number too fast", change: "Ask for their range first", better_outline: [], facts_used: [] },
        { question_id: null, turn_idx: 9, problem: "You said [amount] at once", change: "Defer once", better_outline: [], facts_used: [] },
        { question_id: "q2", turn_idx: 13, problem: "No measurable result", change: "Name the metric", better_outline: [], facts_used: [] },
      ] });
    store.updateSession(old.id, { status: "done", created_at: "2026-11-01T00:00:00.000Z" });
    const cur = store.createSession(types.SetupInput.parse({ ...base, round: "recruiter" }), "cur");
    // Session delete (review SHOULD 8): every Phonic delete runs before any folder is removed.
    const par = store.createSession(types.SetupInput.parse({ ...base, round: "recruiter" }), "parent");
    const kid = store.createSession(types.SetupInput.parse({ ...base, round: "recruiter" }), "child");
    store.updateSession(kid.id, { drill: { parent_id: par.id, target_key: "q:q1" } as unknown as Session["drill"] });
    const seen: string[] = [];
    let refused = false;
    try {
      await drill.deleteDrillsOf(par.id, async (c) => { seen.push(c); }, async () => { throw new store.HttpError(409, "phonic_delete_failed", "x"); });
    } catch { refused = true; }
    ok(refused && seen.join() === kid.id && store.getSession(kid.id) !== null, "deleteDrillsOf: children's Phonic deletes, then the parent's, before any folder goes; a refusal removes nothing");
    const hist = practiceHistory(cur);
    const probs = (hist?.items ?? []).map((i) => i.problem);
    ok(probs.includes("No measurable result") && !probs.some((p) => /salary|\[amount\]|named a number/.test(p)),
      "practiceHistory skips pay, masked and private-turn improvements", `${probs.length} item(s)`);
  }

  // ===================== 9. Size =====================
  console.log("\n# 9. Size");
  {
    let max = 0, over = 0, threw = 0;
    for (const kind of KINDS) for (const d of DIFFS) for (const len of LENGTHS) for (const v of ["base", "handoff", "notes"] as Variant[]) {
      const s = synthSession({ ...synthInput("recruiter", d, len, v), pay_question: kind }, "size");
      const plan = synthPlan("recruiter", len, v);
      for (const mode of MODES) for (const bg of [true, false]) {
        try {
          const n = prompt.composeSystemPrompt(s, plan, mode, { includeBackground: bg }).length;
          max = Math.max(max, n);
          if (n > prompt.PROMPT_BUDGET) over++;
        } catch { threw++; }
      }
    }
    ok(over === 0 && threw === 0, "every fixture pay prompt is at most 8,000 characters", `max ${max}`);
    let storedMax = 0, storedShrunk = 0, storedN = 0;
    const realSessions = (() => { try { return fs.readdirSync(path.join(realDataDir, "sessions")); } catch { return []; } })();
    for (const n of realSessions) {
      let s0: Session; let plan: Plan;
      try {
        s0 = JSON.parse(fs.readFileSync(path.join(realDataDir, "sessions", n, "session.json"), "utf8")) as Session;
        plan = JSON.parse(fs.readFileSync(path.join(realDataDir, "sessions", n, "plan.json"), "utf8")) as Plan;
      } catch { continue; }
      if (s0.input.round !== "recruiter" || s0.drill || s0.debrief || s0.rep) continue;
      for (const kind of KINDS) {
        const s = { ...s0, input: { ...s0.input, pay_question: kind } };
        storedN++;
        try { storedMax = Math.max(storedMax, prompt.composeSystemPrompt(s, plan, "call_in").length); }
        catch { storedShrunk++; storedMax = Math.max(storedMax, prompt.composeSystemPrompt(s, planner.shrinkToFit(s, plan), "call_in").length); }
      }
    }
    note(`stored recruiter plans with the block: ${storedN} composed, max ${storedMax} chars (call_in, background on), ${storedShrunk} needed shrinkToFit`);
  }

  // ===================== 10. Clean-up core (changes 10 to 20), fake client and fake clock =====================
  console.log("\n# 10. Clean-up core");
  await cleanupChecks(cleanup, phonicMod, types);
}

// ---------- Clean-up harness ----------

type CleanupMod = typeof import("../server/phonic-cleanup.ts");
type PhonicMod = typeof import("../server/phonic.ts");
type TypesMod = typeof import("../server/types.ts");

async function cleanupChecks(cleanup: CleanupMod, phonicMod: PhonicMod, types: TypesMod): Promise<void> {
  const AGENT = types.AGENT_NAME;
  const SID = "20261127-120000-a1a1";
  const T0 = Date.parse("2026-11-27T12:00:00.000Z");
  const shaHex = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

  interface FakeConv { conv: { id: string; external_id: string | null; origin: string; agent: { name: string }; system_prompt: string; started_at: string; ended_at: string | null; items?: unknown[] };
    deleted: boolean; visibleGets: number }
  interface HookApi { set(patch: Partial<Session>): void; convs: Map<string, FakeConv> }
  function harness(o: {
    session?: Partial<Session>; input?: Partial<SetupInput>; convs?: Array<Partial<FakeConv["conv"]> & { id: string }>;
    transcript?: boolean; audioEnabled?: boolean; savedOk?: boolean; getScript?: Record<string, number[]>; delScript?: Record<string, number[]>;
    visibleAfterDelete?: number; hooks?: Array<{ at: number; fn: (h: HookApi) => void }>; phonicFile?: boolean;
    listFails?: boolean; deleteGate?: Promise<void>; stubAfterDelete?: Record<string, unknown>;
  } = {}) {
    let clock = T0;
    const sessions = new Map<string, Session>();
    const s: Session = {
      id: SID, created_at: "2026-11-27T11:40:00.000Z", updated_at: "2026-11-27T11:40:00.000Z",
      input: { company: "Fabrikam", role: "Senior PM", round: "recruiter", difficulty: "realistic", length_min: 10, voice_id: "nolan",
        share_background_summary: false, check_against_career_history: false, phonic_auto_delete: true, ...(o.input ?? {}) },
      title: "t", status: "analyzing", error: null, mode: "web", conversation_id: "conv-primary", started_at: "2026-11-27T11:45:00.000Z", ended_at: "2026-11-27T11:56:00.000Z",
      plan_summary: null, outcome: null, transcript_source: "phonic", phonic_deleted: false,
      audio: { state: "saved", file: "audio.m4a", bytes: 10, duration_ms: 1000, t0: null, saved_at: null, message: null },
      ...(o.session ?? {}),
    };
    sessions.set(s.id, s);
    const convs = new Map<string, FakeConv>();
    for (const c of o.convs ?? [{ id: "conv-primary" }]) {
      convs.set(c.id, { conv: { external_id: SID, origin: "web", agent: { name: AGENT }, system_prompt: "p", started_at: "2026-11-27T11:45:00.000Z", ended_at: "2026-11-27T11:56:00.000Z",
        items: [{ item_idx: 0, role: "assistant", live_transcript: "Hello there." }, { item_idx: 1, role: "user", live_transcript: "Hi, thanks." }], ...c }, deleted: false, visibleGets: 0 });
    }
    const calls = { get: [] as string[], del: [] as string[], list: 0, fetchNow: 0, cancelCapture: 0, markDeleted: 0 };
    const order: string[] = [];
    const logs: string[] = [];
    const timers: Array<{ fn: () => void; at: number }> = [];
    const written: Turn[][] = [];
    const extra: Array<{ n: number; turns: Turn[] }> = [];
    const getScript = new Map(Object.entries(o.getScript ?? {}).map(([k, v]) => [k, [...v]]));
    const delScript = new Map(Object.entries(o.delScript ?? {}).map(([k, v]) => [k, [...v]]));
    let phonicFile = !!o.phonicFile;
    const hooks = [...(o.hooks ?? [])];
    const err = (st: number) => new phonicMod.PhonicApiError(st, null, `Phonic request failed (${st}).`);
    const h = {
      clock: () => clock, sessions, convs, calls, order, logs, timers, written, extra,
      set(patch: Partial<Session>) { const cur = sessions.get(SID); if (cur) sessions.set(SID, { ...cur, ...patch }); },
      transcript: o.transcript ?? true, audioEnabled: o.audioEnabled ?? true, savedOk: o.savedOk ?? true, listFails: !!o.listFails,
      deps: null as unknown as import("../server/phonic-cleanup.ts").CleanupDeps,
    };
    h.deps = {
      phonic: {
        async getConversation(id) {
          calls.get.push(id);
          const sc = getScript.get(id);
          if (sc?.length) { const st = sc.shift()!; if (st !== 200) throw err(st); }
          const c = convs.get(id);
          if (!c) throw err(404);
          if (c.deleted) { if (c.visibleGets > 0) { c.visibleGets--; return o.stubAfterDelete ? { ...c.conv, ...o.stubAfterDelete } : { ...c.conv }; } throw err(404); }
          return { ...c.conv };
        },
        async deleteConversation(id) {
          calls.del.push(id);
          order.push(`DELETE:${id}`);
          if (o.deleteGate) await o.deleteGate;
          const sc = delScript.get(id);
          if (sc?.length) { const st = sc.shift()!; if (st !== 200) throw err(st); }
          const c = convs.get(id);
          if (!c || c.deleted) throw err(404);
          c.deleted = true;
          c.visibleGets = o.visibleAfterDelete ?? 0;
        },
        async listByExternalId() {
          calls.list++;
          if (h.listFails) throw err(503);
          return [...convs.values()].filter((c) => !c.deleted || c.visibleGets > 0).map((c) => ({ ...c.conv }));
        },
        toTurns: (conv) => phonicMod.conversationToTurns(conv),
      },
      audio: {
        enabled: () => h.audioEnabled,
        fetchNow: () => { calls.fetchNow++; },
        cancelCapture: async () => { calls.cancelCapture++; },
        markPhonicDeleted: () => { calls.markDeleted++; order.push("markPhonicDeleted"); },
        savedFileOk: (x) => x.audio?.state === "saved" && h.savedOk,
      },
      store: {
        getSession: (id) => { const x = sessions.get(id); return x ? structuredClone(x) : null; },
        updateSession: (id, patch) => {
          const cur = sessions.get(id);
          if (!cur) throw new Error("gone");
          if ("phonic_deleted" in patch) order.push("phonic_deleted");
          const next = { ...cur, ...structuredClone(patch) };
          sessions.set(id, next);
          return structuredClone(next);
        },
        listSessionIds: () => [...sessions.keys()],
        hasLocalTranscript: () => h.transcript || written.some((t) => t.some((x) => x.role === "user")),
        hasPhonicTranscriptFile: () => phonicFile,
        writePhonicTranscript: (_id, turns) => { written.push(turns); phonicFile = true; },
        writeExtraTranscript: (_id, n, turns) => { extra.push({ n, turns }); order.push(`EXTRA:${n}`); },
      },
      sleep: async (ms) => {
        clock += ms;
        for (const hk of hooks.filter((x) => x.at <= clock - T0)) { hooks.splice(hooks.indexOf(hk), 1); hk.fn(h); }
      },
      now: () => clock,
      later: (fn, ms) => { timers.push({ fn, at: clock + ms }); },
      log: (l) => logs.push(l),
    };
    return h;
  }
  const rec = (h: ReturnType<typeof harness>) => h.sessions.get(SID)?.phonic_cleanup ?? null;
  const run = async (h: ReturnType<typeof harness>) => cleanup.createCleanupCore(h.deps).run(SID, "auto");

  // Never DELETE while live, without a transcript, or with audio pending, failed or null.
  {
    const h = harness({ session: { status: "live" } });
    const r = await run(h);
    ok(h.calls.del.length === 0 && r.state === "failed" && r.reason === "call_active", "live the whole time: no DELETE", `${r.state}/${r.reason}`);
  }
  {
    const h = harness({ transcript: false });
    const r = await run(h);
    ok(h.calls.del.length === 0 && r.state === "held" && r.reason === "no_transcript" && r.message === cleanup.CLEANUP_MSG.noTranscript, "no local transcript: held no_transcript, no DELETE");
    ok(h.clock() - T0 >= cleanup.CLEANUP_TIMING.waitMaxMs, "it waited the full 12 minutes first", `${Math.round((h.clock() - T0) / 60000)} min`);
  }
  {
    const h = harness({ session: { audio: { state: "pending", file: null, bytes: null, duration_ms: null, t0: null, saved_at: null, message: null } } });
    const r = await run(h);
    ok(h.calls.del.length === 0 && r.state === "held" && r.reason === "audio_not_saved", "audio pending past 12 minutes: held audio_not_saved, no DELETE");
  }
  {
    const h = harness({ session: { audio: { state: "failed", file: null, bytes: null, duration_ms: null, t0: null, saved_at: null, message: "x" } } });
    const r = await run(h);
    ok(h.calls.del.length === 0 && h.calls.fetchNow === 1 && r.state === "held" && r.reason === "audio_not_saved" && r.message === cleanup.CLEANUP_MSG.audioNotSaved,
      "audio failed: fetchNow once, then held audio_not_saved with zero DELETEs", `fetchNow ${h.calls.fetchNow}`);
  }
  {
    const h = harness({ session: { audio: null } });
    const r = await run(h);
    ok(h.calls.del.length === 0 && r.state === "held", "recording deleted by him (audio null): held");
  }
  {
    const h = harness({ session: { audio: { state: "pending", file: null, bytes: null, duration_ms: null, t0: null, saved_at: null, message: null } },
      hooks: [{ at: 30_000, fn: (x) => x.set({ audio: { state: "saved", file: "audio.m4a", bytes: 10, duration_ms: 1000, t0: null, saved_at: null, message: null } }) }] });
    const r = await run(h);
    ok(h.calls.del.length === 1 && r.state === "deleted" && r.verified && r.audio_kept, "waits while pending, deletes after saved, audio_kept true, verified");
  }
  {
    const h = harness({ session: { status: "live" }, hooks: [{ at: 20_000, fn: (x) => x.set({ status: "analyzing" }) }] });
    const r = await run(h);
    ok(h.calls.del.length === 1 && r.state === "deleted", "waits while live, deletes once the call is over");
  }
  // Delete at once with audio unavailable or KEEP_CALL_AUDIO=0.
  {
    const h = harness({ session: { audio: { state: "unavailable", file: null, bytes: null, duration_ms: null, t0: null, saved_at: null, message: "x" } } });
    const r = await run(h);
    ok(h.calls.del.length === 1 && r.state === "deleted" && !r.audio_kept && h.clock() === T0, "audio unavailable: deletes at once, audio_kept false");
  }
  {
    const h = harness({ audioEnabled: false, session: { audio: { state: "pending", file: null, bytes: null, duration_ms: null, t0: null, saved_at: null, message: null } } });
    const r = await run(h);
    ok(h.calls.del.length === 1 && r.state === "deleted" && !r.audio_kept, "KEEP_CALL_AUDIO=0: no wait for audio, audio_kept false");
  }
  // Matching (change 12).
  {
    const h = harness({ convs: [{ id: "conv-primary", external_id: "20261127-120000-ffff" }] });
    const r = await run(h);
    ok(h.calls.del.length === 0 && r.state === "failed" && r.reason === "not_matched" && r.message === cleanup.CLEANUP_MSG.notMatched, "browser: external_id differs -> not_matched, zero DELETEs");
  }
  {
    const h = harness({ session: { mode: "call_in", call_in: { state: "ended", armed_at: "", expires_at: "", disarmed_at: null, watch_until: "", prompt_sha256: shaHex("the armed prompt"), include_background: false, matched_by: "prompt", caller_hint: null, caller_match: null, attempts: [], message: null } },
      convs: [{ id: "conv-primary", origin: "inbound", system_prompt: "a different prompt", external_id: null }] });
    const r = await run(h);
    ok(h.calls.del.length === 0 && r.reason === "not_matched", "dial-in: prompt hash differs -> not_matched, zero DELETEs");
  }
  {
    const h = harness({ session: { conversation_id: null }, convs: [] });
    const r = await run(h);
    ok(h.calls.del.length === 0 && r.state === "failed" && r.reason === "not_matched" && r.message === cleanup.CLEANUP_MSG.noConversation, "no conversation at all -> not_matched, zero DELETEs");
  }
  {
    const h = harness({ session: { mode: "call_me" }, convs: [{ id: "conv-primary", origin: "outbound", external_id: null, started_at: "2026-11-27T11:30:00.000Z" }] });
    const r = await run(h);
    ok(h.calls.del.length === 0 && r.reason === "not_matched", "call me: started 15 minutes off -> not_matched");
  }
  // Every conversation (change 13).
  {
    const h = harness({ convs: [{ id: "conv-primary" }, { id: "conv-r1" }, { id: "conv-r2" }, { id: "conv-other", external_id: "20261127-120000-ffff" }] });
    const r = await run(h);
    ok(r.state === "deleted" && r.verified && r.conversations === 3 && h.calls.del.join(",") === "conv-primary,conv-r1,conv-r2",
      "browser: primary and two reconnects deleted (primary first), conversations 3, the other external_id skipped", h.calls.del.join(","));
    ok(h.extra.map((x) => x.n).join(",") === "1,2" && h.order.indexOf("EXTRA:2") < h.order.indexOf("DELETE:conv-primary"),
      "reconnects' turns kept as transcript.extra-1/-2 before any DELETE (review SHOULD 6)");
  }
  {
    const sha = shaHex("the armed prompt");
    const h = harness({ session: { mode: "call_in", call_in: { state: "ended", armed_at: "", expires_at: "", disarmed_at: null, watch_until: "", prompt_sha256: sha, include_background: false, matched_by: "prompt", caller_hint: null, caller_match: null, attempts: ["conv-drop1", "conv-notme"], message: null } },
      convs: ["conv-primary", "conv-drop1", "conv-notme"].map((id) => ({ id, origin: "inbound", external_id: null, system_prompt: "the armed prompt " })) });
    const r = await run(h);
    ok(r.state === "deleted" && r.conversations === 3 && h.calls.del.length === 3 && h.calls.list === 0, "dial-in: dropped and 'Not me' attempts deleted too");
  }
  // Active calls (change 14).
  {
    const h = harness({ convs: [{ id: "conv-primary", ended_at: null, started_at: "2026-11-27T11:58:00.000Z" }] });
    const r = await run(h);
    const cap = Date.parse("2026-11-27T11:58:00.000Z") + (10 * 60 + 300) * 1000 + cleanup.CLEANUP_TIMING.activeGraceMs;
    const fastGets = Math.round(cleanup.CLEANUP_TIMING.activeFastForMs / cleanup.CLEANUP_TIMING.activeFastMs);
    ok(r.state === "failed" && r.reason === "call_active" && h.calls.del.length === 0 && h.clock() >= cap && h.calls.get.length >= fastGets + 1,
      "active the whole time: 10 s polls for 2 min, then 60 s to started_at + max + 5 min, then call_active; no DELETE", `${h.calls.get.length} GETs`);
  }
  {
    const h = harness({ convs: [{ id: "conv-primary", ended_at: null }], hooks: [{ at: 30_000, fn: (x) => { x.convs.get("conv-primary")!.conv.ended_at = "2026-11-27T12:00:25.000Z"; } }] });
    const r = await run(h);
    ok(r.state === "deleted" && h.calls.del.length === 1, "active, then ended: deletes once Phonic shows ended_at");
  }
  {
    const h = harness({ delScript: { "conv-primary": [409, 409, 409] } });
    const r = await run(h);
    ok(r.state === "failed" && r.reason === "phonic_error" && h.calls.del.length === 3, "DELETE 409 on an ended call: three tries 10 s apart, then failed", `${h.calls.del.length} DELETEs`);
  }
  {
    const h = harness({ delScript: { "conv-primary": [409] }, convs: [{ id: "conv-primary" }], hooks: [] });
    h.convs.get("conv-primary")!.conv.ended_at = "2026-11-27T11:56:00.000Z";
    const r = await run(h);
    ok(r.state === "deleted" && h.calls.del.length === 2, "DELETE 409 then accepted: deleted");
  }
  // Errors (change 15).
  {
    const h = harness({ convs: [] });
    const r = await run(h);
    ok(r.state === "deleted" && r.verified && h.calls.del.length === 0 && h.sessions.get(SID)!.phonic_deleted, "GET 404: already gone, verified, no DELETE, phonic_deleted set");
  }
  {
    const h = harness({ delScript: { "conv-primary": [404] } });
    const r = await run(h);
    ok(r.state === "deleted" && r.verified, "DELETE 404 counts as gone and verified");
  }
  {
    const h = harness({ getScript: { "conv-primary": [401] } });
    const r = await run(h);
    ok(r.state === "failed" && r.reason === "phonic_error" && h.calls.get.length === 1 && h.calls.del.length === 0, "401: failed at once (one GET)");
  }
  {
    const h = harness({ getScript: { "conv-primary": [503, 503, 503] } });
    const r = await run(h);
    ok(r.state === "failed" && r.reason === "phonic_error" && h.calls.get.length === 3, "503 three times: failed", `${h.calls.get.length} GETs`);
  }
  {
    const h = harness({ getScript: { "conv-primary": [503, 200] } });
    const r = await run(h);
    ok(r.state === "deleted" && r.verified, "503 then 200: deleted");
  }
  {
    const h = harness();
    await run(h);
    const iDel = h.order.indexOf("DELETE:conv-primary"), iFlag = h.order.indexOf("phonic_deleted"), iMark = h.order.indexOf("markPhonicDeleted");
    ok(iDel >= 0 && iFlag > iDel && iMark > iFlag && h.calls.cancelCapture === 1, "phonic_deleted only after the primary DELETE, then markPhonicDeleted; capture cancelled once before");
  }
  // Confirmation (change 15).
  {
    const h = harness({ visibleAfterDelete: 1 });
    const r = await run(h);
    ok(r.state === "deleted" && r.verified && h.timers.length === 0, "GET 200 then 404 after the DELETE: verified");
  }
  {
    const h = harness({ visibleAfterDelete: 1000 });
    const r = await run(h);
    ok(r.state === "deleted" && !r.verified && r.message === cleanup.CLEANUP_MSG.pending && h.timers.length === 1
      && h.timers[0].at - h.clock() === cleanup.CLEANUP_TIMING.recheckAfterMs, "GET stays 200: verified false, one re-check scheduled 10 minutes later");
    h.convs.get("conv-primary")!.visibleGets = 0;
    h.timers[0].fn();
    await new Promise((r2) => setTimeout(r2, 20));
    ok(rec(h)?.verified === true, "the re-check marks it verified once Phonic answers 404");
  }
  // Emptied record (2026-11-28): Phonic keeps a stub marked deleted; it counts as confirmed, anything with content does not.
  {
    const STUB = { items: [], system_prompt: null, live_transcript: null, post_call_transcript: null, redacted_transcript: null, summary: null, audio_url: null,
      deletion_info: { transcripts_deleted_at: "2026-11-28T03:55:40.000Z", audio_recordings_deleted_at: "2026-11-28T03:55:40.000Z" } };
    {
      const h = harness({ visibleAfterDelete: 1000, stubAfterDelete: STUB });
      const r = await run(h);
      ok(r.state === "deleted" && r.verified && r.message === cleanup.CLEANUP_MSG.purged && h.timers.length === 0, "emptied record marked deleted: verified, purged message, no re-check");
    }
    const cases: Array<[string, Record<string, unknown>]> = [
      ["no deletion_info", { ...STUB, deletion_info: null }],
      ["transcripts not stamped", { ...STUB, deletion_info: { transcripts_deleted_at: null, audio_recordings_deleted_at: "x" } }],
      ["items left", { ...STUB, items: [{ item_idx: 0 }] }],
      ["audio_url left", { ...STUB, audio_url: "https://x" }],
      ["system prompt left", { ...STUB, system_prompt: "p" }],
      ["transcript left", { ...STUB, post_call_transcript: "t" }],
    ];
    for (const [name, stub] of cases) {
      const h = harness({ visibleAfterDelete: 1000, stubAfterDelete: stub });
      const r = await run(h);
      ok(r.state === "deleted" && !r.verified && h.timers.length === 1, `stub with ${name}: not verified, re-check scheduled`);
    }
    {
      const h = harness({ visibleAfterDelete: 1000 });
      await run(h);
      h.convs.get("conv-primary")!.conv = { ...h.convs.get("conv-primary")!.conv, ...(STUB as object) } as never;
      h.timers[0].fn();
      await new Promise((r2) => setTimeout(r2, 20));
      ok(rec(h)?.verified === true && rec(h)?.message === cleanup.CLEANUP_MSG.purged, "the re-check accepts an emptied record marked deleted");
    }
    {
      // Never before a DELETE: a stub-looking record found before deleting is still deleted, not skipped.
      const h = harness({ convs: [{ id: "conv-primary", ...(STUB as object) } as never] });
      await run(h);
      ok(h.calls.del.length === 1, "an emptied-looking record is still sent a DELETE (purged only counts after one)");
    }
    ok(cleanup.purged({ id: "c", ...STUB } as never) && !cleanup.purged({ id: "c" }), "purged(): needs the stamp and empty content");
  }
  // Transcripts (change 17).
  {
    const h = harness({ session: { transcript_source: "client" } });
    await run(h);
    ok(h.written.length === 1 && h.written[0].some((t) => t.role === "user"), "browser transcript used: Phonic's turns saved as transcript.json before the delete");
    const h2 = harness({ session: { transcript_source: "client" }, phonicFile: true });
    await run(h2);
    ok(h2.written.length === 0, "an existing transcript.json is never overwritten");
  }
  // Idempotence (change 16).
  {
    const h = harness({ session: { audio: { state: "pending", file: null, bytes: null, duration_ms: null, t0: null, saved_at: null, message: null } },
      hooks: [{ at: 10_000, fn: (x) => x.set({ audio: { state: "saved", file: "audio.m4a", bytes: 10, duration_ms: 1000, t0: null, saved_at: null, message: null } }) }] });
    const core = cleanup.createCleanupCore(h.deps);
    const a = core.schedule(SID, "auto"), b = core.schedule(SID, "auto");
    ok(a === b, "scheduled twice: the same promise");
    await a;
    const before = h.calls.get.length + h.calls.del.length;
    await core.schedule(SID, "auto");
    ok(rec(h)?.verified === true && h.calls.get.length + h.calls.del.length === before && h.calls.del.length === 1, "deleted and verified: a later schedule does nothing");
  }
  {
    const h = harness({ input: { phonic_auto_delete: undefined } });
    const core = cleanup.createCleanupCore(h.deps);
    await core.schedule(SID, "auto");
    const r = await core.run(SID, "auto");
    ok(h.calls.get.length + h.calls.del.length + h.calls.list === 0 && rec(h) === null && r.state === "waiting", "no phonic_auto_delete: the auto path never touches the session");
  }
  // Manual route core and session delete (changes 12, 16, 18).
  {
    const h = harness({ input: { phonic_auto_delete: undefined }, visibleAfterDelete: 1 });
    const core = cleanup.createCleanupCore(h.deps);
    const r = await core.deleteNow(h.deps.store.getSession(SID)!, { trigger: "manual", withoutAudio: false });
    ok(r?.state === "deleted" && r.trigger === "manual" && h.sessions.get(SID)!.phonic_deleted, "manual delete: resolves once the DELETE is accepted, trigger manual");
    await new Promise((r2) => setTimeout(r2, 20));
    ok(rec(h)?.verified === true && rec(h)?.trigger === "manual", "manual delete: confirmation lands in phonic_cleanup in the background");
  }
  {
    const h = harness({ convs: [{ id: "conv-primary", external_id: "20261127-120000-ffff" }] });
    const core = cleanup.createCleanupCore(h.deps);
    let code = "", status = 0;
    try { await core.deleteNow(h.deps.store.getSession(SID)!, { trigger: "manual", withoutAudio: false }); } catch (e) { code = (e as { code?: string }).code ?? ""; status = (e as { status?: number }).status ?? 0; }
    ok(code === "not_matched" && status === 409 && h.calls.del.length === 0, "manual delete of an unmatched conversation: 409 not_matched, nothing deleted");
  }
  {
    const h = harness({ convs: [{ id: "conv-primary", ended_at: null }] });
    const core = cleanup.createCleanupCore(h.deps);
    let code = "";
    try { await core.deleteNow(h.deps.store.getSession(SID)!, { trigger: "manual", withoutAudio: false }); } catch (e) { code = (e as { code?: string }).code ?? ""; }
    ok(code === "call_active" && h.calls.del.length === 0, "manual delete of an active call: 409 call_active at once, nothing deleted");
  }
  {
    const h = harness({ input: { phonic_auto_delete: undefined } });
    const core = cleanup.createCleanupCore(h.deps);
    const r = await core.deleteNow(h.deps.store.getSession(SID)!, { trigger: "session_delete", withoutAudio: true });
    ok(r === null && h.calls.get.length + h.calls.del.length + h.calls.list === 0, "session delete without the flag: no Phonic call");
  }
  {
    const h = harness({ getScript: { "conv-primary": [503, 503, 503, 503] } });
    const core = cleanup.createCleanupCore(h.deps);
    let code = "";
    try { await core.deleteNow(h.deps.store.getSession(SID)!, { trigger: "session_delete", withoutAudio: true }); } catch (e) { code = (e as { code?: string }).code ?? ""; }
    ok(code === "phonic_delete_failed" && h.calls.del.length === 0, "session delete refused by Phonic: 409 phonic_delete_failed (the route keeps the folder)");
  }
  {
    const h = harness({ session: { conversation_id: null, started_at: null } });
    const core = cleanup.createCleanupCore(h.deps);
    const r = await core.deleteNow(h.deps.store.getSession(SID)!, { trigger: "session_delete", withoutAudio: true });
    ok(r === null && h.calls.get.length + h.calls.list === 0, "session delete of a never-started session: no Phonic call");
  }
  {
    const h = harness({ session: { audio: { state: "pending", file: null, bytes: null, duration_ms: null, t0: null, saved_at: null, message: null } },
      hooks: [{ at: 15_000, fn: () => { void manual(); } }] });
    const core = cleanup.createCleanupCore(h.deps);
    let manualDone: Promise<unknown> = Promise.resolve();
    function manual() { manualDone = core.deleteNow(h.deps.store.getSession(SID)!, { trigger: "manual", withoutAudio: true }); return manualDone; }
    const r = await core.schedule(SID, "auto");
    await manualDone;
    ok(h.calls.del.length === 1 && r?.state === "deleted" && r.verified && r.trigger === "manual", "manual delete while the runner waits: one DELETE, the runner only confirms");
  }
  // Review fixes M2, M3 and SHOULD 1, 2, 3, 5, 7, 9.
  {
    const h = harness({ transcript: false, session: { transcript_source: "client" } });
    const core = cleanup.createCleanupCore(h.deps);
    const r = await core.deleteNow(h.deps.store.getSession(SID)!, { trigger: "manual", withoutAudio: false });
    ok(r?.state === "deleted" && h.written.length === 1, "manual delete: Phonic's turns are saved first, which satisfies the transcript guard (M2)");
    const h2 = harness({ transcript: false, session: { transcript_source: "phonic" } });
    let code = "";
    try { await cleanup.createCleanupCore(h2.deps).deleteNow(h2.deps.store.getSession(SID)!, { trigger: "manual", withoutAudio: false }); } catch (e) { code = (e as { code?: string }).code ?? ""; }
    ok(code === "no_transcript" && h2.calls.del.length === 0 && rec(h2) === null, "manual delete with no local transcript: 409 no_transcript inside the lock, nothing deleted, record unchanged");
    const pend = { state: "pending" as const, file: null, bytes: null, duration_ms: null, t0: null, saved_at: null, message: null };
    const h3 = harness({ session: { audio: pend } });
    let code3 = "";
    try { await cleanup.createCleanupCore(h3.deps).deleteNow(h3.deps.store.getSession(SID)!, { trigger: "manual", withoutAudio: false }); } catch (e) { code3 = (e as { code?: string }).code ?? ""; }
    const h4 = harness({ session: { audio: pend } });
    const r4 = await cleanup.createCleanupCore(h4.deps).deleteNow(h4.deps.store.getSession(SID)!, { trigger: "manual", withoutAudio: true });
    ok(code3 === "audio_not_saved" && h3.calls.del.length === 0 && r4?.state === "deleted" && !r4.audio_kept, "manual delete: audio_not_saved unless withoutAudio; withoutAudio deletes");
  }
  {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    const h = harness({ deleteGate: gate });
    const core = cleanup.createCleanupCore(h.deps);
    const first = core.deleteNow(h.deps.store.getSession(SID)!, { trigger: "manual", withoutAudio: false });
    await new Promise((r) => setTimeout(r, 10));
    let code = "";
    try { await core.deleteNow(h.deps.store.getSession(SID)!, { trigger: "manual", withoutAudio: false }); } catch (e) { code = (e as { code?: string }).code ?? ""; }
    release();
    await first;
    ok(code === "cleanup_busy" && h.calls.del.length === 1, "a second request while a delete runs: 409 cleanup_busy at once, no second DELETE (M3)");
  }
  {
    const h = harness({ convs: [{ id: "conv-primary", ended_at: null, started_at: "2026-11-27T11:59:00.000Z" }],
      hooks: [{ at: 20_000, fn: () => { void probe(); } }, { at: 40_000, fn: (x) => { x.convs.get("conv-primary")!.conv.ended_at = "2026-11-27T12:00:35.000Z"; } }] });
    const core = cleanup.createCleanupCore(h.deps);
    let probeCode = "none";
    async function probe() {
      try { await core.deleteNow(h.deps.store.getSession(SID)!, { trigger: "manual", withoutAudio: false }); probeCode = "ok"; } catch (e) { probeCode = (e as { code?: string }).code ?? "err"; }
    }
    const r = await core.schedule(SID, "auto");
    ok(probeCode === "call_active" && r?.state === "deleted" && h.calls.del.length === 1, "the runner waits for ended_at outside the lock: a manual request meanwhile is answered at once (call_active), not held", probeCode);
  }
  {
    const h = harness({ session: { phonic_deleted: true } });
    const r = await run(h);
    ok(r.state === "deleted" && h.calls.del.length === 1, "phonic_deleted without a 'deleted' record: deletes again (idempotent) instead of confirm-only (SHOULD 1)");
  }
  {
    const h = harness({ session: { call_in: { state: "ended", armed_at: "", expires_at: "", disarmed_at: null, watch_until: "", prompt_sha256: "x", include_background: false, matched_by: null, caller_hint: null, caller_match: null, attempts: ["conv-a1", "conv-a2"], message: null } },
      convs: [{ id: "conv-primary" }, { id: "conv-a1", origin: "inbound", external_id: null, system_prompt: "an older armed prompt" }, { id: "conv-a2", origin: "web", external_id: null }] });
    const r = await run(h);
    ok(r.state === "deleted" && h.calls.del.join(",") === "conv-primary,conv-a1" && r.message?.includes(cleanup.CLEANUP_MSG.skipped) === true,
      "attempts are collected in any mode and matched on inbound origin and agent; a non-matching one is kept and the message says so (SHOULD 2, 3)", h.calls.del.join(","));
  }
  {
    const h = harness({ session: { mode: "call_me" }, convs: [{ id: "conv-primary", origin: "outbound", external_id: "someone-else" }] });
    const r = await run(h);
    ok(r.reason === "not_matched" && h.calls.del.length === 0, "call me: a conversation with an external_id is not ours (SHOULD 5)");
  }
  {
    const h = harness({ session: { phonic_deleted: true, phonic_cleanup: { state: "deleted", trigger: "auto", reason: null, verified: false, audio_kept: true, conversations: 1, attempts: 1, at: null, message: null } }, listFails: true });
    h.convs.get("conv-primary")!.deleted = true;
    const r = await cleanup.createCleanupCore(h.deps).recheck(SID);
    ok(r?.verified === false, "a failed list during the re-check leaves it unverified (SHOULD 7)");
  }
  {
    const h = harness();
    const core = cleanup.createCleanupCore(h.deps);
    const r = await core.deleteNow(h.deps.store.getSession(SID)!, { trigger: "session_delete", withoutAudio: true, keepOnPhonic: true });
    ok(r === null && h.calls.get.length + h.calls.list === 0, "session delete with keepOnPhonic: no Phonic call (SHOULD 9)");
    const h2 = harness({ convs: [{ id: "conv-primary", external_id: "20261127-120000-ffff" }] });
    let code = "";
    try { await cleanup.createCleanupCore(h2.deps).deleteNow(h2.deps.store.getSession(SID)!, { trigger: "session_delete", withoutAudio: true }); } catch (e) { code = (e as { code?: string }).code ?? ""; }
    ok(code === "phonic_not_matched", "session delete of an unmatched call: 409 phonic_not_matched (the page offers 'delete here, keep on Phonic')");
    const h3 = harness({ session: { conversation_id: null, started_at: null, mode: "call_in", call_in: { state: "ended", armed_at: "", expires_at: "", disarmed_at: null, watch_until: "", prompt_sha256: "x", include_background: false, matched_by: null, caller_hint: null, caller_match: null, attempts: ["conv-primary"], message: null } },
      convs: [{ id: "conv-primary", origin: "inbound", external_id: null }] });
    await cleanup.createCleanupCore(h3.deps).deleteNow(h3.deps.store.getSession(SID)!, { trigger: "session_delete", withoutAudio: true });
    ok(h3.calls.del.length === 1, "session delete with only dropped dial-in attempts still deletes them (SHOULD 2)");
  }
  // Held note (change 17) and boot (change 15).
  {
    const h = harness();
    const core = cleanup.createCleanupCore(h.deps);
    core.noteHeld(SID, "no_transcript");
    ok(rec(h)?.state === "held" && rec(h)?.reason === "no_transcript", "notePhonicCleanupHeld: held no_transcript");
    const h2 = harness({ input: { phonic_auto_delete: undefined } });
    cleanup.createCleanupCore(h2.deps).noteHeld(SID, "no_transcript");
    ok(rec(h2) === null, "notePhonicCleanupHeld: nothing for a session without the flag");
  }
  {
    const base = (state: PhonicCleanupT["state"], verified = false): PhonicCleanupT => ({ state, trigger: "auto", reason: state === "held" ? "audio_not_saved" : null, verified, audio_kept: false, conversations: 1, attempts: 0, at: null, message: null });
    const cases: Array<{ name: string; patch: Partial<Session>; input?: Partial<SetupInput>; expectCalls: boolean; expectState?: string }> = [
      { name: "waiting -> rescheduled", patch: { phonic_cleanup: base("waiting") }, expectCalls: true, expectState: "deleted" },
      { name: "deleting -> rescheduled", patch: { phonic_cleanup: base("deleting") }, expectCalls: true, expectState: "deleted" },
      { name: "deleted unverified -> re-checked", patch: { phonic_cleanup: base("deleted"), phonic_deleted: true }, expectCalls: true, expectState: "deleted" },
      { name: "unscheduled auto-delete session adopted", patch: { status: "done" }, expectCalls: true, expectState: "deleted" },
      { name: "held (recording still not saved) left alone", patch: { phonic_cleanup: base("held"), status: "done", audio: { state: "failed", file: null, bytes: null, duration_ms: null, t0: null, saved_at: null, message: "x" } }, expectCalls: false },
      { name: "held audio_not_saved whose recording has since saved -> resumed", patch: { phonic_cleanup: base("held"), status: "done" }, expectCalls: true, expectState: "deleted" },
      { name: "failed left alone", patch: { phonic_cleanup: base("failed"), status: "done" }, expectCalls: false },
      { name: "no flag ignored", patch: { status: "done" }, input: { phonic_auto_delete: undefined }, expectCalls: false },
    ];
    for (const c of cases) {
      const h = harness({ session: c.patch, input: c.input });
      if (c.patch.phonic_deleted) h.convs.get("conv-primary")!.deleted = true;
      await cleanup.createCleanupCore(h.deps).recoverOnBoot();
      const touched = h.calls.get.length + h.calls.del.length + h.calls.list > 0;
      ok(touched === c.expectCalls && (!c.expectState || (rec(h)?.state === c.expectState && rec(h)?.verified === true)), `boot: ${c.name}`);
    }
  }
  // Logs (change 20).
  {
    const h = harness({ convs: [{ id: "conv-primary" }, { id: "conv-r1" }], session: { transcript_source: "client" } });
    const orig = console.log;
    const printed: string[] = [];
    console.log = (...a: unknown[]) => { printed.push(a.map(String).join(" ")); };
    try { await run(h); } finally { console.log = orig; }
    const all = [...h.logs, ...printed].join("\n");
    ok(h.logs.length > 0 && !/conv-/.test(all) && !/Hello there|Hi, thanks/.test(all) && h.logs.every((l) => /^\[phonic-cleanup\] session=\S+ state=\S+ reason=\S+ conversations=\d+ attempts=\d+ ms=\d+ status=\S+$/.test(l)),
      "log lines: the fixed format, no conversation id, no turn text", `${h.logs.length} lines`);
  }
}
type PhonicCleanupT = import("../server/types.ts").PhonicCleanup;
