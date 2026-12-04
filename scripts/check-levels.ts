// pnpm exec tsx scripts/check-levels.ts [--real]: offline checks for the level-calibrated bar
// (docs/plans/competitor-features.md feature 6, Gate G6, G8, G22), plus the notes-pass career filter.
// With --real: one runFeedback call (claude -p, no Phonic) on the invented progress fixture with a level.
// Prints PASS/FAIL, ids and counts only: never prompt, transcript or quote text. Writes nothing.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { Feedback as FeedbackSchema } from "../server/types.ts";
import type { Feedback, LevelRead, Plan, PmLevel, Session, Turn } from "../server/types.ts";
import { listSessions, getSession, readJsonArtifact } from "../server/store.ts";
import { buildFeedbackPrompt, computeDelivery, feedbackLlmSchema, notesCareerText, quoteMatches, renderFeedbackMarkdown, runFeedback, verify } from "../server/feedback.ts";
import { buildPlannerPrompt, resolveJob } from "../server/planner.ts";
import { FEEDBACK_FIELD_LABELS } from "../server/jobs.ts";
import {
  LEVEL_ANCHORS, LEVEL_LABEL, LEVEL_ONLY_RULE, LEVEL_ORDER, LEVEL_READ_CAPTION, levelBlock, levelFromTitle, levelReadField, plannerLevelRule,
} from "../server/levels.ts";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REAL = process.argv.includes("--real");
let fails = 0;
function ok(cond: boolean, label: string, extra = ""): void {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
  if (!cond) fails++;
}
const note = (s: string) => console.log(`NOTE  ${s}`);
const readFixture = <T>(name: string): T => JSON.parse(fs.readFileSync(path.join(repo, "data/fixtures", name), "utf8")) as T;
const count = (hay: string, needle: string) => hay.split(needle).length - 1;

// ===================== 1. Title mapping =====================
console.log("\n# 1. levelFromTitle");
{
  const cases: Array<[string | null, PmLevel | null]> = [
    ["Senior Product Manager, Platform", "senior"],
    ["Sr. Product Manager", "senior"],
    ["Lead Product Manager", "senior"],
    ["Product Lead, Payments", "senior"],
    ["Staff Product Manager", "staff"],
    ["Senior Staff Product Manager", "staff"],
    ["Principal PM", "principal"],
    ["Principal Product Manager, AI", "principal"],
    ["Group Product Manager", "group"],
    ["Director of Product", "group"],
    ["Head of Product", "group"],
    ["VP, Product", "group"],
    ["Senior Director, Product Management", "group"],
    ["Product Manager II", "pm"],
    ["Product Manager", "pm"],
    ["Technical Product Manager", "pm"],
    ["Product Owner", "pm"],
    ["Product Manager, Internal Tools", "pm"],
    ["Associate Product Manager", null],
    ["APM", null],
    ["Product Management Intern", null],
    ["Software Engineer", null],
    ["Senior Software Engineer", null],
    ["Senior Product Designer", null],
    ["Product Marketing Manager", null],
    ["Head of Product Design", null],
    ["", null],
    [null, null],
  ];
  const bad = cases.filter(([t, want]) => levelFromTitle(t) !== want);
  ok(bad.length === 0, `title table maps as expected`, `${cases.length - bad.length}/${cases.length}${bad.length ? `; failing rows ${bad.map((b) => cases.indexOf(b)).join(",")}` : ""}`);
  ok(LEVEL_ORDER.every((l) => !!LEVEL_LABEL[l] && !!LEVEL_ANCHORS[l].scope && !!LEVEL_ANCHORS[l].strategy), "every level has a label and four anchors");
  ok(!Object.values(LEVEL_ANCHORS).some((a) => /\d+\s*%|percent/i.test(Object.values(a).join(" "))), "anchors carry no percentage heuristic (G22)");
}

