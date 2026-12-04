// Offline replay check for docs/plans/client-hold-fix.md §4.1 (with Gate review H3, H5, H6, H8). No network, no spend.
//
//   npx tsx scripts/check-client-hold.ts --proof                                  §3.2 neutrality proof + H8 hash hit list
//   npx tsx scripts/check-client-hold.ts --expect frozen --write-baseline [path]  before the edit (H3: hard stop)
//   npx tsx scripts/check-client-hold.ts [--log <probe log>] [--baseline <path>]  after the edit
//
// Replays a probe log and five scripted scenarios (S1-S5) through the real InterviewClient.onMessage, the real
// AudioEngine and the real web/public/player-worklet.js (run in this context with shimmed AudioWorklet globals,
// ports wired synchronously). Every audio_chunk carries Int16 samples equal to a per-chunk marker, so the first
// audible time of each chunk is read back from the worklet's output. Writes only the baseline (data/dev).
// Prints numbers and PASS/FAIL only, never transcript text (G17). Exits non-zero on any FAIL.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { InterviewClient } from "../web/src/phonic/client.ts";
import { AudioEngine, bytesToBase64, SAMPLE_RATE } from "../web/src/phonic/audio.ts";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLIENT = "web/src/phonic/client.ts";
const FROZEN: Record<string, string> = {
  "web/src/phonic/client.ts": "4b2355873d36f087bbda91765e4080d388d619e0f13a160d7319252db844c235",
  "web/src/phonic/audio.ts": "43d9c9aa54de1fd8494779f1d4aadf4be390904913b12b709c55cf51da922673",
  "web/public/mic-worklet.js": "f2c3cc373d7bafb4cac1c257a9882eed926eeac7e89099ded3b2aaf2088c692a",
  "web/public/player-worklet.js": "187e2a50376dbe647204671bc6f6928b97181f1e6c94cbe48ef326d25fa88dd0",
};
const FROZEN_CLIENT = FROZEN[CLIENT];
const MARK = "// hold-fix";
const RUN1_LOG = "data/dev/sync-probe-2026-11-26T08-03-48-514Z.json";
const DEFAULT_BASELINE = "data/dev/hold-fix-baseline.json";
const STEP0_BACKLOG_MS = [5700, 16600, 4000, 8900]; // Step 0 (SimPlayer), call-sync.md
const BACKLOG_TOLERANCE_MS = 300;
const RUN1_DROPPED = 1757; // G13
const RUN1_EXTRA_TEXT = 3; // H4: the cut-in reply's text chunks the frozen client flushed unplayed
const OUTPUT_LATENCY_MS = 30;
const QUANTUM = 128;
const PEAK_SILENT = 64;
const FIRST_CHUNK_MAX_MS = 100;
const TEXT_LEAD_P90_MAX_MS = 250;
const TAIL_MAX_MS = 60_000;

const sha = (b: Buffer | string) => crypto.createHash("sha256").update(b).digest("hex");
const fileSha = (p: string) => sha(fs.readFileSync(path.join(repo, p)));
const r0 = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x));
const r3 = (x: number) => Math.round(x * 1000) / 1000;
function q(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))];
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

let fails = 0;
function ok(cond: boolean, label: string, extra = ""): void {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
  if (!cond) fails++;
}
const info = (s: string) => console.log(`INFO  ${s}`);

// ---------- Args ----------
const argv = process.argv.slice(2);
function flagVal(name: string): string | null | undefined {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  return v !== undefined && !v.startsWith("--") ? v : null;
}

// ---------- §3.2 strip rule, byte-exact (grep -v '// hold-fix$' semantics) ----------
function strip(src: Buffer): { out: Buffer; marked: Array<{ n: number; line: string }> } {
  const s = src.toString("latin1");
  const parts = s.split("\n");
  const lines = s.endsWith("\n") ? parts.slice(0, -1) : parts;
  const kept: string[] = [];
  const marked: Array<{ n: number; line: string }> = [];
  lines.forEach((l, i) => (l.endsWith(MARK) ? marked.push({ n: i + 1, line: l }) : kept.push(`${l}\n`)));
  return { out: Buffer.from(kept.join(""), "latin1"), marked };
}

function hashReport(): { client: string; stripSha: string; marked: Array<{ n: number; line: string }> } {
  for (const p of Object.keys(FROZEN)) {
    const h = fileSha(p);
    console.log(`${h}  ${p}  ${h === FROZEN[p] ? "(= call-ui.md §0)" : "(differs from call-ui.md §0)"}`);
  }
  const st = strip(fs.readFileSync(path.join(repo, CLIENT)));
  const stripSha = sha(st.out);
  console.log(`${stripSha}  ${CLIENT} minus lines ending in "${MARK}"  ${stripSha === FROZEN_CLIENT ? "(= frozen)" : "(differs from frozen)"}`);
  console.log(`marked lines: ${st.marked.length}`);
  for (const m of st.marked) console.log(`${m.n}:${m.line}`);
  return { client: fileSha(CLIENT), stripSha, marked: st.marked };
}

