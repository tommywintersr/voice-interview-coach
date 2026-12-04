// pnpm setup:agent — keep the interview-practice agent at rest. NEVER upserts an existing agent.
// (docs/plans/phone-in.md §5 Scripts, gate item 5.) The agent holds the Phonic phone number; an upsert
// may treat an absent phone_number as "no number" and release it.
//
//   --check   GETs only: prints the diff against the neutral + stable fields and the line status. Recommended.
//   (none)    GET → PATCH (allowlisted NEUTRAL_PATCH and STABLE_PATCH, only if they differ) → GET;
//             exits 2 with "NUMBER CHANGED" if phone_numbers differs from the first GET.
//   --create  Only when the GET returned 404: creates the agent. Without the flag the script exits 1.
//
// Touches no other agent. Never sends phone_number or any number field. Never prints the API key.
import type { Phonic } from "phonic";
import { AGENT_NAME } from "../server/types.ts";
import {
  BUILT_IN_TOOL_CONFIGS, IDLE_SETTINGS, NEUTRAL_PATCH, TOOL_NAMES, buildStablePatch, diffSent, getAgent,
  patchAgent, patchAgentStable, phonicClient, sameValue, toPhonicApiError,
} from "../server/phonic.ts";

const args = new Set(process.argv.slice(2));
const CHECK = args.has("--check");
const CREATE = args.has("--create");
for (const a of args) {
  if (a !== "--check" && a !== "--create") {
    console.error(`Unknown argument "${a}". This script only manages the "${AGENT_NAME}" agent. Use --check or --create.`);
    process.exit(1);
  }
}

const STABLE = buildStablePatch();

function show(v: unknown): string {
  const s = JSON.stringify(v);
  return s && s.length > 120 ? `${s.slice(0, 117)}...` : s;
}

function report(agent: Phonic.Agent): { neutralDiff: string[]; stableDiff: string[] } {
  const neutralDiff = diffSent(NEUTRAL_PATCH, agent);
  const stableDiff = diffSent(STABLE, agent);
  const got = agent as unknown as Record<string, unknown>;
  const sent = { ...NEUTRAL_PATCH, ...STABLE } as Record<string, unknown>;
  console.log(`Agent ${AGENT_NAME}: id=${agent.id} disabled=${agent.is_disabled} audio_format=${agent.audio_format}`);
  console.log(`  phone numbers attached: ${agent.phone_numbers?.length ?? 0}${agent.phone_numbers?.length ? ` (${agent.phone_numbers.join(", ")})` : ""}`);
  console.log(`  configuration_endpoint: ${agent.configuration_endpoint ? "set" : "null"}`);
  const neutral = agent.system_prompt === NEUTRAL_PATCH.system_prompt && agent.welcome_message === NEUTRAL_PATCH.welcome_message;
  console.log(`  line status: ${neutral ? "neutral (no session armed)" : "NOT neutral (armed, or never set to the new neutral text)"}`);
  const diffs = [...neutralDiff, ...stableDiff];
  if (!diffs.length) console.log("  neutral + stable fields: all match");
  for (const k of diffs) {
    // Prompt text is the neutral line or an armed interview; print only its length.
    const isText = k === "system_prompt";
    console.log(`  differs: ${k}\n    want: ${isText ? `${String(sent[k]).length} chars` : show(sent[k])}\n    have: ${isText ? `${String(got[k] ?? "").length} chars` : show(got[k])}`);
  }
  return { neutralDiff, stableDiff };
}