// ===================== 2. Prompts: absent level = byte-identical =====================
console.log("\n# 2. Conditional prompt text");
const fx = readFixture<{ session: Session; plan: Plan; turns: Turn[]; answer_turns: number[] }>("progress-feedback.json");
const noLevel: Session = fx.session;
const withLevel = (l: PmLevel): Session => ({ ...fx.session, input: { ...fx.session.input, target_level: l } });
const delivery = computeDelivery(fx.turns, fx.plan, { candidate_interruptions: null, interruptions_both_directions: null, call_minutes: null });
{
  ok(noLevel.input.target_level === undefined, "fixture has no target_level");
  for (const enough of [true, false]) {
    for (const l of ["pm", "staff", "group"] as PmLevel[]) {
      const p0 = buildFeedbackPrompt(noLevel, fx.plan, fx.turns, delivery, null, enough, null);
      const p1 = buildFeedbackPrompt(withLevel(l), fx.plan, fx.turns, delivery, null, enough, null);
      const pieces = ["\n\n" + levelBlock(l), "\n- " + LEVEL_ONLY_RULE, "\n- " + levelReadField(l, enough)];
      const once = pieces.every((x) => count(p1, x) === 1);
      const stripped = pieces.reduce((s, x) => s.replace(x, ""), p1);
      ok(once && stripped === p0, `notes prompt (${l}, enough=${enough}): only the level section, rule and field line differ`, `${p0.length} vs ${p1.length}`);
      ok(!/level_read|Level bar/.test(p0), `notes prompt without a level has no level text (${l}, enough=${enough})`);
    }
  }
  const p1 = buildFeedbackPrompt(withLevel("staff"), fx.plan, fx.turns, delivery, null, true, null);
  ok(p1.indexOf("- level_read:") < p1.indexOf("- answer_tags:"), "level_read field line comes before answer_tags");
  ok(p1.includes("(the level below)") && p1.includes(LEVEL_LABEL.senior), "staff section lists the level below (senior)");
  ok(!buildFeedbackPrompt(withLevel("pm"), fx.plan, fx.turns, delivery, null, true, null).includes("(the level below)"), "pm section has no level below");

  const job = resolveJob(noLevel.input);
  const q0 = buildPlannerPrompt(noLevel, job, null, null, null, null);
  const q1 = buildPlannerPrompt(withLevel("principal"), job, null, null, null, null);
  const line = "\n- " + plannerLevelRule("principal");
  ok(count(q1, line) === 1 && q1.replace(line, "") === q0, "planner prompt: only the one rule line differs", `${q0.length} vs ${q1.length}`);
  ok(!/Level bar|Calibrate the scope/.test(q0), "planner prompt without a level has no level text");
  ok(plannerLevelRule("staff").includes("Never name the level in a question"), "planner rule forbids naming the level");

  let withTl = 0;
  for (const li of listSessions()) if (getSession(li.id)?.input.target_level) withTl++;
  note(`${withTl} session(s) on disk carry target_level`);
}

// ===================== 3. LLM schema =====================
console.log("\n# 3. feedbackLlmSchema");
{
  const js = (chained: boolean, level?: boolean) =>
    z.toJSONSchema(feedbackLlmSchema(chained, level === undefined ? undefined : { level }), { io: "output" }) as { required?: string[]; properties?: Record<string, unknown> };
  const off = js(false);
  const props = Object.keys(off.properties ?? {});
  const expected = Object.keys(FeedbackSchema.shape).filter((k) => k !== "level_read" && k !== "screen_report" && k !== "practical");
  ok(!props.includes("level_read") && props.join(",") === expected.join(","), "feedbackLlmSchema(false): no level_read; keys and order as before the feature");
  ok(JSON.stringify(js(false, false)) === JSON.stringify(off), "{ level: false } equals the default");
  for (const chained of [false, true]) {
    const on = js(chained, true);
    const r = on.required ?? [];
    ok(r.includes("level_read") && r[r.length - 1] === "answer_tags" && r[r.length - 2] === "level_read",
      `{ level: true } (chained=${chained}): level_read required, just before answer_tags (still last)`);
  }
}

