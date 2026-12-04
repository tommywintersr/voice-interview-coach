// Call-sync probe (docs/plans/call-sync.md §6.3 as amended by G1, G8, G12, G13, G14).
// COSTS MONEY (about 70-100 s of Phonic time, about 8-12 cents) and creates one conversation. Run deliberately.
//
//   npx tsx scripts/probe-sync.ts --turn-taking patient     run 1: override turn_taking only
//   npx tsx scripts/probe-sync.ts                           run 2: the real buildWebConfig path, no override
//   npx tsx scripts/probe-sync.ts --dry [--turn-taking x]   build clips and config, print a summary, no network
//   npx tsx scripts/probe-sync.ts --analyze <log.json>      re-run the analysis on a saved log, no network
// The override can also come from PROBE_TURN_TAKING. Without either, turn_taking is whatever
// composeConversation(…, "web") gives the hiring_manager fixture (ROUNDS.hiring_manager.turn_taking_web).
//
// Same skeleton and rules as smoke-call.ts: `say` clips (44.1 kHz LEI16 WAV), a session token at ttl 60,
// the fixture session (hiring_manager, web), 20 ms frames in real time. Three answers; answer 2 has a 1.5 s
// silence mid-clip and answer 3 a 2.5 s one (G12). Never prints the API key, the token or the WS URL.
// The log (data/dev/sync-probe-<ts>.json) holds event timings, sample counts and fixture/interviewer text only.
// Never dials a phone, never touches agents.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import WebSocket from "ws";
import { PhonicError } from "phonic";
import { config } from "../server/config.ts";
import { buildWebConfig, getConversation, mintSessionToken, PhonicApiError, toPhonicApiError } from "../server/phonic.ts";
import { composeConversation } from "../server/prompt.ts";
import { PHONIC_WS_URL } from "../server/types.ts";
import type { Plan, Session, TurnTaking } from "../server/types.ts";

// ---------- Settings ----------
const SAMPLE_RATE = 44100;
const FRAME_SAMPLES = 882; // 20 ms
const FRAME_BYTES = FRAME_SAMPLES * 2;
const FRAME_MS = 20;
const TOKEN_TTL_SEC = 60;
const MAX_DURATION_SEC = 240; // spend cap; the only config change besides an explicit turn_taking override
const READY_TIMEOUT_MS = 20_000;
const HARD_STOP_MS = 180_000;
const ANSWER_GAP_MS = 1_000; // after the simulated player has finished the interviewer's reply
const REPLY_WAIT_MS = 15_000; // fallback if no reply starts after a clip
const CLOSE_AFTER_MS = 1_500;
const OUTPUT_LATENCY_MS = 30; // simulated ctx.outputLatency (wired)
const STALE_AFTER_INTERRUPT_MS = 1_500; // client.ts
const TRIM_THRESHOLD = 64;
const PAUSE_SLACK_MS = 400;

const TURN_TAKING_VALUES: readonly TurnTaking[] = ["eager", "standard", "relaxed", "measured", "patient", "very_patient"];

const CLIPS: Array<{ parts: string[]; pauseMs: number | null }> = [
  { parts: ["Yes, I can hear you fine. Thanks for having me."], pauseMs: null },
  {
    parts: [
      "Sure. In my last role I owned the billing platform roadmap. I personally wrote the migration plan and ran weekly reviews with three engineering teams.",
      "Over two quarters, we cut failed checkouts by about forty percent.",
    ],
    pauseMs: 1_500,
  },
  {
    parts: [
      "The hardest part was getting the payments team on board.",
      "I built a shared dashboard so everyone saw the same error data, and that moved the discussion from opinions to numbers. We shipped the first phase a month early.",
    ],
    pauseMs: 2_500,
  },
];

const log = (...a: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 23)}]`, ...a);
const redact = (s: string) => s.replace(/session_token=[^&\s]+/g, "session_token=<redacted>");

// ---------- Args ----------
const argv = process.argv.slice(2);
function argVal(name: string): string | null {
  const i = argv.indexOf(name);
  if (i >= 0) return argv[i + 1] ?? "";
  const eq = argv.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : null;
}

// ---------- WAV / clips ----------
/** Raw PCM16 LE mono bytes from a WAV file, locating the "data" chunk (as smoke-call.ts). */
function readWavPcm(file: string): Buffer {
  const b = fs.readFileSync(file);
  if (b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WAVE") throw new Error(`${file}: not RIFF/WAVE`);
  let off = 12;
  let fmtOk = false;
  while (off + 8 <= b.length) {
    const id = b.toString("ascii", off, off + 4);
    const size = b.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === "fmt ") {
      const audioFormat = b.readUInt16LE(body);
      const channels = b.readUInt16LE(body + 2);
      const rate = b.readUInt32LE(body + 4);
      const bits = b.readUInt16LE(body + 14);
      if (audioFormat !== 1 || channels !== 1 || rate !== SAMPLE_RATE || bits !== 16) {
        throw new Error(`${file}: expected PCM mono 44100 Hz 16-bit, got fmt=${audioFormat} ch=${channels} rate=${rate} bits=${bits}`);
      }
      fmtOk = true;
    } else if (id === "data") {
      if (!fmtOk) throw new Error(`${file}: data chunk before fmt chunk`);
      const end = Math.min(b.length, body + size);
      return b.subarray(body, end - ((end - body) % 2));
    }
    off = body + size + (size % 2);
  }
  throw new Error(`${file}: no data chunk`);
}

/** Drops leading and trailing near-silence so "speech end" and the inserted pause are exact. */
function trimSilence(pcm: Buffer): Buffer {
  const n = pcm.length >> 1;
  let a = 0;
  while (a < n && Math.abs(pcm.readInt16LE(a * 2)) <= TRIM_THRESHOLD) a++;
  let z = n - 1;
  while (z > a && Math.abs(pcm.readInt16LE(z * 2)) <= TRIM_THRESHOLD) z--;
  return Buffer.from(pcm.subarray(a * 2, (z + 1) * 2));
}

const msOf = (samples: number) => (samples / SAMPLE_RATE) * 1000;

interface Clip { idx: number; pcm: Buffer; speechMs: number; pauseStartMs: number | null; pauseMs: number | null }

function makeClips(dir: string): Clip[] {
  return CLIPS.map((spec, i) => {
    const parts = spec.parts.map((text, j) => {
      const file = path.join(dir, `a${i + 1}-${j + 1}.wav`);
      execFileSync("say", ["--file-format=WAVE", `--data-format=LEI16@${SAMPLE_RATE}`, "-o", file, text]);
      return trimSilence(readWavPcm(file));
    });
    let pauseStartMs: number | null = null;
    const bufs: Buffer[] = [parts[0]];
    if (parts.length > 1) {
      if (spec.pauseMs === null) throw new Error("multi-part clip without a pause");
      pauseStartMs = msOf(parts[0].length >> 1);
      bufs.push(Buffer.alloc(Math.round((spec.pauseMs / 1000) * SAMPLE_RATE) * 2), ...parts.slice(1));
    }
    const pcm = Buffer.concat(bufs);
    return { idx: i + 1, pcm, speechMs: msOf(pcm.length >> 1), pauseStartMs, pauseMs: parts.length > 1 ? spec.pauseMs : null };
  });
}

// ---------- Fixture session + plan (same as smoke-call.ts) ----------
function fixtureSessionId(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}-${crypto.randomBytes(2).toString("hex")}`;
}

