// npx tsx scripts/check-progress.ts [--real]: offline checks for progress tracking (docs/plans/progress.md §9.1),
// and with --real one runFeedback call on an invented fixture session (§9.2; claude -p only, no Phonic).
// Prints PASS/FAIL, counts, ids and ms only: never transcript, quote, note or label text. Writes nothing.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { config } from "../server/config.ts";
import { Feedback as FeedbackSchema } from "../server/types.ts";
import type { AnswerTag, DeliveryMetrics, Plan, ProgressPayload, Session, SessionDetail, Turn } from "../server/types.ts";
import { getSession, listSessions, readJsonArtifact } from "../server/store.ts";
import { buildSessionDetail } from "../server/detail.ts";
import { computeDelivery, feedbackLlmSchema, runFeedback } from "../server/feedback.ts";
import { filterPrivateTurns, PRIVATE_OUT_RE } from "../server/handoff.ts";
import { speechStats } from "../server/speech.ts";
import { answerTagsField, COMPETENCY_INFO, signalFor, taggableTurns, verifyAnswerTags } from "../server/competencies.ts";
import { clusterStories, knownStoryLabels, OPENING_WORDS, openingWords, sameStory, storyTokens, type StoryUse } from "../server/stories.ts";
import { buildProgress, deriveProgress, jobKey } from "../server/progress.ts";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REAL = process.argv.includes("--real");

let fails = 0;
function ok(cond: boolean, label: string, extra = ""): void {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
  if (!cond) fails++;
}
const note = (s: string) => console.log(`NOTE  ${s}`);
const readFixture = <T>(name: string): T => JSON.parse(fs.readFileSync(path.join(repo, "data/fixtures", name), "utf8")) as T;
const isPrivate = (s: string) => PRIVATE_OUT_RE.test(s);
const stubDelivery = (idx: number[]): DeliveryMetrics => ({
  answers: idx.map((turn_idx) => ({ turn_idx, words: 100, seconds: 40, estimated: false, flag: null })),
  talk_ratio: 0.5, candidate_interruptions: null, interruptions_both_directions: null, hedges: {}, call_minutes: null,
});

// ===================== 1. Contract =====================
console.log("\n# 1. Contract");
{
  let n = 0, bad = 0;
  for (const li of listSessions()) {
    const raw = readJsonArtifact<unknown>(li.id, "feedback.json");
    if (raw === null) continue;
    n++;
    if (!FeedbackSchema.safeParse(raw).success) bad++;
  }
  ok(n > 0 && bad === 0, "Feedback.safeParse accepts every feedback.json on disk", `${n} files`);
  const req = (chained: boolean) => (z.toJSONSchema(feedbackLlmSchema(chained), { io: "output" }) as { required?: string[] }).required ?? [];
  ok(req(false).includes("answer_tags"), "LLM schema (unchained) requires answer_tags");
  ok(req(true).includes("answer_tags") && req(true).includes("consistency"), "LLM schema (chained) requires consistency and answer_tags");
  const r = req(true);
  ok(r[r.length - 1] === "answer_tags", "answer_tags is the last required property");
}

