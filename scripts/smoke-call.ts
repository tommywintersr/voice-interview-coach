// pnpm check:call — scripted smoke call over the real STS WebSocket (gate item 12).
// COSTS MONEY (about two minutes of Phonic time) and creates one conversation. Run deliberately.
//
// Generates three spoken answers with macOS `say` (44.1 kHz LEI16 WAV), opens wss://api.phonic.ai/v1/sts/ws
// with a session token minted at ttl 60, sends a composed config padded near the 8,000-char budget
// (max duration 240 s), streams 20 ms frames (882 samples) in real time: silence, and an answer after each
// assistant_finished_speaking. Runs at least 100 s, closes with 1000, then polls GET /conversations/{id}.
// Never prints the API key, the token, or the WS URL.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import WebSocket from "ws";
import { PhonicError } from "phonic";
import { config } from "../server/config.ts";
import {
  buildWebConfig,
  conversationToTurns,
  conversationsFromListResponse,
  findConversationIdByExternalId,
  getConversation,
  mintSessionToken,
  PhonicApiError,
  phonicClient,
  toPhonicApiError,
} from "../server/phonic.ts";
import { PHONIC_WS_URL } from "../server/types.ts";
import type { ComposedConversation, Plan, Session, Turn } from "../server/types.ts";

// ---------- Settings ----------
const SAMPLE_RATE = 44100;
const FRAME_SAMPLES = 882; // 20 ms
const FRAME_BYTES = FRAME_SAMPLES * 2;
const FRAME_MS = 20;
const MIN_RUN_MS = 105_000; // >= 100 s after ready
const HARD_STOP_MS = 200_000; // below max_conversation_duration_sec
const MAX_DURATION_SEC = 240;
const TOKEN_TTL_SEC = 60;
const ANSWER_DELAY_MS = 1_500;
const SYSTEM_MESSAGE_AT_MS = 45_000;
const PROMPT_TARGET = 7_900;

const ANSWERS = [
  "Yes, I can hear you fine. Thanks for having me.",
  "Sure. In my last role I owned the billing platform roadmap. I personally wrote the migration plan, ran weekly reviews with three engineering teams, and we cut failed checkouts by about forty percent over two quarters.",
  "The hardest part was getting the payments team on board. I built a shared dashboard so everyone saw the same error data, and that moved the discussion from opinions to numbers. We shipped the first phase a month early.",
];

