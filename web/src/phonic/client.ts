// Framework-free browser client for one Phonic WebSocket interview (gate items 3, 6, 10, 11).
// Owns: the socket, audio gating, transcript assembly, time checks, reconnect policy,
// the end sequence (final PUT, audio teardown, api.finish).
// Never logs the session token or the WebSocket URL.
import { api } from "../api.ts";
import type { ClientTranscriptPayload, StartWebResponse, TimeCheck, Turn } from "../../../server/types.ts";
import { AudioEngine } from "./audio.ts";

export type InterviewPhase = "idle" | "connecting" | "live" | "reconnecting" | "ending" | "ended";

export interface InterviewState {
  phase: InterviewPhase;
  /** Interviewer audio is being generated or still playing. */
  assistantSpeaking: boolean;
  userSpeaking: boolean;
  muted: boolean;
  /** performance.now() at the first ready_to_start_conversation; the interview clock. */
  readyAtMs: number | null;
  lengthMin: number | null;
}

export interface InterviewError {
  title: string;
  message: string;
  details: string[];
  code: number | null;
}

export interface EndResult {
  /** false: failed before the session went live (no WS opened, finish not called). */
  started: boolean;
  closeCode: number | null;
  /** Ended normally (assistant said goodbye, or the candidate pressed End). */
  clean: boolean;
  reason: InterviewError | null;
  finishError: string | null;
}

export interface InterviewCallbacks {
  onState(s: InterviewState): void;
  onTranscript(turns: Turn[]): void;
  onLevel(rms: number): void;
  onError(e: InterviewError): void;
  onEnded(r: EndResult): void;
}

// ---------- Close codes (gate item 10) ----------
export function isRecoverableClose(code: number, reason: string): boolean {
  return code === 1006 || code === 1012 || (code === 1001 && reason === "restarting");
}

export function describeClose(code: number, everOpened: boolean, paramErrors: string[] = []): InterviewError | null {
  const e = (message: string, details: string[] = []): InterviewError =>
    ({ title: `Connection closed (code ${code})`, message, details, code });
  if (code === 1000) return null;
  if (!everOpened && (code === 1006 || code === 1005)) {
    return e("Couldn't connect to Phonic. Check your internet connection and try again.");
  }
  if ((code >= 4100 && code <= 4108) || (code >= 4300 && code <= 4323)) {
    return e("Phonic rejected the interview settings (a configuration error). This needs a fix in the app, not on your side.", paramErrors);
  }
  if ((code >= 4501 && code <= 4504) || code === 4206) return e("Phonic had an internal error and ended the interview.");
  switch (code) {
    case 1001: return e("The connection was closed because the page or network went away.");
    case 1005: return e("The connection closed without a reason.");
    case 1006: return e("The connection to Phonic was lost and could not be resumed.");
    case 1012: return e("Phonic restarted a server and the interview could not be resumed.");
    case 4001: return e("The conversation was cancelled.");
    case 4004: return e("Phonic is at capacity right now. Try again in a few minutes.");
    case 4010: return e("Another Phonic conversation is already running on this account (concurrency limit). End it, then try again.");
    case 4429: return e("Phonic's rate limit was reached. Wait a minute, then try again.");
    case 4500: return e("The interview ended after a long silence.");
    case 4505: return e("The interview reached its maximum length.");
    case 4506: return e("Phonic stopped receiving audio from this page (audio timeout). Keep this tab open and in the foreground during the interview.");
    case 4800: return e("The connection dropped and could not be resumed in time.");
    default: return e("The connection closed unexpectedly.");
  }
}

// ---------- Transcript normalization (shared shape with the server) ----------
/** Drop empty turns, merge consecutive same-role turns, renumber idx from 0. */
export function normalizeTurns(raw: Turn[]): Turn[] {
  const out: Turn[] = [];
  for (const t of raw) {
    const text = t.text.trim();
    if (!text) continue;
    const last = out[out.length - 1];
    if (last && last.role === t.role) {
      last.text = `${last.text} ${text}`;
      last.duration_ms = last.duration_ms === null && t.duration_ms === null
        ? null : (last.duration_ms ?? 0) + (t.duration_ms ?? 0);
    } else {
      out.push({ ...t, text, idx: out.length });
    }
  }
  return out;
}

const RECONNECT_WINDOW_MS = 20_000;
const MAX_RECONNECTS = 3;          // one attempt per drop; cap total drops recovered
const DRAIN_TIMEOUT_MS = 8_000;
const DRAIN_HARD_TIMEOUT_MS = 20_000;
const DRAIN_QUIET_MS = 400;        // no new audio for this long + empty player = drained
const STALE_AFTER_INTERRUPT_MS = 1_500;
const PUT_DEBOUNCE_MS = 1_200;

