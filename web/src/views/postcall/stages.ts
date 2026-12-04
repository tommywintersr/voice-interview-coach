// Pure step selection for the post-call views (Gate 18-21). No React, no DOM.
// Honest progress: without a matching job there is ONE active row with today's sentence, never invented "done" rows.
import type { JobProgress, JobStep, Session, SessionDetail } from "../../../../server/types.ts";

export type ProcessingPhase = "planning" | "wrapping_up" | "analyzing";

export const FALLBACK_LABEL: Record<ProcessingPhase, string> = {
  planning: "Reading the listing and planning your questions",
  wrapping_up: "Fetching the transcript from Phonic",
  analyzing: "Writing your notes",
};

const FALLBACK_KEY: Record<ProcessingPhase, string> = {
  planning: "plan",
  wrapping_up: "transcript",
  analyzing: "feedback",
};

/** A running job is used when its kind fits the phase: plan jobs for planning, everything else after the call. */
function matchesPhase(job: JobProgress, phase: ProcessingPhase): boolean {
  return job.state === "running" && (phase === "planning" ? job.kind === "plan" : job.kind !== "plan");
}

export function processingSteps(
  session: Session,
  job: JobProgress | null | undefined,
  phase: ProcessingPhase,
): { steps: JobStep[]; live: string | null; startedAt: string } {
  if (job && matchesPhase(job, phase)) {
    return { steps: job.steps, live: job.live ?? null, startedAt: job.started_at };
  }
  return {
    steps: [{
      key: FALLBACK_KEY[phase],
      label: FALLBACK_LABEL[phase],
      state: "active",
      started_at: session.updated_at,
      ended_at: null,
      detail: null,
    }],
    live: null,
    startedAt: session.updated_at,
  };
}

/** The failed job's steps, only when the job is an error and its kind belongs to the session's error stage. */
export function errorSteps(detail: SessionDetail): JobStep[] | null {
  const job = detail.job;
  const stage = detail.session.error?.stage;
  if (!job || job.state !== "error" || !stage) return null;
  const fits =
    (job.kind === "plan" && stage === "plan") ||
    ((job.kind === "finish" || job.kind === "drill_compare") && (stage === "transcript" || stage === "feedback"));
  return fits ? job.steps : null;
}
