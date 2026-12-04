// pnpm check:outbound — outbound `dry_run: true` with a composed fixture config (gate item 15).
// Validates the agent, config and prompt size without dialling. Never places a real call.
import { config } from "../server/config.ts";
import { outboundDryRun, buildOutboundConfig, toPhonicApiError } from "../server/phonic.ts";
import { composeConversation } from "../server/prompt.ts";
import type { Plan, Session } from "../server/types.ts";

if (!config.myPhoneNumber) {
  console.log("MY_PHONE_NUMBER is empty in .env, so the \"agent calls me\" mode is disabled. Nothing to check.");
  console.log("Set MY_PHONE_NUMBER to an E.164 number (for example +15551234567) and run pnpm check:outbound again.");
  process.exit(0);
}
const toNumber = config.myPhoneNumber;

const now = new Date().toISOString();
const session: Session = {
  id: "20261125-000000-0b0b",
  created_at: now,
  updated_at: now,
  input: {
    company: "Northwind Payments",
    role: "Senior Product Manager, Platform",
    round: "hiring_manager",
    difficulty: "realistic",
    length_min: 10,
    voice_id: "nolan",
    share_background_summary: true,
    check_against_career_history: false,
  },
  title: "Northwind Payments · Senior Product Manager, Platform · Hiring manager",
  status: "ready",
  error: null,
  mode: null, // the real call-me route composes while mode is still null; mode is passed explicitly
  conversation_id: null,
  started_at: null,
  ended_at: null,
  plan_summary: null,
  outcome: null,
  transcript_source: null,
  phonic_deleted: false,
};

const plan: Plan = {
  interviewer: { name: "Dana", title: "Director of Product" },
  role_brief:
    "The platform team owns the billing and payments APIs that every product team builds on. The role sets the roadmap for reliability and developer experience, works with three engineering teams, and reports to the Director of Product.",
  candidate_snapshot: "",
  questions: [
    {
      id: "q1",
      priority: "core",
      text: "Tell me about a platform product you owned end to end. What problem did it solve?",
      intent: "Clear ownership, user problem, measurable outcome.",
      jd_requirement: null,
      follow_ups: ["What did you personally decide?", "How did you measure success?"],
      alternate: "Tell me about any internal tool you improved.",
    },
    {
      id: "q2",
      priority: "core",
      text: "Describe a time you had to say no to a senior stakeholder.",
      intent: "Prioritisation with evidence, relationship kept intact.",
      jd_requirement: null,
      follow_ups: ["What data did you use?"],
      alternate: null,
    },
  ],
  case_facts: null,
  boosted_keywords: ["Northwind", "billing API"],
  basis: "company_role",
};

async function main() {
  const composed = composeConversation(session, plan, "call_me");
  const cfg = buildOutboundConfig(session, composed);
  console.log(
    `Outbound dry run to ••${toNumber.slice(-2)}: agent=${cfg.agent} prompt=${composed.system_prompt.length} chars, ` +
      `fields=${Object.keys(cfg).length}`,
  );
  const t0 = Date.now();
  await outboundDryRun(session, composed, toNumber);
  console.log(`Dry run accepted in ${Date.now() - t0} ms. No call was placed.`);
}

main().catch((e) => {
  const err = toPhonicApiError(e);
  console.error(`Dry run failed: ${err.message}. ${err.userMessage}`);
  if (err.paramErrors.length) console.error(`param_errors: ${err.paramErrors.join(", ")}`);
  process.exit(1);
});
