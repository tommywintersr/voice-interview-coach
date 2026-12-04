// The phone line: "I call the interviewer" (docs/plans/phone-in.md §3–4).
// PATCH-to-arm on the single agent that holds the Phonic number. The server owns every timer, so closing
// the tab never leaves the line armed. State lives in session.call_in plus the in-memory PhoneLine below.
// Logging rule: ids, states, durations, status codes only. Never prompts, phone numbers or transcript text.
import crypto from "node:crypto";
import type { Phonic } from "phonic";
import { config } from "./config.ts";
import { startFinish } from "./flows.ts";
import * as phonic from "./phonic.ts";
import { composeConversation } from "./prompt.ts";
import { getSession, HttpError, listSessions, readJsonArtifact, updateSession } from "./store.ts";
import { AGENT_NAME } from "./types.ts";
import type { CallInInfo, InboundStatus, PhoneLine, Plan, Session } from "./types.ts";

export const CALL_IN_WINDOW_MIN = 10;
const EXTEND_MIN = 5;
const MAX_WINDOW_MIN = 20;
/** Flip only if a real call shows that a mid-call PATCH breaks the live call (plan §8 step 7). */
export const DISARM_ON_MATCH = true;
const WATCH_ARMED_MS = 3_000;
const WATCH_LATE_MS = 10_000;
const END_POLL_MS = 5_000;
export const DROPPED_CALL_SEC = 45;
const LOOKBACK_MS = 60_000;
const BOOT_RETRY_MS = 30_000;
const DISARM_RETRY_DELAYS_MS = [2_000, 5_000, 10_000];

export const MSG_DIAL_AGAIN = "That call got the 'no session' line. Hang up and dial again.";
export const MSG_DROPPED = "The call ended almost at once.";
const MSG_NO_NUMBER = "No phone number is attached to the agent. Add one in the Phonic dashboard.";

const log = (m: string) => console.log(`[phoneline] ${m}`);

// ---------- pure helpers (tested offline by scripts/check-phone.ts) ----------
export function sha256(s: string): string {
  return crypto.createHash("sha256").update(s, "utf8").digest("hex");
}

export const NEUTRAL_SHA = sha256(phonic.NEUTRAL_PROMPT.trim());

export function formatNumber(e164: string | null): string | null {
  if (!e164) return null;
  const m = e164.match(/^\+1(\d{3})(\d{3})(\d{4})$/);
  return m ? `+1 (${m[1]}) ${m[2]}-${m[3]}` : e164;
}

const INBOUND_ORIGINS = new Set(["inbound", "telephony-inbound"]);

function startedMs(c: Phonic.Conversation): number {
  const t = Date.parse(c.started_at ?? "");
  return Number.isFinite(t) ? t : 0;
}

/**
 * Finds this session's call among listed conversations: inbound origin, our agent, not a previous attempt,
 * and the stored prompt hashes to the armed one. Newest match wins. `neutralHit` reports an inbound call
 * since `armedAtMs` that got the neutral prompt (the PATCH had not taken effect yet).
 */
export function matchInbound(
  convs: Phonic.Conversation[],
  opts: { promptSha: string; attempts: string[]; armedAtMs: number },
): { match: Phonic.Conversation | null; neutralHit: boolean } {
  let match: Phonic.Conversation | null = null;
  let neutralHit = false;
  for (const c of convs) {
    if (!c || typeof c.id !== "string") continue;
    if (!INBOUND_ORIGINS.has(String(c.origin))) continue;
    if (c.agent?.name !== AGENT_NAME) continue;
    if (opts.attempts.includes(c.id)) continue;
    const h = sha256((c.system_prompt ?? "").trim());
    if (h === opts.promptSha) {
      if (!match || startedMs(c) > startedMs(match)) match = c;
    } else if (h === NEUTRAL_SHA && startedMs(c) >= opts.armedAtMs) {
      neutralHit = true;
    }
  }
  return { match, neutralHit };
}