async function createAgent(): Promise<void> {
  // The single guarded create path: reachable only after a 404 GET with --create.
  const body: Phonic.UpsertAgentRequest = {
    name: AGENT_NAME,
    project: STABLE.project,
    model: STABLE.model,
    intelligence_level: STABLE.intelligence_level,
    default_language: STABLE.default_language,
    timezone: STABLE.timezone,
    voice_id: NEUTRAL_PATCH.voice_id,
    audio_speed: NEUTRAL_PATCH.audio_speed,
    turn_taking: NEUTRAL_PATCH.turn_taking,
    min_words_to_interrupt: NEUTRAL_PATCH.min_words_to_interrupt,
    tools: [...TOOL_NAMES],
    built_in_tool_configs: BUILT_IN_TOOL_CONFIGS,
    ...IDLE_SETTINGS,
    no_input_end_conversation_sec: NEUTRAL_PATCH.no_input_end_conversation_sec,
    detect_voicemail_tone: false,
    system_prompt: NEUTRAL_PATCH.system_prompt,
    welcome_message: NEUTRAL_PATCH.welcome_message,
    generate_welcome_message: false,
    is_welcome_message_interruptible: false,
    max_conversation_duration_sec: NEUTRAL_PATCH.max_conversation_duration_sec,
    boosted_keywords: [],
    template_variables: {},
  };
  for (const k of ["phone_number", "custom_phone_number", "custom_phone_numbers"]) {
    if (k in body) throw new Error(`refusing to send ${k}`);
  }
  const up = await phonicClient().agents.upsert(body, { maxRetries: 0, timeoutInSeconds: 30 }); // guarded: 404 + --create only
  if (!up.inserted) throw new Error("Expected a new agent, but Phonic reports an existing one was updated. Stop and check the dashboard.");
  console.log(`Created ${AGENT_NAME}: id=${up.agent.id}. It has no phone number; add one in the Phonic dashboard.`);
}

async function main() {
  let agent: Phonic.Agent;
  try {
    agent = await getAgent();
  } catch (e) {
    const err = toPhonicApiError(e);
    if (err.status !== 404) throw e;
    if (CHECK) {
      console.log(`Agent ${AGENT_NAME} does not exist. Run pnpm setup:agent --create to create it.`);
      process.exit(1);
    }
    if (!CREATE) {
      console.log(`Agent ${AGENT_NAME} does not exist. Would create it with the neutral and stable fields (no phone number).`);
      console.log("Nothing was sent. Run again with --create to create it.");
      process.exit(1);
    }
    await createAgent();
    return;
  }

  const before = [...(agent.phone_numbers ?? [])];
  const { neutralDiff, stableDiff } = report(agent);
  if (CHECK) return;
  if (CREATE) console.log("--create ignored: the agent already exists (an existing agent is never upserted).");
  if (!neutralDiff.length && !stableDiff.length) {
    console.log("Nothing to update. No PATCH sent.");
    return;
  }

  if (neutralDiff.length) {
    const t0 = Date.now();
    await patchAgent(NEUTRAL_PATCH);
    console.log(`PATCH neutral fields: ${Date.now() - t0} ms`);
  }
  if (stableDiff.length) {
    const t0 = Date.now();
    await patchAgentStable(STABLE);
    console.log(`PATCH stable fields: ${Date.now() - t0} ms`);
  }

  const after = await getAgent();
  if (!sameValue(after.phone_numbers ?? [], before)) {
    console.error(`NUMBER CHANGED: before ${JSON.stringify(before)}, after ${JSON.stringify(after.phone_numbers ?? [])}. Check the Phonic dashboard.`);
    process.exit(2);
  }
  console.log("\nAfter update:");
  const left = report(after);
  if (left.neutralDiff.length || left.stableDiff.length) {
    console.error("Some fields did not take the update (see above).");
    process.exit(1);
  }
}

main().catch((e) => {
  if (e instanceof Error && !e.name.startsWith("Phonic")) {
    console.error(`setup:agent failed: ${e.message}`);
    process.exit(1);
  }
  const err = toPhonicApiError(e);
  console.error(`setup:agent failed: ${err.message}. ${err.userMessage}`);
  if (err.paramErrors.length) console.error(`param_errors: ${err.paramErrors.join(", ")}`);
  process.exit(1);
});