// ===================== 4. verify =====================
console.log("\n# 4. verify: level_read");
{
  const userTurns = fx.turns.filter((t) => t.role === "user" && t.text.split(/\s+/).length >= 12);
  const span = (t: Turn, from = 0) => t.text.split(/\s+/).slice(from, from + 8).join(" ");
  const [ta, tb, tc, td] = userTurns;
  const ev = (t: Turn, from = 0) => ({ turn_idx: t.idx, quote: span(t, from), signal: "Owns a product area" });
  const base: Feedback = {
    enough_signal: true,
    overall: { read: "r", outcome: "borderline", reason: "r" },
    went_well: [{ point: "p", turn_idx: ta.idx, quote: span(ta) }],
    gaps: [], improvements: [], accuracy: [], asked_questions: false,
    next_practice: { drills: [], suggested_setup: "" },
  };
  const lr = (p: Partial<LevelRead>): LevelRead => ({
    target: "pm", verdict: "at", confidence: "high", supports: null,
    evidence: [ev(ta), ev(tb), ev(tc)], to_reach_bar: ["Name the teams you moved"], ...p,
  });
  const run = (read: LevelRead | undefined, level: PmLevel | null, enough = true) =>
    verify({ ...base, ...(read ? { level_read: read } : {}) }, fx.turns, null, enough, new Set(), null, null, level);

  ok(!!ta && !!tb && !!tc && !!td && quoteMatches(span(ta), ta.text), "fixture: four long Candidate turns and a valid span");
  const good = run(lr({}), "senior");
  ok(good.fb.level_read?.evidence.length === 3 && good.fb.level_read.verdict === "at" && good.fb.level_read.confidence === "high", "three good evidence items: verdict and confidence kept");
  ok(good.fb.level_read?.target === "senior", "target overwritten with the session's level");
  const keys = Object.keys(good.fb);
  ok(keys.indexOf("level_read") === keys.length - 1, "level_read placed after the other fields (answer_tags absent here)");

  const badQ = run(lr({ evidence: [ev(ta), ev(tb), { turn_idx: tc.idx, quote: "nothing like this was ever said here", signal: "x" }] }), "senior");
  ok(badQ.fb.level_read?.evidence.length === 2 && badQ.level_removed === 1, "a bad quote is dropped and counted in level_removed");
  const wrongTurn = run(lr({ evidence: [ev(ta), ev(tb), { turn_idx: 0, quote: span(fx.turns[0]), signal: "x" }] }), "senior");
  ok(wrongTurn.fb.level_read?.evidence.length === 2 && wrongTurn.level_removed === 1, "evidence on an interviewer turn is dropped");
  ok(badQ.removed === run(lr({}), "senior").removed && badQ.checked === good.checked, "level drops do not change removed or checked (no retry)");

  const one = run(lr({ evidence: [ev(ta)] }), "senior");
  ok(one.fb.level_read?.confidence === "low" && one.fb.level_read.verdict === "at", "one evidence item forces low confidence");
  const sameTurn = run(lr({ evidence: [ev(ta), ev(ta, 2)] }), "senior");
  ok(sameTurn.fb.level_read?.confidence === "low", "two items from one turn still count as one evidence turn: low");
  const zero = run(lr({ evidence: [], verdict: "below", supports: "pm" }), "senior");
  ok(zero.fb.level_read?.verdict === "unclear" && zero.fb.level_read.confidence === "low" && zero.fb.level_read.supports === null, "zero evidence forces unclear, low, supports null");
  const short = run(lr({ verdict: "below", supports: "pm" }), "senior", false);
  ok(short.fb.level_read?.verdict === "unclear" && short.fb.level_read.confidence === "low" && short.fb.level_read.supports === null, "!enoughSignal forces unclear, low, supports null");

  const four = run(lr({ evidence: [ev(ta), ev(tb), ev(tc), ev(td)], to_reach_bar: ["a", "b", "c", "d"] }), "senior");
  ok(four.fb.level_read?.evidence.length === 3 && four.fb.level_read.to_reach_bar.length === 3 && four.level_removed === 0, "evidence and to_reach_bar capped at 3; overflow is not a quote drop");

  const sup = (verdict: LevelRead["verdict"], supports: PmLevel | null, target: PmLevel) => run(lr({ verdict, supports }), target).fb.level_read?.supports;
  ok(sup("below", "senior", "staff") === "senior", "below + supports under the target: kept");
  ok(sup("below", "staff", "staff") === null && sup("below", "principal", "staff") === null, "supports equal to or above the target: null");
  ok(sup("at", "senior", "staff") === null && sup("above", "pm", "staff") === null, "supports with a verdict other than below: null");
  ok(sup("below", "pm", "pm") === null, "target pm: supports always null");

  const num = run(lr({ to_reach_bar: ["Show a 37% lift you drove across 9 teams"] }), "senior");
  ok(!!num.fb.level_read?.to_reach_bar[0].includes("[add your real number]") && !/\b37\b|\b9 teams\b/.test(num.fb.level_read.to_reach_bar[0]), "a number in to_reach_bar found in no source becomes the placeholder");

  const stray = run(lr({}), null);
  ok(stray.fb.level_read === undefined && stray.level_removed === 0, "no session level: a model-written level_read is dropped");
  const missing = run(undefined, "senior");
  ok(missing.fb.level_read === undefined, "session level but no level_read from the model: field stays absent");
  ok(FeedbackSchema.safeParse(good.fb).success && FeedbackSchema.safeParse(zero.fb).success, "verified output parses as Feedback");
}

