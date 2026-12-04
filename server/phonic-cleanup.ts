// Phonic clean-up: delete a session's calls from Phonic once the local copies are safe, and check they are gone
// (docs/plans/pay-rehearsal.md §2.4 as replaced by the Gate review, changes 10 to 20, and the change 28 review).
// The core (createCleanupCore) takes every Phonic, audio, store and time dependency as an argument, so
// scripts/check-pay.ts runs it against a fake client and a fake clock. The module-level functions bind real deps.
// Rules: never delete the only copy of a recording (held instead); never DELETE a conversation that cannot be matched to
// the session; never cancel or end a call; every conversation the session made is covered (browser reconnects,
// dropped dial-ins), and each one's turns are kept on this computer first. The per-session lock is held only while
// matching and deleting (never while a call is still active), and a page request never waits on it.
// Logs carry the session id, states, reasons, counts, ms and HTTP status only: never a conversation id, a URL, a
// prompt, transcript text or an audio link.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.ts";
import {
  AGENT_NAME, DRILL_MAX_SEC, SESSION_ID_RE, type ClientTranscriptPayload, type PhonicCleanup, type Session, type Turn,
} from "./types.ts";
import * as phonic from "./phonic.ts";
import * as audio from "./audio.ts";
import { getSession, HttpError, listSessions, readJsonArtifact, readTextArtifact, updateSession, writeArtifact } from "./store.ts";

// ---------- Fixed user messages (PhonicCleanup.message is one of these, two of them joined, or PhonicApiError.userMessage) ----------
export const CLEANUP_MSG = {
  waiting: "Deleting from Phonic once the transcript and recording are saved here.",
  deleting: "Deleting this call from Phonic.",
  verified: "Deleted from Phonic. Phonic's API no longer returns this call.",
  purged: "Deleted from Phonic. Phonic confirms the transcript and recording are removed; it keeps an empty record of the call's settings.",
  pending: "Phonic accepted the delete and says removal can take a little while. The app will check again.",
  skipped: "Another call linked to this session couldn't be matched to it, so that one was kept on Phonic.",
  callActive: "The call still looks active on Phonic. Try Delete from Phonic in a few minutes.",
  notMatched: "This call couldn't be matched to the session, so nothing was deleted.",
  noConversation: "No Phonic call is linked to this session, so nothing was deleted.",
  audioNotSaved: "The recording couldn't be saved, so this call is still on Phonic.",
  noTranscript: "No transcript was saved on this computer, so this call is still on Phonic.",
  phonicFallback: "Couldn't reach Phonic to delete this call. Try again.",
  busy: "This call is already being deleted from Phonic. See the status line.",
  sessionDeleteFailed: "Couldn't delete this call from Phonic, so the session was kept. Try again.",
  sessionNotMatched: "This session's call couldn't be matched on Phonic, so the session was kept. You can delete it here and keep the call on Phonic.",
} as const;

// ---------- Timing (change 11, 14, 15) ----------
export const CLEANUP_TIMING = {
  pollMs: 5_000,                  // wait for the local copies
  waitMaxMs: 12 * 60_000,
  activeFastMs: 10_000,           // call still active: every 10 s for 2 minutes, then every 60 s
  activeFastForMs: 120_000,
  activeSlowMs: 60_000,
  activeGraceMs: 5 * 60_000,      // ... until started_at + max_conversation_duration_sec + 5 minutes
  conflictTries: 3,               // DELETE 409/400 on an ended call
  conflictGapMs: 10_000,
  confirmEveryMs: 5_000,
  confirmForMs: 60_000,
  recheckAfterMs: 10 * 60_000,
  matchCallMeMs: 10 * 60_000,
  sessionDeleteMaxMs: 20_000,
} as const;
/** Transient errors (429, 5xx, network): the runner tries three times, 5 s then 15 s apart; a request from a page
 *  (manual delete, session delete) tries twice, 2 s apart, so the request stays short. */
const RUNNER_RETRY = [5_000, 15_000];
const INTERACTIVE_RETRY = [2_000];
const INBOUND_ORIGINS = new Set(["inbound", "telephony-inbound"]);   // as phoneline.ts matchInbound

// ---------- Dependencies ----------
export interface CleanupConversation {
  id: string;
  external_id?: string | null;
  origin?: string | null;
  agent?: { name?: string | null } | null;
  system_prompt?: string | null;
  started_at?: string | null;
  ended_at?: string | null;
  // Read only by purged(): what Phonic still holds after an accepted DELETE.
  items?: unknown[] | null;
  live_transcript?: unknown;
  post_call_transcript?: unknown;
  redacted_transcript?: unknown;
  summary?: unknown;
  audio_url?: string | null;
  deletion_info?: { transcripts_deleted_at?: string | null; audio_recordings_deleted_at?: string | null } | null;
}

/** Phonic keeps an empty record after a DELETE (seen 2026-11-28): it stamps deletion_info.transcripts_deleted_at and
 *  clears every content field. That counts as confirmed, like a 404. Anything still holding content does not. */