// ===================== 2. verifyAnswerTags =====================
console.log("\n# 2. verifyAnswerTags");
{
  const fx = readFixture<{ answer_turns: number[]; turns: Turn[]; tags: AnswerTag[] }>("progress-tags.json");
  const priv = new Set(filterPrivateTurns(fx.turns).omitted);
  const allowedList = taggableTurns(stubDelivery(fx.answer_turns), priv);
  ok(priv.has(7) && !allowedList.includes(7), "private turn 7 (pay question reply) is not taggable", `taggable ${allowedList.join(",")}`);
  const allowed = new Set(allowedList);
  const r = verifyAnswerTags(fx.tags, fx.turns, { allowed, isPrivateText: isPrivate });
  const idx = r.kept.map((t) => t.turn_idx);
  ok(!idx.includes(4) && !idx.includes(1) && !idx.includes(7), "dropped: interviewer turn, Candidate turn not listed, private turn", `kept ${idx.join(",")}`);
  ok(r.dropped === 4, "dropped counts drops and merges", `${r.dropped}`);
  const t3 = r.kept.find((t) => t.turn_idx === 3);
  ok(!!t3 && t3.competencies.length === 2 && t3.competencies[0] === "ownership_impact" && t3.competencies[1] === "stakeholder_influence" && t3.story !== null,
    "duplicates for one turn merge into <= 2 competencies, first story kept");
  const t5 = r.kept.find((t) => t.turn_idx === 5);
  ok(!!t5 && t5.competencies.length === 2 && t5.competencies[0] === "metrics_analytics", "4 competencies -> first 2");
  ok(!!t5 && t5.story === null, 'story naming "base salary" -> null');
  ok(idx.join(",") === "3,5", "output sorted by turn_idx");
  const long = verifyAnswerTags([{ turn_idx: 3, competencies: [], story: "one two three four five six seven eight nine ten eleven twelve" }], fx.turns, { allowed, isPrivateText: isPrivate });
  ok(long.kept[0]?.story === null, "12-word story -> null");
  const empty = verifyAnswerTags([{ turn_idx: 3, competencies: [], story: "" }], fx.turns, { allowed, isPrivateText: isPrivate });
  ok(empty.kept[0]?.story === null, 'story "" -> null');
  const quoted = verifyAnswerTags([{ turn_idx: 3, competencies: [], story: '  "Billing   migration." ' }], fx.turns, { allowed, isPrivateText: isPrivate });
  ok(quoted.kept[0]?.story === "Billing migration", "story clean-up: quotes, spaces, trailing punctuation");
  const many: Turn[] = Array.from({ length: 45 }, (_, i) => ({ idx: i, role: "user", text: "x", started_at: "", duration_ms: null, source: "client" }));
  let threw = false;
  let big: AnswerTag[] = [];
  try {
    big = verifyAnswerTags(many.map((t) => ({ turn_idx: t.idx, competencies: ["communication"], story: null })), many, { allowed: new Set(many.map((t) => t.idx)), isPrivateText: isPrivate }).kept;
  } catch { threw = true; }
  ok(!threw && big.length === 40, "45 tags come back as 40 without throwing", `${big.length}`);
}

// ===================== 3. signalFor =====================
console.log("\n# 3. signalFor");
ok(signalFor(1, 0) === "praised" && signalFor(2, 1) === "mixed" && signalFor(1, 2) === "mixed" && signalFor(0, 1) === "to_fix" && signalFor(0, 0) === "none",
  "(1,0) praised, (2,1) mixed, (1,2) mixed, (0,1) to_fix, (0,0) none");

