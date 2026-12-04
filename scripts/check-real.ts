// pnpm check:real   (docs/plans/real-interview-lessons.md, Gate review G29)
// Offline checks for real interviews from recordings, one section per phase (later phases append sections).
// Uses a temporary data dir and a temporary jobs folder (config is pointed at them before any store call), so
// nothing under data/ or the real JOB_APPS_DIR is read or written. Fixtures only: no models, no ffmpeg, no Claude,
// no Phonic. Prints PASS/FAIL, counts and keys only: never company, names, file names, prompt or transcript text.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "../server/config.ts";
import { Feedback as FeedbackSchema, Plan as PlanSchema, RealSpec, SetupInput } from "../server/types.ts";
import type { Feedback, Plan, Turn } from "../server/types.ts";
import { createSession, deleteSessionDir, getSession, HttpError, listSessions, updateSession, writeArtifact } from "../server/store.ts";
import { buildDebriefPlan } from "../server/debrief.ts";
import { buildProgress } from "../server/progress.ts";
import { assertChainable, chainCandidates } from "../server/handoff.ts";
import { buildSessionDetail } from "../server/detail.ts";
// Phase 2
import { Readable } from "node:stream";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Request, type Response } from "express";
import { readJsonArtifact, readTextArtifact } from "../server/store.ts";
import { RealCreate, type JobProgress, type RealSpeakersView } from "../server/types.ts";
import { REAL_MSG, REAL_UPLOAD_TMP, RealError, realDir, writeRealOpts } from "../server/real.ts";
import { acceptUpload, registerRealRoutes } from "../server/real-routes.ts";
import type { AudioPrep, PreparedAudio } from "../server/real-audio.ts";
import { FixtureTranscriber, parseWhisperJson, REAL_FILLERS_RELIABLE, type RawSegment } from "../server/real-transcribe.ts";
import { FixtureDiarizer } from "../server/real-diarize.ts";
import { assignSpeakers, hideNames, mergeTurns, type RealRaw } from "../server/real-turns.ts";
import { cancelReal, importRunning, launchReal, runImport, speakersViewFor, submitSpeakers, wavsGone, type ImportDeps } from "../server/real-flow.ts";
import { turnStarts } from "../web/src/views/feedback/audioSync.ts";
// Phase 3
import { LlmError } from "../server/llm.ts";
import { setRealNotesLlm, waitRealNotes, REAL_DERIVED_FILES } from "../server/real-flow.ts";
import { buildRealPlanPrompt, REAL_FALLBACK_FOLLOW_UP, REAL_NO_QUESTIONS, verifyRealPlan, type RealPlanRaw } from "../server/real-plan.ts";
import { buildFeedbackPrompt, computeDelivery, PAY_NOTES_RULE, type CompleteFn } from "../server/feedback.ts";
import { askedQuestionId, createDrill, drillPlanFor, drillView, resolveSpec } from "../server/drill.ts";
import { speechStats, speechText } from "../server/speech.ts";
import { deliveryDetail } from "../server/jobs.ts";
import { progressDelivery } from "../server/progress.ts";
import { maskRealTranscript } from "../server/detail.ts";
import { REAL_QUESTIONS_HEADING, REAL_RULE_NO_NAME, REAL_RULE_NO_PREDICTION } from "../server/real-notes.ts";
import type { DeliveryMetrics, FeedbackMeta } from "../server/types.ts";
import { practiceFingerprint } from "./fixtures/real/practice-fixture.ts";
import { REAL_RETAKE_NOTICE as SERVER_RETAKE_NOTICE } from "../server/drill.ts";
import { REAL_RETAKE_NOTICE as WEB_RETAKE_NOTICE } from "../web/src/views/feedback/real.ts";
// Phase 4
import { RepItem as RepItemSchema, RepSet as RepSetSchema, REP_ITEM_ID_RE } from "../server/types.ts";
import type { Session } from "../server/types.ts";
import { practiceHistory, realHistoryParts } from "../server/history.ts";
import { addRealSet, addSet, readLibrary, realItem, realItemId, realRepRound } from "../server/rep-library.ts";
import { repeatedQuestions } from "../server/progress.ts";
import { registerRepRoutes } from "../server/rep-routes.ts";
// Phase 5
import { decodeTranscript, detectFormat, parseClock, parseTranscript, TranscriptError } from "../server/real-import-text.ts";
import { buildTranscript, realT0 } from "../server/real-turns.ts";

/** Phase 2 runs with no LLM: the notes job fails at stage feedback without calling Claude. */
const NO_LLM = (async () => { throw new LlmError("process", "No LLM in the checks."); }) as unknown as CompleteFn;
setRealNotesLlm(NO_LLM);   // never Claude: every notes job in this script uses a fake

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "check-real-"));
(config as { dataDir: string }).dataDir = path.join(tmp, "data");
(config as { jobAppsDir: string }).jobAppsDir = path.join(tmp, "job-apps");
fs.mkdirSync(config.dataDir, { recursive: true });

let fails = 0;
function ok(cond: boolean, label: string, extra = ""): void {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
  if (!cond) fails++;
}
const codeOf = (f: () => unknown): string => {
  try { f(); return "ok"; } catch (e) { return e instanceof HttpError ? e.code : `throw:${(e as Error).name}`; }
};
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const pause = () => new Promise((r) => setTimeout(r, 15));
const created: string[] = [];

// ---------- Shared fixtures (invented) ----------
const COMPANY = "Fabrikam Logistics";
const ROLE = "Senior Product Manager";
const input = () => SetupInput.parse({
  company: COMPANY, role: ROLE, round: "hiring_manager", difficulty: "realistic", length_min: 20, voice_id: "nolan",
  share_background_summary: false, check_against_career_history: false,
});
const at = (s: number) => new Date(Date.UTC(2026, 10, 28, 12, 0, s)).toISOString();
const ANSWER = "I led the routing platform rebuild across three teams and split the work into phases by risk so that each release could be rolled back safely. "
  + "We measured late deliveries every week, and after the second phase they dropped by a third, which let the operations group plan staffing with more confidence. "
  + "I owned the roadmap, the trade-offs with the data team, and the launch plan with support.";
const TURNS: Turn[] = Array.from({ length: 8 }, (_, i) => ({
  idx: i, role: i % 2 ? "user" : "assistant", text: i % 2 ? ANSWER : "Tell me about a platform you rebuilt and what changed?",
  started_at: at(i * 30), duration_ms: 25_000, source: "phonic",
}));
const plan = (): Plan => ({
  ...buildDebriefPlan(input()), interviewer: { name: "Interviewer", title: "Interviewer" },
  questions: [{ id: "q1", priority: "core", text: "Tell me about a platform you rebuilt and what changed?", intent: "Ownership: own action and result.", jd_requirement: null, follow_ups: ["What did you decide?"], alternate: null }],
});
const fb = (): Feedback => FeedbackSchema.parse({
  enough_signal: true, overall: { read: "x", outcome: "borderline", reason: "x" },
  went_well: [{ point: "x", turn_idx: 1, quote: "I led the routing platform rebuild across three teams" }], gaps: [],
  improvements: [{ question_id: "q1", turn_idx: 3, problem: "x", change: "x", better_outline: [], facts_used: [] }],
  accuracy: [], asked_questions: false, next_practice: { drills: [], suggested_setup: "" },
});
const realSpec = RealSpec.parse({
  real_round: "hiring_manager", real_date: "2026-11-27", interviewer_title: "Director of Product", source: "recording",
  recording_consent_at: "2026-11-28T10:00:00.000Z", claude_consent_at: "2026-11-28T10:00:00.000Z", hide_names: ["Zqxhidden"],
  speakers: { mode: "diarized", labels: ["A", "B"], me: "B" }, engine: { transcriber: "fixture", model: "fixture", diarizer: "none" },
});
/** A finished session with plan, transcript and notes; `real` makes it an uploaded real interview. */
function mkDone(title: string, real: boolean, startedAt: string): string {
  const s = createSession(input(), title);
  created.push(s.id);
  writeArtifact(s.id, "plan.json", plan());
  writeArtifact(s.id, "transcript.json", TURNS);
  writeArtifact(s.id, "feedback.json", fb());
  updateSession(s.id, { status: "done", transcript_source: "phonic", started_at: startedAt, outcome: real ? null : "borderline", ...(real ? { real: realSpec } : {}) });
  return s.id;
}
const strip = <T extends { built_at: string }>(p: T) => ({ ...p, built_at: "" });

