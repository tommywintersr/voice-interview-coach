// The four status colours and the one fixed map (ui-overhaul.md §4.2, R12). Pure, no React.
// Derive functions elsewhere keep returning today's tones (checks assert them); views map them here.
import type { SessionStatus } from "../../../server/types.ts";

export type Status = "good" | "watch" | "problem" | "neutral";
export type StatusLead = "spinner" | "dot" | null;
export interface StatusSpec { status: Status; lead: StatusLead; bold: boolean }

/** success to good, warning to watch, danger to problem; neutral, info and accent to neutral. */
export function toneToStatus(tone: string | null | undefined): Status {
  switch (tone) {
    case "success": return "good";
    case "warning": return "watch";
    case "danger": return "problem";
    default: return "neutral";
  }
}

/** Outcome: would advance good, borderline watch, would not advance problem, not enough signal neutral. */
export function outcomeStatus(outcome: string | null | undefined): Status {
  switch (outcome) {
    case "would_advance": return "good";
    case "borderline": return "watch";
    case "would_not_advance": return "problem";
    default: return "neutral";
  }
}

/** Session state: in progress is neutral plus a spinner; "Ready" is neutral with a bold label; Live is good plus a dot. */
export function sessionStatus(status: SessionStatus, outcome?: string | null): StatusSpec {
  switch (status) {
    case "draft": return { status: "neutral", lead: null, bold: false };
    case "planning": case "wrapping_up": case "analyzing": return { status: "neutral", lead: "spinner", bold: false };
    case "ready": return { status: "neutral", lead: null, bold: true };
    case "live": return { status: "good", lead: "dot", bold: false };
    case "done": return { status: outcome ? outcomeStatus(outcome) : "good", lead: null, bold: false };
    case "error": return { status: "problem", lead: null, bold: false };
    case "needs_input": return { status: "watch", lead: null, bold: false };
  }
}

