// Offline checks for the Notes tabs and Answers model (ui-overhaul.md §7.3). Run: pnpm exec tsx web/src/views/feedback/check-answers.ts
import assert from "node:assert/strict";
import type { DeliveryMetrics, DrillOverview, DrillTarget, Feedback, ProgressSession, Turn } from "../../../../server/types.ts";
import { lastSessionDelivery } from "./derive.ts";
import { groupAnswers, notesTabKeys, retakeState, targetForImprovement, targetForQuestion, weakestRetake } from "./review/answers.ts";
import { collectNotes } from "./review/model.ts";

let pass = 0;
const check = (name: string, fn: () => void) => { fn(); pass++; console.log(`PASS ${name}`); };

const t0 = Date.parse("2026-11-20T10:00:00Z");
const turn = (idx: number, role: Turn["role"], text: string, sec: number): Turn => ({
  idx, role, text, started_at: new Date(t0 + sec * 1000).toISOString(), duration_ms: 5000, source: "phonic",
});
const TURNS: Turn[] = [
  turn(0, "assistant", "Hi, thanks for joining.", 0),
  turn(1, "user", "Happy to be here.", 5),
  turn(2, "assistant", "Tell me about a launch you led.", 10),
  turn(3, "user", "I led the pricing launch.", 15),
  turn(4, "assistant", "What was the impact?", 60),
  turn(5, "user", "Revenue went up.", 65),
  turn(6, "assistant", "Why this company?", 120),
  turn(7, "user", "The mission.", 125),
];
const ASKED = [{ turn_idx: 2, question_id: "q2" }, { turn_idx: 6, question_id: "q5" }];
const QUESTIONS = [{ id: "q2", label: "A launch you led", priority: "core" as const }, { id: "q5", label: "Why us", priority: "optional" as const }];
const FB = {
  overall: { outcome: "borderline", read: "Solid. Needs numbers.", reason: "r" },
  enough_signal: true,
  went_well: [{ point: "Clear story", quote: "pricing launch", turn_idx: 3 }, { point: "Warm open", quote: "Happy", turn_idx: 1 }],
  gaps: [{ requirement: "Metrics", status: "weak", evidence: "e", turn_idx: 5 }, { requirement: "Scope", status: "not_shown", evidence: "e", turn_idx: null }],
  improvements: [
    { turn_idx: 5, question_id: null, problem: "No number", change: "Say the %", better_outline: ["a"], facts_used: [] },
    { turn_idx: 1, question_id: "q5", problem: "Generic why", change: "Name the product", better_outline: [], facts_used: [] },
  ],
  accuracy: [{ kind: "not_in_record", quote: "Revenue", turn_idx: 5, record_excerpt: null, note: "n" }],
  asked_questions: true,
  next_practice: { drills: [], suggested_setup: "" },
} as unknown as Feedback;
const DELIVERY: DeliveryMetrics = {
  answers: [
    { turn_idx: 3, words: 200, seconds: 100, estimated: false, flag: null },
    { turn_idx: 5, words: 120, seconds: 60, estimated: true, flag: null },
    { turn_idx: 7, words: 10, seconds: 8, estimated: false, flag: "short" },
  ],
  talk_ratio: 0.6, candidate_interruptions: null, interruptions_both_directions: null, hedges: {}, call_minutes: 3,
};
const notes = collectNotes(FB, { accuracyOn: true, showConsistency: false });
const groups = groupAnswers({ turns: TURNS, asked: ASKED, notes, fb: FB, delivery: DELIVERY, questions: QUESTIONS });

check("tabs: Summary always first; others by data, in page order", () => {
  assert.deepEqual(notesTabKeys({ answers: 0, delivery: false, transcript: false }), ["summary"]);
  assert.deepEqual(notesTabKeys({ answers: 2, delivery: true, transcript: true }), ["summary", "answers", "delivery", "recording"]);
  assert.deepEqual(notesTabKeys({ answers: 0, delivery: false, transcript: true }), ["summary", "recording"], "legacy notes: Summary and Recording");
});
check("one group per asked question, in transcript order, numbered from 1", () => {
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => [g.n, g.qLabel, g.question, g.priority]), [[1, "Q2", "A launch you led", "core"], [2, "Q5", "Why us", "optional"]]);
  assert.deepEqual(groups[0].answerTurns, [3, 5]);
  assert.deepEqual(groups[1].answerTurns, [7]);
});
check("lengths: summed per span; long only over 2:30; estimated carried", () => {
  assert.equal(groups[0].seconds, 160);
  assert.equal(groups[0].long, true);
  assert.equal(groups[0].estimated, true);
  assert.equal(groups[1].seconds, 8);
  assert.equal(groups[1].long, false);
});
check("notes: by turn span; an improvement's question_id wins over its turn; turnless and pre-question notes in no group", () => {
  assert.deepEqual(groups[0].counts, { good: 1, gap: 1, improve: 1, accuracy: 1 });
  assert.deepEqual(groups[1].counts, { good: 0, gap: 0, improve: 1, accuracy: 0 });
  assert.deepEqual(groups[1].improvements, [1]);
  const all = groups.flatMap((g) => g.noteIds);
  assert.ok(!all.includes("good-1"), "went-well at turn 1 is before the first asked question");
  assert.ok(!all.includes("gap-1"), "a gap with no turn is in no group");
  assert.equal(new Set(all).size, all.length, "a note is in at most one group");
});
check("top fix is the first improvement's problem", () => {
  assert.equal(groups[0].topFix, "No number");
  assert.equal(groups[1].topFix, "Generic why");
});
check("no asked questions or no transcript: no groups", () => {
  assert.deepEqual(groupAnswers({ turns: TURNS, asked: null, notes, fb: FB, delivery: DELIVERY, questions: QUESTIONS }), []);
  assert.deepEqual(groupAnswers({ turns: null, asked: ASKED, notes, fb: FB, delivery: DELIVERY, questions: QUESTIONS }), []);
});
check("question text falls back to the asking turn without a plan label", () => {
  const g = groupAnswers({ turns: TURNS, asked: ASKED, notes, fb: FB, delivery: null, questions: null });
  assert.equal(g[0].question, "Tell me about a launch you led.");
  assert.equal(g[0].seconds, null);
  assert.equal(g[0].long, false);
});

