// Live smoke for the real-interview import (docs/plans/real-interview-lessons.md, Gate review G30).
// Runs the REAL path (ffmpeg prep, whisper-cli, sherpa-onnx in a child process) on one local file inside a temporary
// data dir, then prints timings and counts as JSON. No transcript text is printed. Nothing goes to Claude or Phonic.
//   pnpm exec tsx scripts/smoke-real.ts <audio file> [truth.json] [--split]
// truth.json: [{ "speaker": "I" | "C", "start": <s>, "end": <s> }] (I = interviewer, C = candidate). With it, the
// output adds turn-level speaker accuracy (each raw turn's label mapped to the truth speaker it overlaps most).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "../server/config.ts";
import { RealSpec, SetupInput } from "../server/types.ts";
import { createSession, getSession, readJsonArtifact, updateSession } from "../server/store.ts";
import { REAL_UPLOAD_TMP, realDir, writeRealOpts } from "../server/real.ts";
import { FfmpegAudioPrep, type AudioPrep } from "../server/real-audio.ts";
import { WhisperCli, type Transcriber } from "../server/real-transcribe.ts";
import { SherpaDiarizer, type Diarizer } from "../server/real-diarize.ts";
import { guessMe, rawLabels, type RealRaw } from "../server/real-turns.ts";
import { runImport } from "../server/real-flow.ts";

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const split = process.argv.includes("--split");
const [file, truthFile] = args;
if (!file || !fs.existsSync(file)) {
  console.error("usage: tsx scripts/smoke-real.ts <audio file> [truth.json] [--split]");
  process.exit(2);
}

// Temp data dir; the models folder is linked from the real one (read only).
const realData = config.dataDir;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-real-"));
(config as { dataDir: string }).dataDir = path.join(tmp, "data");
fs.mkdirSync(path.join(config.dataDir, "sessions"), { recursive: true });
try { fs.symlinkSync(path.join(realData, "models"), path.join(config.dataDir, "models")); } catch { /* no models: tools report unavailable */ }

const timing = { ms_prepare: 0, ms_transcribe: 0, ms_diarize: 0 };
let diarizeError = false;
const ff = new FfmpegAudioPrep();
const wh = new WhisperCli();
const sh = new SherpaDiarizer();
const audio: AudioPrep = {
  name: ff.name, available: () => ff.available(),
  prepare: async (d, o) => { const t = Date.now(); try { return await ff.prepare(d, o); } finally { timing.ms_prepare += Date.now() - t; } },
};
const transcriber: Transcriber = {
  name: wh.name, model: wh.model, available: () => wh.available(),
  transcribe: async (w, o) => { const t = Date.now(); try { return await wh.transcribe(w, o); } finally { timing.ms_transcribe += Date.now() - t; } },
};
const diarizer: Diarizer = {
  name: "sherpa-onnx", available: () => sh.available(),
  diarize: async (w, o) => {
    const t = Date.now();
    try { return await sh.diarize(w, o); } catch (e) { diarizeError = true; throw e; } finally { timing.ms_diarize += Date.now() - t; }
  },
};

const out: Record<string, unknown> = {
  tools: { ffmpeg: await ff.available(), whisper: await wh.available(), sherpa: await sh.available() },
};
try {
  const s = createSession(SetupInput.parse({
    company: "Smoke Test Co", role: "Product Manager", round: "hiring_manager", difficulty: "realistic", length_min: 30, voice_id: "nolan",
    share_background_summary: false, check_against_career_history: false,
  }), "Real interview · smoke");
  const now = new Date().toISOString();
  updateSession(s.id, {
    status: "analyzing",
    real: RealSpec.parse({
      real_round: "hiring_manager", real_date: now.slice(0, 10), interviewer_title: null, source: "recording",
      recording_consent_at: now, claude_consent_at: now, hide_names: [], speakers: null, engine: null,
    }),
  });
  writeRealOpts(s.id, { channel_split: split });
  fs.copyFileSync(file, path.join(realDir(s.id), REAL_UPLOAD_TMP));
  const t = Date.now();
  await runImport(s.id, { audio, transcriber, diarizer });
  const after = getSession(s.id)!;
  const raw = readJsonArtifact<RealRaw>(s.id, "real_raw.json");
  Object.assign(out, timing, {
    ms_total: Date.now() - t,
    status: after.status,
    error: after.error?.message ?? null,
    duration_ms: after.audio?.duration_ms ?? null,
    m4a_bytes: after.audio?.bytes ?? null,
    mode: raw?.mode ?? null,
    diarizer_failed: diarizeError,
    speakers: raw ? rawLabels(raw).length : 0,
    turns: raw?.turns.length ?? 0,
    words: raw ? raw.turns.reduce((n, x) => n + x.text.split(/\s+/).filter(Boolean).length, 0) : 0,
    guess: raw ? guessMe(raw) : null,
    leftover_files: fs.readdirSync(realDir(s.id)).filter((n) => n.startsWith("real.") && n !== "real.opts.json"),
  });

  if (truthFile && raw) {
    const truth = (JSON.parse(fs.readFileSync(truthFile, "utf8")) as Array<{ speaker: string; start: number; end: number }>)
      .map((x) => ({ speaker: x.speaker, s: x.start * 1000, e: x.end * 1000 }));
    const truthOf = (a: number, b: number): string | null => {
      const by = new Map<string, number>();
      for (const x of truth) {
        const o = Math.max(0, Math.min(b, x.e) - Math.max(a, x.s));
        if (o > 0) by.set(x.speaker, (by.get(x.speaker) ?? 0) + o);
      }
      let best: string | null = null; let bo = 0;
      for (const [k, v] of by) if (v > bo) { best = k; bo = v; }
      return best;
    };
    const rows = raw.turns.map((x) => ({ label: x.label, truth: truthOf(x.start_ms, x.end_ms), ms: x.end_ms - x.start_ms }));
    // Each label maps to the truth speaker it covers most (by duration).
    const map = new Map<string, string>();
    for (const l of rawLabels(raw)) {
      const by = new Map<string, number>();
      for (const r of rows) if (r.label === l && r.truth) by.set(r.truth, (by.get(r.truth) ?? 0) + r.ms);
      let best = ""; let bo = -1;
      for (const [k, v] of by) if (v > bo) { best = k; bo = v; }
      map.set(l, best);
    }
    const scored = rows.filter((r) => r.truth);
    const right = scored.filter((r) => map.get(r.label) === r.truth);
    const msAll = scored.reduce((n, r) => n + r.ms, 0);
    const msRight = right.reduce((n, r) => n + r.ms, 0);
    Object.assign(out, {
      truth_segments: truth.length,
      label_map: Object.fromEntries(map),
      turn_accuracy: scored.length ? Math.round((right.length / scored.length) * 1000) / 1000 : null,
      time_accuracy: msAll ? Math.round((msRight / msAll) * 1000) / 1000 : null,
      truth_turns: (() => { let n = 0; let prev: string | null = null; for (const x of truth) { if (x.speaker !== prev) n++; prev = x.speaker; } return n; })(),
      guess_is_candidate: raw && guessMe(raw) ? map.get(guessMe(raw)!) === "C" : null,
    });
  }
} catch (e) {
  out.crash = (e as Error).name;
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(JSON.stringify(out, null, 2));
