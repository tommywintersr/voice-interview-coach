// Phonic REST wrapper (gate items 6, 10, 11, 15, 17). Server-only: the API key never leaves this process.
// Logging rule: ids, sizes, durations, status codes only. Never the key, tokens, phone numbers, prompts or transcript text.
import { PhonicClient, PhonicError, PhonicTimeoutError, type Phonic } from "phonic";
import { config } from "./config.ts";
import { AGENT_NAME } from "./types.ts";
import type { CallStatus, ComposedConversation, Session, Turn } from "./types.ts";

// ---------- Client ----------
let _client: PhonicClient | null = null;
export function phonicClient(): PhonicClient {
  if (!_client) _client = new PhonicClient({ apiKey: config.phonicApiKey, timeoutInSeconds: 30 });
  return _client;
}

// ---------- Shared agent / conversation settings (gate item 4) ----------
export const TOOL_NAMES = ["natural_conversation_ending", "choose_not_to_respond"] as const;

// Agent form: the whole map is always sent, because an update replaces it.
export const BUILT_IN_TOOL_CONFIGS: Phonic.BuiltInToolConfigs = {
  tool_natural_conversation_ending: { speech_before_tool_call: "required" },
  tool_choose_not_to_respond: { respond_after_sec: 10 },
};

// Conversation form. The WS `config` and the outbound `config` have no `built_in_tool_configs`
// field (checked in the SDK types, asyncapi.json and openapi.json; unknown fields are rejected).
// The documented per-conversation way is a built-in tool object in `tools`, carrying the same settings.
export const CONVERSATION_TOOLS: Phonic.BuiltInToolDefinition[] = [
  { type: "built_in", name: "natural_conversation_ending", tool_config: { speech_before_tool_call: "required" } },
  { type: "built_in", name: "choose_not_to_respond", tool_config: { respond_after_sec: 10 } },
];

export const IDLE_SETTINGS = {
  no_input_poke_sec: 25,
  no_input_poke_text: "Take your time. Let me know when you're ready.",
  generate_no_input_poke_text: false,
  no_input_end_conversation_sec: 120,
} as const;

export const AUDIO_FORMAT = "pcm_44100" as const;

/** Gate item 10: ttl = min(3600, length_min * 60 + 600). */
export function webTokenTtlSec(lengthMin: number): number {
  return Math.min(3600, lengthMin * 60 + 600);
}

// ---------- Errors ----------
export class PhonicApiError extends Error {
  status: number;
  code: string | null;
  userMessage: string;
  paramErrors: string[];
  constructor(status: number, code: string | null, userMessage: string, paramErrors: string[] = []) {
    super(`Phonic API error ${status || "network"}${code ? ` (${code})` : ""}`);
    this.name = "PhonicApiError";
    this.status = status;
    this.code = code;
    this.userMessage = userMessage;
    this.paramErrors = paramErrors;
  }
}

function userMessageFor(status: number, code: string | null, paramErrors: string[]): string {
  switch (status) {
    case 0:
      return code === "timeout"
        ? "Phonic did not respond in time. Try again."
        : "Could not reach Phonic. Check your internet connection and try again.";
    case 400:
      return paramErrors.length
        ? `Phonic rejected the interview settings (${paramErrors.join(", ")}).`
        : "Phonic rejected the request as invalid.";
    case 401:
      return "Phonic rejected the API key. Check PHONIC_API_KEY in .env.";
    case 402:
      return "Add a payment method in the Phonic dashboard, then try again.";
    case 403:
      if (code === "international_calling_not_permitted")
        return "Phonic cannot call this number: international calling is not permitted for it.";
      if (code === "phone_number_blocked") return "Phonic has blocked calls to this number.";
      return "Phonic refused the request (403).";
    case 404:
      return `Phonic could not find that resource. If this was a call, check the ${AGENT_NAME} agent with pnpm setup:agent --check.`;
    case 409:
      if (code === "no_answer") return "No answer. Try again?";
      if (code === "call_ended") return "The call ended before it connected. Try again?";
      if (code === "sip_call_failed") return "The call could not be connected. Try again?";
      return `Phonic could not place the call${code ? ` (${code})` : ""}. The agent may be disabled.`;
    case 422:
      return `Phonic could not start the conversation with these settings${code ? ` (${code})` : ""}.`;
    case 429:
      return "Phonic is rate-limiting this account or the concurrent-call limit is reached. Wait a minute and try again.";
    case 503:
      return "Phonic is at capacity right now. Try again in a minute.";
    default:
      return status >= 500 ? `Phonic had a server error (${status}). Try again shortly.` : `Phonic request failed (${status}).`;
  }
}

