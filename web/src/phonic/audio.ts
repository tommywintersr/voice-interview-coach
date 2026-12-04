// Browser audio for the Phonic WebSocket: mic capture and playback through two
// AudioWorklets (web/public/mic-worklet.js, web/public/player-worklet.js) sharing
// one 44.1 kHz AudioContext. Pure helpers at the top are Node-testable.

export const SAMPLE_RATE = 44100;
export const FRAME_SAMPLES = 882;        // 20 ms at 44.1 kHz
export const MAX_FRAME_SAMPLES = 1764;   // Phonic rejects chunks over 40 ms

// ---------- base64 (no btoa on large strings, no platform-endian Int16Array) ----------
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_LOOKUP = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i;
  return t;
})();

export function bytesToBase64(bytes: Uint8Array): string {
  const out: string[] = [];
  let chunk = "";
  const n = bytes.length;
  let i = 0;
  for (; i + 2 < n; i += 3) {
    const v = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    chunk += B64[(v >> 18) & 63] + B64[(v >> 12) & 63] + B64[(v >> 6) & 63] + B64[v & 63];
    if (chunk.length >= 8192) { out.push(chunk); chunk = ""; }
  }
  const rem = n - i;
  if (rem === 1) {
    const v = bytes[i] << 16;
    chunk += B64[(v >> 18) & 63] + B64[(v >> 12) & 63] + "==";
  } else if (rem === 2) {
    const v = (bytes[i] << 16) | (bytes[i + 1] << 8);
    chunk += B64[(v >> 18) & 63] + B64[(v >> 12) & 63] + B64[(v >> 6) & 63] + "=";
  }
  out.push(chunk);
  return out.join("");
}

/** Decodes standard base64 (padding optional, whitespace ignored). Throws on bad input. */
export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[\s=]/g, "");
  const n = clean.length;
  if (n % 4 === 1) throw new Error("invalid base64 length");
  const out = new Uint8Array(Math.floor((n * 3) / 4));
  let o = 0;
  for (let i = 0; i < n; i += 4) {
    const a = dec(clean, i), b = dec(clean, i + 1);
    const c = i + 2 < n ? dec(clean, i + 2) : 0;
    const d = i + 3 < n ? dec(clean, i + 3) : 0;
    const v = (a << 18) | (b << 12) | (c << 6) | d;
    out[o++] = (v >> 16) & 255;
    if (i + 2 < n) out[o++] = (v >> 8) & 255;
    if (i + 3 < n) out[o++] = v & 255;
  }
  return out;
}
function dec(s: string, i: number): number {
  const code = s.charCodeAt(i);
  const v = code < 128 ? B64_LOOKUP[code] : -1;
  if (v < 0) throw new Error("invalid base64 character");
  return v;
}

/** base64 Int16 LE PCM → a fresh ArrayBuffer of even length (odd trailing byte dropped). */
export function pcm16FromBase64(b64: string): ArrayBuffer {
  const bytes = base64ToBytes(b64);
  const even = bytes.length & ~1;
  const buf = new ArrayBuffer(even);
  new Uint8Array(buf).set(bytes.subarray(0, even));
  return buf;
}

/** Float samples [-1, 1] → Int16 LE bytes (the same conversion the mic worklet does). */
export function floatToPcm16Bytes(samples: Float32Array): Uint8Array {
  const buf = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buf);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

// ---------- Setup checks ----------
export type AudioContextResult =
  | { ok: true; ctx: AudioContext }
  | { ok: false; message: string };

/** Call synchronously from a click handler: creates the context and starts resuming it. */
export function createAudioContext(): AudioContextResult {
  const Ctor = typeof window !== "undefined" ? window.AudioContext : undefined;
  if (!Ctor || typeof AudioWorkletNode === "undefined") {
    return { ok: false, message: "This browser can't run the interview audio. Use Chrome." };
  }
  let ctx: AudioContext;
  try {
    ctx = new Ctor({ sampleRate: SAMPLE_RATE });
  } catch {
    return { ok: false, message: "This browser can't open 44.1 kHz audio. Use Chrome." };
  }
  void ctx.resume().catch(() => undefined);
  if (ctx.sampleRate !== SAMPLE_RATE) {
    void ctx.close().catch(() => undefined);
    return { ok: false, message: `This browser opened audio at ${ctx.sampleRate} Hz instead of 44100 Hz. Use Chrome.` };
  }
  return { ok: true, ctx };
}

export type MicResult = { ok: true; stream: MediaStream } | { ok: false; message: string };