// =====================================================================================================
// Phase 1: Real section (G7, G8, G10)
// =====================================================================================================
console.log("\n# Phase 1: Real section");
{
  ok(PlanSchema.safeParse(plan()).success, "fixture plan passes Plan.parse");
  const P = mkDone("Practice fixture", false, "2026-11-28T12:00:00.000Z");
  await pause();
  const D = createSession(input(), "Debrief fixture");
  created.push(D.id);
  updateSession(D.id, { status: "ready", debrief: { real_round: "recruiter", real_date: "2026-11-20", interviewer_title: null, consent_at: "2026-11-21T10:00:00.000Z" } });
  await pause();

  // Baselines before any real session exists.
  const progBefore = strip(buildProgress());
  const candsBefore = chainCandidates({ company: COMPANY }).map((c) => c.id);

  // The real session: done, with notes and a newer start than the practice one.
  const R = mkDone("Real fixture", true, "2026-11-29T12:00:00.000Z");

  // listSessions (G7)
  const li = listSessions();
  const lr = li.find((x) => x.id === R);
  const lp = li.find((x) => x.id === P);
  const ld = li.find((x) => x.id === D.id);
  ok(lr?.real === true && lr.real_date === "2026-11-27" && !lr.debrief, "listSessions: a real session has real true and real_date from RealSpec");
  ok(lp?.real === false && lp.real_date === null, "listSessions: a practice session has real false and real_date null");
  ok(ld?.real === false && ld.real_date === "2026-11-20" && ld.debrief === true, "listSessions: a debrief has real false and real_date from the debrief");
  ok(li.every((x) => "real" in x && "real_date" in x), "listSessions: every item carries the real and real_date keys", `${li.length} items`);

  // buildProgress (G8)
  const d = buildSessionDetail(getSession(R)!);
  ok(!!d.feedback && d.session.status === "done", "sanity: the real fixture is done with notes (practice code would count it)");
  const progAfter = strip(buildProgress());
  ok(eq(progAfter, progBefore), "buildProgress output is equal with and without a real session", `${progAfter.sessions.length} sessions`);
  ok(!progAfter.sessions.some((s) => s.id === R) && progAfter.sessions.some((s) => s.id === P), "buildProgress lists the practice session, not the real one");

  // Chaining (G8, decision 5)
  const cands = chainCandidates({ company: COMPANY }).map((c) => c.id);
  ok(!cands.includes(R) && cands.includes(P) && eq(cands, candsBefore), "chainCandidates never offers a real session (practice one still offered)", `${cands.length} candidates`);
  ok(codeOf(() => assertChainable(R, { company: COMPANY })) === "not_chainable", "assertChainable on a real session: 409 not_chainable");
  ok(codeOf(() => assertChainable(P, { company: COMPANY })) === "ok", "assertChainable on the practice session still passes");

}

