// Audio preparation for uploaded real interviews (docs/plans/real-interview-lessons.md, Gate review G12).
// ffmpeg decodes the upload to a 16 kHz PCM WAV (up to two channels), writes the player file audio.m4a, and leaves the
// WAV(s) the transcriber reads. Uses its own child-process wrapper with a signal and a timeout; stdout and stderr of
// every child are ignored, never stored, logged or shown (G5). Does not edit audio.ts; imports its exported helpers.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { findFfmpeg, parseWavHeader, wavDurationMs } from "./audio.ts";
import {
  REAL_CH_WAVS, REAL_DECODE_TMP, REAL_M4A_TMP, REAL_MAX_MS, REAL_MIN_MS, REAL_MONO_WAV, REAL_MSG, REAL_UPLOAD_TMP,
  RealError, fileExists, readHead, unlinkQuiet,
} from "./real.ts";

// ---------- child processes ----------
export interface RunOpts { signal: AbortSignal; timeoutMs: number; env?: NodeJS.ProcessEnv }
/** Runs a tool with no shell and no captured output. Resolves on exit 0; rejects with a bare Error (no child text). */
export function runTool(bin: string, args: string[], o: RunOpts): Promise<void> {
  return new Promise((resolve, reject) => {
    if (o.signal.aborted) return reject(new Error("aborted"));
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(bin, args, { stdio: "ignore", env: o.env ?? process.env });
    } catch {
      return reject(new Error("spawn_failed"));
    }
    let settled = false;
    const finish = (err: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      o.signal.removeEventListener("abort", onAbort);
      if (err) reject(err); else resolve();
    };
    const kill = () => { try { child.kill("SIGKILL"); } catch { /* gone */ } };
    const onAbort = () => { kill(); finish(new Error("aborted")); };
    const timer = setTimeout(() => { kill(); finish(new Error("timeout")); }, Math.max(1000, o.timeoutMs));
    o.signal.addEventListener("abort", onAbort, { once: true });
    child.on("error", () => finish(new Error("spawn_failed")));
    child.on("exit", (code) => finish(code === 0 ? null : new Error("exit")));
  });
}

// ---------- interface ----------
export interface PreparedAudio {
  channels: number;                // channels in the decode (1 or 2)
  duration_ms: number;
  wavs: string[];                  // absolute paths: [real.16k.wav] or [real.ch0.wav, real.ch1.wav]
  m4a_bytes: number;
  reused: boolean;                 // WAVs from an earlier, interrupted run were reused
}
export interface AudioPrep {
  name: string;
  available(): Promise<boolean>;
  /** Leaves audio.m4a and the WAV(s) in `dir`; deletes the upload once audio.m4a exists. */
  prepare(dir: string, o: { channelSplit: boolean; signal: AbortSignal }): Promise<PreparedAudio>;
}

/** max(3 min, 0.5 x duration) (G12). */
export function ffmpegTimeoutMs(durationMs: number): number {
  return Math.max(180_000, Math.round(0.5 * durationMs));
}
const FIRST_DECODE_TIMEOUT_MS = 15 * 60_000;   // duration unknown before the first decode; a 3 h file decodes in ~2 min

function wavInfo(file: string): { channels: number; duration_ms: number } | null {
  try {
    const h = parseWavHeader(readHead(file, 64 * 1024));
    if (!h || h.channels < 1) return null;
    return { channels: h.channels, duration_ms: wavDurationMs(h, fs.statSync(file).size) };
  } catch {
    return null;
  }
}

function checkDuration(ms: number): void {
  if (ms < REAL_MIN_MS) throw new RealError("too_short", REAL_MSG.tooShort);
  if (ms > REAL_MAX_MS) throw new RealError("too_long", REAL_MSG.tooLong);
}

const PCM = ["-ar", "16000", "-c:a", "pcm_s16le", "-f", "wav"];

export class FfmpegAudioPrep implements AudioPrep {
  name = "ffmpeg";
  constructor(private bin?: string | null) {}

