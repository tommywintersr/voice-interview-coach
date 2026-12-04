// Invented data for `?progress_demo=1` (dev only). Companies and stories here are made up.
import type { Competency, CompetencyObs, CompetencySignal, ProgressPayload, ProgressSession, RoundType } from "../../../../server/types.ts";

const INFO: Array<[Competency, string, string]> = [
  ["motivation_fit", "Motivation & fit", "why this role and company, what next"],
  ["communication", "Communication", "concise, structured, easy to follow"],
  ["ownership_impact", "Ownership & impact", "own actions (\"I\" not \"we\"), scope and results"],
  ["stakeholder_influence", "Stakeholder influence", "engineering, design, executives, conflict, influence without authority"],
  ["prioritisation_execution", "Prioritisation & execution", "trade-offs, roadmap, delivery"],
  ["product_sense", "Product sense", "users, problems, options and a choice"],
  ["metrics_analytics", "Metrics & analytics", "success metrics and use of data"],
  ["technical_depth", "Technical depth", "technical or domain fluency at the right depth"],
  ["self_awareness", "Self-awareness", "mistakes, lessons, handling feedback"],
];

function obs(id: Competency, praised: number, toFix: number, answers = praised + toFix): CompetencyObs {
  const signal: CompetencySignal = praised > 0 ? (toFix > 0 ? "mixed" : "praised") : toFix > 0 ? "to_fix" : "none";
  return { id, signal, answers: Math.max(answers, 1), praised, to_fix: toFix };
}

function sess(n: number, day: string, job: [string, string], round: RoundType, o: Partial<ProgressSession>): ProgressSession {
  return {
    id: `demo-${n}`, created_at: `${day}T10:00:00.000Z`, title: `${job[1]} · ${round === "recruiter" ? "Recruiter screen" : "Hiring manager interview"}`,
    job_key: job[0], job_label: job[1], round, outcome: "borderline", enough_signal: true, tagged: true,
    competencies: [], unplaced_gaps: 0, delivery: null, story_keys: [], ...o,
  };
}

function del(sec: number, talk: number, fillers: number, wpm: number, min: number) {
  return { answers: 9, median_answer_sec: sec, long_answers: sec > 150 ? 2 : 0, estimated: false, talk_ratio: talk, fillers_total: Math.round(fillers * min), fillers_per_min: fillers, wpm_median: wpm, call_minutes: min };
}

const A: [string, string] = ["co:northwind", "Northwind Labs · Product Manager"];
const B: [string, string] = ["co:harbor", "Harbor Freight Tech · Senior PM"];

const sessions: ProgressSession[] = [
  sess(1, "2026-11-10", A, "recruiter", {
    outcome: "borderline", delivery: del(168, 0.71, 3.4, 148, 14), unplaced_gaps: 1, story_keys: ["checkout", "billing"],
    competencies: [obs("motivation_fit", 2, 0), obs("communication", 0, 2), obs("ownership_impact", 1, 1), obs("metrics_analytics", 0, 1)],
  }),
  sess(2, "2026-11-12", B, "recruiter", {
    outcome: "would_advance", delivery: del(142, 0.66, 2.9, 142, 16), story_keys: ["checkout"],
    competencies: [obs("motivation_fit", 1, 0), obs("communication", 1, 1), obs("ownership_impact", 2, 0), obs("stakeholder_influence", 1, 1), obs("product_sense", 0, 0, 1)],
  }),
  sess(3, "2026-11-14", A, "hiring_manager", {
    outcome: "borderline", delivery: del(155, 0.64, 2.6, 139, 28), unplaced_gaps: 2, story_keys: ["checkout", "billing"],
    competencies: [obs("ownership_impact", 1, 2), obs("stakeholder_influence", 0, 2), obs("prioritisation_execution", 1, 0), obs("metrics_analytics", 0, 1), obs("self_awareness", 1, 0)],
  }),
  sess(4, "2026-11-16", B, "hiring_manager", {
    outcome: "would_advance", delivery: del(121, 0.6, 2.1, 136, 31), story_keys: ["checkout", "mobile"],
    competencies: [obs("communication", 2, 0), obs("ownership_impact", 2, 0), obs("stakeholder_influence", 1, 1), obs("prioritisation_execution", 1, 1), obs("product_sense", 1, 0), obs("technical_depth", 0, 1)],
  }),
  sess(5, "2026-11-18", A, "recruiter", { outcome: "would_advance", tagged: false, delivery: del(118, 0.58, 1.8, 134, 15) }),
  sess(6, "2026-11-19", B, "recruiter", { outcome: null, enough_signal: false, tagged: false, delivery: null }),
];

export const demoPayload: ProgressPayload = {
  built_at: "2026-11-26T12:00:00.000Z",
  competencies: INFO.map(([id, label, blurb]) => ({ id, label, blurb })),
  sessions,
  jobs: [
    { key: B[0], label: B[1], session_ids: ["demo-2", "demo-4", "demo-6"] },
    { key: A[0], label: A[1], session_ids: ["demo-1", "demo-3", "demo-5"] },
  ],
  stories: [
    {
      key: "checkout-redesign", label: "Checkout redesign rollout", other_labels: ["checkout roll-out redesign"],
      uses: [{ session_id: "demo-1", turn_idx: 5 }, { session_id: "demo-2", turn_idx: 7 }, { session_id: "demo-3", turn_idx: 9 }, { session_id: "demo-4", turn_idx: 5 }],
      session_count: 4, job_count: 2, competencies: ["ownership_impact", "prioritisation_execution", "stakeholder_influence"], word_for_word: 2,
    },
    {
      key: "billing-migration", label: "Billing migration", other_labels: ["billing API migration"],
      uses: [{ session_id: "demo-1", turn_idx: 11 }, { session_id: "demo-3", turn_idx: 13 }],
      session_count: 2, job_count: 1, competencies: ["technical_depth", "metrics_analytics"], word_for_word: 0,
    },
    {
      key: "mobile-onboarding", label: "Mobile onboarding test", other_labels: [],
      uses: [{ session_id: "demo-4", turn_idx: 15 }], session_count: 1, job_count: 1, competencies: ["product_sense"], word_for_word: 0,
    },
  ],
};
