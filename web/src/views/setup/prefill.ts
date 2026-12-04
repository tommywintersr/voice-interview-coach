// Quick start (ui-overhaul.md §7.6 item L): `#/new?from=<sessionId>` pre-fills the wizard from that session's
// SetupInput and opens it at Review. formFromInput is the inverse of summaries.buildInput (round trip asserted in
// check-setup.ts). A missing or unknown id, or a drill, rep or debrief session, opens step 1. Pure: no React, no I/O.
import type { Session, SetupInput } from "../../../../server/types.ts";
import type { SetupFormValues } from "./summaries.ts";

/** Mirror of SESSION_ID_RE in server/types.ts (the web never imports server values). */
export const SESSION_ID_RE = /^\d{8}-\d{6}-[0-9a-f]{4}$/;

/** The `from=` session id, or null when it is absent or not a session id. */
export function parseFromId(q: URLSearchParams): string | null {
  const id = q.get("from");
  return id !== null && SESSION_ID_RE.test(id) ? id : null;
}

/** Form values that come from the input alone (the listing, career file and LinkedIn state come from here). */
export type PrefillValues = Omit<SetupFormValues, "jd" | "careerOk" | "linkedinAvailable">;

export interface Prefill {
  /** The saved listing's id; the form loads the listing itself (it may have gone). */
  jdId: string | null;
  values: PrefillValues;
  /** The pay toggle as it was left: on or off for a recruiter screen, null (derived from the round) otherwise. */
  payOn: boolean | null;
}

/** The inverse of buildInput. Defaults for keys an older input lacks match the server's (use_history and
 *  share_handoff default to true). */
export function formFromInput(input: SetupInput): Prefill {
  const recruiter = input.round === "recruiter";
  return {
    jdId: input.jd_id ?? null,
    values: {
      jdText: input.jd_text ?? "", company: input.company ?? "", role: input.role ?? "", topic: input.topic ?? "",
      round: input.round, difficulty: input.difficulty, length: input.length_min, voice: input.voice_id,
      pace: input.pace ?? "normal",
      followId: input.round === "ai_screen" ? "" : input.follow_up_of ?? "",
      shareHandoff: input.share_handoff ?? true,
      resumeId: input.resume_id ?? "",
      useLinkedin: input.use_linkedin ?? false,
      notes: input.interviewer_notes ?? "",
      prepId: input.prep_doc_id ?? "",
      share: input.share_background_summary,
      check: input.check_against_career_history,
      useHistory: input.use_history ?? true,
      level: input.target_level ?? "",
      payQuestion: recruiter ? input.pay_question ?? null : null,
      autoDelete: input.phonic_auto_delete ?? false,
    },
    payOn: recruiter ? !!input.pay_question : null,
  };
}

export type QuickStartSession = Pick<Session, "input"> & Partial<Pick<Session, "drill" | "rep" | "debrief">>;

/** The prefill for a fetched session, or null when there is none or it is a drill, rep or debrief. */
export function quickStartFrom(s: QuickStartSession | null | undefined): Prefill | null {
  if (!s || s.drill || s.rep || s.debrief || !s.input) return null;
  return formFromInput(s.input);
}

/** Review (4) when the prefill gives the form a source (the same rule as canSubmit), else step 1 (0).
 *  `jdFound`: the saved listing still loads. */
export function quickStartStep(p: Prefill | null, jdFound: boolean): 0 | 4 {
  if (!p) return 0;
  const v = p.values;
  const source = (!!p.jdId && jdFound) || !!v.jdText.trim() || !!(v.company.trim() && v.role.trim()) || !!v.topic.trim();
  return source || !!v.followId ? 4 : 0;
}