/** "dropped" when the call lasted under 45 s, "finished" otherwise, null while still running. */
export function classifyEnded(
  c: Pick<Phonic.Conversation, "started_at" | "ended_at">,
  nowMs: number,
  maxDurationSec: number,
): "dropped" | "finished" | null {
  const start = Date.parse(c.started_at ?? "");
  const end = Date.parse(c.ended_at ?? "");
  if (Number.isFinite(end)) {
    if (Number.isFinite(start) && end - start < DROPPED_CALL_SEC * 1000) return "dropped";
    return "finished";
  }
  if (Number.isFinite(start) && nowMs > start + (maxDurationSec + 120) * 1000) return "finished";
  return null;
}

function last10(s: string): string {
  return s.replace(/\D/g, "").slice(-10);
}

export function callerInfo(from: string | null | undefined, mine: string | null): Pick<CallInInfo, "caller_hint" | "caller_match"> {
  const digits = (from ?? "").replace(/\D/g, "");
  const hint = digits.length >= 2 ? `••${digits.slice(-2)}` : null;
  if (!digits || !mine) return { caller_hint: hint, caller_match: "unknown" };
  return { caller_hint: hint, caller_match: last10(digits) === last10(mine) ? "match" : "mismatch" };
}

// ---------- line state ----------
const line: PhoneLine = { state: "unknown", number_e164: null, number_display: null, armed_session_id: null };
let lineMessage: string | null = null;

export function getLine(): PhoneLine {
  return { ...line };
}

function setNumber(agent: Phonic.Agent): void {
  const n = agent.phone_numbers?.[0] ?? null;
  line.number_e164 = n;
  line.number_display = formatNumber(n);
}

// One chain for arm / extend / disarm so they never interleave.
let lineChain: Promise<unknown> = Promise.resolve();
function serialLine<T>(fn: () => Promise<T>): Promise<T> {
  const run = lineChain.then(fn, fn);
  lineChain = run.catch(() => undefined);
  return run;
}

function errText(e: unknown): string {
  if (e instanceof phonic.PhonicApiError) return e.userMessage;
  if (e instanceof Error && e.message) return e.message;
  return "Unexpected error.";
}

/** GET; PATCH neutral only if the agent is not already neutral; verify. Throws on failure. */
async function ensureNeutralOnce(): Promise<void> {
  const agent = await phonic.getAgent();
  setNumber(agent);
  if (!agent.phone_numbers?.length) throw new phonic.LineSafetyError("no_number", MSG_NO_NUMBER);
  if (phonic.isNeutral(agent) && !phonic.diffSent(phonic.NEUTRAL_PATCH, agent).length) return;
  const r = await phonic.patchAndVerify(phonic.NEUTRAL_PATCH, { before: agent });
  setNumber(r.after);
  log(`neutral PATCH ${r.patch_ms}ms, verified in ${r.verify_ms}ms (${r.verify_gets} GET)`);
}

