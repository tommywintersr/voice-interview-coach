// Path A event source (call-sync.md G4, Step 0): turns the frozen client's callbacks into
// SyncEvents for the CaptionClock. client.ts is not touched; everything is inferred from
// onState and onTranscript, read at the AudioContext render time of each callback.
//
// Rules:
// - text: the last assistant row of each onTranscript, diffed against the previous emit. Growth is
//   a piece heard from its arrival (Step 0: word-level text rides in the chunk carrying its audio).
//   Text that is not an extension = interrupted_response: flush + final (G4).
// - hold on userSpeaking false->true (client flush(true)); release on true->false.
// - Phonic streams audio continuously in real time, text-free padding included, also while the
//   candidate speaks (Step 0). The source therefore feeds the clock a synthetic real-time stream
//   while the call is live, so audio queued during a hold is played ahead of the reply after the
//   release, as the frozen client does (the "hold backlog"). Text never runs ahead of it.
// - Evidence beats the model: any onState with assistantSpeaking false and userSpeaking false
//   means the player queue is empty and nothing is generating, so the source emits `drained`
//   (all scheduled text heard, queue empty). This keeps the clock right after the planned
//   client-hold-fix (docs/plans/client-hold-fix.md) removes the backlog: the queue is then empty
//   at the release and the clock drops the modelled backlog. Worst case without that evidence:
//   text lags the audio, never leads it.
// - reset on phase reconnecting / ended; the rows that existed then pass through unchanged (fail open).
// Accepted limits (G4): a repeated user_started_speaking and assistant_chose_not_to_respond are invisible.
import type { Turn } from "../../../../server/types.ts";
import type { InterviewPhase } from "../../phonic/client.ts";
import { SR } from "./captions.ts";
import type { SyncEvent } from "./captions.ts";

/** No text growth for this long (render s) = the interviewer's generation for that part is over. */
export const GEN_IDLE_S = 1.2;
/** client.ts STALE_AFTER_INTERRUPT_MS: chunks after an interrupted_response are dropped this long. */
export const STALE_AFTER_INTERRUPT_S = 1.5;
/** A row first seen this long after its started_at is history (demo preload, late mount): not tracked. */
export const HISTORY_AGE_MS = 5_000;
/** Step 0: Phonic streams audio continuously in real time while the call is live. */
export const ASSUME_CONTINUOUS_STREAM = true;

export interface SourceState { phase: InterviewPhase; assistantSpeaking: boolean; userSpeaking: boolean }

export interface TranscriptResult {
  /** Some assistant text arrived in this emit. */
  text: boolean;
  /** The first text of a new interviewer turn (a new row, or a new part after the previous one ended). */
  newTurn: boolean;
}

interface PartRec { key: string; start: number; text: string }
interface Tracked {
  rowKey: string;
  prevText: string;
  parts: PartRec[];
  lastTextAt: number;
  ended: boolean;   // the current part got gen_done / drained
  final: boolean;   // the current part was interrupted
}

const NO_TEXT: TranscriptResult = { text: false, newTurn: false };

export class CallbackSource {
  private phase: InterviewPhase | null = null;
  private userSpeaking = false;
  private held = false;
  private synthAt: number | null = null;
  private staleUntil = -Infinity;
  private tracked: Tracked | null = null;
  private untracked = new Set<string>();

  constructor(
    private emit: (e: SyncEvent) => void,
    private opts: { assumeStream?: boolean } = {},
  ) {}

  private get streaming(): boolean {
    return (this.opts.assumeStream ?? ASSUME_CONTINUOUS_STREAM) && (this.phase === "live" || this.phase === "ending");
  }

  /** Synthetic real-time audio up to `now` (render s). */
  private synth(now: number): void {
    if (!this.streaming) { this.synthAt = null; return; }
    if (this.synthAt === null) { this.synthAt = now; return; }
    if (now <= this.synthAt) return; // the render clock never runs backwards; a stopped clock adds nothing
    let from = this.synthAt;
    if (this.staleUntil > from) from = Math.min(now, this.staleUntil);
    const samples = Math.round((now - from) * SR);
    if (samples > 0) this.emit({ t: "audio", turnAt: null, at: from, samples });
    this.synthAt = now;
  }