export function purged(conv: CleanupConversation): boolean {
  const d = conv.deletion_info;
  const empty = (v: unknown) => v === null || v === undefined || (Array.isArray(v) && v.length === 0);
  return !!d && typeof d.transcripts_deleted_at === "string" && !!d.transcripts_deleted_at
    && (typeof d.audio_recordings_deleted_at === "string" && !!d.audio_recordings_deleted_at || empty(conv.audio_url))
    && empty(conv.items) && empty(conv.audio_url) && empty(conv.system_prompt) && empty(conv.live_transcript)
    && empty(conv.post_call_transcript) && empty(conv.redacted_transcript) && empty(conv.summary);
}
export interface CleanupDeps {
  phonic: {
    /** Throws an error carrying a numeric `status` (PhonicApiError; 0 = network) and optionally `userMessage`. */
    getConversation(id: string): Promise<CleanupConversation>;
    deleteConversation(id: string): Promise<void>;
    listByExternalId(externalId: string): Promise<CleanupConversation[]>;
    toTurns(conv: unknown): Turn[];
  };
  audio: {
    enabled(): boolean;
    fetchNow(id: string): void;
    cancelCapture(id: string): Promise<void>;
    markPhonicDeleted(id: string): void;
    savedFileOk(s: Session): boolean;          // audio saved and a non-empty file on disk
  };
  store: {
    getSession(id: string): Session | null;
    updateSession(id: string, patch: Partial<Session>): Session;
    listSessionIds(): string[];
    hasLocalTranscript(id: string): boolean;   // transcript.json or transcript.client.json with a Candidate turn
    hasPhonicTranscriptFile(id: string): boolean;
    writePhonicTranscript(id: string, turns: Turn[]): void;
    /** A reconnect's or dropped call's turns, kept as transcript.extra-<n>.json (n counts from 1; never overwritten). */
    writeExtraTranscript(id: string, n: number, turns: Turn[]): void;
  };
  sleep(ms: number): Promise<void>;
  now(): number;
  later(fn: () => void, ms: number): void;     // an unref'd timer
  log(line: string): void;
}

type Trigger = PhonicCleanup["trigger"];
type Reason = NonNullable<PhonicCleanup["reason"]>;
interface Policy { waitActive: boolean; retry: number[] }
const RUNNER_WAIT: Policy = { waitActive: true, retry: RUNNER_RETRY };      // outside the lock
const RUNNER_LOCKED: Policy = { waitActive: false, retry: RUNNER_RETRY };   // inside the lock
const INTERACTIVE: Policy = { waitActive: false, retry: INTERACTIVE_RETRY };

interface Failure { reason: Reason; message: string; status: number }
type GetResult = { kind: "gone" } | { kind: "conv"; conv: CleanupConversation } | { kind: "failed"; f: Failure };
type TargetKind = "primary" | "reconnect" | "attempt";
interface Target { id: string; kind: TargetKind }

const statusOf = (e: unknown): number => {
  const s = e && typeof e === "object" ? (e as { status?: unknown }).status : undefined;
  return typeof s === "number" ? s : 0;
};
const userMessageOf = (e: unknown): string => {
  const m = e && typeof e === "object" ? (e as { userMessage?: unknown }).userMessage : undefined;
  return typeof m === "string" && m ? m : CLEANUP_MSG.phonicFallback;
};
const transient = (st: number) => st === 0 || st === 429 || st >= 500;
const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export interface CleanupCore {
  /** The auto runner: wait for the local copies, wait for the calls to end, delete every conversation, confirm. */
  run(id: string, trigger: Trigger): Promise<PhonicCleanup>;
  /** Idempotent: one in-flight promise per session; returns at once for a deleted and verified session. */
  schedule(id: string, trigger: "auto"): Promise<PhonicCleanup | null>;
  /** Step 2 now (manual route, session delete). Never waits on the lock: 409 cleanup_busy instead. Throws HttpError. */
  deleteNow(s: Session, opts: { trigger: "manual" | "session_delete"; withoutAudio: boolean; keepOnPhonic?: boolean }): Promise<PhonicCleanup | null>;
  noteHeld(id: string, reason: "no_transcript"): void;
  /** GETs only: marks a deleted, unverified session verified once every conversation answers 404. */
  recheck(id: string): Promise<PhonicCleanup | null>;
  recoverOnBoot(): Promise<void>;
}