// ===================== 5. Stored files and Markdown =====================
console.log("\n# 5. Stored notes and Markdown");
{
  let n = 0, bad = 0, withLr = 0;
  for (const li of listSessions()) {
    const raw = readJsonArtifact<unknown>(li.id, "feedback.json");
    if (raw === null) continue;
    n++;
    const r = FeedbackSchema.safeParse(raw);
    if (!r.success) bad++;
    else if (r.data.level_read) withLr++;
  }
  ok(n > 0 && bad === 0, "every feedback.json on disk still parses", `${n} files, ${withLr} with level_read`);

  const fb: Feedback = {
    enough_signal: true,
    overall: { read: "r", outcome: "borderline", reason: "r" },
    went_well: [], gaps: [], improvements: [], accuracy: [], asked_questions: false,
    next_practice: { drills: [], suggested_setup: "" },
  };
  const s = { ...withLevel("staff"), id: "20000101-000000-ffff" };
  const read: LevelRead = { target: "staff", verdict: "below", confidence: "low", supports: "senior", evidence: [{ turn_idx: 3, quote: "q", signal: "s" }], to_reach_bar: ["x"] };
  const m0 = renderFeedbackMarkdown(s, fb, delivery, 0);
  const m1 = renderFeedbackMarkdown(s, { ...fb, level_read: read }, delivery, 0);
  ok(!m0.includes("## Level read"), "no level_read: no Level read section");
  const iO = m1.indexOf("## Overall"), iL = m1.indexOf("## Level read"), iW = m1.indexOf("## What went well");
  ok(iO >= 0 && iO < iL && iL < iW, "## Level read sits after ## Overall, before What went well");
  ok(m1.includes(LEVEL_READ_CAPTION) && m1.includes("Below the Staff PM bar · reads as Senior PM · low confidence"), "caption and headline present");
  ok(FEEDBACK_FIELD_LABELS.level_read?.label === "Reading your answers against the level bar", "jobs.ts field label for level_read");
}

// ===================== 6. Career filter in the notes pass =====================
console.log("\n# 6. Career history filter (notes pass)");
{
  const raw = [
    "# Career history", "## Experience", "Senior PM at Fernhollow, 2021 to 2025. Led the billing migration.",
    "## Compensation", "Base 191000, bonus 15 percent, equity refresh.",
    "### Current offer details", "Offer at 205000 base.",
    "## Education", "BSc Computer Science.",
  ].join("\n");
  const filtered = notesCareerText(raw);
  ok(!/Compensation|191000|205000|bonus/.test(filtered), 'a "## Compensation" section (and its subsections) is removed');
  ok(filtered.includes("billing migration") && filtered.includes("BSc Computer Science"), "other sections are kept");
  const p = buildFeedbackPrompt(noLevel, fx.plan, fx.turns, delivery, filtered, true, null);
  ok(p.includes("# Candidate career history") && !/191000|205000|Compensation/.test(p), "the notes prompt built from it carries no pay text");
  const runSrc = fs.readFileSync(path.join(repo, "server/feedback.ts"), "utf8");
  ok(/const career = .*notesCareerText\(careerRaw\)/.test(runSrc), "runFeedback passes career history through notesCareerText");
}

// ===================== 7. Real run (optional) =====================
if (REAL) {
  console.log("\n# 7. Real runFeedback with a level (claude -p, no Phonic)");
  const s = withLevel("staff");
  const t0 = Date.now();
  try {
    const r = await runFeedback(s, fx.plan, fx.turns, delivery);
    const lr = r.feedback.level_read;
    ok(!!lr && lr.target === "staff", "level_read present with target staff");
    const byIdx = new Map(fx.turns.map((t) => [t.idx, t]));
    ok(!!lr && lr.evidence.every((e) => byIdx.get(e.turn_idx)?.role === "user" && quoteMatches(e.quote, byIdx.get(e.turn_idx)!.text)), "every kept evidence quote verifies");
    ok(!!lr && lr.evidence.length <= 3 && lr.to_reach_bar.length <= 3, "caps hold");
    ok(!!lr && (lr.verdict === "below" || lr.supports === null), "supports only when below");
    ok(FeedbackSchema.safeParse(r.feedback).success && r.markdown.includes("## Level read"), "result parses; Markdown has the Level read block");
    note(`ms ${Date.now() - t0}, verdict ${lr?.verdict}, confidence ${lr?.confidence}, supports ${lr?.supports ?? "null"}, evidence ${lr?.evidence.length ?? 0}, to_reach ${lr?.to_reach_bar.length ?? 0}, removed ${r.removed}`);
  } catch (e) {
    ok(false, "runFeedback completed", (e as Error).message.slice(0, 160));
  }
}

console.log(fails ? `\n${fails} check(s) FAILED` : "\nall level checks passed");
process.exit(fails ? 1 : 0);