  onState(s: SourceState, now: number): void {
    this.synth(now);
    const prevPhase = this.phase;
    if (s.phase !== prevPhase) {
      this.phase = s.phase;
      if (s.phase === "reconnecting" || s.phase === "ended") {
        this.failOpen();
      } else if (s.phase === "ending" && this.held) {
        // beginDrainAndClose releases any hold so the goodbye plays.
        this.held = false;
        this.emit({ t: "release", at: now });
      }
      if (this.streaming && this.synthAt === null) this.synthAt = now;
    }
    if (!this.userSpeaking && s.userSpeaking) {
      this.held = true;
      this.emit({ t: "flush", hold: true, at: now });
    } else if (this.userSpeaking && !s.userSpeaking) {
      if (this.held) this.emit({ t: "release", at: now });
      this.held = false;
    }
    this.userSpeaking = s.userSpeaking;
    if (!s.assistantSpeaking && !s.userSpeaking && (s.phase === "live" || s.phase === "ending")) {
      this.emit({ t: "drained" });
      if (this.tracked) this.tracked.ended = true;
    }
  }

  onTranscript(turns: readonly Turn[], now: number, wallNowMs: number): TranscriptResult {
    this.synth(now);
    let row: Turn | null = null;
    for (let i = turns.length - 1; i >= 0; i--) if (turns[i].role === "assistant") { row = turns[i]; break; }
    if (!row) return NO_TEXT;
    const key = row.started_at;
    const text = row.text;
    if (this.untracked.has(key)) return NO_TEXT;
    let tr = this.tracked;
    let newRow = false;
    if (!tr || tr.rowKey !== key) {
      if (tr) this.endPart(tr);
      const born = Date.parse(key);
      if (!Number.isFinite(born) || wallNowMs - born > HISTORY_AGE_MS) {
        this.untracked.add(key);
        this.tracked = null;
        return NO_TEXT;
      }
      if (this.held) {
        // A new interviewer turn while held: assistant_started_speaking released the hold.
        this.held = false;
        this.emit({ t: "release", at: now });
      }
      tr = { rowKey: key, prevText: "", parts: [], lastTextAt: now, ended: false, final: false };
      this.tracked = tr;
      newRow = true;
    }
    const prev = tr.prevText;
    if (text === prev) return NO_TEXT;
    if (text.startsWith(prev)) {
      let delta = text.slice(prev.length);
      let newPart = newRow || tr.parts.length === 0;
      if (!newPart && (tr.ended || tr.final) && /^\s/.test(delta)) newPart = true;
      if (newPart) {
        const start = prev.length + (delta.length - delta.trimStart().length);
        delta = delta.trimStart();
        const pk = tr.parts.length === 0 ? key : `${key}#${tr.parts.length}`;
        tr.parts.push({ key: pk, start, text: "" });
        tr.ended = false;
        tr.final = false;
        this.emit({ t: "turn", turnAt: pk });
      }
      const part = tr.parts[tr.parts.length - 1];
      if (!newPart && tr.ended) tr.ended = false; // a word continued across the idle gap: same part
      part.text += delta;
      tr.prevText = text;
      tr.lastTextAt = now;
      this.emit({ t: "text", turnAt: part.key, delta, at: now });
      return { text: true, newTurn: newPart };
    }
    // Replaced, not extended: interrupted_response. The client flushed with hold = userSpeaking first.
    this.emit({ t: "flush", hold: this.userSpeaking, at: now });
    this.held = this.userSpeaking;
    this.staleUntil = now + STALE_AFTER_INTERRUPT_S;
    for (let i = 0; i < tr.parts.length; i++) {
      const p = tr.parts[i];
      const next = tr.parts[i + 1];
      const seg = text.slice(p.start, next ? next.start : undefined).trim();
      if (seg !== p.text.trim() || i === tr.parts.length - 1) {
        this.emit({ t: "final", turnAt: p.key, text: seg });
        p.text = seg;
      }
    }
    tr.prevText = text;
    tr.final = true;
    return NO_TEXT;
  }

  /** Per animation frame while the clock is active (render s). */
  tick(now: number): void {
    this.synth(now);
    const tr = this.tracked;
    if (tr && !tr.ended && !tr.final && tr.parts.length && now - tr.lastTextAt >= GEN_IDLE_S) this.endPart(tr);
  }

  reset(): void {
    this.phase = null;
    this.userSpeaking = false;
    this.held = false;
    this.synthAt = null;
    this.staleUntil = -Infinity;
    this.tracked = null;
    this.untracked.clear();
    this.emit({ t: "reset" });
  }

  private endPart(tr: Tracked): void {
    if (tr.ended || tr.final || !tr.parts.length) return;
    tr.ended = true;
    this.emit({ t: "gen_done", turnAt: tr.parts[tr.parts.length - 1].key });
  }

  private failOpen(): void {
    if (this.tracked) this.untracked.add(this.tracked.rowKey);
    this.tracked = null;
    this.held = false;
    this.synthAt = null;
    this.staleUntil = -Infinity;
    this.emit({ t: "reset" });
  }
}