// ===================== 4. Stories =====================
console.log("\n# 4. Stories");
{
  ok(sameStory("Checkout redesign rollout", "checkout redesign roll-out"), "merge: checkout redesign rollout ~ roll-out");
  ok(sameStory("Billing migration", "billing API migration"), "merge: billing migration ~ billing API migration");
  ok(!sameStory("Billing migration", "Billing dashboard"), "no merge: billing migration vs billing dashboard");
  ok(!sameStory("Mobile onboarding test", "Partner onboarding program"), "no merge: mobile onboarding test vs partner onboarding program");
  ok(storyTokens("The a/b tests project").join(",") === "ab,test", "tokens: stopwords out, a/b joined, plural stripped");
  const u = (label: string, sid: string, at: string, turn: number): StoryUse => ({ label, session_id: sid, created_at: at, job_key: "j", turn_idx: turn, competencies: [] });
  const cl = clusterStories([u("Billing migration", "s1", "2026-01-01", 3), u("billing API migration", "s1", "2026-01-01", 7)]);
  ok(cl.length === 1 && cl[0].session_count === 1 && cl[0].uses.length === 1 && cl[0].uses[0].turn_idx === 3, "two uses in one session count as one session");
  // Word-for-word openings (practice-science.md §3.9)
  const OPEN = "So last year I led the checkout redesign rollout for our marketplace and the goal was to cut drop off at payment by a lot";
  ok(openingWords(OPEN)?.split(" ").length === OPENING_WORDS && openingWords("Too short to count.") === null, "openingWords: first 20 words; fewer than 20 gives null");
  ok(openingWords(`Um, ${OPEN.replace("So", "so,")}`) === openingWords(OPEN), "openingWords ignores case, punctuation and um/uh");
  const wu = (sid: string, at: string, opening: string | null): StoryUse => ({ ...u("Checkout redesign rollout", sid, at, 5), opening });
  const same = clusterStories([wu("a1", "2026-01-01", openingWords(OPEN)), wu("a2", "2026-01-02", openingWords(OPEN)), wu("a3", "2026-01-03", openingWords(`We shipped it in March and ${OPEN}`))]);
  ok(same.length === 1 && same[0].word_for_word === 2, "same opening in 2 of 3 sessions: word_for_word 2", `${same[0]?.word_for_word}`);
  const diff = clusterStories([wu("b1", "2026-01-01", openingWords(OPEN)), wu("b2", "2026-01-02", null)]);
  ok(diff[0].word_for_word === 0, "different or missing openings: word_for_word 0");
  ok(!("opening" in same[0]) && !JSON.stringify(same).includes("marketplace"), "the payload carries the count only, never the words");
  const off = { id: "20991231-235959-ffff", created_at: "2099-12-31T23:59:59.000Z", input: { use_history: false } } as unknown as Session;
  ok(knownStoryLabels(off).length === 0, "knownStoryLabels: [] with use_history false");
  const first = { id: "19990101-000000-0000", created_at: "1999-01-01T00:00:00.000Z", input: {} } as unknown as Session;
  ok(knownStoryLabels(first).length === 0, "knownStoryLabels: nothing earlier -> []");
  const future = { id: "20991231-235959-ffff", created_at: "2099-12-31T23:59:59.000Z", input: {} } as unknown as Session;
  const labels = knownStoryLabels(future);
  const onDisk = new Set<string>();
  for (const li of listSessions()) {
    const fb = FeedbackSchema.safeParse(readJsonArtifact<unknown>(li.id, "feedback.json"));
    if (fb.success) for (const t of fb.data.answer_tags ?? []) if (t.story) onDisk.add(t.story);
  }
  ok(labels.length <= 15 && labels.every((l) => onDisk.has(l)), "knownStoryLabels: only labels from earlier tagged sessions, <= 15", `${labels.length} labels`);
}

