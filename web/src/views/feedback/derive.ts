// Pure helpers for the notes page (feedback-ui.md §4). No React, no I/O.
import type { DeliveryMetrics, Feedback, ProgressDelivery, ProgressSession, RoundType, SessionDetail, Turn } from "../../../../server/types.ts";

// Mirror of server/feedback.ts; display guides only, the flags come from the server.
export const LONG_SEC = 150;
export const SHORT_SEC = 20;

export const ROUND_LABELS: Record<RoundType, string> = {
  recruiter: "Recruiter screen",
  hiring_manager: "Hiring manager interview",
  behavioral: "Behavioral",
  product_sense: "Product sense",
  technical: "Technical",
  ai_screen: "AI screen",
};

/** "Nov 26" from an ISO date or timestamp; "" when it does not parse. */
export function monthDay(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T12:00:00` : iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export type SectionId = "went-well" | "gaps" | "improvements" | "accuracy" | "consistency" | "delivery" | "next" | "transcript";

/** Seconds from the first parseable turn start, keyed by Turn.idx; null when a start does not parse. */
export function turnOffsets(turns: Turn[] | null): Map<number, number | null> {
  const out = new Map<number, number | null>();
  if (!turns) return out;
  let t0: number | null = null;
  for (const t of turns) {
    const ms = Date.parse(t.started_at);
    if (Number.isFinite(ms)) { t0 = ms; break; }
  }
  for (const t of turns) {
    const ms = Date.parse(t.started_at);
    out.set(t.idx, t0 !== null && Number.isFinite(ms) ? Math.max(0, Math.round((ms - t0) / 1000)) : null);
  }
  return out;
}

/** Last turn with a finite start: its offset + its duration, rounded. null without one. */
export function transcriptSpan(turns: Turn[] | null, offsets: Map<number, number | null>): number | null {
  if (!turns) return null;
  for (let i = turns.length - 1; i >= 0; i--) {
    const off = offsets.get(turns[i].idx);
    if (off !== null && off !== undefined) return Math.round(off + (turns[i].duration_ms ?? 0) / 1000);
  }
  return null;
}

const p2 = (n: number) => String(n).padStart(2, "0");

/** mm:ss, or h:mm:ss from one hour. */
export function fmtClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${p2(m)}:${p2(s % 60)}` : `${p2(m)}:${p2(s % 60)}`;
}

/** m:ss for lengths (answer length, call length). */
export function fmtLen(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${p2(s % 60)}`;
}

/** "2 minutes 29 seconds" for screen readers. */
export function spokenClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const part = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const out: string[] = [];
  if (h) out.push(part(h, "hour"));
  if (m) out.push(part(m, "minute"));
  if (r || !out.length) out.push(part(r, "second"));
  return out.join(" ");
}

/** "Company · Role · Round" → "Company · Role" (falls back to the full title). */
export function titleWithoutRound(title: string): string {
  const parts = title.split(" · ");
  return parts.length >= 3 ? parts.slice(0, -1).join(" · ") : title;
}

export interface QuickStats {
  durationSec: number | null;
  answers: number | null;
  talkPct: number | null;
  longest: DeliveryMetrics["answers"][number] | null;
  longestWhy: "no_answers" | "not_measured" | null;   // set only when longest is null
  askedQuestions: boolean | null;
  fillersTotal: number | null;                        // um + uh + erm (a lower bound); null without delivery.speech
  fillersPerMin: number | null;
  fillersUnreliable: boolean;                         // G17: uploaded recordings; fillersTotal and fillersPerMin are then null
  wpm: number | null;                                 // Math.round(speech.wpm_median)
}

export function quickStats(detail: SessionDetail, offsets: Map<number, number | null>): QuickStats {
  const d = detail.delivery;
  const s = detail.session;
  let durationSec = transcriptSpan(detail.transcript, offsets);
  if (durationSec === null && d?.call_minutes != null) durationSec = Math.round(d.call_minutes * 60);
  if (durationSec === null && s.started_at && s.ended_at) {
    const ms = Date.parse(s.ended_at) - Date.parse(s.started_at);
    if (Number.isFinite(ms) && ms > 0) durationSec = Math.round(ms / 1000);
  }
  let longest: QuickStats["longest"] = null;
  for (const a of d?.answers ?? []) if (!longest || a.seconds > longest.seconds) longest = a;
  const speech = d?.speech ?? null;
  const fillersUnreliable = speech?.fillers_unreliable === true;
  const fillersTotal = speech && !fillersUnreliable
    ? Object.values(speech.fillers ?? {}).reduce((n, v) => n + (Number.isFinite(v) ? v : 0), 0)
    : null;
  return {
    durationSec,
    answers: d ? d.answers.length : null,
    talkPct: d ? Math.round(d.talk_ratio * 100) : null,
    longest,
    longestWhy: longest ? null : d ? "no_answers" : "not_measured",
    askedQuestions: detail.feedback ? detail.feedback.asked_questions : null,
    fillersTotal,
    fillersPerMin: fillersUnreliable ? null : speech?.fillers_per_min ?? null,
    fillersUnreliable,
    wpm: speech?.wpm_median != null ? Math.round(speech.wpm_median) : null,
  };
}

export interface SectionCounts {
  wentWell: number;
  gapsWeak: number;
  gapsNotShown: number;
  improvements: number;
  contradicts: number;
  notInRecord: number;
  mishearing: number;
  drills: number;
  consistency: number;
  contradicts_earlier: number;
}

export function sectionCounts(fb: Feedback): SectionCounts {
  return {
    wentWell: fb.went_well.length,
    gapsWeak: fb.gaps.filter((g) => g.status === "weak").length,
    gapsNotShown: fb.gaps.filter((g) => g.status === "not_shown").length,
    improvements: fb.improvements.length,
    contradicts: fb.accuracy.filter((a) => a.kind === "contradicts_record").length,
    notInRecord: fb.accuracy.filter((a) => a.kind === "not_in_record").length,
    mishearing: fb.accuracy.filter((a) => a.kind === "possible_mishearing").length,
    drills: fb.next_practice.drills.length,
    consistency: fb.consistency?.length ?? 0,
    contradicts_earlier: fb.consistency?.filter((c) => c.kind === "contradicts").length ?? 0,
  };
}

/** Case-insensitive position of the quote in the turn text, or null. */
export function findQuoteRange(text: string, quote: string | undefined | null): [number, number] | null {
  const q = (quote ?? "").trim();
  if (!q) return null;
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  return i < 0 ? null : [i, i + q.length];
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Delivery of the last counted session before this one (R13 "last session" comparisons; Progress counts sessions
 *  with enough signal). `sessions` is the Progress payload's list, oldest first. null when there is none. */
export function lastSessionDelivery(sessions: ProgressSession[], id: string, createdAt: string): ProgressDelivery | null {
  let best: ProgressSession | null = null;
  for (const s of sessions) {
    if (s.id === id || !s.enough_signal || !s.delivery || !(s.created_at < createdAt)) continue;
    if (!best || s.created_at > best.created_at) best = s;
  }
  return best?.delivery ?? null;
}
