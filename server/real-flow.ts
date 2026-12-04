// Jobs for uploaded real interviews (docs/plans/real-interview-lessons.md, Gate review G13–G16).
// upload → analyzing + real_import → needs_input (no job) → POST …/speakers → analyzing + real_notes → done.
// A real session never enters flows.finishJob (G4): flows.launchFinish dispatches here first.
// One import runs at a time on its own queue (not the LLM queue). Logging: ids, counts, bytes, ms, channel count and
// engine names only (G5).
import fs from "node:fs";
import path from "node:path";
import { deliveryDetail, endJob, fmtDuration, reportStep, startJob, type StepDef } from "./jobs.ts";
import { getSession, HttpError, readJsonArtifact, updateSession, writeArtifact } from "./store.ts";
import { Plan as PlanSchema } from "./types.ts";
import type { DeliveryMetrics, ErrorStage, FeedbackMeta, Plan, RealSpec, Session, Turn } from "./types.ts";
import {
  REAL_MSG, RealError, asRealError, deleteRealWavs, fileExists, readRealOpts, realDir, unlinkQuiet,
} from "./real.ts";
import { FfmpegAudioPrep, type AudioPrep } from "./real-audio.ts";
import { REAL_FILLERS_RELIABLE, WhisperCli, whisperTimeoutMs, type RawSegment, type Transcriber } from "./real-transcribe.ts";
import { computeDelivery, runFeedback, type CompleteFn } from "./feedback.ts";
import { LlmError } from "./llm.ts";
import { summarizePlan } from "./planner.ts";
import { REAL_NO_QUESTIONS, runRealPlan } from "./real-plan.ts";
import { SherpaDiarizer, diarizeTimeoutMs, type Diarizer, type SpeakerSpan } from "./real-diarize.ts";
import {
  speakerCount, assignSpeakers, buildTranscript, channelTurns, hideNamesInRaw, isRealRaw, manualTurns, mergeTurns, rawLabels, realT0,
  speakersView, type RawTurn, type RealRaw, type VoicesMode,
} from "./real-turns.ts";

export type Enqueue = <T>(fn: () => Promise<T>) => Promise<T>;
export interface ImportDeps { transcriber: Transcriber; diarizer: Diarizer; audio: AudioPrep }

export const IMPORT_STEPS: StepDef[] = [
  { key: "save", label: "Saving the recording" },
  { key: "transcribe", label: "Transcribing" },
  { key: "speakers", label: "Telling voices apart" },
];
export const REAL_NOTES_STEPS: StepDef[] = [
  { key: "questions", label: "Finding the questions" },
  { key: "delivery", label: "Measuring delivery" },
  { key: "analyze", label: "Analyzing your answers" },
  { key: "verify", label: "Checking quotes against the transcript" },
  { key: "compile", label: "Writing up your notes" },
];
const IMPORT_WAIT = "Waiting for another import to finish";

export function defaultDeps(): ImportDeps {
  return { transcriber: new WhisperCli(), diarizer: new SherpaDiarizer(), audio: new FfmpegAudioPrep() };
}

// ---------- queue ----------
let importQueue: Promise<unknown> = Promise.resolve();
let importDepth = 0;
function enqueueImport<T>(fn: () => Promise<T>): Promise<T> {
  importDepth++;
  const run = importQueue.then(fn, fn);
  importQueue = run.catch(() => undefined);
  const done = () => { importDepth--; };
  run.then(done, done);
  return run;
}
const running = new Map<string, { ctrl: AbortController; done: Promise<void> }>();

function fail(id: string, stage: ErrorStage, message: string): void {
  endJob(id, false);
  try {
    if (getSession(id)) updateSession(id, { status: "error", error: { stage, message } });
  } catch { /* session deleted */ }
}

