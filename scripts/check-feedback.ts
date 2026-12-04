// pnpm check:feedback — computeDelivery + runFeedback on data/fixtures/smoke-transcript.json
// (or a built-in fixture if absent; `--builtin` forces it), then print the markdown. Calls `claude -p`; no Phonic calls.
import fs from "node:fs";
import path from "node:path";
import { config } from "../server/config.ts";
import { computeDelivery, runFeedback } from "../server/feedback.ts";
import { composeConversation } from "../server/prompt.ts";
import type { Plan, Session, Turn } from "../server/types.ts";

const SESSION: Session = {
  id: "20261125-120000-abcd",
  created_at: "2026-11-25T12:00:00.000Z",
  updated_at: "2026-11-25T12:10:00.000Z",
  input: {
    company: "Northwind",
    role: "Senior Product Manager",
    round: "behavioral",
    difficulty: "realistic",
    length_min: 10,
    voice_id: "michelle",
    share_background_summary: false,
    check_against_career_history: false,
  },
  title: "Northwind · Senior Product Manager · Behavioral",
  status: "analyzing",
  error: null,
  mode: "web",
  conversation_id: null,
  started_at: "2026-11-25T12:00:00.000Z",
  ended_at: "2026-11-25T12:10:00.000Z",
  plan_summary: null,
  outcome: null,
  transcript_source: "client",
  phonic_deleted: false,
};

const PLAN: Plan = {
  interviewer: { name: "Dana Whitfield", title: "Group Product Manager" },
  role_brief:
    "Senior Product Manager on a B2B software team. Owns a product area end to end: discovery, prioritisation, delivery with engineering and design, and launch. Works closely with sales and support. The team is a small cross-functional squad.",
  candidate_snapshot: "",
  questions: [
    {
      id: "q1", priority: "core",
      text: "Tell me about a time you had to make a hard prioritisation call with limited engineering capacity.",
      intent: "Prioritisation under constraint: names the options, the reasoning, own decision and the result.",
      jd_requirement: null,
      follow_ups: ["How did you decide between the options?", "Who disagreed, and how did you handle it?", "What would you do differently?"],
      alternate: "Tell me about a time you had to say no to a stakeholder request.",
    },
    {
      id: "q2", priority: "core",
      text: "Tell me about a time you disagreed with an engineering lead. What happened?",
      intent: "Conflict with engineering: own position, how it was resolved, what changed.",
      jd_requirement: null,
      follow_ups: ["What did you personally do?", "What was the outcome?"],
      alternate: "Tell me about a time a technical constraint changed your plan.",
    },
    {
      id: "q3", priority: "core",
      text: "Tell me about a launch you are proud of and how you measured whether it worked.",
      intent: "Launch and measurement: clear goal, metric chosen before launch, honest result.",
      jd_requirement: null,
      follow_ups: ["How did you pick that metric?", "How did you know the change caused it?"],
      alternate: null,
    },
    {
      id: "q4", priority: "optional",
      text: "Tell me about a product decision that turned out to be wrong.",
      intent: "Learning from failure: owns the mistake, what was learned, what changed.",
      jd_requirement: null,
      follow_ups: ["What signal did you miss?"],
      alternate: null,
    },
  ],
  case_facts: null,
  boosted_keywords: ["Northwind", "A/B test", "activation"],
  basis: "company_role",
};

const T = (idx: number, role: Turn["role"], text: string, duration_ms: number | null): Turn => ({
  idx, role, text, duration_ms, source: "client",
  started_at: new Date(Date.parse("2026-11-25T12:00:00Z") + idx * 40_000).toISOString(),
});

