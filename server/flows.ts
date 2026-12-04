// Background jobs: planning and finish (transcript -> feedback). One LLM job at a time.
import * as feedbackMod from "./feedback.ts";
import { planSteps, runPlanner, summarizePlan } from "./planner.ts";
import * as phonic from "./phonic.ts";
import { startCapture } from "./audio.ts";
import { finishDrill } from "./drill-compare.ts";
import { DEBRIEF_STEPS, finishDebrief } from "./debrief-notes.ts";
import { finishRep } from "./rep-review.ts";
import { launchReal } from "./real-flow.ts";
import { notePhonicCleanupHeld, schedulePhonicCleanup } from "./phonic-cleanup.ts";
import { deliveryDetail, endJob, recoverJob, reportStep, startJob, turnsDetail, type StepDef } from "./jobs.ts";
import {
  getSession, listSessions, readJsonArtifact, updateSession, writeArtifact,
} from "./store.ts";
import type { ClientTranscriptPayload, DeliveryMetrics, ErrorStage, FeedbackMeta, Plan, Session, Turn } from "./types.ts";

let llmQueue: Promise<unknown> = Promise.resolve();
let queueDepth = 0;   // queued + running jobs (G15)
function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  queueDepth++;
  const run = llmQueue.then(fn, fn);
  llmQueue = run.catch(() => undefined);
  const done = () => { queueDepth--; };
  run.then(done, done);
  return run;
}
export { enqueue as enqueueLlm };
/** True when a job is queued or running ahead of the next enqueue. */
function queueBusy(): boolean {
  return queueDepth > 0;
}
const QUEUE_WAIT = "Waiting for another session's job to finish";

const FINISH_STEPS: StepDef[] = [
  { key: "transcript", label: "Getting the transcript" },
  { key: "delivery", label: "Measuring delivery" },
  { key: "analyze", label: "Analyzing your answers" },
  { key: "verify", label: "Checking quotes against the transcript" },
  { key: "compile", label: "Writing up your notes" },
];
const DRILL_STEPS: StepDef[] = [
  { key: "transcript", label: "Getting the transcript" },
  { key: "delivery", label: "Measuring delivery" },
  { key: "compare", label: "Comparing the two answers" },
  { key: "save", label: "Saving the comparison" },
];
const REP_STEPS: StepDef[] = [ { key: "transcript", label: "Getting the transcript" }, { key: "delivery", label: "Measuring delivery" }, { key: "review", label: "Reviewing your answer" }, { key: "save", label: "Saving the review" } ];

const running = new Set<string>();
// Extras from Phonic that are not persisted in transcript.json; lost on restart (then null).
const phonicExtras = new Map<string, { durationMs: number | null; interruptionsCount: number | null }>();

function msg(e: unknown): string {
  if (e instanceof phonic.PhonicApiError) return e.userMessage;
  return e instanceof Error && e.message ? e.message : "Unexpected error.";
}

function fail(id: string, stage: ErrorStage, message: string): void {
  endJob(id, false);
  try {
    updateSession(id, { status: "error", error: { stage, message } });
  } catch { /* session deleted */ }
}

// ---------- planning ----------
export function startPlanning(id: string): void {
  const key = `${id}:plan`;
  if (running.has(key)) return;
  const s = getSession(id);
  if (!s) return;
  const session = updateSession(id, { status: "planning", error: null });
  running.add(key);
  const steps = planSteps(session.input);
  startJob(id, "plan", steps);
  if (queueBusy()) reportStep(id, steps[0].key, { state: "active", detail: QUEUE_WAIT });
  void (async () => {
    try {
      const plan: Plan = await enqueue(() => {
        reportStep(id, steps[0].key, { detail: null });
        return runPlanner(session);
      });
      writeArtifact(id, "plan.json", plan);
      updateSession(id, { plan_summary: summarizePlan(plan), status: "ready", error: null });
    } catch (e) {
      fail(id, "plan", msg(e));
    } finally {
      endJob(id, true);
      running.delete(key);
    }
  })();
}