// ---------- import (G12–G14) ----------
async function importCore(id: string, deps: ImportDeps, signal: AbortSignal): Promise<void> {
  const s0 = getSession(id);
  if (!s0?.real) throw new RealError("not_real", REAL_MSG.internal);
  const dir = realDir(id);
  const opts = readRealOpts(id);
  const t0 = realT0(s0.real.real_date);
  const tStart = Date.now();

  // 1. save
  reportStep(id, "save", { state: "active", detail: null });
  const tPrep = Date.now();
  const prep = await deps.audio.prepare(dir, { channelSplit: opts.channel_split, signal });
  if (signal.aborted || !getSession(id)) throw new RealError("aborted", REAL_MSG.interrupted);
  const prepMs = Date.now() - tPrep;
  updateSession(id, {
    audio: { state: "saved", file: "audio.m4a", bytes: prep.m4a_bytes, duration_ms: prep.duration_ms, t0, saved_at: new Date().toISOString(), message: null },
    started_at: t0,
    ended_at: new Date(Date.parse(t0) + prep.duration_ms).toISOString(),
  });
  reportStep(id, "save", { state: "done", detail: `${fmtDuration(prep.duration_ms)} · ${prep.channels === 2 ? "2 channels" : "1 channel"}` });

  // 2. transcribe
  reportStep(id, "transcribe", { state: "active", detail: null });
  const tTx = Date.now();
  const timeoutMs = whisperTimeoutMs(prep.duration_ms);
  const channels = prep.wavs.length === 2;
  const perWav: RawSegment[][] = [];
  for (const w of prep.wavs) {
    try {
      perWav.push(await deps.transcriber.transcribe(w, { signal, timeoutMs }));
    } catch {
      throw new RealError(signal.aborted ? "aborted" : "transcribe_failed", signal.aborted ? REAL_MSG.interrupted : REAL_MSG.transcribe);
    }
  }
  const txMs = Date.now() - tTx;
  const segCount = perWav.reduce((n, l) => n + l.length, 0);
  if (segCount === 0) throw new RealError("no_speech", REAL_MSG.noSpeech);
  reportStep(id, "transcribe", { state: "done", detail: `${segCount.toLocaleString("en-US")} ${segCount === 1 ? "segment" : "segments"}` });

  // 3. voices: channels → diarized → manual (G13)
  reportStep(id, "speakers", { state: "active", detail: null });
  const tDz = Date.now();
  let mode: VoicesMode;
  let turns: RawTurn[];
  if (channels) {
    mode = "channels";
    turns = channelTurns(perWav);
  } else {
    const segs = perWav[0];
    let spans: SpeakerSpan[] = [];
    try {
      if (await deps.diarizer.available()) spans = await deps.diarizer.diarize(prep.wavs[0], { signal, timeoutMs: diarizeTimeoutMs(prep.duration_ms) });
    } catch {
      if (signal.aborted) throw new RealError("aborted", REAL_MSG.interrupted);
      spans = [];
    }
    if (speakerCount(spans) >= 2) {
      mode = "diarized";
      turns = mergeTurns(segs, assignSpeakers(segs, spans));
    } else {
      mode = "manual";
      turns = manualTurns(segs);
    }
  }
  const dzMs = Date.now() - tDz;
  if (!turns.length) throw new RealError("no_speech", REAL_MSG.noSpeech);
  const s1 = getSession(id);
  if (signal.aborted || !s1?.real) throw new RealError("aborted", REAL_MSG.interrupted);
  // G6: names are hidden before anything is written.
  const raw: RealRaw = hideNamesInRaw({ mode, turns }, s1.real.hide_names ?? []);
  writeArtifact(id, "real_raw.json", raw);
  deleteRealWavs(dir);
  const labels = rawLabels(raw);
  const real: RealSpec = {
    ...s1.real,
    speakers: { mode, labels, me: null },
    engine: { transcriber: deps.transcriber.name, model: deps.transcriber.model, diarizer: mode === "channels" ? "channels" : mode === "diarized" ? "sherpa-onnx" : "none" },
  };
  updateSession(id, { real, status: "needs_input", error: null });
  reportStep(id, "speakers", { state: "done", detail: `${labels.length} ${labels.length === 1 ? "voice" : "voices"}` });
  console.log(
    `[real] import ${id} mode=${mode} ch=${prep.channels} ms_audio=${prep.duration_ms} bytes=${prep.m4a_bytes} turns=${raw.turns.length} voices=${labels.length}`
    + ` segs=${segCount} prep_ms=${prepMs} tx_ms=${txMs} dz_ms=${dzMs} total_ms=${Date.now() - tStart} engine=${deps.transcriber.name}${prep.reused ? " reused=1" : ""}`,
  );
}