export function createCleanupCore(deps: CleanupDeps): CleanupCore {
  const { store } = deps;
  const inflight = new Map<string, Promise<PhonicCleanup | null>>();
  const locks = new Map<string, Promise<unknown>>();
  const recheckScheduled = new Set<string>();

  function withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = locks.get(id) ?? Promise.resolve();
    const p = prev.then(fn, fn);
    const tail = p.catch(() => undefined);
    locks.set(id, tail);
    void tail.then(() => { if (locks.get(id) === tail) locks.delete(id); });
    return p;
  }

  // ---------- record ----------
  interface Ctx { id: string; t0: number; status: number; rec: PhonicCleanup; skipped: number; purged?: boolean }
  function newCtx(id: string, trigger: Trigger): Ctx {
    return {
      id, t0: deps.now(), status: 0, skipped: 0,
      rec: { state: "waiting", trigger, reason: null, verified: false, audio_kept: false, conversations: 0, attempts: 0, at: null, message: null },
    };
  }
  function persist(id: string, rec: PhonicCleanup | null): void {
    try {
      if (store.getSession(id)) store.updateSession(id, { phonic_cleanup: rec });
    } catch { /* session deleted meanwhile */ }
  }
  function write(ctx: Ctx, patch: Partial<PhonicCleanup>): PhonicCleanup {
    ctx.rec = { ...ctx.rec, ...patch, at: new Date(deps.now()).toISOString() };
    persist(ctx.id, ctx.rec);
    const r = ctx.rec;
    deps.log(`[phonic-cleanup] session=${ctx.id} state=${r.state} reason=${r.reason ?? "-"} conversations=${r.conversations} attempts=${r.attempts} ms=${deps.now() - ctx.t0} status=${ctx.status || "-"}`);
    return ctx.rec;
  }
  function fail(ctx: Ctx, f: Failure): PhonicCleanup {
    if (f.status) ctx.status = f.status;
    return write(ctx, { state: "failed", reason: f.reason, verified: false, message: f.message });
  }
  const doneMsg = (ctx: Ctx, verified: boolean) =>
    `${verified ? (ctx.purged ? CLEANUP_MSG.purged : CLEANUP_MSG.verified) : CLEANUP_MSG.pending}${ctx.skipped ? ` ${CLEANUP_MSG.skipped}` : ""}`;

  // ---------- Phonic calls with the error policy (change 15) ----------
  async function withRetry<T>(ctx: Ctx, policy: Policy, fn: () => Promise<T>): Promise<{ ok: true; v: T } | { ok: false; status: number; e: unknown }> {
    for (let i = 0; ; i++) {
      try {
        return { ok: true, v: await fn() };
      } catch (e) {
        const st = statusOf(e);
        ctx.status = st;
        if (!transient(st) || i >= policy.retry.length) return { ok: false, status: st, e };
        await deps.sleep(policy.retry[i]);
      }
    }
  }

  async function getConv(ctx: Ctx, policy: Policy, convId: string): Promise<GetResult> {
    const r = await withRetry(ctx, policy, () => deps.phonic.getConversation(convId));
    if (r.ok) return { kind: "conv", conv: r.v };
    if (r.status === 404) return { kind: "gone" };
    return { kind: "failed", f: { reason: "phonic_error", message: userMessageOf(r.e), status: r.status } };
  }

  /** Confirmation only (after an accepted DELETE): a 404, or an emptied record Phonic marks deleted. */
  async function confirmGone(ctx: Ctx, policy: Policy, convId: string): Promise<boolean> {
    const g = await getConv(ctx, policy, convId);
    if (g.kind === "gone") return true;
    if (g.kind === "conv" && purged(g.conv)) { ctx.purged = true; return true; }
    return false;
  }

  function maxDurationSec(s: Session): number {
    return s.drill || s.rep ? DRILL_MAX_SEC : s.input.length_min * 60 + 300;
  }

  /** Change 14: active is decided by the GET (ended_at missing). Never cancels or ends a call. */
  async function waitWhileActive(ctx: Ctx, policy: Policy, s: Session, convId: string, conv: CleanupConversation): Promise<GetResult> {
    if (conv.ended_at) return { kind: "conv", conv };
    const active: GetResult = { kind: "failed", f: { reason: "call_active", message: CLEANUP_MSG.callActive, status: 0 } };
    if (!policy.waitActive) return active;
    const t0 = deps.now();
    const startMs = Date.parse(conv.started_at ?? "");
    const cap = (Number.isFinite(startMs) ? startMs : t0) + maxDurationSec(s) * 1000 + CLEANUP_TIMING.activeGraceMs;
    for (;;) {
      const fast = deps.now() - t0 < CLEANUP_TIMING.activeFastForMs;
      if (!fast && deps.now() >= cap) return active;
      await deps.sleep(fast ? CLEANUP_TIMING.activeFastMs : CLEANUP_TIMING.activeSlowMs);
      const r = await getConv(ctx, policy, convId);
      if (r.kind !== "conv" || r.conv.ended_at) return r;
    }
  }

  /** Change 12, per target kind. The primary: browser = external_id; dial-in = inbound, our agent and the armed
   *  prompt's hash; call me = our agent, no external_id, not inbound, started within 10 minutes of the session.
   *  A reconnect: exactly this session's external_id. A dial-in attempt (an id the server itself recorded): inbound
   *  and our agent. */
  function matches(s: Session, conv: CleanupConversation, kind: TargetKind): boolean {
    if (kind === "reconnect") return conv.external_id === s.id;
    const ours = conv.agent?.name === AGENT_NAME;
    const inbound = INBOUND_ORIGINS.has(String(conv.origin));
    if (kind === "attempt") return ours && inbound;
    const mode = s.mode ?? "web";
    if (mode === "web") return conv.external_id === s.id;
    if (!ours) return false;
    if (mode === "call_in") {
      return inbound && !!s.call_in?.prompt_sha256 && sha256((conv.system_prompt ?? "").trim()) === s.call_in.prompt_sha256;
    }
    if (inbound || (conv.external_id !== null && conv.external_id !== undefined && conv.external_id !== "")) return false;
    const a = Date.parse(conv.started_at ?? "");
    const b = Date.parse(s.started_at ?? "");
    return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= CLEANUP_TIMING.matchCallMeMs;
  }

  /** Change 13: the stored conversation first, then reconnects (browser sessions: listed by this session's
   *  external_id) and every dial-in attempt the server recorded (dropped and "Not me" calls), whatever the mode. */
  async function collectTargets(ctx: Ctx, policy: Policy, s: Session): Promise<{ targets: Target[] } | { f: Failure }> {
    const targets: Target[] = [];
    const has = (id: string) => targets.some((t) => t.id === id);
    if (s.conversation_id) targets.push({ id: s.conversation_id, kind: "primary" });
    if ((s.mode ?? "web") === "web") {
      const r = await withRetry(ctx, policy, () => deps.phonic.listByExternalId(s.id));
      if (!r.ok) return { f: { reason: "phonic_error", message: userMessageOf(r.e), status: r.status } };
      for (const c of r.v) if (c && typeof c.id === "string" && c.external_id === s.id && !has(c.id)) targets.push({ id: c.id, kind: "reconnect" });
    }
    for (const a of s.call_in?.attempts ?? []) if (typeof a === "string" && a && !has(a)) targets.push({ id: a, kind: "attempt" });
    return { targets };
  }

  /** Change 17 (and review M2): keep Phonic's turns as transcript.json whenever that file is absent and the session
   *  did not already use Phonic's copy. Best effort. */
  function keepPhonicTurns(s: Session, conv: CleanupConversation): void {
    try {
      if (s.transcript_source === "phonic" || store.hasPhonicTranscriptFile(s.id)) return;
      const turns = deps.phonic.toTurns(conv);
      if (turns.some((t) => t.role === "user" && t.text.trim())) store.writePhonicTranscript(s.id, turns);
    } catch { /* best effort */ }
  }
  /** Review SHOULD 6: a reconnect's or dropped call's turns are kept locally before it is deleted. */
  function keepExtraTurns(s: Session, n: number, conv: CleanupConversation): void {
    try {
      const turns = deps.phonic.toTurns(conv);
      if (turns.length) store.writeExtraTranscript(s.id, n, turns);
    } catch { /* best effort */ }
  }

  async function deleteOne(ctx: Ctx, policy: Policy, s: Session, convId: string): Promise<"accepted" | "gone" | Failure> {
    let conflicts = 0;
    for (;;) {
      const r = await withRetry(ctx, policy, async () => {
        ctx.rec = { ...ctx.rec, attempts: ctx.rec.attempts + 1 };
        await deps.phonic.deleteConversation(convId);
      });
      if (r.ok) { ctx.status = 200; return "accepted"; }
      if (r.status === 404) return "gone";
      if (r.status === 409 || r.status === 400) {
        // A refusal is read through a fresh GET, never guessed from the status code.
        const g = await getConv(ctx, policy, convId);
        if (g.kind === "gone") return "gone";
        if (g.kind === "failed") return g.f;
        if (!g.conv.ended_at) {
          const w = await waitWhileActive(ctx, policy, s, convId, g.conv);
          if (w.kind === "gone") return "gone";
          if (w.kind === "failed") return w.f;
          continue;
        }
        if (++conflicts >= CLEANUP_TIMING.conflictTries) return { reason: "phonic_error", message: userMessageOf(r.e), status: r.status };
        await deps.sleep(CLEANUP_TIMING.conflictGapMs);
        continue;
      }
      return { reason: "phonic_error", message: userMessageOf(r.e), status: r.status };
    }
  }

  function markDeleted(id: string): void {
    try {
      if (!store.getSession(id)) return;
      store.updateSession(id, { phonic_deleted: true });
      deps.audio.markPhonicDeleted(id);
    } catch { /* session deleted meanwhile */ }
  }

  /** Outside the lock (review M3): wait until no target is still an active call. Never deletes. */
  async function waitAllEnded(ctx: Ctx, s: Session): Promise<Failure | null> {
    const t = await collectTargets(ctx, RUNNER_WAIT, s);
    if ("f" in t) return t.f;
    for (const target of t.targets) {
      const g = await getConv(ctx, RUNNER_WAIT, target.id);
      if (g.kind === "failed") return g.f;
      if (g.kind === "conv" && !g.conv.ended_at) {
        const w = await waitWhileActive(ctx, RUNNER_WAIT, s, target.id, g.conv);
        if (w.kind === "failed") return w.f;
      }
    }
    return null;
  }

  type Guard = (s: Session) => Failure | null;
  interface DeleteResult { rec: PhonicCleanup; ids: string[]; gone: Set<string>; refused?: Failure }

  /** Step 2 (shared): match every conversation, keep its turns, then DELETE each, primary first. `guard` runs after
   *  the turns are kept and before any DELETE; a refusal restores the earlier record and deletes nothing. */
  async function deleteAll(ctx: Ctx, policy: Policy, audioKept: boolean, guard: Guard | null = null): Promise<DeleteResult> {
    const gone = new Set<string>();
    const before = store.getSession(ctx.id)?.phonic_cleanup ?? null;
    ctx.skipped = 0;
    write(ctx, { state: "deleting", reason: null, verified: false, audio_kept: audioKept, conversations: 0, attempts: 0, message: CLEANUP_MSG.deleting });
    const s = store.getSession(ctx.id);
    if (!s) return { rec: ctx.rec, ids: [], gone };
    const t = await collectTargets(ctx, policy, s);
    if ("f" in t) return { rec: fail(ctx, t.f), ids: [], gone };
    if (!t.targets.length) return { rec: fail(ctx, { reason: "not_matched", message: CLEANUP_MSG.noConversation, status: 0 }), ids: [], gone };
    const primary = s.conversation_id ?? null;
    const toDelete: string[] = [];
    let extra = 0;
    for (const target of t.targets) {
      const g = await getConv(ctx, policy, target.id);
      if (g.kind === "gone") { gone.add(target.id); continue; }
      if (g.kind === "failed") return { rec: fail(ctx, g.f), ids: [], gone };
      if (!matches(s, g.conv, target.kind)) {
        // The primary must match before anything is deleted; another conversation that does not match is kept.
        if (target.kind === "primary") return { rec: fail(ctx, { reason: "not_matched", message: CLEANUP_MSG.notMatched, status: 0 }), ids: [], gone };
        ctx.skipped++;
        continue;
      }
      let conv = g.conv;
      if (!conv.ended_at) {
        const w = await waitWhileActive(ctx, policy, s, target.id, conv);
        if (w.kind === "gone") { gone.add(target.id); continue; }
        if (w.kind === "failed") return { rec: fail(ctx, w.f), ids: [], gone };
        conv = w.conv;
      }
      if (target.kind === "primary") keepPhonicTurns(s, conv);
      else keepExtraTurns(s, ++extra, conv);
      toDelete.push(target.id);
    }
    const refused = guard ? guard(store.getSession(ctx.id) ?? s) : null;
    if (refused) {
      ctx.rec = before ?? ctx.rec;
      persist(ctx.id, before);
      return { rec: ctx.rec, ids: [], gone, refused };
    }
    const ids = [...gone, ...toDelete];
    if (!ids.length) return { rec: fail(ctx, { reason: "not_matched", message: CLEANUP_MSG.notMatched, status: 0 }), ids: [], gone };
    ctx.rec = { ...ctx.rec, conversations: ids.length };
    if (primary && gone.has(primary)) markDeleted(ctx.id);
    if (toDelete.length) await deps.audio.cancelCapture(ctx.id);
    for (const convId of toDelete) {
      const r = await deleteOne(ctx, policy, s, convId);
      if (typeof r === "object") return { rec: fail(ctx, r), ids, gone };
      if (r === "gone") gone.add(convId);
      if (convId === primary) markDeleted(ctx.id);   // change 15: phonic_deleted only once the primary DELETE is accepted
    }
    if (!primary) markDeleted(ctx.id);
    const verified = ids.every((x) => gone.has(x));
    return { rec: write(ctx, { state: "deleted", verified, message: doneMsg(ctx, verified) }), ids, gone };
  }

  function scheduleRecheck(id: string): void {
    if (recheckScheduled.has(id)) return;
    recheckScheduled.add(id);
    deps.later(() => { recheckScheduled.delete(id); void recheck(id).catch(() => undefined); }, CLEANUP_TIMING.recheckAfterMs);
  }

  /** Step 3: GET every conversation every 5 s for up to 60 s; all 404 = verified. Else one re-check 10 minutes later. */
  async function confirm(ctx: Ctx, ids: string[], gone: Set<string>): Promise<PhonicCleanup> {
    const end = deps.now() + CLEANUP_TIMING.confirmForMs;
    for (;;) {
      for (const convId of ids) {
        if (gone.has(convId)) continue;
        if (await confirmGone(ctx, INTERACTIVE, convId)) gone.add(convId);
      }
      if (ids.every((x) => gone.has(x))) return write(ctx, { state: "deleted", verified: true, message: doneMsg(ctx, true) });
      if (deps.now() + CLEANUP_TIMING.confirmEveryMs > end) break;
      await deps.sleep(CLEANUP_TIMING.confirmEveryMs);
    }
    const rec = write(ctx, { state: "deleted", verified: false, message: doneMsg(ctx, false) });
    scheduleRecheck(ctx.id);
    return rec;
  }

  /** Confirmation for a session whose clean-up record already says deleted: targets are rebuilt. A failed list
   *  leaves it unverified (review SHOULD 7). */
  async function confirmFromSession(ctx: Ctx, s: Session): Promise<PhonicCleanup> {
    const t = await collectTargets(ctx, INTERACTIVE, s);
    if ("f" in t) {
      const rec = write(ctx, { state: "deleted", verified: false, message: CLEANUP_MSG.pending });
      scheduleRecheck(ctx.id);
      return rec;
    }
    const ids = t.targets.map((x) => x.id);
    if (!ids.length) return write(ctx, { state: "deleted", verified: true, message: CLEANUP_MSG.verified });
    ctx.rec = { ...ctx.rec, conversations: Math.max(ctx.rec.conversations, ids.length) };
    return confirm(ctx, ids, new Set());
  }

  function ctxFrom(s: Session, trigger: Trigger): Ctx {
    const ctx = newCtx(s.id, trigger);
    if (s.phonic_cleanup) ctx.rec = { ...s.phonic_cleanup };
    return ctx;
  }

  async function recheck(id: string): Promise<PhonicCleanup | null> {
    const s = store.getSession(id);
    const c = s?.phonic_cleanup;
    if (!s || !c || c.state !== "deleted" || c.verified) return c ?? null;
    const ctx = ctxFrom(s, c.trigger);
    const t = await collectTargets(ctx, INTERACTIVE, s);
    if ("f" in t) return write(ctx, { message: CLEANUP_MSG.pending });
    let all = true;
    for (const target of t.targets) {
      if (!(await confirmGone(ctx, INTERACTIVE, target.id))) all = false;
    }
    return all ? write(ctx, { state: "deleted", verified: true, message: doneMsg(ctx, true) }) : write(ctx, { message: CLEANUP_MSG.pending });
  }

  // ---------- Step 1: wait for the local copies (changes 10, 11) ----------
  type Ready = { k: "ok"; audioKept: boolean } | { k: "wait"; why: "live" | "transcript" | "audio" } | { k: "held"; reason: "audio_not_saved" };
  function readiness(s: Session, st: { fetched: boolean }): Ready {
    if (s.status === "live") return { k: "wait", why: "live" };
    if (!store.hasLocalTranscript(s.id)) return { k: "wait", why: "transcript" };
    if (!deps.audio.enabled()) return { k: "ok", audioKept: false };
    const a = s.audio;
    if (a === null) return { k: "held", reason: "audio_not_saved" };          // he deleted the recording himself
    if (a === undefined || a.state === "pending") return { k: "wait", why: "audio" };
    if (a.state === "saved") return deps.audio.savedFileOk(s) ? { k: "ok", audioKept: true } : { k: "held", reason: "audio_not_saved" };
    if (a.state === "unavailable") return { k: "ok", audioKept: false };
    if (!st.fetched) {                                                         // failed: one more try, then held
      st.fetched = true;
      try { deps.audio.fetchNow(s.id); } catch { /* the wait below decides */ }
      return { k: "wait", why: "audio" };
    }
    return { k: "held", reason: "audio_not_saved" };
  }
  const isDeleted = (s: Session) => s.phonic_cleanup?.state === "deleted";

  async function run(id: string, trigger: Trigger): Promise<PhonicCleanup> {
    let s = store.getSession(id);
    if (!s) return newCtx(id, trigger).rec;
    if (trigger === "auto" && !s.input.phonic_auto_delete) return s.phonic_cleanup ?? newCtx(id, trigger).rec;   // never touched
    const prev = s.phonic_cleanup;
    if (prev?.state === "deleted" && prev.verified) return prev;
    const ctx = newCtx(id, trigger);
    // Review SHOULD 1: confirm only when the record says deleted; otherwise delete (idempotent: a 404 counts as gone).
    if (prev?.state === "deleted") {
      ctx.rec = { ...prev };
      return confirmFromSession(ctx, s);
    }
    write(ctx, { state: "waiting", message: CLEANUP_MSG.waiting });
    const deadline = deps.now() + CLEANUP_TIMING.waitMaxMs;
    const st = { fetched: false };
    const timedOut = (r: Extract<Ready, { k: "wait" }>) => r.why === "transcript"
      ? write(ctx, { state: "held", reason: "no_transcript", message: CLEANUP_MSG.noTranscript })
      : r.why === "audio"
        ? write(ctx, { state: "held", reason: "audio_not_saved", message: CLEANUP_MSG.audioNotSaved })
        : write(ctx, { state: "failed", reason: "call_active", message: CLEANUP_MSG.callActive });
    for (;;) {
      s = store.getSession(id);
      if (!s) return ctx.rec;                                                    // change 18 covers session deletion
      if (isDeleted(s)) {                                                        // the manual route deleted it meanwhile
        ctx.rec = { ...s.phonic_cleanup! };
        return confirmFromSession(ctx, s);
      }
      const r = readiness(s, st);
      if (r.k === "held") return write(ctx, { state: "held", reason: r.reason, message: CLEANUP_MSG.audioNotSaved });
      if (r.k === "wait") {
        if (deps.now() >= deadline) return timedOut(r);
        await deps.sleep(CLEANUP_TIMING.pollMs);
        continue;
      }
      // The local copies are safe. Wait for every call to end OUTSIDE the lock, then match and delete under it.
      const active = await waitAllEnded(ctx, s);
      if (active) return fail(ctx, active);
      const res = await withLock(id, async () => {
        const fresh = store.getSession(id);
        if (!fresh) return "gone" as const;
        if (isDeleted(fresh)) return "confirm" as const;
        const again = readiness(fresh, st);                                      // review SHOULD 4
        if (again.k !== "ok") return again;
        return deleteAll(ctx, RUNNER_LOCKED, again.audioKept);
      });
      if (res === "gone") return ctx.rec;
      if (res === "confirm") {
        const fresh = store.getSession(id);
        if (!fresh) return ctx.rec;
        ctx.rec = { ...fresh.phonic_cleanup! };
        return confirmFromSession(ctx, fresh);
      }
      if ("k" in res) {
        if (res.k === "held") return write(ctx, { state: "held", reason: res.reason, message: CLEANUP_MSG.audioNotSaved });
        if (deps.now() >= deadline) return timedOut(res as Extract<Ready, { k: "wait" }>);
        await deps.sleep(CLEANUP_TIMING.pollMs);
        continue;
      }
      if (res.rec.state !== "deleted" || res.rec.verified) return res.rec;
      return confirm(ctx, res.ids, res.gone);
    }
  }

  function schedule(id: string, trigger: "auto"): Promise<PhonicCleanup | null> {
    const cur = inflight.get(id);
    if (cur) return cur;
    const s = store.getSession(id);
    if (!s || !s.input.phonic_auto_delete) return Promise.resolve(s?.phonic_cleanup ?? null);
    if (s.phonic_cleanup?.state === "deleted" && s.phonic_cleanup.verified) return Promise.resolve(s.phonic_cleanup);
    const p: Promise<PhonicCleanup | null> = run(id, trigger)
      .catch(() => { deps.log(`[phonic-cleanup] session=${id} state=error`); return null; })
      .finally(() => { if (inflight.get(id) === p) inflight.delete(id); });
    inflight.set(id, p);
    return p;
  }

  function toHttp(f: Failure | PhonicCleanup, trigger: "manual" | "session_delete", status: number): HttpError {
    if (trigger === "session_delete") {
      return f.reason === "not_matched"
        ? new HttpError(409, "phonic_not_matched", CLEANUP_MSG.sessionNotMatched)
        : new HttpError(409, "phonic_delete_failed", CLEANUP_MSG.sessionDeleteFailed);
    }
    if (f.reason === "not_matched") return new HttpError(409, "not_matched", f.message ?? CLEANUP_MSG.notMatched);
    if (f.reason === "call_active") return new HttpError(409, "call_active", CLEANUP_MSG.callActive);
    if (f.reason === "no_transcript") return new HttpError(409, "no_transcript", "Save a transcript locally before deleting from Phonic.");
    if (f.reason === "audio_not_saved") return new HttpError(409, "audio_not_saved", "The recording isn't saved on this computer yet.");
    const st = [402, 403, 409, 429].includes(status) ? status : 502;
    return new HttpError(st, `phonic_${status || "error"}`, f.message ?? CLEANUP_MSG.phonicFallback);
  }

  async function deleteNow(s0: Session, opts: { trigger: "manual" | "session_delete"; withoutAudio: boolean; keepOnPhonic?: boolean }): Promise<PhonicCleanup | null> {
    const id = s0.id;
    if (opts.trigger === "session_delete") {
      // Change 18: only an auto-delete session that may still have a call on Phonic; review SHOULD 9: his explicit
      // "delete here, keep on Phonic" skips Phonic entirely.
      if (opts.keepOnPhonic || !s0.input.phonic_auto_delete) return null;
      if (s0.phonic_deleted && isDeleted(s0)) return null;
      if (!s0.conversation_id && !s0.started_at && !(s0.call_in?.attempts?.length)) return null;
    }
    // Review M3: a page request never waits behind a running delete.
    if (locks.has(id)) throw new HttpError(409, "cleanup_busy", CLEANUP_MSG.busy);
    // Review M2: the manual route's own guards, re-checked after Phonic's turns are kept and before any DELETE.
    const guard: Guard | null = opts.trigger !== "manual" ? null : (s) => {
      if (!store.hasLocalTranscript(s.id)) return { reason: "no_transcript", message: CLEANUP_MSG.noTranscript, status: 0 };
      if (!opts.withoutAudio && deps.audio.enabled() && !deps.audio.savedFileOk(s) && s.audio?.state !== "unavailable") {
        return { reason: "audio_not_saved", message: CLEANUP_MSG.audioNotSaved, status: 0 };
      }
      return null;
    };
    const work = withLock(id, async () => {
      const s = store.getSession(id) ?? s0;
      const ctx = ctxFrom(s, opts.trigger);
      ctx.rec = { ...ctx.rec, trigger: opts.trigger };
      const audioKept = deps.audio.enabled() && deps.audio.savedFileOk(s);
      const r = await deleteAll(ctx, INTERACTIVE, audioKept, guard);
      return { ctx, r };
    });
    let out: Awaited<typeof work>;
    if (opts.trigger === "session_delete") {
      // Change 18: bounded to 20 s; past that the session is kept (the delete may still finish in the background).
      const timeout = new Promise<"timeout">((resolve) => deps.later(() => resolve("timeout"), CLEANUP_TIMING.sessionDeleteMaxMs));
      const v = await Promise.race([work, timeout]);
      if (v === "timeout") throw new HttpError(409, "phonic_delete_failed", CLEANUP_MSG.sessionDeleteFailed);
      out = v;
    } else {
      out = await work;
    }
    const { ctx, r } = out;
    if (r.refused) throw toHttp(r.refused, opts.trigger, 0);
    if (r.rec.state === "failed") {
      // A session with nothing linked on Phonic may still be deleted locally.
      if (opts.trigger === "session_delete" && r.rec.message === CLEANUP_MSG.noConversation) return r.rec;
      throw toHttp(r.rec, opts.trigger, ctx.status);
    }
    if (r.rec.state === "deleted" && !r.rec.verified && opts.trigger === "manual" && !inflight.has(id)) {
      const p = confirm(ctx, r.ids, r.gone).catch(() => null);
      inflight.set(id, p);
      void p.finally(() => { if (inflight.get(id) === p) inflight.delete(id); });
    }
    return r.rec;
  }

  function noteHeld(id: string, reason: "no_transcript"): void {
    const s = store.getSession(id);
    if (!s || !s.input.phonic_auto_delete || s.phonic_deleted || inflight.has(id)) return;
    if (s.phonic_cleanup?.state === "deleted") return;
    const ctx = ctxFrom(s, "auto");
    write(ctx, { state: "held", trigger: "auto", reason, verified: false, message: CLEANUP_MSG.noTranscript });
  }

  /** Re-checks are run one at a time; runners are started without waiting for each other (review nit). A session held
   *  for audio_not_saved whose recording has since been saved is picked up again. */
  async function recoverOnBoot(): Promise<void> {
    const started: Promise<unknown>[] = [];
    for (const id of store.listSessionIds()) {
      try {
        const s = store.getSession(id);
        if (!s?.input.phonic_auto_delete) continue;
        const c = s.phonic_cleanup;
        if (c && (c.state === "waiting" || c.state === "deleting")) started.push(schedule(id, "auto"));
        else if (c && c.state === "deleted" && !c.verified) await recheck(id);
        else if (c && c.state === "held" && c.reason === "audio_not_saved" && s.audio?.state === "saved" && deps.audio.savedFileOk(s)) started.push(schedule(id, "auto"));
        else if (!c && s.conversation_id && !s.phonic_deleted
          && (s.status === "done" || (s.status === "error" && s.error?.stage === "feedback"))) started.push(schedule(id, "auto"));
        // Otherwise held and failed wait for him.
      } catch { /* next session */ }
    }
    await Promise.allSettled(started);
  }

  return { run, schedule, deleteNow, noteHeld, recheck, recoverOnBoot };
}