interface UserSegment { startIso: string; startMs: number; durationMs: number | null }

export class InterviewClient {
  private engine: AudioEngine | null = null;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private ws: WebSocket | null = null;
  private wsBase = "";
  private config: Record<string, unknown> = {};
  private timeChecks: TimeCheck[] = [];
  private sentChecks = new Set<number>();

  private state: InterviewState = {
    phase: "idle", assistantSpeaking: false, userSpeaking: false, muted: false, readyAtMs: null, lengthMin: null,
  };
  private assistantGenerating = false;
  private audioReady = false;
  private everOpened = false;
  private conversationId: string | null = null;
  private lastParamErrors: string[] = [];
  private lastAudioAt = 0;
  private staleUntil = 0;

  // transcript
  private turns: Turn[] = [];
  private curAssistant: { turn: Turn; startMs: number } | null = null;
  private lastAssistantRec: { turn: Turn; startMs: number } | null = null;
  private userStart: { iso: string; ms: number } | null = null;
  private userSegments: UserSegment[] = [];
  private interruptedCount = 0;
  private putTimer: ReturnType<typeof setTimeout> | null = null;
  private putChain: Promise<void> = Promise.resolve();

  // lifecycle
  private intentionalClose = false;
  private reconnects = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private drainTimer: ReturnType<typeof setInterval> | null = null;
  private closeFallback: ReturnType<typeof setTimeout> | null = null;
  private finalized = false;
  private silent = false;
  private wentLive = false;

  constructor(private sessionId: string, private cb: InterviewCallbacks) {}

  getState(): InterviewState { return { ...this.state }; }
  getTurns(): Turn[] { return normalizeTurns(this.turns); }

