// Local call recording (docs/plans/audio.md; "## Gate review" wins over the body).
// Copies Phonic's server-side recording into data/sessions/<id>/ and nowhere else.
// Hygiene rules: the presigned URL lives in local variables only. It is never stored, returned, logged
// or put in an error message. The download carries no Authorization header and no cookies.
// Raw fetch/undici/ffmpeg error text is never copied anywhere: it can hold the host or the query.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { Readable, Transform } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { execFile } from "node:child_process";
import { config } from "./config.ts";
import { getSession, HttpError, updateSession } from "./store.ts";
import { phonicClient, toPhonicApiError } from "./phonic.ts";
import { SESSION_ID_RE, type Session, type SessionAudio, type SessionMode } from "./types.ts";

// ---------- constants ----------
export const MAX_BYTES = 512 * 1024 * 1024;
export const MAX_WAV_FALLBACK_BYTES = 200 * 1024 * 1024;
export const MIN_FREE_BYTES = 1024 * 1024 * 1024;
export const LINK_TOLERANCE_MS = 2000;
const POLL_INTERVAL_MS = 5000;
const POLL_TOTAL_MS = 180_000;
const TRANSCODE_TIMEOUT_MS = 180_000;
// Step 0 (2026-11-26): web recordings start at conversation.started_at (assistant onsets +0.08..+0.15 s,
// no drift over 13.5 min). Phone values are unverified until the first phone session.
export const T0_ADJUST_MS: Record<SessionMode, number> = { web: 0, call_me: 0, call_in: 0 };

const FINAL_NAMES = ["audio.m4a", "audio.wav"] as const;
const TMP_DOWNLOAD = "audio.download.tmp";
const TMP_WAV = "audio.wav.tmp";
const TMP_M4A = "audio.m4a.tmp";

// ---------- fixed user messages ----------
export const MSG = {
  network: "Couldn't download the recording from Phonic.",
  gone: "This call is no longer on Phonic.",
  deletedOnPhonic: "Phonic no longer has this recording.",
  format: "Phonic sent a recording in a format this app can't read.",
  size: "The recording is larger than 512 MB, so it wasn't saved.",
  ffmpeg: "Install ffmpeg to keep this recording.",
  disk: "Not enough free disk space to save the recording.",
  noUrl: "Phonic has no recording ready for this call yet. Try again later.",
  interrupted: "Saving the recording was interrupted. Try again.",
  phonicDeleted: "This call was deleted from Phonic before the recording was saved.",
  internal: "Saving the recording failed. Try again.",
} as const;

export class CaptureError extends Error {
  constructor(public reason: string, public userMessage: string, public state: "failed" | "unavailable" = "failed") {
    super(userMessage);
    this.name = "CaptureError";
  }
}

// ---------- switch ----------
export function audioEnabled(): boolean {
  return process.env.KEEP_CALL_AUDIO !== "0";
}

// ---------- WAV header (pure) ----------
export interface WavHeader {
  format: number;        // 1 PCM, 3 float, 6 A-law, 7 µ-law (WAVE_FORMAT_EXTENSIBLE resolved to its sub-format)
  channels: number;
  sampleRate: number;
  byteRate: number;
  dataOffset: number;
  dataBytes: number | null; // null when the header says 0 or 0xFFFFFFFF (streamed); use the file length
}

export function parseWavHeader(buf: Buffer): WavHeader | null {
  if (buf.length < 12) return null;
  if (buf.toString("latin1", 0, 4) !== "RIFF" || buf.toString("latin1", 8, 12) !== "WAVE") return null;
  let off = 12;
  let fmt: Omit<WavHeader, "dataOffset" | "dataBytes"> | null = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString("latin1", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === "fmt ") {
      if (size < 16 || off + 8 + 16 > buf.length) return null;
      let format = buf.readUInt16LE(off + 8);
      if (format === 0xfffe && size >= 40 && off + 8 + 26 <= buf.length) format = buf.readUInt16LE(off + 8 + 24);
      fmt = {
        format,
        channels: buf.readUInt16LE(off + 10),
        sampleRate: buf.readUInt32LE(off + 12),
        byteRate: buf.readUInt32LE(off + 16),
      };
    } else if (id === "data") {
      if (!fmt) return null;
      return { ...fmt, dataOffset: off + 8, dataBytes: size === 0 || size === 0xffffffff ? null : size };
    }
    if (size === 0xffffffff) return null;
    off += 8 + size + (size & 1);
  }
  return null;
}

