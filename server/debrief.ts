// Real-interview debrief (docs/plans/competitor-features.md feature 8a, Gate G14, G16, G18, G19).
// A debrief is a session with `debrief: DebriefSpec` and a one-question plan built here in code (no planner run).
// It records nothing from the real interview: the only audio is the debrief call itself, made afterwards.
// The pure helpers are exported for scripts/check-debrief.ts; IO wrappers sit on top.
// Logging: ids, counts and ms only. Never the company, role, interviewer title or any recap text.
import {
  Debrief as DebriefSchema, DebriefSpec as DebriefSpecSchema, Plan as PlanSchema, SetupInput,
} from "./types.ts";
import type { DebriefCreate, DebriefSpec, DebriefView, JdListItem, Plan, RoundType, Session } from "./types.ts";
import { createSession, getSession, HttpError, readJsonArtifact, readTextArtifact, updateSession, writeArtifact } from "./store.ts";
import { getJd } from "./sources.ts";
import { resolveJob, summarizePlan } from "./planner.ts";
import { DEBRIEF_FIRST_QUESTION, debriefRoundLabel } from "./prompt.ts";

export const DEBRIEF_INTERVIEWER = { name: "Debrief", title: "Debrief partner" } as const;
export const DEBRIEF_LENGTH_MIN = 10;   // 10 * 60 + 300 = 900 s, the 15-minute cap; a valid token TTL
/** SetupInput needs a job or a topic; a company-only debrief gets this topic (it never reaches Phonic). */
export const DEBRIEF_TOPIC = "Real interview debrief";

const squash = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

/** The practice round the session is filed under: the real round, or hiring manager for "other" (G14). */
export function debriefRound(real: DebriefCreate["real_round"]): RoundType {
  return real === "other" ? "hiring_manager" : real;
}

/** A normal SetupInput for the debrief session (G14). The interviewer title is never part of it. Pure. */
export function debriefInput(body: DebriefCreate, jd: JdListItem | null): SetupInput {
  const company = squash(body.company) || squash(jd?.company) || "";
  const role = squash(body.role) || squash(jd?.role) || "";
  const hasJob = !!body.jd_id || (!!company && !!role);
  return SetupInput.parse({
    ...(body.jd_id ? { jd_id: body.jd_id } : {}),
    ...(company ? { company } : {}),
    ...(role ? { role } : {}),
    ...(hasJob ? {} : { topic: DEBRIEF_TOPIC }),
    round: debriefRound(body.real_round),
    difficulty: "realistic",
    length_min: DEBRIEF_LENGTH_MIN,
    voice_id: body.voice_id,
    share_background_summary: false,
    check_against_career_history: body.check_against_career_history,
  });
}

/** "Debrief · <company> · <role> · <round label>" (empty parts left out). Pure. */
export function debriefTitle(input: SetupInput, real: DebriefCreate["real_round"]): string {
  const job = resolveJob(input);
  return ["Debrief", job.company, job.role, debriefRoundLabel(real)].filter(Boolean).join(" · ").slice(0, 200);
}

export function debriefSpecFrom(body: DebriefCreate, now: string): DebriefSpec {
  return DebriefSpecSchema.parse({
    real_round: body.real_round,
    real_date: body.real_date,
    interviewer_title: squash(body.interviewer_title) || null,
    consent_at: now,
  });
}

/** The code-built stub plan (G14): fixed persona, empty brief and snapshot, one core question, the company as keyword. */
export function buildDebriefPlan(input: SetupInput): Plan {
  const job = resolveJob(input);
  return PlanSchema.parse({
    interviewer: { ...DEBRIEF_INTERVIEWER },
    role_brief: "",
    candidate_snapshot: "",
    questions: [{
      id: "q1", priority: "core", text: DEBRIEF_FIRST_QUESTION,
      intent: "Recall: the questions they were asked and how they answered.",
      jd_requirement: null, follow_ups: ["Any follow-ups?"], alternate: null,
    }],
    case_facts: null,
    boosted_keywords: job.company ? [job.company] : [],
    basis: job.basis,
  });
}

/** POST /api/debriefs. Refuses without consent (G16). Synchronous from the checks to the last write. */
export function createDebrief(body: DebriefCreate): { id: string } {
  if ((body as { consent?: unknown }).consent !== true) {
    throw new HttpError(400, "consent_required", "Confirm that your recap goes to Phonic and Claude before you start.");
  }
  const jd = body.jd_id ? getJd(body.jd_id).item : null;
  const input = debriefInput(body, jd);
  const spec = debriefSpecFrom(body, new Date().toISOString());
  const plan = buildDebriefPlan(input);
  const s = createSession(input, debriefTitle(input, body.real_round));
  writeArtifact(s.id, "plan.json", plan);
  updateSession(s.id, { debrief: spec, status: "ready", plan_summary: summarizePlan(plan) });
  console.log(`[debrief] created=${s.id} real_round=${spec.real_round} jd=${input.jd_id ? 1 : 0} career=${input.check_against_career_history ? 1 : 0}`);
  return { id: s.id };
}

/** GET /api/sessions/:id/debrief. 409 not_debrief for any other session. */
export function debriefView(id: string): DebriefView {
  const s: Session | null = getSession(id);
  if (!s) throw new HttpError(404, "not_found", "Session not found.");
  if (!s.debrief) throw new HttpError(409, "not_debrief", "This session is not a debrief.");
  const spec = DebriefSpecSchema.parse(s.debrief);
  const d = DebriefSchema.safeParse(readJsonArtifact<unknown>(s.id, "debrief.json"));
  return { spec, debrief: d.success ? d.data : null, markdown: d.success ? readTextArtifact(s.id, "debrief.md") : null };
}
