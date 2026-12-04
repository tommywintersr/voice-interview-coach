// Wizard choices (ui-shell-wizard.md §4.5). Pure data: no React, no icons (icons live in the step files).
import type { Difficulty, LengthMin, Pace, PmLevel, RoundType, VoiceId } from "../../../../server/types.ts";

export const ROUND_ORDER: RoundType[] = ["recruiter", "hiring_manager", "behavioral", "product_sense", "technical", "ai_screen"];

/** Mirror of the rubric themes in server/rounds.ts (the web never imports server values). */
export const ROUND_DESC: Record<RoundType, string> = {
  recruiter: "Background, motivation and fit",
  hiring_manager: "Ownership, judgment and results",
  behavioral: "Past examples: situation, action, result",
  product_sense: "A product case, thought out loud",
  technical: "Domain depth and tradeoffs",
  ai_screen: "An AI screener confirms must-haves and fit",
};

/** G11: an AI screen cannot chain to earlier rounds in v1. */
export const AI_SCREEN_NO_FOLLOW = "An AI screen is a first-pass round, so it can't follow an earlier one.";

/** Order matters: chooseFollow rotates to the next voice in this list. */
export const VOICES: Array<{ id: VoiceId; name: string; desc: string }> = [
  { id: "nolan", name: "Nolan", desc: "Confident, direct" },
  { id: "michelle", name: "Michelle", desc: "Serious, measured" },
  { id: "phillip", name: "Phillip", desc: "Friendly" },
  { id: "eleanor", name: "Eleanor", desc: "Patient" },
];

export const DIFFICULTIES: Array<{ id: Difficulty; label: string }> = [
  { id: "friendly", label: "Friendly" },
  { id: "realistic", label: "Realistic" },
  { id: "tough", label: "Tough" },
];

export const LENGTHS: Array<{ id: LengthMin; label: string }> = [
  { id: 10, label: "10 min" },
  { id: 20, label: "20 min" },
  { id: 30, label: "30 min" },
];

/** Interviewer pace (docs/plans/interviewer-pace.md). Browser calls only; "normal" is never sent. */
export const PACES: Array<{ id: Pace; label: string }> = [
  { id: "slower", label: "Slower" },
  { id: "normal", label: "Normal" },
  { id: "brisk", label: "Brisk" },
];

/** Level bar override options, lowest first. The default is no override: the server reads the job title. */
export const LEVEL_ORDER: PmLevel[] = ["pm", "senior", "staff", "principal", "group"];

export const NOTES_MAX = 600;