export function toPhonicApiError(e: unknown): PhonicApiError {
  if (e instanceof PhonicApiError) return e;
  // Duck-typed as well as instanceof, so a second copy of the SDK (CJS vs ESM build) still maps correctly.
  const name = e && typeof e === "object" ? (e as { name?: unknown }).name : undefined;
  if (e instanceof PhonicTimeoutError || name === "PhonicTimeoutError") {
    return new PhonicApiError(0, "timeout", userMessageFor(0, "timeout", []));
  }
  if (e instanceof PhonicError || name === "PhonicError") {
    const pe0 = e as { statusCode?: number; body?: unknown };
    const status = pe0.statusCode ?? 0;
    const body = (pe0.body ?? null) as { error?: { code?: unknown }; param_errors?: unknown } | null;
    const code = typeof body?.error?.code === "string" ? body.error.code : null;
    const pe = body?.param_errors;
    const paramErrors = pe && typeof pe === "object" ? Object.keys(pe as object) : [];
    return new PhonicApiError(status, code, userMessageFor(status, code, paramErrors), paramErrors);
  }
  return new PhonicApiError(0, "network", userMessageFor(0, "network", []));
}

async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw toPhonicApiError(e);
  }
}

// ---------- Tokens (gate item 10) ----------
export async function mintSessionToken(ttlSec: number): Promise<string> {
  const ttl = Math.max(60, Math.min(3600, Math.round(ttlSec)));
  const res = await call(() => phonicClient().auth.createSessionToken({ ttl_seconds: ttl }, { maxRetries: 1 }));
  return res.session_token;
}

// ---------- Conversation configs (gate items 4, 11, 15, 17) ----------
// Rule L (phone-in plan §1): every field the arm/disarm PATCH sets is also sent inline here,
// so a browser or outbound conversation never inherits a phone value from the shared agent.
export const WEB_AUDIO_SPEED = 1.2;
export const PHONE_AUDIO_SPEED = 1.0;
/** Call me (outbound) speaks at the phone speed, like dial-in (docs/plans/phone-next.md 1.3). The browser stays at WEB_AUDIO_SPEED. */
export const OUTBOUND_AUDIO_SPEED = PHONE_AUDIO_SPEED;
export const MIN_WORDS_TO_INTERRUPT = 2;
/** Pinned inline so web and outbound conversations cannot drift if Phonic's default model changes
 *  (the agent itself is pinned by buildStablePatch). docs/research/phonic-updates.md TODO 2. */
export const CONVERSATION_MODEL = "phonic-1" as const;

export function perSessionFields(session: Session, c: ComposedConversation) {
  return {
    agent: AGENT_NAME,
    model: CONVERSATION_MODEL,
    system_prompt: c.system_prompt,
    welcome_message: c.welcome_message,
    generate_welcome_message: false,
    is_welcome_message_interruptible: false,
    voice_id: session.input.voice_id,
    audio_speed: c.audio_speed ?? WEB_AUDIO_SPEED,
    min_words_to_interrupt: MIN_WORDS_TO_INTERRUPT,
    boosted_keywords: c.boosted_keywords,
    max_conversation_duration_sec: c.max_conversation_duration_sec,
    turn_taking: c.turn_taking,
    detect_voicemail_tone: false,
    ...IDLE_SETTINGS,
    tools: CONVERSATION_TOOLS,
  };
}

/** The full WebSocket `config` message (type:"config" included). */
export function buildWebConfig(session: Session, c: ComposedConversation): Record<string, unknown> {
  const cfg: Phonic.ConfigPayload = {
    type: "config",
    ...perSessionFields(session, c),
    input_format: AUDIO_FORMAT,
    output_format: AUDIO_FORMAT,
    external_id: session.id,
  };
  return cfg as unknown as Record<string, unknown>;
}

/** Outbound `config`: same per-session fields, no formats (phone audio) and no external_id (not in the schema). */
export function buildOutboundConfig(session: Session, c: ComposedConversation): Phonic.OutboundCallConfig {
  return { ...perSessionFields(session, c), audio_speed: OUTBOUND_AUDIO_SPEED };
}