// ---------- --proof ----------
function proof(): number {
  console.log("== client-hold-fix §3.2 proof ==");
  hashReport();
  console.log(`\n== H8: every repo text file containing 4b2355873d36 (skips node_modules, .git, data) ==`);
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (d.isSymbolicLink()) continue;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (["node_modules", ".git", "data"].includes(d.name)) continue;
        walk(full);
      } else if (d.isFile()) {
        const st = fs.statSync(full);
        if (st.size > 20 * 1024 * 1024) continue;
        const b = fs.readFileSync(full);
        if (b.includes(0)) continue; // binary
        const lines = b.toString("utf8").split("\n");
        lines.forEach((l, i) => {
          if (l.includes("4b2355873d36")) {
            const t = l.trim();
            hits.push(`${path.relative(repo, full)}:${i + 1}: ${t.length > 150 ? `${t.slice(0, 150)}…` : t}`);
          }
        });
      }
    }
  };
  walk(repo);
  hits.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  for (const h of hits) console.log(h);
  console.log(`hits: ${hits.length}`);
  return 0;
}

// ---------- Shims: performance.now, fetch, AudioWorklet ----------
let clock = 0;
Object.defineProperty(performance, "now", { configurable: true, writable: true, value: () => clock });
(globalThis as Record<string, unknown>).fetch = async () => new Response("{}");

interface PortLike { onmessage: ((e: { data: unknown }) => void) | null; postMessage(msg: unknown, transfer?: unknown[]): void }
interface PlayerProc { held: boolean; size: number; port: PortLike; process(inputs: unknown[], outputs: Float32Array[][]): boolean }
class FakeProcessorBase { port: PortLike = { onmessage: null, postMessage() { /* wired by FakeNode */ } }; }
let PlayerCtor: (new () => PlayerProc) | null = null;
(globalThis as Record<string, unknown>).AudioWorkletProcessor = FakeProcessorBase;
(globalThis as Record<string, unknown>).registerProcessor = (name: string, ctor: new () => PlayerProc) => {
  if (name === "player-processor") PlayerCtor = ctor;
};
let lastPlayer: PlayerProc | null = null;
class FakeNode {
  port: PortLike;
  constructor(_ctx: unknown, name: string) {
    const nodePort: PortLike = { onmessage: null, postMessage() { /* inert (mic) */ } };
    this.port = nodePort;
    if (name === "player-processor") {
      if (!PlayerCtor) throw new Error("player-worklet.js did not register player-processor");
      const proc = new PlayerCtor();
      proc.port.postMessage = (data: unknown) => nodePort.onmessage?.({ data });
      nodePort.postMessage = (data: unknown) => proc.port.onmessage?.({ data });
      lastPlayer = proc;
    }
  }
  connect(): void { /* no graph */ }
  disconnect(): void { /* no graph */ }
}
(globalThis as Record<string, unknown>).AudioWorkletNode = FakeNode;

function loadWorklet(): void {
  vm.runInThisContext(fs.readFileSync(path.join(repo, "web/public/player-worklet.js"), "utf8"), { filename: "player-worklet.js" });
  if (!PlayerCtor) throw new Error("player-processor not registered");
}

function fakeCtx(): AudioContext {
  const node = () => ({ connect() { /* */ }, disconnect() { /* */ }, gain: { value: 1 } });
  const ctx = {
    state: "running",
    audioWorklet: { addModule: async () => undefined },
    createMediaStreamSource: node,
    createGain: node,
    destination: {},
    resume: async () => undefined,
    close: async () => { ctx.state = "closed"; },
  };
  return ctx as unknown as AudioContext;
}
const fakeStream = () => ({ getTracks: () => [] }) as unknown as MediaStream;

// ---------- Replay ----------
interface LogEv { t: number; type: string; text?: string; samples?: number; peak?: number; what?: string; clip?: number }
interface Internals {
  engine: AudioEngine | null;
  onMessage(raw: string): void;
  refreshSpeaking(): void;
  assistantGenerating: boolean;
  staleUntil: number;
  tickTimer: ReturnType<typeof setInterval> | null;
  drainTimer: ReturnType<typeof setInterval> | null;
  putTimer: ReturnType<typeof setTimeout> | null;
  closeFallback: ReturnType<typeof setTimeout> | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
}
interface Row {
  k: number; t: number; samples: number; text: string; peak: number | null;
  stale: boolean; reached: boolean; held: boolean; userSpeaking: boolean; generating: boolean; phase: string;
  aheadMs: number; audible: number | null;
}
interface Run {
  rows: Row[];
  evs: LogEv[];
  asStarts: Array<{ t: number; userSpeaking: boolean }>;
  turns: Array<{ role: string; text: string }>;
  phaseAfterReady: string | null;
  usQuanta: number;
  usBusyQuanta: number;
}

function markerB64(v: number, n: number): string {
  const b = new Uint8Array(n * 2);
  for (let i = 0; i < n; i++) { b[2 * i] = v & 255; b[2 * i + 1] = (v >> 8) & 255; }
  return bytesToBase64(b);
}

