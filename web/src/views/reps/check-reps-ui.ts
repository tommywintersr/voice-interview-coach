// Run: pnpm exec tsx web/src/views/reps/check-reps-ui.ts
// Pure asserts for reps/derive.ts (docs/plans/generic-drills.md, UI "Drills"). No React, no network.
import assert from "node:assert/strict";
import type { RepItem, RepItemView, RepOverview, RepTake } from "../../../../server/types.ts";
import { COMPETENCY_INFO } from "../../../../server/competencies.ts";
import { DRILL_SHOWN_MIN, REP_DAILY_SOFT_CAP as SERVER_CAP } from "../../../../server/types.ts";
import {
  allItemViews, betterLine, buildSetRequest, calloutText, capPrompt, clearQueue, COMPETENCY_LABEL, COMPETENCY_ORDER, drillRows, drillsHref,
  filterViews, groupByCompetency, MIX_LOCKED, mixCopy, mixCost, parseDrillsQuery, parseQueue, queuePosition, readQueue, readVoice, relationNote,
  RELATION_LABEL, REP_DAILY_SOFT_CAP, REP_QUEUE_KEY, REP_SHOWN_MIN, REP_VOICE_KEY, resumeForJd, rowAction, splitMissing, storeVoice,
  suggestionReason, takeChip, takePill, targetPill, todayLine, writeQueue, type StorageLike,
} from "./derive.ts";

let n = 0;
function check(name: string, fn: () => void) { fn(); n++; console.log(`PASS ${name}`); }

function memory(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v); }, removeItem: (k) => { data.delete(k); } };
}
const throwing: StorageLike = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } };

const item = (id: string, comps: RepItem["competencies"], over: Partial<RepItem> = {}): RepItem => ({
  id, origin: "core", competencies: comps, round: "behavioral", label: id, text: "Q?", intent: "T: x", follow_ups: ["f"], alternate: null, anchor: null, keywords: [], ...over,
});
const take = (id: string, over: Partial<RepTake> = {}): RepTake => ({
  id, created_at: "2026-11-20T10:00:00.000Z", status: "done", mode: "web", result: "check", verdict: null, target_met: "partly", seconds: 100, ...over,
});
const view = (it: RepItem, takes: RepTake[] = [], over: Partial<RepItemView> = {}): RepItemView => ({ item: it, set_id: null, takes, pending_id: null, busy: false, ...over });

// ---- mirrored constants ----
check("mirrors match the server", () => {
  assert.equal(REP_DAILY_SOFT_CAP, SERVER_CAP);
  assert.equal(REP_SHOWN_MIN, DRILL_SHOWN_MIN);
  assert.deepEqual(COMPETENCY_ORDER, COMPETENCY_INFO.map((c) => c.id), "same order");
  for (const c of COMPETENCY_INFO) assert.equal(COMPETENCY_LABEL[c.id], c.label);
});

// ---- query ----
check("parseDrillsQuery: competency, jd", () => {
  const q = parseDrillsQuery(new URLSearchParams("competency=self_awareness&jd=a.md"));
  assert.deepEqual(q, { competency: "self_awareness", jd: "a.md" });
  assert.deepEqual(parseDrillsQuery(new URLSearchParams("competency=nope&jd=%20")), { competency: null, jd: null });
  assert.deepEqual(parseDrillsQuery(undefined), { competency: null, jd: null });
});
check("drillsHref keeps everything after the hash", () => {
  assert.equal(drillsHref(), "#/drills");
  assert.equal(drillsHref({ competency: "self_awareness" }), "#/drills?competency=self_awareness");
  assert.equal(drillsHref({ jd: "a b.md" }), "#/drills?jd=a+b.md");
});

// ---- lists ----
const a = item("core-a", ["communication", "self_awareness"]);
const b = item("core-b", ["product_sense"]);
const c = item("gen-x-1", ["communication"], { origin: "job" });
const overview = { core: [view(a), view(b)], sets: [{ set: {}, items: [view(c)] }] } as unknown as Pick<RepOverview, "core" | "sets">;