/** The disarm sequence with retries. Sets line.state; returns true when the agent is verified neutral. */
async function disarmSequence(maxMs?: number): Promise<boolean> {
  const deadline = maxMs ? Date.now() + maxMs : Infinity;
  for (let i = 0; ; i++) {
    try {
      await ensureNeutralOnce();
      line.state = "idle";
      line.armed_session_id = null;
      lineMessage = null;
      return true;
    } catch (e) {
      if (e instanceof phonic.LineSafetyError && (e.kind === "no_number" || e.kind === "number_changed")) {
        line.state = "no_number";
        line.armed_session_id = null;
        lineMessage = e.message;
        log(`disarm stopped: ${e.kind}`);
        return false;
      }
      const wait = DISARM_RETRY_DELAYS_MS[i];
      if (wait === undefined || Date.now() + wait > deadline) {
        line.state = "unknown";
        lineMessage = "The line may still be open.";
        log(`disarm failed after ${i + 1} tries`);
        return false;
      }
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

// ---------- timers ----------
let expiryTimer: NodeJS.Timeout | null = null;
const watched = new Set<string>();
let watchTimer: NodeJS.Timeout | null = null;
let watchBusy = false;
const endPolls = new Map<string, NodeJS.Timeout>();

function clearExpiry(): void {
  if (expiryTimer) clearTimeout(expiryTimer);
  expiryTimer = null;
}

function scheduleExpiry(sessionId: string, expiresAt: string): void {
  clearExpiry();
  const ms = Math.max(0, Date.parse(expiresAt) - Date.now());
  expiryTimer = setTimeout(() => {
    expiryTimer = null;
    void serialLine(async () => {
      if (line.armed_session_id !== sessionId) return;
      log(`window ended for ${sessionId}`);
      await disarmFor(sessionId, "expired");
    });
  }, ms);
}

function maxDuration(s: Session): number {
  return s.input.length_min * 60 + 300;
}

function watchUntilFrom(baseIso: string, s: Session): string {
  return new Date(Date.parse(baseIso) + (maxDuration(s) + 120) * 1000).toISOString();
}

function anyArmedWatched(): boolean {
  return !!line.armed_session_id && watched.has(line.armed_session_id);
}

function scheduleWatch(): void {
  if (watchTimer || !watched.size) return;
  watchTimer = setTimeout(() => {
    watchTimer = null;
    void watchTick().finally(scheduleWatch);
  }, anyArmedWatched() ? WATCH_ARMED_MS : WATCH_LATE_MS);
}

function watch(sessionId: string): void {
  watched.add(sessionId);
  scheduleWatch();
}

async function watchTick(): Promise<void> {
  if (watchBusy) return;
  watchBusy = true;
  try {
    const now = Date.now();
    const live: Array<{ s: Session; ci: CallInInfo }> = [];
    for (const id of [...watched]) {
      const s = getSession(id);
      const ci = s?.call_in;
      if (!s || !ci || s.conversation_id || Date.parse(ci.watch_until) < now || ci.state === "error") {
        watched.delete(id);
        continue;
      }
      live.push({ s, ci });
    }
    if (!live.length) return;
    const since = Math.min(...live.map((x) => Date.parse(x.ci.armed_at))) - LOOKBACK_MS;
    let convs: Phonic.Conversation[];
    try {
      convs = await phonic.listConversationsSince(new Date(since).toISOString(), 20);
    } catch (e) {
      log(`list failed: ${e instanceof phonic.PhonicApiError ? e.status : "error"}`);
      return;
    }
    for (const { s, ci } of live) {
      const { match, neutralHit } = matchInbound(convs, {
        promptSha: ci.prompt_sha256, attempts: ci.attempts, armedAtMs: Date.parse(ci.armed_at),
      });
      if (match) {
        await onMatch(s.id, match);
      } else if (neutralHit && ci.state === "armed" && ci.message !== MSG_DIAL_AGAIN) {
        updateSession(s.id, { call_in: { ...ci, message: MSG_DIAL_AGAIN } });
      }
    }
  } finally {
    watchBusy = false;
  }
}

async function onMatch(sessionId: string, c: Phonic.Conversation): Promise<void> {
  const s = getSession(sessionId);
  const ci = s?.call_in;
  if (!s || !ci) return;
  watched.delete(sessionId);
  if (s.status !== "ready") {
    log(`match for ${sessionId} ignored: session is ${s.status}`);
    return;
  }
  const info = callerInfo(c.call_info?.from_phone_number, config.myPhoneNumber);
  updateSession(sessionId, {
    status: "live", mode: "call_in", conversation_id: c.id, started_at: c.started_at ?? new Date().toISOString(),
    ended_at: null, error: null,
    call_in: { ...ci, state: "on_call", matched_by: "prompt", ...info, message: null },
  });
  log(`matched ${sessionId} -> ${c.id} (origin ${String(c.origin)})`);
  if (DISARM_ON_MATCH && line.armed_session_id === sessionId) {
    clearExpiry();
    await serialLine(async () => {
      if (line.armed_session_id !== sessionId) return;
      const ok = await disarmSequence();
      if (!ok) log("disarm after match failed");
    });
  }
  startEndPoll(sessionId);
}

function startEndPoll(sessionId: string): void {
  if (endPolls.has(sessionId)) return;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const s = getSession(sessionId);
      if (!s || s.status !== "live" || s.mode !== "call_in" || !s.conversation_id) return stopEndPoll(sessionId);
      let conv: Phonic.Conversation | null = null;
      try {
        conv = await phonic.getConversation(s.conversation_id);
      } catch {
        conv = null;
      }
      const startIso = conv?.started_at ?? s.started_at;
      const kind = classifyEnded({ started_at: startIso, ended_at: conv?.ended_at ?? null }, Date.now(), maxDuration(s));
      if (!kind) return;
      stopEndPoll(sessionId);
      const ci = s.call_in!;
      if (kind === "dropped") {
        updateSession(sessionId, {
          status: "ready", mode: null, conversation_id: null, started_at: null, ended_at: null,
          call_in: { ...ci, state: "ended", attempts: [...ci.attempts, s.conversation_id], message: MSG_DROPPED },
        });
        log(`dropped call on ${sessionId}`);
      } else {
        updateSession(sessionId, { ended_at: conv?.ended_at ?? new Date().toISOString(), call_in: { ...ci, state: "ended" } });
        log(`call ended on ${sessionId}; starting notes`);
        startFinish(sessionId);
      }
    } finally {
      busy = false;
    }
  };
  endPolls.set(sessionId, setInterval(() => void tick(), END_POLL_MS));
  void tick();
}

function stopEndPoll(sessionId: string): void {
  const t = endPolls.get(sessionId);
  if (t) clearInterval(t);
  endPolls.delete(sessionId);
}

/** Disarm the line held by `sessionId` and record why. Caller holds serialLine. */
async function disarmFor(sessionId: string, why: "expired" | "disarmed"): Promise<void> {
  clearExpiry();
  const ok = await disarmSequence();
  const s = getSession(sessionId);
  const ci = s?.call_in;
  if (!s || !ci || ci.state !== "armed") return;
  const now = new Date().toISOString();
  const watch_until = why === "disarmed" ? watchUntilFrom(now, s) : ci.watch_until;
  updateSession(sessionId, { call_in: { ...ci, state: why, disarmed_at: now, watch_until } });
  if (!ok) log(`disarm for ${sessionId} not verified; line ${line.state}`);
}

// ---------- public API (routes) ----------
function statusFrom(s: Session): InboundStatus {
  const ci = s.call_in ?? null;
  const onCall = s.mode === "call_in" && !!s.conversation_id;
  return {
    state: ci ? ci.state : "idle",
    expires_at: ci?.expires_at ?? null,
    server_now: new Date().toISOString(),
    conversation_id: onCall ? s.conversation_id : null,
    started_at: onCall ? s.started_at : null,
    caller_hint: ci?.caller_hint ?? null,
    caller_match: ci?.caller_match ?? null,
    pending_signal: false,
    message: ci?.message ?? (line.state === "no_number" || line.state === "unknown" ? lineMessage : null),
    line: line.state,
  };
}

function mustSession(id: string): Session {
  const s = getSession(id);
  if (!s) throw new HttpError(404, "not_found", "Session not found.");
  return s;
}

export function inboundStatus(sessionId: string, fakeState?: string): InboundStatus {
  const s = mustSession(sessionId);
  if (process.env.CALL_IN_FAKE === "1" && fakeState) return fakeStatus(s, fakeState);
  return statusFrom(s);
}

/** "Not me": the UI cancels the call, then arms again. Arm resets a matched call_in session back to ready first. */
async function resetForReopen(s: Session): Promise<Session> {
  const ci = s.call_in!;
  const id = s.conversation_id;
  stopEndPoll(s.id);
  if (id) {
    try { await phonic.cancelConversation(id); } catch { /* already ended */ }
  }
  return updateSession(s.id, {
    status: "ready", mode: null, conversation_id: null, started_at: null, ended_at: null,
    call_in: { ...ci, state: "ended", attempts: id ? [...ci.attempts, id] : ci.attempts, message: null },
  });
}

export function arm(sessionId: string, opts: { include_background: boolean }): Promise<InboundStatus> {
  return serialLine(async () => {
    let s = mustSession(sessionId);
    if (line.state === "armed" && line.armed_session_id === sessionId && s.call_in?.state === "armed") return statusFrom(s);
    if (line.state === "unknown") throw new HttpError(409, "line_unknown", "The phone line is being checked. Try again in a few seconds.");
    if (line.state === "no_number") throw new HttpError(409, "no_number", lineMessage ?? MSG_NO_NUMBER);
    if (line.state === "armed") throw new HttpError(409, "line_busy", "Another session holds the phone line. Close it first.");
    if (s.status === "live" && s.mode === "call_in" && s.call_in?.state === "on_call") s = await resetForReopen(s);
    if (s.status !== "ready") throw new HttpError(409, "bad_state", `Cannot open the line while ${s.status}.`);
    const plan = readJsonArtifact<Plan>(s.id, "plan.json");
    if (!plan) throw new HttpError(409, "no_plan", "This session has no plan yet.");

    const includeBackground = opts.include_background && !!plan.candidate_snapshot.trim();
    const composed = composeConversation(s, plan, "call_in", { includeBackground });
    const body = phonic.buildArmPatch(s, composed);
    const prev = s.call_in;
    const t0 = Date.now();
    try {
      const r = await phonic.patchAndVerify(body);
      setNumber(r.after);
      log(`armed ${s.id}: PATCH ${r.patch_ms}ms, verified in ${r.verify_ms}ms (${r.verify_gets} GET)`);
    } catch (e) {
      const message = errText(e);
      if (e instanceof phonic.LineSafetyError && (e.kind === "no_number" || e.kind === "number_changed")) {
        line.state = "no_number";
        lineMessage = message;
      } else {
        log(`arm failed for ${s.id} after ${Date.now() - t0}ms; sending neutral`);
        await disarmSequence();
      }
      const now = new Date().toISOString();
      updateSession(s.id, {
        call_in: {
          state: "error", armed_at: now, expires_at: now, disarmed_at: now, watch_until: now,
          prompt_sha256: sha256(body.system_prompt.trim()), include_background: includeBackground,
          matched_by: null, caller_hint: null, caller_match: null, attempts: prev?.attempts ?? [], message,
        },
      });
      return statusFrom(mustSession(s.id));
    }

    const armedAt = new Date();
    const expiresAt = new Date(armedAt.getTime() + CALL_IN_WINDOW_MIN * 60_000).toISOString();
    const ci: CallInInfo = {
      state: "armed",
      armed_at: armedAt.toISOString(),
      expires_at: expiresAt,
      disarmed_at: null,
      watch_until: watchUntilFrom(expiresAt, s),
      prompt_sha256: sha256(body.system_prompt.trim()),
      include_background: includeBackground,
      matched_by: null,
      caller_hint: null,
      caller_match: null,
      attempts: prev?.attempts ?? [],
      message: null,
    };
    line.state = "armed";
    line.armed_session_id = s.id;
    lineMessage = null;
    const saved = updateSession(s.id, { call_in: ci });
    scheduleExpiry(s.id, expiresAt);
    watch(s.id);
    return statusFrom(saved);
  });
}

export function extend(sessionId: string): Promise<InboundStatus> {
  return serialLine(async () => {
    const s = mustSession(sessionId);
    const ci = s.call_in;
    if (!ci || ci.state !== "armed" || line.armed_session_id !== sessionId) {
      throw new HttpError(409, "not_armed", "The line is not open for this session.");
    }
    const cap = Date.parse(ci.armed_at) + MAX_WINDOW_MIN * 60_000;
    const next = new Date(Math.min(Date.parse(ci.expires_at) + EXTEND_MIN * 60_000, cap)).toISOString();
    const saved = updateSession(sessionId, { call_in: { ...ci, expires_at: next, watch_until: watchUntilFrom(next, s) } });
    scheduleExpiry(sessionId, next);
    return statusFrom(saved);
  });
}

/** Idempotent. Disarms whatever is armed; with the line unknown, runs the disarm sequence (the "Disarm now" button). */
export function disarm(reason: "button" | "delete" = "button"): Promise<PhoneLine> {
  return serialLine(async () => {
    const held = line.armed_session_id;
    if (held) {
      log(`disarm (${reason}) for ${held}`);
      await disarmFor(held, "disarmed");
    } else if (line.state === "unknown" || line.state === "no_number") {
      await disarmSequence();
    }
    return getLine();
  });
}

/** Disarm only if `sessionId` holds the line (DELETE /api/sessions/:id). */
export async function releaseIfHeld(sessionId: string): Promise<void> {
  watched.delete(sessionId);
  stopEndPoll(sessionId);
  if (line.armed_session_id === sessionId) await disarm("delete");
}

export function holdsLine(sessionId: string): boolean {
  return line.armed_session_id === sessionId;
}

// ---------- boot and signals ----------
let bootTimer: NodeJS.Timeout | null = null;

async function bootCheck(): Promise<void> {
  try {
    const ok = await serialLine(() => disarmSequence());
    log(`boot: line ${line.state}${ok ? "" : " (not verified)"}`);
    if (line.state === "unknown") bootTimer = setTimeout(() => void bootCheck(), BOOT_RETRY_MS);
  } catch {
    line.state = "unknown";
    bootTimer = setTimeout(() => void bootCheck(), BOOT_RETRY_MS);
  }
}

/**
 * Called after app.listen; never blocks it. GET first and PATCH only if the agent is not neutral
 * (tsx watch restarts the server on every save). Expires armed sessions and resumes the watcher and end polls.
 */
export function resumeOnBoot(): void {
  line.state = "unknown";
  const now = Date.now();
  for (const item of listSessions()) {
    const s = getSession(item.id);
    const ci = s?.call_in;
    if (!s || !ci) continue;
    if (ci.state === "armed") {
      const at = new Date().toISOString();
      updateSession(s.id, { call_in: { ...ci, state: "expired", disarmed_at: at } });
    }
    const fresh = getSession(s.id)!;
    if (fresh.status === "live" && fresh.mode === "call_in" && fresh.conversation_id) startEndPoll(fresh.id);
    else if (!fresh.conversation_id && fresh.call_in && fresh.call_in.state !== "error" && Date.parse(fresh.call_in.watch_until) > now) {
      watch(fresh.id);
    }
  }
  if (bootTimer) clearTimeout(bootTimer);
  void bootCheck();
}

export function installSignalHandlers(): void {
  let exiting = false;
  const onSignal = (sig: NodeJS.Signals) => {
    if (exiting) return;
    exiting = true;
    if (line.state !== "armed") process.exit(0);
    log(`${sig} while armed: disarming (5 s cap)`);
    const held = line.armed_session_id;
    const done = (async () => {
      await disarmSequence(5_000);
      if (held) {
        const s = getSession(held);
        if (s?.call_in?.state === "armed") {
          updateSession(held, { call_in: { ...s.call_in, state: "disarmed", disarmed_at: new Date().toISOString() } });
        }
      }
    })();
    void Promise.race([done, new Promise((r) => setTimeout(r, 5_000))]).finally(() => process.exit(0));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
}

// ---------- UI dry run (CALL_IN_FAKE=1 in the server environment only) ----------
function fakeStatus(s: Session, state: string): InboundStatus {
  const now = Date.now();
  const base: InboundStatus = {
    state: "idle", expires_at: null, server_now: new Date(now).toISOString(), conversation_id: null, started_at: null,
    caller_hint: null, caller_match: null, pending_signal: false, message: null, line: "idle",
  };
  switch (state) {
    case "armed":
      return { ...base, state: "armed", expires_at: new Date(now + 9 * 60_000 + 30_000).toISOString(), line: "armed" };
    case "armed_dial_again":
      return { ...base, state: "armed", expires_at: new Date(now + 6 * 60_000).toISOString(), line: "armed", message: MSG_DIAL_AGAIN };
    case "on_call":
      return { ...base, state: "on_call", conversation_id: "conv_fake", started_at: new Date(now - 95_000).toISOString(), caller_hint: "••24", caller_match: "unknown" };
    case "expired":
    case "disarmed":
      return { ...base, state };
    case "dropped":
      return { ...base, state: "ended", message: MSG_DROPPED };
    case "error":
      return { ...base, state: "error", message: "Phonic is at capacity right now. Try again in a minute." };
    case "no_number":
      return { ...base, line: "no_number", message: MSG_NO_NUMBER };
    case "unknown":
      return { ...base, line: "unknown", message: "The line may still be open." };
    default:
      return { ...statusFrom(s) };
  }
}