// =====================================================================================================
// Phase 2: upload and transcription (G4, G6, G11–G16)
// =====================================================================================================
console.log("\n# Phase 2: upload and transcription");
{
  const FIX = path.join(path.dirname(new URL(import.meta.url).pathname), "fixtures", "real");
  const fx = (n: string) => path.join(FIX, n);
  const sessionsDir = path.join(config.dataDir, "sessions");
  const folders = () => { try { return fs.readdirSync(sessionsDir).length; } catch { return 0; } };
  const b64 = (o: unknown) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o), "utf8").toString("base64url");
  const META = {
    company: COMPANY, role: ROLE, real_round: "hiring_manager", real_date: "2026-11-27",
    interviewer_title: "Director of Product", hide_names: ["Zqxa"], check_against_career_history: false,
    recording_consent: true, claude_consent: true,
  };
  ok(RealCreate.safeParse(META).success, "fixture meta passes RealCreate");
  const mkReq = (meta: unknown, body: Buffer, extra: Record<string, string> = {}) =>
    Object.assign(Readable.from([body]), {
      headers: { "content-type": "audio/mp4", ...(meta === null ? {} : { "x-real-meta": typeof meta === "string" ? meta : b64(meta) }), ...extra } as Record<string, string>,
    });
  const TOOLS = { tools: async () => ({ ffmpeg: true, transcriber: true }), freeBytes: () => Number.POSITIVE_INFINITY };
  const upCode = async (req: Parameters<typeof acceptUpload>[0], o: Parameters<typeof acceptUpload>[1] = TOOLS) => {
    try { await acceptUpload(req, o); return "ok"; } catch (e) { return e instanceof HttpError ? e.code : `throw:${(e as Error).name}`; }
  };
  const body2k = Buffer.alloc(2048, 7);

  // ---- upload refusals: nothing on disk ----
  const n0 = folders();
  const noClaude = { ...META } as Record<string, unknown>; delete noClaude.claude_consent;
  const noRec = { ...META } as Record<string, unknown>; delete noRec.recording_consent;
  ok(await upCode(mkReq(noClaude, body2k)) === "consent_required", "upload without the Claude consent: 400 consent_required");
  ok(await upCode(mkReq(noRec, body2k)) === "consent_required", "upload without the recording consent: 400 consent_required");
  ok(await upCode(mkReq({ ...META, recording_consent: false }, body2k)) === "consent_required", "recording_consent false: consent_required (before the schema)");
  ok(await upCode(mkReq(noClaude, body2k), { tools: async () => ({ ffmpeg: false, transcriber: false }) }) === "consent_required", "consent is checked before the tools");
  ok(await upCode(mkReq(null, body2k)) === "bad_request", "no X-Real-Meta: 400 bad_request");
  ok(await upCode(mkReq("not base64!!", body2k)) === "bad_request", "meta that is not base64url: 400 bad_request");
  ok(await upCode(mkReq(b64("{not json"), body2k)) === "bad_request", "meta that is not JSON: 400 bad_request");
  ok(await upCode(mkReq({ ...META, padding: "x".repeat(5000) }, body2k)) === "bad_request", "meta over 4 KB: 400 bad_request");
  const noJob = { ...META } as Record<string, unknown>; delete noJob.company;
  ok(await upCode(mkReq(noJob, body2k)) === "bad_request", "meta with no company or listing: 400 bad_request");
  ok(await upCode(mkReq({ ...META, source: "transcript" }, body2k)) === "bad_content_type", "source transcript sent as audio: 415 bad_content_type");
  ok(await upCode(mkReq(META, body2k, { "content-type": "text/plain" })) === "bad_content_type", "a recording sent as text: 415 bad_content_type");
  ok(await upCode(mkReq(META, body2k), { tools: async () => ({ ffmpeg: false, transcriber: true }) }) === "no_ffmpeg", "no ffmpeg: 409 no_ffmpeg");
  ok(await upCode(mkReq(META, body2k), { tools: async () => ({ ffmpeg: true, transcriber: false }) }) === "no_transcriber", "no whisper or model: 409 no_transcriber");
  ok(await upCode(mkReq(META, body2k, { "content-length": "5000" }), { ...TOOLS, maxBytes: 4000 }) === "too_large", "Content-Length over the cap: 413 too_large");
  ok(await upCode(mkReq(META, body2k, { "content-length": "2048" }), { ...TOOLS, freeBytes: () => 1024 }) === "disk_full", "not enough free disk: 409 disk_full");
  ok(folders() === n0, "no refused upload left anything on disk", `${folders() - n0} new folders`);
  // byte cap overrun without a Content-Length: the session is created, then its folder is deleted.
  const capCode = await upCode(mkReq(META, Buffer.alloc(3000, 1)), { ...TOOLS, maxBytes: 1000 });
  ok(capCode === "too_large" && folders() === n0, "a body over the byte cap: 413 too_large and the session folder is deleted", capCode);

  // ---- a good upload ----
  const up = await acceptUpload(mkReq({ ...META, channel_split: false }, body2k, { "content-length": "2048" }), TOOLS);
  created.push(up.id);
  const s0 = getSession(up.id)!;
  ok(up.bytes === 2048 && fs.statSync(path.join(realDir(up.id), REAL_UPLOAD_TMP)).size === 2048, "the body is stored as real.upload.tmp", `${up.bytes} bytes`);
  ok(!!s0.real && s0.status === "analyzing" && s0.mode === null && s0.conversation_id === null && s0.input.phonic_auto_delete === undefined,
    "the session is inert: real set, mode and conversation null, no phonic_auto_delete");
  ok(s0.real!.recording_consent_at !== null && s0.real!.claude_consent_at.length > 0 && s0.real!.speakers === null && s0.real!.engine === null,
    "consent times set; speakers and engine null");
  ok(s0.title.startsWith("Real interview · ") && RealSpec.safeParse(s0.real).success, "title and RealSpec shape");

  // ---- fixture audio prep (no ffmpeg) ----
  class FixturePrep implements AudioPrep {
    name = "fixture";
    calls = 0;
    constructor(private channels: 1 | 2, private fail: RealError | null = null, private gate: Promise<void> | null = null) {}
    async available() { return true; }
    async prepare(dir: string, o: { channelSplit: boolean; signal: AbortSignal }): Promise<PreparedAudio> {
      this.calls++;
      if (this.gate) await Promise.race([this.gate, new Promise<void>((r) => o.signal.addEventListener("abort", () => r(), { once: true }))]);
      if (o.signal.aborted) throw new RealError("aborted", REAL_MSG.interrupted);
      if (this.fail) throw this.fail;
      fs.writeFileSync(path.join(dir, "audio.m4a"), Buffer.alloc(1000, 2));
      try { fs.unlinkSync(path.join(dir, REAL_UPLOAD_TMP)); } catch { /* absent */ }
      const split = o.channelSplit && this.channels === 2;
      const names = split ? ["real.ch0.wav", "real.ch1.wav"] : ["real.16k.wav"];
      for (const n of names) fs.writeFileSync(path.join(dir, n), Buffer.alloc(64, 0));
      return { channels: this.channels, duration_ms: 96_000, wavs: names.map((n) => path.join(dir, n)), m4a_bytes: 1000, reused: false };
    }
  }
  const monoTx = () => new FixtureTranscriber({ "*": fx("mono-segments.json") });
  const deps = (over: Partial<ImportDeps> = {}): ImportDeps => ({
    transcriber: monoTx(), diarizer: new FixtureDiarizer(fx("spans.json")), audio: new FixturePrep(1), ...over,
  });
  /** A real session with an upload on disk, like acceptUpload leaves it. */
  const mkReal = (split: boolean): string => {
    const s = createSession(input(), "Real fixture upload");
    created.push(s.id);
    updateSession(s.id, { real: { ...realSpec, speakers: null, engine: null, hide_names: ["Zqxa"] }, status: "analyzing" });
    writeRealOpts(s.id, { channel_split: split });
    fs.writeFileSync(path.join(realDir(s.id), REAL_UPLOAD_TMP), body2k);
    return s.id;
  };
  const T0 = "2026-11-27T12:00:00.000Z";

  // ---- pure pieces ----
  const segs: RawSegment[] = JSON.parse(fs.readFileSync(fx("mono-segments.json"), "utf8"));
  const near = assignSpeakers([{ start_ms: 10_000, end_ms: 11_000, text: "x", words: [] }], [{ start_ms: 0, end_ms: 5000, speaker: 0 }, { start_ms: 11_500, end_ms: 20_000, speaker: 1 }]);
  const most = assignSpeakers([{ start_ms: 0, end_ms: 10_000, text: "x", words: [] }], [{ start_ms: 0, end_ms: 3000, speaker: 0 }, { start_ms: 3000, end_ms: 10_000, speaker: 1 }]);
  ok(eq(near, [1]) && eq(most, [1]), "assignment: most overlap wins; with no overlap, the nearest span");
  const merged = mergeTurns(segs, [5, 3, 3, 5, 3, 5, 3, 5, 3]);
  ok(merged.length === 8 && eq(merged.map((t) => t.label).join(""), "ABABABAB") && merged[1].start_ms === 5000 && merged[1].end_ms === 45_000 && eq(merged.map((t) => t.idx), [0, 1, 2, 3, 4, 5, 6, 7]),
    "merge: consecutive segments of one speaker form one turn; labels by first speech", merged.map((t) => t.label).join(""));
  ok(hideNames("Ask Zqxa.", ["zqxa"]) === "Ask the interviewer." && hideNames("ZQXA's call", ["Zqxa"]) === "the interviewer's call"
    && hideNames("zqxa’s", ["Zqxa"]) === "the interviewer’s" && hideNames("Zqxavier", ["Zqxa"]) === "Zqxavier", "hideNames: case, possessive (both apostrophes), word boundary");
  const wj = parseWhisperJson(JSON.parse(fs.readFileSync(fx("whisper-full.json"), "utf8")));
  ok(wj.length === 2 && eq(wj[0].words.map((w) => w.text), ["Tell", "me", "about", "a", "launch."]) && wj[0].start_ms === 120 && wj[0].end_ms === 1700
    && wj[0].words[4].start_ms === 1000 && wj[1].words.length === 2 && !JSON.stringify(wj).includes("[_"), "whisper -ojf: words from tokens, special tokens skipped, segment bounds from words");
  ok(REAL_FILLERS_RELIABLE === false, "G17: REAL_FILLERS_RELIABLE is false");

  // ---- a fixture run: diarized ----
  const prep1 = new FixturePrep(1);
  const dz = new FixtureDiarizer(fx("spans.json"));
  await runImport(up.id, deps({ audio: prep1, diarizer: dz }));
  const s1 = getSession(up.id)!;
  const raw = readJsonArtifact<RealRaw>(up.id, "real_raw.json")!;
  ok(s1.status === "needs_input" && s1.error === null, "a fixture run ends in needs_input", s1.status);
  ok(wavsGone(up.id) && !fs.existsSync(path.join(realDir(up.id), REAL_UPLOAD_TMP)) && fs.existsSync(path.join(realDir(up.id), "audio.m4a")),
    "real.*.wav and the upload are gone; audio.m4a stays");
  ok(s1.audio?.state === "saved" && s1.audio.file === "audio.m4a" && s1.audio.t0 === T0 && s1.started_at === T0 && s1.ended_at === "2026-11-27T12:01:36.000Z",
    "session.audio saved with t0 at noon UTC; started_at and ended_at from the duration");
  ok(s1.real?.speakers?.mode === "diarized" && eq(s1.real.speakers.labels, ["A", "B"]) && s1.real.speakers.me === null && s1.real.engine?.diarizer === "sherpa-onnx" && dz.calls === 1,
    "diarized mode: labels A, B; engine recorded");
  ok(raw.mode === "diarized" && raw.turns.length === 8 && raw.turns.map((t) => t.label).join("") === "ABABABAB", "real_raw.json: 8 raw turns, merged and labelled", `${raw.turns.length} turns`);
  const rawText = readTextArtifact(up.id, "real_raw.json") ?? "";
  ok(!/(?<![\p{L}])zqxa(?![\p{L}])/iu.test(rawText) && /the interviewer's/.test(rawText) && /the interviewer’s/.test(rawText) && /Zqxavier/.test(rawText),
    "names are hidden in real_raw.json (case-insensitive, possessive), other words kept");
  const job = readJsonArtifact<JobProgress>(up.id, "job.json");
  ok(job?.kind === "real_import" && job.state === "done" && eq(job.steps.map((s) => `${s.key}:${s.state}`), ["save:done", "transcribe:done", "speakers:done"]),
    "job.json: real_import with save, transcribe, speakers done");

  // ---- the voice pick (G16) ----
  const view: RealSpeakersView = speakersViewFor(up.id);
  const B = view.speakers.find((x) => x.label === "B")!;
  const A = view.speakers.find((x) => x.label === "A")!;
  ok(view.guess === "B", "the guess picks the answer-shaped speaker", String(view.guess));
  ok(B.samples.length === 3 && !B.samples.some((x) => x.turn_idx === 5) && !A.samples.some((x) => x.turn_idx === 4 || x.turn_idx === 6)
    && view.speakers.every((sp) => sp.samples.every((x) => x.text.length <= 200)), "samples: up to 3 per voice, private turns left out, text cut to 200");
  ok(view.turns.length === 8 && A.turns === 4 && B.turns === 4 && B.words > A.words && B.seconds > 0, "view counts per voice");
  ok(codeOf(() => submitSpeakers(up.id, { me: "Z" }, async (f) => f())) === "bad_speaker", "an unknown voice: 400 bad_speaker");
  ok(codeOf(() => submitSpeakers(up.id, { me: "B", flips: [99] }, async (f) => f())) === "bad_speaker", "a flip of an unknown turn: 400 bad_speaker");
  setRealNotesLlm(NO_LLM);   // phase 2 has no LLM: the notes job (phase 3) ends at stage feedback
  const r = submitSpeakers(up.id, { me: "B", flips: [6] }, async (f) => f());
  await waitRealNotes(up.id);
  const tr = readJsonArtifact<Turn[]>(up.id, "transcript.json")!;
  ok(eq(tr.map((t) => t.role[0]).join(""), "auauau") && eq(tr.map((t) => t.idx), [0, 1, 2, 3, 4, 5]),
    "speakers with a flip: roles from the pick, the flipped turn merges into his, re-indexed from 0", tr.map((t) => t.role[0]).join(""));
  ok(tr[0].started_at === T0 && tr[5].started_at === "2026-11-27T12:01:15.000Z" && tr[5].duration_ms === 20_000 && tr.every((t) => t.source === "upload"),
    "started_at = t0 + start; duration from the raw turns; source upload");
  const starts = turnStarts(tr, T0, 96);
  ok(starts.size === tr.length, "turnStarts links every turn to the recording", `${starts.size}/${tr.length}`);
  const s2 = getSession(up.id)!;
  ok(s2.transcript_source === "upload" && s2.real?.speakers?.me === "B" && r.status === "analyzing" && s2.status === "error" && s2.error?.stage === "feedback",
    "transcript_source upload, me stored; the notes job starts (no LLM here, so it ends at stage feedback)", `${r.status}`);
  // error with real_raw.json present: the voices can be picked again
  submitSpeakers(up.id, { me: "A" }, async (f) => f());
  await waitRealNotes(up.id);
  const tr2 = readJsonArtifact<Turn[]>(up.id, "transcript.json")!;
  ok(tr2.length === 8 && tr2[0].role === "user", "a second pick from the error state rewrites transcript.json");
  ok(codeOf(() => submitSpeakers(created[0], { me: "A" }, async (f) => f())) === "not_real", "speakers on a practice session: 409 not_real");
  ok(codeOf(() => speakersViewFor(created[0])) === "not_real", "GET speakers on a practice session: 409 not_real");

  // ---- channels mode never calls the diarizer ----
  const C = mkReal(true);
  const dzC = new FixtureDiarizer(fx("spans.json"));
  const txC = new FixtureTranscriber({ "real.ch0.wav": fx("ch0-segments.json"), "real.ch1.wav": fx("ch1-segments.json") });
  await runImport(C, deps({ audio: new FixturePrep(2), diarizer: dzC, transcriber: txC }));
  const rc = readJsonArtifact<RealRaw>(C, "real_raw.json");
  const sc = getSession(C)!;
  ok(dzC.calls === 0 && rc?.mode === "channels" && sc.real?.engine?.diarizer === "channels" && eq(txC.calls.sort(), ["real.ch0.wav", "real.ch1.wav"]),
    "channels mode: one transcription per channel, no diarizer call");
  ok(rc?.turns.map((t) => t.label).join("") === "ABABABAB" && sc.status === "needs_input" && wavsGone(C), "channels mode: channel 0 speaks first (A); needs_input; WAVs gone");
  ok(codeOf(() => speakersViewFor(mkReal(false))) === "no_speakers", "GET speakers before the import: 409 no_speakers");

  // ---- a diarizer that throws gives manual mode and no error ----
  const M = mkReal(false);
  await runImport(M, deps({ diarizer: new FixtureDiarizer(null, { throws: true }) }));
  const sm = getSession(M)!;
  const rm = readJsonArtifact<RealRaw>(M, "real_raw.json");
  ok(sm.status === "needs_input" && sm.error === null && rm?.mode === "manual" && sm.real?.engine?.diarizer === "none", "a throwing diarizer: manual mode, no error");
  ok(rm?.turns.map((t) => t.label).join("") === "ABABABAB", "manual mode: blocks at 1 s pauses, A and B alternate");
  const M1 = mkReal(false);
  await runImport(M1, deps({ diarizer: new FixtureDiarizer(null, { available: false }) }));
  ok(readJsonArtifact<RealRaw>(M1, "real_raw.json")?.mode === "manual", "an unavailable diarizer: manual mode");

  // ---- failures ----
  const F = mkReal(false);
  await runImport(F, deps({ audio: new FixturePrep(1, new RealError("too_short", REAL_MSG.tooShort)) }));
  const sf = getSession(F)!;
  ok(sf.status === "error" && sf.error?.stage === "transcript" && sf.error.message === REAL_MSG.tooShort, "a short recording: error at stage transcript with the fixed message");
  const F2 = mkReal(false);
  await runImport(F2, deps({ transcriber: new FixtureTranscriber({}) }));
  ok(getSession(F2)?.error?.message === REAL_MSG.transcribe && !readJsonArtifact(F2, "real_raw.json"), "a failing transcriber: fixed message, no real_raw.json");

  // ---- launchReal resumes by what is on disk (G15) ----
  const enq = async <T,>(f: () => Promise<T>) => f();
  launchReal(M, enq);
  ok(getSession(M)?.status === "needs_input", "launchReal with real_raw.json and no transcript: needs_input");
  launchReal(up.id, enq);
  const jobUp = readJsonArtifact<JobProgress>(up.id, "job.json");
  await waitRealNotes(up.id);
  ok(jobUp?.kind === "real_notes" && getSession(up.id)?.status === "error" && getSession(up.id)?.error?.stage === "feedback", "launchReal with transcript.json: the notes job (no LLM here: stage feedback)");
  const L = mkReal(false);
  launchReal(L, enq, deps());
  for (let i = 0; i < 200 && importRunning(L); i++) await pause();
  ok(getSession(L)?.status === "needs_input", "launchReal with no real_raw.json runs the import on its queue");
  let release!: () => void;
  const gate = new Promise<void>((res) => { release = res; });
  const K = mkReal(false);
  launchReal(K, enq, deps({ audio: new FixturePrep(1, null, gate) }));
  await pause();
  ok(importRunning(K), "an import is running");
  await cancelReal(K);
  release();
  ok(!importRunning(K) && getSession(K)?.status === "error" && getSession(K)?.error?.message === REAL_MSG.interrupted, "cancelReal aborts it and waits");

  // ---- routes over HTTP (ephemeral port; no Phonic, no ffmpeg) ----
  const app = express();
  app.use(express.json());
  registerRealRoutes(app, { enqueue: enq });
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    void _next;
    if (err instanceof HttpError) res.status(err.status).json({ error: { code: err.code, message: err.message } });
    else res.status(500).json({ error: { code: "internal", message: "x" } });
  });
  const srv = app.listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const g = await fetch(`${base}/api/sessions/${M}/speakers`);
  ok(g.status === 200 && (g.headers.get("cache-control") ?? "").includes("no-store") && ((await g.json()) as RealSpeakersView).turns.length === 8, "GET speakers: 200, no-store");
  const nf = folders();
  const p = await fetch(`${base}/api/real-interviews`, { method: "POST", headers: { "content-type": "audio/mp4", "x-real-meta": b64(noRec) }, body: body2k });
  ok(p.status === 400 && ((await p.json()) as { error: { code: string } }).error.code === "consent_required" && folders() === nf, "POST upload without consent over HTTP: 400 consent_required, nothing stored");
  const q = await fetch(`${base}/api/sessions/${M}/speakers`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ me: "B" }) });
  ok(q.status === 202 && typeof ((await q.json()) as { status: string }).status === "string", "POST speakers: 202 { status }");
  await waitRealNotes(M);
  const q2 = await fetch(`${base}/api/sessions/${C}/speakers`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ flips: [1] }) });
  ok(q2.status === 400, "POST speakers without me: 400");
  await new Promise((r) => srv.close(r));

  // ---- G4: every Phonic route refuses a real session (read from index.ts; importing it would start the server) ----
  const idx = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "..", "server", "index.ts"), "utf8");
  const routes = [["post", "plan"], ["post", "start-web"], ["post", "token"], ["post", "web-conversation"], ["put", "client-transcript"], ["post", "call-me"],
    ["post", "cancel-call"], ["post", "arm-inbound"], ["post", "extend-inbound"]];
  const guarded = routes.filter(([m, r]) => new RegExp(`app\\.${m}\\(\`\\$\\{IdParam\\}/${r}\`, h\\((async )?\\(req, res\\) => \\{\\s*const s = need\\(req\\.params\\.id\\);\\s*refuseReal\\(s\\);`).test(idx));
  ok(guarded.length === 9 && /function refuseReal\(s: Session\): void \{\s*if \(s\.real\) throw new HttpError\(409, "real_session"/.test(idx),
    "every Phonic route in G4 calls refuseReal(s) right after need(); refuseReal answers 409 real_session", `${guarded.length}/9`);
}

// =====================================================================================================
// Phase 3: notes for real interviews (G17, G19–G23)
// =====================================================================================================
console.log("\n# Phase 3");
ok(SERVER_RETAKE_NOTICE === WEB_RETAKE_NOTICE, "the web re-take notice matches server/drill.ts REAL_RETAKE_NOTICE");
{
  const FIX = path.join(path.dirname(new URL(import.meta.url).pathname), "fixtures", "real");
  const readFx = <T,>(n: string): T => JSON.parse(fs.readFileSync(path.join(FIX, n), "utf8")) as T;
  const RAW = readFx<RealRaw>("notes-raw.json");
  const FAKE_PLAN = readFx<RealPlanRaw>("notes-fake-plan.json");
  const FAKE_FB = readFx<Record<string, unknown>>("notes-fake-feedback.json");
  const enq = async <T,>(f: () => Promise<T>) => f();
  const T0 = "2026-11-27T12:00:00.000Z";
  const asTurns = (raw: RealRaw): Turn[] => raw.turns.map((t) => ({
    idx: t.idx, role: t.label === "B" ? "user" : "assistant", text: t.text,
    started_at: new Date(Date.parse(T0) + t.start_ms).toISOString(), duration_ms: t.end_ms - t.start_ms, source: "upload",
  }));
  const TURNS3 = asTurns(RAW);
  const ctx = { interviewer_title: "Director of Product", company: COMPANY, basis: "company_role" as const };

  // ---- the practice prompt is byte-identical (hash recorded against the tree before phase 3, re-recorded after the fixture pay figure changed; not a baseline file) ----
  const PRACTICE_SHA = "386fc33e5d17215de72d863055ac38ae69bcd612494bdec07cef3036ecc9beea";
  const sha = practiceFingerprint();
  ok(sha === PRACTICE_SHA, "practice notes prompts, markdown and delivery details hash the same as before phase 3", sha.slice(0, 12));

  // ---- verifyRealPlan (G19) ----
  const v = verifyRealPlan(FAKE_PLAN, TURNS3, ctx);
  const qTurns = v.plan ? v.plan.questions.map((q) => TURNS3.find((t) => askedQuestionId(t.text, v.plan!) === q.id && t.role === "assistant")?.idx) : [];
  ok(!!v.plan && v.kept === 3 && v.dropped === 5, "verifyRealPlan keeps 3 of 8 raw questions", `kept=${v.kept} dropped=${v.dropped}`);
  ok(eq(qTurns, [2, 8, 16]), "kept questions sit on interviewer turns 2, 8 and 16, in turn order", qTurns.join(","));
  const keptText = (v.plan?.questions ?? []).map((q) => q.text).join(" | ");
  ok(!keptText.includes("led the routing platform"), "a question on a candidate turn is dropped");
  ok(!keptText.includes("prioritise when the deadline"), "a paraphrase (no verbatim span, no trailing question) is dropped");
  ok(!/salary|\$2M/.test(keptText), "a pay question (private turn) and a question with a pay figure are dropped");
  ok(!keptText.includes("stakeholder who keeps changing"), "a second question in one turn is dropped (the first is kept)");
  ok(!!v.plan && PlanSchema.safeParse(v.plan).success && eq(v.plan.questions.map((q) => q.id), ["q1", "q2", "q3"]) && v.plan.questions.every((q) => q.priority === "core" && q.jd_requirement === null && q.alternate === null),
    "the plan passes Plan.parse; ids q1…; priority core; no JD requirement or alternate");
  ok(!!v.plan && v.plan.questions.every((q) => TURNS3.some((t) => t.role === "assistant" && askedQuestionId(t.text, v.plan!) === q.id)),
    "askedQuestionId finds every kept question");
  ok(!!v.plan && v.plan.interviewer.name === "Interviewer" && v.plan.interviewer.title === "Director of Product" && eq(v.plan.boosted_keywords, [COMPANY]) && v.plan.case_facts === null,
    "persona Interviewer with the title; keywords = company; no case facts");
  ok(!!v.plan && v.plan.questions[0].intent.startsWith("Ownership:") && v.plan.questions[2].intent === "Question 3: own action, decision and result.",
    "intent kept with a Label: prefix, else the fixed Question N line");
  ok(!!v.plan && eq(v.plan.questions[0].follow_ups, ["What did you personally own in that rebuild?"]) && eq(v.plan.questions[1].follow_ups, [REAL_FALLBACK_FOLLOW_UP]),
    "follow-ups: verbatim later interviewer spans, else the fallback");
  // the cap: 15 distinct questions on 15 interviewer turns
  const words = ["pricing", "onboarding", "retention", "migration", "analytics", "search", "checkout", "mobile", "routing", "billing", "reporting", "alerts", "inventory", "forecasting", "scheduling"];
  const capTurns: Turn[] = words.flatMap((w, i) => [
    { idx: i * 2, role: "assistant" as const, text: `Tell me about the ${w} project you shipped and what happened next?`, started_at: T0, duration_ms: 5000, source: "upload" as const },
    { idx: i * 2 + 1, role: "user" as const, text: "I shipped it with the team and measured the result every week after the launch.", started_at: T0, duration_ms: 9000, source: "upload" as const },
  ]);
  const capRaw: RealPlanRaw = { questions: words.map((w, i) => ({ asked_turn_idx: i * 2, text: `Tell me about the ${w} project you shipped and what happened next?`, intent: "x", follow_ups: [] })) };
  const vc = verifyRealPlan(capRaw, capTurns, ctx);
  ok(vc.kept === 12 && !!vc.plan && PlanSchema.safeParse(vc.plan).success && vc.plan.questions[11].id === "q12"
    && vc.plan.questions.every((q, i) => askedQuestionId(capTurns[i * 2].text, vc.plan!) === q.id), "capped at 12; each still found on its own turn", `kept=${vc.kept}`);
  // a short behavioural question (3 content words) is kept and found
  const shortTurns: Turn[] = [
    { idx: 0, role: "assistant", text: "Thanks. Tell me about a time you disagreed with an engineering lead.", started_at: T0, duration_ms: 4000, source: "upload" },
    { idx: 1, role: "user", text: "The lead wanted to rebuild the permissions model before launch and I disagreed with the timing.", started_at: T0, duration_ms: 9000, source: "upload" },
  ];
  const vs = verifyRealPlan({ questions: [{ asked_turn_idx: 0, text: "Tell me about a time you disagreed with an engineering lead.", intent: "x", follow_ups: [] }] }, shortTurns, ctx);
  ok(vs.kept === 1 && !!vs.plan && askedQuestionId(shortTurns[0].text, vs.plan) === "q1", "a 3-content-word behavioural question is kept and found", `kept=${vs.kept}`);
  // zero questions
  const vz =verifyRealPlan({ questions: [FAKE_PLAN.questions[1], FAKE_PLAN.questions[6]] }, TURNS3, ctx);
  ok(vz.plan === null && vz.kept === 0, "only bad questions: no plan (the job reports the fixed zero-questions error)");

  // ---- the end-to-end fixture run: needs_input → speakers → question pass → notes → done ----
  const calls = { plan: 0, notes: 0 };
  let planPrompt = "";
  let notesPrompt = "";
  let planOut: RealPlanRaw = FAKE_PLAN;
  const FAKE: CompleteFn = (async (o: { system: string; prompt: string }) => {
    if (o.system.includes("questions an interviewer actually asked")) { calls.plan++; planPrompt = o.prompt; return planOut; }
    calls.notes++; notesPrompt = o.prompt;
    return structuredClone(FAKE_FB);
  }) as unknown as CompleteFn;
  setRealNotesLlm(FAKE);

  const R = createSession(input(), "Real fixture notes");
  created.push(R.id);
  updateSession(R.id, { real: { ...realSpec, hide_names: [], speakers: { mode: "diarized", labels: ["A", "B"], me: null } }, status: "needs_input" });
  writeArtifact(R.id, "real_raw.json", RAW);
  const sub = submitSpeakers(R.id, { me: "B" }, enq);
  ok(sub.status === "analyzing", "POST speakers starts the notes job", sub.status);
  await waitRealNotes(R.id);
  const sR = getSession(R.id)!;
  const fbR = readJsonArtifact<Feedback>(R.id, "feedback.json");
  const planR = readJsonArtifact<unknown>(R.id, "plan.json");
  const jobR = readJsonArtifact<JobProgress>(R.id, "job.json");
  ok(sR.status === "done" && sR.error === null && !!fbR && FeedbackSchema.safeParse(fbR).success && !!readTextArtifact(R.id, "feedback.md") && !!readJsonArtifact<FeedbackMeta>(R.id, "feedback.meta.json"),
    "the fixture run ends done with feedback.json, feedback.md and feedback.meta.json", sR.status);
  ok(PlanSchema.safeParse(planR).success && (planR as Plan).questions.length === 3 && !!sR.plan_summary, "plan.json written from the question pass (3 questions); plan_summary set");
  ok(jobR?.kind === "real_notes" && jobR.state === "done" && eq(jobR.steps.map((s) => `${s.key}:${s.state}`), ["questions:done", "delivery:done", "analyze:done", "verify:done", "compile:done"]),
    "job.json: real_notes with questions, delivery, analyze, verify, compile done", jobR?.steps.map((s) => s.key).join(","));
  ok(fbR?.overall.outcome === "not_enough_signal" && sR.outcome === null, "overall.outcome is forced to not_enough_signal (the fake said would_advance); Session.outcome stays null");
  ok(calls.plan === 1 && calls.notes === 1, "one question pass, one notes call", `plan=${calls.plan} notes=${calls.notes}`);

  // prompts
  ok(planPrompt.includes("Never write a person's name") && !planPrompt.includes("130k") && !planPrompt.includes("salary expectations"),
    "question-pass prompt: no-name rule; pay and logistics turns left out");
  ok(planPrompt.includes(TURNS3[2].text) && !planPrompt.includes("the operations group plan staffing"), "question-pass prompt: interviewer turns in full, candidate turns cut to 20 words");
  ok(notesPrompt.includes(REAL_RULE_NO_PREDICTION) && notesPrompt.includes(REAL_RULE_NO_NAME) && notesPrompt.includes(PAY_NOTES_RULE),
    "real notes prompt: the no-prediction, no-name and pay rules");
  ok(!/Difficulty/.test(notesPrompt) && notesPrompt.startsWith("# Real interview (transcribed from a recording)") && notesPrompt.includes(REAL_QUESTIONS_HEADING)
    && notesPrompt.includes("Director of Product (a title only)") && notesPrompt.includes('outcome = "not_enough_signal" (always, for a real interview)'),
    "real notes prompt: real header with no Difficulty line, questions heading, fixed outcome line");
  ok(!/screen_report|level_read|practical:/.test(notesPrompt), "real notes prompt: no screen report, level read or practical card");
  const deliveryR = readJsonArtifact<DeliveryMetrics>(R.id, "delivery.json")!;
  const sessR = getSession(R.id)!;
  const promptAgain = buildFeedbackPrompt(sessR, planR as Plan, TURNS3, deliveryR, null, true, null, null, []);
  ok(promptAgain.includes(REAL_RULE_NO_PREDICTION) && !promptAgain.includes("Difficulty"), "buildFeedbackPrompt on a real session (positional signature unchanged)");

  // markdown and masking
  const mdR = readTextArtifact(R.id, "feedback.md") ?? "";
  ok(mdR.startsWith("# Real interview notes: ") && !mdR.includes("Estimate") && !mdR.includes("one model's estimate"), "feedback.md: real title, no Estimate line, no estimate caption");
  const fbText = JSON.stringify(fbR);
  ok(!fbText.includes("130k") && fbText.includes("[amount]"), "notes: the amount said in a pay turn is masked after the quote check");
  const rawTr = readJsonArtifact<Turn[]>(R.id, "transcript.json")!;
  const shown = buildSessionDetail(sessR).transcript!;
  ok(rawTr.find((t) => t.idx === 13)!.text.includes("$130k") && !shown.find((t) => t.idx === 13)!.text.includes("130k") && shown.find((t) => t.idx === 13)!.text.includes("[amount]"),
    "the private turn is masked in buildSessionDetail().transcript and raw in transcript.json");
  ok(shown.find((t) => t.idx === 3)!.text === rawTr.find((t) => t.idx === 3)!.text && shown.find((t) => t.idx === 10)!.text.includes("$2M"), "turns outside the private filter are shown as stored");
  const practiceTurns = readJsonArtifact<Turn[]>(created[0], "transcript.json");
  ok(eq(buildSessionDetail(getSession(created[0])!).transcript, practiceTurns), "a practice session's transcript is returned unchanged");
  ok(maskRealTranscript(null) === null, "maskRealTranscript(null) is null");

  // fillers (G17)
  ok(deliveryR.speech?.fillers_unreliable === true && Object.values(deliveryR.speech.fillers).reduce((n, x) => n + x, 0) > 0, "delivery.json: fillers_unreliable set on a recording (the raw counts stay)");
  const st = speechText(deliveryR.speech)!;
  const plain = speechText({ ...deliveryR.speech!, fillers_unreliable: undefined })!;
  ok(!/um\/uh/.test(st) && /pace/.test(st) && /um\/uh/.test(plain), "speechText omits um/uh for the flag and keeps it without");
  ok(speechText({ ...speechStats([]), fillers_unreliable: true }) === null, "speechText with the flag and no pace: nothing to say");
  ok(!/um\/uh/.test(deliveryDetail(deliveryR)) && /um\/uh/.test(deliveryDetail({ ...deliveryR, speech: { ...deliveryR.speech!, fillers_unreliable: undefined } })), "deliveryDetail honours the flag");
  const pdR = progressDelivery(deliveryR, rawTr);
  const pdP = progressDelivery({ ...deliveryR, speech: { ...deliveryR.speech!, fillers_unreliable: undefined } }, rawTr);
  ok(pdR.fillers_total === null && pdR.fillers_per_min === null && pdP.fillers_total !== null && pdR.wpm_median === pdP.wpm_median, "progressDelivery: fillers null for a flagged session; pace kept");
  ok(/not counted/.test(notesPrompt) && /um\/uh are not counted/.test(mdR), "notes prompt and markdown say um/uh are not counted");

  // re-run reuses plan.json (G19 written once)
  launchReal(R.id, enq);
  await waitRealNotes(R.id);
  ok(getSession(R.id)?.status === "done" && calls.plan === 1 && calls.notes === 2, "a re-run reuses plan.json: no second question pass", `plan=${calls.plan} notes=${calls.notes}`);

  // re-takes (G23)
  const fbParsed = FeedbackSchema.parse(readJsonArtifact(R.id, "feedback.json"));
  const spec = resolveSpec(sessR, planR as Plan, rawTr, fbParsed, { kind: "question", question_id: "q1" });
  const dp = spec ? drillPlanFor(sessR, planR as Plan, spec) : null;
  ok(!!dp && dp.interviewer.title === "Interviewer" && dp.interviewer.name === "Nolan" && !JSON.stringify(dp).includes("Director of Product"),
    "drillPlanFor on a real parent: persona after the voice, title Interviewer, no interviewer title");
  const dr = createDrill(R.id, { kind: "question", question_id: "q1" });
  created.push(dr.id);
  const dv = drillView(dr.id);
  const dPlan = readJsonArtifact<Plan>(dr.id, "plan.json")!;
  ok(dv.parent?.real === true && dv.parent.real_date === "2026-11-27" && dPlan.interviewer.title === "Interviewer" && !JSON.stringify(dPlan).includes("Director of Product"),
    "a re-take from a real parent: DrillView.parent.real and real_date; its plan has no interviewer title");
  const drP = createDrill(created[0], { kind: "question", question_id: "q1" });
  created.push(drP.id);
  const pv = drillView(drP.id).parent;
  ok(!!pv && !("real" in pv) && !("real_date" in pv), "a re-take from a practice parent: DrillView.parent has no real keys");

  // re-pick discards everything built from the old voices; the zero-question error
  updateSession(R.id, { status: "error", error: { stage: "feedback", message: "x" } });
  // the model names the same interviewer turns as before, but with the voices swapped they are now his turns
  planOut = { questions: [FAKE_PLAN.questions[0], FAKE_PLAN.questions[3], FAKE_PLAN.questions[7]] };
  submitSpeakers(R.id, { me: "A" }, enq);
  const goneNow = REAL_DERIVED_FILES.every((n) => !fs.existsSync(path.join(realDir(R.id), n)));
  await waitRealNotes(R.id);
  const sRe = getSession(R.id)!;
  ok(goneNow, "re-pick discards plan.json, feedback.json, feedback.md, feedback.meta.json and delivery.json before the notes job", REAL_DERIVED_FILES.length.toString());
  ok(calls.plan === 2 && sRe.status === "error" && sRe.error?.stage === "feedback" && sRe.error.message === REAL_NO_QUESTIONS && !fs.existsSync(path.join(realDir(R.id), "plan.json")),
    "the swapped voices give zero questions: the fixed error at stage feedback, no plan.json", sRe.error?.message === REAL_NO_QUESTIONS ? "fixed message" : String(sRe.status));
  ok(sRe.outcome === null && sRe.plan_summary === null, "after the re-pick: outcome and plan_summary cleared");
  // picking the right voice again rebuilds everything
  planOut = FAKE_PLAN;
  submitSpeakers(R.id, { me: "B" }, enq);
  await waitRealNotes(R.id);
  ok(getSession(R.id)?.status === "done" && calls.plan === 3 && !!readJsonArtifact(R.id, "feedback.json"), "picking the right voice again rebuilds plan.json and the notes");

  // an LLM failure in the notes call ends at stage feedback
  setRealNotesLlm((async (o: { system: string }) => {
    if (o.system.includes("questions an interviewer actually asked")) return FAKE_PLAN;
    throw new LlmError("timeout", "Claude took too long. Try again.");
  }) as unknown as CompleteFn);
  launchReal(R.id, enq);
  await waitRealNotes(R.id);
  ok(getSession(R.id)?.status === "error" && getSession(R.id)?.error?.stage === "feedback" && getSession(R.id)?.error?.message === "Claude took too long. Try again.",
    "an LLM error in the notes call: error at stage feedback with the LLM's user message");
  setRealNotesLlm(NO_LLM);

  // computeDelivery on the real turns is the practice function (no new delivery code)
  ok(eq(computeDelivery(rawTr, planR as Plan, { candidate_interruptions: null, interruptions_both_directions: null, call_minutes: null }).answers, deliveryR.answers),
    "delivery answers come from computeDelivery unchanged");
}

// =====================================================================================================
// Phase 4: lessons across real interviews (G25, G26, G27)
// =====================================================================================================
console.log("\n# Phase 4");
{
  const CO4 = "Contoso Phase Four";
  const CO4B = "Northwind Phase Four";
  const Q_ROADMAP = "How do you decide what goes on the roadmap each quarter?";
  const Q_ROADMAP_PARA = "How do you decide what goes onto your roadmap every quarter?";
  const Q_PAY = "What are your salary expectations for this role?";
  const Q_LAUNCH = "Tell me about a launch that went badly and what you learned from it?";
  const Q_PRACTICE = "Tell me about a platform you rebuilt and what changed?";
  const in4 = (company: string) => SetupInput.parse({
    company, role: ROLE, round: "hiring_manager", difficulty: "realistic", length_min: 20, voice_id: "nolan",
    share_background_summary: false, check_against_career_history: false,
  });
  const plan4 = (company: string, qs: string[]): Plan => ({
    ...buildDebriefPlan(in4(company)), interviewer: { name: "Interviewer", title: "Interviewer" },
    questions: qs.map((text, i) => ({ id: `q${i + 1}`, priority: "core" as const, text, intent: i === 0 ? "Prioritisation: a clear rule and a result." : `Question ${i + 1}: own action, decision and result.`, jd_requirement: null, follow_ups: ["What did you decide?"], alternate: null })),
  });
  /** Interviewer turn i*2 asks question i; the answer is turn i*2+1. */
  const turns4 = (qs: string[]): Turn[] => qs.flatMap((q, i) => [
    { idx: i * 2, role: "assistant" as const, text: q, started_at: at(i * 60), duration_ms: 5000, source: "upload" as const },
    { idx: i * 2 + 1, role: "user" as const, text: /salary/.test(q) ? "Around 130k base would work for me." : ANSWER, started_at: at(i * 60 + 10), duration_ms: 40_000, source: "upload" as const },
  ]);
  const fb4 = (problem: string): Feedback => FeedbackSchema.parse({
    enough_signal: true, overall: { read: "x", outcome: "not_enough_signal", reason: "x" },
    went_well: [{ point: "x", turn_idx: 1, quote: "I led the routing platform rebuild across three teams" }], gaps: [],
    improvements: [{ question_id: "q1", turn_idx: 1, problem, change: "Lead with the rule you used.", better_outline: [], facts_used: [] }],
    accuracy: [], asked_questions: false, next_practice: { drills: [], suggested_setup: "" },
    answer_tags: [{ turn_idx: 1, competencies: ["prioritisation_execution"], story: null }],
  });
  const mk4 = (company: string, real: boolean, qs: string[], problem: string, status: Session["status"] = "done", round: RealSpec["real_round"] = "hiring_manager"): string => {
    const s = createSession(in4(company), real ? "Real p4" : "Practice p4");
    created.push(s.id);
    writeArtifact(s.id, "plan.json", plan4(company, qs));
    writeArtifact(s.id, "transcript.json", turns4(qs));
    writeArtifact(s.id, "feedback.json", fb4(problem));
    updateSession(s.id, { status, transcript_source: real ? "upload" : "phonic", outcome: null, ...(real ? { real: { ...realSpec, real_round: round } } : {}) });
    return s.id;
  };

  // ---- G25: practiceHistory ----
  const P4 = mk4(CO4, false, [Q_PRACTICE], "Practice problem p4.");
  await pause();
  const Cpre = createSession(in4(CO4), "Current p4 before");
  created.push(Cpre.id);
  const histBefore = practiceHistory(getSession(Cpre.id)!);
  const progBefore = strip(buildProgress());
  await pause();
  // a real interview for another job must not change this job's history
  const R4b = mk4(CO4B, true, [Q_ROADMAP_PARA, Q_PAY], "Real problem other job.");
  const Cpre2 = createSession(in4(CO4), "Current p4 before, again");
  created.push(Cpre2.id);
  const histOther = practiceHistory(getSession(Cpre2.id)!);
  ok(!!histBefore && eq(histOther, histBefore), "a job with no real session: practiceHistory equals the practice-only result (deep equal)", `${histBefore?.asked_before.length ?? 0} asked`);
  await pause();
  const R4a = mk4(CO4, true, [Q_ROADMAP, Q_PAY, Q_LAUNCH], "Real problem p4.");
  await pause();
  const C4 = createSession(in4(CO4), "Current p4");
  created.push(C4.id);
  const h4 = practiceHistory(getSession(C4.id)!);
  ok(eq(h4?.asked_before.slice(0, 2), [Q_ROADMAP, Q_LAUNCH]) && h4?.asked_before.includes(Q_PRACTICE) === true, "real questions first in asked_before, then practice ones", `${h4?.asked_before.length ?? 0} asked`);
  ok(h4?.items[0]?.problem === "Real problem p4." && h4.items[0].asked_as === Q_ROADMAP && h4.items.some((i) => i.problem === "Practice problem p4."), "the real improvement is first in items, practice items follow", `${h4?.items.length ?? 0} items`);
  ok(!h4?.asked_before.includes(Q_PAY) && !JSON.stringify(h4).includes("salary") && !JSON.stringify(h4).includes("Real problem other job."), "no private question; nothing from another job's real interview");
  ok((h4?.asked_before.length ?? 0) <= 10 && (h4?.items.length ?? 0) <= 3, "caps of 10 and 3 hold");
  updateSession(R4a, { status: "analyzing" });
  const partsPending = realHistoryParts(getSession(R4a)!);
  ok(partsPending.items.length === 0 && eq(partsPending.asked, [Q_ROADMAP, Q_LAUNCH]), "a real interview whose notes are not done adds its questions only");
  updateSession(R4a, { status: "done" });

  // ---- G27: Progress real view ----
  const progAfter = strip(buildProgress());
  ok(eq(progAfter, progBefore) && eq(strip(buildProgress("practice")), progAfter), "practice buildProgress is unchanged with real fixtures present", `${progAfter.sessions.length} sessions`);
  ok(!("view" in progAfter) && !("repeated_questions" in progAfter), "the practice payload has no view or repeated_questions key");
  const realIds = new Set(listSessions().filter((li) => li.real).map((li) => li.id));
  const pr = buildProgress("real");
  ok(pr.view === "real" && pr.sessions.length > 0 && pr.sessions.every((s) => realIds.has(s.id)) && pr.sessions.some((s) => s.id === R4a) && !pr.sessions.some((s) => s.id === P4),
    "buildProgress(\"real\") lists real sessions only", `${pr.sessions.length} sessions`);
  const rq = pr.repeated_questions ?? [];
  const road = rq.find((r) => r.session_ids.includes(R4a) && r.session_ids.includes(R4b));
  ok(!!road && road.count === 2 && road.jobs === 2 && road.text === Q_ROADMAP_PARA, "a paraphrase asked in two real interviews (>= 0.6 both ways) is one repeated question; text first seen", road ? `count=${road.count} jobs=${road.jobs}` : "none");
  ok(!rq.some((r) => /salary/i.test(r.text)) && rq.every((r) => r.count >= 2 && r.session_ids.length === r.count), "the pay question asked in both is left out; every entry has two or more sessions");
  const once = repeatedQuestions([{ id: "a", created_at: at(1), job_key: "co:x", questions: [Q_ROADMAP, Q_ROADMAP_PARA, Q_ROADMAP] }]);
  ok(once.length === 0, "one session asking a question twice is not repeated");
  const loose = repeatedQuestions([
    { id: "a", created_at: at(1), job_key: "co:x", questions: [Q_ROADMAP] },
    { id: "b", created_at: at(2), job_key: "co:x", questions: ["How do you decide on the roadmap for platform migrations and pricing experiments?"] },
  ]);
  ok(loose.length === 0, "a question overlapping one way only is not clustered");
  const ordered = repeatedQuestions([
    { id: "a", created_at: at(1), job_key: "co:x", questions: [Q_LAUNCH, Q_ROADMAP] },
    { id: "b", created_at: at(2), job_key: "co:x", questions: [Q_ROADMAP, Q_LAUNCH] },
    { id: "c", created_at: at(3), job_key: "co:y", questions: [Q_ROADMAP] },
  ]);
  ok(eq(ordered.map((r) => [r.text, r.count, r.jobs]), [[Q_ROADMAP, 3, 2], [Q_LAUNCH, 2, 1]]), "order: count desc; jobs counted by job key");

  // ---- G26: Add to my drills ----
  ok(realItemId(R4a, "q1") === `gen-real-${R4a}-q1` && REP_ITEM_ID_RE.test(realItemId(R4a, "q1")!), "item id gen-real-<session id>-<qid> matches REP_ITEM_ID_RE");
  ok(realRepRound("recruiter") === "recruiter" && realRepRound("hiring_manager") === "hiring_manager" && realRepRound("technical") === "behavioral" && realRepRound("other") === "behavioral",
    "round: recruiter and hiring_manager kept, everything else behavioral");
  const refused = realItem(R4a, plan4(CO4, [Q_PAY]).questions[0], "hiring_manager", []);
  ok("refused" in refused && refused.refused === "blocked", "a pay question is refused (blockedText)");
  const r1 = addRealSet(R4a, undefined);
  const lib1 = readLibrary();
  const set1 = lib1.sets.filter((x) => x.source_session_id === R4a);
  const items1 = set1[0]?.items ?? [];
  ok(r1.added === 2 && r1.skipped === 1 && set1.length === 1 && set1[0].id === r1.set_id && set1[0].dropped === 1, "from-real: 2 added, the pay question skipped; one set for the session", `added=${r1.added} skipped=${r1.skipped}`);
  ok(items1.every((i) => RepItemSchema.safeParse(i).success && i.origin === "real" && i.anchor === null && i.keywords.length === 0) && RepSetSchema.safeParse(set1[0]).success,
    "items pass the RepItem schema with origin real, no anchor, no keywords; the set passes RepSet");
  ok(eq(items1.map((i) => i.id), [`gen-real-${R4a}-q1`, `gen-real-${R4a}-q3`]) && items1[0].text === Q_ROADMAP && items1.every((i) => i.round === "hiring_manager"),
    "item ids and text from the plan; round from the real round");
  ok(eq(items1[0].competencies, ["prioritisation_execution"]) && eq(items1[1].competencies, ["communication"]), "competencies from the answer's answer_tags, else communication");
  ok(set1[0].company === CO4 && set1[0].resume_id === null && set1[0].used_career_history === false, "set fields: company from the session; no resume; no career history");
  // a second call rebuilds the same set
  addRealSet(R4a, undefined);
  const lib2 = readLibrary();
  const bogus = { ...items1[1], id: `gen-real-${R4a}-q9` };
  const s2 = lib2.sets.find((x) => x.source_session_id === R4a)!;
  // plant an extra item, then a full call replaces the set's items
  addSet({ ...s2, items: [...s2.items, bogus] });
  const r3 = addRealSet(R4a, undefined);
  const s3 = readLibrary().sets.filter((x) => x.source_session_id === R4a);
  ok(s3.length === 1 && s3[0].id === r1.set_id && s3[0].items.length === 2 && !s3[0].items.some((i) => i.id === bogus.id) && r3.added === 2, "a second call replaces the set (same id, one set, items rebuilt)");
  const r4 = addRealSet(R4a, ["q2"]);
  const s4 = readLibrary().sets.filter((x) => x.source_session_id === R4a);
  ok(r4.added === 0 && r4.skipped === 1 && s4.length === 1 && s4[0].items.length === 2, "naming only the pay question: nothing added, earlier items kept", `added=${r4.added} skipped=${r4.skipped}`);
  ok(codeOf(() => addRealSet(P4, undefined)) === "not_real", "from-real on a practice session: 409 not_real");
  const N1 = mk4(CO4, true, [Q_LAUNCH], "x", "analyzing");
  ok(codeOf(() => addRealSet(N1, undefined)) === "not_done", "from-real on an unfinished real session: 409 not_done");
  const N2 = createSession(in4(CO4), "Real p4 no plan");
  created.push(N2.id);
  updateSession(N2.id, { status: "done", real: realSpec });
  ok(codeOf(() => addRealSet(N2.id, undefined)) === "not_done", "from-real on a real session with no plan.json: 409 not_done");
  const N3 = mk4(CO4, true, [Q_PAY], "x");
  ok(codeOf(() => addRealSet(N3, undefined)) === "no_items", "from-real with every question refused: 409 no_items, nothing written");
  ok(!readLibrary().sets.some((x) => x.source_session_id === N3), "no set for a session with nothing to add");

  // ---- the route over HTTP ----
  const app = express();
  app.use(express.json());
  registerRepRoutes(app, { enqueue: async (f) => f() });
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    void _next;
    if (err instanceof HttpError) res.status(err.status).json({ error: { code: err.code, message: err.message } });
    else res.status(500).json({ error: { code: "internal", message: "x" } });
  });
  const srv = app.listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const post = (body: unknown) => fetch(`${base}/api/reps/from-real`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const h1 = await post({ session_id: R4a, question_ids: ["q1"] });
  const j1 = (await h1.json()) as { set_id: string; added: number; skipped: number };
  ok(h1.status === 201 && j1.set_id === r1.set_id && j1.added === 1 && j1.skipped === 0, "POST /api/reps/from-real: 201 { set_id, added, skipped }");
  const h2 = await post({ session_id: P4 });
  ok(h2.status === 409 && ((await h2.json()) as { error: { code: string } }).error.code === "not_real", "POST on a practice session: 409 not_real");
  ok((await post({ session_id: "nope" })).status === 400 && (await post({ session_id: R4a, question_ids: ["../x"] })).status === 400, "a bad body: 400");
  await new Promise((r) => srv.close(r));
}

