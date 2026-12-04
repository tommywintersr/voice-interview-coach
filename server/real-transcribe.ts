// Speech to text for uploaded real interviews (docs/plans/real-interview-lessons.md, Gate review G13, G17).
// WhisperCli runs whisper.cpp's `whisper-cli` locally; FixtureTranscriber reads JSON for the checks.
// The transcript text never reaches a log line; whisper's console output is ignored (G5).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { config } from "./config.ts";
import { runTool } from "./real-audio.ts";
import { unlinkQuiet } from "./real.ts";

/** G17: whisper tends to drop "um"/"uh". Only the owner's Step 0 flips this. */
export const REAL_FILLERS_RELIABLE = false;

export interface RawWord { start_ms: number; end_ms: number; text: string }
export interface RawSegment { start_ms: number; end_ms: number; text: string; words: RawWord[] }
export interface Transcriber {
  name: string; model: string; available(): Promise<boolean>;
  transcribe(wavPath: string, o: { signal: AbortSignal; timeoutMs: number }): Promise<RawSegment[]>;
}

/** max(10 min, 1.5 x duration) (G13). */
export function whisperTimeoutMs(durationMs: number): number {
  return Math.max(600_000, Math.round(1.5 * durationMs));
}

// ---------- whisper.cpp full JSON (-ojf) ----------
const SPECIAL_TOKEN_RE = /^\s*(\[_[A-Z]+_?\d*\]|<\|[^|]*\|>|\[_[^\]]*\])\s*$/;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Pure: whisper-cli -ojf output → segments with word timings (words from tokens; special tokens skipped). */
export function parseWhisperJson(j: unknown): RawSegment[] {
  const list = j && typeof j === "object" ? (j as { transcription?: unknown }).transcription : null;
  if (!Array.isArray(list)) return [];
  const out: RawSegment[] = [];
  for (const seg of list) {
    if (!seg || typeof seg !== "object") continue;
    const s = seg as { offsets?: { from?: unknown; to?: unknown }; text?: unknown; tokens?: unknown };
    const text = typeof s.text === "string" ? s.text.replace(/\s+/g, " ").trim() : "";
    const from = num(s.offsets?.from);
    const to = num(s.offsets?.to);
    if (!text || from === null || to === null) continue;
    const words: RawWord[] = [];
    if (Array.isArray(s.tokens)) {
      for (const tk of s.tokens) {
        if (!tk || typeof tk !== "object") continue;
        const t = tk as { text?: unknown; offsets?: { from?: unknown; to?: unknown } };
        if (typeof t.text !== "string" || !t.text || SPECIAL_TOKEN_RE.test(t.text)) continue;
        const a = num(t.offsets?.from);
        const b = num(t.offsets?.to);
        if (a === null || b === null) continue;
        const startsWord = /^\s/.test(t.text) || words.length === 0;
        const piece = t.text.replace(/\s+/g, "");
        if (!piece) continue;
        if (startsWord) words.push({ start_ms: a, end_ms: Math.max(a, b), text: piece });
        else {
          const w = words[words.length - 1];
          w.text += piece;
          w.end_ms = Math.max(w.end_ms, b);
        }
      }
    }
    // Segment bounds from the first and last word when they are sane, else whisper's segment offsets.
    let start = from;
    let end = Math.max(from, to);
    if (words.length) {
      const ws = words[0].start_ms;
      const we = words[words.length - 1].end_ms;
      if (ws >= from - 1000 && we <= to + 1000 && we > ws) { start = ws; end = we; }
    }
    out.push({ start_ms: start, end_ms: end, text, words });
  }
  return out.sort((a, b) => a.start_ms - b.start_ms);
}

// ---------- WhisperCli ----------
function probe(bin: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      execFile(bin, ["--help"], { timeout: 10_000, maxBuffer: 4 << 20 }, (err) => resolve(!err));
    } catch {
      resolve(false);
    }
  });
}
let whisperLookup: Promise<string | null> | null = null;
/** WHISPER_CLI_PATH, `whisper-cli` on PATH, /opt/homebrew/bin/whisper-cli (once per process). */
export function findWhisperCli(): Promise<string | null> {
  if (!whisperLookup) {
    whisperLookup = (async () => {
      const cands = [process.env.WHISPER_CLI_PATH?.trim(), "whisper-cli", "/opt/homebrew/bin/whisper-cli"];
      for (const c of cands) if (c && (await probe(c))) return c;
      return null;
    })();
  }
  return whisperLookup;
}
export function whisperModelPath(): string {
  return process.env.WHISPER_MODEL_PATH?.trim() || path.join(config.dataDir, "models", "ggml-small.en.bin");
}

export class WhisperCli implements Transcriber {
  name = "whisper.cpp";
  get model(): string { return path.basename(whisperModelPath()).replace(/^ggml-|\.bin$/g, ""); }

  async available(): Promise<boolean> {
    try {
      if (!fs.statSync(whisperModelPath()).isFile()) return false;
    } catch {
      return false;
    }
    return (await findWhisperCli()) !== null;
  }

  async transcribe(wavPath: string, o: { signal: AbortSignal; timeoutMs: number }): Promise<RawSegment[]> {
    const bin = await findWhisperCli();
    if (!bin) throw new Error("no_transcriber");
    const base = wavPath.replace(/\.wav$/, "") + ".whisper";
    const json = `${base}.json`;
    unlinkQuiet(json);
    const threads = String(Math.max(1, Math.min(8, os.availableParallelism?.() ?? os.cpus().length)));
    try {
      await runTool(bin, ["-m", whisperModelPath(), "-f", wavPath, "-l", "en", "-t", threads, "-oj", "-ojf", "-of", base, "-np"], o);
      const raw = JSON.parse(fs.readFileSync(json, "utf8")) as unknown;
      return parseWhisperJson(raw);
    } finally {
      unlinkQuiet(json);
    }
  }
}

// ---------- fixtures (checks) ----------
/** Reads RawSegment[] JSON. `files` maps a WAV basename (or "*") to a fixture path. */
export class FixtureTranscriber implements Transcriber {
  name = "fixture";
  model = "fixture";
  calls: string[] = [];
  constructor(private files: Record<string, string>) {}
  async available(): Promise<boolean> { return true; }
  async transcribe(wavPath: string): Promise<RawSegment[]> {
    const key = path.basename(wavPath);
    this.calls.push(key);
    const f = this.files[key] ?? this.files["*"];
    if (!f) throw new Error("no_fixture");
    return JSON.parse(fs.readFileSync(f, "utf8")) as RawSegment[];
  }
}
