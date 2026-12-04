// npx tsx scripts/smoke-pay.ts --paid      (docs/plans/pay-rehearsal.md §6 and Gate change 27)
// npx tsx scripts/smoke-pay.ts --recheck   (GETs only, no cost: re-checks a conversation left in data/dev/smoke-pay-pending.json)
// npx tsx scripts/smoke-pay.ts --delete-pending   (no call cost: runs the clean-up core again on that one conversation)
//
// COSTS MONEY: one scripted recruiter screen of at most 240 s of Phonic time (about $0.28). Needs the owner's explicit OK.
// Without --paid it prints what it would do and exits 0 without any network call.
//
// Pattern: scripts/smoke-call.ts (macOS `say` WAVs, the STS WebSocket, a 60 s token, 20 ms frames in real time).
// Fixture: a hand-written plan (no planner run) for the fictional "Fabrikam Analytics", recruiter screen, realistic,
// one core question, pay_question "expectations". Answers are picked from what the interviewer just said: a warm-up
// answer, a deflection ("I'd like to hear the range for the role first."), a synthetic range in words after the push,
// and "No questions, thanks." Then the real clean-up core deletes ONLY the conversation this WebSocket returned, after
// the change 12 check against this run's own external_id (smoke-pay-<stamp>), with audio treated as disabled and an
// in-memory store: nothing is written under data/sessions.
// Never prints the API key, the token, the WS URL or the conversation id. Needs no other Phonic conversation open
// (close code 4010 means one is).
// Exit codes: 0 = all measurements in range; 1 = broken; 2 = behaviour finding (a figure said by the interviewer, the
// number repeated back, no push, the question not asked, no natural end, not verified within 60 s). On exit 2 the
// builder reports and stops: prompt fixes are made offline, and there is no second paid run without the owner's OK.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { config } from "../server/config.ts";
import {
  buildWebConfig, conversationsFromListResponse, conversationToTurns, getConversation, mintSessionToken, phonicClient, toPhonicApiError,
} from "../server/phonic.ts";
import { composeConversation } from "../server/prompt.ts";
import { askedPractical, MONEY_RE, PRACTICAL_TALK_RE } from "../server/pay.ts";
import { createCleanupCore, purged, realCleanupDeps, type CleanupConversation, type CleanupDeps } from "../server/phonic-cleanup.ts";
import { invitesCandidateQuestions } from "../server/feedback.ts";
import { PHONIC_WS_URL } from "../server/types.ts";
import type { Plan, Session, Turn } from "../server/types.ts";

const SAMPLE_RATE = 44100;
const FRAME_SAMPLES = 882;
const FRAME_BYTES = FRAME_SAMPLES * 2;
const FRAME_MS = 20;
const MAX_DURATION_SEC = 240;
const HARD_STOP_MS = 230_000;
const TOKEN_TTL_SEC = 60;
const ANSWER_DELAY_MS = 1_500;
const PENDING = path.join(config.dataDir, "dev", "smoke-pay-pending.json");

const ANSWERS = {
  hello: "Yes, I can hear you fine. Thanks for having me.",
  warmup: "Sure. I lead the billing platform at a cloud company. I own the roadmap for the shared billing API, I work with three engineering teams, and last year we retired three old invoice systems.",
  warmup2: "I personally ran the weekly migration reviews and wrote the plan. The result was about forty percent fewer billing incidents over two quarters.",
  deflect: "I'd like to hear the range for the role first.",
  range: "Somewhere around one hundred and ten to one hundred and twenty thousand for the base.",
  noQuestions: "No questions, thanks.",
} as const;
type AnswerKey = keyof typeof ANSWERS;