async function replay(input: LogEv[]): Promise<Run> {
  const evs = input.map((e, i) => ({ e, i })).sort((a, b) => a.e.t - b.e.t || a.i - b.i).map((x) => x.e);
  const msgs = evs.filter((e) => e.type !== "probe");
  const nChunks = msgs.filter((e) => e.type === "audio_chunk").length;
  if (nChunks + 1 > 32767) throw new Error("too many chunks for Int16 markers");
  clock = msgs[0]?.t ?? 0;
  const c = new InterviewClient("replay", {
    onState() { /* */ }, onTranscript() { /* */ }, onLevel() { /* */ }, onError() { /* */ }, onEnded() { /* */ },
  });
  const ci = c as unknown as Internals;
  const engine = new AudioEngine(fakeCtx(), fakeStream(), { onFrame() { /* */ }, onPlayerBusy: () => ci.refreshSpeaking() });
  lastPlayer = null;
  await engine.init();
  const proc = lastPlayer as PlayerProc | null;
  if (!proc) throw new Error("no player processor created");
  ci.engine = engine;
  let cur: number | null = null;
  const reached = new Set<number>();
  const origPlay = engine.play.bind(engine);
  engine.play = (b64: string) => { if (cur !== null) reached.add(cur); origPlay(b64); };

  const t0 = clock;
  let qi = 0;
  const qStart = (i: number) => t0 + (i * QUANTUM * 1000) / SAMPLE_RATE;
  const firstAt = new Map<number, number>();
  let usQuanta = 0;
  let usBusyQuanta = 0;
  const renderOne = () => {
    const out = new Float32Array(QUANTUM);
    proc.process([], [[out]]);
    const qs = qStart(qi);
    for (let i = 0; i < QUANTUM; i++) {
      const v = Math.round(out[i] * 32768);
      if (v > 0 && !firstAt.has(v - 1)) firstAt.set(v - 1, qs + (i * 1000) / SAMPLE_RATE);
    }
    const st = c.getState();
    if (st.userSpeaking) { usQuanta++; if (st.assistantSpeaking) usBusyQuanta++; }
    qi++;
  };
  const renderBefore = (t: number) => { while (qStart(qi) < t) renderOne(); };

  const rows: Row[] = [];
  const asStarts: Array<{ t: number; userSpeaking: boolean }> = [];
  let phaseAfterReady: string | null = null;
  let k = 0;
  for (const e of msgs) {
    renderBefore(e.t);
    clock = e.t;
    const msg: Record<string, unknown> = { type: e.type };
    if (e.type === "audio_chunk") {
      const n = e.samples ?? 882;
      const st = c.getState();
      const row: Row = {
        k, t: e.t, samples: n, text: e.text ?? "", peak: typeof e.peak === "number" ? e.peak : null,
        stale: clock < ci.staleUntil, reached: false, held: proc.held, userSpeaking: st.userSpeaking,
        generating: ci.assistantGenerating, phase: st.phase, aheadMs: (proc.size * 1000) / SAMPLE_RATE, audible: null,
      };
      msg.audio = n > 0 ? markerB64(k + 1, n) : "";
      msg.text = row.text;
      cur = k;
      ci.onMessage(JSON.stringify(msg));
      cur = null;
      row.reached = reached.has(k);
      rows.push(row);
      k++;
      continue;
    }
    if (e.text !== undefined) msg.text = e.text;
    if (e.type === "assistant_started_speaking") asStarts.push({ t: e.t, userSpeaking: c.getState().userSpeaking });
    ci.onMessage(JSON.stringify(msg));
    if (e.type === "ready_to_start_conversation" && phaseAfterReady === null) phaseAfterReady = c.getState().phase;
  }
  const tailEnd = clock + TAIL_MAX_MS;
  while (qStart(qi) < tailEnd && proc.size > 0 && !proc.held) renderOne();
  for (const r of rows) r.audible = firstAt.get(r.k) ?? null;

  for (const t of [ci.tickTimer, ci.drainTimer]) if (t) clearInterval(t);
  for (const t of [ci.putTimer, ci.closeFallback, ci.reconnectTimer]) if (t) clearTimeout(t);
  ci.tickTimer = ci.drainTimer = ci.putTimer = ci.closeFallback = ci.reconnectTimer = null;
  return { rows, evs, asStarts, turns: c.getTurns().map((x) => ({ role: x.role, text: x.text })), phaseAfterReady, usQuanta, usBusyQuanta };
}