const OUTBOUND_OPTS = { maxRetries: 0, timeoutInSeconds: 90 } as const;

/** Outbound dry run only (validates config and prompt size without dialling). */
export async function outboundDryRun(session: Session, c: ComposedConversation, toNumber: string): Promise<void> {
  const res = await call(() =>
    phonicClient().conversations.outboundCall(
      { to_phone_number: toNumber, config: buildOutboundConfig(session, c), dry_run: true },
      OUTBOUND_OPTS,
    ),
  );
  if (res.dry_run !== true) throw new PhonicApiError(0, "unexpected_response", "Phonic did not confirm the dry run.");
}

/** Dry run, then the real call with the identical body. Never retried. Returns conversation_id. */
export async function outboundCall(session: Session, c: ComposedConversation, toNumber: string): Promise<string> {
  await outboundDryRun(session, c, toNumber);
  const res = await call(() =>
    phonicClient().conversations.outboundCall(
      { to_phone_number: toNumber, config: buildOutboundConfig(session, c), dry_run: false },
      OUTBOUND_OPTS,
    ),
  );
  const id = res.conversation_id;
  if (typeof id !== "string" || !id) {
    throw new PhonicApiError(0, "unexpected_response", "Phonic did not return a conversation id for the call.");
  }
  return id;
}

export async function cancelConversation(conversationId: string): Promise<void> {
  await call(() => phonicClient().conversations.cancel(conversationId, { maxRetries: 0 }));
}

export async function deleteConversation(conversationId: string): Promise<void> {
  await call(() => phonicClient().conversations.delete(conversationId, { maxRetries: 1 }));
}

export async function getConversation(conversationId: string): Promise<Phonic.Conversation> {
  const res = await call(() => phonicClient().conversations.get(conversationId));
  return res.conversation;
}

export async function getCallStatus(conversationId: string): Promise<CallStatus> {
  const conv = await getConversation(conversationId);
  return { ended: !!conv.ended_at, ended_by: conv.ended_by ?? null };
}

// ---------- external_id lookup (gate item 6) ----------
/** Extracts the conversation list from either response shape: {conversation} (exactly one match) or {conversations: []}. */
export function conversationsFromListResponse(res: unknown): Phonic.Conversation[] {
  if (!res || typeof res !== "object") return [];
  const r = res as { conversation?: unknown; conversations?: unknown };
  if (r.conversation && typeof r.conversation === "object") return [r.conversation as Phonic.Conversation];
  if (Array.isArray(r.conversations)) return r.conversations as Phonic.Conversation[];
  return [];
}

export async function findConversationIdByExternalId(externalId: string): Promise<string | null> {
  const res = await call(() => phonicClient().conversations.list({ external_id: externalId, limit: 20 }));
  const matches = conversationsFromListResponse(res).filter(
    (c) => c && typeof c.id === "string" && (c.external_id == null || c.external_id === externalId),
  );
  if (!matches.length) return null;
  matches.sort((a, b) => Date.parse(b.started_at ?? "") - Date.parse(a.started_at ?? "") || 0);
  return matches[0].id;
}

