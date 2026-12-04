// pnpm check:jobs — offline checks for live progress (docs/plans/live-progress.md §7.1, Gate review G19(e), G22).
// No Claude, no Phonic. Uses a temp data dir (config.dataDir is pointed at it before any store call).
// Prints PASS/FAIL and counts only; all stream content below is invented.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { config } from "../server/config.ts";
import { JsonFieldTracker, StreamReader, type LlmTick } from "../server/llm-stream.ts";
import { parseEnvelope } from "../server/llm.ts";
import {
  endJob, FEEDBACK_FIELD_LABELS, getJob, llmProgress, recoverJob, reportStep, startJob,
} from "../server/jobs.ts";
import { createSession, deleteSessionDir, readTextArtifact, writeArtifact } from "../server/store.ts";
import type { JobProgress, SetupInput } from "../server/types.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "check-jobs-"));
(config as { dataDir: string }).dataDir = tmp;

const print = console.log.bind(console);
let fails = 0;
function ok(cond: boolean, label: string, extra = ""): void {
  print(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
  if (!cond) fails++;
}

// ---------- NDJSON helpers (invented values) ----------
const ev = (event: unknown) => JSON.stringify({ type: "stream_event", event });
const blockStart = (index: number, content_block: unknown) => ev({ type: "content_block_start", index, content_block });
const jsonDelta = (index: number, partial_json: string) => ev({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json } });
const textDelta = (index: number, text: string) => ev({ type: "content_block_delta", index, delta: { type: "text_delta", text } });
const thinkDelta = (index: number, thinking: string) => ev({ type: "content_block_delta", index, delta: { type: "thinking_delta", thinking } });
const blockStop = (index: number) => ev({ type: "content_block_stop", index });
const SO = { type: "tool_use", id: "toolu_x", name: "StructuredOutput", input: {} };

const OUTPUT = {
  overall: { read: 'a } ] "quoted" , : {', outcome: "borderline" },
  went_well: [{ point: "p1" }, { point: "p2 }" }, { point: "p3 ]" }],
  gaps: ["one", 'two \\ "esc"'],
  asked_questions: true,
  next_practice: { drills: ["d1", "d2"], suggested_setup: "" },
};
const outputJson = JSON.stringify(OUTPUT);
const envelope = {
  type: "result", subtype: "success", is_error: false, num_turns: 2, result: "Done here.",
  structured_output: OUTPUT, session_id: "s", total_cost_usd: 0,
};
const resultLine = JSON.stringify(envelope);

/** Split the output JSON into awkward chunks: mid-key, mid-escape, `}` inside a string; but each array closes inside its own field. */
function awkwardChunks(s: string): string[] {
  const cuts: number[] = [];
  const at = (needle: string, off: number) => { const i = s.indexOf(needle); if (i >= 0) cuts.push(i + off); };
  at('"went_well"', 5);           // key split across chunks: `"went` | `_well"`
  at('\\\\ \\"esc', 1);           // chunk ends right after a backslash
  at('\\\\ \\"esc', 4);           // and inside `\"`
  at('p2 }', 3);                  // `}` inside a string at a boundary
  at('"gaps"', 0);                // went_well's `]` ends a chunk before the next key
  at('"asked_questions"', 0);     // gaps' `]` ends a chunk
  at('"next_practice"', 0);
  at('"overall"', 3);
  const sorted = [...new Set(cuts)].sort((a, b) => a - b);
  const out: string[] = [];
  let prev = 0;
  for (const c of sorted) { out.push(s.slice(prev, c)); prev = c; }
  out.push(s.slice(prev));
  return out.filter(Boolean);
}

function syntheticStream(extra: { textAfter?: boolean } = {}): string[] {
  const lines = [
    JSON.stringify({ type: "system", subtype: "init", cwd: "/tmp/x", tools: [], model: "m" }),
    ev({ type: "message_start", message: { id: "m1" } }),
    blockStart(0, { type: "thinking", thinking: "" }),
    thinkDelta(0, "considering things"),
    thinkDelta(0, " more"),
    blockStop(0),
    blockStart(1, SO),
    ...awkwardChunks(outputJson).map((c) => jsonDelta(1, c)),
    blockStop(1),
    ev({ type: "message_delta", delta: { stop_reason: "tool_use" } }),
    ev({ type: "message_stop" }),
    "not json",
    '{"type":',
    JSON.stringify({ type: "user", message: { content: [{ type: "tool_result" }] } }),
  ];
  if (extra.textAfter) {
    lines.push(
      ev({ type: "message_start", message: { id: "m2" } }),
      blockStart(0, { type: "text", text: "" }),
      textDelta(0, "Done here."),
      blockStop(0),
      ev({ type: "message_stop" }),
    );
  }
  lines.push(resultLine);
  return lines;
}