// ---------- Real dependencies ----------

function usable(turns: unknown): boolean {
  return Array.isArray(turns) && turns.some((t) => t && t.role === "user" && typeof t.text === "string" && t.text.trim());
}

/** Phonic calls from the clean-up never retry inside the SDK and time out after 10 s (review M3). */
const CLEANUP_REQ = { maxRetries: 0, timeoutInSeconds: 10 } as const;

export function realCleanupDeps(): CleanupDeps {
  return {
    phonic: {
      getConversation: async (id) => {
        try {
          const res = await phonic.phonicClient().conversations.get(id, {}, CLEANUP_REQ);
          return res.conversation as unknown as CleanupConversation;
        } catch (e) { throw phonic.toPhonicApiError(e); }
      },
      deleteConversation: async (id) => {
        try { await phonic.phonicClient().conversations.delete(id, CLEANUP_REQ); } catch (e) { throw phonic.toPhonicApiError(e); }
      },
      listByExternalId: async (externalId) => {
        try {
          const res = await phonic.phonicClient().conversations.list({ external_id: externalId, limit: 20 }, CLEANUP_REQ);
          return phonic.conversationsFromListResponse(res) as unknown as CleanupConversation[];
        } catch (e) { throw phonic.toPhonicApiError(e); }
      },
      toTurns: (conv) => phonic.conversationToTurns(conv),
    },
    audio: {
      enabled: () => audio.audioEnabled(),
      fetchNow: (id) => { audio.fetchNow(id); },
      cancelCapture: (id) => audio.cancelCapture(id),
      markPhonicDeleted: (id) => audio.markPhonicDeleted(id),
      savedFileOk: (s) => {
        const f = audio.audioFilePath(s);
        if (!f) return false;
        try { return fs.statSync(f.abs).size > 0; } catch { return false; }
      },
    },
    store: {
      getSession,
      updateSession,
      listSessionIds: () => listSessions().map((li) => li.id),
      hasLocalTranscript: (id) => usable(readJsonArtifact<Turn[]>(id, "transcript.json"))
        || usable(readJsonArtifact<ClientTranscriptPayload>(id, "transcript.client.json")?.turns),
      hasPhonicTranscriptFile: (id) => readTextArtifact(id, "transcript.json") !== null,
      writePhonicTranscript: (id, turns) => { if (readTextArtifact(id, "transcript.json") === null) writeArtifact(id, "transcript.json", turns); },
      writeExtraTranscript: (id, n, turns) => {
        if (!SESSION_ID_RE.test(id) || !Number.isInteger(n) || n < 1 || n > 99) return;
        const dir = path.join(config.dataDir, "sessions", id);
        const file = path.join(dir, `transcript.extra-${n}.json`);
        if (!fs.existsSync(dir) || fs.existsSync(file)) return;
        const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(turns, null, 2), "utf8");
        fs.renameSync(tmp, file);
      },
    },
    sleep: (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); }),
    now: () => Date.now(),
    later: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); },
    log: (line) => console.log(line),
  };
}