const BUILT_IN_TURNS: Turn[] = [
  T(0, "assistant", "Hi Alex, this is Dana Whitfield from Northwind. Thanks for making time today. Can you hear me okay?", 6000),
  T(1, "user", "Yes, I can hear you fine. Thanks for having me.", 2500),
  T(2, "assistant", "Great. We'll go through a few questions about your past work, then leave time for yours. Tell me about a time you had to make a hard prioritisation call with limited engineering capacity.", 11000),
  T(3, "user",
    "Sure. At my last company I owned the billing area, and in the third quarter we lost one of our three engineers to a reorg. I had two things committed: a revenue dashboard that sales had been promised, and a fix for failed card payments that were not being retried. I pulled the numbers myself and saw that failed payments were costing us roughly six percent of renewals, while the dashboard was a nice to have for two account executives. So I decided to ship the retry fix first and moved the dashboard out by one quarter. I told the sales lead in person before the roadmap went out, and I gave her a spreadsheet export as a stopgap. After the fix, failed renewals dropped from about six percent to about four percent over the next two months, and the dashboard shipped the following quarter.",
    62000),
  T(4, "assistant", "Got it. What would you do differently?", 2500),
  T(5, "user",
    "I would have flagged the capacity risk earlier. I knew about the reorg a few weeks before I said anything, and the sales lead was right that she heard about it late.",
    11000),
  T(6, "assistant", "Thanks. Tell me about a time you disagreed with an engineering lead. What happened?", 5000),
  T(7, "user",
    "Yeah, so we had a lot of those, honestly. We usually just talked it through as a team, we'd look at the data, and we kind of aligned on what made sense. We were pretty collaborative, you know, so we basically always got to a good place in the end. We shipped it and it went well.",
    null),
  T(8, "assistant", "What did you personally do in that disagreement?", 3000),
  T(9, "user",
    "I guess I mostly facilitated. I set up the meeting and we went through the options together and we picked one.",
    7000),
  T(10, "assistant", "Okay. Tell me about a launch you are proud of and how you measured whether it worked.", 5000),
  T(11, "user",
    "I led the launch of our self-serve onboarding flow. It increased activation by three hundred and forty percent in the first week and saved the company about twelve million dollars a year in support costs. Sort of a big deal for us. I worked with design on the flow and we A/B tested it before rolling it out to everyone.",
    20000),
  T(12, "assistant", "Got it. Do you have any questions for me?", 3000),
  T(13, "user", "Yes, what does the first ninety days look like for someone in this role?", 4000),
  T(14, "assistant", "Mostly learning the product and the customers, then owning a roadmap area. Thanks for your time, Alex. The recruiter will be in touch about next steps. Goodbye.", 9000),
];

function loadTurns(): { turns: Turn[]; source: string } {
  const p = path.join(config.dataDir, "fixtures", "smoke-transcript.json");
  if (!process.argv.includes("--builtin") && fs.existsSync(p)) {
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as unknown;
    const turns = Array.isArray(raw) ? raw : (raw as { turns?: unknown }).turns;
    if (Array.isArray(turns) && turns.length) return { turns: turns as Turn[], source: p };
    console.warn(`[check-feedback] ${p} has no turns; using the built-in fixture`);
  }
  return { turns: BUILT_IN_TURNS, source: "built-in fixture" };
}

const { turns, source } = loadTurns();
console.log(`[check-feedback] transcript: ${source} (${turns.length} turns)`);
const composed = composeConversation(SESSION, PLAN, "web");
console.log(`[check-feedback] fixture interviewer prompt: ${composed.system_prompt.length} chars`);

const delivery = computeDelivery(turns, PLAN, { candidate_interruptions: 1, interruptions_both_directions: null, call_minutes: 9.5 });
console.log(`[check-feedback] delivery: ${JSON.stringify(delivery)}`);

const t0 = Date.now();
const { feedback, markdown, removed } = await runFeedback(SESSION, PLAN, turns, delivery);
console.log(`[check-feedback] runFeedback ms=${Date.now() - t0} removed=${removed} went_well=${feedback.went_well.length} improvements=${feedback.improvements.length} outcome=${feedback.overall.outcome}`);
console.log("\n" + markdown);