  /**
   * ctx must already be created (44.1 kHz, resume() called) inside the click handler,
   * and stream must come from a successful getUserMedia. The client owns both from here.
   */
  async start(ctx: AudioContext, stream: MediaStream): Promise<void> {
    if (this.state.phase !== "idle") return;
    this.ctx = ctx;
    this.stream = stream;
    this.setState({ phase: "connecting" });

    this.engine = new AudioEngine(ctx, stream, {
      onFrame: (b64, rms) => {
        this.cb.onLevel(this.state.muted ? 0 : rms);
        const ws = this.ws;
        if (this.audioReady && ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "audio_chunk", audio: b64 }));
        }
      },
      onPlayerBusy: () => this.refreshSpeaking(),
    });
    try {
      await this.engine.init();
    } catch {
      return this.failBeforeStart("Audio setup failed", "Couldn't start the audio engine. Reload the page in Chrome and try again.");
    }
    if (this.finalized) return;

    let start: StartWebResponse;
    try {
      start = await api.startWeb(this.sessionId);
    } catch (e) {
      return this.failBeforeStart("Couldn't start the interview", e instanceof Error ? e.message : "The local server didn't respond.");
    }
    this.wentLive = true;
    if (this.finalized) {
      // Cancelled (unmount) while start-web was in flight: don't leave the session stuck in "live".
      void api.finish(this.sessionId).catch(() => undefined);
      return;
    }
    this.wsBase = start.ws_url;
    this.config = { ...start.config, type: "config" };
    this.timeChecks = Array.isArray(start.time_checks) ? start.time_checks : [];
    this.setState({ lengthMin: start.length_min });
    this.openSocket(start.token, null);
  }

  setMuted(muted: boolean): void {
    this.engine?.setMuted(muted);
    this.setState({ muted });
  }

  /** End button: close with 1000, then the normal end sequence. */
  end(): void {
    if (this.finalized) return;
    if (!this.wentLive) {
      void this.failBeforeStart("Interview cancelled", "The interview was ended before it connected.");
      return;
    }
    const ws = this.ws;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      this.closeSocket(1000, "candidate ended");
    } else {
      void this.finalize({ closeCode: null, clean: true, reason: null });
    }
  }

  /** Component unmount: end quietly (still saves and calls finish), no callbacks. */
  dispose(): void {
    this.silent = true;
    if (this.state.phase === "idle") {
      void this.engine?.close();
      return;
    }
    this.end();
  }

  // ---------- socket ----------
  private openSocket(token: string, reconnectConvId: string | null): void {
    const sep = this.wsBase.includes("?") ? "&" : "?";
    let url = `${this.wsBase}${sep}session_token=${encodeURIComponent(token)}`;
    if (reconnectConvId) url += `&reconnect_conv_id=${encodeURIComponent(reconnectConvId)}`;
    const isReconnect = reconnectConvId !== null;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      void this.finalize({ closeCode: null, clean: false, reason: describeClose(1006, false) });
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (ws !== this.ws) return;
      this.everOpened = true;
      if (!isReconnect) ws.send(JSON.stringify(this.config));
    };
    ws.onmessage = (ev) => {
      if (ws !== this.ws || typeof ev.data !== "string") return;
      this.onMessage(ev.data);
    };
    ws.onerror = () => { /* a close event follows; never log the URL */ };
    ws.onclose = (ev) => {
      if (ws !== this.ws) return;
      this.onClose(ev.code, ev.reason, isReconnect);
    };
  }

  private send(msg: Record<string, unknown>): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(msg));
    return true;
  }

  private closeSocket(code: number, reason: string): void {
    this.intentionalClose = true;
    this.audioReady = false;
    try { this.ws?.close(code, reason); } catch { /* ignore */ }
    // If no close event arrives, finish anyway.
    if (!this.closeFallback) {
      this.closeFallback = setTimeout(() => {
        void this.finalize({ closeCode: code, clean: true, reason: null });
      }, 3_000);
    }
  }

  private onClose(code: number, reason: string, wasReconnectSocket: boolean): void {
    this.audioReady = false;
    if (this.finalized) return;
    if (this.intentionalClose) {
      void this.finalize({ closeCode: code, clean: true, reason: null });
      return;
    }
    const canRetry = isRecoverableClose(code, reason)
      && this.conversationId !== null
      && this.state.phase !== "ending"
      && this.reconnects < MAX_RECONNECTS
      // a reconnect socket that never got conversation_reconnected counts as the failed attempt
      && !(wasReconnectSocket && this.state.phase === "reconnecting");
    if (canRetry) {
      void this.reconnect(code);
      return;
    }
    const clean = code === 1000 || (this.state.phase === "ending" && code < 4000);
    void this.finalize({ closeCode: code, clean, reason: describeClose(code, this.everOpened, this.lastParamErrors) });
  }

  private async reconnect(dropCode: number): Promise<void> {
    this.reconnects++;
    this.setState({ phase: "reconnecting" });
    this.engine?.flush(false);
    const deadline = performance.now() + RECONNECT_WINDOW_MS;
    const failed = (code: number) => {
      if (this.finalized || this.state.phase !== "reconnecting") return;
      const old = this.ws;
      this.ws = null;
      try { old?.close(1000); } catch { /* ignore */ }
      void this.finalize({ closeCode: code, clean: false, reason: describeClose(code, true) });
    };
    this.reconnectTimer = setTimeout(() => failed(dropCode), RECONNECT_WINDOW_MS);
    await new Promise((r) => setTimeout(r, 300));
    if (this.finalized) return;
    let token: string;
    try {
      token = (await api.freshToken(this.sessionId)).token;
    } catch {
      return failed(dropCode);
    }
    if (this.finalized || performance.now() > deadline) return failed(dropCode);
    this.openSocket(token, this.conversationId);
  }

  // ---------- messages ----------
  private onMessage(raw: string): void {
    let m: Record<string, unknown>;
    try { m = JSON.parse(raw); } catch { return; }
    const now = performance.now();
    switch (m.type) {
      case "ready_to_start_conversation":
        this.audioReady = true;
        this.onLive(now);
        break;
      case "conversation_reconnected":
        this.audioReady = true;
        this.onLive(now);
        break;
      case "conversation_created": {
        const id = typeof m.conversation_id === "string" ? m.conversation_id : null;
        if (id && id !== this.conversationId) {
          this.conversationId = id;
          api.setWebConversation(this.sessionId, id).catch(() => console.warn("[interview] could not record conversation id"));
        }
        break;
      }
      case "audio_chunk": {
        if (now < this.staleUntil) break; // tail of an interrupted response
        this.lastAudioAt = now;
        // Live call, candidate speaking, no interviewer turn: text-free audio (Phonic's padding) is not queued. docs/plans/client-hold-fix.md // hold-fix
        if (this.state.phase === "live" && this.state.userSpeaking && !this.assistantGenerating && !(typeof m.text === "string" && m.text)) break; // hold-fix
        if (typeof m.audio === "string") this.engine?.play(m.audio);
        const text = typeof m.text === "string" ? m.text : "";
        if (text) {
          if (!this.curAssistant) this.beginAssistantTurn(now);
          this.curAssistant!.turn.text += text;
          this.emitTranscript();
        }
        break;
      }
      case "assistant_started_speaking":
        this.staleUntil = 0;
        this.assistantGenerating = true;
        this.engine?.release();
        this.beginAssistantTurn(now);
        this.refreshSpeaking();
        break;
      case "assistant_finished_speaking":
        this.assistantGenerating = false;
        if (this.curAssistant) this.curAssistant.turn.duration_ms = Math.round(now - this.curAssistant.startMs);
        this.refreshSpeaking();
        this.schedulePut();
        break;
      case "interrupted_response": {
        this.interruptedCount++;
        this.assistantGenerating = false;
        const target = this.curAssistant ?? this.lastAssistantRec;
        if (target) {
          if (typeof m.text === "string") target.turn.text = m.text;
          if (target.turn.duration_ms === null) target.turn.duration_ms = Math.round(now - target.startMs);
        }
        this.curAssistant = null;
        this.staleUntil = now + STALE_AFTER_INTERRUPT_MS;
        this.engine?.flush(this.state.userSpeaking);
        this.refreshSpeaking();
        this.emitTranscript();
        this.schedulePut();
        break;
      }
      case "user_started_speaking":
        if (!this.state.userSpeaking) this.userStart = { iso: new Date().toISOString(), ms: now };
        this.engine?.flush(true); // barge-in: drop queued interviewer audio
        this.setState({ userSpeaking: true });
        break;
      case "user_finished_speaking":
        if (this.userStart) {
          this.userSegments.push({ startIso: this.userStart.iso, startMs: this.userStart.ms, durationMs: Math.round(now - this.userStart.ms) });
          this.userStart = null;
        }
        this.engine?.release();
        this.setState({ userSpeaking: false });
        break;
      case "input_cancelled":
        if (this.state.userSpeaking) this.userStart = null;
        else this.userSegments.pop();
        this.engine?.release();
        this.setState({ userSpeaking: false });
        break;
      case "input_text": {
        const text = typeof m.text === "string" ? m.text.trim() : "";
        const seg = this.userSegments.shift()
          ?? (this.userStart ? { startIso: this.userStart.iso, startMs: this.userStart.ms, durationMs: null } : null);
        if (!text) break;
        this.turns.push({
          idx: this.turns.length, role: "user", text,
          started_at: seg?.startIso ?? new Date().toISOString(),
          duration_ms: seg?.durationMs ?? null, source: "client",
        });
        this.emitTranscript();
        this.schedulePut();
        break;
      }
      case "assistant_ended_conversation":
        this.beginDrainAndClose();
        break;
      case "error": {
        const err = m.error as { message?: unknown } | string | undefined;
        const message = typeof err === "string" ? err
          : typeof err?.message === "string" ? err.message : "Phonic reported an error.";
        this.lastParamErrors = formatParamErrors(m.param_errors);
        this.cb.onError({ title: "Phonic reported an error", message, details: this.lastParamErrors, code: null });
        break;
      }
      case "warning":
        console.warn("[phonic] warning:", typeof m.warning === "string" ? m.warning
          : (m.warning as { message?: string } | undefined)?.message ?? "(no message)");
        break;
      default:
        break;
    }
  }

  private onLive(now: number): void {
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    const readyAtMs = this.state.readyAtMs ?? now;
    const phase = this.state.phase === "ending" ? "ending" : "live";
    this.setState({ phase, readyAtMs });
    if (!this.tickTimer) this.tickTimer = setInterval(() => this.tick(), 500);
  }

  /** Sends due time checks (measured from the first ready_to_start_conversation). */
  private tick(): void {
    const t0 = this.state.readyAtMs;
    if (t0 === null || !this.audioReady || this.state.phase === "ending") return;
    const elapsedSec = (performance.now() - t0) / 1000;
    this.timeChecks.forEach((c, i) => {
      if (this.sentChecks.has(i) || elapsedSec < c.at_sec) return;
      if (this.send({ type: "add_system_message", system_message: c.message })) this.sentChecks.add(i);
    });
  }

  private beginDrainAndClose(): void {
    if (this.state.phase === "ending" || this.finalized) return;
    this.setState({ phase: "ending" });
    this.engine?.release(); // make sure the goodbye plays even if a hold is active
    const began = performance.now();
    this.drainTimer = setInterval(() => {
      const now = performance.now();
      const quiet = now - this.lastAudioAt > DRAIN_QUIET_MS;
      const drained = !this.assistantGenerating && !(this.engine?.playerBusy ?? false) && quiet;
      // 8 s cap applies once audio has stopped arriving; 20 s absolute.
      const timedOut = (now - began > DRAIN_TIMEOUT_MS && quiet) || now - began > DRAIN_HARD_TIMEOUT_MS;
      if (drained || timedOut) {
        if (this.drainTimer) { clearInterval(this.drainTimer); this.drainTimer = null; }
        this.closeSocket(1000, "assistant ended conversation");
      }
    }, 200);
  }

  // ---------- transcript ----------
  private beginAssistantTurn(now: number): void {
    const turn: Turn = {
      idx: this.turns.length, role: "assistant", text: "",
      started_at: new Date().toISOString(), duration_ms: null, source: "client",
    };
    this.turns.push(turn);
    this.curAssistant = this.lastAssistantRec = { turn, startMs: now };
  }

  private emitTranscript(): void {
    this.cb.onTranscript(normalizeTurns(this.turns));
  }

  private payload(closeCode: number | null): ClientTranscriptPayload {
    return {
      turns: normalizeTurns(this.turns),
      interrupted_count: this.interruptedCount,
      conversation_id: this.conversationId,
      close_code: closeCode,
    };
  }

  private schedulePut(): void {
    if (this.finalized) return;
    if (this.putTimer) clearTimeout(this.putTimer);
    this.putTimer = setTimeout(() => { this.putTimer = null; this.enqueuePut(null); }, PUT_DEBOUNCE_MS);
  }

  private enqueuePut(closeCode: number | null): Promise<void> {
    const body = this.payload(closeCode);
    this.putChain = this.putChain
      .then(() => api.putClientTranscript(this.sessionId, body))
      .then(() => undefined, () => console.warn("[interview] client transcript save failed"));
    return this.putChain;
  }

  // ---------- state ----------
  private refreshSpeaking(): void {
    const speaking = this.assistantGenerating || (this.engine?.playerBusy ?? false);
    if (speaking !== this.state.assistantSpeaking) this.setState({ assistantSpeaking: speaking });
  }

  private setState(patch: Partial<InterviewState>): void {
    this.state = { ...this.state, ...patch };
    if (!this.silent) this.cb.onState({ ...this.state });
  }

  // ---------- end ----------
  private async failBeforeStart(title: string, message: string): Promise<void> {
    if (this.finalized) return;
    this.finalized = true;
    await this.teardownAudio();
    this.setState({ phase: "ended" });
    if (!this.silent) {
      this.cb.onEnded({ started: false, closeCode: null, clean: false, reason: { title, message, details: [], code: null }, finishError: null });
    }
  }

  private async finalize(r: { closeCode: number | null; clean: boolean; reason: InterviewError | null }): Promise<void> {
    if (this.finalized) return;
    this.finalized = true;
    this.audioReady = false;
    for (const t of [this.reconnectTimer, this.closeFallback, this.putTimer]) if (t) clearTimeout(t);
    for (const t of [this.tickTimer, this.drainTimer]) if (t) clearInterval(t);
    this.reconnectTimer = this.closeFallback = this.putTimer = null;
    this.tickTimer = this.drainTimer = null;
    const ws = this.ws;
    this.ws = null;
    if (ws && ws.readyState !== WebSocket.CLOSED) { try { ws.close(1000); } catch { /* ignore */ } }
    this.setState({ phase: "ended", assistantSpeaking: false, userSpeaking: false });

    if (this.curAssistant && this.curAssistant.turn.duration_ms === null) {
      this.curAssistant.turn.duration_ms = Math.round(performance.now() - this.curAssistant.startMs);
    }
    await this.enqueuePut(r.closeCode);   // final client transcript
    await this.teardownAudio();           // stop mic tracks, close AudioContext
    let finishError: string | null = null;
    try {
      await api.finish(this.sessionId);
    } catch (e) {
      finishError = e instanceof Error ? e.message : "The local server didn't respond.";
    }
    if (!this.silent) this.cb.onEnded({ started: true, ...r, finishError });
  }

  private async teardownAudio(): Promise<void> {
    if (this.engine) await this.engine.close();
    else {
      this.stream?.getTracks().forEach((t) => t.stop());
      if (this.ctx && this.ctx.state !== "closed") await this.ctx.close().catch(() => undefined);
    }
    this.cb.onLevel(0);
  }
}

function formatParamErrors(pe: unknown): string[] {
  if (!pe || typeof pe !== "object") return [];
  if (Array.isArray(pe)) return pe.map((x) => (typeof x === "string" ? x : JSON.stringify(x)));
  return Object.entries(pe as Record<string, unknown>).map(([k, v]) =>
    `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
}