// ---------- Transcript normalization (gate item 6) ----------
interface RawItem {
  item_idx?: unknown;
  role?: unknown;
  live_transcript?: unknown;
  post_call_transcript?: unknown;
  duration_ms?: unknown;
  started_at?: unknown;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** post_call ?? live; drop empty; merge consecutive same-role turns (join with a space, sum duration_ms, keep first started_at). */
export function conversationToTurns(conv: unknown): Turn[] {
  if (!conv || typeof conv !== "object") return [];
  const o = conv as { conversation?: unknown; items?: unknown };
  const c = (o.conversation && typeof o.conversation === "object" ? o.conversation : o) as { items?: unknown };
  const items = Array.isArray(c.items) ? (c.items as RawItem[]) : [];
  const sorted = items
    .map((it, i) => ({ it, order: typeof it?.item_idx === "number" ? it.item_idx : i }))
    .sort((a, b) => a.order - b.order)
    .map((x) => x.it);

  const turns: Turn[] = [];
  for (const it of sorted) {
    if (!it || (it.role !== "assistant" && it.role !== "user")) continue;
    const text = str(it.post_call_transcript) || str(it.live_transcript);
    if (!text) continue;
    const dur = typeof it.duration_ms === "number" && Number.isFinite(it.duration_ms) ? it.duration_ms : null;
    const started = typeof it.started_at === "string" ? it.started_at : "";
    const last = turns[turns.length - 1];
    if (last && last.role === it.role) {
      last.text = `${last.text} ${text}`;
      last.duration_ms = last.duration_ms !== null && dur !== null ? last.duration_ms + dur : null;
      if (!last.started_at) last.started_at = started;
      continue;
    }
    turns.push({ idx: turns.length, role: it.role, text, started_at: started, duration_ms: dur, source: "phonic" });
  }
  return turns;
}

function isPermanent(e: PhonicApiError): boolean {
  return e.status === 400 || e.status === 401 || e.status === 403 || e.status === 404;
}

/**
 * Polls GET /conversations/{id} until ended_at is set and at least one user turn has text.
 * Default: every 2 s for up to 60 s. Returns null on timeout or empty items.
 */
export async function waitForTranscript(
  conversationId: string,
  opts?: { timeoutMs?: number; intervalMs?: number; onAttempt?: (n: number) => void },
): Promise<{ turns: Turn[]; durationMs: number | null; interruptionsCount: number | null } | null> {
  const timeoutMs = opts?.timeoutMs ?? 60_000;
  const intervalMs = opts?.intervalMs ?? 2_000;
  const deadline = Date.now() + timeoutMs;
  let tries = 0;
  for (;;) {
    tries++;
    try { opts?.onAttempt?.(tries); } catch { /* progress is decoration */ }
    try {
      const conv = await getConversation(conversationId);
      if (conv.ended_at) {
        const turns = conversationToTurns(conv);
        if (turns.some((t) => t.role === "user" && t.text)) {
          const ic = conv.analysis?.interruptions_count;
          return {
            turns,
            durationMs: typeof conv.duration_ms === "number" ? conv.duration_ms : null,
            interruptionsCount: typeof ic === "number" ? ic : null,
          };
        }
      }
    } catch (e) {
      const err = toPhonicApiError(e);
      if (isPermanent(err)) throw err;
    }
    if (Date.now() + intervalMs > deadline) return null;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

// ---------- Agent PATCH: the phone line (docs/plans/phone-in.md §4) ----------
// The only calls to agents.update in the repo live below, behind exact-key allowlists.
// Never send phone_number, custom_phone_number(s), audio_format, name, slug, configuration_endpoint,
// template_variables, inbound_rollout* or outbound_number_pool: an allowlist miss is a thrown error.
export const AGENT_PROJECT = "main";
const AGENT_OPTS = { maxRetries: 0, timeoutInSeconds: 30 } as const;

export const ARM_KEYS = [
  "project", "system_prompt", "welcome_message", "generate_welcome_message", "is_welcome_message_interruptible",
  "voice_id", "audio_speed", "boosted_keywords", "max_conversation_duration_sec", "turn_taking",
  "min_words_to_interrupt", "no_input_poke_sec", "no_input_poke_text", "generate_no_input_poke_text",
  "no_input_end_conversation_sec", "tools", "built_in_tool_configs", "detect_voicemail_tone",
] as const;
export type ArmKey = (typeof ARM_KEYS)[number];

export interface AgentPatch {
  project: typeof AGENT_PROJECT;
  system_prompt: string;
  welcome_message: string;
  generate_welcome_message: false;
  is_welcome_message_interruptible: false;
  voice_id: string;
  audio_speed: number;
  boosted_keywords: string[];
  max_conversation_duration_sec: number;
  turn_taking: "patient" | "very_patient";
  min_words_to_interrupt: number;
  no_input_poke_sec: number;
  no_input_poke_text: string;
  generate_no_input_poke_text: boolean;
  no_input_end_conversation_sec: number;
  tools: (typeof TOOL_NAMES)[number][];
  built_in_tool_configs: Phonic.BuiltInToolConfigs;
  detect_voicemail_tone: false;
}

export const NEUTRAL_PROMPT =
  "No practice session is active. You have already told the caller. End the conversation now without saying anything else.";
export const NEUTRAL_WELCOME =
  "Hi, you've reached the practice interview line. There's no session set up right now, so I'll hang up. Goodbye.";

/** The agent at rest. Same key set as ARM_PATCH. audio_speed 1.2 keeps the agent as it was before this feature. */
export const NEUTRAL_PATCH: AgentPatch = Object.freeze({
  project: AGENT_PROJECT,
  system_prompt: NEUTRAL_PROMPT,
  welcome_message: NEUTRAL_WELCOME,
  generate_welcome_message: false,
  is_welcome_message_interruptible: false,
  voice_id: "nolan",
  audio_speed: WEB_AUDIO_SPEED,
  boosted_keywords: [],
  max_conversation_duration_sec: 45,
  turn_taking: "patient",
  min_words_to_interrupt: MIN_WORDS_TO_INTERRUPT,
  ...IDLE_SETTINGS,
  // 30 rather than the plan's 20: keeps end-of-silence after the 25 s poke (the 45 s cap ends the call first anyway).
  no_input_end_conversation_sec: 30,
  tools: [...TOOL_NAMES],
  built_in_tool_configs: BUILT_IN_TOOL_CONFIGS,
  detect_voicemail_tone: false,
}) as AgentPatch;

/** Arm body for one session: the composed call_in conversation on the agent that holds the number. */
export function buildArmPatch(session: Session, c: ComposedConversation): AgentPatch {
  return {
    project: AGENT_PROJECT,
    system_prompt: c.system_prompt,
    welcome_message: c.welcome_message,
    generate_welcome_message: false,
    is_welcome_message_interruptible: false,
    voice_id: session.input.voice_id,
    audio_speed: PHONE_AUDIO_SPEED,
    boosted_keywords: c.boosted_keywords,
    max_conversation_duration_sec: c.max_conversation_duration_sec,
    // Phone compose always uses ROUNDS[round].turn_taking (patient | very_patient); only web widens (call-sync G11).
    turn_taking: c.turn_taking as AgentPatch["turn_taking"],
    min_words_to_interrupt: MIN_WORDS_TO_INTERRUPT,
    ...IDLE_SETTINGS,
    tools: [...TOOL_NAMES],
    built_in_tool_configs: BUILT_IN_TOOL_CONFIGS,
    detect_voicemail_tone: false,
  };
}

/** Stable agent-level fields only setup-agent.ts sets. Never touched by the server. */
export const STABLE_KEYS = ["project", "model", "intelligence_level", "default_language", "timezone"] as const;
export interface StablePatch {
  project: typeof AGENT_PROJECT;
  model: "phonic-1";
  intelligence_level: "high";
  default_language: "en";
  timezone: string;
}
export function buildStablePatch(): StablePatch {
  return {
    project: AGENT_PROJECT,
    model: "phonic-1",
    intelligence_level: "high",
    default_language: "en",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

function assertExactKeys(body: object, allowed: readonly string[], label: string): void {
  const keys = Object.keys(body).sort();
  const want = [...allowed].sort();
  const extra = keys.filter((k) => !want.includes(k));
  const missing = want.filter((k) => !keys.includes(k));
  if (extra.length || missing.length) {
    throw new Error(`${label}: refusing to PATCH the agent (extra keys: ${extra.join(",") || "none"}; missing: ${missing.join(",") || "none"})`);
  }
}

export async function getAgent(): Promise<Phonic.Agent> {
  const res = await call(() => phonicClient().agents.get(AGENT_NAME, { project: AGENT_PROJECT }, AGENT_OPTS));
  if (res.agent.name !== AGENT_NAME) throw new PhonicApiError(0, "unexpected_agent", "Phonic returned a different agent.");
  return res.agent;
}

// One promise chain serialises every agent PATCH in this process.
let patchChain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = patchChain.then(fn, fn);
  patchChain = run.catch(() => undefined);
  return run;
}

/** Throws unless keys(body) is exactly ARM_KEYS. Pure; used by patchAgent and the offline check. */
export function assertArmKeys(body: object): void {
  assertExactKeys(body, ARM_KEYS, "patchAgent");
}

/** PATCH with exactly ARM_KEYS (arm or neutral). Anything else throws before the network. */
export function patchAgent(body: AgentPatch): Promise<void> {
  assertArmKeys(body);
  return serial(async () => {
    await call(() => phonicClient().agents.update(AGENT_NAME, body as Phonic.UpdateAgentRequest, AGENT_OPTS));
  });
}

/** PATCH with exactly STABLE_KEYS (setup-agent.ts only). */
export function patchAgentStable(body: StablePatch): Promise<void> {
  assertExactKeys(body, STABLE_KEYS, "patchAgentStable");
  return serial(async () => {
    await call(() => phonicClient().agents.update(AGENT_NAME, body as Phonic.UpdateAgentRequest, AGENT_OPTS));
  });
}

// ---------- Canonical compare (numbers via Number() on both sides) ----------
function canonValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonValue);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) out[k] = canonValue((v as Record<string, unknown>)[k]);
    return out;
  }
  if (typeof v === "string" && v.trim() !== "" && /^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v);
  return v;
}
export function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonValue(a)) === JSON.stringify(canonValue(b));
}

