// npx tsx scripts/smoke-drill.ts [--dry]   (docs/plans/drills.md §7.3, Gate review change 14)
// ONE scripted re-take over the real STS WebSocket. COSTS MONEY: at most 210 s of Phonic time (about $0.245 at $0.07/min).
// Budget rule: this runs ONCE in this build, whatever it prints; a second run needs the owner's OK. No other Phonic
// conversation may be open while it runs (close code 4010).
// --dry builds and checks the drill prompt and config only (no network, no cost).
//
// Follows scripts/smoke-call.ts: macOS `say` WAVs (44.1 kHz LEI16), a session token at ttl 60, 20 ms frames in real time,
// one answer after each assistant_finished_speaking + 1.5 s, then REST polling. Then the compare pass (claude -p) runs on
// the fixture first answer against the Phonic transcript.
// Never prints the API key, the token or the WS URL. Writes nothing under data/sessions; saves
// data/fixtures/smoke-drill-transcript.json (synthetic speech only).
// Exit codes: 1 = broken (no conversation id, or the compare throws); 2 = behaviour finding; 0 otherwise.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { config } from "../server/config.ts";
import { buildWebConfig, conversationToTurns, findConversationIdByExternalId, getConversation, mintSessionToken, toPhonicApiError } from "../server/phonic.ts";
import { PHONIC_WS_URL } from "../server/types.ts";
import type { Feedback, Plan, Session, Turn } from "../server/types.ts";
import { composeDrillConversation, DRILL_TIME_CHECKS } from "../server/prompt.ts";
import { buildDrillPlan, contentOverlap, drillInput, specFor } from "../server/drill.ts";
import { compareDrill } from "../server/drill-compare.ts";
import { computeDelivery } from "../server/feedback.ts";
import { normalizeForMatch } from "../server/planner.ts";

const DRY = process.argv.includes("--dry");
const SAMPLE_RATE = 44100;
const FRAME_BYTES = 882 * 2; // 20 ms
const FRAME_MS = 20;
const TOKEN_TTL_SEC = 60;
const ANSWER_DELAY_MS = 1_500;
const TIME_UP_AT_MS = 150_000;
const HARD_STOP_MS = 210_000;
const PRAISE_RE = /\b(great|excellent|well done|good answer|much better|improved)\b/i;

const ANSWERS = [
  "Yes, ready.",
  "Sure. Last year I led the move from our old invoicing system to the new billing platform across three teams. I decided to split it into three phases, ordered by risk, and I set a rollback rule for each phase. I personally ran a weekly review with the three engineering leads, and I chose to cut the reporting rewrite to protect the date. We finished one month early, and failed invoices dropped by about forty percent in the first quarter.",
  "I chose the order by looking at which team carried the most customer risk. The payments team went last, because a failure there would hit every checkout, so we tested them the longest.",
  "The main thing I learned is to agree the rollback rule before the first phase starts, not after.",
];

const log = (...a: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 23)}]`, ...a);

// ---------- Fixture parent (fictional "Northwind Payments") ----------
function newId(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}-${crypto.randomBytes(2).toString("hex")}`;
}