// ===================== 5. Prompt line =====================
console.log("\n# 5. Prompt line");
{
  const expected = `answer_tags: one entry for each of these Candidate answer turns: 3, 5. turn_idx = that turn's [n]. competencies = the one or two competencies the answer gives the clearest evidence for, by id, from this list only: motivation_fit (why this role and company, what next); communication (concise, structured, easy to follow; use it only when how the answer was told is its main strength or weakness); ownership_impact (own actions, "I" not "we", scope and results); stakeholder_influence (engineering, design, executives, conflict, influence without authority); prioritisation_execution (trade-offs, roadmap, delivery); product_sense (users, problems, options and a choice); metrics_analytics (success metrics and use of data); technical_depth (technical or domain fluency at the right depth); self_awareness (mistakes, lessons, handling feedback). Use [] for answers that give no evidence. story = a two-to-six-word label for the main real example the answer uses (the project or situation, not the question), or null when the answer has no concrete example. Give the same example the same label in every answer.`;
  ok(answerTagsField([3, 5], []) === expected, "answerTagsField([3, 5], []) equals the §3.2 text");
  ok(answerTagsField([], []) === "answer_tags: return [] (no answers were detected).", "empty list line");
  const withKnown = answerTagsField([3], Array.from({ length: 20 }, (_, i) => `Label "${i}"`));
  ok(withKnown.includes("Labels from earlier sessions; reuse one word for word") && (withKnown.match(/"Label '/g) ?? []).length === 15, "known labels: at most 15, inner double quotes made single");
  note("pnpm check:chaining runs the stripped baseline comparison");
}

// ===================== 6. buildProgress on real data =====================
console.log("\n# 6. buildProgress() on real data");
const sessionsDir = path.join(config.dataDir, "sessions");
function snapshot(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else { const s = fs.statSync(p); out.set(p, `${s.size}:${s.mtimeMs}`); }
    }
  };
  if (fs.existsSync(sessionsDir)) walk(sessionsDir);
  return out;
}
const before = snapshot();
const t0 = Date.now();
const payload: ProgressPayload = buildProgress();
const ms = Date.now() - t0;
{
  const expectIds: string[] = [];
  const details = new Map<string, SessionDetail>();
  for (const li of listSessions()) {
    if (li.drill_of || li.debrief || li.rep_item || li.real) continue;
    const s = getSession(li.id);
    if (!s) continue;
    const parses = FeedbackSchema.safeParse(readJsonArtifact<unknown>(s.id, "feedback.json")).success;
    if (parses || s.status === "done") { expectIds.push(s.id); details.set(s.id, buildSessionDetail(s)); }
  }
  const got = payload.sessions.map((p) => p.id);
  ok([...got].sort().join(",") === [...expectIds].sort().join(","), "listed = sessions with parseable feedback or status done", `${got.length} listed`);
  ok(got.every((id, i) => i === 0 || payload.sessions[i - 1].created_at <= payload.sessions[i].created_at), "sessions oldest first");
  let compOk = true, delivOk = true, enoughN = 0, taggedN = 0;
  for (const ps of payload.sessions) {
    const d = details.get(ps.id)!;
    const fb = d.feedback;
    if (ps.competencies.length > 0 && !(fb?.enough_signal && fb.answer_tags)) compOk = false;
    if (!ps.enough_signal && (ps.competencies.length > 0 || ps.story_keys.length > 0)) compOk = false;
    if (ps.tagged) taggedN++;
    if (!ps.enough_signal) continue;
    enoughN++;
    const sp = d.delivery?.speech ?? (d.transcript ? speechStats(d.transcript) : null);
    if (!ps.delivery || !d.delivery || ps.delivery.answers !== d.delivery.answers.length
      || ps.delivery.wpm_median !== (sp?.wpm_median ?? null) || ps.delivery.fillers_per_min !== (sp?.fillers_per_min ?? null)) delivOk = false;
  }
  ok(compOk, "competencies only on enough_signal + tagged sessions; short sessions have none and no stories");
  ok(delivOk, "delivery answers, wpm_median, fillers_per_min match buildSessionDetail", `${enoughN} enough_signal sessions`);
  const keys = new Set([...details.values()].map((d) => jobKey(d.session).key));
  ok(payload.jobs.length === keys.size, "jobs = distinct jobKey values", `${payload.jobs.length} jobs`);
  let privHits = 0;
  for (const d of details.values()) {
    const om = new Set(filterPrivateTurns(d.transcript ?? []).omitted);
    for (const t of d.feedback?.answer_tags ?? []) if (om.has(t.turn_idx)) privHits++;
  }
  ok(privHits === 0, "no stored tag sits on a private turn");
  ok(payload.competencies.length === COMPETENCY_INFO.length, "payload carries the 9 competencies");
  note(`${taggedN} tagged, ${payload.stories.length} stories, ${payload.stories.filter((s) => s.session_count >= 2).length} reused`);

  // 7. No text leaks
  const hay = JSON.stringify(payload).toLowerCase();
  let windows = 0, leaks = 0;
  for (const d of details.values()) {
    for (const t of d.transcript ?? []) {
      if (t.role !== "user") continue;
      const w = t.text.toLowerCase().split(/\s+/).filter(Boolean);
      for (let i = 0; i + 6 <= w.length; i++) { windows++; if (hay.includes(w.slice(i, i + 6).join(" "))) leaks++; }
    }
  }
  ok(leaks === 0, "no 6-word window of any user turn in the payload", `${windows} windows`);
  let texts = 0, textHits = 0;
  for (const d of details.values()) {
    const fb = d.feedback;
    if (!fb) continue;
    for (const s of [...fb.improvements.map((i) => i.problem), ...fb.gaps.map((g) => g.evidence), ...fb.went_well.map((w) => w.quote)]) {
      if (s.trim().length < 8) continue;
      texts++;
      if (hay.includes(s.trim().toLowerCase())) textHits++;
    }
  }
  ok(textHits === 0, "no improvement problem, gap evidence or went_well quote in the payload", `${texts} strings`);
}
{
  buildProgress(); buildProgress();
  const after = snapshot();
  let changed = 0;
  for (const [k, v] of before) if (after.get(k) !== v) changed++;
  if (after.size !== before.size) changed++;
  ok(changed === 0, "writes nothing: data/sessions unchanged across 3 calls", `${before.size} files`);
  ok(ms < 500, "buildProgress under 500 ms", `${ms} ms`);
}

// ===================== 6b. deriveProgress on invented details =====================
console.log("\n# 6b. deriveProgress on invented details");
{
  const fx = readFixture<{ details: SessionDetail[] }>("progress-details.json");
  const p = deriveProgress(fx.details, "2026-01-09T00:00:00.000Z");
  const by = new Map(p.sessions.map((s) => [s.id, s]));
  ok(p.sessions.length === 6 && !by.has("20260108-100000-a008"), "6 listed; the ready session without notes is not", `${p.sessions.length}`);
  ok(p.sessions.filter((s) => s.enough_signal).length === 5, "5 counted sessions");
  ok(p.jobs.length === 2 && p.jobs[0].key === "co:bramblecode", "2 jobs, most recent activity first");
  const obs = (id: string, c: string) => by.get(id)?.competencies.find((o) => o.id === c);
  const is = (id: string, c: string, sig: string, a: number, pr: number, tf: number) => {
    const o = obs(id, c);
    return !!o && o.signal === sig && o.answers === a && o.praised === pr && o.to_fix === tf;
  };
  ok(is("20260101-100000-a001", "ownership_impact", "praised", 1, 1, 0) && is("20260105-100000-a005", "prioritisation_execution", "praised", 1, 1, 0), "praised rows and counts");
  ok(is("20260102-100000-b002", "ownership_impact", "mixed", 1, 1, 1) && is("20260106-100000-b006", "self_awareness", "mixed", 2, 1, 1), "mixed rows and counts");
  ok(is("20260101-100000-a001", "metrics_analytics", "to_fix", 1, 0, 1) && is("20260102-100000-b002", "product_sense", "to_fix", 1, 0, 1), "to_fix rows and counts");
  ok(is("20260101-100000-a001", "communication", "none", 1, 0, 0), "none row and counts");
  ok(!obs("20260105-100000-a005", "motivation_fit"), "tag on a private turn is ignored");
  const a1 = by.get("20260101-100000-a001")!;
  ok(a1.competencies.map((c) => c.id).join(",") === "communication,ownership_impact,metrics_analytics", "observations in CompetencyInfo order");
  ok(a1.unplaced_gaps === 1, "unplaced gaps counted once per session");
  const checkout = p.stories.find((s) => s.session_count === 3);
  ok(!!checkout && checkout.job_count === 2 && checkout.other_labels.length === 1 && p.stories[0] === checkout, "story told in 3 sessions over 2 jobs: session_count 3, job_count 2, listed first");
  ok(!!checkout && checkout.competencies.join(",") === "ownership_impact,stakeholder_influence,prioritisation_execution", "story competencies = union, in fixed order");
  ok(p.stories.length === 5, "billing migration, billing dashboard and the two onboarding stories stay separate", `${p.stories.length} stories`);
  ok(!!checkout && ["20260101-100000-a001", "20260102-100000-b002", "20260105-100000-a005"].every((id) => by.get(id)!.story_keys.includes(checkout.key)), "story_keys link sessions to the story");
  const un = by.get("20260104-100000-a004")!;
  ok(!un.tagged && un.competencies.length === 0 && !!un.delivery && un.delivery.answers === 3 && un.delivery.median_answer_sec === 65, "untagged session: tagged false, no competencies, delivery numbers kept");
  const sh = by.get("20260103-100000-a003")!;
  ok(!sh.enough_signal && sh.competencies.length === 0 && sh.story_keys.length === 0 && p.stories.every((s) => s.uses.every((u) => u.session_id !== sh.id)), "short session listed, contributes nothing to competencies or stories");
  const d1 = a1.delivery!;
  ok(d1.median_answer_sec === 90 && d1.long_answers === 1 && d1.estimated && d1.fillers_total === 6 && d1.talk_ratio === 0.55, "delivery summary numbers");
  ok(jobKey(fx.details[0].session).label === "Alderway · Senior PM", "job label drops the round");
}

// ===================== Answer detection: candidate Q&A phase (regression) =====================
console.log("\n# Answer detection: candidate Q&A phase");
{
  const plan = readFixture<{ plan: Plan }>("progress-feedback.json").plan;
  const ans = "I led the clinic scheduling launch across three teams, wrote the brief, cut two features to hold the date, and we shipped on time with bookings up in the first month after launch.";
  const mk = (idx: number, role: Turn["role"], text: string): Turn => ({ idx, role, text, started_at: "2000-01-01T00:00:00.000Z", duration_ms: null, source: "client" });
  const turns: Turn[] = [
    mk(0, "assistant", "Hi, thanks for joining. Ready to begin?"),
    mk(1, "user", "Yes, ready."),
    mk(2, "assistant", "Here is the plan: I'll ask about launches and stakeholders, then leave time for anything you want to ask me. Let's start. Tell me about a product launch you led from start to finish."),
    mk(3, "user", ans),
    mk(4, "assistant", "Any questions for me so far? Actually, first: tell me about a time you disagreed with an engineering lead and how you resolved it?"),
    mk(5, "user", ans.replace("clinic scheduling", "billing")),
    mk(6, "assistant", "Thanks, that covers my questions. Do you have any questions for me?"),
    mk(7, "user", "Yes, what does the team look like today and how do you split ownership between the product managers on it?"),
  ];
  const got = computeDelivery(turns, plan, { candidate_interruptions: null, interruptions_both_directions: null, call_minutes: null }).answers.map((a) => a.turn_idx);
  ok(got.join(",") === "3,5", "outline mentioning 'anything you want to ask me' and a later question keep answers; 'Do you have any questions for me?' ends them", got.join(","));
}

// ===================== 9.2 Real feedback run =====================
if (REAL) {
  console.log("\n# 9.2 Real feedback run (claude -p, no Phonic)");
  const fx = readFixture<{ session: Session; plan: Plan; turns: Turn[]; answer_turns: number[]; same_story_turns: [number, number] }>("progress-feedback.json");
  const delivery = computeDelivery(fx.turns, fx.plan, { candidate_interruptions: null, interruptions_both_directions: null, call_minutes: null });
  const det = delivery.answers.map((a) => a.turn_idx);
  ok(isDeepStrictEqual(det, fx.answer_turns), "fixture: delivery finds the 5 answer turns", det.join(","));
  let dropped = -1;
  const origLog = console.log;
  console.log = (...a: unknown[]) => {
    const m = typeof a[0] === "string" ? a[0].match(/^\[feedback\] .* tags_dropped=(\d+)/) : null;
    if (m) dropped = Number(m[1]);
    origLog(...a);
  };
  const t1 = Date.now();
  try {
    const r = await runFeedback(fx.session, fx.plan, fx.turns, delivery);
    console.log = origLog;
    const tags = r.feedback.answer_tags ?? [];
    const covered = fx.answer_turns.filter((i) => tags.some((t) => t.turn_idx === i)).length;
    ok(covered >= 4, "answer_tags covers >= 4 of 5 answer turns", `${covered}`);
    const [a, b] = fx.same_story_turns.map((i) => tags.find((t) => t.turn_idx === i)?.story ?? null);
    ok(!!a && !!b && sameStory(a, b), "the two tellings get labels that sameStory merges");
    ok(dropped === 0, "no tag dropped", `${dropped}`);
    note(`ms ${Date.now() - t1}, tags ${tags.length}, competencies ${new Set(tags.flatMap((t) => t.competencies)).size}, stories ${tags.filter((t) => t.story).length}`);
  } catch (e) {
    console.log = origLog;
    ok(false, "runFeedback completed", (e as Error).message.slice(0, 160));
  } finally {
    console.log = origLog;
  }
}

console.log(fails ? `\n${fails} check(s) FAILED` : "\nall progress checks passed");
process.exit(fails ? 1 : 0);