/** Keys (except project) whose GET value differs from what was sent. */
export function diffSent(sent: object, agent: Phonic.Agent): string[] {
  const got = agent as unknown as Record<string, unknown>;
  return Object.entries(sent)
    .filter(([k]) => k !== "project")
    .filter(([k, v]) => !sameValue(v, got[k]))
    .map(([k]) => k);
}

/** Line-safety facts that must hold after every PATCH. Returns problems, empty when fine. */
export function agentSafetyProblems(agent: Phonic.Agent, beforeNumbers: string[]): string[] {
  const out: string[] = [];
  if (!sameValue(agent.phone_numbers ?? [], beforeNumbers)) out.push("phone_numbers changed");
  if (agent.audio_format !== "mulaw_8000") out.push("audio_format is not mulaw_8000");
  if (agent.is_disabled !== false) out.push("agent is disabled");
  if (agent.configuration_endpoint !== null && agent.configuration_endpoint !== undefined) out.push("configuration_endpoint is set");
  return out;
}

export function isNeutral(agent: Phonic.Agent): boolean {
  return agent.system_prompt === NEUTRAL_PROMPT && agent.welcome_message === NEUTRAL_WELCOME;
}

export class LineSafetyError extends Error {
  kind: "no_number" | "number_changed" | "verify_failed";
  constructor(kind: LineSafetyError["kind"], message: string) {
    super(message);
    this.name = "LineSafetyError";
    this.kind = kind;
  }
}