// ---------- Log metrics ----------
interface ReplyRow { t: number; marker: number; played: boolean; backlog_ms: number | null; lead_ms: number | null }
function logMetrics(run: Run) {
  const { rows, evs } = run;
  const probeT = (what: string) => evs.filter((e) => e.type === "probe" && e.what === what);
  const clipStarts = probeT("clip_start");
  const firstClip = clipStarts.length ? Math.min(...clipStarts.map((e) => e.t)) : -Infinity;
  const firstChunkFrom = (t: number) => rows.find((x) => x.t >= t && !x.stale && x.samples > 0) ?? null;
  const replies: ReplyRow[] = run.asStarts.filter((a) => a.t >= firstClip).map((a) => {
    const r = firstChunkFrom(a.t);
    if (!r) return { t: a.t, marker: -1, played: false, backlog_ms: null, lead_ms: null };
    const played = r.audible !== null;
    // Backlog: audible start minus arrival (no output latency). A chunk flushed before it played: the audio
    // queued ahead of it in the real worklet when it was pushed (when it would have started).
    const backlog = played ? (r.audible as number) - r.t : r.held ? null : r.aheadMs;
    return { t: a.t, marker: r.k + 1, played, backlog_ms: r0(backlog), lead_ms: played ? r0((r.audible as number) + OUTPUT_LATENCY_MS - r.t) : null };
  });
  const textRows = rows.filter((r) => r.text && r.samples > 0);
  const textLeads = textRows.filter((r) => r.audible !== null).map((r) => (r.audible as number) + OUTPUT_LATENCY_MS - r.t);
  const passed = rows.filter((r) => !r.stale);
  const dropped = passed.filter((r) => !r.reached);
  const finishedTs = evs.filter((e) => e.type === "assistant_finished_speaking").map((e) => e.t);
  const hasPeaks = rows.some((r) => r.peak !== null);
  const loud = dropped.filter((r) => (r.peak ?? 0) > PEAK_SILENT);
  const loudNearFinish = loud.filter((r) => finishedTs.some((f) => r.t >= f && r.t <= f + 500)).length;
  // Mouth-to-ear proxy per answered clip: speech end to the reply's first chunk (+30 ms).
  const ends = probeT("speech_end").sort((a, b) => a.t - b.t);
  const mouth = ends.map((se) => {
    const next = clipStarts.map((e) => e.t).filter((t) => t > se.t).sort((a, b) => a - b)[0] ?? Infinity;
    const reply = run.asStarts.find((a) => a.t >= se.t && a.t < next);
    const r = reply ? firstChunkFrom(reply.t) : null;
    return {
      clip: se.clip ?? null,
      arrival_ms: r ? r0(r.t + OUTPUT_LATENCY_MS - se.t) : null,
      audible_ms: r && r.audible !== null ? r0(r.audible + OUTPUT_LATENCY_MS - se.t) : null,
    };
  });
  // Per interviewer turn (welcome included): text lead, and the audio already queued when the turn's first chunk came.
  const per_turn = run.asStarts.map((a, i) => {
    const next = run.asStarts[i + 1]?.t ?? Infinity;
    const first = firstChunkFrom(a.t);
    const ls = textRows.filter((r) => r.t >= a.t && r.t < next && r.audible !== null).map((r) => (r.audible as number) + OUTPUT_LATENCY_MS - r.t);
    // How far chunk arrival fell behind real time within the turn (wall ms since its first chunk minus audio ms
    // received before): playback slips by that much, and a later catch-up burst then queues ahead of real time.
    const fin = evs.find((e) => e.t >= a.t && e.t < next && (e.type === "assistant_finished_speaking" || e.type === "interrupted_response"))?.t ?? next;
    const inTurn = rows.filter((r) => r.t >= a.t && r.t <= fin + 1 && !r.stale);
    let cum = 0;
    let deficit = 0;
    for (const r of inTurn) { deficit = Math.max(deficit, r.t - inTurn[0].t - cum); cum += (r.samples * 1000) / SAMPLE_RATE; }
    return {
      t: r0(a.t), text_played: ls.length, lead_min: r0(ls.length ? Math.min(...ls) : null), lead_median: r0(q(ls, 0.5)),
      lead_max: r0(ls.length ? Math.max(...ls) : null), queued_ahead_at_first_chunk_ms: first ? r0(first.aheadMs) : null,
      max_arrival_deficit_ms: r0(deficit),
    };
  });
  return {
    chunks: rows.length,
    stale_filtered: rows.filter((r) => r.stale).length,
    replies,
    per_turn,
    text_chunks: textRows.length,
    text_lead_ms: { n: textLeads.length, median: r0(q(textLeads, 0.5)), p90: r0(q(textLeads, 0.9)), max: r0(textLeads.length ? Math.max(...textLeads) : null) },
    played_text_markers: textRows.filter((r) => r.audible !== null).map((r) => r.k + 1),
    flushed_text_markers: textRows.filter((r) => r.reached && r.audible === null).map((r) => r.k + 1),
    text_passed_not_reached: passed.filter((r) => r.text && !r.reached).length,
    dropped: dropped.length,
    dropped_outside_rule: dropped.filter((r) => r.text || r.phase !== "live" || !r.userSpeaking || r.generating).length,
    dropped_not_held: dropped.filter((r) => !r.held).length,
    dropped_ms: r0(dropped.reduce((a, r) => a + (r.samples * 1000) / SAMPLE_RATE, 0)),
    has_peaks: hasPeaks,
    dropped_non_silent_within_500ms_after_finished: hasPeaks ? loudNearFinish : null,
    dropped_non_silent_other: hasPeaks ? loud.length - loudNearFinish : null,
    text_with_user_speaking_no_turn: rows.filter((r) => r.text && r.userSpeaking && !r.generating).length,
    text_with_user_speaking_no_turn_not_stale: passed.filter((r) => r.text && r.userSpeaking && !r.generating).length,
    assistant_started: run.asStarts.length,
    assistant_started_with_user_speaking: run.asStarts.filter((a) => a.userSpeaking).length,
    assistant_speaking_share_of_user_speaking_pct: Math.round((run.usBusyQuanta / Math.max(1, run.usQuanta)) * 1000) / 10,
    mouth_to_ear: mouth,
    mouth_to_ear_audible_p50_ms: r0(q(mouth.map((m) => m.audible_ms).filter((x): x is number => x !== null), 0.5)),
  };
}