function fixtureSession(): Session {
  const now = new Date().toISOString();
  return {
    id: fixtureSessionId(),
    created_at: now,
    updated_at: now,
    input: {
      company: "Northwind Payments",
      role: "Senior Product Manager, Platform",
      round: "hiring_manager",
      difficulty: "realistic",
      length_min: 10,
      voice_id: "nolan",
      share_background_summary: true,
      check_against_career_history: false,
    },
    title: "Sync probe · Northwind Payments · Hiring manager",
    status: "live",
    error: null,
    mode: "web",
    conversation_id: null,
    started_at: now,
    ended_at: null,
    plan_summary: null,
    outcome: null,
    transcript_source: null,
    phonic_deleted: false,
  };
}

function fill(base: string, target: number): string {
  let s = base;
  const extra = [
    "The team works closely with finance, risk and customer support.",
    "Most consumers of the platform are internal product teams in four regions.",
    "Reliability targets are reviewed every quarter with engineering leadership.",
    "Developer experience covers documentation, SDKs, sandbox environments and onboarding.",
    "The roadmap balances new capabilities with paying down migration debt.",
  ];
  let i = 0;
  while (s.length < target - 90) s += ` ${extra[i++ % extra.length]}`;
  return s.slice(0, target);
}

function fixturePlan(): Plan {
  const q = (id: string, priority: "core" | "optional", text: string, intent: string, fu: string[], alt: string | null) => ({
    id, priority, text, intent, jd_requirement: null, follow_ups: fu, alternate: alt,
  });
  return {
    interviewer: { name: "Dana Reyes", title: "Director of Product, Platform" },
    role_brief: fill(
      "Northwind Payments runs billing, invoicing and payment APIs used by every product team. This Senior PM owns the platform roadmap for reliability and developer experience, works with three engineering teams, and reports to the Director of Product. Top requirements: platform or API product ownership, data-driven prioritisation, influence without authority, clear written communication, and experience with migrations.",
      1500,
    ),
    candidate_snapshot: fill(
      "Product manager with about eight years in B2B software. Most recent role: senior PM for a billing platform, owning a migration from a legacy invoicing system. Earlier: PM for internal developer tools and an analytics product. Projects worth probing: the billing migration, a dashboard that aligned teams on error data, and a pricing experiment.",
      1200,
    ),
    questions: [
      q("q1", "core", "Tell me about a platform product you owned end to end. What problem did it solve for its users?", "Clear ownership, a real user problem, and a measurable outcome.", ["What did you personally decide, as opposed to the team?", "How did you measure whether it worked?", "What would you do differently now?"], "Tell me about any internal tool you improved."),
      q("q2", "core", "Walk me through a migration you led. How did you keep other teams on board?", "Planning, risk management, stakeholder alignment, sequencing.", ["What was the biggest risk and how did you reduce it?", "Who pushed back, and how did you handle it?", "How did you decide what to cut?"], "Tell me about a large change you had to roll out across teams."),
      q("q3", "core", "Describe a time you had to say no to a senior stakeholder. What happened?", "Prioritisation backed by evidence, relationship kept intact.", ["What data did you use to make the call?", "How did the stakeholder react afterwards?", "Would you make the same call today?"], "Tell me about a time you changed a roadmap under pressure."),
      q("q4", "core", "How do you decide what goes on a platform roadmap when every product team wants something different?", "A clear prioritisation method, trade-offs made explicit.", ["Give me a concrete example of a trade-off you made.", "How do you communicate the decision?", "How do you handle a team that is unhappy with it?"], null),
      q("q5", "core", "Tell me about a metric you moved. How did you know your work caused the change?", "Causal thinking, honest attribution, measurement rigour.", ["What else could explain the change?", "What was the baseline?", "Who else contributed?"], "Tell me about a launch where you tracked results closely."),
      q("q6", "optional", "What makes developer experience good for an internal API?", "Product sense for developer users.", ["How would you measure it?", "What is the first thing you would fix here?"], null),
      q("q7", "optional", "Tell me about a decision you got wrong. What did you learn?", "Self-awareness, learning, accountability.", ["What signal did you miss?", "What do you do differently now?"], null),
    ],
    case_facts: null,
    boosted_keywords: ["Northwind", "billing API", "invoicing", "developer experience"],
    basis: "company_role",
  };
}

// ---------- Simulated player (mirrors web/public/player-worklet.js + the client.ts engine calls) ----------
interface Seg { t0: number | null; dur: number; cutAt: number | null; dropped: boolean }

class SimPlayer {
  cursor = 0;
  held = false;
  private all: Seg[] = [];
  private heldQ: Seg[] = [];
  play(dur: number, now: number): Seg {
    const s: Seg = { t0: null, dur, cutAt: null, dropped: false };
    this.all.push(s);
    if (this.held) this.heldQ.push(s);
    else {
      s.t0 = Math.max(this.cursor, now);
      this.cursor = s.t0 + dur;
    }
    return s;
  }
  /** Worklet clear(): drops everything queued; the sample playing now is cut. */
  flush(hold: boolean, now: number): void {
    for (const s of this.heldQ) s.dropped = true;
    this.heldQ = [];
    for (const s of this.all) {
      if (s.t0 === null || s.dropped || s.cutAt !== null) continue;
      if (s.t0 >= now) s.dropped = true;
      else if (s.t0 + s.dur > now) s.cutAt = now;
    }
    this.cursor = now;
    this.held = hold;
  }
  /** Audio ms queued while held (what a release would schedule ahead of newer chunks). */
  heldMs(): number {
    return this.heldQ.reduce((a, s) => a + s.dur, 0);
  }
  release(now: number): void {
    this.held = false;
    for (const s of this.heldQ) {
      s.t0 = Math.max(this.cursor, now);
      this.cursor = s.t0 + s.dur;
    }
    this.heldQ = [];
  }
}
const segEnd = (s: Seg): number | null => (s.dropped || s.t0 === null ? null : s.cutAt ?? s.t0 + s.dur);

