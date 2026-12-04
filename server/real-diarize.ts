// Speaker separation for uploaded real interviews (docs/plans/real-interview-lessons.md, Gate review G13).
// SherpaDiarizer never imports sherpa-onnx-node in the server process: it runs real-diarize-worker.ts in a child
// Node process. A missing package or model, a non-zero exit, a crash or a timeout all make diarize() throw a bare
// Error, which the import treats as "not available" (manual mode). The child's output is ignored (G5).
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { config } from "./config.ts";
import { runTool } from "./real-audio.ts";
import { unlinkQuiet } from "./real.ts";

export interface SpeakerSpan { start_ms: number; end_ms: number; speaker: number }
export interface Diarizer {
  name: "sherpa-onnx"; available(): Promise<boolean>;
  diarize(wavPath: string, o: { signal: AbortSignal; timeoutMs: number }): Promise<SpeakerSpan[]>;
}

/** max(5 min, duration) (G13). */
export function diarizeTimeoutMs(durationMs: number): number {
  return Math.max(300_000, Math.round(durationMs));
}

/** Pure: keeps well-formed spans only, sorted by start. */
export function cleanSpans(v: unknown): SpeakerSpan[] {
  if (!Array.isArray(v)) return [];
  const out: SpeakerSpan[] = [];
  for (const x of v) {
    if (!x || typeof x !== "object") continue;
    const { start_ms, end_ms, speaker } = x as Record<string, unknown>;
    if (typeof start_ms !== "number" || typeof end_ms !== "number" || typeof speaker !== "number") continue;
    if (!Number.isFinite(start_ms) || !Number.isFinite(end_ms) || !Number.isInteger(speaker) || speaker < 0 || end_ms <= start_ms) continue;
    out.push({ start_ms: Math.round(start_ms), end_ms: Math.round(end_ms), speaker });
  }
  return out.sort((a, b) => a.start_ms - b.start_ms);
}

const here = path.dirname(fileURLToPath(import.meta.url));
export const WORKER_PATH = path.join(here, "real-diarize-worker.ts");

export function sherpaModels(): { segmentation: string; embedding: string } {
  const d = path.join(config.dataDir, "models", "sherpa");
  return { segmentation: path.join(d, "segmentation.onnx"), embedding: path.join(d, "embedding.onnx") };
}

/**
 * Node flags that let the child run a .ts file. Under tsx (pnpm dev / server / check scripts) the parent's execArgv
 * already carries tsx's --require/--import hooks, so they are reused. Otherwise tsx's ESM loader is resolved from
 * node_modules and passed with --import; when that fails, Node 22.18+ type stripping still runs the worker (it uses
 * erasable syntax only).
 */
export function workerExecArgv(): string[] {
  const inherited = process.execArgv.filter((a) => !/^--(inspect|debug)/.test(a));
  if (inherited.some((a) => /tsx/.test(a))) return inherited;
  try {
    const req = createRequire(import.meta.url);
    return [...inherited, "--import", pathToFileURL(req.resolve("tsx/esm")).href];
  } catch {
    return inherited;
  }
}

function packagePresent(): boolean {
  try {
    createRequire(import.meta.url).resolve("sherpa-onnx-node");
    return true;
  } catch {
    return false;
  }
}

export class SherpaDiarizer implements Diarizer {
  name = "sherpa-onnx" as const;

  async available(): Promise<boolean> {
    try {
      const m = sherpaModels();
      return packagePresent() && fs.statSync(m.segmentation).isFile() && fs.statSync(m.embedding).isFile() && fs.statSync(WORKER_PATH).isFile();
    } catch {
      return false;
    }
  }

  async diarize(wavPath: string, o: { signal: AbortSignal; timeoutMs: number }): Promise<SpeakerSpan[]> {
    const out = wavPath.replace(/\.wav$/, "") + ".spans.json";
    unlinkQuiet(out);
    const m = sherpaModels();
    try {
      await runTool(process.execPath, [...workerExecArgv(), WORKER_PATH, wavPath, out, m.segmentation, m.embedding], o);
      return cleanSpans(JSON.parse(fs.readFileSync(out, "utf8")) as unknown);
    } finally {
      unlinkQuiet(out);
    }
  }
}

// ---------- fixtures (checks) ----------
export class FixtureDiarizer implements Diarizer {
  name = "sherpa-onnx" as const;
  calls = 0;
  constructor(private file: string | null, private opts: { throws?: boolean; available?: boolean } = {}) {}
  async available(): Promise<boolean> { return this.opts.available ?? true; }
  async diarize(): Promise<SpeakerSpan[]> {
    this.calls++;
    if (this.opts.throws || !this.file) throw new Error("diarizer_failed");
    return cleanSpans(JSON.parse(fs.readFileSync(this.file, "utf8")) as unknown);
  }
}
