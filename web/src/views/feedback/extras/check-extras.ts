// Run: pnpm exec tsx web/src/views/feedback/extras/check-extras.ts
import assert from "node:assert/strict";
import type { LevelRead } from "../../../../../server/types.ts";
import { qualView, readsAs, topicLabel, topicRatingView, verdictView } from "./model.ts";

const L = (x: string) => ({ pm: "PM", senior: "Senior PM", staff: "Staff PM" } as Record<string, string>)[x] ?? x;
const base: LevelRead = { target: "staff", verdict: "below", confidence: "low", supports: "senior", evidence: [], to_reach_bar: [] };
assert.deepEqual(verdictView(base, L), { tone: "warning", text: "Below the Staff PM bar", confidence: "low confidence" });
assert.equal(readsAs(base, L), "Reads as Senior PM");
assert.equal(readsAs({ ...base, verdict: "at", supports: "senior" }, L), null);
assert.equal(readsAs({ ...base, supports: null }, L), null);
assert.equal(verdictView({ ...base, verdict: "at", confidence: "high" }, L).tone, "success");
assert.equal(verdictView({ ...base, verdict: "above" }, L).tone, "success");
assert.equal(verdictView({ ...base, verdict: "unclear" }, L).tone, "neutral");
assert.deepEqual(topicRatingView("meets"), { tone: "success", text: "Meets" });
assert.equal(topicRatingView("partial").tone, "warning");
assert.equal(topicRatingView("not_shown").text, "Not shown");
assert.equal(qualView("yes").text, "Confirmed");
assert.equal(qualView("no").tone, "warning");
assert.equal(qualView("unclear").tone, "neutral");
assert.equal(topicLabel([{ id: "q1", label: "Pricing" }], "q1"), "Pricing");
assert.equal(topicLabel([{ id: "q1", label: "Pricing" }], "q9"), "q9");
assert.equal(topicLabel(null, "q1"), "q1");
console.log("check-extras: ok");