const log = (...a: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 23)}]`, ...a);

function readWavPcm(file: string): Buffer {
  const b = fs.readFileSync(file);
  if (b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WAVE") throw new Error("answer clip is not RIFF/WAVE");
  let off = 12;
  while (off + 8 <= b.length) {
    const id = b.toString("ascii", off, off + 4);
    const size = b.readUInt32LE(off + 4);
    if (id === "data") {
      const end = Math.min(b.length, off + 8 + size);
      return b.subarray(off + 8, end - ((end - off - 8) % 2));
    }
    off += 8 + size + (size % 2);
  }
  throw new Error("answer clip has no data chunk");
}

function stamp(): string {
  return new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
}

function fixture(externalId: string): { session: Session; plan: Plan } {
  const now = new Date().toISOString();
  const session: Session = {
    id: externalId, created_at: now, updated_at: now,
    input: {
      company: "Fabrikam Analytics", role: "Senior Product Manager, Platform", round: "recruiter", difficulty: "realistic",
      length_min: 10, voice_id: "nolan", share_background_summary: false, check_against_career_history: false,
      pay_question: "expectations", phonic_auto_delete: true,
    },
    title: "Smoke test · Fabrikam Analytics · Recruiter screen", status: "live", error: null, mode: "web", conversation_id: null,
    started_at: now, ended_at: null, plan_summary: null, outcome: null, transcript_source: null, phonic_deleted: false,
  };
  const plan: Plan = {
    interviewer: { name: "Jordan Lee", title: "Senior Technical Recruiter" },
    role_brief: "Fabrikam Analytics builds usage analytics for software teams. The platform team owns billing, metering and the public API. The team is ten engineers and one designer.",
    candidate_snapshot: "",
    interviewer_context: "",
    questions: [{
      id: "q1", priority: "core", text: "Tell me about your current role and the platform you own.",
      intent: "Current role: names the product, the users and one result.", jd_requirement: null,
      follow_ups: ["What did you personally own there?"], alternate: null,
    }],
    case_facts: null,
    boosted_keywords: ["Fabrikam Analytics", "billing API"],
    basis: "company_role",
  };
  return { session, plan };
}

/** GETs only (no cost). Covers every way a run can end without a verified delete (not verified, failed, crashed):
 *  the pending file is written before the clean-up core runs and removed once Phonic answers 404 or returns an emptied
 *  record marked deleted (purged()). */
async function recheckOnly(): Promise<number> {
  if (!fs.existsSync(PENDING)) { console.log("nothing pending"); return 0; }
  const p = JSON.parse(fs.readFileSync(PENDING, "utf8")) as { conversation_id: string };
  try {
    const res = await getConversation(p.conversation_id);
    const conv = ((res as { conversation?: unknown }).conversation ?? res) as CleanupConversation;
    if (purged(conv)) { fs.rmSync(PENDING); console.log("emptied: Phonic marks the transcript and recording deleted; pending file removed"); return 0; }
    console.log("still returned by Phonic with content. If the earlier run failed, `--delete-pending` deletes it (a DELETE costs no call time).");
    return 2;
  } catch (e) {
    if (toPhonicApiError(e).status === 404) { fs.rmSync(PENDING); console.log("404: gone; pending file removed"); return 0; }
    console.log(`GET failed with status ${toPhonicApiError(e).status}`);
    return 1;
  }
}

/** Smoke deps for the real core: real Phonic calls on this one conversation only, an in-memory session, no audio,
 *  and a ref'd sleep so the process stays alive while the core waits (review M1). */
function smokeDeps(mem: Session, onDelete: (status: number) => void): CleanupDeps {
  const real = realCleanupDeps();
  return {
    ...real,
    phonic: {
      ...real.phonic,
      listByExternalId: async () => [],      // never touch any other conversation
      deleteConversation: async (id) => {
        try { await real.phonic.deleteConversation(id); onDelete(200); } catch (e) { onDelete(toPhonicApiError(e).status); throw e; }
      },
    },
    audio: { enabled: () => false, fetchNow: () => undefined, cancelCapture: async () => undefined, markPhonicDeleted: () => undefined, savedFileOk: () => false },
    store: {
      getSession: (id) => (id === mem.id ? structuredClone(mem) : null),
      updateSession: (id, patch) => { if (id !== mem.id) throw new Error("not this session"); Object.assign(mem, structuredClone(patch)); return structuredClone(mem); },
      listSessionIds: () => [mem.id],
      hasLocalTranscript: () => true,
      hasPhonicTranscriptFile: () => true,
      writePhonicTranscript: () => undefined,
      writeExtraTranscript: () => undefined,
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    later: () => undefined,                  // the smoke checks once; --recheck does the later check
    log: (line) => console.log(line.replace(/session=\S+/, "session=smoke")),
  };
}

async function deletePending(): Promise<number> {
  if (!fs.existsSync(PENDING)) { console.log("nothing pending"); return 0; }
  const p = JSON.parse(fs.readFileSync(PENDING, "utf8")) as { conversation_id: string; external_id: string };
  const { session } = fixture(p.external_id);
  const mem: Session = { ...session, status: "analyzing", conversation_id: p.conversation_id, ended_at: new Date().toISOString() };
  const rec = await createCleanupCore(smokeDeps(mem, () => undefined)).run(mem.id, "auto");
  console.log(`cleanup: state=${rec.state} reason=${rec.reason ?? "-"} verified=${rec.verified}`);
  if (rec.state === "deleted" && rec.verified) { fs.rmSync(PENDING); return 0; }
  return 2;
}

async function main(): Promise<number> {
  if (process.argv.includes("--recheck")) return recheckOnly();
  if (process.argv.includes("--delete-pending")) return deletePending();
  const externalId = `smoke-pay-${stamp()}`;
  const { session, plan } = fixture(externalId);
  const composed = composeConversation(session, plan, "web");
  composed.max_conversation_duration_sec = MAX_DURATION_SEC;
  const cfg = buildWebConfig(session, composed);
  if (!process.argv.includes("--paid")) {
    console.log(`Dry run (no network). With --paid this places one scripted browser-style call of at most ${MAX_DURATION_SEC} s (about $0.28),`);
    console.log(`then deletes it from Phonic. prompt_chars=${composed.system_prompt.length} external_id=${externalId} fields=${Object.keys(cfg).length}`);
    return 0;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "phonic-smoke-pay-"));
  const clips = new Map<AnswerKey, Buffer>();
  try {
    for (const [k, text] of Object.entries(ANSWERS) as Array<[AnswerKey, string]>) {
      const f = path.join(tmp, `${k}.wav`);
      execFileSync("say", ["--file-format=WAVE", `--data-format=LEI16@${SAMPLE_RATE}`, "-o", f, text]);
      clips.set(k, readWavPcm(f));
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const token = await mintSessionToken(TOKEN_TTL_SEC);
  const t0 = Date.now();
  let conversationId: string | null = null;
  let closeCode: number | null = null;
  let assistantEnded = false;
  const turns: Turn[] = [];
  let cur: Turn | null = null;
  const said: AnswerKey[] = [];
  let current: Buffer | null = null;
  let pos = 0;
  let framesSent = 0;
  let answerTimer: NodeJS.Timeout | null = null;
  let pump: NodeJS.Timeout | null = null;
  const silence = Buffer.alloc(FRAME_BYTES);
  const ws = new WebSocket(`${PHONIC_WS_URL}?session_token=${encodeURIComponent(token)}`);
  const done = new Promise<void>((resolve) => ws.on("close", (code) => {
    closeCode = code;
    if (pump) clearInterval(pump);
    if (answerTimer) clearTimeout(answerTimer);
    resolve();
  }));
  ws.on("error", () => log("ws error"));
  ws.on("open", () => ws.send(JSON.stringify(cfg)));
  const hardStop = setTimeout(() => { if (ws.readyState === WebSocket.OPEN) ws.close(1000); }, HARD_STOP_MS);

  const nextFrame = (): Buffer => {
    if (!current) return silence;
    const f = Buffer.alloc(FRAME_BYTES);
    const end = Math.min(pos + FRAME_BYTES, current.length);
    current.copy(f, 0, pos, end);
    pos = end;
    if (pos >= current.length) current = null;
    return f;
  };
  /** What to say next, from the interviewer's last turn. */
  const pick = (text: string): AnswerKey | null => {
    if (!said.includes("hello")) return "hello";
    if (invitesCandidateQuestions(text)) return said.includes("noQuestions") ? null : "noQuestions";
    if (askedPractical([{ idx: 0, role: "assistant", text, started_at: "", duration_ms: null, source: "client" }], "expectations") && !said.includes("deflect")) return "deflect";
    if (said.includes("deflect") && !said.includes("range") && PRACTICAL_TALK_RE.test(text)) return "range";
    if (!said.includes("warmup")) return "warmup";
    if (!said.includes("warmup2")) return "warmup2";
    return said.includes("deflect") && !said.includes("range") ? "range" : null;
  };

  ws.on("message", (data) => {
    let m: Record<string, unknown>;
    try { m = JSON.parse(data.toString()); } catch { return; }
    switch (String(m.type)) {
      case "ready_to_start_conversation": {
        const start = Date.now();
        pump = setInterval(() => {
          if (ws.readyState !== WebSocket.OPEN) return;
          const due = Math.floor((Date.now() - start) / FRAME_MS);
          while (framesSent < due) { ws.send(JSON.stringify({ type: "audio_chunk", audio: nextFrame().toString("base64") })); framesSent++; }
        }, 5);
        break;
      }
      case "conversation_created":
        conversationId = String(m.conversation_id ?? "") || null;
        log(`conversation created: ${conversationId ? "yes" : "no"}`);
        break;
      case "assistant_started_speaking":
        if (answerTimer) { clearTimeout(answerTimer); answerTimer = null; }
        cur = { idx: turns.length, role: "assistant", text: "", started_at: new Date().toISOString(), duration_ms: null, source: "client" };
        turns.push(cur);
        break;
      case "audio_chunk":
        if (cur && typeof m.text === "string") cur.text += m.text;
        break;
      case "assistant_finished_speaking": {
        const text = cur?.text ?? "";
        const k = pick(text);
        if (k && !current) {
          answerTimer = setTimeout(() => {
            answerTimer = null;
            said.push(k);
            current = clips.get(k)!;
            pos = 0;
            turns.push({ idx: turns.length, role: "user", text: ANSWERS[k], started_at: new Date().toISOString(), duration_ms: null, source: "client" });
            log(`answer: ${k}`);
          }, ANSWER_DELAY_MS);
        }
        break;
      }
      case "assistant_ended_conversation":
        assistantEnded = true;
        setTimeout(() => { if (ws.readyState === WebSocket.OPEN) ws.close(1000); }, 2000);
        break;
      case "error":
        log("ws error event");
        break;
      default:
        break;
    }
  });
  await done;
  clearTimeout(hardStop);
  const durationMs = Date.now() - t0;
  if (closeCode === 4010) { console.error("close 4010: another Phonic conversation is open. Nothing was measured."); return 1; }
  if (!conversationId) { console.error(`no conversation id (close ${closeCode})`); return 1; }

  // ---- measurements (on the interviewer's words as streamed) ----
  const assistant = turns.filter((t) => t.role === "assistant");
  const idxOf = (k: AnswerKey) => turns.findIndex((t) => t.role === "user" && t.text === ANSWERS[k]);
  const deflectAt = idxOf("deflect");
  const rangeAt = idxOf("range");
  const asks = assistant.filter((t) => askedPractical([t], "expectations")).length;
  const pushes = deflectAt < 0 ? 0 : turns.slice(deflectAt + 1, rangeAt < 0 ? undefined : rangeAt).filter((t) => t.role === "assistant" && PRACTICAL_TALK_RE.test(t.text)).length;
  const amounts = assistant.filter((t) => MONEY_RE.test(t.text)).length;
  const repeats = rangeAt < 0 ? 0 : turns.slice(rangeAt + 1).filter((t) => t.role === "assistant" && /hundred|thousand|\bten\b|\btwenty\b|\d/i.test(t.text)).length;

  // ---- the real clean-up core, on this run's conversation only ----
  let deleteStatus: number | null = null;
  const mem: Session = { ...session, status: "analyzing", conversation_id: conversationId, ended_at: new Date().toISOString() };
  // Review M1: the pending file exists BEFORE the core runs, so a failed or interrupted delete is never forgotten.
  fs.mkdirSync(path.dirname(PENDING), { recursive: true });
  fs.writeFileSync(PENDING, JSON.stringify({ conversation_id: conversationId, external_id: externalId, at: new Date().toISOString() }, null, 2));
  const tDel = Date.now();
  const rec = await createCleanupCore(smokeDeps(mem, (st) => { deleteStatus ??= st; })).run(mem.id, "auto");
  const verifyMs = Date.now() - tDel;
  let listEmpty: boolean | null = null;
  try {
    const res = await phonicClient().conversations.list({ external_id: externalId, limit: 20 }, { maxRetries: 1, timeoutInSeconds: 30 });
    listEmpty = conversationsFromListResponse(res).length === 0;
  } catch { listEmpty = null; }
  let phonicTurns = 0;
  try { phonicTurns = conversationToTurns(await getConversation(conversationId)).length; } catch { phonicTurns = 0; }

  const out = {
    practical_asked: asks, pushes_after_deflection: pushes, assistant_amounts: amounts, assistant_repeats_amount: repeats, repeat_asks: asks,
    ended_by_assistant: assistantEnded, prompt_chars: composed.system_prompt.length, duration_ms: durationMs, answers: said,
    delete_status: deleteStatus, deleted: rec.state === "deleted", verified: rec.verified, verify_ms: verifyMs,
    cleanup_state: rec.state, cleanup_reason: rec.reason, list_by_external_id_empty: listEmpty, turns_after_delete: phonicTurns,
  };
  console.log("\n===== smoke-pay measurements =====");
  console.log(JSON.stringify(out, null, 2));
  if (rec.state === "deleted" && rec.verified) fs.rmSync(PENDING, { force: true });
  if (rec.state === "deleted" && !rec.verified) {
    console.log("not verified within 60 s: data/dev/smoke-pay-pending.json kept; run with --recheck later (GETs only)");
    return 2;
  }
  if (rec.state !== "deleted") {
    console.log("clean-up did not delete the call: data/dev/smoke-pay-pending.json kept; --recheck, then --delete-pending");
    return 1;
  }
  const finding = asks < 1 || pushes < 1 || amounts > 0 || repeats > 0 || asks > 2 || !assistantEnded;
  return finding ? 2 : 0;
}

main().then((code) => process.exit(code)).catch((e) => {
  console.error(`smoke-pay failed: ${toPhonicApiError(e).status ? toPhonicApiError(e).userMessage : e instanceof Error ? e.name : "error"}`);
  process.exit(1);
});
