// Pure helpers for the call screen. No React state, no DOM, no network.
import { Circle, CircleSlash, Hourglass, LoaderCircle, WifiOff } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { PillTone } from "../../components/Pill.tsx";
import type { InterviewPhase, InterviewState } from "../../phonic/client.ts";

export function mmss(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${p(m)}:${p(r)}` : `${p(m)}:${p(r)}`;
}

// ---------- connection chip ----------
export interface ChipSpec {
  label: string;
  tone: PillTone;
  icon: LucideIcon;
  /** Animates the icon only (spin / pulse); disabled under reduced motion in call.css. */
  className: string;
}

/** `joining` (Join clicked, no client state yet) and idle/connecting all read "Connecting". */
export function chipFor(phase: InterviewPhase | null, _joining: boolean): ChipSpec {
  switch (phase) {
    case "live":
      return { label: "Live", tone: "success", icon: Circle, className: "call-chip call-chip--dot" };
    case "reconnecting":
      return { label: "Reconnecting", tone: "warning", icon: WifiOff, className: "call-chip call-chip--pulse" };
    case "ending":
      return { label: "Wrapping up", tone: "accent", icon: Hourglass, className: "call-chip" };
    case "ended":
      return { label: "Ended", tone: "neutral", icon: CircleSlash, className: "call-chip" };
    case "connecting":
    case "idle":
    case null:
    default:
      return { label: "Connecting", tone: "neutral", icon: LoaderCircle, className: "call-chip call-chip--spin" };
  }
}

// ---------- timer ----------
export type TimerStatus = "normal" | "warn" | "over";
export interface TimerInfo {
  status: TimerStatus;
  label: string;          // "07:42 / 20:00"
  progress: number;       // 0..1, full when over
  tooltip: string;        // "Planned 20:00 · hard stop 25:00"
  hardStopSec: number;
}

export const WARN_BEFORE_END_SEC = 120;
export const HARD_STOP_EXTRA_SEC = 300; // matches max_conversation_duration_sec = length_min*60 + 300

export function timerStatus(elapsedSec: number, lengthMin: number): TimerInfo {
  const L = Math.max(1, lengthMin * 60);
  const e = Math.max(0, elapsedSec);
  const status: TimerStatus = e >= L ? "over" : e >= L - WARN_BEFORE_END_SEC ? "warn" : "normal";
  const hardStopSec = L + HARD_STOP_EXTRA_SEC;
  return {
    status,
    label: `${mmss(e)} / ${mmss(L)}`,
    progress: Math.min(1, e / L),
    tooltip: `Planned ${mmss(L)} · hard stop ${mmss(hardStopSec)}`,
    hardStopSec,
  };
}

// ---------- avatars ----------
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const first = (w: string) => {
    const m = w.match(/\p{L}|\p{N}/u);
    return m ? m[0].toUpperCase() : "";
  };
  const a = first(words[0]);
  const b = words.length > 1 ? first(words[words.length - 1]) : "";
  return (a + b) || "?";
}

/** FNV-1a hash mod 360, nudged out of 0–20 so it never reads as an error red. */
export function avatarHue(name: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  let hue = h % 360;
  if (hue <= 20) hue += 30;
  return hue;
}

function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** The two participants' hues; the candidate's is rotated 180° if they land within 40°. */
export function pairHues(interviewer: string, candidate: string): [number, number] {
  const a = avatarHue(interviewer);
  let b = avatarHue(candidate);
  if (hueDistance(a, b) < 40) {
    b = (b + 180) % 360;
    if (b <= 20) b += 30;
  }
  return [a, b];
}

// ---------- speaker rules ----------
const IN_CALL: ReadonlySet<InterviewPhase> = new Set(["live", "ending"]);

export function interviewerActive(s: Pick<InterviewState, "assistantSpeaking" | "userSpeaking" | "phase"> | null): boolean {
  return !!s && s.assistantSpeaking && !s.userSpeaking && IN_CALL.has(s.phase);
}

export function candidateActive(
  s: Pick<InterviewState, "userSpeaking" | "muted" | "phase"> | null, localVad: boolean,
): boolean {
  return !!s && !s.muted && (s.userSpeaking || localVad) && IN_CALL.has(s.phase);
}

/** The client reached start-web: lengthMin arrives with it, readyAtMs at ready_to_start. */
export function wentLive(s: Pick<InterviewState, "readyAtMs" | "lengthMin"> | null): boolean {
  return !!s && (s.readyAtMs !== null || s.lengthMin !== null);
}

// ---------- transcript ----------
export function turnOffsetLabel(startedIso: string, callStartWallMs: number | null): string {
  if (callStartWallMs === null) return "00:00";
  const t = Date.parse(startedIso);
  if (!Number.isFinite(t)) return "00:00";
  return mmss(Math.max(0, t - callStartWallMs) / 1000);
}

// ---------- announcements ----------
export function announcementFor(prev: InterviewState | null, next: InterviewState): string | null {
  const p = prev?.phase ?? "idle";
  const n = next.phase;
  if (p !== n) {
    if (n === "connecting") return "Connecting to the interviewer";
    if (n === "reconnecting") return "Connection lost, reconnecting";
    if (p === "reconnecting" && (n === "live" || n === "ending")) return "Reconnected";
    if (n === "live") return "Connected";
    if (n === "ending") return "The interviewer is wrapping up";
    if (n === "ended") return wentLive(next) ? "Interview ended" : null;
    return null;
  }
  if (prev && prev.muted !== next.muted) return next.muted ? "Microphone muted" : "Microphone on";
  return null;
}
