// Pure view model for the level read (feature 6). No React, so check-extras.ts can run it under tsx.
import type { LevelRead, ScreenReport } from "../../../../../server/types.ts";

export type VerdictTone = "success" | "warning" | "neutral";
export interface VerdictView { tone: VerdictTone; text: string; confidence: string }

const CONFIDENCE_LABEL: Record<LevelRead["confidence"], string> = { low: "low confidence", medium: "medium confidence", high: "high confidence" };

/** Verdict wording; every state has words, so colour is never the only signal. */
export function verdictView(lr: LevelRead, label: (lvl: string) => string): VerdictView {
  const bar = label(lr.target);
  const confidence = CONFIDENCE_LABEL[lr.confidence];
  switch (lr.verdict) {
    case "above": return { tone: "success", text: `Above the ${bar} bar`, confidence };
    case "at": return { tone: "success", text: `At the ${bar} bar`, confidence };
    case "below": return { tone: "warning", text: `Below the ${bar} bar`, confidence };
    default: return { tone: "neutral", text: `Unclear against the ${bar} bar`, confidence };
  }
}

// ---------- AI screen report (feature 7) ----------

export type PillTone = "success" | "warning" | "neutral";

/** Wording for a topic rating; every state has words, so colour is never the only signal. */
export function topicRatingView(r: ScreenReport["topics"][number]["rating"]): { tone: PillTone; text: string } {
  if (r === "meets") return { tone: "success", text: "Meets" };
  if (r === "partial") return { tone: "warning", text: "Partly shown" };
  return { tone: "neutral", text: "Not shown" };
}

/** Wording for a must-have confirmation. */
export function qualView(c: ScreenReport["min_quals"][number]["confirmed"]): { tone: PillTone; text: string } {
  if (c === "yes") return { tone: "success", text: "Confirmed" };
  if (c === "no") return { tone: "warning", text: "Not met" };
  return { tone: "neutral", text: "Unclear" };
}

/** Plan label for a topic; falls back to the raw id when the plan is not loaded. */
export function topicLabel(questions: Array<{ id: string; label: string }> | null | undefined, id: string): string {
  return questions?.find((q) => q.id === id)?.label ?? id;
}

/** "Reads as Senior PM", only when below and supports names a level. */
export function readsAs(lr: LevelRead, label: (lvl: string) => string): string | null {
  return lr.verdict === "below" && lr.supports ? `Reads as ${label(lr.supports)}` : null;
}