// ---------- finish ----------
function usableTurns(turns: unknown): turns is Turn[] {
  return Array.isArray(turns) && turns.some((t) => t && t.role === "user" && typeof t.text === "string" && t.text.trim());
}

function loadTurns(id: string, source: Session["transcript_source"]): Turn[] | null {
  if (source === "phonic") {
    const t = readJsonArtifact<Turn[]>(id, "transcript.json");
    if (usableTurns(t)) return t;
  }
  if (source === "client") {
    const c = readJsonArtifact<ClientTranscriptPayload>(id, "transcript.client.json");
    if (c && usableTurns(c.turns)) return c.turns;
  }
  return null;
}

async function obtainTranscript(id: string): Promise<Turn[] | null> {
  reportStep(id, "transcript", { state: "active" });
  let s = getSession(id)!;
  const existing = loadTurns(id, s.transcript_source);
  if (existing) {
    reportStep(id, "transcript", { state: "done", detail: turnsDetail("Already saved", existing.length) });
    return existing;
  }

  if (!s.conversation_id) {
    reportStep(id, "transcript", { detail: "Looking up the call" });
    try {
      const found = await phonic.findConversationIdByExternalId(s.id);
      if (found) s = updateSession(id, { conversation_id: found });
    } catch { /* fall through to client transcript */ }
  }
  if (s.conversation_id) {
    try {
      const res = await phonic.waitForTranscript(s.conversation_id, {
        timeoutMs: 60_000,
        onAttempt: (n) => reportStep(id, "transcript", { detail: `Waiting for Phonic (try ${n})` }),
      });
      if (res && usableTurns(res.turns)) {
        writeArtifact(id, "transcript.json", res.turns);
        phonicExtras.set(id, { durationMs: res.durationMs, interruptionsCount: res.interruptionsCount });
        updateSession(id, { transcript_source: "phonic" });
        reportStep(id, "transcript", { state: "done", detail: turnsDetail("From Phonic", res.turns.length) });
        return res.turns;
      }
    } catch { /* fall back to client transcript */ }
  }
  const c = readJsonArtifact<ClientTranscriptPayload>(id, "transcript.client.json");
  if (c && usableTurns(c.turns)) {
    updateSession(id, { transcript_source: "client" });
    reportStep(id, "transcript", { state: "done", detail: turnsDetail("Using your browser's copy", c.turns.length) });
    return c.turns;
  }
  return null;
}

function callMinutes(s: Session, durationMs: number | null): number | null {
  if (durationMs && durationMs > 0) return Math.round((durationMs / 60000) * 10) / 10;
  if (s.started_at && s.ended_at) {
    const ms = Date.parse(s.ended_at) - Date.parse(s.started_at);
    if (ms > 0) return Math.round((ms / 60000) * 10) / 10;
  }
  return null;
}