export async function openMicrophone(): Promise<MicResult> {
  if (!navigator.mediaDevices?.getUserMedia) {
    return { ok: false, message: "Microphone access isn't available here. Open the app at http://127.0.0.1:5173 in Chrome." };
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    if (stream.getAudioTracks().length === 0) {
      stream.getTracks().forEach((t) => t.stop());
      return { ok: false, message: "No microphone was found. Plug one in and try again." };
    }
    return { ok: true, stream };
  } catch (e) {
    const name = (e as { name?: string })?.name ?? "";
    switch (name) {
      case "NotAllowedError":
      case "SecurityError":
        return { ok: false, message: "Microphone permission was denied. Allow microphone access for this page (the icon in the address bar), then try again." };
      case "NotFoundError":
      case "OverconstrainedError":
        return { ok: false, message: "No microphone was found. Plug one in and try again." };
      case "NotReadableError":
      case "AbortError":
        return { ok: false, message: "The microphone is busy or failed to start. Close other apps using it and try again." };
      default:
        return { ok: false, message: "Couldn't open the microphone. Check your input device and try again." };
    }
  }
}

// ---------- Engine ----------
export interface AudioEngineHandlers {
  /** One 20 ms Int16 LE frame, base64-encoded, with its RMS level (0..1). Fires while muted too. */
  onFrame(b64: string, rms: number): void;
  /** Player queue went non-empty (true) or drained (false). */
  onPlayerBusy(busy: boolean): void;
}

export class AudioEngine {
  private micNode: AudioWorkletNode | null = null;
  private playerNode: AudioWorkletNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private sink: GainNode | null = null;
  private closed = false;
  private busy = false;

  constructor(
    private ctx: AudioContext,
    private stream: MediaStream,
    private handlers: AudioEngineHandlers,
  ) {}

  get playerBusy(): boolean { return this.busy; }

  async init(): Promise<void> {
    const { ctx } = this;
    await ctx.audioWorklet.addModule("/mic-worklet.js");
    await ctx.audioWorklet.addModule("/player-worklet.js");
    if (this.closed) return;

    this.playerNode = new AudioWorkletNode(ctx, "player-processor", {
      numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1],
    });
    this.playerNode.port.onmessage = (e: MessageEvent) => {
      const t = e.data?.type;
      if (t === "playing") this.setBusy(true);
      else if (t === "drained") this.setBusy(false);
    };
    this.playerNode.connect(ctx.destination);

    this.micNode = new AudioWorkletNode(ctx, "mic-frame-processor", {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: "explicit",
    });
    this.micNode.port.onmessage = (e: MessageEvent) => {
      const d = e.data;
      if (d?.type !== "frame" || !(d.pcm instanceof ArrayBuffer)) return;
      const bytes = new Uint8Array(d.pcm);
      if (bytes.length > MAX_FRAME_SAMPLES * 2) return; // never send an oversize chunk
      this.handlers.onFrame(bytesToBase64(bytes), typeof d.rms === "number" ? d.rms : 0);
    };
    this.source = ctx.createMediaStreamSource(this.stream);
    this.source.connect(this.micNode);
    // Keep the mic node pulled by the graph without making it audible.
    this.sink = ctx.createGain();
    this.sink.gain.value = 0;
    this.micNode.connect(this.sink);
    this.sink.connect(ctx.destination);

    if (ctx.state !== "running") await ctx.resume().catch(() => undefined);
  }

  setMuted(muted: boolean): void {
    this.micNode?.port.postMessage({ type: "mute", muted });
  }

  /** Queue base64 Int16 LE PCM (44.1 kHz mono) for playback. */
  play(b64: string): void {
    if (!this.playerNode || !b64) return;
    let buf: ArrayBuffer;
    try { buf = pcm16FromBase64(b64); } catch { return; }
    if (buf.byteLength === 0) return;
    this.setBusy(true);
    this.playerNode.port.postMessage({ type: "push", pcm: buf }, [buf]);
  }

  /** Drop queued playback (barge-in). With hold, new audio queues silently until release(). */
  flush(hold: boolean): void {
    this.playerNode?.port.postMessage({ type: "flush", hold });
  }

  release(): void {
    this.playerNode?.port.postMessage({ type: "release" });
  }

  /** Stops mic tracks, disconnects nodes and closes the AudioContext. Idempotent. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try { this.micNode?.port.postMessage({ type: "stop" }); } catch { /* ignore */ }
    try { this.playerNode?.port.postMessage({ type: "stop" }); } catch { /* ignore */ }
    for (const n of [this.source, this.micNode, this.sink, this.playerNode]) {
      try { n?.disconnect(); } catch { /* ignore */ }
    }
    if (this.micNode) this.micNode.port.onmessage = null;
    if (this.playerNode) this.playerNode.port.onmessage = null;
    this.stream.getTracks().forEach((t) => t.stop());
    if (this.ctx.state !== "closed") await this.ctx.close().catch(() => undefined);
  }

  private setBusy(b: boolean): void {
    if (this.busy === b) return;
    this.busy = b;
    this.handlers.onPlayerBusy(b);
  }
}

/** For callers that fail before an engine exists. */
export async function releaseAudio(ctx: AudioContext | null, stream: MediaStream | null): Promise<void> {
  stream?.getTracks().forEach((t) => t.stop());
  if (ctx && ctx.state !== "closed") await ctx.close().catch(() => undefined);
}