// ---------- Log types ----------
interface Ev {
  t: number; // ms since ready_to_start_conversation
  type: string;
  what?: string;
  clip?: number;
  samples?: number;
  ms?: number;
  text?: string;
  timings?: unknown;
  message?: string;
  /** audio_chunk: max |sample| (added after run 1, to tell padding silence from a backchannel). */
  peak?: number;
}
interface ClipMeta { idx: number; parts: string[]; speech_ms: number; pause_start_ms: number | null; pause_ms: number | null }
interface ProbeLog {
  meta: Record<string, unknown>;
  clips: ClipMeta[];
  events: Ev[];
  rest: Record<string, unknown> | null;
  report?: unknown;
}

// ---------- Analysis (pure over the log) ----------
const r0 = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x));
const r1 = (x: number) => Math.round(x * 10) / 10;
function q(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))];
}
const stats = (xs: number[]) => ({ n: xs.length, median: r0(q(xs, 0.5)), p90: r0(q(xs, 0.9)), p95: r0(q(xs, 0.95)), max: r0(xs.length ? Math.max(...xs) : null) });
const wordsIn = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

interface ChunkRec { t: number; ms: number; text: string; seg: Seg; timings: unknown }
interface TurnRec {
  n: number;
  startT: number;
  implicit: boolean;
  finishedT: number | null;
  interruptedT: number | null;
  chunks: ChunkRec[];
  /** Held audio queued in the simulated player when the hold before this turn was released (client hold backlog). */
  backlogMs: number;
}
// Run 1 finding: Phonic streams 20 ms chunks continuously in real time, also between turns and during user
// speech (silence, no text). A turn's speech is therefore its chunks up to assistant_finished_speaking
// (or interrupted_response); later chunks are padding and are excluded from lead, spans and cps.
function speechChunks(tr: TurnRec): ChunkRec[] {
  const end = tr.finishedT ?? tr.interruptedT;
  return end === null ? tr.chunks : tr.chunks.filter((c) => c.t <= end + 1);
}