const target = (over: Partial<DrillTarget>): DrillTarget => ({
  key: "q:q2", label: "A launch", question_id: "q2", priority: "core", source: { kind: "question", question_id: "q2" },
  attempts: [], pending_id: null, blocked: null, ...over,
});
check("re-take targets and states", () => {
  const ov: DrillOverview = { parent_id: "p", cap: 3, targets: [target({}), target({ key: "t:5", question_id: null, source: { kind: "improvement", index: 0 } })] };
  assert.equal(targetForQuestion(ov, "q2")?.key, "q:q2");
  assert.equal(targetForImprovement(ov, FB.improvements[0])?.key, "t:5");
  assert.equal(targetForImprovement(ov, FB.improvements[1]), null);
  assert.deepEqual(retakeState(target({})), { kind: "start", source: { kind: "question", question_id: "q2" } });
  assert.deepEqual(retakeState(target({ pending_id: "d1" })), { kind: "continue", id: "d1" });
  assert.equal(retakeState(target({ blocked: "cap" })).kind, "blocked");
  assert.equal(retakeState(target({ source: null })).kind, "none");
  assert.equal(retakeState(null).kind, "none");
});
check("next step: the weakest answer when it can be re-taken; no card otherwise", () => {
  const ov: DrillOverview = { parent_id: "p", cap: 3, targets: [target({ key: "t:5", question_id: null })] };
  assert.equal(weakestRetake(FB, undefined), null, "still loading: no card yet");
  assert.deepEqual(weakestRetake(FB, ov)?.state, { kind: "start", source: { kind: "improvement", index: 0 } });
  assert.deepEqual(weakestRetake(FB, null)?.state, { kind: "start", source: { kind: "improvement", index: 0 } }, "overview failed: fall back");
  assert.equal(weakestRetake(FB, { ...ov, targets: [target({ key: "t:5", blocked: "cap" })] }), null);
  assert.deepEqual(weakestRetake(FB, { ...ov, targets: [target({ key: "t:5", pending_id: "d9" })] })?.state, { kind: "continue", id: "d9" });
  assert.equal(weakestRetake(FB, { ...ov, targets: [] }), null, "not drillable");
  assert.equal(weakestRetake({ ...FB, enough_signal: false } as Feedback, ov), null);
  assert.equal(weakestRetake({ ...FB, improvements: [] } as Feedback, ov), null);
  assert.equal(weakestRetake(null, ov), null);
});

const ps = (id: string, created_at: string, over: Partial<ProgressSession> = {}): ProgressSession => ({
  id, created_at, title: id, job_key: "j", job_label: "J", round: "recruiter", outcome: null, enough_signal: true, tagged: true,
  competencies: [], unplaced_gaps: 0, story_keys: [],
  delivery: { answers: 3, median_answer_sec: 60, long_answers: 0, estimated: false, talk_ratio: 0.5, fillers_total: 1, fillers_per_min: 0.5, wpm_median: 140, call_minutes: 10 },
  ...over,
});
check("last session: the latest counted session with delivery before this one", () => {
  const list = [
    ps("a", "2026-11-01T00:00:00Z", { delivery: { ...ps("x", "").delivery!, wpm_median: 120 } }),
    ps("b", "2026-11-05T00:00:00Z", { enough_signal: false }),
    ps("c", "2026-11-06T00:00:00Z", { delivery: null }),
    ps("me", "2026-11-10T00:00:00Z"),
    ps("later", "2026-11-12T00:00:00Z"),
  ];
  assert.equal(lastSessionDelivery(list, "me", "2026-11-10T00:00:00Z")?.wpm_median, 120);
  assert.equal(lastSessionDelivery(list, "a", "2026-11-01T00:00:00Z"), null);
  assert.equal(lastSessionDelivery([], "me", "2026-11-10T00:00:00Z"), null);
});

console.log(`${pass} checks passed`);
