// Pure helpers for the Notes page on a real interview (docs/plans/real-interview-lessons.md, gate G21, G23, G24).
// No React, no I/O. Every use sits behind `session.real`; practice sessions never reach these.
import type { RealSpec, Session } from "../../../../server/types.ts";
import { REAL_ROUNDS } from "../debrief/form.ts";

/** Mirror of REAL_RETAKE_NOTICE in server/drill.ts (the web never imports server values). check-real-notes.ts pins the text. */
export const REAL_RETAKE_NOTICE = "A re-take sends this one question, as the interviewer asked it, to Phonic.";

/** G17: shown in place of um/uh numbers when the transcriber cannot be trusted with them (two lines in a stat tile). */
export const FILLERS_NOT_COUNTED = { text: "Not counted", why: "for uploaded interviews" } as const;
export const FILLERS_NOT_COUNTED_LINE = "Not counted for uploaded interviews";

/** G26: the Drills page, where "Add to my drills" puts the question. */
export const DRILLS_HREF = "#/drills";

/** Question ids of the answers that carry an improvement note (the Answers tab's "weak" ones), in asked order. */
export function weakQuestionIds(groups: ReadonlyArray<{ questionId: string; improvements: number[] }>): string[] {
  return groups.filter((g) => g.improvements.length > 0).map((g) => g.questionId);
}

/** The server keeps one drill set per real interview and replaces it on each add, so every add sends the ids added so far too. */
export function mergeQuestionIds(prev: readonly string[], add: readonly string[]): string[] {
  return [...new Set([...prev, ...add])];
}

/** "Added 2 to your drills", with the skipped count when some were refused; null-safe for zero. */
export function addedMessage(r: { added: number; skipped: number }): string {
  if (r.added <= 0) return r.skipped > 0 ? "Nothing added: those questions can't be used as drills" : "Nothing to add";
  const base = `Added ${r.added} to your drills`;
  return r.skipped > 0 ? `${base}, ${r.skipped} skipped` : base;
}

export const REAL_PILL_LABEL = "Real interview";
export const REAL_VERDICT_HEADING = "How your answers went";

export function realRoundLabel(round: RealSpec["real_round"]): string {
  return REAL_ROUNDS.find((r) => r.id === round)?.label ?? round;
}

/** "Mon, 24 Nov 2026" from a YYYY-MM-DD date (a date, never a time: the stored clock is a fixed noon). "" when it does not parse. */
export function realDateLong(iso: string | null | undefined): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

export function realSourceLabel(real: RealSpec): string {
  return real.source === "transcript" ? "Uploaded transcript" : "Uploaded recording";
}

/** "<transcriber> · <model> · voices <mode>"; parts that are missing are left out; null when nothing is known. */
export function transcriptionLine(real: RealSpec): string | null {
  // Phase 5: an imported transcript file names its format; its speakers are the file's own.
  if (real.source === "transcript") return `Imported${real.engine?.model ? ` .${real.engine.model}` : ""} file · speakers from the file`;
  const parts: string[] = [];
  if (real.engine) parts.push(real.engine.transcriber, real.engine.model);
  if (real.speakers) parts.push(`voices ${real.speakers.mode}`);
  return parts.length ? parts.join(" · ") : null;
}

/** G24 header link: a quick start from this session (`from=<id>`; no round is guessed). */
export function nextRoundHref(s: Pick<Session, "id">, newFrom: (p: URLSearchParams) => string): string {
  return newFrom(new URLSearchParams({ from: s.id }));
}
