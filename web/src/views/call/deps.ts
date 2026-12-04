// The seam between the call UI and the real (or demo) audio + WebSocket stack.
// Types only: this file must never import a value, so the demo can use it without
// pulling InterviewClient, api.ts or audio.ts into its bundle.
import type { InterviewCallbacks } from "../../phonic/client.ts";

export interface CallDriver {
  start(ctx: AudioContext | null, stream: MediaStream | null): Promise<void>;
  setMuted(m: boolean): void;
  end(): void;
  dispose(): void;
}

export interface CallMedia {
  /** Green room: open the preview mic (real: openMicrophone(), unchanged). No user gesture needed. */
  openPreview(): Promise<{ ok: true } | { ok: false; message: string }>;
  /** Preview RMS (0..1) at about 60 Hz via rAF; returns unsubscribe. */
  onPreviewLevel(cb: (rms: number) => void): () => void;
  /** MUST be called synchronously inside the Join click. Real: createAudioContext(). */
  beginJoin(): { ok: true; ctx: AudioContext | null } | { ok: false; title: string; message: string };
  /** Hands the preview stream to the caller (ownership moves at call time, synchronously) and closes
   *  the preview AudioContext. If no stream with a live track exists, calls openMicrophone() again. */
  takeStream(): Promise<{ ok: true; stream: MediaStream | null } | { ok: false; message: string }>;
  /** Stops preview tracks, rAF and context unless ownership was taken. Idempotent. */
  closePreview(): void;
  /** Releases a join context/stream that never reached a driver (cancelled or failed join). */
  release(ctx: AudioContext | null, stream: MediaStream | null): Promise<void>;
}

export interface CallDeps {
  createDriver(cb: InterviewCallbacks): CallDriver;
  media: CallMedia;
  /** Real: api.finish(sessionId). */
  finish(): Promise<void>;
  /** Real: true. Demo: false, so reloads for screenshots never hit a "Leave site?" prompt. */
  guardUnload: boolean;
}