check("filterViews matches either tag; groupByCompetency uses the first and the fixed order", () => {
  const all = allItemViews(overview);
  assert.equal(all.length, 3);
  assert.deepEqual(filterViews(all, "self_awareness").map((v) => v.item.id), ["core-a"]);
  assert.equal(filterViews(all, null).length, 3);
  assert.deepEqual(groupByCompetency(all).map((g) => g.competency), ["communication", "product_sense"]);
  assert.deepEqual(groupByCompetency(all)[0].views.map((v) => v.item.id), ["core-a", "gen-x-1"]);
});
check("rowAction: start, continue, busy", () => {
  assert.equal(rowAction({ pending_id: null, busy: false }).kind, "start");
  assert.equal(rowAction({ pending_id: "s1", busy: false }).label, "Continue");
  assert.equal(rowAction({ pending_id: "s1", busy: true }).kind, "busy");
});

// ---- chips and pills ----
check("takeChip: first take shows the target, a repeat shows the verdict, times are m:ss", () => {
  assert.equal(takeChip(take("t1"), 1).text, "#1 Partly met · 1:40");
  assert.equal(takeChip(take("t2", { result: "compare", verdict: "improved", target_met: "yes", seconds: 125 }), 2).text, "#2 Improved · 2:05");
  assert.equal(takeChip(take("t3", { result: "not_answered", seconds: 3 }), 3).text, "#3 No answer");
  assert.equal(takePill(take("t4", { result: null, status: "error" })).label, "Not reviewed");
  assert.equal(takePill(take("t5", { result: null, status: "analyzing" })).label, "Reviewing…");
  assert.equal(targetPill(null).tone, "neutral");
});

// ---- labels (Gate 13) ----
check("relation labels", () => {
  assert.equal(RELATION_LABEL.first, "First take");
  assert.equal(RELATION_LABEL.same_question, "Same question, again");
  assert.equal(RELATION_LABEL.new_question, "New question, same skill");
  assert.match(relationNote("same_question")!, /can be memory/);
  assert.match(relationNote("new_question")!, /different question/);
  assert.equal(relationNote("first"), null);
});
check("splitMissing: one next-time line, the rest folded", () => {
  assert.deepEqual(splitMissing(["a", "b", "c"]), { next: "a", rest: ["b", "c"] });
  assert.deepEqual(splitMissing([]), { next: null, rest: [] });
  assert.deepEqual(splitMissing([" ", "x"]), { next: "x", rest: [] });
});

// ---- suggestions and mix ----
check("suggestion text always carries the counts", () => {
  const s = { competency: "stakeholder_influence" as const, basis: "to_fix" as const, sessions: 1, to_fix: 2, praised: 0 };
  assert.equal(suggestionReason(s), "2 to fix, 0 praised over 1 session");
  assert.equal(calloutText(s), "Weakest right now: Stakeholder influence (2 to fix, 0 praised over 1 session).");
  assert.equal(calloutText({ ...s, basis: "not_observed", to_fix: 0, sessions: 0 }), "Not seen in your notes yet: Stakeholder influence.");
  assert.doesNotMatch(calloutText({ ...s, basis: "not_observed" }), /[Ww]eak/);
});
check("mix copy: three drills is 12 minutes and $1.05; two is 8 and $0.70", () => {
  assert.match(mixCopy(3), /3 drills on 3 skills, about 12 minutes, up to about \$1\.05 of Phonic time/);
  assert.equal(mixCost(2), "$0.70");
  assert.match(mixCopy(2), /about 8 minutes/);
  assert.match(MIX_LOCKED, /two different skills/);
});