/** Starts the job, runs the import and ends the job. Never throws. For launchReal and the checks (no queue). */
export async function runImport(id: string, deps: ImportDeps, signal: AbortSignal = new AbortController().signal): Promise<void> {
  if (!getSession(id)) return;
  updateSession(id, { status: "analyzing", error: null });
  startJob(id, "real_import", IMPORT_STEPS);
  await importBody(id, deps, signal);
}

async function importBody(id: string, deps: ImportDeps, signal: AbortSignal): Promise<void> {
  try {
    await importCore(id, deps, signal);
    endJob(id, true);
  } catch (e) {
    const re = asRealError(e, signal);
    if (!getSession(id)) { endJob(id, false); return; }
    console.log(`[real] import failed ${id} reason=${re.reason}`);
    fail(id, "transcript", re.userMessage);
  }
}

// ---------- notes (G15, G17, G19–G21) ----------
export interface NotesDeps { llm?: CompleteFn }
export const REAL_NOTES_MSG = {
  noTranscript: "The transcript of this recording is missing. Pick your voice again.",
  internal: "Writing the notes failed. Try again.",
} as const;
/** Files rebuilt from the voices: discarded when the voices are picked again, so nothing is built from the old pick. */
export const REAL_DERIVED_FILES = ["plan.json", "feedback.json", "feedback.md", "feedback.meta.json", "delivery.json"] as const;
const notesRunning = new Map<string, Promise<void>>();

function notesMessage(e: unknown): string {
  if (e instanceof LlmError) return e.message;
  return REAL_NOTES_MSG.internal;
}

function callMinutes(s: Session): number | null {
  const ms = s.audio?.duration_ms ?? (s.started_at && s.ended_at ? Date.parse(s.ended_at) - Date.parse(s.started_at) : null);
  return ms && Number.isFinite(ms) && ms > 0 ? Math.round((ms / 60000) * 10) / 10 : null;
}

async function notesCore(id: string, enqueue: Enqueue, deps: NotesDeps): Promise<void> {
  const s0 = getSession(id);
  if (!s0?.real) return;
  const turns = readJsonArtifact<Turn[]>(id, "transcript.json");
  if (!Array.isArray(turns) || !turns.some((t) => t && t.role === "user" && typeof t.text === "string" && t.text.trim())) {
    fail(id, "feedback", REAL_NOTES_MSG.noTranscript);
    return;
  }
  const tStart = Date.now();

  // 1. questions (G19): written once; a re-run reuses plan.json (re-take keys q:qN depend on it).
  reportStep(id, "questions", { state: "active", detail: null });
  const saved = PlanSchema.safeParse(readJsonArtifact<unknown>(id, "plan.json"));
  let plan: Plan;
  if (saved.success) {
    plan = saved.data;
    reportStep(id, "questions", { state: "done", detail: `Already found · ${plan.questions.length} ${plan.questions.length === 1 ? "question" : "questions"}` });
  } else {
    const res = await enqueue(() => runRealPlan(getSession(id) ?? s0, turns, deps.llm));
    if (!getSession(id)) return;
    if (!res.plan) {
      console.log(`[real] notes ${id} questions=0`);
      fail(id, "feedback", REAL_NO_QUESTIONS);
      return;
    }
    plan = res.plan;
    writeArtifact(id, "plan.json", plan);
    updateSession(id, { plan_summary: summarizePlan(plan) });
    reportStep(id, "questions", { state: "done", detail: `${plan.questions.length} ${plan.questions.length === 1 ? "question" : "questions"}` });
  }

  // 2. delivery (G17: um/uh not counted for a recording until Step 0 says the transcriber keeps them)
  const session = getSession(id);
  if (!session?.real) return;
  reportStep(id, "delivery", { state: "active" });
  const delivery: DeliveryMetrics = computeDelivery(turns, plan, {
    candidate_interruptions: null, interruptions_both_directions: null, call_minutes: callMinutes(session),
  });
  // A transcript file (Zoom, Teams, Otter) usually drops um/uh, so it is never counted.
  if (delivery.speech && (session.real.source === "transcript" || (!REAL_FILLERS_RELIABLE && session.real.source === "recording"))) {
    delivery.speech = { ...delivery.speech, fillers_unreliable: true };
  }
  writeArtifact(id, "delivery.json", delivery);
  reportStep(id, "delivery", { state: "done", detail: deliveryDetail(delivery) });

  // 3–5. analyze, verify, compile (runFeedback reports analyze and verify, as finishJob's notes do)
  reportStep(id, "analyze", { state: "active", detail: null });
  const out = await enqueue(() => {
    reportStep(id, "analyze", { detail: null });
    return runFeedback(session, plan, turns, delivery, { llm: deps.llm });
  });
  if (!getSession(id)) return;
  reportStep(id, "compile", { state: "active" });
  // G20/G21: runFeedback already forced and masked; forcing again keeps the invariant if that path ever changes.
  const feedback = { ...out.feedback, overall: { ...out.feedback.overall, outcome: "not_enough_signal" as const } };
  writeArtifact(id, "feedback.json", feedback);
  writeArtifact(id, "feedback.md", out.markdown);
  const meta: FeedbackMeta = { removed_count: out.removed, generated_at: new Date().toISOString(), career_checked: out.career_checked, chain_checked: false };
  writeArtifact(id, "feedback.meta.json", meta);
  updateSession(id, { outcome: null, status: "done", error: null });
  reportStep(id, "compile", { detail: "Saved" });
  endJob(id, true);
  console.log(`[real] notes ${id} questions=${plan.questions.length} went_well=${feedback.went_well.length} improvements=${feedback.improvements.length} removed=${out.removed} total_ms=${Date.now() - tStart}`);
}