// ---------- Scenarios S1-S5 (H5) ----------
interface Scenario { name: string; evs: LogEv[]; groups: Record<string, number[]>; at: Record<string, number> }
function buildScenario(name: string): Scenario {
  const evs: LogEv[] = [{ t: 0, type: "ready_to_start_conversation" }];
  const groups: Record<string, number[]> = {};
  const at: Record<string, number> = {};
  let t = 100;
  let k = 0;
  let w = 0;
  let ti = 0;
  const chunks = (n: number, group: string, inTurn: boolean) => {
    for (let i = 0; i < n; i++) {
      const text = inTurn && ti % 10 === 0 ? `w${w++} ` : "";
      if (inTurn) ti++;
      evs.push({ t, type: "audio_chunk", samples: 882, text });
      (groups[group] ??= []).push(k++);
      t += 20;
    }
  };
  const ev = (type: string, label = type, text?: string) => {
    if (type === "assistant_started_speaking") ti = 0;
    at[label] = t;
    evs.push(text === undefined ? { t, type } : { t, type, text });
    t += 10;
  };
  switch (name) {
    case "S1": // cough, resumed
      ev("assistant_started_speaking"); chunks(30, "pre", true); ev("user_started_speaking"); chunks(20, "held", true);
      ev("input_cancelled"); chunks(20, "after", true); ev("assistant_finished_speaking");
      break;
    case "S2": // barge-in
      ev("assistant_started_speaking", "as1"); chunks(30, "pre", true); ev("user_started_speaking"); chunks(20, "held", true);
      ev("interrupted_response", "interrupted_response", "w0 w1 w2"); chunks(100, "pad", false); ev("user_finished_speaking");
      ev("assistant_started_speaking", "as2"); chunks(10, "reply", true);
      break;
    case "S3": // turn starts under a stale hold
      ev("user_started_speaking"); chunks(50, "pad", false); ev("assistant_started_speaking"); chunks(30, "turn", true);
      break;
    case "S4": // ending
      ev("user_started_speaking"); ev("assistant_started_speaking"); chunks(20, "turn", true); ev("assistant_finished_speaking");
      ev("assistant_ended_conversation"); chunks(20, "after", false);
      break;
    case "S5": // cough at the very end of a reply (H2 residual, pinned)
      ev("assistant_started_speaking"); chunks(30, "pre", true); ev("user_started_speaking"); chunks(20, "held", true);
      ev("assistant_finished_speaking"); chunks(10, "tail", false); ev("input_cancelled"); chunks(20, "post", false);
      break;
    default:
      throw new Error(`unknown scenario ${name}`);
  }
  return { name, evs, groups, at };
}
const SCENARIOS = ["S1", "S2", "S3", "S4", "S5"];

interface ScenBase { played: Array<[number, number]>; reached: number[]; turns: Array<{ role: string; text: string }>; metrics: Record<string, number | null> }
function scenSummary(run: Run, metrics: Record<string, number | null>): ScenBase {
  const played = run.rows.filter((r) => r.audible !== null).sort((a, b) => (a.audible as number) - (b.audible as number))
    .map((r): [number, number] => [r.k + 1, r3(r.audible as number)]);
  return { played, reached: run.rows.filter((r) => r.reached).map((r) => r.k + 1), turns: run.turns, metrics };
}