// =====================================================================================================
// Phase 5: transcript import (G28)
// =====================================================================================================
console.log("\n# Phase 5: transcript import");
{
  const reasonOf = (f: () => unknown): string => {
    try { f(); return "ok"; } catch (e) { return e instanceof TranscriptError ? e.reason : `throw:${(e as Error).name}`; }
  };
  const ANSWER = "Sure, last year I led the launch of a self-serve onboarding flow for our analytics product. I owned the roadmap, worked with two engineering teams, and we cut the time to a first dashboard from three days to about four hours.";
  const ANSWER2 = "We looked at where new accounts dropped off, and most stalled at connecting a data source, so we built guided connectors first and tested them with ten customers before the wider release went out.";
  const VTT = [
    "WEBVTT", "",
    "1", "00:00:01.000 --> 00:00:05.500", "<v Zqxa Lee>Thanks for joining today. Can you walk me through a product you launched recently?</v>", "",
    "2", "00:00:06.000 --> 00:00:21.000", `<v Pat Doe>${ANSWER}</v>`, "",
    "3", "00:00:22.000 --> 00:00:24.000", "<v Zqxa Lee>How did you decide what to build first?</v>", "",
    "4", "00:00:25.000 --> 00:00:38.000", `<v Pat Doe>${ANSWER2}</v>`, "",
  ].join("\n");
  const pv = parseTranscript(VTT);
  ok(pv.format === "vtt" && pv.timed && pv.raw.turns.length === 4, "vtt with <v> voices: 4 timed turns", `${pv.format} ${pv.raw.turns.length}`);
  ok(pv.raw.from_file === true && pv.raw.names?.A === "Zqxa Lee" && pv.raw.names?.B === "Pat Doe", "speaker names kept as local labels A and B");
  ok(pv.raw.turns[1].start_ms === 6000 && pv.raw.turns[1].end_ms === 21000 && pv.raw.turns[1].label === "B", "cue times become turn times");
  ok(!pv.raw.turns.some((t) => /<|>/.test(t.text)), "cue tags are stripped from the text");

  const ZOOM = VTT.replace(/<v Zqxa Lee>/g, "Zqxa Lee: ").replace(/<v Pat Doe>/g, "Pat Doe: ").replace(/<\/v>/g, "");
  const pz = parseTranscript(ZOOM);
  ok(pz.raw.names?.A === "Zqxa Lee" && pz.raw.turns.length === 4 && !pz.raw.turns[0].text.startsWith("Zqxa"), "Zoom vtt 'Name: text' cues: the prefix becomes the speaker");

  const SRT = ZOOM.replace(/^WEBVTT\n\n/, "").replace(/(\d\d:\d\d:\d\d)\.(\d\d\d)/g, "$1,$2");
  const ps = parseTranscript(SRT);
  ok(detectFormat(SRT) === "srt" && ps.format === "srt" && ps.raw.turns.length === 4 && ps.timed, "srt with comma milliseconds parses the same");

  const OTTER = `Zqxa Lee  0:01\nThanks for joining today. Can you walk me through a product you launched recently?\n\nPat Doe  0:06\n${ANSWER}\n\nZqxa Lee  0:22\nHow did you decide what to build first?\n\nPat Doe  0:25\n${ANSWER2}\n`;
  const po = parseTranscript(OTTER);
  ok(po.format === "txt" && po.timed && po.raw.turns.length === 4 && po.raw.turns[2].start_ms === 22000, "Otter txt (name + time header lines) parses with times");

  const PLAIN = `Zqxa Lee: Thanks for joining today. Can you walk me through a product you launched recently?\nPat Doe: ${ANSWER}\nIt went well overall.\nZqxa Lee: How did you decide what to build first?\nPat Doe: ${ANSWER2}`;
  const pp = parseTranscript(PLAIN);
  ok(!pp.timed && pp.raw.turns.length === 4 && pp.raw.turns.every((t) => t.end_ms === t.start_ms), "plain 'Name: text' txt: untimed, zero-length turns");
  ok(pp.raw.turns[1].text.endsWith("It went well overall."), "a line without a name continues the turn before it");
  ok(pp.raw.turns.every((t, i) => i === 0 || t.start_ms > pp.raw.turns[i - 1].start_ms), "untimed turns keep their order with estimated starts");
  const tp = buildTranscript(pp.raw, "B", [], realT0("2026-11-28"));
  ok(tp.filter((t) => t.role === "user").every((t) => t.duration_ms === 0), "untimed answers carry no duration, so delivery estimates them");
  const dp = computeDelivery(tp, { questions: [] } as unknown as Plan, { candidate_interruptions: null, interruptions_both_directions: null, call_minutes: null });
  ok(dp.answers.every((a) => a.estimated) && (dp.speech?.wpm_median ?? null) === null, "untimed: answer lengths estimated, no pace");

  ok(reasonOf(() => parseTranscript("")) === "empty", "empty text: empty");
  ok(reasonOf(() => parseTranscript(`${ANSWER} ${ANSWER2}`)) === "noSpeakers", "no names and no times: noSpeakers");
  ok(reasonOf(() => parseTranscript(`Pat Doe: ${ANSWER}\nPat Doe: ${ANSWER2}`)) === "oneSpeaker", "one named speaker: oneSpeaker");
  ok(reasonOf(() => parseTranscript("Zqxa Lee: Hi there.\nPat Doe: Hello, thanks.")) === "tooShort", "under 40 words: tooShort");
  ok(reasonOf(() => decodeTranscript(Buffer.from([0, 1, 2, 0, 0, 255, 0, 9, 0, 0, 0, 0]))) === "unreadable", "binary bytes: unreadable");
  const u16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(PLAIN, "utf16le")]);
  ok(decodeTranscript(u16) === PLAIN.replace(/\r\n?/g, "\n"), "UTF-16 LE with a BOM decodes");
  ok(parseClock("1:02:03.4") === 3_723_400 && parseClock("02:03,456") === 123_456 && parseClock("2:75") === null, "parseClock reads h:mm:ss.f and mm:ss,fff; refuses bad seconds");

  // ---- the route ----
  const sessionsDir = path.join(config.dataDir, "sessions");
  const folders = () => { try { return fs.readdirSync(sessionsDir).length; } catch { return 0; } };
  const META5 = {
    company: "Contoso Phase Five", real_round: "hiring_manager", real_date: "2026-11-28", hide_names: ["Zqxa"],
    check_against_career_history: false, claude_consent: true, source: "transcript",
  };
  const req5 = (body: string | Buffer, ct = "text/vtt", meta: unknown = META5, extra: Record<string, string> = {}) =>
    Object.assign(Readable.from([Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8")]), {
      headers: { "content-type": ct, "x-real-meta": Buffer.from(JSON.stringify(meta), "utf8").toString("base64url"), ...extra } as Record<string, string>,
    });
  const up5 = async (r: Parameters<typeof acceptUpload>[0], o: Parameters<typeof acceptUpload>[1] = {}) => {
    try { return { code: "ok", id: (await acceptUpload(r, o)).id }; } catch (e) { return { code: e instanceof HttpError ? e.code : `throw:${(e as Error).name}`, id: "" }; }
  };
  const n5 = folders();
  const noClaude5 = { ...META5 } as Record<string, unknown>; delete noClaude5.claude_consent;
  ok((await up5(req5(VTT, "text/vtt", noClaude5))).code === "consent_required", "transcript without the Claude consent: consent_required");
  ok((await up5(req5(VTT, "audio/mp4"))).code === "bad_content_type", "transcript sent as audio: 415");
  ok((await up5(req5(VTT, "text/vtt", META5, { "content-length": String(3 * 1024 * 1024) }))).code === "too_large", "Content-Length over 2 MB: 413");
  ok((await up5(req5(VTT, "text/vtt"), { maxBytes: 100 })).code === "too_large", "a body over the cap: 413");
  ok((await up5(req5(`${ANSWER} ${ANSWER2}`, "text/plain"))).code === "bad_transcript", "a transcript with no speakers: 400 bad_transcript");
  ok(folders() === n5, "no refused transcript left anything on disk", `${folders() - n5}`);

  const good = await up5(req5(VTT, "text/vtt"), { tools: async () => ({ ffmpeg: false, transcriber: false }) });
  ok(good.code === "ok", "a vtt transcript is accepted without ffmpeg or whisper", good.code);
  created.push(good.id);
  const s5 = getSession(good.id);
  ok(s5?.status === "needs_input" && s5.real?.source === "transcript" && s5.real.recording_consent_at === null && !!s5.real.claude_consent_at, "session: needs_input, source transcript, no recording consent");
  ok(s5?.real?.engine?.transcriber === "import" && s5.real.engine.model === "vtt" && s5.real.speakers?.labels.join() === "A,B", "engine import/vtt and labels A,B");
  ok(!s5?.audio && !fs.existsSync(path.join(realDir(good.id), REAL_UPLOAD_TMP)), "no audio and no upload temp file");
  ok(s5?.ended_at === new Date(Date.parse(realT0("2026-11-28")) + 38_000).toISOString(), "ended_at from the last cue");
  const raw5 = readJsonArtifact<RealRaw>(good.id, "real_raw.json");
  ok(!!raw5 && !JSON.stringify(raw5.turns).includes("Zqxa"), "hidden names are replaced in the turns before writing");
  const v5 = speakersViewFor(good.id) as RealSpeakersView;
  ok(v5.from_file === true && v5.guess === "B" && v5.speakers.map((x) => x.name).join("|") === "Zqxa Lee|Pat Doe", "speakers view: from_file, names, guess is the answer-shaped speaker");
  submitSpeakers(good.id, { me: "B" }, async () => { throw new Error("no LLM in checks"); });
  await waitRealNotes(good.id);
  const tx5 = readJsonArtifact<Turn[]>(good.id, "transcript.json");
  ok(!!tx5 && tx5.length === 4 && tx5[1].role === "user" && tx5[0].role === "assistant", "picking B writes transcript.json with B as the candidate");
}

// ---------- Cleanup ----------
for (const id of created) deleteSessionDir(id);
ok(created.every((id) => getSession(id) === null), "temporary sessions deleted", `${created.length}`);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(fails ? `\n${fails} check(s) FAILED` : "\nall real-interview checks passed");
process.exit(fails ? 1 : 0);