export function wavDurationMs(h: WavHeader, fileBytes: number): number {
  if (!(h.byteRate > 0)) return 0;
  const avail = Math.max(0, fileBytes - h.dataOffset);
  const bytes = h.dataBytes === null ? avail : Math.min(h.dataBytes, avail);
  return Math.round((bytes / h.byteRate) * 1000);
}

// ---------- ffmpeg lookup (once per process) ----------
let ffmpegLookup: Promise<string | null> | null = null;
function probeBin(p: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      execFile(p, ["-version"], { timeout: 10_000 }, (err) => resolve(!err));
    } catch {
      resolve(false);
    }
  });
}
export function findFfmpeg(): Promise<string | null> {
  if (!ffmpegLookup) {
    ffmpegLookup = (async () => {
      const cands = [process.env.FFMPEG_PATH?.trim(), "ffmpeg", "/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"];
      for (const c of cands) if (c && (await probeBin(c))) return c;
      return null;
    })();
  }
  return ffmpegLookup;
}

// ---------- capture core (pure IO on one directory) ----------
export interface CaptureResult {
  file: "audio.m4a" | "audio.wav";
  mime: string;
  bytes: number;
  duration_ms: number;
  channels: number;
  sample_rate: number;
  dl_ms: number;
  tx_ms: number;
}
export interface CaptureOpts {
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
  ffmpeg?: string | null;            // undefined: look it up; null: none
  maxBytes?: number;
  maxWavFallbackBytes?: number;
  minFreeBytes?: number;
  refreshUrl?: () => Promise<string>; // one fresh link after a 401/403/404 on the download
  commit?: () => boolean;            // checked right before the final rename (session still exists)
}

function unlinkQuiet(p: string): void {
  try { fs.unlinkSync(p); } catch { /* absent */ }
}
function cleanupTmp(dir: string): void {
  for (const n of [TMP_DOWNLOAD, TMP_WAV, TMP_M4A]) unlinkQuiet(path.join(dir, n));
}

function capBytes(max: number): Transform {
  let n = 0;
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      n += chunk.length;
      if (n > max) cb(new CaptureError("too_large", MSG.size));
      else cb(null, chunk);
    },
  });
}

function readHead(file: string, n: number): Buffer {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(n);
    const got = fs.readSync(fd, buf, 0, n, 0);
    return buf.subarray(0, got);
  } finally {
    fs.closeSync(fd);
  }
}

function runFfmpeg(bin: string, args: string[], signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    // stderr is never logged or surfaced.
    execFile(bin, args, { timeout: TRANSCODE_TIMEOUT_MS, signal, maxBuffer: 1024 * 1024 }, (err) => {
      if (err) reject(new CaptureError(signal.aborted ? "aborted" : "transcode_failed", MSG.internal));
      else resolve();
    });
  });
}

/** Map anything thrown inside a capture to a CaptureError with a fixed message. Never reads e.message. */
function asCaptureError(e: unknown, signal: AbortSignal): CaptureError {
  if (e instanceof CaptureError) return signal.aborted && e.reason !== "too_large" ? new CaptureError("aborted", MSG.interrupted) : e;
  if (signal.aborted) return new CaptureError("aborted", MSG.interrupted);
  const code = e && typeof e === "object" ? (e as { code?: unknown }).code : undefined;
  if (code === "ENOSPC") return new CaptureError("disk_full", MSG.disk);
  if (code === "ENOENT") return new CaptureError("session_gone", MSG.internal);
  const name = e && typeof e === "object" ? (e as { name?: unknown }).name : undefined;
  if (name === "TypeError" || name === "AbortError" || name === "TimeoutError") return new CaptureError("network", MSG.network);
  return new CaptureError("internal", MSG.internal);
}