/** Starts the real_notes job and runs it (G15). Never throws; resolves when the job has ended. */
export function runRealNotes(id: string, enqueue: Enqueue, deps: NotesDeps = {}): Promise<void> {
  const cur = notesRunning.get(id);
  if (cur) return cur;
  const s = getSession(id);
  if (!s?.real) return Promise.resolve();
  updateSession(id, { status: "analyzing", error: null });
  startJob(id, "real_notes", REAL_NOTES_STEPS);
  const run = notesCore(id, enqueue, { llm: deps.llm ?? notesLlm })
    .catch((e) => {
      if (!getSession(id)) { endJob(id, false); return; }
      console.log(`[real] notes failed ${id} kind=${e instanceof LlmError ? e.kind : "internal"}`);
      fail(id, "feedback", notesMessage(e));
    })
    .then(() => { if (!getSession(id)) endJob(id, false); })
    .finally(() => { notesRunning.delete(id); });
  notesRunning.set(id, run);
  return run;
}

/** True while the notes job for this id runs. */
export function notesRunningFor(id: string): boolean {
  return notesRunning.has(id);
}
/** Resolves when the notes job for this id (if any) has ended. For scripts. */
export function waitRealNotes(id: string): Promise<void> {
  return notesRunning.get(id) ?? Promise.resolve();
}

// The LLM used by the notes job when none is passed; scripts swap it for a fake (G29: no Claude in checks).
let notesLlm: CompleteFn | undefined;
export function setRealNotesLlm(llm: CompleteFn | undefined): void {
  notesLlm = llm;
}

// ---------- dispatch (G15) ----------
function readRaw(id: string): RealRaw | null {
  const r = readJsonArtifact<unknown>(id, "real_raw.json");
  return isRealRaw(r) ? r : null;
}
function hasTranscript(id: string): boolean {
  return fileExists(path.join(realDir(id), "transcript.json"));
}

