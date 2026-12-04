// pnpm exec tsx scripts/check-pace.ts   (docs/plans/interviewer-pace.md §6; docs/plans/phone-next.md 1.3)
// Offline only: no Phonic traffic, no call, no .env values printed. Checks the interviewer pace setting
// (browser calls only; normal = today's behaviour exactly) and that Call me (outbound) speaks at the phone speed.
import assert from "node:assert/strict";
import {
  ARM_KEYS, OUTBOUND_AUDIO_SPEED, PHONE_AUDIO_SPEED, WEB_AUDIO_SPEED, assertArmKeys, buildArmPatch, buildOutboundConfig, buildWebConfig,
} from "../server/phonic.ts";
import { composeConversation } from "../server/prompt.ts";
import { PACE, PACE_TT_FLOOR, ROUNDS, paceTurnTaking } from "../server/rounds.ts";
import type { Pace, Plan, RoundType, Session, SessionMode, TurnTaking } from "../server/types.ts";

let n = 0;
const check = (name: string, fn: () => void) => { fn(); n++; console.log(`ok  ${name}`); };

const NOW = "2026-11-26T00:00:00.000Z";
const PLAN: Plan = {
  interviewer: { name: "Dana", title: "Director of Product" },
  role_brief: "The platform team owns the billing and payments APIs that every product team builds on.",
  candidate_snapshot: "Eight years in B2B product. Led a payments migration at a fintech.",
  questions: [
    { id: "q1", priority: "core", text: "Tell me about a platform product you owned end to end.", intent: "Ownership and outcome.", jd_requirement: null,
      follow_ups: ["What did you personally decide?"], alternate: "Tell me about an internal tool you improved." },
    { id: "q2", priority: "core", text: "Describe a time you said no to a senior stakeholder.", intent: "Prioritisation with evidence.", jd_requirement: null,
      follow_ups: ["What data did you use?"], alternate: null },
  ],
  case_facts: null,
  boosted_keywords: ["Northwind", "billing API"],
  basis: "company_role",
};
const ROUND_IDS = Object.keys(ROUNDS) as RoundType[];
const PACES: Pace[] = ["slower", "normal", "brisk"];

function session(round: RoundType, pace?: Pace): Session {
  return {
    id: "20261126-000000-0c0c", created_at: NOW, updated_at: NOW,
    input: { company: "Northwind Payments", role: "Senior Product Manager, Platform", round, difficulty: "realistic",
      length_min: 10, voice_id: "nolan", share_background_summary: true, check_against_career_history: false,
      ...(pace ? { pace } : {}) },
    title: "Northwind Payments · Senior Product Manager, Platform",
    status: "ready", error: null, mode: null, conversation_id: null, started_at: null, ended_at: null,
    plan_summary: null, outcome: null, transcript_source: null, phonic_deleted: false, call_in: null,
  };
}

// 1. The turn-taking rule (§1.1), including the clamps and the floor argument.
check("paceTurnTaking: every base and pace", () => {
  const order: TurnTaking[] = ["eager", "standard", "relaxed", "measured", "patient", "very_patient"];
  assert.equal(PACE_TT_FLOOR, "measured");
  assert.equal(paceTurnTaking("measured", "brisk"), "measured");      // at the floor
  assert.equal(paceTurnTaking("measured", "slower"), "patient");
  assert.equal(paceTurnTaking("patient", "brisk"), "measured");
  assert.equal(paceTurnTaking("patient", "slower"), "very_patient");
  assert.equal(paceTurnTaking("very_patient", "slower"), "very_patient"); // at the ceiling
  assert.equal(paceTurnTaking("very_patient", "brisk"), "patient");
  for (const base of order) assert.equal(paceTurnTaking(base, "normal"), base);
  // Brisk never goes below the floor unless the base already is below it; slower never exceeds very_patient.
  for (const base of order) {
    const floorIdx = order.indexOf("measured");
    assert.ok(order.indexOf(paceTurnTaking(base, "brisk")) >= Math.min(order.indexOf(base), floorIdx));
    assert.ok(order.indexOf(paceTurnTaking(base, "slower")) <= order.indexOf("very_patient"));
  }
  // A raised floor (if call-sync G12 had failed for "measured").
  assert.equal(paceTurnTaking("patient", "brisk", "patient"), "patient");
  assert.equal(paceTurnTaking("very_patient", "brisk", "patient"), "patient");
  assert.equal(paceTurnTaking("measured", "brisk", "patient"), "measured"); // base below the floor stays put
});

// 2. The speed table.
check("PACE table: normal documents WEB_AUDIO_SPEED; speeds are multiples of 0.1 within 0.5 to 1.5", () => {
  assert.equal(PACE.normal.audio_speed, WEB_AUDIO_SPEED);
  assert.deepStrictEqual(PACES.map((p) => PACE[p].audio_speed), [1.0, 1.2, 1.4]);
  for (const p of PACES) {
    const s = PACE[p].audio_speed;
    assert.ok(Math.abs(s * 10 - Math.round(s * 10)) < 1e-9, `${p} is a multiple of 0.1`);
    assert.ok(s >= 0.5 && s <= 1.5, `${p} in range`);
  }
});