async function download(
  url: string, dest: string, opts: CaptureOpts, maxBytes: number,
): Promise<{ status: number }> {
  let u: URL;
  try { u = new URL(url); } catch { throw new CaptureError("bad_url", MSG.network); }
  if (u.protocol !== "https:") throw new CaptureError("bad_url", MSG.network);
  const f = opts.fetchImpl ?? fetch;
  let res: Response;
  try {
    // No headers at all: the API key must never reach the storage host. Node's fetch sends no cookies.
    res = await f(u.href, { signal: opts.signal, redirect: "follow", credentials: "omit" });
  } catch (e) {
    throw asCaptureError(e, opts.signal);
  }
  let finalProto = "https:";
  try { finalProto = new URL(res.url || u.href).protocol; } catch { finalProto = ""; }
  if (finalProto !== "https:") {
    try { await res.body?.cancel(); } catch { /* ignore */ }
    throw new CaptureError("bad_redirect", MSG.network);
  }
  if (!res.ok) {
    try { await res.body?.cancel(); } catch { /* ignore */ }
    return { status: res.status };
  }
  const cl = Number(res.headers.get("content-length"));
  if (Number.isFinite(cl) && cl > maxBytes) {
    try { await res.body?.cancel(); } catch { /* ignore */ }
    throw new CaptureError("too_large", MSG.size);
  }
  if (!res.body) throw new CaptureError("empty_body", MSG.format);
  // "wx": fails if the session folder is gone (never recreated) or a stale temp file exists.
  const out = fs.createWriteStream(dest, { flags: "wx" });
  await pipeline(Readable.fromWeb(res.body as unknown as NodeReadableStream<Uint8Array>), capBytes(maxBytes), out, { signal: opts.signal });
  return { status: res.status };
}

/**
 * Download, sniff, gunzip, validate and transcode into `dir`. Leaves exactly one of audio.m4a / audio.wav
 * on success and no temp files on any outcome.
 */
export async function captureToDir(dir: string, url: string, opts: CaptureOpts): Promise<CaptureResult> {
  const maxBytes = opts.maxBytes ?? MAX_BYTES;
  const maxWav = opts.maxWavFallbackBytes ?? MAX_WAV_FALLBACK_BYTES;
  const dl = path.join(dir, TMP_DOWNLOAD);
  const wavTmp = path.join(dir, TMP_WAV);
  const m4aTmp = path.join(dir, TMP_M4A);
  try {
    if (!fs.statSync(dir).isDirectory()) throw new CaptureError("session_gone", MSG.internal);
    cleanupTmp(dir);
    const minFree = opts.minFreeBytes ?? MIN_FREE_BYTES;
    if (minFree > 0) {
      const st = fs.statfsSync(dir);
      if (Number(st.bavail) * Number(st.bsize) < minFree) throw new CaptureError("disk_full", MSG.disk);
    }

    // 1. download (one fresh link after a rejected one)
    const tDl = Date.now();
    let r = await download(url, dl, opts, maxBytes);
    if ((r.status === 401 || r.status === 403 || r.status === 404) && opts.refreshUrl) {
      cleanupTmp(dir);
      let fresh: string;
      try { fresh = await opts.refreshUrl(); } catch (e) { throw asCaptureError(e, opts.signal); }
      r = await download(fresh, dl, opts, maxBytes);
    }
    if (r.status < 200 || r.status >= 300) {
      throw r.status === 404 ? new CaptureError("link_404", MSG.network) : new CaptureError(`http_${r.status}`, MSG.network);
    }
    const dlMs = Date.now() - tDl;

    // 2. sniff: gzip or RIFF (headers are not trusted; undici may already have decoded Content-Encoding)
    const head4 = readHead(dl, 4);
    if (head4.length >= 2 && head4[0] === 0x1f && head4[1] === 0x8b) {
      await pipeline(fs.createReadStream(dl), zlib.createGunzip(), capBytes(maxBytes), fs.createWriteStream(wavTmp, { flags: "wx" }), { signal: opts.signal });
      unlinkQuiet(dl);
    } else {
      fs.renameSync(dl, wavTmp);
    }

    // 3. validate
    const wavBytes = fs.statSync(wavTmp).size;
    const h = parseWavHeader(readHead(wavTmp, 64 * 1024));
    if (!h || h.channels < 1 || h.channels > 2 || h.sampleRate < 8000 || h.sampleRate > 48000) {
      throw new CaptureError("bad_format", MSG.format);
    }
    const durationMs = wavDurationMs(h, wavBytes);
    if (durationMs < 1000) throw new CaptureError("too_short", MSG.format);

    // 4. transcode to mono 44.1 kHz AAC, or keep a small PCM WAV
    const bin = opts.ffmpeg === undefined ? await findFfmpeg() : opts.ffmpeg;
    const tTx = Date.now();
    let file: CaptureResult["file"] | null = null;
    let src = wavTmp;
    if (bin) {
      try {
        await runFfmpeg(bin, [
          "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i", wavTmp,
          "-ac", "1", "-ar", "44100", "-c:a", "aac", "-b:a", "48k", "-movflags", "+faststart", "-f", "mp4", m4aTmp,
        ], opts.signal);
        if (fs.statSync(m4aTmp).size > 0) { file = "audio.m4a"; src = m4aTmp; }
      } catch (e) {
        if (opts.signal.aborted) throw e;
        unlinkQuiet(m4aTmp);
      }
    }
    if (!file) {
      if (h.format !== 1 || wavBytes > maxWav) throw new CaptureError(bin ? "transcode_failed" : "no_ffmpeg", MSG.ffmpeg);
      file = "audio.wav";
      src = wavTmp;
    }
    const txMs = Date.now() - tTx;

    // 5. final rename, only if the session still exists
    if (opts.signal.aborted) throw new CaptureError("aborted", MSG.interrupted);
    if (opts.commit && !opts.commit()) throw new CaptureError("session_gone", MSG.internal);
    const finalPath = path.join(dir, file);
    fs.renameSync(src, finalPath);
    for (const other of FINAL_NAMES) if (other !== file) unlinkQuiet(path.join(dir, other));
    cleanupTmp(dir);
    return {
      file,
      mime: mimeFor(file),
      bytes: fs.statSync(finalPath).size,
      duration_ms: durationMs,
      channels: h.channels,
      sample_rate: h.sampleRate,
      dl_ms: dlMs,
      tx_ms: txMs,
    };
  } catch (e) {
    cleanupTmp(dir);
    throw asCaptureError(e, opts.signal);
  }
}