  private async ffmpeg(): Promise<string> {
    const b = this.bin === undefined ? await findFfmpeg() : this.bin;
    if (!b) throw new RealError("no_ffmpeg", REAL_MSG.noFfmpeg);
    return b;
  }

  async available(): Promise<boolean> {
    try { await this.ffmpeg(); return true; } catch { return false; }
  }

  async prepare(dir: string, o: { channelSplit: boolean; signal: AbortSignal }): Promise<PreparedAudio> {
    const p = (n: string) => path.join(dir, n);
    const m4a = p("audio.m4a");
    const upload = p(REAL_UPLOAD_TMP);
    const wantSplit = o.channelSplit;

    // Retry: reuse WAVs an interrupted run left, when the player file is already there.
    if (fileExists(m4a)) {
      const ch = REAL_CH_WAVS.map(p);
      const pick = wantSplit && ch.every(fileExists) ? ch : fileExists(p(REAL_MONO_WAV)) ? [p(REAL_MONO_WAV)] : null;
      const info = pick ? wavInfo(pick[0]) : null;
      if (pick && info) {
        unlinkQuiet(upload);
        return { channels: pick.length, duration_ms: info.duration_ms, wavs: pick, m4a_bytes: fs.statSync(m4a).size, reused: true };
      }
    }

    const src = fileExists(upload) ? upload : fileExists(m4a) ? m4a : null;
    if (!src) throw new RealError("no_source", REAL_MSG.uploadAgain);
    const bin = await this.ffmpeg();
    const run = (args: string[], timeoutMs: number) =>
      runTool(bin, ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args], { signal: o.signal, timeoutMs })
        .catch(() => { throw new RealError(o.signal.aborted ? "aborted" : "ffmpeg_failed", o.signal.aborted ? REAL_MSG.interrupted : REAL_MSG.format); });

    const decoded = p(REAL_DECODE_TMP);
    unlinkQuiet(decoded);
    try {
      // 1. decode: 16 kHz PCM, mono or stereo kept as is (more channels are folded to stereo).
      await run(["-vn", "-i", src, "-af", "aformat=channel_layouts=mono|stereo", ...PCM, decoded], FIRST_DECODE_TIMEOUT_MS);
      const info = wavInfo(decoded);
      if (!info || info.channels > 2) throw new RealError("bad_format", REAL_MSG.format);
      checkDuration(info.duration_ms);
      const tmo = ffmpegTimeoutMs(info.duration_ms);

      // 2. player file (skipped on a retry from audio.m4a)
      if (src !== m4a) {
        const tmp = p(REAL_M4A_TMP);
        unlinkQuiet(tmp);
        await run(["-vn", "-i", src, "-ac", "1", "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", "-f", "mp4", tmp], tmo);
        if (!(fs.statSync(tmp).size > 0)) throw new RealError("encode_empty", REAL_MSG.format);
        fs.renameSync(tmp, m4a);
      }
      unlinkQuiet(upload);

      // 3. transcriber input
      let wavs: string[];
      if (wantSplit && info.channels === 2) {
        const [c0, c1] = REAL_CH_WAVS.map(p);
        await run(["-i", decoded, "-af", "pan=mono|c0=c0", ...PCM, c0], tmo);
        await run(["-i", decoded, "-af", "pan=mono|c0=c1", ...PCM, c1], tmo);
        wavs = [c0, c1];
      } else if (info.channels === 2) {
        await run(["-i", decoded, "-ac", "1", ...PCM, p(REAL_MONO_WAV)], tmo);
        wavs = [p(REAL_MONO_WAV)];
      } else {
        fs.renameSync(decoded, p(REAL_MONO_WAV));
        wavs = [p(REAL_MONO_WAV)];
      }
      return { channels: info.channels, duration_ms: info.duration_ms, wavs, m4a_bytes: fs.statSync(m4a).size, reused: false };
    } finally {
      unlinkQuiet(decoded);
      unlinkQuiet(p(REAL_M4A_TMP));
    }
  }
}
