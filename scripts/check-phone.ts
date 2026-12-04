// pnpm check:phone — checks for the phone line (docs/plans/phone-in.md §5 Scripts, §8).
//   (default)    offline checks, then read-only GETs (agent facts, line status, last 10 conversations)
//   --offline    offline checks only
//   --watch      read-only: poll the conversation list every 2 s for 3 minutes (plan §8 step 3)
//   --arm-cycle  MUTATING (needs the user's OK): neutral → arm a fixture → neutral, GET-PATCH-GET each,
//                asserting the number after every step. No call is placed.
// Never prints the API key, prompt text or a caller's number (only its length and first character).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Phonic } from "phonic";
import { config } from "../server/config.ts";
import {
  ARM_KEYS, BUILT_IN_TOOL_CONFIGS, CONVERSATION_TOOLS, LineSafetyError, MIN_WORDS_TO_INTERRUPT, NEUTRAL_PATCH,
  NEUTRAL_PROMPT, TOOL_NAMES, WEB_AUDIO_SPEED, PHONE_AUDIO_SPEED, buildArmPatch, conversationsFromListResponse,
  assertArmKeys, getAgent, isNeutral, patchAndVerify, perSessionFields, phonicClient, sameValue, toPhonicApiError,
  type AgentPatch, type PatchResult,
} from "../server/phonic.ts";
import { callerInfo, classifyEnded, matchInbound, sha256 } from "../server/phoneline.ts";
import { CLOCK_LINE_PHONE, CLOCK_LINE_WEB, PROMPT_BUDGET, composeConversation } from "../server/prompt.ts";
import { AGENT_NAME } from "../server/types.ts";
import type { Plan, Session, SessionMode } from "../server/types.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = new Set(process.argv.slice(2));
const OFFLINE = argv.has("--offline");
const WATCH = argv.has("--watch");
const ARM_CYCLE = argv.has("--arm-cycle");

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

// ---------- fixtures ----------
const NOW = "2026-11-26T00:00:00.000Z";
const FIXTURE_PLAN: Plan = {
  interviewer: { name: "Dana", title: "Director of Product" },
  role_brief: "The platform team owns the billing and payments APIs that every product team builds on. The role sets the roadmap for reliability and developer experience.",
  candidate_snapshot: "Eight years in B2B product. Led a payments migration at a fintech; owned an internal developer portal.",
  questions: [
    { id: "q1", priority: "core", text: "Tell me about a platform product you owned end to end.", intent: "Ownership and outcome.", jd_requirement: null,
      follow_ups: ["What did you personally decide?", "How did you measure success?"], alternate: "Tell me about an internal tool you improved." },
    { id: "q2", priority: "core", text: "Describe a time you said no to a senior stakeholder.", intent: "Prioritisation with evidence.", jd_requirement: null,
      follow_ups: ["What data did you use?"], alternate: null },
  ],
  case_facts: null,
  boosted_keywords: ["Northwind", "billing API", "{{x}}"],
  basis: "company_role",
};
const FIXTURE_SESSION: Session = {
  id: "20261126-000000-0c0c", created_at: NOW, updated_at: NOW,
  input: { company: "Northwind Payments", role: "Senior Product Manager, Platform", round: "recruiter", difficulty: "friendly",
    length_min: 10, voice_id: "nolan", share_background_summary: true, check_against_career_history: false },
  title: "Northwind Payments · Senior Product Manager, Platform · Recruiter screen",
  status: "ready", error: null, mode: null, conversation_id: null, started_at: null, ended_at: null,
  plan_summary: null, outcome: null, transcript_source: null, phonic_deleted: false, call_in: null,
};

function heavyPlan(): Plan {
  const long = "Walk me through, in as much detail as you can, a situation where the stakes were high and the data was incomplete. ";
  return {
    ...FIXTURE_PLAN,
    role_brief: "x".repeat(1500),
    candidate_snapshot: "y".repeat(1200),
    questions: Array.from({ length: 12 }, (_, i) => ({
      id: `q${i + 1}`, priority: i < 7 ? "core" as const : "optional" as const, text: long.slice(0, 200), intent: "Judgement under uncertainty.",
      jd_requirement: null, follow_ups: ["What did you decide?", "What happened next?", "What would you change?"], alternate: "Any example from school or volunteering.",
    })),
  };
}

