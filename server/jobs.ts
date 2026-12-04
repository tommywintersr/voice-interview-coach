// Background job progress (docs/plans/live-progress.md §4, Gate review G10, G11, G13, G14, G19).
// Steps live in memory while a job runs and are flushed to job.json on start, on every state change and at
// the end. The live line is memory only. Every export swallows its own errors and is a no-op when no job is
// running for the id. Privacy: details are numbers and fixed strings chosen by callers; the live line uses
// allowlisted labels and counts only. Nothing here logs or stores model, prompt or transcript text.
import crypto from "node:crypto";
import type { DeliveryMetrics, JobKind, JobProgress, JobStep } from "./types.ts";
import type { LlmTick } from "./llm-stream.ts";
import { getSession, readJsonArtifact, writeArtifact } from "./store.ts";

export interface StepDef { key: string; label: string }
export type FieldLabels = Record<string, { label: string; count?: boolean }>;

const jobs = new Map<string, JobProgress>();   // running jobs only
const live = new Map<string, string>();        // memory only, never written

const now = () => new Date().toISOString();

function flush(id: string, job: JobProgress): void {
  try {
    // A deleted session folder must not be recreated with only job.json in it.
    if (!getSession(id)) return;
    writeArtifact(id, "job.json", { ...job, live: null });
  } catch { /* progress is decoration */ }
}

function activeStep(job: JobProgress): JobStep | undefined {
  return job.steps.find((s) => s.state === "active");
}

export function startJob(id: string, kind: JobKind, steps: StepDef[]): void {
  try {
    const job: JobProgress = {
      run_id: crypto.randomBytes(6).toString("hex"),
      kind,
      state: "running",
      started_at: now(),
      ended_at: null,
      steps: steps.map((s) => ({ key: s.key, label: s.label, state: "pending", started_at: null, ended_at: null, detail: null })),
      live: null,
    };
    jobs.set(id, job);
    live.delete(id);
    flush(id, job);
  } catch { /* ignore */ }
}

/** Generic milestone call. `state: "active"` ends any other active step as done. An unknown key with a label inserts a step after the active one (else at the end). */
export function reportStep(id: string, key: string, patch: {
  state?: "active" | "done" | "error";
  detail?: string | null;
  label?: string;
}): void {
  try {
    const job = jobs.get(id);
    if (!job) return;
    let step = job.steps.find((s) => s.key === key);
    if (!step) {
      if (!patch.label) return;
      step = { key, label: patch.label, state: "pending", started_at: null, ended_at: null, detail: null };
      const act = activeStep(job);
      const at = act ? job.steps.indexOf(act) + 1 : job.steps.length;
      job.steps.splice(at, 0, step);
    }
    const t = now();
    let changed = false;
    if (patch.state === "active") {
      for (const s of job.steps) {
        if (s !== step && s.state === "active") {
          s.state = "done";
          s.ended_at = t;
        }
      }
      if (step.state !== "active") {
        step.state = "active";
        step.started_at = t;
        step.ended_at = null;
        changed = true;
      }
    } else if (patch.state === "done" || patch.state === "error") {
      if (step.state !== patch.state) {
        step.state = patch.state;
        if (!step.started_at) step.started_at = t;
        step.ended_at = t;
        changed = true;
      }
    }
    if ("detail" in patch) step.detail = patch.detail ?? null;
    if (changed) {
      live.delete(id);
      flush(id, job);
    }
  } catch { /* ignore */ }
}

/** "1 min 4 s" / "42 s". */
export function fmtDuration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec} s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s ? `${m} min ${s} s` : `${m} min`;
}

function liveLine(t: LlmTick & { attempt: number }, labels: FieldLabels): string {
  let line: string;
  switch (t.phase) {
    case "starting":
      line = "Starting Claude…";
      break;
    case "thinking":
      line = "Thinking it through…";
      break;
    case "finishing":
      line = "Finishing up…";
      break;
    default: {
      // G19(c): the raw key never leaves this function; unknown keys read "Writing".
      const known = t.field !== null && Object.prototype.hasOwnProperty.call(labels, t.field) ? labels[t.field] : null;
      line = known?.label ?? "Writing";
      if (known?.count && t.items > 0) line += ` (${t.items} so far)`;
      line += ` · ${t.chars.toLocaleString("en-US")} characters`;
    }
  }
  return t.attempt === 2 ? `Second try: ${line}` : line;
}

/** A complete() onProgress callback that turns ticks into the job's live line. */
export function llmProgress(id: string, labels: FieldLabels): (t: LlmTick & { attempt: number }) => void {
  return (t) => {
    try {
      if (!jobs.has(id)) return;
      live.set(id, liveLine(t, labels));
    } catch { /* ignore */ }
  };
}