/** Resumes by what is on disk: no real_raw.json → import; no transcript.json → needs_input; else the notes job. */
export function launchReal(id: string, enqueue: Enqueue, deps: ImportDeps = defaultDeps()): void {
  try {
    const s = getSession(id);
    if (!s?.real || running.has(id) || notesRunning.has(id)) return;
    if (!readRaw(id)) {
      updateSession(id, { status: "analyzing", error: null });
      startJob(id, "real_import", IMPORT_STEPS);
      if (importDepth > 0) reportStep(id, "save", { state: "active", detail: IMPORT_WAIT });
      const ctrl = new AbortController();
      const entry = { ctrl, done: Promise.resolve() };
      running.set(id, entry);
      entry.done = enqueueImport(() => (ctrl.signal.aborted ? Promise.resolve() : importBody(id, deps, ctrl.signal)))
        .catch(() => undefined)
        .finally(() => { if (running.get(id) === entry) running.delete(id); });
      return;
    }
    if (!hasTranscript(id)) {
      updateSession(id, { status: "needs_input", error: null });
      return;
    }
    void runRealNotes(id, enqueue);
  } catch {
    fail(id, "transcript", REAL_MSG.internal);
  }
}

/** Aborts a running or queued import for this id (ffmpeg, whisper and the diarizer child are killed) and waits. */
export async function cancelReal(id: string): Promise<void> {
  const r = running.get(id);
  if (!r) return;
  r.ctrl.abort();
  await r.done;
}

export function importRunning(id: string): boolean {
  return running.has(id);
}

// ---------- "Which voice is you?" (G16) ----------
function needReal(id: string): Session & { real: RealSpec } {
  const s = getSession(id);
  if (!s) throw new HttpError(404, "not_found", "Session not found.");
  if (!s.real) throw new HttpError(409, "not_real", "This session is not an uploaded real interview.");
  return s as Session & { real: RealSpec };
}

export function speakersViewFor(id: string) {
  needReal(id);
  const raw = readRaw(id);
  if (!raw) throw new HttpError(409, "no_speakers", "The voices are not ready yet.");
  return speakersView(raw);
}

/** POST …/speakers: writes transcript.json and starts the notes job. Returns the new status. */
export function submitSpeakers(id: string, body: { me: string; flips?: number[] }, enqueue: Enqueue): { status: Session["status"] } {
  const s = needReal(id);
  const raw = readRaw(id);
  const okState = s.status === "needs_input" || (s.status === "error" && !!raw);
  if (!okState || !raw || running.has(id) || notesRunning.has(id)) throw new HttpError(409, "bad_state", "The voices cannot be picked now.");
  if (!rawLabels(raw).includes(body.me)) throw new HttpError(400, "bad_speaker", "Pick one of the voices listed.");
  const idxs = new Set(raw.turns.map((t) => t.idx));
  const flips = [...new Set(body.flips ?? [])];
  if (!flips.every((f) => idxs.has(f))) throw new HttpError(400, "bad_speaker", "A flipped turn is not in this recording.");
  const turns: Turn[] = buildTranscript(raw, body.me, flips, realT0(s.real.real_date));
  if (!turns.some((t) => t.role === "user") || !turns.some((t) => t.role === "assistant")) {
    throw new HttpError(400, "bad_speaker", "Both you and the interviewer need at least one turn.");
  }
  // A new pick rewrites transcript.json: everything built from the old voices goes first, so the question pass and the
  // notes are rebuilt from the right voices (G19 "written once" holds per pick).
  const dir = realDir(id);
  const hadDerived = REAL_DERIVED_FILES.some((n) => fileExists(path.join(dir, n)));
  for (const n of REAL_DERIVED_FILES) unlinkQuiet(path.join(dir, n));
  writeArtifact(id, "transcript.json", turns);
  const real: RealSpec = { ...s.real, speakers: { mode: raw.mode, labels: rawLabels(raw), ...(s.real.speakers ?? {}), me: body.me } };
  updateSession(id, { real, transcript_source: "upload", status: "analyzing", error: null, outcome: null, plan_summary: null });
  console.log(`[real] voices ${id} turns=${turns.length} flips=${flips.length}${hadDerived ? " discarded=1" : ""}`);
  void runRealNotes(id, enqueue);
  return { status: getSession(id)?.status ?? "analyzing" };
}

/** Exposed for scripts: the session folder holds no 16 kHz WAV. */
export function wavsGone(id: string): boolean {
  const dir = realDir(id);
  try {
    return !fs.readdirSync(dir).some((n) => /^real\..*\.wav$/.test(n));
  } catch {
    return true;
  }
}