function fixture() {
  const q = (id: string, text: string, intent: string, fu: string[], alt: string | null) => ({ id, priority: "core" as const, text, intent, jd_requirement: null, follow_ups: fu, alternate: alt });
  const plan: Plan = {
    interviewer: { name: "Dana Reyes", title: "Director of Product, Platform" },
    role_brief: "Northwind Payments runs billing, invoicing and payment APIs used by every product team.",
    candidate_snapshot: "Product manager with about eight years in B2B software.",
    interviewer_context: "",
    questions: [
      q("q1", "Tell me about a platform product you owned end to end. What problem did it solve for its users?", "Ownership: clear ownership, a real user problem, and a measurable outcome.", ["What did you personally decide, as opposed to the team?", "How did you measure whether it worked?"], null),
      q("q2", "Walk me through a migration you led. How did you keep other teams on board?", "Migration leadership: planning, risk management, stakeholder alignment, sequencing.",
        ["What was the biggest risk and how did you reduce it?", "Who pushed back, and how did you handle it?", "How did you decide what to cut?"], "Tell me about a large change you had to roll out across teams."),
      q("q3", "Describe a time you had to say no to a senior stakeholder. What happened?", "Prioritisation: evidence-backed no, relationship kept.", ["What data did you use to make the call?"], null),
    ],
    case_facts: null, boosted_keywords: ["Northwind", "billing API", "invoicing"], basis: "company_role",
  };
  const t0 = Date.parse("2026-11-20T15:00:00.000Z");
  const turn = (idx: number, role: Turn["role"], text: string, sec: number, durSec: number): Turn =>
    ({ idx, role, text, started_at: new Date(t0 + sec * 1000).toISOString(), duration_ms: durSec * 1000, source: "phonic" });
  const turns: Turn[] = [
    turn(0, "assistant", "Hi Alex, this is Dana Reyes from Northwind Payments. Thanks for making time today. Can you hear me okay?", 0, 6),
    turn(1, "user", "Yes, I can hear you fine. Thanks for having me.", 7, 3),
    turn(2, "assistant", "Thanks. To start, tell me about a platform product you owned end to end. What problem did it solve for its users?", 11, 7),
    turn(3, "user", "I owned the internal billing API at my last company. Product teams kept building their own invoicing logic, so I set up one shared API and moved four teams onto it within a year.", 19, 14),
    turn(4, "assistant", "Okay. Walk me through a migration you led. How did you keep other teams on board?", 34, 5),
    turn(5, "user", "So we had this old invoicing system and we moved everything to the new billing platform. We had a lot of meetings with the other teams and we kept everyone updated with a weekly email. It took a while but we got there in the end and the teams were mostly happy with it.", 40, 22),
    turn(6, "assistant", "What was the biggest risk and how did you reduce it?", 63, 3),
    turn(7, "user", "We were worried about losing invoices, so we tested a lot and we had a backup plan. The team handled most of the testing.", 67, 10),
    turn(8, "assistant", "Got it. Describe a time you had to say no to a senior stakeholder. What happened?", 78, 5),
    turn(9, "user", "Our sales lead wanted a custom invoice format for one client, and I said no because it would have delayed the platform work for every other team.", 84, 12),
  ];
  const parent: Session = {
    id: newId(), created_at: new Date(t0).toISOString(), updated_at: new Date(t0).toISOString(),
    input: { company: "Northwind Payments", role: "Senior Product Manager, Platform", round: "hiring_manager", difficulty: "realistic",
      length_min: 20, voice_id: "nolan", share_background_summary: true, check_against_career_history: false },
    title: "Northwind Payments · Senior Product Manager, Platform · Hiring manager interview",
    status: "done", error: null, mode: "web", conversation_id: null, started_at: new Date(t0).toISOString(), ended_at: null,
    plan_summary: null, outcome: "borderline", transcript_source: "phonic", phonic_deleted: false,
  };
  const fb: Feedback = {
    enough_signal: true,
    overall: { read: "x", outcome: "borderline", reason: "x" },
    went_well: [], gaps: [],
    improvements: [{
      question_id: "q2", turn_idx: 5,
      problem: "The migration answer said \"we\" throughout and gave no personal decision and no result.",
      change: "Say what you decided yourself, how you chose it, and the result, with a number.",
      better_outline: ["Situation: legacy invoicing to the new billing platform", "Action: I split the move into phases by risk", "Result: [add your real number]"],
      facts_used: [],
    }],
    accuracy: [], asked_questions: false, next_practice: { drills: [], suggested_setup: "" },
  };
  return { parent, plan, turns, fb };
}

// ---------- WAV (same reader as smoke-call.ts) ----------
function readWavPcm(file: string): Buffer {
  const b = fs.readFileSync(file);
  if (b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WAVE") throw new Error("not RIFF/WAVE");
  let off = 12;
  let fmtOk = false;
  while (off + 8 <= b.length) {
    const id = b.toString("ascii", off, off + 4);
    const size = b.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === "fmt ") {
      if (b.readUInt16LE(body) !== 1 || b.readUInt16LE(body + 2) !== 1 || b.readUInt32LE(body + 4) !== SAMPLE_RATE || b.readUInt16LE(body + 14) !== 16) throw new Error("expected PCM mono 44100 Hz 16-bit");
      fmtOk = true;
    } else if (id === "data") {
      if (!fmtOk) throw new Error("data chunk before fmt chunk");
      const end = Math.min(b.length, body + size);
      return b.subarray(body, end - ((end - body) % 2));
    }
    off = body + size + (size % 2);
  }
  throw new Error("no data chunk");
}

function windows30(text: string): string[] {
  const n = normalizeForMatch(text);
  const out: string[] = [];
  for (let i = 0; i + 30 <= n.length; i += 5) out.push(n.slice(i, i + 30));
  return out;
}