async function finishJob(id: string): Promise<void> {
  const turns = await obtainTranscript(id);
  if (!turns) {
    fail(id, "transcript", "No usable transcript was found. Try again in a minute.");
    if (getSession(id)?.input.phonic_auto_delete) notePhonicCleanupHeld(id, "no_transcript");
    return;
  }
  startCapture(id);
  if (getSession(id)?.input.phonic_auto_delete) schedulePhonicCleanup(id, "auto");
  const session = getSession(id)!;
  const plan = readJsonArtifact<Plan>(id, "plan.json");
  if (!plan) {
    fail(id, "feedback", "The saved plan is missing, so notes cannot be written.");
    return;
  }
  const client = readJsonArtifact<ClientTranscriptPayload>(id, "transcript.client.json");
  const extras = phonicExtras.get(id);
  // Phonic extras are in memory only; after a restart, reuse what the last run saved in delivery.json.
  const saved = extras ? null : readJsonArtifact<DeliveryMetrics>(id, "delivery.json");
  try {
    reportStep(id, "delivery", { state: "active" });
    const delivery = feedbackMod.computeDelivery(turns, plan, {
      candidate_interruptions: session.mode === "web" && client && typeof client.interrupted_count === "number" ? client.interrupted_count : null,
      interruptions_both_directions: extras ? extras.interruptionsCount ?? null : saved ? saved.interruptions_both_directions ?? null : null,
      call_minutes: extras ? callMinutes(session, extras.durationMs ?? null) : saved ? saved.call_minutes ?? callMinutes(session, null) : callMinutes(session, null),
    });
    // Saved before the LLM call so it survives an LLM failure.
    writeArtifact(id, "delivery.json", delivery);
    reportStep(id, "delivery", { state: "done", detail: deliveryDetail(delivery) });
    if (session.drill) { reportStep(id, "compare", { state: "active" }); await finishDrill(session, turns, delivery, enqueue); reportStep(id, "save", { state: "active", detail: "Saved" }); return; }
    if (session.rep) { reportStep(id, "review", { state: "active", detail: queueBusy() ? QUEUE_WAIT : null }); await finishRep(session, turns, delivery, enqueue); reportStep(id, "save", { state: "active", detail: "Saved" }); return; }
    if (session.debrief) { reportStep(id, "write", { state: "active", detail: queueBusy() ? QUEUE_WAIT : null }); await finishDebrief(session, turns, enqueue); return; }
    reportStep(id, "analyze", { state: "active", detail: queueBusy() ? QUEUE_WAIT : null });
    const { feedback, markdown, removed, career_checked, chain_checked } = await enqueue(() => {
      reportStep(id, "analyze", { detail: null });
      return feedbackMod.runFeedback(session, plan, turns, delivery);
    });
    reportStep(id, "compile", { state: "active" });
    writeArtifact(id, "feedback.json", feedback);
    writeArtifact(id, "feedback.md", markdown);
    const meta: FeedbackMeta = { removed_count: removed, generated_at: new Date().toISOString(), career_checked, chain_checked };
    writeArtifact(id, "feedback.meta.json", meta);
    updateSession(id, { outcome: feedback.overall.outcome, status: "done", error: null });
    reportStep(id, "compile", { detail: "Saved" });
  } catch (e) {
    fail(id, "feedback", msg(e));
  }
}

function launchFinish(id: string): void {
  if (getSession(id)?.real) return launchReal(id, enqueue);   // real interviews never enter finishJob (Gate G4)
  const key = `${id}:finish`;
  if (running.has(key)) return;
  running.add(key);
  const s0 = getSession(id);
  const drill = !!s0?.drill;
  const debrief = !!s0?.debrief;
  const rep = !!s0?.rep;
  startJob(id, drill ? "drill_compare" : debrief ? "debrief" : rep ? "rep_review" : "finish", drill ? DRILL_STEPS : debrief ? DEBRIEF_STEPS : rep ? REP_STEPS : FINISH_STEPS);
  void finishJob(id)
    .catch((e) => fail(id, "feedback", msg(e)))
    .finally(() => {
      endJob(id, true);
      running.delete(key);
    });
}

export function startFinish(id: string): void {
  const s = getSession(id);
  if (!s) return;
  if (s.status === "analyzing" || s.status === "done") return;
  const retryable = s.status === "live" || s.status === "wrapping_up" || (s.status === "error" && s.error?.stage === "transcript");
  if (!retryable) return;
  updateSession(id, { status: "analyzing", error: null, ended_at: s.ended_at ?? new Date().toISOString() });
  launchFinish(id);
}

export function retryFeedback(id: string): void {
  const s = getSession(id);
  if (!s || running.has(`${id}:finish`)) return;
  if (s.status === "error" && s.error?.stage === "transcript") return startFinish(id);
  if (s.status !== "error" && s.status !== "done") return;
  updateSession(id, { status: "analyzing", error: null, ended_at: s.ended_at ?? new Date().toISOString() });
  launchFinish(id);
}

export function recoverOnBoot(): void {
  for (const item of listSessions()) {
    recoverJob(item.id);
    const s = getSession(item.id);
    if (!s) continue;
    if (s.status === "planning") fail(s.id, "plan", "Planning was interrupted by a server restart. Try again.");
    else if (s.status === "analyzing") {
      fail(s.id, s.transcript_source ? "feedback" : "transcript", "Processing was interrupted by a server restart. Try again.");
    }
  }
}