let defaultCore: CleanupCore | null = null;
function core(): CleanupCore {
  if (!defaultCore) defaultCore = createCleanupCore(realCleanupDeps());
  return defaultCore;
}

// ---------- Fixed signatures (Gate contract) ----------

/** Fire-and-forget, idempotent, never throws. Only sessions with input.phonic_auto_delete are touched. */
export function schedulePhonicCleanup(id: string, trigger: "auto"): void {
  try { void core().schedule(id, trigger).catch(() => undefined); } catch { /* never reaches the caller */ }
}

/** flows.ts no-transcript branch: the notes page says the call is still on Phonic. */
export function notePhonicCleanupHeld(id: string, reason: "no_transcript"): void {
  try { core().noteHeld(id, reason); } catch { /* never reaches the caller */ }
}

/** The manual route and session delete: step 2 now. Throws HttpError; resolves once every DELETE is accepted.
 *  `keepOnPhonic` (session delete only) is his explicit "delete here, keep the call on Phonic". */
export async function deletePhonicDataNow(s: Session, opts: { trigger: "manual" | "session_delete"; withoutAudio: boolean; keepOnPhonic?: boolean }): Promise<void> {
  await core().deleteNow(s, opts);
}

/** After audio.recoverOnBoot(): in the background. */
export function phonicCleanupRecoverOnBoot(): void {
  try { void core().recoverOnBoot().catch(() => undefined); } catch { /* never reaches the caller */ }
}