function mimeFor(file: "audio.m4a" | "audio.wav"): string {
  return file === "audio.m4a" ? "audio/mp4" : "audio/wav";
}

// ---------- session-level capture ----------
const EMPTY: SessionAudio = { state: "pending", file: null, bytes: null, duration_ms: null, t0: null, saved_at: null, message: null };
const running = new Map<string, { ctrl: AbortController; done: Promise<void> }>();

function sessionDir(id: string): string {
  if (!SESSION_ID_RE.test(id)) throw new HttpError(400, "bad_id", "Invalid session id.");
  return path.join(config.dataDir, "sessions", id);
}

function writeAudio(id: string, audio: SessionAudio | null): void {
  try {
    if (getSession(id)) updateSession(id, { audio });
  } catch { /* session deleted meanwhile */ }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() { clearTimeout(t); signal.removeEventListener("abort", done); resolve(); }
    signal.addEventListener("abort", done, { once: true });
  });
}

interface ConvInfo { url: string; startedAt: string | null; expectedMs: number | null }

async function getConvOnce(convId: string, signal: AbortSignal): Promise<{ info: ConvInfo | null }> {
  let conv: Record<string, unknown>;
  try {
    const res = await phonicClient().conversations.get(
      convId, { audio_container: "wav" }, { maxRetries: 1, timeoutInSeconds: 30, abortSignal: signal },
    );
    conv = res.conversation as unknown as Record<string, unknown>;
  } catch (e) {
    if (signal.aborted) throw new CaptureError("aborted", MSG.interrupted);
    const pe = toPhonicApiError(e);
    if (pe.status === 404) throw new CaptureError("phonic_404", MSG.gone, "unavailable");
    throw new CaptureError(`phonic_${pe.status || pe.code || "error"}`, pe.userMessage);
  }
  const del = conv.deletion_info as { audio_recordings_deleted_at?: unknown } | null | undefined;
  if (del && del.audio_recordings_deleted_at) throw new CaptureError("deleted_on_phonic", MSG.deletedOnPhonic, "unavailable");
  const url = typeof conv.audio_url === "string" && conv.audio_url ? conv.audio_url : null;
  if (!conv.ended_at || !url) return { info: null };
  const startedAt = typeof conv.started_at === "string" && Number.isFinite(Date.parse(conv.started_at)) ? conv.started_at : null;
  let expectedMs: number | null = typeof conv.duration_ms === "number" && conv.duration_ms > 0 ? conv.duration_ms : null;
  if (expectedMs === null && startedAt && typeof conv.ended_at === "string") {
    const d = Date.parse(conv.ended_at) - Date.parse(startedAt);
    expectedMs = Number.isFinite(d) && d > 0 ? d : null;
  }
  return { info: { url, startedAt, expectedMs } };
}