// ---------- offline ----------
function offline(): void {
  console.log("== offline checks ==");
  const modes: SessionMode[] = ["web", "call_me", "call_in"];

  // Rule L: every key the arm/neutral PATCH sets is also sent inline by browser and outbound configs.
  const webComposed = composeConversation(FIXTURE_SESSION, FIXTURE_PLAN, "web");
  const inline = perSessionFields(FIXTURE_SESSION, webComposed) as Record<string, unknown>;
  const exempt = new Set(["project", "built_in_tool_configs"]);
  const missing = ARM_KEYS.filter((k) => !exempt.has(k) && !(k in inline));
  check("rule L: ARM_KEYS − {project, built_in_tool_configs} ⊆ keys(perSessionFields())", !missing.length, missing.join(", "));
  check("rule L: inline audio_speed is WEB_AUDIO_SPEED (1.2)", inline.audio_speed === WEB_AUDIO_SPEED && WEB_AUDIO_SPEED === 1.2);
  check("rule L: inline min_words_to_interrupt is 2", inline.min_words_to_interrupt === MIN_WORDS_TO_INTERRUPT && MIN_WORDS_TO_INTERRUPT === 2);
  check("NEUTRAL_PATCH restores audio_speed 1.2", NEUTRAL_PATCH.audio_speed === 1.2);
  check("PHONE_AUDIO_SPEED is 1.0", PHONE_AUDIO_SPEED === 1.0);

  // Tool-config parity: agent-level built_in_tool_configs vs conversation-level tool objects.
  const names = CONVERSATION_TOOLS.map((t) => t.name);
  check("tool parity: CONVERSATION_TOOLS names equal TOOL_NAMES", sameValue([...names].sort(), [...TOOL_NAMES].sort()));
  const cfgs = BUILT_IN_TOOL_CONFIGS as Record<string, unknown>;
  const mismatched = CONVERSATION_TOOLS.filter((t) => !sameValue(cfgs[`tool_${t.name}`], t.tool_config)).map((t) => t.name);
  check("tool parity: tool_config equals built_in_tool_configs", !mismatched.length, mismatched.join(", "));

  // Key sets.
  const armBody = buildArmPatch(FIXTURE_SESSION, composeConversation(FIXTURE_SESSION, FIXTURE_PLAN, "call_in", { includeBackground: false }));
  const ks = (o: object) => JSON.stringify(Object.keys(o).sort());
  check("ARM_KEYS = keys(NEUTRAL_PATCH) = keys(buildArmPatch(fixture))",
    ks(Object.fromEntries(ARM_KEYS.map((k) => [k, 1]))) === ks(NEUTRAL_PATCH) && ks(NEUTRAL_PATCH) === ks(armBody));
  for (const k of ["phone_number", "custom_phone_number", "custom_phone_numbers", "audio_format", "name", "slug",
    "configuration_endpoint", "template_variables", "inbound_rollout", "outbound_number_pool"]) {
    if ((ARM_KEYS as readonly string[]).includes(k)) check(`ARM_KEYS excludes ${k}`, false);
  }
  let threw = false;
  try {
    assertArmKeys({ ...NEUTRAL_PATCH, phone_number: null });
  } catch { threw = true; }
  check("allowlist throws on a key outside ARM_KEYS (phone_number)", threw);
  threw = false;
  try {
    const { audio_speed: _drop, ...partial } = NEUTRAL_PATCH;
    void _drop;
    assertArmKeys(partial);
  } catch { threw = true; }
  check("allowlist throws on a missing allowlisted key", threw);
  let ok = true;
  try { assertArmKeys(NEUTRAL_PATCH); assertArmKeys(armBody); } catch { ok = false; }
  check("allowlist accepts NEUTRAL_PATCH and the arm patch", ok);
  check("arm patch uses phone speed and no welcome generation",
    armBody.audio_speed === PHONE_AUDIO_SPEED && armBody.generate_welcome_message === false && armBody.max_conversation_duration_sec === 10 * 60 + 300);
  check("arm boosted_keywords: candidate first name, then company", config.candidateName === "there"
    ? armBody.boosted_keywords[0] === "Northwind Payments"
    : armBody.boosted_keywords[0] === config.candidateName.split(/\s+/)[0] && armBody.boosted_keywords[1] === "Northwind Payments",
  JSON.stringify(armBody.boosted_keywords.slice(0, 3)));

  // Mode is an argument, never read from the session (fixture mode is null).
  for (const m of modes) {
    for (const bg of [true, false]) {
      const c = composeConversation(FIXTURE_SESSION, FIXTURE_PLAN, m, { includeBackground: bg });
      const all = [c.system_prompt, c.welcome_message, ...c.boosted_keywords].join("\n");
      check(`${m}${bg ? "" : " (no background)"}: no "{{" in prompt, welcome or keywords`, !all.includes("{{") && !all.includes("}}"));
      check(`${m}${bg ? "" : " (no background)"}: prompt ≤ ${PROMPT_BUDGET} chars`, c.system_prompt.length <= PROMPT_BUDGET, `${c.system_prompt.length}`);
      check(`${m}${bg ? "" : " (no background)"}: background section ${bg ? "present" : "absent"}`,
        c.system_prompt.includes("Candidate background") === bg);
    }
    const c = composeConversation(FIXTURE_SESSION, FIXTURE_PLAN, m);
    if (m === "web") {
      check("web: clock line is the browser one", c.system_prompt.includes(CLOCK_LINE_WEB));
      check("web: no phone-call bullet", !c.system_prompt.includes("This is a phone call."));
    } else {
      check(`${m}: CLOCK_LINE_PHONE and no "Time messages"`, c.system_prompt.includes(CLOCK_LINE_PHONE) && !c.system_prompt.includes("Time messages"));
      check(`${m}: phone-call bullet`, c.system_prompt.includes("This is a phone call. If you did not catch a name"));
      check(`${m}: no "still a good time" when he placed the call`, m === "call_me" || !c.system_prompt.includes("good time"));
    }
  }
  const ci = composeConversation(FIXTURE_SESSION, FIXTURE_PLAN, "call_in");
  check("call_in: opening says they called you", ci.system_prompt.includes("1. Open: they have called you for their recruiter screen."));
  check("call_in: short welcome", config.candidateName === "there"
    ? ci.welcome_message === "Hi, this is Dana from Northwind Payments. Who am I speaking with?"
    : ci.welcome_message === `Hi, this is Dana from Northwind Payments. Is this ${config.candidateName}?`);
  const cm = composeConversation(FIXTURE_SESSION, FIXTURE_PLAN, "call_me");
  check("call_me: opening says you called them", cm.system_prompt.includes("1. Open: you have called them"));
  check("call_me: welcome names the round", cm.welcome_message.includes("calling for your recruiter screen."));

  // Heavy plan: call_in with background (the longest variant) still fits after trimming.
  try {
    const p = composeConversation(FIXTURE_SESSION, heavyPlan(), "call_in").system_prompt;
    check("heavy plan: call_in prompt trimmed to the budget", p.length <= PROMPT_BUDGET, `${p.length}`);
  } catch (e) {
    check("heavy plan: call_in prompt trimmed to the budget", false, e instanceof Error ? e.message : "threw");
  }

  // Web prompt and welcome byte-identical to the pre-refactor snapshot.
  const snapPath = path.join(config.dataDir, "fixtures", "prompt-web-snapshot.json");
  if (!fs.existsSync(snapPath)) {
    check("web snapshot present (data/fixtures/prompt-web-snapshot.json)", false);
  } else {
    const snap = JSON.parse(fs.readFileSync(snapPath, "utf8")) as {
      candidate_name: string; plan: Plan; cases: Array<{ session: Session; system_prompt: string; welcome_message: string }>;
    };
    if (snap.candidate_name !== config.candidateName) {
      console.log("skip web snapshot: CANDIDATE_NAME differs from when the snapshot was taken");
    } else {
      snap.cases.forEach((cs, i) => {
        const c = composeConversation({ ...cs.session, mode: null }, snap.plan, "web");
        check(`web snapshot ${i + 1}: prompt and welcome byte-identical to the pre-refactor code`,
          c.system_prompt === cs.system_prompt && c.welcome_message === cs.welcome_message);
      });
    }
  }

  // Static check: no upsert/create/delete of agents, and agents.update only in server/phonic.ts.
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".ts")) files.push(p);
    }
  };
  walk(path.join(repoRoot, "server"));
  walk(path.join(repoRoot, "scripts"));
  const dot = "agents.";
  const forbidden = [`${dot}upsert(`, `${dot}create(`, `${dot}delete(`];
  const problems: string[] = [];
  let guarded = 0;
  for (const f of files) {
    const rel = path.relative(repoRoot, f);
    fs.readFileSync(f, "utf8").split("\n").forEach((ln, i) => {
      for (const pat of forbidden) {
        if (!ln.includes(pat)) continue;
        if (rel === path.join("scripts", "setup-agent.ts") && pat === `${dot}upsert(` && ln.includes("// guarded: 404 + --create only")) guarded++;
        else problems.push(`${rel}:${i + 1} ${pat}`);
      }
      if (ln.includes(`${dot}update(`) && rel !== path.join("server", "phonic.ts")) problems.push(`${rel}:${i + 1} ${dot}update(`);
    });
  }
  check("static: no agent upsert/create/delete except the one guarded line; agents.update only in server/phonic.ts",
    !problems.length && guarded === 1, problems.length ? problems.join("; ") : `guarded lines: ${guarded}`);

  // Matcher on fixture conversations.
  const armedSha = sha256(ci.system_prompt.trim());
  const armedAt = Date.parse("2026-11-26T10:00:00.000Z");
  const at = (sec: number) => new Date(armedAt + sec * 1000).toISOString();
  const conv = (id: string, origin: string, prompt: string, startSec: number, extra: Partial<Phonic.Conversation> = {}) => ({
    id, origin, system_prompt: prompt, started_at: at(startSec), ended_at: null,
    agent: { id: "a", name: AGENT_NAME, is_deleted: false }, call_info: null, ...extra,
  }) as unknown as Phonic.Conversation;
  const list = [
    conv("c_web", "web", ci.system_prompt, 5),
    conv("c_out", "outbound", ci.system_prompt, 6),
    conv("c_other_agent", "inbound", ci.system_prompt, 7, { agent: { id: "b", name: "scheduling-agent", is_deleted: false } } as Partial<Phonic.Conversation>),
    conv("c_attempt", "inbound", ci.system_prompt, 50),
    conv("c_in", "inbound", ci.system_prompt, 20),
    conv("c_tel", "telephony-inbound", ` ${ci.system_prompt}\n`, 30),
  ];
  const m1 = matchInbound(list, { promptSha: armedSha, attempts: ["c_attempt"], armedAtMs: armedAt });
  check("matcher: newest inbound/telephony-inbound with the armed hash wins; web, outbound, other agent, attempts excluded",
    m1.match?.id === "c_tel" && !m1.neutralHit, m1.match?.id ?? "none");
  const m2 = matchInbound([conv("c_in", "inbound", ci.system_prompt, 20)], { promptSha: armedSha, attempts: [], armedAtMs: armedAt });
  check("matcher: plain inbound match", m2.match?.id === "c_in");
  const m3 = matchInbound([conv("c_neu", "inbound", NEUTRAL_PROMPT, 3), conv("c_old_neu", "inbound", NEUTRAL_PROMPT, -30)],
    { promptSha: armedSha, attempts: [], armedAtMs: armedAt });
  check("matcher: neutral-hash inbound after arming → dial-again signal, no match", !m3.match && m3.neutralHit);
  const m4 = matchInbound([conv("c_old_neu", "inbound", NEUTRAL_PROMPT, -30)], { promptSha: armedSha, attempts: [], armedAtMs: armedAt });
  check("matcher: neutral-hash call before arming is ignored", !m4.match && !m4.neutralHit);
  const ended = (s: number, e: number | null) => ({ started_at: at(s), ended_at: e === null ? null : at(e) });
  check("end: ended after 20 s → dropped", classifyEnded(ended(0, 20), armedAt + 60_000, 900) === "dropped");
  check("end: ended after 10 min → finished", classifyEnded(ended(0, 600), armedAt + 700_000, 900) === "finished");
  check("end: still running → null", classifyEnded(ended(0, null), armedAt + 300_000, 900) === null);
  check("end: running past max + 120 s → finished", classifyEnded(ended(0, null), armedAt + (900 + 121) * 1000, 900) === "finished");
  const c1 = callerInfo("+12025550124", null);
  const c2 = callerInfo("12025550124", "+12025550124");
  const c3 = callerInfo("+12025550199", "+12025550124");
  const c4 = callerInfo("", "+12025550124");
  check("caller: hint is last two digits; match compares the last 10 digits",
    c1.caller_hint === "••24" && c1.caller_match === "unknown" && c2.caller_match === "match" && c3.caller_match === "mismatch"
      && c4.caller_hint === null && c4.caller_match === "unknown");
}