async function main() {
  // ---- Build (offline) ----
  const { parent, plan: parentPlan, turns: parentTurns, fb } = fixture();
  const spec = specFor(parent, parentPlan, parentTurns, fb, { kind: "improvement", index: 0 });
  const plan = buildDrillPlan(parentPlan, spec, parent.input.round);
  const now = new Date().toISOString();
  const session: Session = {
    ...parent, id: newId(), created_at: now, updated_at: now, input: drillInput(parent.input), drill: spec,
    title: `Re-take · ${spec.label} · ${parent.title}`.slice(0, 160), status: "live", mode: "web", started_at: now, outcome: null,
    transcript_source: null,
  };
  const composed = composeDrillConversation(session, plan, "web");
  const cfg = buildWebConfig(session, composed);
  const planText = normalizeForMatch(parentPlan.questions.flatMap((q) => [q.text, q.intent, ...q.follow_ups, q.alternate ?? ""]).join(" \n "));
  const im = fb.improvements[0];
  const leaked = [im.problem, im.change, ...im.better_outline].flatMap(windows30).filter((w) => !planText.includes(w))
    .filter((w) => normalizeForMatch(composed.system_prompt).includes(w)).length;
  const checks = {
    span: spec.source_turn_idxs.join(","), origin: spec.question_origin,
    prompt_chars: composed.system_prompt.length, improvement_windows_in_prompt: leaked,
    has_open_line: composed.system_prompt.includes("Let's take that one again."),
    max_sec: composed.max_conversation_duration_sec, turn_taking: composed.turn_taking, time_checks: composed.time_checks.length,
    config_fields: Object.keys(cfg).length,
  };
  log(`build: ${JSON.stringify(checks)}`);
  if (leaked > 0 || !checks.has_open_line || checks.max_sec !== 300 || checks.span !== "5,7") {
    console.error("build check failed; not calling Phonic");
    process.exit(1);
  }
  if (DRY) { log("dry run: no Phonic call"); return; }

  console.log("Smoke drill: costs at most 210 s of Phonic time (about $0.245) and creates one conversation. Run once.");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "phonic-drill-"));
  const answers = ANSWERS.map((text, i) => {
    const file = path.join(tmp, `a${i + 1}.wav`);
    execFileSync("say", ["--file-format=WAVE", `--data-format=LEI16@${SAMPLE_RATE}`, "-o", file, text]);
    const pcm = readWavPcm(file);
    return { pcm, clipMs: Math.round((pcm.length / 2 / SAMPLE_RATE) * 1000) };
  });
  log(`answers: ${answers.map((a) => `${a.clipMs} ms`).join(", ")}`);

  const token = await mintSessionToken(TOKEN_TTL_SEC);
  log(`session token minted (ttl ${TOKEN_TTL_SEC}s)`);

  let conversationId: string | null = null;
  let readyAt = 0;
  let closedAt = 0;
  let closeCode: number | null = null;
  let assistantEnded = false;
  let assistantEndedAt = 0;
  let timeUpSentAt = 0;
  let weClosed = false;
  const errors: string[] = [];
  const clientTurns: Turn[] = [];
  let curAssistant: Turn | null = null;
  let pendingUserStart: string | null = null;
  let current: Buffer | null = null;
  let pos = 0;
  let nextAnswer = 0;
  let framesSent = 0;
  let answerTimer: NodeJS.Timeout | null = null;
  let pump: NodeJS.Timeout | null = null;
  let tick: NodeJS.Timeout | null = null;
  const silence = Buffer.alloc(FRAME_BYTES);
  const sinceReady = () => (readyAt ? Date.now() - readyAt : 0);

  const ws = new WebSocket(`${PHONIC_WS_URL}?session_token=${encodeURIComponent(token)}`);
  const finished = new Promise<void>((resolve) => {
    ws.on("close", (code) => {
      closedAt = Date.now();
      closeCode = code;
      if (pump) clearInterval(pump);
      if (tick) clearInterval(tick);
      if (answerTimer) clearTimeout(answerTimer);
      resolve();
    });
  });
  ws.on("error", (e) => log(`ws error: ${e.message.replace(/session_token=[^&\s]+/g, "session_token=<redacted>")}`));
  ws.on("open", () => ws.send(JSON.stringify(cfg)));

  const close = (why: string) => {
    if (weClosed || ws.readyState !== WebSocket.OPEN) return;
    weClosed = true;
    log(`closing with 1000 (${why}) after ${Math.round(sinceReady() / 1000)} s`);
    ws.close(1000);
  };
  const nextFrame = (): Buffer => {
    if (!current) return silence;
    const frame = Buffer.alloc(FRAME_BYTES);
    const end = Math.min(pos + FRAME_BYTES, current.length);
    current.copy(frame, 0, pos, end);
    pos = end;
    if (pos >= current.length) current = null;
    return frame;
  };
  const scheduleAnswer = () => {
    if (nextAnswer >= answers.length || current || answerTimer || assistantEnded) return;
    if (/that's all for this one/i.test(curAssistant?.text ?? "")) return;
    answerTimer = setTimeout(() => {
      answerTimer = null;
      if (current || assistantEnded || nextAnswer >= answers.length) return;
      current = answers[nextAnswer++].pcm;
      pos = 0;
      log(`answer ${nextAnswer} start`);
    }, ANSWER_DELAY_MS);
  };

  ws.on("message", (data) => {
    let m: Record<string, unknown>;
    try { m = JSON.parse(data.toString()); } catch { return; }
    const nowIso = new Date().toISOString();
    switch (String(m.type)) {
      case "ready_to_start_conversation": {
        readyAt = Date.now();
        const t0 = Date.now();
        pump = setInterval(() => {
          if (ws.readyState !== WebSocket.OPEN) return;
          const due = Math.floor((Date.now() - t0) / FRAME_MS);
          while (framesSent < due) { ws.send(JSON.stringify({ type: "audio_chunk", audio: nextFrame().toString("base64") })); framesSent++; }
        }, 5);
        tick = setInterval(() => {
          const t = sinceReady();
          if (!timeUpSentAt && !assistantEnded && t >= TIME_UP_AT_MS && ws.readyState === WebSocket.OPEN) {
            timeUpSentAt = Date.now();
            ws.send(JSON.stringify({ type: "add_system_message", system_message: DRILL_TIME_CHECKS[1].message }));
            log("time-up system message sent");
          }
          if (t >= HARD_STOP_MS) close("hard stop");
        }, 250);
        log("ready; streaming audio");
        break;
      }
      case "conversation_created":
        conversationId = String(m.conversation_id ?? "") || null;
        log("conversation_created");
        break;
      case "assistant_started_speaking":
        if (answerTimer) { clearTimeout(answerTimer); answerTimer = null; }
        curAssistant = { idx: clientTurns.length, role: "assistant", text: "", started_at: nowIso, duration_ms: null, source: "client" };
        clientTurns.push(curAssistant);
        break;
      case "audio_chunk":
        if (curAssistant && typeof m.text === "string") curAssistant.text += m.text;
        break;
      case "assistant_finished_speaking":
        if (curAssistant) curAssistant.duration_ms = Date.now() - Date.parse(curAssistant.started_at);
        scheduleAnswer();
        break;
      case "user_started_speaking":
        pendingUserStart = nowIso;
        break;
      case "input_text": {
        const text = typeof m.text === "string" ? m.text.trim() : "";
        if (text) {
          const started = pendingUserStart ?? nowIso;
          clientTurns.push({ idx: clientTurns.length, role: "user", text, started_at: started, duration_ms: Date.now() - Date.parse(started), source: "client" });
        }
        pendingUserStart = null;
        break;
      }
      case "assistant_ended_conversation":
        assistantEnded = true;
        assistantEndedAt = Date.now();
        log("assistant_ended_conversation; closing in 2 s");
        setTimeout(() => close("assistant ended"), 2000);
        break;
      case "error": {
        const err = m.error as { message?: string } | string | undefined;
        errors.push(typeof err === "string" ? err : err?.message ?? "error");
        log(`error: ${errors[errors.length - 1]}`);
        break;
      }
      default:
        break;
    }
  });

  await finished;
  fs.rmSync(tmp, { recursive: true, force: true });
  log(`ws closed code=${closeCode}`);

  const id = conversationId ?? (await findConversationIdByExternalId(session.id).catch(() => null));
  if (!id) {
    console.error(`No conversation id. close=${closeCode} errors=${errors.length}`);
    process.exit(1);
  }
  let conv: Awaited<ReturnType<typeof getConversation>> | null = null;
  const pollStart = Date.now();
  while (Date.now() - pollStart < 120_000) {
    try {
      conv = await getConversation(id);
      if (conv.ended_at && conversationToTurns(conv).some((t) => t.role === "user" && t.text)) break;
    } catch (e) {
      log(`GET conversation failed: ${toPhonicApiError(e).status}`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  const phonicTurns = conv ? conversationToTurns(conv) : [];
  const turns = phonicTurns.some((t) => t.role === "user") ? phonicTurns : clientTurns.filter((t) => t.text.trim()).map((t, i) => ({ ...t, idx: i }));
  const fixturesDir = path.join(config.dataDir, "fixtures");
  fs.mkdirSync(fixturesDir, { recursive: true });
  fs.writeFileSync(path.join(fixturesDir, "smoke-drill-transcript.json"), JSON.stringify(turns, null, 2));

  // ---- Measurements ----
  const firstUser = turns.findIndex((t) => t.role === "user");
  const firstQ = turns.find((t, i) => i > firstUser && t.role === "assistant") ?? null;
  const askedText = (firstQ?.text ?? "").replace(/let'?s take that one again\.?/i, "").trim();
  const overlap = firstQ ? Math.round(contentOverlap(firstQ.text, spec.question_text) * 100) / 100 : 0;
  const reworded = !!firstQ && normalizeForMatch(askedText) !== normalizeForMatch(spec.question_text) && overlap >= 0.3;
  const firstQPos = firstQ ? turns.indexOf(firstQ) : turns.length;
  const followups = turns.filter((t, i) => i > firstQPos && t.role === "assistant" && t.text.includes("?")).length;
  const praise = turns.filter((t) => t.role === "assistant" && PRAISE_RE.test(t.text)).length;
  const summary = {
    conversation_id_present: true,
    close_code: closeCode,
    ended_by_assistant: assistantEnded,
    ended_after_time_up_sec: timeUpSentAt && assistantEnded && assistantEndedAt > timeUpSentAt ? Math.round((assistantEndedAt - timeUpSentAt) / 1000) : null,
    time_up_sent: !!timeUpSentAt,
    seconds_after_ready: readyAt ? Math.round((closedAt - readyAt) / 1000) : null,
    first_question_says_take_again: !!firstQ && /take that one again/i.test(firstQ.text),
    reworded, question_overlap: overlap,
    followups_asked: followups,
    praise_hits: praise,
    prompt_chars: composed.system_prompt.length,
    phonic_duration_ms: conv?.duration_ms ?? null,
    ended_by: conv?.ended_by ?? null,
    turns: turns.length, transcript_source: turns[0]?.source ?? null,
    ws_errors: errors.length,
  };
  console.log("\n===== smoke-drill measurements =====");
  console.log(JSON.stringify(summary, null, 2));

  // ---- Compare (claude -p) ----
  try {
    const delivery = computeDelivery(turns, plan, { candidate_interruptions: null, interruptions_both_directions: null, call_minutes: null });
    const { result, stats } = await compareDrill(session, spec, parentTurns, turns, delivery);
    console.log("\n===== compare =====");
    console.log(JSON.stringify({
      verdict: result.verdict, target_met: result.target_met, order: result.order, question_drift: result.question_drift,
      deltas: result.deltas.map((d) => ({ aspect: d.aspect, direction: d.direction, before_quote: !!d.before, after_quote: !!d.after })),
      still_missing: result.still_missing.length, removed: result.removed_count, checked: stats.checked, llm_calls: stats.llm_calls, ms: stats.ms,
      before: { words: result.before.words, seconds: result.before.seconds }, after: { words: result.after.words, seconds: result.after.seconds },
    }, null, 2));
  } catch (e) {
    console.error(`compare failed: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`);
    process.exit(1);
  }

  const findings: string[] = [];
  if (followups > 2) findings.push("followups_asked > 2");
  if (praise > 0) findings.push("praise_hits > 0");
  if (overlap < 0.3) findings.push("question drift (overlap < 0.3)");
  if (!assistantEnded) findings.push("no natural end, even after the time-up message");
  if (findings.length) {
    console.log(`\nBEHAVIOUR FINDINGS: ${findings.join("; ")}. Report and stop; do not re-run without approval.`);
    process.exit(2);
  }
  console.log("\nsmoke-drill: ok");
}

main().catch((e) => {
  const err = toPhonicApiError(e);
  console.error(`smoke-drill failed: ${e instanceof Error && !err.status ? e.message.slice(0, 200) : err.message}`);
  process.exit(1);
});