async function pollForUrl(convId: string, signal: AbortSignal): Promise<ConvInfo> {
  const deadline = Date.now() + POLL_TOTAL_MS;
  let lastErr: CaptureError | null = null;
  for (;;) {
    try {
      const { info } = await getConvOnce(convId, signal);
      if (info) return info;
      lastErr = null;
    } catch (e) {
      const ce = e instanceof CaptureError ? e : new CaptureError("internal", MSG.internal);
      if (ce.state === "unavailable" || ce.reason === "aborted") throw ce;
      if (/^phonic_(400|401|402|403)$/.test(ce.reason)) throw ce; // permanent
      lastErr = ce;
    }
    if (signal.aborted) throw new CaptureError("aborted", MSG.interrupted);
    if (Date.now() + POLL_INTERVAL_MS > deadline) throw lastErr ?? new CaptureError("no_audio_url", MSG.noUrl);
    await sleep(POLL_INTERVAL_MS, signal);
  }
}

async function run(id: string, signal: AbortSignal): Promise<void> {
  try {
    const s = getSession(id);
    if (!s?.conversation_id) throw new CaptureError("no_conversation", MSG.internal);
    const convId = s.conversation_id;
    const info = await pollForUrl(convId, signal);
    const dir = sessionDir(id);
    const r = await captureToDir(dir, info.url, {
      signal,
      refreshUrl: async () => {
        const again = await getConvOnce(convId, signal);
        if (!again.info) throw new CaptureError("no_audio_url", MSG.noUrl);
        return again.info.url;
      },
      commit: () => !signal.aborted && getSession(id) !== null,
    });
    // D6: link to turns only when the file length matches the conversation length.
    let t0: string | null = null;
    if (info.startedAt && info.expectedMs !== null && Math.abs(r.duration_ms - info.expectedMs) <= LINK_TOLERANCE_MS) {
      const adj = T0_ADJUST_MS[s.mode ?? "web"] ?? 0;
      t0 = new Date(Date.parse(info.startedAt) + adj).toISOString();
    }
    if (!getSession(id)) return;
    writeAudio(id, {
      state: "saved", file: r.file, bytes: r.bytes, duration_ms: r.duration_ms, t0,
      saved_at: new Date().toISOString(), message: null,
    });
    console.log(
      `audio saved ${id} bytes=${r.bytes} ms=${r.duration_ms} ch=${r.channels} hz=${r.sample_rate} fmt=${r.file === "audio.m4a" ? "m4a" : "wav"} linked=${t0 ? 1 : 0} dl_ms=${r.dl_ms} tx_ms=${r.tx_ms}`,
    );
  } catch (e) {
    const ce = asCaptureError(e, signal);
    if (!getSession(id)) return;
    writeAudio(id, { ...EMPTY, state: ce.state, message: ce.userMessage });
    if (ce.state === "unavailable") console.log(`audio unavailable ${id}`);
    else console.log(`audio failed ${id} reason=${ce.reason}`);
  }
}

function begin(id: string): SessionAudio {
  const pending: SessionAudio = { ...EMPTY };
  updateSession(id, { audio: pending });
  const ctrl = new AbortController();
  const entry = { ctrl, done: Promise.resolve() };
  running.set(id, entry);
  entry.done = run(id, ctrl.signal)
    .catch(() => undefined)
    .finally(() => { if (running.get(id) === entry) running.delete(id); });
  return pending;
}

