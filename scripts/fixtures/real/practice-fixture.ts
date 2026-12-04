// Practice-prompt fingerprint for scripts/check-real.ts (real-interview-lessons.md G3, G29 phase 3).
// Builds the notes prompt and the notes markdown for three invented practice sessions (plain, AI screen with a level
// and a career text, recruiter with the pay question) and returns one sha256 over all of them. The caller points
// config.dataDir at a temporary folder first: the markdown renderer reads plan.json from the store.
// Recorded once against the tree before phase 3 (the hash lives in check-real.ts, not in a baseline file).
import crypto from "node:crypto";
import { buildFeedbackPrompt, computeDelivery, renderFeedbackMarkdown } from "../../../server/feedback.ts";
import { deliveryDetail } from "../../../server/jobs.ts";
import { writeArtifact } from "../../../server/store.ts";
import { Feedback as FeedbackSchema, Plan as PlanSchema, SetupInput } from "../../../server/types.ts";
import type { Feedback, Plan, Session, Turn } from "../../../server/types.ts";

const at = (s: number) => new Date(Date.UTC(2026, 9, 1, 15, 0, s)).toISOString();
const Q1 = "Tell me about a time you had to rebuild a platform that other teams depended on?";
const Q2 = "Walk me through how you decided what to cut from a roadmap when the deadline moved?";
const A1 = "Um, so I led the routing platform rebuild across three teams, and we split the work into phases by risk so each release could be rolled back. "
  + "Uh, we measured late deliveries every week and after the second phase they dropped by a third, which let operations plan staffing with more confidence.";
const A2 = "I listed every item with its customer impact and its cost, kind of a simple matrix, and then I cut the two reporting features that nobody had asked for in a quarter. "
  + "I told the sales lead first, because they had promised one of them, and we agreed a date for it in the next release so the customer was not surprised.";
const PAY_Q = "What are you looking for in terms of base compensation for this role?";
const PAY_A = "I'm looking for around one thirty base, so $130k, depending on the whole package and the level.";

function turns(pay: boolean): Turn[] {
  const texts: Array<[Turn["role"], string]> = [
    ["assistant", "Hi, thanks for joining. Can you hear me okay?"], ["user", "Yes, I can hear you fine, thanks."],
    ["assistant", Q1], ["user", A1], ["assistant", "What did you personally own in that rebuild?"], ["user", A2],
    ["assistant", Q2], ["user", A2],
    ...(pay ? [["assistant", PAY_Q], ["user", PAY_A]] as Array<[Turn["role"], string]> : []),
    ["assistant", "Do you have any questions for me?"], ["user", "What does the team look like today?"],
  ];
  return texts.map(([role, text], idx) => ({ idx, role, text, started_at: at(idx * 40), duration_ms: role === "user" ? 32_000 : 6_000, source: "phonic" }));
}

function plan(minQuals: boolean): Plan {
  return PlanSchema.parse({
    interviewer: { name: "Priya Raman", title: "Director of Product" },
    role_brief: "Platform PM role.", candidate_snapshot: "",
    questions: [
      { id: "q1", priority: "core", text: Q1, intent: "Ownership: own action and result.", jd_requirement: null, follow_ups: ["What did you own?"], alternate: null },
      { id: "q2", priority: "core", text: Q2, intent: "Prioritisation: trade-offs and who was told.", jd_requirement: "prioritise ruthlessly", follow_ups: ["Who disagreed?"], alternate: "How do you cut scope?" },
    ],
    case_facts: null, boosted_keywords: ["Fabrikam"], basis: "company_role",
    ...(minQuals ? { min_quals: [{ requirement: "Five years of product management", jd_quote: "5+ years of product management" }] } : {}),
  });
}

function session(id: string, over: Record<string, unknown>): Session {
  const input = SetupInput.parse({
    company: "Fabrikam Logistics", role: "Senior Product Manager", round: "hiring_manager", difficulty: "realistic", length_min: 20,
    voice_id: "nolan", share_background_summary: false, check_against_career_history: false, ...over,
  });
  return {
    id, created_at: at(0), updated_at: at(0), input, title: "Fabrikam Logistics · Senior Product Manager · Fixture",
    status: "done", error: null, mode: "web", conversation_id: null, started_at: at(0), ended_at: at(600),
    plan_summary: null, outcome: "borderline", transcript_source: "phonic", phonic_deleted: false,
  };
}

const fb = (): Feedback => FeedbackSchema.parse({
  enough_signal: true, overall: { read: "Solid on ownership, thin on trade-offs.", outcome: "borderline", reason: "The roadmap answer had no result." },
  went_well: [{ point: "Named a measured result", turn_idx: 3, quote: "after the second phase they dropped by a third" }],
  gaps: [{ requirement: "prioritise ruthlessly", status: "weak", evidence: "No criteria named.", turn_idx: 7 }, { requirement: "Metrics", status: "not_shown", evidence: "None.", turn_idx: null }],
  improvements: [{ question_id: "q2", turn_idx: 7, problem: "No result.", change: "Say what happened.", better_outline: ["Listed items by impact", "Cut two features"], facts_used: [{ fact: "cut two features", source: "transcript" }] }],
  accuracy: [], asked_questions: true, next_practice: { drills: ["Trade-off answers with a result"], suggested_setup: "Hiring manager, realistic, 20 minutes, prioritisation" },
});

/** sha256 over the three practice prompts (with and without a retry note), their markdown and delivery details. */
export function practiceFingerprint(): string {
  const h = crypto.createHash("sha256");
  const variants: Array<{ id: string; over: Record<string, unknown>; pay: boolean; quals: boolean; career: string | null }> = [
    { id: "20261001-150000-0a01", over: {}, pay: false, quals: false, career: null },
    { id: "20261001-150000-0a02", over: { round: "ai_screen", target_level: "senior", check_against_career_history: true }, pay: false, quals: true, career: "2019-2024 Fabrikam: led routing platform." },
    { id: "20261001-150000-0a03", over: { round: "recruiter", pay_question: "expectations" }, pay: true, quals: false, career: null },
  ];
  for (const v of variants) {
    const s = session(v.id, v.over);
    const t = turns(v.pay);
    const p = plan(v.quals);
    const d = computeDelivery(t, p, { candidate_interruptions: 2, interruptions_both_directions: null, call_minutes: 10 });
    h.update(JSON.stringify(d));
    h.update(deliveryDetail(d));
    for (const enough of [true, false]) {
      h.update(buildFeedbackPrompt(s, p, t, d, v.career, enough, null, null, []));
      h.update(buildFeedbackPrompt(s, p, t, d, v.career, enough, "A previous attempt failed the quote check.", null, ["Routing rebuild"]));
    }
    writeArtifact(v.id, "plan.json", p);
    h.update(renderFeedbackMarkdown(s, fb(), d, 1));
  }
  return h.digest("hex");
}