// 3. Compose, web, normal and absent: today's object, no audio_speed key.
check("compose web: normal and absent pace are identical, no audio_speed key, round default turn_taking_web", () => {
  for (const round of ROUND_IDS) {
    const absent = composeConversation(session(round), PLAN, "web");
    const normal = composeConversation(session(round, "normal"), PLAN, "web");
    assert.deepStrictEqual(normal, absent);
    assert.ok(!("audio_speed" in absent), `${round}: no audio_speed key`);
    assert.equal(absent.turn_taking, ROUNDS[round].turn_taking_web);
    assert.equal(JSON.stringify(Object.keys(absent)), JSON.stringify(["system_prompt", "welcome_message", "boosted_keywords", "max_conversation_duration_sec", "turn_taking", "time_checks"]));
  }
});

// 4. Compose, web, slower and brisk.
check("compose web: slower and brisk change only audio_speed and turn_taking", () => {
  for (const round of ROUND_IDS) {
    const normal = composeConversation(session(round), PLAN, "web");
    for (const p of ["slower", "brisk"] as const) {
      const c = composeConversation(session(round, p), PLAN, "web");
      assert.equal(c.audio_speed, p === "slower" ? 1.0 : 1.4, `${round} ${p} audio_speed`);
      assert.equal(c.turn_taking, paceTurnTaking(ROUNDS[round].turn_taking_web, p), `${round} ${p} turn_taking`);
      const { audio_speed: _a, turn_taking: _t, ...rest } = c;
      const { turn_taking: _t2, ...restNormal } = normal;
      void _a; void _t; void _t2;
      assert.deepStrictEqual(rest, restNormal, `${round} ${p}: prompt, welcome, keywords, duration, time checks unchanged`);
    }
  }
});

// 5. Phone modes ignore pace.
check("compose call_in and call_me: pace is ignored", () => {
  for (const round of ROUND_IDS) {
    for (const mode of ["call_in", "call_me"] as SessionMode[]) {
      const c = composeConversation(session(round, "brisk"), PLAN, mode);
      assert.ok(!("audio_speed" in c), `${round} ${mode}`);
      assert.equal(c.turn_taking, ROUNDS[round].turn_taking);
      assert.deepStrictEqual(c, composeConversation(session(round), PLAN, mode));
    }
  }
});

// 6. Configs.
check("buildWebConfig: brisk 1.4, slower 1.0, normal 1.2; turn_taking as composed", () => {
  for (const [p, speed] of [["brisk", 1.4], ["slower", 1.0], ["normal", 1.2]] as const) {
    const s = session("hiring_manager", p);
    const c = composeConversation(s, PLAN, "web");
    const cfg = buildWebConfig(s, c);
    assert.equal(cfg.audio_speed, speed);
    assert.equal(cfg.turn_taking, c.turn_taking);
  }
  assert.equal(buildWebConfig(session("technical"), composeConversation(session("technical"), PLAN, "web")).audio_speed, WEB_AUDIO_SPEED);
});

check("buildArmPatch (dial-in) is unaffected by pace: phone speed, same key set", () => {
  const s = session("hiring_manager", "brisk");
  const body = buildArmPatch(s, composeConversation(s, PLAN, "call_in"));
  assert.equal(body.audio_speed, PHONE_AUDIO_SPEED);
  assert.equal(body.audio_speed, 1);
  assertArmKeys(body);
  assert.equal(JSON.stringify(Object.keys(body).sort()), JSON.stringify([...ARM_KEYS].sort()));
  assert.deepStrictEqual(body, buildArmPatch(session("hiring_manager"), composeConversation(session("hiring_manager"), PLAN, "call_in")));
});

// Call me (phone-next.md 1.3): outbound speaks at the phone speed; the browser keeps 1.2.
check("buildOutboundConfig: audio_speed is OUTBOUND_AUDIO_SPEED (1.0), even with pace brisk; browser stays 1.2", () => {
  assert.equal(OUTBOUND_AUDIO_SPEED, PHONE_AUDIO_SPEED);
  assert.equal(OUTBOUND_AUDIO_SPEED, 1.0);
  for (const p of [undefined, "slower", "brisk"] as const) {
    const s = session("hiring_manager", p);
    const out = buildOutboundConfig(s, composeConversation(s, PLAN, "call_me"));
    assert.equal(out.audio_speed, OUTBOUND_AUDIO_SPEED);
    assert.equal(out.turn_taking, ROUNDS.hiring_manager.turn_taking);
  }
  const web = buildWebConfig(session("hiring_manager"), composeConversation(session("hiring_manager"), PLAN, "web"));
  assert.equal(web.audio_speed, WEB_AUDIO_SPEED);
  assert.equal(WEB_AUDIO_SPEED, 1.2);
});

// 7. Drills and debriefs use their own compose and ignore pace.
check("drill compose: very_patient, no audio_speed, even with pace set", () => {
  const s: Session = { ...session("hiring_manager", "brisk"), drill: { question_origin: "plan", source: { kind: "session" } } as unknown as Session["drill"] };
  for (const mode of ["web", "call_me", "call_in"] as SessionMode[]) {
    const c = composeConversation(s, PLAN, mode);
    assert.equal(c.turn_taking, "very_patient");
    assert.ok(!("audio_speed" in c));
  }
});

console.log(`\n${n} checks passed`);