async function runScenario(name: string, frozenMode: boolean, base: ScenBase | null): Promise<ScenBase> {
  const s = buildScenario(name);
  const run = await replay(s.evs);
  const rows = run.rows;
  const g = (n: string) => (s.groups[n] ?? []).map((k) => rows[k]);
  const lead = (r: Row) => (r.audible === null ? null : r.audible + OUTPUT_LATENCY_MS - r.t);
  const P = `${name} ${frozenMode ? "frozen" : "fixed"}:`;
  ok(run.phaseAfterReady === "live", `${P} phase is live after ready_to_start_conversation`, String(run.phaseAfterReady));
  const dropped = rows.filter((r) => !r.stale && !r.reached);
  ok(dropped.every((r) => r.held && !r.text), `${P} every dropped chunk is text-free and arrived while the worklet was held`, `${dropped.length} dropped`);
  const metrics: Record<string, number | null> = { dropped: dropped.length };
  const playsInOrderFrom = (rs: Row[], t: number) =>
    rs.every((r) => r.audible !== null) && rs.every((r, i) => i === 0 || (r.audible as number) > (rs[i - 1].audible as number))
    && (rs.length === 0 || (rs[0].audible as number) >= t);
  switch (name) {
    case "S1": {
      const after = [...g("held"), ...g("after")];
      ok(playsInOrderFrom(after, s.at.input_cancelled), `${P} every chunk after the flush plays, in order, from the release`,
        `${after.filter((r) => r.audible !== null).length}/${after.length}; first at release+${r0((after[0].audible ?? NaN) - s.at.input_cancelled)} ms`);
      if (!frozenMode && base) ok(eq(scenSummary(run, {}).played, base.played), `${P} played sequence and times equal frozen exactly`);
      break;
    }
    case "S2": {
      const held = g("held");
      ok(held.every((r) => r.audible === null), `${P} no held chunk ever plays`, `${held.filter((r) => r.audible !== null).length} played`);
      const first = g("reply")[0];
      metrics.reply_first_lead_ms = r0(lead(first));
      const fr = base?.metrics.reply_first_lead_ms;
      if (frozenMode) info(`${P} new reply's first chunk audible ${metrics.reply_first_lead_ms} ms after arrival (incl. 30 ms output latency)`);
      else ok((lead(first) ?? Infinity) <= FIRST_CHUNK_MAX_MS, `${P} new reply's first chunk audible within ${FIRST_CHUNK_MAX_MS} ms of arrival`, `${metrics.reply_first_lead_ms} ms; frozen ${fr ?? "?"} ms`);
      break;
    }
    case "S3": {
      const turn = g("turn");
      const leads = turn.map(lead);
      const max = leads.some((x) => x === null) ? null : Math.max(...(leads as number[]));
      metrics.turn_max_lead_ms = r0(max);
      const fr = base?.metrics.turn_max_lead_ms;
      if (frozenMode) info(`${P} in-turn chunks: max audible-minus-arrival ${metrics.turn_max_lead_ms} ms (incl. 30 ms)`);
      else ok(max !== null && max <= FIRST_CHUNK_MAX_MS, `${P} every in-turn chunk plays in real time (<= ${FIRST_CHUNK_MAX_MS} ms incl. 30 ms latency)`, `max ${metrics.turn_max_lead_ms} ms; frozen ${fr ?? "?"} ms`);
      break;
    }
    case "S4": {
      const after = g("after");
      ok(after.every((r) => r.reached), `${P} every chunk after assistant_ended_conversation reaches engine.play (phase guard)`, `${after.filter((r) => r.reached).length}/${after.length}`);
      if (!frozenMode && base) {
        const tEnd = s.at.assistant_ended_conversation;
        const fromEnd = (b: ScenBase) => {
          const ks = new Set(rows.filter((r) => r.t >= tEnd).map((r) => r.k + 1));
          return { played: b.played.filter(([m]) => ks.has(m)), reached: b.reached.filter((m) => ks.has(m)) };
        };
        ok(eq(fromEnd(scenSummary(run, {})), fromEnd(base)), `${P} equals frozen from assistant_ended_conversation on`);
        info(`${P} whole scenario equals frozen: ${eq(scenSummary(run, {}).played, base.played)}`);
      }
      break;
    }
    case "S5": {
      const tail = g("tail");
      const inTurnAfterFlush = g("held");
      ok(inTurnAfterFlush.every((r) => r.audible !== null), `${P} every in-turn chunk held during the cough plays`, `${inTurnAfterFlush.filter((r) => r.audible !== null).length}/${inTurnAfterFlush.length}`);
      ok(g("post").every((r) => r.audible !== null), `${P} padding after input_cancelled plays`);
      if (frozenMode) ok(tail.every((r) => r.audible !== null), `${P} the 10 text-free chunks after assistant_finished_speaking play after the release`);
      else {
        const dset = new Set(dropped.map((r) => r.k));
        ok(dropped.length === tail.length && tail.every((r) => dset.has(r.k)), `${P} drops exactly the 10 text-free chunks after assistant_finished_speaking`, `${dropped.length} dropped`);
        info(`${P} EXPECTED DIFFERENCE (H2 residual, pinned): frozen played those ${tail.length} chunks after the release; fixed drops them`);
      }
      break;
    }
  }
  if (!frozenMode && base) ok(eq(run.turns, base.turns), `${P} transcript (role, text) equals frozen`, `${run.turns.length} turns`);
  return scenSummary(run, metrics);
}

// ---------- Main ----------
interface Baseline {
  plan: string;
  client_sha: string;
  written_at: string;
  logs: Record<string, {
    replies: ReplyRow[];
    played_text_markers: number[];
    flushed_text_markers: number[];
    turns: Array<{ role: string; text: string }>;
    text_lead_ms: Record<string, number | null>;
    dropped: number;
  }>;
  scenarios: Record<string, ScenBase>;
}

