// Offline checks for processingSteps / errorSteps. Run: pnpm exec tsx web/src/views/postcall/check-stages.ts
// Not imported by the app, so it never reaches the bundle.
import assert from "node:assert/strict";
import type { JobProgress, JobStep, Session, SessionDetail } from "../../../../server/types.ts";
import { errorSteps, processingSteps } from "./stages.ts";

let n = 0;
const check = (name: string, fn: () => void) => { fn(); n++; console.log(`ok  ${name}`); };

const session = (over: Partial<Session> = {}): Session => ({
  id: "20261126-040000-abcd", created_at: "2026-11-26T04:00:00.000Z", updated_at: "2026-11-26T04:05:00.000Z",
  input: { round: "recruiter", difficulty: "realistic", length_min: 20, voice_id: "nolan", share_background_summary: false, check_against_career_history: false, topic: "x" },
  title: "Example · Role", status: "analyzing", error: null, mode: "web", conversation_id: null,
  started_at: null, ended_at: null, plan_summary: null, outcome: null, transcript_source: null, phonic_deleted: false,
  ...over,
});
const step = (key: string, state: JobStep["state"]): JobStep => ({
  key, label: `Label ${key}`, state,
  started_at: state === "pending" ? null : "2026-11-26T04:06:00.000Z",
  ended_at: state === "done" || state === "error" ? "2026-11-26T04:06:10.000Z" : null,
});
const job = (kind: JobProgress["kind"], state: JobProgress["state"], steps: JobStep[], live: string | null = null): JobProgress => ({
  run_id: "r1", kind, state, started_at: "2026-11-26T04:06:00.000Z", ended_at: state === "running" ? null : "2026-11-26T04:07:00.000Z", steps, live,
});
const detail = (s: Session, j: JobProgress | null): SessionDetail => ({
  session: s, feedback_markdown: null, transcript: null, feedback: null, delivery: null, feedback_meta: null,
  questions: null, basis: null, job: j,
});

check("no job: one honest active row per phase, started at updated_at", () => {
  const s = session();
  for (const phase of ["planning", "wrapping_up", "analyzing"] as const) {
    const r = processingSteps(s, null, phase);
    assert.equal(r.steps.length, 1);
    assert.equal(r.steps[0].state, "active");
    assert.equal(r.steps[0].started_at, s.updated_at);
    assert.equal(r.startedAt, s.updated_at);
    assert.equal(r.live, null);
  }
  assert.equal(processingSteps(s, undefined, "planning").steps[0].label, "Reading the listing and planning your questions");
  assert.equal(processingSteps(s, null, "wrapping_up").steps[0].label, "Fetching the transcript from Phonic");
  assert.equal(processingSteps(s, null, "analyzing").steps[0].label, "Writing your notes");
});

check("running plan job during planning is used", () => {
  const j = job("plan", "running", [step("read", "done"), step("plan", "active")], "Writing questions");
  const r = processingSteps(session({ status: "planning" }), j, "planning");
  assert.deepEqual(r.steps, j.steps);
  assert.equal(r.live, "Writing questions");
  assert.equal(r.startedAt, j.started_at);
});

check("running finish job during analyzing is used", () => {
  const j = job("finish", "running", [step("transcript", "done"), step("analyze", "active")], "Thinking it through");
  const r = processingSteps(session(), j, "analyzing");
  assert.deepEqual(r.steps, j.steps);
  assert.equal(r.live, "Thinking it through");
  assert.equal(r.startedAt, j.started_at);
});

check("stale plan job during analyzing is ignored (and the reverse)", () => {
  const stale = job("plan", "running", [step("plan", "active")]);
  const r = processingSteps(session(), stale, "analyzing");
  assert.equal(r.steps.length, 1);
  assert.equal(r.steps[0].label, "Writing your notes");
  const fin = job("finish", "running", [step("transcript", "active")]);
  assert.equal(processingSteps(session({ status: "planning" }), fin, "planning").steps[0].label, "Reading the listing and planning your questions");
  const done = job("finish", "done", [step("transcript", "done")]);
  assert.equal(processingSteps(session(), done, "analyzing").steps[0].label, "Writing your notes");
});

check("error job matching the stage returns its steps", () => {
  const steps = [step("transcript", "done"), step("analyze", "error")];
  const s = session({ status: "error", error: { stage: "feedback", message: "boom" } });
  assert.deepEqual(errorSteps(detail(s, job("finish", "error", steps))), steps);
  const p = [step("plan", "error")];
  const sp = session({ status: "error", error: { stage: "plan", message: "boom" } });
  assert.deepEqual(errorSteps(detail(sp, job("plan", "error", p))), p);
  const st = session({ status: "error", error: { stage: "transcript", message: "boom" } });
  assert.deepEqual(errorSteps(detail(st, job("drill_compare", "error", steps))), steps);
});

check("error job under an unrelated stage, or no error job, is null", () => {
  const steps = [step("plan", "error")];
  const sf = session({ status: "error", error: { stage: "feedback", message: "boom" } });
  assert.equal(errorSteps(detail(sf, job("plan", "error", steps))), null);
  const sp = session({ status: "error", error: { stage: "plan", message: "boom" } });
  assert.equal(errorSteps(detail(sp, job("finish", "error", steps))), null);
  const sc = session({ status: "error", error: { stage: "call", message: "boom" } });
  assert.equal(errorSteps(detail(sc, job("finish", "error", steps))), null);
  assert.equal(errorSteps(detail(sf, null)), null);
  assert.equal(errorSteps(detail(sf, job("finish", "running", steps))), null);
});

console.log(`${n} checks passed`);
