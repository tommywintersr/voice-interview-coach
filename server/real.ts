// Real interviews from recordings: shared constants (docs/plans/real-interview-lessons.md, Gate review G5, G6, G11–G16).
// File names in the session folder, fixed user-facing messages, and a small error type whose message is always one of
// REAL_MSG. Raw error text from ffmpeg, whisper or the diarizer is never copied into a RealError (G5).
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.ts";
import { HttpError } from "./store.ts";
import { SESSION_ID_RE } from "./types.ts";

// ---------- files in data/sessions/<id>/ ----------
export const REAL_UPLOAD_TMP = "real.upload.tmp";        // the uploaded bytes; deleted once audio.m4a exists
export const REAL_DECODE_TMP = "real.decode.wav.tmp";    // ffmpeg's first 16 kHz decode (1 or 2 channels)
export const REAL_MONO_WAV = "real.16k.wav";             // mono 16 kHz, kept until real_raw.json is written
export const REAL_CH_WAVS = ["real.ch0.wav", "real.ch1.wav"] as const;
export const REAL_OPTS = "real.opts.json";               // { channel_split } from the upload (RealSpec has no field for it)
export const REAL_M4A_TMP = "real.m4a.tmp";
export const REAL_ALL_WAVS = [REAL_MONO_WAV, ...REAL_CH_WAVS] as const;

// ---------- limits ----------
export const REAL_MIN_MS = 60_000;                       // G12: under a minute is refused
export const REAL_MAX_MS = 3 * 3600_000;                 // G12: over three hours is refused
export const REAL_META_MAX_BYTES = 4096;                 // G11: X-Real-Meta JSON
export const REAL_TOPIC = "Real interview";              // SetupInput needs a job or a topic; company-only uploads get this
export const REAL_LENGTH_MIN = 30;                       // SetupInput.length_min; unused for a real session (no call)
export const MANUAL_PAUSE_MS = 1000;                     // G13 manual mode: blocks split at pauses of 1.0 s or more
export const SAMPLE_CHARS = 200;                         // G16 sample text cut
export const GUESS_MIN_WORDS = 25;                       // G16 guess: answer-shaped turns

// ---------- fixed user messages (G5) ----------
export const REAL_MSG = {
  consent: "Tick both boxes: everyone knew it was recorded, and the transcript goes to Claude.",
  claudeConsent: "Confirm that the transcript goes to Claude to write notes.",
  badMeta: "The upload details could not be read.",
  textType: "Upload an audio or video file.",
  transcriptType: "Upload a .vtt, .srt or .txt transcript.",
  noFfmpeg: "Install ffmpeg to import a recording.",
  noTranscriber: "Install whisper-cpp and its speech model to import a recording.",
  tooLarge: "The recording is larger than 512 MB.",
  diskFull: "Not enough free disk space to import this recording.",
  uploadFailed: "The upload did not finish. Try again.",
  empty: "The uploaded file is empty.",
  format: "This file could not be read as audio.",
  tooShort: "The recording is shorter than a minute.",
  tooLong: "The recording is longer than 3 hours.",
  uploadAgain: "Upload the recording again.",
  transcribe: "Transcribing the recording failed. Try again.",
  noSpeech: "No speech was found in the recording.",
  interrupted: "The import was interrupted. Try again.",
  internal: "Importing the recording failed. Try again.",
  notesNotBuilt: "Notes for real interviews are not built yet.",
} as const;
export type RealMsg = (typeof REAL_MSG)[keyof typeof REAL_MSG];

export class RealError extends Error {
  constructor(public reason: string, public userMessage: RealMsg) {
    super(userMessage);
    this.name = "RealError";
  }
}

/** Anything thrown during an import, mapped to a RealError with a fixed message. Never reads e.message. */
export function asRealError(e: unknown, signal?: AbortSignal): RealError {
  if (e instanceof RealError) return signal?.aborted ? new RealError("aborted", REAL_MSG.interrupted) : e;
  if (signal?.aborted) return new RealError("aborted", REAL_MSG.interrupted);
  const code = e && typeof e === "object" ? (e as { code?: unknown }).code : undefined;
  if (code === "ENOSPC") return new RealError("disk_full", REAL_MSG.diskFull);
  return new RealError("internal", REAL_MSG.internal);
}

// ---------- paths ----------
export function realDir(id: string): string {
  if (!SESSION_ID_RE.test(id)) throw new HttpError(400, "bad_id", "Invalid session id.");
  return path.join(config.dataDir, "sessions", id);
}

export function unlinkQuiet(p: string): void {
  try { fs.unlinkSync(p); } catch { /* absent */ }
}

export function fileExists(p: string): boolean {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

export interface RealOpts { channel_split: boolean }
export function writeRealOpts(id: string, o: RealOpts): void {
  fs.writeFileSync(path.join(realDir(id), REAL_OPTS), JSON.stringify({ channel_split: !!o.channel_split }), "utf8");
}
export function readRealOpts(id: string): RealOpts {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(realDir(id), REAL_OPTS), "utf8")) as { channel_split?: unknown };
    return { channel_split: j.channel_split === true };
  } catch {
    return { channel_split: false };
  }
}

/** Deletes the 16 kHz WAVs (after real_raw.json is written, G12). */
export function deleteRealWavs(dir: string): void {
  for (const n of [...REAL_ALL_WAVS, REAL_DECODE_TMP]) unlinkQuiet(path.join(dir, n));
}

/** First n bytes of a file. */
export function readHead(file: string, n: number): Buffer {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(n);
    const got = fs.readSync(fd, buf, 0, n, 0);
    return buf.subarray(0, got);
  } finally {
    fs.closeSync(fd);
  }
}