export interface PatchResult {
  before: Phonic.Agent;
  after: Phonic.Agent;
  patch_ms: number;
  verify_ms: number;
  verify_gets: number;
}

/**
 * GET → PATCH → GET (retried each second for up to 10 s). Throws LineSafetyError when the agent has no number,
 * the number changed, or the sent keys did not stick. Never assigns or touches a number.
 */
export async function patchAndVerify(body: AgentPatch, opts?: { before?: Phonic.Agent }): Promise<PatchResult> {
  const before = opts?.before ?? (await getAgent());
  const beforeNumbers = [...(before.phone_numbers ?? [])];
  if (!beforeNumbers.length) {
    throw new LineSafetyError("no_number", "No phone number is attached to the agent. Add one in the Phonic dashboard.");
  }
  const t0 = Date.now();
  await patchAgent(body);
  const patchMs = Date.now() - t0;
  const t1 = Date.now();
  let gets = 0;
  let last: Phonic.Agent | null = null;
  let lastDiff: string[] = [];
  for (;;) {
    gets++;
    last = await getAgent();
    if (!sameValue(last.phone_numbers ?? [], beforeNumbers)) {
      throw new LineSafetyError("number_changed", "The agent's phone number changed. Check the Phonic dashboard; nothing more will be sent.");
    }
    lastDiff = [...diffSent(body, last), ...agentSafetyProblems(last, beforeNumbers)];
    if (!lastDiff.length) break;
    if (Date.now() - t1 >= 10_000) {
      throw new LineSafetyError("verify_failed", `The agent did not take the update (${lastDiff.join(", ")}).`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return { before, after: last, patch_ms: patchMs, verify_ms: Date.now() - t1, verify_gets: gets };
}

/** Conversations started at or after `iso` (newest first as Phonic returns them), one list call. */
export async function listConversationsSince(iso: string, limit = 20): Promise<Phonic.Conversation[]> {
  const res = await call(() =>
    phonicClient().conversations.list({ started_at_min: iso, limit }, { maxRetries: 0, timeoutInSeconds: 30 }),
  );
  return conversationsFromListResponse(res);
}