function feedLines(r: StreamReader, lines: string[], chunkBytes = 37): void {
  const all = Buffer.from(lines.join("\n") + "\n", "utf8");
  for (let i = 0; i < all.length; i += chunkBytes) r.push(all.subarray(i, i + chunkBytes));
  r.end();
}

// ===================== 1. StreamReader =====================
print("\n# 1. StreamReader and JsonFieldTracker");
{
  const ticks: LlmTick[] = [];
  let got: string | null = null;
  const r = new StreamReader({ onTick: (t) => ticks.push({ ...t }), onResult: (l) => { got = l; } });
  feedLines(r, syntheticStream());
  const phases = ticks.map((t) => t.phase).filter((p, i, a) => i === 0 || a[i - 1] !== p);
  ok(isDeepStrictEqual(phases, ["starting", "thinking", "writing", "finishing"]), "phase sequence starting → thinking → writing → finishing", phases.join(","));
  const fields = ticks.map((t) => t.field).filter((f): f is string => f !== null).filter((f, i, a) => i === 0 || a[i - 1] !== f);
  ok(isDeepStrictEqual(fields, ["overall", "went_well", "gaps", "asked_questions", "next_practice"]), "field sequence follows the keys in order", fields.join(","));
  const maxItems = (f: string) => Math.max(0, ...ticks.filter((t) => t.field === f).map((t) => t.items));
  ok(maxItems("went_well") === 3, "items = 3 for an array of 3 objects", String(maxItems("went_well")));
  ok(maxItems("gaps") === 2, "items = 2 for an array of 2 strings", String(maxItems("gaps")));
  ok(maxItems("overall") === 0 && maxItems("next_practice") === 0, "object values never count items (G7)");
  ok(got === resultLine, "onResult gets the result line exactly");
  const st = r.stats();
  ok(st.parse_errors === 2, "parse_errors === 2", String(st.parse_errors));
  ok(r.tail().includes("not json"), "tail() holds the non-JSON line");
  ok(!r.tail().includes('{"type":'), "tail() does not hold the truncated JSON line (G2)");
  ok(!st.broken && st.events > 10 && st.first_event_ms !== null, "stats are filled", `events=${st.events} bytes=${st.bytes}`);
  ok(ticks.every((t) => t.chars >= 0) && ticks.some((t) => t.chars === outputJson.length), "chars reaches the full partial_json length", String(outputJson.length));

  // Tracker fed one character at a time: same counts.
  const tr = new JsonFieldTracker();
  const per: Record<string, number> = {};
  for (const c of outputJson) { tr.feed(c); if (tr.field) per[tr.field] = Math.max(per[tr.field] ?? 0, tr.items); }
  ok(per.went_well === 3 && per.gaps === 2 && per.overall === 0 && per.next_practice === 0, "tracker char-by-char counts", JSON.stringify(per));
  const long = new JsonFieldTracker();
  long.feed(`{"${"k".repeat(80)}":1`);
  ok(long.field === null, "a key over 64 characters is reported as unknown");
}

// G1: multi-byte character split across two pushes.
{
  const special = "Résumé … — ✓ 日本";
  const env = { ...envelope, result: special };
  const line = JSON.stringify(env) + "\n";
  const buf = Buffer.from(line, "utf8");
  const cut = buf.indexOf(Buffer.from("…", "utf8")) + 1;   // inside the 3-byte ellipsis
  let got: string | null = null;
  const r = new StreamReader({ onResult: (l) => { got = l; } });
  r.push(buf.subarray(0, cut));
  r.push(buf.subarray(cut));
  r.end();
  const parsed = got ? (JSON.parse(got) as { result: string }) : null;
  ok(parsed?.result === special, "multi-byte character split across two pushes arrives intact (G1)");
}

// G2: a truncated rate_limit_event line never reaches tail().
{
  const r = new StreamReader({ onResult: () => {} });
  r.push(Buffer.from('{"type":"rate_limit_event","rate_limit_info":{"status":"allowed"}}\nplain text line\n{"type":"rate_limit_event"', "utf8"));
  r.end();
  ok(!/rate_limit/.test(r.tail()) && r.tail().includes("plain text line"), "truncated rate_limit_event line is not in tail() (G2)");
  // parseEnvelope on the tail then reports no usage limit.
  let kind = "none";
  try { parseEnvelope({ stdout: r.tail(), stderr: "", code: 1, ms: 1 }, true); } catch (e) { kind = (e as { kind?: string }).kind ?? "?"; }
  ok(kind === "process", "a killed stream with a truncated rate_limit line is not a usage limit", kind);
}