/** ok: active → done. !ok: active → error, or the first pending step when none is active (G14). Clears live, flushes, forgets the job. */
export function endJob(id: string, ok: boolean): void {
  try {
    const job = jobs.get(id);
    if (!job) return;
    const t = now();
    const act = activeStep(job);
    if (act) {
      act.state = ok ? "done" : "error";
      act.ended_at = t;
    } else if (!ok) {
      const first = job.steps.find((s) => s.state === "pending");
      if (first) {
        first.state = "error";
        first.started_at = t;
        first.ended_at = t;
      }
    }
    job.state = ok ? "done" : "error";
    job.ended_at = t;
    job.live = null;
    flush(id, job);
    jobs.delete(id);
    live.delete(id);
    const ms = Date.parse(t) - Date.parse(job.started_at);
    const steps = job.steps
      .filter((s) => s.started_at && s.ended_at)
      .map((s) => `${s.key}:${Date.parse(s.ended_at!) - Date.parse(s.started_at!)}`)
      .join(",");
    console.log(`[job] session=${id} kind=${job.kind} state=${job.state} ms=${ms} steps=${steps}`);
  } catch { /* ignore */ }
}

/** The running job (live line merged in), else job.json, else null. Returns a copy. */
export function getJob(id: string): JobProgress | null {
  try {
    const mem = jobs.get(id);
    if (mem) return { ...mem, steps: mem.steps.map((s) => ({ ...s })), live: live.get(id) ?? null };
    const saved = readJsonArtifact<JobProgress>(id, "job.json");
    if (!saved || typeof saved !== "object" || !Array.isArray(saved.steps)) return null;
    return { ...saved, live: null };
  } catch {
    return null;
  }
}

/** Boot: a job.json still marked running was cut off by a restart. */
export function recoverJob(id: string): void {
  try {
    if (jobs.has(id)) return;
    const saved = readJsonArtifact<JobProgress>(id, "job.json");
    if (!saved || saved.state !== "running" || !Array.isArray(saved.steps)) return;
    const t = now();
    const step = saved.steps.find((s) => s.state === "active") ?? saved.steps.find((s) => s.state === "pending");
    if (step) {
      step.state = "error";
      if (!step.started_at) step.started_at = t;
      step.ended_at = t;
      step.detail = "Interrupted by a server restart";
    }
    saved.state = "error";
    saved.ended_at = t;
    saved.live = null;
    flush(id, saved);
  } catch { /* ignore */ }
}

// ---------- Detail strings (§5): numbers and fixed words only (G19 a) ----------

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** "From Phonic · 23 turns" style count. */
export function turnsDetail(prefix: string, n: number): string {
  return `${prefix} · ${plural(n, "turn")}`;
}

/** "14 answers · 145 words a minute · 6 um/uh"; pieces with no value are left out. */
export function deliveryDetail(d: DeliveryMetrics): string {
  const parts = [plural(d.answers.length, "answer")];
  const wpm = d.speech?.wpm_median;
  if (typeof wpm === "number" && Number.isFinite(wpm)) parts.push(`${Math.round(wpm)} words a minute`);
  const f = d.speech?.fillers;
  // Uploaded recordings: the transcriber drops um/uh, so no count is shown (real-interview-lessons.md G17).
  if (f && !d.speech?.fillers_unreliable) parts.push(`${Object.values(f).reduce((n, v) => n + (Number.isFinite(v) ? v : 0), 0)} um/uh`);
  return parts.join(" · ");
}

/** "All 18 quotes match" / "18 quotes checked, 2 dropped" (+ " · 1 of 3 round comparisons dropped"). */
export function quoteCheckDetail(checked: number, removed: number, rounds?: { removed: number; total: number } | null): string {
  let s = checked === 0 ? "No quotes to check" : removed === 0 ? `All ${plural(checked, "quote")} match` : `${plural(checked, "quote")} checked, ${removed} dropped`;
  if (rounds && rounds.removed > 0) s += ` · ${rounds.removed} of ${rounds.total} round comparisons dropped`;
  return s;
}

// ---------- Field labels for the feedback schema (§4.2) ----------
// Kept here, not in feedback.ts, so the feedback.ts change stays inside runFeedback (Gate build order step 3).
export const FEEDBACK_FIELD_LABELS: FieldLabels = {
  enough_signal: { label: "Forming an overall read" },
  overall: { label: "Forming an overall read" },
  went_well: { label: "Noting what went well", count: true },
  gaps: { label: "Checking against the role's requirements", count: true },
  improvements: { label: "Writing improvements", count: true },
  accuracy: { label: "Checking claims against your career history", count: true },
  asked_questions: { label: "Noting whether you asked questions" },
  next_practice: { label: "Suggesting what to practise next" },
  consistency: { label: "Comparing with your earlier round", count: true },
  level_read: { label: "Reading your answers against the level bar" },
  screen_report: { label: "Writing the hiring team's view" },
  answer_tags: { label: "Tagging answers by skill", count: true },
};

// ---------- Field labels for the real-interview debrief notes (competitor-features.md feature 8a) ----------
export const DEBRIEF_FIELD_LABELS: FieldLabels = {
  gut_read: { label: "Noting your gut read" },
  questions: { label: "Listing the questions they asked", count: true },
  process_facts: { label: "Noting what they told you", count: true },
  follow_up_points: { label: "Picking points for your follow-up note", count: true },
  next_round: { label: "Suggesting what to practise next" },
};
