// Notes text for uploaded real interviews (docs/plans/real-interview-lessons.md, Gate review G3, G20, G21).
// Leaf module: imports types.ts only. feedback.ts adds these lines only when session.real is set, so practice
// prompts and practice markdown stay byte-identical.
import type { RealSpec } from "./types.ts";

/** "# Real interview …" header block. No difficulty or planned-length line (G20). */
export function realHeader(o: {
  roundLabel: string; real: Pick<RealSpec, "real_date" | "interviewer_title">;
  company: string | null; role: string | null; enoughSignal: boolean;
}): string {
  const title = (o.real.interviewer_title ?? "").replace(/\s+/g, " ").trim();
  return `# Real interview (transcribed from a recording)
- Round: ${o.roundLabel}
- Date: ${o.real.real_date}
- Company: ${o.company ?? "(not given)"}; role: ${o.role ?? "(not given)"}${title ? `\n- Interviewer: ${title} (a title only)` : ""}
- enough_signal: ${o.enoughSignal} (computed from the transcript; use exactly this value)`;
}

export const REAL_QUESTIONS_HEADING = "# Questions the interviewer asked (found in the transcript)";

export const REAL_RULE_PERSON = "This is a real interview, transcribed from a recording. The interviewer is a person, not a practice partner.";
export const REAL_RULE_NO_PREDICTION =
  "Never guess what the interviewer thought, felt or decided, and never predict the outcome of this interview or whether the candidate will advance.";
export const REAL_RULE_NO_NAME = `Never write a person's name. Refer to the other side as "the interviewer".`;
export const REAL_RULE_RECORDING =
  "The transcript of a recording may mis-hear names and numbers and may put a few words under the wrong speaker. Do not build on those.";

/** The real-interview rules, in order (feedback.ts appends PAY_NOTES_RULE after them). */
export const REAL_RULES: readonly string[] = [REAL_RULE_PERSON, REAL_RULE_NO_PREDICTION, REAL_RULE_NO_NAME, REAL_RULE_RECORDING];

/** The `overall` field line for a real interview: the outcome is fixed and the reason carries no prediction. */
export const REAL_OVERALL_FIELD =
  `overall: read = two or three sentences on how the candidate's answers went, naming the strongest and weakest answers. outcome = "not_enough_signal" (always, for a real interview). reason = one sentence that points to specific answers; no prediction of the outcome and no guess at what the interviewer thought.`;

/** Speech-line notes when um/uh are not counted (G17). */
export const REAL_FILLERS_PROMPT_NOTE = "(um/uh are not counted for uploaded interviews: speech-to-text and transcript files drop them)";
export const REAL_FILLERS_MD_NOTE = "(um/uh are not counted for uploaded interviews)";

/** Markdown title for real-interview notes. */
export function realMarkdownTitle(escapedTitle: string): string {
  return `# Real interview notes: ${escapedTitle}`;
}