// G5: a text block after the StructuredOutput block leaves the phase at finishing.
{
  const ticks: LlmTick[] = [];
  const r = new StreamReader({ onTick: (t) => ticks.push({ ...t }), onResult: () => {} });
  feedLines(r, syntheticStream({ textAfter: true }));
  const firstFinish = ticks.findIndex((t) => t.phase === "finishing");
  ok(firstFinish > 0 && ticks.slice(firstFinish).every((t) => t.phase === "finishing"), "text block after StructuredOutput keeps phase at finishing (G5)");
}

// Throwing onTick: broken, result still captured.
{
  let got: string | null = null;
  let calls = 0;
  const r = new StreamReader({ onTick: () => { calls++; throw new Error("boom"); }, onResult: (l) => { got = l; } });
  feedLines(r, syntheticStream());
  ok(r.stats().broken && calls === 1 && got === resultLine, "a throwing onTick sets broken, stops ticks, result still captured", `calls=${calls}`);
}

// ===================== 2. Envelope equality =====================
print("\n# 2. Envelope equality");
{
  const fromStream = parseEnvelope({ stdout: resultLine, stderr: "", code: 0, ms: 1 }, true);
  const fromJson = parseEnvelope({ stdout: JSON.stringify(envelope), stderr: "", code: 0, ms: 1 }, true);
  ok(isDeepStrictEqual(fromStream, fromJson) && isDeepStrictEqual(fromStream, OUTPUT), "parseEnvelope(result line) deep-equals json-mode parse");
  const txt = parseEnvelope({ stdout: resultLine, stderr: "", code: 0, ms: 1 }, false);
  ok(txt === "Done here.", "text mode returns result");
}

// ===================== 3. jobs.ts =====================
print("\n# 3. jobs.ts");
const INPUT = {
  topic: "check", round: "behavioral", difficulty: "realistic", length_min: 10, voice_id: "nolan",
  share_background_summary: false, check_against_career_history: false,
} as SetupInput;
const FINISH = [
  { key: "transcript", label: "Getting the transcript" },
  { key: "delivery", label: "Measuring delivery" },
  { key: "analyze", label: "Analyzing your answers" },
  { key: "verify", label: "Checking quotes against the transcript" },
  { key: "compile", label: "Writing up your notes" },
];
const fileJob = (id: string) => {
  const t = readTextArtifact(id, "job.json");
  return t ? (JSON.parse(t) as JobProgress) : null;
};
const activeCount = (j: JobProgress | null) => (j ? j.steps.filter((s) => s.state === "active").length : -1);