/** Fire-and-forget, idempotent. Never throws. */
export function startCapture(id: string): void {
  try {
    if (!audioEnabled() || running.has(id)) return;
    const s = getSession(id);
    if (!s || !s.conversation_id || s.phonic_deleted) return;
    const st = s.audio?.state;
    if (st === "saved" || st === "unavailable") return;
    begin(id);
  } catch { /* never reaches the caller */ }
}

/** The manual route: same rules as startCapture, plus a retry from `unavailable` while Phonic still has the call. */
export function fetchNow(id: string): SessionAudio {
  const s = getSession(id);
  if (!s) throw new HttpError(404, "not_found", "Session not found.");
  if (!audioEnabled()) throw new HttpError(409, "recording_off", "Saving call recordings is turned off (KEEP_CALL_AUDIO=0).");
  if (!s.conversation_id) throw new HttpError(409, "no_conversation", "This session has no Phonic conversation.");
  if (s.phonic_deleted) throw new HttpError(409, "phonic_deleted", "This call was deleted from Phonic.");
  if (running.has(id)) return s.audio ?? { ...EMPTY };
  if (s.audio?.state === "saved") return s.audio;
  return begin(id);
}

/** Aborts an in-flight capture (fetch and ffmpeg) and waits for its cleanup. */
export async function cancelCapture(id: string): Promise<void> {
  const r = running.get(id);
  if (!r) return;
  r.ctrl.abort();
  await r.done;
}

/** Removes the local file only; a later manual fetch is still allowed. */
export function deleteAudio(id: string): void {
  const dir = sessionDir(id);
  for (const n of FINAL_NAMES) unlinkQuiet(path.join(dir, n));
  cleanupTmp(dir);
  if (getSession(id)) updateSession(id, { audio: null });
}

export function assertPhonicDeleteAllowed(s: Session, withoutAudio: boolean): void {
  if (withoutAudio || !audioEnabled()) return;
  const st = s.audio?.state;
  if (st === "saved" || st === "unavailable") return;
  if (st === "pending" || running.has(s.id)) {
    throw new HttpError(409, "audio_not_saved", "The recording is still being saved. Try again in a minute.");
  }
  throw new HttpError(409, "audio_not_saved", "The recording isn't saved on this computer yet.");
}

/** After a delete on Phonic: a record that is not saved can never be saved now. */
export function markPhonicDeleted(id: string): void {
  const s = getSession(id);
  if (!s || s.audio?.state === "saved") return;
  writeAudio(id, { ...EMPTY, state: "unavailable", message: MSG.phonicDeleted });
}

/** The saved file, or null. The name comes from a literal list, never from session.json as-is. */
export function audioFilePath(s: Session): { abs: string; mime: string; file: "audio.m4a" | "audio.wav" } | null {
  if (!SESSION_ID_RE.test(s.id) || s.audio?.state !== "saved") return null;
  let file: "audio.m4a" | "audio.wav";
  switch (s.audio.file) {
    case "audio.m4a": file = "audio.m4a"; break;
    case "audio.wav": file = "audio.wav"; break;
    default: return null;
  }
  const abs = path.join(config.dataDir, "sessions", s.id, file);
  try {
    if (!fs.statSync(abs).isFile()) return null;
  } catch {
    return null;
  }
  return { abs, mime: mimeFor(file), file };
}

/** pending -> failed, and leftover temp files removed. */
export function recoverOnBoot(): void {
  let names: string[] = [];
  try { names = fs.readdirSync(path.join(config.dataDir, "sessions")); } catch { return; }
  for (const n of names) {
    if (!SESSION_ID_RE.test(n)) continue;
    try {
      const dir = path.join(config.dataDir, "sessions", n);
      for (const f of fs.readdirSync(dir)) if (f.startsWith("audio.") && f.endsWith(".tmp")) unlinkQuiet(path.join(dir, f));
      const s = getSession(n);
      if (s?.audio?.state === "pending") writeAudio(n, { ...EMPTY, state: "failed", message: MSG.interrupted });
    } catch { /* skip this folder */ }
  }
}
