// Mic-driven "listening… / thinking…" state for the interviewer tile (call-sync.md, the owner's
// decision on Step 0; replaces the G8 server trigger). Pure: no DOM, no React, no timers.
//
// Input is the candidate's own mic level: the same per-frame RMS the client already reports
// through onLevel (50 Hz, 0 while muted), so no extra AudioContext or analyser is needed.
// After the candidate has spoken and then stays quiet:
//   - "listening" from LISTEN_AFTER_MS of quiet,
//   - "thinking" once Phonic commits the turn (userSpeaking true -> false, user_finished_speaking)
//     or after THINK_AFTER_MS of quiet.
// Cleared when the reply's first text arrives (the first assistant text of a new turn; not the raw
// assistantSpeaking flag, which Phonic's text-free padding keeps true), when the candidate speaks
// again, when phase is not live, and THINKING_CAP_MS after it first showed. Never visible while the
// interviewer's current turn has text in flight or its captioned audio is audible.
// No aria-live (G7): the UI gives the tile sr-only text only.
import { VAD_ON_LEVEL, rmsToLevel } from "./levels.ts";

export type ThinkingState = "listening" | "thinking" | null;

export const LISTEN_AFTER_MS = 400;
export const THINK_AFTER_MS = 1_500;
export const THINKING_CAP_MS = 8_000;
/** Voiced time needed before quiet counts as the end of an answer (a cough or click is less). */
export const MIN_SPEECH_MS = 300;
/** Consecutive voiced frames before a frame counts as speech (as LocalVad's onset). */
export const VOICE_ONSET_FRAMES = 2;
export const FRAME_MS = 20;
/** Assistant text within this long counts as the interviewer's turn still in flight (word gaps). */
export const ASSISTANT_TEXT_HOLD_MS = 1_500;

export class ThinkingMachine {
  private live = false;
  private run = 0;
  private speechMs = 0;
  private lastVoiceMs = Number.NEGATIVE_INFINITY;
  private commitMs = Number.NEGATIVE_INFINITY;
  private lastAssistantTextMs = Number.NEGATIVE_INFINITY;
  private audible = false;
  private prevUserSpeaking = false;

  /** One mic frame (RMS 0..1), at about 50 Hz. Allocation-free; never throws. */
  level(rms: number, nowMs: number): void {
    const lvl = Number.isFinite(rms) ? rmsToLevel(rms) : 0;
    if (lvl >= VAD_ON_LEVEL) {
      this.run++;
      if (this.run >= VOICE_ONSET_FRAMES) {
        this.speechMs += this.run === VOICE_ONSET_FRAMES ? FRAME_MS * VOICE_ONSET_FRAMES : FRAME_MS;
        this.lastVoiceMs = nowMs;
      }
    } else {
      this.run = 0;
    }
  }

  /** Phonic's VAD (InterviewState.userSpeaking). Only the true -> false edge is used: the commit. */
  userSpeaking(on: boolean, nowMs: number): void {
    if (this.prevUserSpeaking && !on) this.commitMs = nowMs;
    this.prevUserSpeaking = on;
  }

  /** Assistant text arrived (from callbackSource). newTurn: the first text of a new interviewer turn. */
  assistantText(newTurn: boolean, nowMs: number): void {
    this.lastAssistantTextMs = nowMs;
    if (newTurn) this.clearEpisode();
  }

  /** The caption clock says captioned interviewer audio is audible now. */
  assistantAudible(on: boolean): void {
    this.audible = on;
  }

  phase(p: string | null): void {
    const live = p === "live";
    if (!live) this.clearEpisode();
    this.live = live;
  }

  reset(): void {
    this.live = false;
    this.clearEpisode();
    this.lastAssistantTextMs = Number.NEGATIVE_INFINITY;
    this.audible = false;
    this.prevUserSpeaking = false;
  }

  state(nowMs: number): ThinkingState {
    if (!this.live || this.audible) return null;
    if (nowMs - this.lastAssistantTextMs < ASSISTANT_TEXT_HOLD_MS) return null;
    if (this.speechMs < MIN_SPEECH_MS) return null;
    const quiet = nowMs - this.lastVoiceMs;
    if (quiet < LISTEN_AFTER_MS) return null;
    if (quiet >= LISTEN_AFTER_MS + THINKING_CAP_MS) return null;
    return this.commitMs >= this.lastVoiceMs || quiet >= THINK_AFTER_MS ? "thinking" : "listening";
  }

  /** A new answer is needed before the indicator can show again. */
  private clearEpisode(): void {
    this.run = 0;
    this.speechMs = 0;
    this.lastVoiceMs = Number.NEGATIVE_INFINITY;
    this.commitMs = Number.NEGATIVE_INFINITY;
  }
}