const logs: string[] = [];
const realLog = console.log;
console.log = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
try {
  const s = createSession(INPUT, "Check jobs");
  const id = s.id;
  startJob(id, "finish", FINISH);
  const f0 = fileJob(id);
  ok(!!f0 && f0.state === "running" && f0.steps.every((x) => x.state === "pending"), "startJob flushes job.json with pending steps");

  reportStep(id, "transcript", { state: "active", detail: "Looking up the call" });
  let j = getJob(id);
  ok(activeCount(j) === 1 && !!j?.steps[0].started_at && j?.steps[0].ended_at === null, "active step has started_at, no ended_at");
  ok(fileJob(id)?.steps[0].state === "active", "state change flushes job.json");

  reportStep(id, "transcript", { detail: "Waiting for Phonic (try 3)" });
  ok(getJob(id)?.steps[0].detail === "Waiting for Phonic (try 3)" && fileJob(id)?.steps[0].detail === "Looking up the call",
    "detail-only change stays in memory, job.json unchanged (G11)");

  reportStep(id, "transcript", { state: "done", detail: "From Phonic · 23 turns" });
  reportStep(id, "delivery", { state: "active" });
  reportStep(id, "analyze", { state: "active" });
  j = getJob(id);
  ok(activeCount(j) === 1 && j?.steps[1].state === "done" && !!j?.steps[1].ended_at, "activating a step ends the previous active step as done");

  // live line strings (§4.1)
  const p = llmProgress(id, FEEDBACK_FIELD_LABELS);
  const lineFor = (t: Partial<LlmTick> & { attempt?: number }) => {
    p({ phase: "writing", field: null, items: 0, chars: 0, attempt: 1, ...t });
    return getJob(id)?.live ?? null;
  };
  const cases: Array<[Partial<LlmTick> & { attempt?: number }, string]> = [
    [{ phase: "starting" }, "Starting Claude…"],
    [{ phase: "thinking" }, "Thinking it through…"],
    [{ phase: "writing", field: "improvements", items: 2, chars: 4180 }, "Writing improvements (2 so far) · 4,180 characters"],
    [{ phase: "writing", field: "improvements", items: 0, chars: 12 }, "Writing improvements · 12 characters"],
    [{ phase: "writing", field: "overall", items: 3, chars: 1000 }, "Forming an overall read · 1,000 characters"],
    [{ phase: "writing", field: "some_new_key", items: 1, chars: 10 }, "Writing · 10 characters"],
    [{ phase: "writing", field: "constructor", chars: 5 }, "Writing · 5 characters"],
    [{ phase: "writing", field: null, chars: 7 }, "Writing · 7 characters"],
    [{ phase: "finishing" }, "Finishing up…"],
    [{ phase: "thinking", attempt: 2 }, "Second try: Thinking it through…"],
  ];
  let liveOk = 0;
  for (const [t, want] of cases) {
    const got = lineFor(t);
    if (got === want) liveOk++;
    else print(`      live mismatch: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
  }
  ok(liveOk === cases.length, "live line strings match §4.1", `${liveOk}/${cases.length}`);
  ok(fileJob(id)?.live === null, "live line never reaches job.json");

  reportStep(id, "verify", { state: "active" });
  ok(getJob(id)?.live === null, "a state change clears the live line");
  reportStep(id, "retry", { label: "Rewriting with exact quotes", state: "active", detail: "More than half the quotes didn't match" });
  j = getJob(id);
  ok(j?.steps.map((x) => x.key).join(",") === "transcript,delivery,analyze,verify,retry,compile", "retry inserted right after the active step (verify)", j?.steps.map((x) => x.key).join(","));
  ok(activeCount(j) === 1 && j?.steps[3].state === "done" && j?.steps[4].state === "active", "one active step at a time after insert");
  reportStep(id, "nope", { state: "active" });
  ok(getJob(id)?.steps.length === 6, "unknown key without a label is ignored");

  reportStep(id, "compile", { state: "active", detail: "Saved" });
  endJob(id, true);
  const done = fileJob(id);
  ok(done?.state === "done" && !!done.ended_at && done.steps.every((x) => x.state === "done") && activeCount(done) === 0, "endJob(true) closes the active step and flushes");
  ok(getJob(id)?.state === "done", "getJob falls back to job.json after the job ends");
  const before = readTextArtifact(id, "job.json");
  endJob(id, false);
  reportStep(id, "compile", { state: "error" });
  ok(readTextArtifact(id, "job.json") === before, "endJob(false) and reportStep after endJob change nothing (G13)");

  // G14: error with no active step marks the first pending step.
  const s2 = createSession(INPUT, "Check jobs 2");
  startJob(s2.id, "finish", FINISH);
  reportStep(s2.id, "transcript", { state: "done", detail: "Already saved · 4 turns" });
  endJob(s2.id, false);
  const e2 = fileJob(s2.id);
  ok(e2?.state === "error" && e2.steps[0].state === "done" && e2.steps[1].state === "error" && e2.steps[2].state === "pending",
    "endJob(false) with no active step marks the first pending step (G14)");

  // recoverJob: running job.json from a previous process → error.
  const s3 = createSession(INPUT, "Check jobs 3");
  const stale: JobProgress = {
    run_id: "abc", kind: "plan", state: "running", started_at: new Date().toISOString(), ended_at: null, live: null,
    steps: [
      { key: "listing", label: "Reading the job listing", state: "done", started_at: "x", ended_at: "y", detail: "Topic only" },
      { key: "draft", label: "Drafting your questions", state: "active", started_at: "x", ended_at: null, detail: null },
    ],
  };
  writeArtifact(s3.id, "job.json", stale);
  recoverJob(s3.id);
  const r3 = fileJob(s3.id);
  ok(r3?.state === "error" && !!r3.ended_at && r3.steps[1].state === "error" && r3.steps[1].detail === "Interrupted by a server restart",
    "recoverJob turns running into error on the active step");
  const again = readTextArtifact(s3.id, "job.json");
  recoverJob(s3.id);
  ok(readTextArtifact(s3.id, "job.json") === again, "recoverJob leaves a finished job alone");

  // Deleted session mid-job: no folder is recreated.
  const s4 = createSession(INPUT, "Check jobs 4");
  startJob(s4.id, "plan", [{ key: "listing", label: "Reading the job listing" }, { key: "draft", label: "Drafting your questions" }]);
  reportStep(s4.id, "listing", { state: "active" });
  deleteSessionDir(s4.id);
  reportStep(s4.id, "draft", { state: "active" });
  endJob(s4.id, false);
  recoverJob(s4.id);
  ok(!fs.existsSync(path.join(tmp, "sessions", s4.id)), "with the session folder deleted, no folder is recreated");

  // No job: no-op.
  const s5 = createSession(INPUT, "Check jobs 5");
  reportStep(s5.id, "draft", { state: "active", label: "X" });
  llmProgress(s5.id, {})({ phase: "thinking", field: null, items: 0, chars: 0, attempt: 1 });
  endJob(s5.id, true);
  ok(getJob(s5.id) === null && readTextArtifact(s5.id, "job.json") === null, "reporters with no job are no-ops");
  reportStep("not-an-id", "x", { state: "active" });
  ok(getJob("../../etc") === null, "bad ids are harmless");

  // ===================== 4. Leak check (G19 e) =====================
  const S = "ZZSENTINEL";
  const s6 = createSession(INPUT, "Check jobs 6");
  startJob(s6.id, "finish", FINISH);
  reportStep(s6.id, "transcript", { state: "active", detail: "Looking up the call" });
  reportStep(s6.id, "transcript", { state: "done", detail: "From Phonic · 3 turns" });
  reportStep(s6.id, "delivery", { state: "done", detail: "3 answers · 140 words a minute · 2 um/uh" });
  reportStep(s6.id, "analyze", { state: "active" });
  const leakOut = { [`${S}_key`]: [`${S} value one`, `${S} value two`], improvements: [{ problem: `${S} p` }], overall: { read: `${S}` } };
  const leakResult = JSON.stringify({ ...envelope, structured_output: leakOut, result: `${S} result` });
  const rendered: string[] = [];
  const prog = llmProgress(s6.id, FEEDBACK_FIELD_LABELS);
  const r = new StreamReader({
    onTick: (t) => { prog({ ...t, attempt: 1 }); rendered.push(getJob(s6.id)?.live ?? ""); },
    onResult: () => {},
  });
  feedLines(r, [
    ev({ type: "message_start", message: {} }),
    blockStart(0, { type: "thinking", thinking: "" }),
    thinkDelta(0, `${S} thinking about it`),
    blockStop(0),
    blockStart(1, { type: "text", text: "" }),
    textDelta(1, `${S} some text`),
    blockStop(1),
    blockStart(2, SO),
    ...JSON.stringify(leakOut).match(/.{1,9}/gs)!.map((c) => jsonDelta(2, c)),
    blockStop(2),
    ev({ type: "message_stop" }),
    `${S} non-json line`,
    leakResult,
  ], 23);
  reportStep(s6.id, "verify", { state: "active" });
  reportStep(s6.id, "verify", { state: "done", detail: "All 3 quotes match" });
  reportStep(s6.id, "compile", { state: "active", detail: "Saved" });
  const midJob = JSON.stringify(getJob(s6.id));
  endJob(s6.id, true);
  print(`      leak: ${rendered.length} live lines rendered, e.g. ${JSON.stringify(rendered.find((l) => l.startsWith("Writing")) ?? "")}`);
  ok(rendered.length >= 4 && rendered.every((l) => !l.includes(S)), "sentinel absent from every rendered live line");
  ok(!midJob.includes(S) && !JSON.stringify(getJob(s6.id)).includes(S), "sentinel absent from getJob()");
  ok(!(readTextArtifact(s6.id, "job.json") ?? "").includes(S), "sentinel absent from job.json");
  ok(logs.length > 0 && logs.every((l) => !l.includes(S)), "sentinel absent from captured console.log", `${logs.length} lines`);
  ok(logs.some((l) => /^\[job\] session=\S+ kind=finish state=done ms=\d+ steps=transcript:\d+/.test(l)), "one [job] log line with keys and ms");
} finally {
  console.log = realLog;
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
}

print(`\n${fails ? `FAILED: ${fails}` : "ALL PASS"}`);
process.exit(fails ? 1 : 0);
