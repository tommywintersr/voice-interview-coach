// Run: pnpm exec tsx web/src/views/debrief/check-debrief-ui.ts
import assert from "node:assert/strict";
import { buildCreate, canRetake, canSubmit, isDebriefTarget, offersRetake, followUpText, formProblems, isIsoDate, nextRoundHref, todayIso, TITLE_MAX } from "./form.ts";
import type { DebriefFormState } from "./form.ts";

const ok: DebriefFormState = {
  jdId: "", company: "Acme Analytics", role: "Senior PM", round: "hiring_manager", date: "2026-11-24",
  title: "VP Product", voice: "nolan", careerCheck: true, consent: true,
};
assert.ok(canSubmit(ok));
assert.ok(!canSubmit({ ...ok, consent: false }), "no consent, no submit");
assert.equal(buildCreate({ ...ok, consent: false }), null);
assert.equal(buildCreate(ok)?.consent, true);
assert.ok(!canSubmit({ ...ok, company: "  " }), "needs a listing or company");
assert.ok(canSubmit({ ...ok, company: "", jdId: "a.md" }));
assert.ok(canSubmit({ ...ok, title: "x".repeat(TITLE_MAX) }));
assert.ok(!canSubmit({ ...ok, title: "x".repeat(TITLE_MAX + 1) }), "title max 80");
assert.ok(!canSubmit({ ...ok, date: "24/11/2026" }));
assert.ok(!canSubmit({ ...ok, date: "2026-02-31" }));
assert.ok(isIsoDate("2026-02-28") && !isIsoDate(""));
assert.match(todayIso(new Date(2026, 0, 5)), /^2026-01-05$/);
const b = buildCreate({ ...ok, jdId: "a.md", title: "" })!;
assert.equal(b.jd_id, "a.md");
assert.equal(b.company, undefined);
assert.equal(b.interviewer_title, undefined);
assert.equal(buildCreate(ok)?.interviewer_title, "VP Product");
assert.equal(formProblems({ ...ok, consent: false }).length, 1);
assert.equal(followUpText(["a", "b"]), "- a\n- b");
assert.equal(nextRoundHref({ company: "A B", role: "PM", round: "technical" }), "#/new?company=A+B&role=PM&round=technical");
assert.equal(nextRoundHref({}), "#/new");
assert.ok(canRetake({ private: false }) && !canRetake({ private: true }), "private questions are never re-taken");
assert.ok(offersRetake([{ private: true }, { private: false }]) && !offersRetake([{ private: true }]) && !offersRetake([]));
assert.ok(isDebriefTarget("d:2") && !isDebriefTarget("q:q3") && !isDebriefTarget("t:21"));
console.log("check-debrief-ui: ok");