// ---------- GET ----------
async function gets(): Promise<void> {
  console.log("\n== read-only GETs ==");
  const t0 = Date.now();
  const agent = await getAgent();
  console.log(`GET agent ${Date.now() - t0} ms: id=${agent.id} disabled=${agent.is_disabled} audio_format=${agent.audio_format} configuration_endpoint=${agent.configuration_endpoint ? "set" : "null"}`);
  console.log(`  phone_numbers: ${JSON.stringify(agent.phone_numbers ?? [])}`);
  console.log(`  line: ${isNeutral(agent) ? "neutral" : "not neutral (armed, or the new neutral text was never set)"}; audio_speed=${agent.audio_speed} min_words_to_interrupt=${agent.min_words_to_interrupt} voice=${agent.voice_id}`);
  check("agent has a phone number", (agent.phone_numbers ?? []).length > 0);
  const snapDir = path.join(config.dataDir);
  fs.mkdirSync(snapDir, { recursive: true });
  const snap = path.join(snapDir, `agent-snapshot-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(snap, JSON.stringify(agent, null, 2));
  console.log(`  saved ${path.relative(repoRoot, snap)}`);

  const t1 = Date.now();
  const res = await phonicClient().conversations.list({ limit: 10 }, { maxRetries: 0, timeoutInSeconds: 30 });
  const convs = conversationsFromListResponse(res);
  const origins: Record<string, number> = {};
  for (const c of convs) origins[String(c.origin)] = (origins[String(c.origin)] ?? 0) + 1;
  console.log(`GET conversations ${Date.now() - t1} ms: last ${convs.length}, origins ${JSON.stringify(origins)}`);
}

// ---------- --watch ----------
async function watchList(): Promise<void> {
  console.log("\n== watch: polling the conversation list every 2 s for 3 minutes (read-only) ==");
  const start = Date.now();
  const since = new Date(start - 60_000).toISOString();
  const seen = new Map<string, boolean>();
  while (Date.now() - start < 180_000) {
    try {
      const res = await phonicClient().conversations.list({ started_at_min: since, limit: 20 }, { maxRetries: 0, timeoutInSeconds: 30 });
      for (const c of conversationsFromListResponse(res)) {
        const ended = !!c.ended_at;
        if (seen.get(c.id) === ended) continue;
        seen.set(c.id, ended);
        const from = c.call_info?.from_phone_number ?? "";
        const age = c.started_at ? Math.round((Date.now() - Date.parse(c.started_at)) / 1000) : null;
        console.log(`${new Date().toISOString()} ${c.id}: ${age}s since start, origin=${String(c.origin)}, ended=${ended}, ` +
          `from_phone_number=${from ? `present (length ${from.length}, starts "${from[0]}")` : "absent"}, ended_by=${c.ended_by ?? "null"}, ` +
          `prompt=${sha256((c.system_prompt ?? "").trim()) === sha256(NEUTRAL_PROMPT) ? "neutral" : "other"}`);
      }
    } catch (e) {
      console.log(`list failed: ${toPhonicApiError(e).status}`);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

// ---------- --arm-cycle ----------
async function armCycle(): Promise<void> {
  console.log("\n== arm cycle (mutating): neutral → arm fixture → neutral ==");
  const t0 = Date.now();
  const first = await getAgent();
  const numbers = [...(first.phone_numbers ?? [])];
  console.log(`pre-GET ${Date.now() - t0} ms: phone_numbers ${JSON.stringify(numbers)}`);
  if (!numbers.length) throw new LineSafetyError("no_number", "No phone number is attached to the agent. Nothing sent.");

  const steps: Array<{ name: string; r: PatchResult }> = [];
  const step = async (name: string, body: AgentPatch, before?: Phonic.Agent) => {
    const r = await patchAndVerify(body, { before });
    const now = r.after.phone_numbers ?? [];
    if (!sameValue(now, numbers)) throw new LineSafetyError("number_changed", `after ${name}: ${JSON.stringify(now)}`);
    steps.push({ name, r });
    console.log(`${name}: PATCH ${r.patch_ms} ms, PATCH→verified GET ${r.verify_ms} ms (${r.verify_gets} GET); phone_numbers ${JSON.stringify(now)} unchanged`);
    return r;
  };

  let armed = false;
  let neutralAtEnd = false;
  let numberChanged = false;
  try {
    await step("1 neutral", NEUTRAL_PATCH, first);
    const composed = composeConversation(FIXTURE_SESSION, FIXTURE_PLAN, "call_in", { includeBackground: false });
    armed = true;
    await step("2 arm fixture", buildArmPatch(FIXTURE_SESSION, composed));
    await step("3 neutral", NEUTRAL_PATCH);
    neutralAtEnd = true;
  } catch (e) {
    numberChanged = e instanceof LineSafetyError && e.kind === "number_changed";
    throw e;
  } finally {
    if (armed && !neutralAtEnd && !numberChanged) {
      try {
        await patchAndVerify(NEUTRAL_PATCH);
        console.log("recovery: neutral restored");
      } catch (e) {
        console.error(`recovery neutral failed: ${e instanceof Error ? e.message : "error"}. Run pnpm phone:disarm.`);
      }
    }
  }
  const last = await getAgent();
  console.log(`final GET: neutral=${isNeutral(last)} phone_numbers ${JSON.stringify(last.phone_numbers ?? [])}`);
  check("arm cycle: number unchanged after every step and at the end", sameValue(last.phone_numbers ?? [], numbers));
  check("arm cycle: agent ends neutral", isNeutral(last));
  console.log(`arm cycle total ${Date.now() - t0} ms`);
}

async function main() {
  offline();
  if (failures) {
    console.log(`\n${failures} offline check(s) failed.${ARM_CYCLE ? " Refusing to run --arm-cycle." : ""}`);
    process.exit(1);
  }
  if (OFFLINE) return console.log("\nAll offline checks passed.");
  await gets();
  if (WATCH) await watchList();
  if (ARM_CYCLE) await armCycle();
  console.log(failures ? `\n${failures} check(s) failed.` : "\nAll checks passed.");
  if (failures) process.exit(1);
}

main().catch((e) => {
  if (e instanceof LineSafetyError) {
    console.error(`${e.kind === "number_changed" ? "NUMBER CHANGED: " : ""}${e.message}`);
    process.exit(2);
  }
  if (e instanceof Error && !e.name.startsWith("Phonic")) {
    console.error(`check:phone failed: ${e.message}`);
    process.exit(1);
  }
  const err = toPhonicApiError(e);
  console.error(`check:phone failed: ${err.message}. ${err.userMessage}${err.paramErrors.length ? ` param_errors: ${err.paramErrors.join(", ")}` : ""}`);
  process.exit(1);
});