// holdFix: apply web/src/phonic/client.ts's "// hold-fix" rule (docs/plans/client-hold-fix.md §3.1, §4.2) before
// player.play: while the candidate speaks and no interviewer turn is in progress, a text-free chunk is not queued.
// The phase is taken as "live" throughout (H11). holdFix false models the frozen client.
function analyze(lg: ProbeLog, holdFix = true) {
  const evs = [...lg.events].sort((a, b) => a.t - b.t);
  const player = new SimPlayer();
  const turns: TurnRec[] = [];
  let cur: TurnRec | null = null;
  let userSpeaking = false;
  let assistantGenerating = false;
  let holdDropped = 0;
  let holdTextDropped = 0;
  let textWhileUserNoTurn = 0;
  let staleUntil = -Infinity;
  let staleCount = 0;
  const duringUser: Array<{ t: number; ms: number; text: string; peak: number | null }> = [];
  const allChunks: Array<{ t: number; ms: number }> = [];
  const releases: Array<{ t: number; heldMs: number }> = [];
  let timingsSeen = 0;
  let timingsKeys: string[] = [];
  let lastBacklog = 0;
  const newTurn = (t: number, implicit: boolean): TurnRec => {
    const tr: TurnRec = { n: turns.length, startT: t, implicit, finishedT: null, interruptedT: null, chunks: [], backlogMs: lastBacklog };
    turns.push(tr);
    return tr;
  };
  const release = (t: number) => {
    const h = player.held ? player.heldMs() : 0;
    if (player.held) {
      releases.push({ t, heldMs: h });
      // Backlog still ahead of real time at this release: the held audio, scheduled from max(cursor, now).
      lastBacklog = h;
    }
    player.release(t);
  };

  for (const e of evs) {
    switch (e.type) {
      case "audio_chunk": {
        if (e.t < staleUntil) { staleCount++; break; }
        if (e.timings !== undefined) {
          timingsSeen++;
          if (!timingsKeys.length && e.timings && typeof e.timings === "object") timingsKeys = Object.keys(e.timings as object);
        }
        const ms = e.ms ?? 0;
        const hasText = !!e.text;
        if (hasText && userSpeaking && !assistantGenerating) textWhileUserNoTurn++;
        const drop = holdFix && userSpeaking && !assistantGenerating && !hasText;
        if (drop) { holdDropped++; if (hasText) holdTextDropped++; }
        const seg: Seg = drop ? { t0: null, dur: ms, cutAt: null, dropped: true } : player.play(ms, e.t);
        allChunks.push({ t: e.t, ms });
        if (userSpeaking) { duringUser.push({ t: e.t, ms, text: e.text ?? "", peak: typeof e.peak === "number" ? e.peak : null }); break; }
        if (!cur) cur = newTurn(e.t, true);
        cur.chunks.push({ t: e.t, ms, text: e.text ?? "", seg, timings: e.timings });
        break;
      }
      case "assistant_started_speaking":
        staleUntil = -Infinity;
        assistantGenerating = true;
        release(e.t);
        cur = newTurn(e.t, false);
        break;
      case "assistant_finished_speaking":
        assistantGenerating = false;
        if (cur) cur.finishedT = e.t;
        break;
      case "interrupted_response":
        assistantGenerating = false;
        staleUntil = e.t + STALE_AFTER_INTERRUPT_MS;
        player.flush(userSpeaking, e.t);
        if (cur) cur.interruptedT = e.t;
        cur = null;
        break;
      case "user_started_speaking":
        player.flush(true, e.t);
        lastBacklog = 0;
        userSpeaking = true;
        break;
      case "user_finished_speaking":
      case "input_cancelled":
        release(e.t);
        userSpeaking = false;
        break;
      default:
        break;
    }
  }

  // ----- clip windows -----
  const probe = (what: string, clip: number) => evs.find((e) => e.type === "probe" && e.what === what && e.clip === clip)?.t ?? null;
  const clipWin = lg.clips.map((c) => ({
    idx: c.idx,
    cs: probe("clip_start", c.idx),
    se: probe("speech_end", c.idx),
    ps: probe("pause_start", c.idx),
    pe: probe("pause_end", c.idx),
    pauseMs: c.pause_ms,
  }));
  const played = clipWin.filter((c) => c.cs !== null && c.se !== null) as Array<{ idx: number; cs: number; se: number; ps: number | null; pe: number | null; pauseMs: number | null }>;

  // ----- per turn -----
  const firstClipStart = played[0]?.cs ?? Infinity;
  const turnKind = (tr: TurnRec) => (tr.startT < firstClipStart ? "welcome" : "reply");
  // Speech turns only: implicit turns (padding before the first assistant_started_speaking) are left out.
  const turnRows = turns.filter((tr) => !tr.implicit && speechChunks(tr).length).map((tr) => {
    const sc = speechChunks(tr);
    const t0 = sc[0].t;
    let cum = 0;
    const leads: number[] = [];
    for (const c of sc) {
      cum += c.ms;
      leads.push(cum - (c.t - t0));
    }
    const text = sc.map((c) => c.text).join("");
    const firstText = sc.find((c) => c.text) ?? null;
    return {
      tr,
      row: {
        turn: tr.n,
        kind: turnKind(tr),
        start_ms: r0(tr.startT),
        speech_chunks: sc.length,
        padding_chunks_after_end: tr.chunks.length - sc.length,
        text_chunks: sc.filter((c) => c.text).length,
        words: wordsIn(text),
        speech_audio_ms: r0(cum),
        speech_arrival_wall_ms: r0(sc[sc.length - 1].t - t0),
        lead_ms: r0(Math.max(...leads)),
        lead_median_ms: r0(q(leads, 0.5)),
        started_to_first_chunk_ms: r0(t0 - tr.startT),
        started_to_first_text_ms: firstText ? r0(firstText.t - tr.startT) : null,
        ended_by: tr.finishedT !== null ? "assistant_finished_speaking" : tr.interruptedT !== null ? "interrupted_response" : "none",
        text_chunks_after_end: tr.chunks.slice(sc.length).filter((c) => c.text).length,
        client_hold_backlog_ms: r0(tr.backlogMs),
        first_chunk_timings: sc[0].timings ?? null,
      },
    };
  });
  const leadAll = turnRows.map((x) => x.row.lead_ms ?? 0);
  const leadReplies = turnRows.filter((x) => x.row.kind === "reply").map((x) => x.row.lead_ms ?? 0);
  const p90Lead = q(leadAll, 0.9);
  const medLead = q(leadAll, 0.5);

  // ----- granularity, spans, raw text lead, cps -----
  const textChunks = turnRows.flatMap((x) => speechChunks(x.tr).filter((c) => c.text));
  const speechChunkTotal = turnRows.reduce((a, x) => a + speechChunks(x.tr).length, 0);
  const chars = textChunks.map((c) => c.text.length);
  const wordsPer = textChunks.map((c) => wordsIn(c.text));
  const sentenceEnd = textChunks.filter((c) => /[.?!]["')\]]?\s*$/.test(c.text)).length;
  const sameChunkAsAudio = textChunks.filter((c) => c.ms > 0).length;
  const spanMs: number[] = []; // interior spans: a text chunk's audio start to the next text chunk's
  const lastSpanMs: number[] = []; // last text chunk of a turn to the end of the turn's speech audio
  const leadStart: number[] = [];
  const leadEnd: number[] = [];
  const cpsSpans: number[] = [];
  let ema = 16;
  const turnCps: number[] = [];
  const turnWps: number[] = [];
  for (const { tr } of turnRows) {
    const sc = speechChunks(tr);
    const tcs = sc.filter((c) => c.text);
    const ends = sc.map((c) => segEnd(c.seg)).filter((x): x is number => x !== null);
    const audioEnd = ends.length ? Math.max(...ends) : null;
    tcs.forEach((c, i) => {
      if (c.seg.t0 === null) return;
      const start = c.seg.t0;
      const next = tcs[i + 1];
      const end = next ? next.seg.t0 : audioEnd;
      if (end === null || end === undefined) return;
      const dur = end - start;
      (next ? spanMs : lastSpanMs).push(dur);
      leadStart.push(start + OUTPUT_LATENCY_MS - c.t);
      leadEnd.push(end + OUTPUT_LATENCY_MS - c.t);
      if (next && dur >= 300) {
        const cps = c.text.length / (dur / 1000);
        cpsSpans.push(cps);
        ema = Math.min(30, Math.max(8, ema + 0.3 * (Math.min(30, Math.max(8, cps)) - ema)));
      }
    });
    const totalMs = sc.reduce((a, c) => a + c.ms, 0);
    const txt = sc.map((c) => c.text).join("");
    if (totalMs >= 1000 && txt.trim()) {
      turnCps.push(txt.length / (totalMs / 1000));
      turnWps.push(wordsIn(txt) / (totalMs / 1000));
    }
  }
  const medWords = q(wordsPer, 0.5) ?? 0;
  const sentShare = textChunks.length ? sentenceEnd / textChunks.length : 0;
  const label = medWords <= 1.5 ? "words" : sentShare >= 0.7 && medWords > 3 ? "sentences" : "phrases";

  // ----- answers: latency chain + pauses (G8, G12) -----
  const ofType = (type: string) => evs.filter((e) => e.type === type);
  const uFin = ofType("user_finished_speaking");
  const uStart = ofType("user_started_speaking");
  const inText = ofType("input_text");
  const inCancel = ofType("input_cancelled");
  const asStart = ofType("assistant_started_speaking");
  const firstChunkOf = (startT: number) => turnRows.find((x) => x.tr.startT === startT)?.tr.chunks[0] ?? null;

  const answers = played.map((c, k) => {
    const nextCs = played[k + 1]?.cs ?? Infinity;
    const reply = asStart.find((e) => e.t >= c.se && e.t < nextCs) ?? null;
    const cutIns = asStart.filter((e) => e.t >= c.cs && e.t < c.se);
    const uf = uFin.find((e) => e.t >= c.se && (!reply || e.t <= reply.t + 2000)) ?? [...uFin].reverse().find((e) => e.t >= c.cs && e.t < c.se) ?? null;
    const it = inText.find((e) => e.t >= (uf?.t ?? c.se)) ?? null;
    const fc = reply ? firstChunkOf(reply.t) : null;
    const faAud = fc && fc.seg.t0 !== null ? fc.seg.t0 + OUTPUT_LATENCY_MS : null;
    const rel = (t: number | null | undefined) => (t === null || t === undefined ? null : r0(t - c.se));
    const lo = c.cs - 500;
    const hi = (reply?.t ?? c.se + 10_000) + 500;
    const timeline = evs
      .filter((e) => e.t >= lo && e.t <= hi && ["user_started_speaking", "user_finished_speaking", "input_cancelled", "input_text", "assistant_started_speaking", "assistant_finished_speaking", "probe"].includes(e.type))
      .map((e) => `${e.type === "probe" ? e.what : e.type}@${rel(e.t)}`);
    let pause: Record<string, unknown> | null = null;
    if (c.ps !== null && c.pe !== null) {
      const ps = c.ps;
      const pe = c.pe;
      const inP = (e: Ev, slack = 0) => e.t >= ps && e.t <= pe + slack;
      pause = {
        pause_ms: c.pauseMs,
        assistant_started_during_pause: asStart.filter((e) => inP(e)).map((e) => r0(e.t - ps)),
        assistant_started_during_pause_or_400ms_after: asStart.filter((e) => inP(e, PAUSE_SLACK_MS)).map((e) => r0(e.t - ps)),
        user_finished_during_pause_at_ms: uFin.filter((e) => inP(e)).map((e) => r0(e.t - ps)),
        input_text_during_pause_at_ms: inText.filter((e) => inP(e, PAUSE_SLACK_MS)).map((e) => r0(e.t - ps)),
        input_cancelled_during_pause_at_ms: inCancel.filter((e) => inP(e, PAUSE_SLACK_MS)).map((e) => r0(e.t - ps)),
        user_started_after_pause_end_ms: (() => { const e = uStart.find((x) => x.t >= pe && x.t <= c.se); return e ? r0(e.t - pe) : null; })(),
        audio_chunks_during_pause: allChunks.filter((x) => x.t >= ps && x.t <= pe + PAUSE_SLACK_MS).length,
        interviewer_started_in_pause: asStart.some((e) => inP(e, PAUSE_SLACK_MS)),
      };
    }
    return {
      clip: c.idx,
      speech_ms: r0(c.se - c.cs),
      cut_ins_during_clip_at_ms_from_clip_start: cutIns.map((e) => r0(e.t - c.cs)),
      clip_end_to_user_finished_ms: rel(uf?.t),
      clip_end_to_input_text_ms: rel(it?.t),
      clip_end_to_assistant_started_ms: rel(reply?.t),
      clip_end_to_first_audio_arrival_ms: rel(fc?.t),
      clip_end_to_first_audio_audible_ms: rel(faAud),
      user_finished_to_input_text_ms: uf && it ? r0(it.t - uf.t) : null,
      user_finished_to_assistant_started_ms: uf && reply ? r0(reply.t - uf.t) : null,
      input_text_to_assistant_started_ms: it && reply ? r0(reply.t - it.t) : null,
      assistant_started_to_first_audio_audible_ms: reply && faAud !== null ? r0(faAud - reply.t) : null,
      user_finished_to_first_audio_audible_ms: uf && faAud !== null ? r0(faAud - uf.t) : null,
      input_text_to_first_audio_audible_ms: it && faAud !== null ? r0(faAud - it.t) : null,
      first_chunk_timings: fc?.timings ?? null,
      pause,
      timeline_ms_from_speech_end: timeline,
    };
  });
  const col = (k: keyof (typeof answers)[number]) => answers.map((a) => a[k]).filter((x): x is number => typeof x === "number");

  // ----- backchannel (G13) -----
  const duringClips = allChunks.filter((x) => played.some((c) => x.t >= c.cs && x.t <= c.se)).length;

  return {
    g1_lead: {
      definition: "per assistant turn: max over chunks of (audio ms received so far - ms since the turn's first chunk)",
      per_turn: turnRows.map((x) => x.row),
      all_turns: { ...stats(leadAll) },
      replies_only: { ...stats(leadReplies) },
      decision_hint: p90Lead === null ? null : p90Lead <= 400 ? "Path A (p90 lead <= 400 ms)" : "Path B (p90 lead > 400 ms)",
      caption_extra_lag_ms_hint: medLead === null ? null : Math.round(medLead / 50) * 50,
    },
    granularity: {
      label,
      speech_chunks_in_turns: speechChunkTotal,
      text_chunks: textChunks.length,
      text_chunk_share_pct: r1((textChunks.length / Math.max(1, speechChunkTotal)) * 100),
      text_chunks_that_also_carry_audio_pct: r1((sameChunkAsAudio / Math.max(1, textChunks.length)) * 100),
      chars_per_text_chunk: stats(chars),
      words_per_text_chunk: stats(wordsPer),
      text_chunks_ending_in_sentence_punct_pct: r1(sentShare * 100),
      span_ms_interior: stats(spanMs),
      span_ms_last_word_of_turn: stats(lastSpanMs),
      sample_text_chunks_first_reply: (turnRows.find((x) => x.row.kind === "reply") ? speechChunks(turnRows.find((x) => x.row.kind === "reply")!.tr).filter((c) => c.text).slice(0, 6).map((c) => c.text) : []),
    },
    raw_text_lead: {
      note: `as the ${holdFix ? "shipped client (with the client-hold-fix rule)" : "frozen client"} would play it: simulated worklet (hold during user speech, release on user_finished) + 30 ms output latency; per text span, audio time minus the text's arrival.`,
      audible_start_minus_arrival_ms: stats(leadStart),
      span_end_minus_arrival_ms: stats(leadEnd),
      client_hold_backlog_ms_per_reply: turnRows.filter((x) => x.row.kind === "reply").map((x) => x.row.client_hold_backlog_ms),
      releases: releases.map((r) => ({ t: r0(r.t), held_ms: r0(r.heldMs) })),
    },
    timings_field: { chunks_with_timings: timingsSeen, keys: timingsKeys },
    cps: {
      per_span_median: r1(q(cpsSpans, 0.5) ?? 0),
      per_span_n: cpsSpans.length,
      ema_final_from_16: r1(ema),
      per_turn_chars_per_s_median: r1(q(turnCps, 0.5) ?? 0),
      per_turn_words_per_s_median: r1(q(turnWps, 0.5) ?? 0),
    },
    answers,
    g8_summary: {
      clip_end_to_user_finished_ms: stats(col("clip_end_to_user_finished_ms")),
      user_finished_to_input_text_ms: stats(col("user_finished_to_input_text_ms")),
      input_text_to_assistant_started_ms: stats(col("input_text_to_assistant_started_ms")),
      user_finished_to_assistant_started_ms: stats(col("user_finished_to_assistant_started_ms")),
      assistant_started_to_first_audio_audible_ms: stats(col("assistant_started_to_first_audio_audible_ms")),
      user_finished_to_first_audio_audible_ms: stats(col("user_finished_to_first_audio_audible_ms")),
      clip_end_to_first_audio_audible_ms: stats(col("clip_end_to_first_audio_audible_ms")),
      // Mouth-to-ear proxy (voice-call-ux.md, target p50 <= 1.5 s, not a gate): end of the answer's speech to the
      // first interviewer speech chunk arriving (+30 ms output latency), i.e. without the client hold backlog.
      mouth_to_ear_proxy_ms: stats(col("clip_end_to_first_audio_arrival_ms").map((x) => x + OUTPUT_LATENCY_MS)),
      user_finished_fired_during_a_pause: answers.some((a) => Array.isArray(a.pause?.user_finished_during_pause_at_ms) && (a.pause!.user_finished_during_pause_at_ms as unknown[]).length > 0),
    },
    g12_pauses: answers.filter((a) => a.pause).map((a) => ({ clip: a.clip, ...a.pause })),
    g13_backchannel: {
      note: "Phonic streams 20 ms chunks continuously, so a raw count is padding; text-bearing or non-silent chunks are what would be a backchannel",
      audio_chunks_between_user_started_and_user_finished: duringUser.length,
      of_which_with_text: duringUser.filter((x) => x.text).length,
      their_text: duringUser.filter((x) => x.text).map((x) => x.text),
      of_which_non_silent_peak_over_64: duringUser.some((x) => x.peak !== null) ? duringUser.filter((x) => (x.peak ?? 0) > TRIM_THRESHOLD).length : "not logged (peak added after run 1)",
      max_peak: duringUser.some((x) => x.peak !== null) ? Math.max(...duringUser.map((x) => x.peak ?? 0)) : null,
      audio_chunks_arriving_while_a_clip_streams: duringClips,
    },
    stale_chunks_filtered: staleCount,
    hold_fix_rule: {
      applied: holdFix,
      chunks_dropped: holdDropped,
      text_chunks_dropped: holdTextDropped,
      text_chunks_with_user_speaking_and_no_turn: textWhileUserNoTurn,
    },
  };
}

/** H11: with peaks, the speech (peak > 64) right after assistant_finished_speaking and right before a turn's first text. */
function holdResidual(lg: ProbeLog) {
  const evs = [...lg.events].sort((a, b) => a.t - b.t);
  const chunks = evs.filter((e) => e.type === "audio_chunk");
  if (!chunks.some((c) => typeof c.peak === "number")) {
    return { note: "not logged (peak added after run 1)", per_turn: [], max_speech_after_finished_ms: null, speech_after_finished_over_40ms_on_any_turn: null };
  }
  const loud = (c: Ev) => (c.peak ?? 0) > TRIM_THRESHOLD;
  const starts = evs.filter((e) => e.type === "assistant_started_speaking");
  const perTurn = starts.map((s, i) => {
    const nextStart = starts[i + 1]?.t ?? Infinity;
    const end = evs.find((e) => e.t >= s.t && e.t < nextStart && (e.type === "assistant_finished_speaking" || e.type === "interrupted_response")) ?? null;
    let after: number | null = null;
    if (end?.type === "assistant_finished_speaking") {
      after = 0;
      for (const c of chunks) {
        if (c.t <= end.t) continue;
        if (!loud(c)) break;
        after += c.ms ?? 0;
      }
    }
    const firstText = chunks.findIndex((c) => c.t >= s.t && c.t < (end ? end.t + 1 : nextStart) && c.text);
    let before: number | null = null;
    let beforeStarted = 0;
    if (firstText >= 0) {
      before = 0;
      for (let j = firstText - 1; j >= 0 && loud(chunks[j]); j--) {
        before += chunks[j].ms ?? 0;
        if (chunks[j].t < s.t) beforeStarted += chunks[j].ms ?? 0;
      }
    }
    return {
      turn_start_ms: r0(s.t),
      ended_by: end?.type ?? "none",
      speech_after_finished_ms: r0(after),
      speech_before_first_text_ms: r0(before),
      of_which_before_assistant_started_ms: before === null ? null : r0(beforeStarted),
    };
  });
  const afters = perTurn.map((p) => p.speech_after_finished_ms).filter((x): x is number => x !== null);
  return {
    note: "per interviewer turn; runs of chunks with peak > 64 (H11). H12: over 40 ms on any turn goes to the gate.",
    per_turn: perTurn,
    max_speech_after_finished_ms: afters.length ? Math.max(...afters) : null,
    speech_after_finished_over_40ms_on_any_turn: afters.some((x) => x > 40),
  };
}

/** The shipped client's analysis (hold-fix rule on), plus the frozen-vs-fixed comparison (client-hold-fix.md §4.2). */
function analyzeShipped(lg: ProbeLog) {
  const fixed = analyze(lg, true);
  const frozen = analyze(lg, false);
  const audible = (r: ReturnType<typeof analyze>) => r.answers.map((a) => a.clip_end_to_first_audio_audible_ms);
  return {
    ...fixed,
    hold_fix: {
      note: "client-hold-fix.md §4.2: SimPlayer with the client.ts '// hold-fix' rule (fixed) and without it (frozen). Headline sections above use fixed.",
      client_hold_backlog_ms_per_reply: { frozen: frozen.raw_text_lead.client_hold_backlog_ms_per_reply, fixed: fixed.raw_text_lead.client_hold_backlog_ms_per_reply },
      clip_end_to_first_audio_audible_ms: { frozen: audible(frozen), fixed: audible(fixed) },
      raw_text_lead_audible_start_minus_arrival_ms: { frozen: frozen.raw_text_lead.audible_start_minus_arrival_ms, fixed: fixed.raw_text_lead.audible_start_minus_arrival_ms },
      text_chunks_dropped: fixed.hold_fix_rule.text_chunks_dropped,
      text_chunks_with_user_speaking_and_no_turn: fixed.hold_fix_rule.text_chunks_with_user_speaking_and_no_turn,
      chunks_dropped: fixed.hold_fix_rule.chunks_dropped,
      residual_h11: holdResidual(lg),
    },
  };
}

// ---------- Main ----------
async function main() {
  const analyzePath = argVal("--analyze");
  if (analyzePath) {
    const lg = JSON.parse(fs.readFileSync(analyzePath, "utf8")) as ProbeLog;
    const m = lg.meta;
    console.log(JSON.stringify({
      meta: { turn_taking: m.turn_taking, turn_taking_source: m.turn_taking_source, close: m.close, errors: m.errors, run_seconds_after_ready: m.run_seconds_after_ready, socket_open_seconds: m.socket_open_seconds, phonic_duration_ms: m.phonic_duration_ms, estimated_cost_usd: m.estimated_cost_usd, clips_answered: m.clips_answered, rest_ended_by: lg.rest?.ended_by ?? null },
      report: analyzeShipped(lg),
    }, null, 2));
    return;
  }

  const ttRaw = argVal("--turn-taking") ?? (process.env.PROBE_TURN_TAKING?.trim() || null);
  let override: TurnTaking | null = null;
  if (ttRaw !== null) {
    if (!(TURN_TAKING_VALUES as readonly string[]).includes(ttRaw)) throw new Error(`--turn-taking must be one of ${TURN_TAKING_VALUES.join(", ")}`);
    override = ttRaw as TurnTaking;
  }
  const dry = argv.includes("--dry");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "phonic-sync-probe-"));
  let clips: Clip[];
  try {
    clips = makeClips(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const clipMeta: ClipMeta[] = clips.map((c, i) => ({
    idx: c.idx, parts: CLIPS[i].parts, speech_ms: r0(c.speechMs)!, pause_start_ms: r0(c.pauseStartMs), pause_ms: c.pauseMs,
  }));
  log(`clips: ${clipMeta.map((c) => `#${c.idx} ${c.speech_ms} ms${c.pause_ms ? ` (pause ${c.pause_ms} ms at ${c.pause_start_ms} ms)` : ""}`).join(", ")}`);

  const session = fixtureSession();
  const plan = fixturePlan();
  const composed = composeConversation(session, plan, "web");
  const composedTurnTaking = composed.turn_taking;
  if (override) composed.turn_taking = override;
  composed.max_conversation_duration_sec = MAX_DURATION_SEC;
  const cfg = buildWebConfig(session, composed);
  const meta: Record<string, unknown> = {
    script: "probe-sync",
    started_at: new Date().toISOString(),
    external_id: session.id,
    turn_taking: cfg.turn_taking,
    turn_taking_source: override ? `override (${ttRaw === argVal("--turn-taking") ? "--turn-taking" : "PROBE_TURN_TAKING"})` : "buildWebConfig, no override (ROUNDS.hiring_manager.turn_taking_web)",
    composed_turn_taking: composedTurnTaking,
    enable_assistant_backchannel_in_config: "enable_assistant_backchannel" in cfg ? cfg.enable_assistant_backchannel : "not sent (agent value inherited)",
    audio_speed: cfg.audio_speed,
    min_words_to_interrupt: cfg.min_words_to_interrupt,
    max_conversation_duration_sec: cfg.max_conversation_duration_sec,
    system_prompt_chars: composed.system_prompt.length,
    config_fields: Object.keys(cfg).sort(),
    output_latency_ms_simulated: OUTPUT_LATENCY_MS,
  };
  log(`config: turn_taking=${String(cfg.turn_taking)} (${String(meta.turn_taking_source)}), prompt ${composed.system_prompt.length} chars, fields=${Object.keys(cfg).length}, max_duration=${MAX_DURATION_SEC}s`);
  if (dry) {
    console.log(JSON.stringify({ meta, clips: clipMeta }, null, 2));
    return;
  }

  console.log("Sync probe: costs about 70-100 s of Phonic time and creates one conversation.");
  const devDir = path.join(config.dataDir, "dev");
  fs.mkdirSync(devDir, { recursive: true });
  const outFile = path.join(devDir, `sync-probe-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);

  const token = await mintSessionToken(TOKEN_TTL_SEC);
  log(`session token minted (ttl ${TOKEN_TTL_SEC}s)`);

  // ---- state ----
  const rawEvents: Array<Omit<Ev, "t"> & { p: number }> = [];
  const rec = (p: number, type: string, extra: Partial<Ev> = {}) => rawEvents.push({ p, type, ...extra });
  let openP = 0;
  let readyP = 0;
  let closeP = 0;
  let conversationId: string | null = null;
  let closeCode: number | null = null;
  let closeReason = "";
  let weClosed = false;
  const errors: string[] = [];

  let pumpT0 = 0;
  let framesSent = 0;
  let current: { clip: Clip; pos: number; startP: number } | null = null;
  let nextClip = 0;
  let lastClipEndP = -Infinity;
  let lastTurnStartP = -Infinity;
  let answerTimer: NodeJS.Timeout | null = null;
  let replyFallback: NodeJS.Timeout | null = null;
  let closeTimer: NodeJS.Timeout | null = null;
  let pump: NodeJS.Timeout | null = null;
  let watchdog: NodeJS.Timeout | null = null;
  const silence = Buffer.alloc(FRAME_BYTES);

  const ws = new WebSocket(`${PHONIC_WS_URL}?session_token=${encodeURIComponent(token)}`);
  const clearAll = () => {
    for (const t of [answerTimer, replyFallback, closeTimer]) if (t) clearTimeout(t);
    for (const t of [pump, watchdog]) if (t) clearInterval(t);
  };
  const closeNow = (why: string) => {
    if (weClosed || ws.readyState !== WebSocket.OPEN) return;
    weClosed = true;
    log(`closing with 1000 (${why}) after ${readyP ? Math.round((performance.now() - readyP) / 1000) : 0} s`);
    ws.close(1000);
  };

  const finished = new Promise<void>((resolve) => {
    ws.on("close", (code, reason) => {
      closeP = performance.now();
      closeCode = code;
      closeReason = reason.toString();
      clearAll();
      resolve();
    });
  });
  ws.on("error", (e) => log(`ws error: ${redact(e.message)}`));
  ws.on("open", () => {
    openP = performance.now();
    log("ws open; sending config");
    ws.send(JSON.stringify(cfg));
    watchdog = setInterval(() => {
      const now = performance.now();
      if (!readyP && now - openP > READY_TIMEOUT_MS) closeNow("no ready_to_start_conversation");
      if (readyP && now - readyP > HARD_STOP_MS) closeNow("hard stop");
    }, 250);
  });

  function nextFrame(): Buffer {
    if (!current) return silence;
    const c = current;
    if (c.pos === 0) {
      c.startP = pumpT0 + framesSent * FRAME_MS; // the due time of this frame
      rec(c.startP, "probe", { what: "clip_start", clip: c.clip.idx });
      rec(c.startP + c.clip.speechMs, "probe", { what: "speech_end", clip: c.clip.idx });
      if (c.clip.pauseStartMs !== null && c.clip.pauseMs !== null) {
        rec(c.startP + c.clip.pauseStartMs, "probe", { what: "pause_start", clip: c.clip.idx });
        rec(c.startP + c.clip.pauseStartMs + c.clip.pauseMs, "probe", { what: "pause_end", clip: c.clip.idx });
      }
      log(`answer ${c.clip.idx} start (${Math.round(c.clip.speechMs)} ms)`);
    }
    const frame = Buffer.alloc(FRAME_BYTES);
    const end = Math.min(c.pos + FRAME_BYTES, c.clip.pcm.length);
    c.clip.pcm.copy(frame, 0, c.pos, end);
    c.pos = end;
    if (c.pos >= c.clip.pcm.length) {
      lastClipEndP = c.startP + c.clip.speechMs;
      current = null;
      log(`answer ${c.clip.idx} streamed`);
      if (replyFallback) clearTimeout(replyFallback);
      replyFallback = setTimeout(() => {
        replyFallback = null;
        log(`no reply ${REPLY_WAIT_MS / 1000} s after answer ${c.clip.idx}; moving on`);
        scheduleNext(performance.now());
      }, REPLY_WAIT_MS);
    }
    return frame;
  }

  function startPump() {
    pumpT0 = performance.now();
    pump = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const due = Math.floor((performance.now() - pumpT0) / FRAME_MS);
      while (framesSent < due) {
        const f = nextFrame();
        ws.send(JSON.stringify({ type: "audio_chunk", audio: f.toString("base64") }));
        framesSent++;
      }
    }, 5);
  }

  function scheduleNext(now: number) {
    if (answerTimer || closeTimer || current) return;
    // Phonic paces audio in real time and assistant_finished_speaking arrives with the last speech chunk
    // (run 1), so the answer gap counts from that event. Waiting for a simulated player would include the
    // client hold backlog and only burn Phonic time.
    void now;
    const wait = 0;
    if (nextClip < clips.length) {
      answerTimer = setTimeout(() => {
        answerTimer = null;
        if (current || nextClip >= clips.length) return;
        current = { clip: clips[nextClip++], pos: 0, startP: 0 };
      }, wait + ANSWER_GAP_MS);
    } else {
      closeTimer = setTimeout(() => closeNow("all answers done"), wait + CLOSE_AFTER_MS);
    }
  }

  ws.on("message", (data) => {
    const p = performance.now();
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(data.toString());
    } catch {
      return;
    }
    const type = String(m.type);
    switch (type) {
      case "ready_to_start_conversation":
        if (!readyP) {
          readyP = p;
          log("ready_to_start_conversation; streaming audio");
          startPump();
        }
        rec(p, type);
        break;
      case "conversation_created":
        conversationId = typeof m.conversation_id === "string" ? m.conversation_id : null;
        rec(p, type);
        log("conversation_created");
        break;
      case "audio_chunk": {
        const audio = typeof m.audio === "string" ? m.audio : "";
        const pcm = audio ? Buffer.from(audio, "base64") : Buffer.alloc(0);
        const samples = pcm.length >> 1;
        let peak = 0;
        for (let i = 0; i < samples; i++) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i * 2)));
        const ms = msOf(samples);
        const text = typeof m.text === "string" ? m.text : "";
        const extra: Partial<Ev> = { samples, ms: Math.round(ms * 100) / 100, text, peak };
        if (m.timings && typeof m.timings === "object") extra.timings = m.timings;
        rec(p, type, extra);
        break;
      }
      case "assistant_started_speaking":
        lastTurnStartP = p;
        rec(p, type);
        if (answerTimer) { clearTimeout(answerTimer); answerTimer = null; }
        if (p >= lastClipEndP && replyFallback) { clearTimeout(replyFallback); replyFallback = null; }
        log("assistant_started_speaking");
        break;
      case "assistant_finished_speaking":
        rec(p, type);
        log("assistant_finished_speaking");
        // Next answer only after the reply to the last clip (not a cut-in that started during it).
        if (!current && (nextClip === 0 || lastTurnStartP >= lastClipEndP)) {
          if (replyFallback) { clearTimeout(replyFallback); replyFallback = null; }
          scheduleNext(p);
        }
        break;
      case "interrupted_response":
        rec(p, type, { text: typeof m.text === "string" ? m.text : "" });
        log("interrupted_response");
        break;
      case "user_started_speaking":
        rec(p, type);
        log("user_started_speaking");
        break;
      case "user_finished_speaking":
      case "input_cancelled":
        rec(p, type);
        log(type);
        break;
      case "input_text": {
        const text = typeof m.text === "string" ? m.text.trim() : "";
        rec(p, type, { text });
        log(`input_text (${wordsIn(text)} words)`);
        break;
      }
      case "assistant_ended_conversation":
        rec(p, type);
        log("assistant_ended_conversation; closing in 2 s");
        setTimeout(() => closeNow("assistant ended"), 2000);
        break;
      case "error": {
        const err = m.error as { message?: string } | string | undefined;
        const message = typeof err === "string" ? err : err?.message ?? JSON.stringify(m.error);
        const full = `${message}${m.param_errors ? ` param_errors=${JSON.stringify(m.param_errors)}` : ""}`;
        errors.push(full);
        rec(p, type, { message: full });
        log(`error: ${full}`);
        break;
      }
      case "warning":
        rec(p, type, { message: JSON.stringify(m.warning) });
        log(`warning: ${JSON.stringify(m.warning)}`);
        break;
      default:
        rec(p, type);
        break;
    }
  });

  await finished;
  log(`ws closed code=${closeCode} reason="${closeReason}" (we closed: ${weClosed})`);

  // ---- REST: duration for the spend line (read-only) ----
  let rest: Record<string, unknown> | null = null;
  if (conversationId) {
    const t0 = Date.now();
    while (Date.now() - t0 < 30_000) {
      try {
        const conv = await getConversation(conversationId);
        rest = {
          ended_at_set: !!conv.ended_at,
          ended_by: conv.ended_by ?? null,
          duration_ms: conv.duration_ms ?? null,
          items: (conv.items ?? []).map((it) => ({ role: it.role, duration_ms: it.duration_ms })),
        };
        if (conv.ended_at) break;
      } catch (e) {
        rest = { error: toPhonicApiError(e).message };
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  const base = readyP || openP;
  const events: Ev[] = rawEvents
    .map(({ p, ...rest2 }) => ({ t: r1(p - base), ...rest2 }))
    .sort((a, b) => a.t - b.t);
  meta.conversation_id = conversationId;
  meta.close = { code: closeCode, reason: closeReason, we_closed: weClosed };
  meta.errors = errors;
  meta.run_seconds_after_ready = readyP ? r1((closeP - readyP) / 1000) : null;
  meta.socket_open_seconds = openP ? r1((closeP - openP) / 1000) : null;
  const durMs = typeof rest?.duration_ms === "number" ? rest.duration_ms : null;
  meta.phonic_duration_ms = durMs;
  meta.estimated_cost_usd = durMs !== null ? Math.round((durMs / 60000) * 0.07 * 1000) / 1000 : null;
  meta.clips_answered = nextClip;

  const lg: ProbeLog = { meta, clips: clipMeta, events, rest };
  let report: unknown = null;
  try {
    report = analyzeShipped(lg);
  } catch (e) {
    report = { analysis_error: e instanceof Error ? e.message : String(e) };
  }
  lg.report = report;
  fs.writeFileSync(outFile, JSON.stringify(lg, null, 2));
  console.log("\n===== sync-probe =====");
  console.log(JSON.stringify({ meta, report }, null, 2));
  console.log(`log: ${path.relative(process.cwd(), outFile)}`);
}

main().catch((e) => {
  if (e instanceof PhonicApiError || e instanceof PhonicError) {
    const err = toPhonicApiError(e);
    console.error(`probe-sync failed: ${err.message}. ${err.userMessage}`);
  } else {
    console.error(`probe-sync failed: ${redact(e instanceof Error ? e.message : String(e))}`);
  }
  process.exit(1);
});