async function main(): Promise<number> {
  if (argv.includes("--proof")) return proof();
  const expect = flagVal("--expect");
  if (expect !== undefined && expect !== "frozen") { console.error("--expect takes only 'frozen'"); return 2; }
  const frozenMode = expect === "frozen";
  const wb = argv.includes("--write-baseline") ? (flagVal("--write-baseline") ?? DEFAULT_BASELINE) : null;
  if (wb && !frozenMode) { console.error("--write-baseline needs --expect frozen"); return 2; }
  const logRel = flagVal("--log") ?? RUN1_LOG;
  const baseRel = flagVal("--baseline") ?? wb ?? DEFAULT_BASELINE;
  const logKey = path.relative(repo, path.resolve(repo, logRel));
  const isRun1 = logKey === RUN1_LOG;

  console.log(`== check-client-hold (${frozenMode ? "--expect frozen" : "default: fixed client"}) ==`);
  const h = hashReport();
  for (const p of Object.keys(FROZEN)) if (p !== CLIENT) ok(fileSha(p) === FROZEN[p], `${p} unchanged (call-ui.md §0)`);

  let base: Baseline | null = null;
  const basePath = path.resolve(repo, baseRel);
  if (frozenMode) {
    if (h.client !== FROZEN_CLIENT) {
      console.log(`REFUSED  --expect frozen needs the frozen client.ts (${FROZEN_CLIENT}); found ${h.client}`);
      return 2;
    }
  } else {
    if (!fs.existsSync(basePath)) { console.log(`REFUSED  no baseline at ${path.relative(repo, basePath)}; run --expect frozen --write-baseline first`); return 2; }
    base = JSON.parse(fs.readFileSync(basePath, "utf8")) as Baseline;
    if (base.client_sha !== FROZEN_CLIENT) { console.log(`REFUSED  baseline was not written on the frozen client.ts (stored ${base.client_sha})`); return 2; }
    ok(h.stripSha === FROZEN_CLIENT, "client.ts minus its '// hold-fix' lines is the frozen file (§3.2)");
    ok(h.marked.length === 2, "client.ts has exactly 2 '// hold-fix' lines", h.marked.map((m) => m.n).join(", "));
  }

  loadWorklet();

  // ----- the probe log -----
  console.log(`\n-- log ${logKey} --`);
  const lg = JSON.parse(fs.readFileSync(path.resolve(repo, logRel), "utf8")) as { events: LogEv[] };
  const run = await replay(lg.events);
  ok(run.phaseAfterReady === "live", "phase is live after ready_to_start_conversation", String(run.phaseAfterReady));
  const m = logMetrics(run);
  console.log(`chunks ${m.chunks}; stale-filtered ${m.stale_filtered}; text chunks ${m.text_chunks}; assistant_started ${m.assistant_started}`);
  for (const [i, r] of m.replies.entries()) {
    console.log(`reply ${i + 1}: assistant_started ${r0(r.t)} ms; first chunk #${r.marker} ${r.played ? "played" : "flushed before playing"}; backlog ${r.backlog_ms} ms; audible-minus-arrival (incl. 30 ms) ${r.lead_ms ?? "-"} ms`);
  }
  console.log(`text lead (audible start + 30 ms - arrival, played text chunks): n ${m.text_lead_ms.n}, median ${m.text_lead_ms.median}, p90 ${m.text_lead_ms.p90}, max ${m.text_lead_ms.max} ms`);
  for (const [i, p] of m.per_turn.entries()) {
    console.log(`  turn ${i} (assistant_started ${p.t} ms): text played ${p.text_played}; lead min/median/max ${p.lead_min}/${p.lead_median}/${p.lead_max} ms; queued ahead at its first chunk ${p.queued_ahead_at_first_chunk_ms} ms; max arrival deficit ${p.max_arrival_deficit_ms} ms`);
  }
  console.log(`text chunks: played ${m.played_text_markers.length}, flushed while queued ${m.flushed_text_markers.length}${m.flushed_text_markers.length ? ` (${m.flushed_text_markers.map((k) => `#${k} arrived ${r0(run.rows[k - 1].t)} ms`).join(", ")})` : ""}, passed stale filter but not played-to-engine ${m.text_passed_not_reached}`);
  console.log(`chunks not reaching engine.play after the stale filter: ${m.dropped} (${m.dropped_ms} ms of audio); outside the rule ${m.dropped_outside_rule}; while not held ${m.dropped_not_held}`);
  console.log(`text chunks with userSpeaking && !assistantGenerating: ${m.text_with_user_speaking_no_turn} (not stale: ${m.text_with_user_speaking_no_turn_not_stale})`);
  console.log(`assistant_started_speaking with userSpeaking true: ${m.assistant_started_with_user_speaking} of ${m.assistant_started}`);
  console.log(`assistantSpeaking true during userSpeaking: ${m.assistant_speaking_share_of_user_speaking_pct}% of that time`);
  console.log(`mouth-to-ear proxy (speech end -> reply's first chunk, +30 ms): ${m.mouth_to_ear.map((x) => `clip ${x.clip}: arrival ${x.arrival_ms} / audible ${x.audible_ms}`).join("; ")}; audible p50 ${m.mouth_to_ear_audible_p50_ms} ms`);
  if (m.has_peaks) console.log(`dropped non-silent (peak > ${PEAK_SILENT}): within 500 ms after assistant_finished_speaking ${m.dropped_non_silent_within_500ms_after_finished}, other ${m.dropped_non_silent_other}`);
  else info("log has no peaks (run 1): non-silent drop counts not available");

  if (frozenMode) {
    if (isRun1) {
      ok(m.replies.length === 4, "4 replies after the first clip", String(m.replies.length));
      m.replies.forEach((r, i) => {
        const want = STEP0_BACKLOG_MS[i];
        ok(r.backlog_ms !== null && want !== undefined && Math.abs(r.backlog_ms - want) <= BACKLOG_TOLERANCE_MS,
          `reply ${i + 1} backlog within ±${BACKLOG_TOLERANCE_MS} ms of Step 0's ${want} ms (H3)`, `${r.backlog_ms} ms`);
      });
    } else info("not run 1: no Step 0 values to compare the frozen backlog with");
  } else {
    m.replies.forEach((r, i) => ok(r.lead_ms !== null && r.lead_ms <= FIRST_CHUNK_MAX_MS,
      `1. reply ${i + 1}: first chunk audible within ${FIRST_CHUNK_MAX_MS} ms of arrival`, `${r.lead_ms ?? "not played"} ms; backlog ${r.backlog_ms} ms`));
    ok(m.text_lead_ms.p90 !== null && m.text_lead_ms.p90 <= TEXT_LEAD_P90_MAX_MS, `2. text lead p90 <= ${TEXT_LEAD_P90_MAX_MS} ms`, `${m.text_lead_ms.p90} ms`);
    ok(m.text_passed_not_reached === 0, "3. every text chunk that passed the stale filter reached engine.play", String(m.text_passed_not_reached));
    const bl = base?.logs[logKey];
    if (bl) {
      const fixedSet = new Set(m.played_text_markers);
      const baseSet = new Set(bl.played_text_markers);
      const missing = bl.played_text_markers.filter((x) => !fixedSet.has(x));
      const extra = m.played_text_markers.filter((x) => !baseSet.has(x));
      const flushed = new Set(bl.flushed_text_markers);
      ok(missing.length === 0, "3. played text markers are a superset of the frozen baseline", `${missing.length} missing`);
      ok(extra.every((x) => flushed.has(x)), "3. every extra text marker is one the frozen run flushed while queued", `extra ${extra.length}: #${extra.join(", #")}`);
      if (isRun1) ok(extra.length === RUN1_EXTRA_TEXT, `3. run 1: ${RUN1_EXTRA_TEXT} extra text markers (the cut-in reply)`, String(extra.length));
      ok(eq(run.turns, bl.turns), "6. transcript (role, text) equals the frozen baseline", `${run.turns.length} turns`);
    } else info(`no baseline entry for ${logKey}: criteria 3 (superset) and 6 skipped for this log`);
    ok(m.dropped_outside_rule === 0, "4. every dropped chunk is text-free, live, userSpeaking, !assistantGenerating", String(m.dropped_outside_rule));
    ok(m.dropped_not_held === 0, "4. every dropped chunk arrived while the real worklet was held (H6a)", String(m.dropped_not_held));
    if (isRun1) ok(m.dropped === RUN1_DROPPED, `4. run 1: exactly ${RUN1_DROPPED} chunks dropped`, String(m.dropped));
    else info(`chunks dropped: ${m.dropped}`);
    ok(m.text_with_user_speaking_no_turn === 0, "4. zero text chunks arrived with userSpeaking && !assistantGenerating (H6b)", String(m.text_with_user_speaking_no_turn));
    if (m.has_peaks) ok(m.dropped_non_silent_other === 0, "4. no non-silent dropped chunk outside 500 ms after assistant_finished_speaking (H6c)", String(m.dropped_non_silent_other));
    info(`7. assistantSpeaking during userSpeaking: fixed ${m.assistant_speaking_share_of_user_speaking_pct}%; mouth-to-ear audible p50 ${m.mouth_to_ear_audible_p50_ms} ms`);
  }

  // ----- scenarios -----
  console.log("\n-- scenarios S1-S5 --");
  const scen: Record<string, ScenBase> = {};
  for (const name of SCENARIOS) {
    const b = base?.scenarios[name] ?? null;
    if (!frozenMode && !b) { ok(false, `${name}: baseline present`); continue; }
    scen[name] = await runScenario(name, frozenMode, b);
  }

  if (wb) {
    const out: Baseline = fs.existsSync(path.resolve(repo, wb))
      ? (JSON.parse(fs.readFileSync(path.resolve(repo, wb), "utf8")) as Baseline)
      : { plan: "docs/plans/client-hold-fix.md", client_sha: FROZEN_CLIENT, written_at: "", logs: {}, scenarios: {} };
    out.client_sha = h.client;
    out.written_at = new Date().toISOString();
    out.logs[logKey] = {
      replies: m.replies, played_text_markers: m.played_text_markers, flushed_text_markers: m.flushed_text_markers,
      turns: run.turns, text_lead_ms: m.text_lead_ms, dropped: m.dropped,
    };
    out.scenarios = scen;
    if (fails === 0) {
      fs.mkdirSync(path.dirname(path.resolve(repo, wb)), { recursive: true });
      fs.writeFileSync(path.resolve(repo, wb), JSON.stringify(out, null, 2));
      console.log(`\nbaseline written: ${path.relative(repo, path.resolve(repo, wb))} (client.ts ${h.client}; log ${logKey}; scenarios ${Object.keys(scen).join(", ")})`);
    } else console.log("\nbaseline NOT written (failures above)");
  }

  console.log(`\n${fails === 0 ? "ALL PASS" : `${fails} FAIL`}`);
  return fails === 0 ? 0 : 1;
}

main().then((code) => process.exit(code), (e) => {
  console.error(`check-client-hold failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