// ---- queue ----
check("queue: parse, position, leaving the flow", () => {
  const st = memory();
  assert.equal(readQueue(st), null);
  writeQueue({ item_ids: ["a", "b", "c"], next: 1 }, st);
  assert.deepEqual(readQueue(st), { item_ids: ["a", "b", "c"], next: 1 });
  assert.deepEqual(queuePosition(readQueue(st), "a"), { position: 1, total: 3, nextItemId: "b" });
  assert.equal(queuePosition(readQueue(st), "b"), null, "not the drill the queue last started");
  assert.equal(queuePosition({ item_ids: ["a", "b", "c"], next: 3 }, "c")!.nextItemId, null, "last drill");
  clearQueue(st);
  assert.equal(st.data.has(REP_QUEUE_KEY), false);
  for (const bad of ["", "{", "{}", JSON.stringify({ item_ids: ["a"], next: 1 }), JSON.stringify({ item_ids: ["a", "b"], next: 0 }), JSON.stringify({ item_ids: ["a", "b"], next: 3 }), JSON.stringify({ item_ids: [1, 2], next: 1 })]) {
    assert.equal(parseQueue(bad), null, `rejects ${bad}`);
  }
});
check("storage that throws never breaks voice or queue", () => {
  assert.equal(readVoice(throwing), "michelle");
  storeVoice("nolan", throwing);
  assert.equal(readQueue(throwing), null);
  writeQueue({ item_ids: ["a", "b"], next: 1 }, throwing);
  clearQueue(throwing);
});
check("voice round-trip and bad values", () => {
  const st = memory();
  assert.equal(readVoice(st), "michelle");
  storeVoice("eleanor", st);
  assert.equal(st.data.get(REP_VOICE_KEY), "eleanor");
  assert.equal(readVoice(st), "eleanor");
  st.setItem(REP_VOICE_KEY, "robot");
  assert.equal(readVoice(st), "michelle");
});

// ---- cap ----
check("daily cap copy", () => {
  assert.equal(todayLine({ started: 3, cap: 12 }), "3 of 12 today");
  assert.equal(capPrompt(), "You've started 12 drills in the last 24 hours (up to about $4.20). Start another?");
});

// ---- build panel ----
check("buildSetRequest: needs a source; career history only counts without a resume", () => {
  assert.equal(buildSetRequest("", "", false), null);
  assert.deepEqual(buildSetRequest("a.md", "", false), { use_career_history: false, jd_id: "a.md" });
  assert.deepEqual(buildSetRequest("", "res-1", true), { use_career_history: false, resume_id: "res-1" });
  assert.deepEqual(buildSetRequest("", "", true), { use_career_history: true });
});
check("resumeForJd picks the resume written for the listing", () => {
  const rs = [{ id: "r1", jd_id: null }, { id: "r2", jd_id: "a.md" }];
  assert.equal(resumeForJd(rs, "a.md")?.id, "r2");
  assert.equal(resumeForJd(rs, "b.md"), null);
  assert.equal(resumeForJd(rs, ""), null);
});

// ---- Progress drills section (Gate 14: counts, never averages) ----
check("drillRows: n takes, better in k of m repeats, 30-day window, first competency", () => {
  const now = Date.parse("2026-11-27T12:00:00.000Z");
  const it = item("core-a", ["communication", "self_awareness"]);
  const v = view(it, [
    take("t1", { created_at: "2026-11-01T10:00:00.000Z" }),                                              // first take
    take("t2", { created_at: "2026-11-05T10:00:00.000Z", result: "compare", verdict: "improved" }),      // better
    take("t3", { created_at: "2026-11-10T10:00:00.000Z", result: "compare", verdict: "same" }),          // not better
    take("t4", { created_at: "2026-11-15T10:00:00.000Z", result: "compare", verdict: "partly" }),        // better (newest)
    take("t5", { created_at: "2026-09-01T10:00:00.000Z" }),                                              // outside the window
    take("t6", { created_at: "2026-11-20T10:00:00.000Z", result: null, status: "live" }),                // not reviewed: not a take yet
  ]);
  const rows = drillRows({ core: [v], sets: [] }, now);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "communication");
  assert.deepEqual([rows[0].takes, rows[0].repeats, rows[0].better], [4, 3, 2]);
  assert.equal(betterLine(rows[0]), "4 takes · better in 2 of 3 repeats");
  assert.equal(rows[0].last?.label, "Partly better");
  assert.equal(betterLine({ takes: 1, repeats: 0, better: 0 }), "1 take", "no repeats: takes only");
  assert.equal(betterLine({ takes: 2, repeats: 1, better: 1 }), "2 takes · better in 1 of 1 repeat");
  assert.deepEqual(drillRows({ core: [view(it)], sets: [] }, now), []);
});

console.log(`\n${n} checks passed`);