const log = (...a: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 23)}]`, ...a);

// ---------- WAV ----------
/** Returns raw PCM16 LE mono bytes from a WAV file, locating the "data" chunk (never assumes a 44-byte header). */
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
    off = body + size + (size % 2); // chunks are word-aligned
  }
  throw new Error(`${file}: no data chunk`);
}

function makeAnswers(dir: string): Array<{ pcm: Buffer; clipMs: number }> {
  return ANSWERS.map((text, i) => {
    const file = path.join(dir, `a${i + 1}.wav`);
    execFileSync("say", ["--file-format=WAVE", `--data-format=LEI16@${SAMPLE_RATE}`, "-o", file, text]);
    const pcm = readWavPcm(file);
    return { pcm, clipMs: Math.round((pcm.length / 2 / SAMPLE_RATE) * 1000) };
  });
}

// ---------- Fixture session + plan ----------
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
    title: "Smoke test · Northwind Payments · Hiring manager",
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

function compose(session: Session, plan: Plan): Promise<ComposedConversation> {
  // prompt.ts is Builder D's; import it dynamically so this script keeps a fallback if it fails at runtime.
  const spec = "../server/prompt.ts";
  return import(spec)
    .then((m: { composeConversation: (s: Session, p: Plan, mode: "web") => ComposedConversation }) => m.composeConversation(session, plan, "web"))
    .catch((e: unknown) => {
      log(`composeConversation unavailable (${e instanceof Error ? e.message : String(e)}); using built-in fallback prompt`);
      const qs = plan.questions
        .map((q, i) => `Q${i + 1} (${q.priority}): ${q.text}\n  Listen for: ${q.intent}\n  Follow-ups: ${q.follow_ups.join(" | ")}`)
        .join("\n");
      return {
        system_prompt: `You are ${plan.interviewer.name}, ${plan.interviewer.title} at Northwind Payments. You are interviewing ${config.candidateName} for the Senior Product Manager, Platform role. This is a hiring manager interview, about ten minutes. This is a spoken conversation.\n\nHow you speak\n- One question at a time. Keep your turns under 30 words.\n- Neutral acknowledgements only. Never praise or coach.\n\nRole brief\n${plan.role_brief}\n\nCandidate background (probe it, do not recite it)\n${plan.candidate_snapshot}\n\nQuestions\n${qs}`,
        welcome_message: `Hi ${config.candidateName}, this is ${plan.interviewer.name} from Northwind Payments. Thanks for making time today. Can you hear me okay?`,
        boosted_keywords: plan.boosted_keywords,
        max_conversation_duration_sec: MAX_DURATION_SEC,
        turn_taking: "patient",
        time_checks: [],
      } satisfies ComposedConversation;
    });
}

function padPrompt(p: string): string {
  if (p.length >= PROMPT_TARGET) return p;
  return fill(`${p}\n\nAdditional role notes\n`, PROMPT_TARGET);
}

// ---------- Main ----------
interface ClipLog { idx: number; clipMs: number; startedAtMs: number }

async function main() {
  console.log("Smoke call: costs about two minutes of Phonic time and creates one conversation.");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "phonic-smoke-"));
  const answers = makeAnswers(tmp);
  log(`answers: ${answers.map((a) => `${a.clipMs} ms`).join(", ")} (WAV header parsed, temp dir ${path.basename(tmp)})`);

  const session = fixtureSession();
  const plan = fixturePlan();
  const composed = await compose(session, plan);
  composed.system_prompt = padPrompt(composed.system_prompt);
  composed.max_conversation_duration_sec = MAX_DURATION_SEC;
  const cfg = buildWebConfig(session, composed);
  log(`config: external_id=${session.id} system_prompt=${composed.system_prompt.length} chars, max_duration=${MAX_DURATION_SEC}s, fields=${Object.keys(cfg).length}`);

  const tokenMintedAt = Date.now();
  const token = await mintSessionToken(TOKEN_TTL_SEC);
  log(`session token minted (ttl ${TOKEN_TTL_SEC}s)`);

  // ---- state ----
  let conversationId: string | null = null;
  let readyAt = 0;
  let closedAt = 0;
  let closeCode: number | null = null;
  let closeReason = "";
  let weClosed = false;
  let assistantEnded = false;
  const errors: Array<{ atMs: number; message: string; param_errors?: unknown }> = [];
  const warnings: string[] = [];
  let systemMessageSentAt = 0;
  const counts: Record<string, number> = {};
  const clipLog: ClipLog[] = [];
  const userSpeech: Array<{ startMs: number; endMs: number | null }> = [];
  const clientTurns: Turn[] = [];
  let curAssistant: Turn | null = null;
  let pendingUserStart: string | null = null;

  let current: Buffer | null = null;
  let pos = 0;
  let nextAnswer = 0;
  let answerTimer: NodeJS.Timeout | null = null;
  let framesSent = 0;
  let pump: NodeJS.Timeout | null = null;
  let stopTimer: NodeJS.Timeout | null = null;
  const silence = Buffer.alloc(FRAME_BYTES);

  const sinceReady = () => (readyAt ? Date.now() - readyAt : 0);
  const ws = new WebSocket(`${PHONIC_WS_URL}?session_token=${encodeURIComponent(token)}`);

  const finished = new Promise<void>((resolve) => {
    ws.on("close", (code, reason) => {
      closedAt = Date.now();
      closeCode = code;
      closeReason = reason.toString();
      if (pump) clearInterval(pump);
      if (answerTimer) clearTimeout(answerTimer);
      if (stopTimer) clearInterval(stopTimer);
      resolve();
    });
  });

  ws.on("error", (e) => log(`ws error: ${e.message.replace(/session_token=[^&\s]+/g, "session_token=<redacted>")}`));

  ws.on("open", () => {
    log("ws open; sending config");
    ws.send(JSON.stringify(cfg));
  });

  function nextFrame(): Buffer {
    if (!current) return silence;
    const frame = Buffer.alloc(FRAME_BYTES);
    const end = Math.min(pos + FRAME_BYTES, current.length);
    current.copy(frame, 0, pos, end);
    pos = end;
    if (pos >= current.length) {
      current = null;
      log(`answer ${nextAnswer} streamed`);
    }
    return frame;
  }

  function startPump() {
    const t0 = Date.now();
    pump = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const due = Math.floor((Date.now() - t0) / FRAME_MS);
      while (framesSent < due) {
        ws.send(JSON.stringify({ type: "audio_chunk", audio: nextFrame().toString("base64") }));
        framesSent++;
      }
    }, 5);
  }

  function scheduleAnswer() {
    if (nextAnswer >= answers.length || current || answerTimer) return;
    answerTimer = setTimeout(() => {
      answerTimer = null;
      if (current || nextAnswer >= answers.length) return;
      const a = answers[nextAnswer++];
      current = a.pcm;
      pos = 0;
      clipLog.push({ idx: nextAnswer, clipMs: a.clipMs, startedAtMs: sinceReady() });
      log(`answer ${nextAnswer} start (${a.clipMs} ms)`);
    }, ANSWER_DELAY_MS);
  }

  function maybeStop() {
    if (ws.readyState !== WebSocket.OPEN || weClosed) return;
    const t = sinceReady();
    const answering = !!current;
    if ((t >= MIN_RUN_MS && !answering) || t >= HARD_STOP_MS) {
      weClosed = true;
      log(`closing with 1000 after ${Math.round(t / 1000)} s`);
      ws.close(1000);
    }
  }

  ws.on("message", (data) => {
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(data.toString());
    } catch {
      return;
    }
    const type = String(m.type);
    counts[type] = (counts[type] ?? 0) + 1;
    const nowIso = new Date().toISOString();
    switch (type) {
      case "ready_to_start_conversation":
        readyAt = Date.now();
        log("ready_to_start_conversation; streaming audio");
        startPump();
        stopTimer = setInterval(maybeStop, 250);
        setTimeout(() => {
          if (ws.readyState !== WebSocket.OPEN) return;
          systemMessageSentAt = Date.now();
          ws.send(JSON.stringify({
            type: "add_system_message",
            system_message: "Time check: about half the interview time is used. Keep to the plan; skip optional questions if you are behind.",
          }));
          log("add_system_message sent");
        }, SYSTEM_MESSAGE_AT_MS);
        break;
      case "conversation_created":
        conversationId = String(m.conversation_id ?? "") || null;
        log(`conversation_created ${conversationId}`);
        break;
      case "assistant_started_speaking":
        if (answerTimer) { clearTimeout(answerTimer); answerTimer = null; }
        curAssistant = { idx: clientTurns.length, role: "assistant", text: "", started_at: nowIso, duration_ms: null, source: "client" };
        clientTurns.push(curAssistant);
        log("assistant_started_speaking");
        break;
      case "audio_chunk":
        if (curAssistant && typeof m.text === "string") curAssistant.text += m.text;
        break;
      case "interrupted_response":
        if (curAssistant && typeof m.text === "string") curAssistant.text = m.text;
        log("interrupted_response");
        break;
      case "assistant_finished_speaking":
        if (curAssistant) curAssistant.duration_ms = Date.now() - Date.parse(curAssistant.started_at);
        log("assistant_finished_speaking");
        scheduleAnswer();
        break;
      case "user_started_speaking":
        pendingUserStart = nowIso;
        userSpeech.push({ startMs: sinceReady(), endMs: null });
        log("user_started_speaking");
        break;
      case "user_finished_speaking": {
        const last = userSpeech[userSpeech.length - 1];
        if (last && last.endMs === null) last.endMs = sinceReady();
        log("user_finished_speaking");
        break;
      }
      case "input_text": {
        const text = typeof m.text === "string" ? m.text.trim() : "";
        if (text) {
          const started = pendingUserStart ?? nowIso;
          clientTurns.push({ idx: clientTurns.length, role: "user", text, started_at: started, duration_ms: Date.now() - Date.parse(started), source: "client" });
          log(`input_text (${text.split(/\s+/).length} words)`);
        }
        pendingUserStart = null;
        break;
      }
      case "assistant_ended_conversation":
        assistantEnded = true;
        log("assistant_ended_conversation; closing with 1000 in 2 s");
        setTimeout(() => { if (ws.readyState === WebSocket.OPEN) { weClosed = true; ws.close(1000); } }, 2000);
        break;
      case "error": {
        const err = m.error as { message?: string } | string | undefined;
        const message = typeof err === "string" ? err : err?.message ?? JSON.stringify(m.error);
        errors.push({ atMs: sinceReady(), message, param_errors: m.param_errors });
        log(`error: ${message}${m.param_errors ? ` param_errors=${JSON.stringify(m.param_errors)}` : ""}`);
        break;
      }
      case "warning":
        warnings.push(JSON.stringify(m.warning));
        log(`warning: ${JSON.stringify(m.warning)}`);
        break;
      default:
        break;
    }
  });

  await finished;
  const socketOpenMs = closedAt - tokenMintedAt;
  log(`ws closed code=${closeCode} reason="${closeReason}" (we closed: ${weClosed}); open ${Math.round(socketOpenMs / 1000)} s since token mint`);
  fs.rmSync(tmp, { recursive: true, force: true });

  // ---- REST polling ----
  const ext = await findConversationIdByExternalId(session.id).catch((e) => {
    log(`external_id lookup failed: ${toPhonicApiError(e).message}`);
    return null;
  });
  let listShape = "unknown";
  try {
    const raw = await phonicClient().conversations.list({ external_id: session.id });
    const r = raw as unknown as Record<string, unknown>;
    listShape = "conversation" in r ? "{conversation}" : "conversations" in r ? `{conversations:[${conversationsFromListResponse(raw).length}]}` : Object.keys(r).join(",");
  } catch (e) {
    listShape = `error ${toPhonicApiError(e).status}`;
  }
  const id = conversationId ?? ext;
  if (!id) {
    console.error(`No conversation id (no conversation_created, external_id lookup found nothing). close=${closeCode} errors=${JSON.stringify(errors.map((e) => e.message))}`);
    process.exit(1);
  }

  let endedAtSeenMs: number | null = null;
  let itemsAtEndedAt: { items: number; userWithText: boolean } | null = null;
  let userTextSeenMs: number | null = null;
  let conv: Awaited<ReturnType<typeof getConversation>> | null = null;
  const pollStart = Date.now();
  while (Date.now() - pollStart < 120_000) {
    try {
      conv = await getConversation(id);
      const turns = conversationToTurns(conv);
      const userWithText = turns.some((t) => t.role === "user" && t.text);
      if (conv.ended_at && endedAtSeenMs === null) {
        endedAtSeenMs = Date.now() - closedAt;
        itemsAtEndedAt = { items: conv.items?.length ?? 0, userWithText };
        log(`ended_at set ${endedAtSeenMs} ms after close; items=${itemsAtEndedAt.items} userWithText=${userWithText}`);
      }
      if (userWithText && userTextSeenMs === null) userTextSeenMs = Date.now() - closedAt;
      if (conv.ended_at && userWithText) break;
    } catch (e) {
      log(`GET conversation failed: ${toPhonicApiError(e).message}`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  // One later read to see whether post_call_transcript fills in.
  await new Promise((r) => setTimeout(r, 15_000));
  try { conv = await getConversation(id); } catch { /* keep the last one */ }

  let analysisEndpoint: string;
  try {
    const a = await phonicClient().conversations.getAnalysis(id);
    analysisEndpoint = `present (interruptions_count=${a.analysis?.interruptions_count}, latencies=${a.analysis?.latencies_ms?.length ?? 0})`;
  } catch (e) {
    analysisEndpoint = `error ${toPhonicApiError(e).status}`;
  }

  // ---- save fixtures ----
  const fixturesDir = path.join(config.dataDir, "fixtures");
  fs.mkdirSync(fixturesDir, { recursive: true });
  const phonicTurns = conv ? conversationToTurns(conv) : [];
  const turnsToSave = phonicTurns.some((t) => t.role === "user") ? phonicTurns : clientTurns.filter((t) => t.text.trim()).map((t, i) => ({ ...t, idx: i }));
  fs.writeFileSync(path.join(fixturesDir, "smoke-transcript.json"), JSON.stringify(turnsToSave, null, 2));
  if (conv) {
    const saved = { ...conv, audio_url: conv.audio_url ? "<presigned url removed>" : null };
    fs.writeFileSync(path.join(fixturesDir, "smoke-conversation.json"), JSON.stringify(saved, null, 2));
  }

  printSummary();

  function printSummary() {
    const rawUserItems = (conv?.items ?? []).filter((it) => it.role === "user");
    const sysErr = systemMessageSentAt
      ? errors.filter((e) => readyAt + e.atMs >= systemMessageSentAt && readyAt + e.atMs <= systemMessageSentAt + 5000)
      : [];
    const summary = {
      conversation_id: id ?? null,
      close: { code: closeCode, reason: closeReason, we_closed: weClosed, assistant_ended: assistantEnded },
      run_seconds_after_ready: readyAt ? Math.round((closedAt - readyAt) / 1000) : null,
      socket_survived_past_token_ttl_60s: socketOpenMs > TOKEN_TTL_SEC * 1000 + 5000,
      socket_open_seconds_since_token_mint: Math.round(socketOpenMs / 1000),
      system_prompt_chars: composed.system_prompt.length,
      add_system_message: systemMessageSentAt
        ? sysErr.length ? `error: ${sysErr.map((e) => e.message).join("; ")}` : "sent, no error within 5 s"
        : "not sent (call ended first)",
      ws_errors: errors.map((e) => e.message),
      ws_warnings: warnings.length,
      event_counts: counts,
      close_to_ended_at_ms: endedAtSeenMs,
      items_populated_when_ended_at_seen: itemsAtEndedAt,
      close_to_user_text_ms: userTextSeenMs,
      ended_by: conv?.ended_by ?? null,
      conversation_duration_ms: conv?.duration_ms ?? null,
      items_total: conv?.items?.length ?? 0,
      post_call_transcript_filled_items: (conv?.items ?? []).filter((it) => !!it.post_call_transcript).length,
      clips_vs_phonic_user_items: clipLog.map((c, i) => ({
        clip: c.idx,
        clip_ms: c.clipMs,
        phonic_raw_user_item_duration_ms: rawUserItems[i]?.duration_ms ?? null,
        client_vad_ms: (() => {
          const s = userSpeech.find((u) => u.startMs >= c.startedAtMs - 200);
          return s && s.endMs !== null ? s.endMs - s.startMs : null;
        })(),
      })),
      raw_user_items: rawUserItems.map((it) => ({ item_idx: it.item_idx, duration_ms: it.duration_ms })),
      merged_turns: phonicTurns.map((t) => ({ idx: t.idx, role: t.role, words: t.text.split(/\s+/).filter(Boolean).length, duration_ms: t.duration_ms })),
      analysis_on_conversation: conv?.analysis ? { interruptions_count: conv.analysis.interruptions_count, latencies: conv.analysis.latencies_ms?.length ?? 0 } : null,
      analysis_endpoint: analysisEndpoint ?? null,
      external_id_lookup: { found: ext, matches_ws_id: !!ext && ext === conversationId, list_shape: listShape },
      saved: {
        transcript: `data/fixtures/smoke-transcript.json (${turnsToSave.length} turns, source ${turnsToSave[0]?.source ?? "none"})`,
        conversation: conv ? "data/fixtures/smoke-conversation.json" : null,
      },
    };
    console.log("\n===== smoke-call measurements =====");
    console.log(JSON.stringify(summary, null, 2));
  }
}

main().catch((e) => {
  if (e instanceof PhonicApiError || e instanceof PhonicError) {
    const err = toPhonicApiError(e);
    console.error(`smoke-call failed: ${err.message}. ${err.userMessage}`);
  } else {
    console.error(`smoke-call failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  process.exit(1);
});
