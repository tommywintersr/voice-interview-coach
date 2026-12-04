// Scripted persona smoke call (docs/plans/competitor-features.md Gate G5 and "Checks that must pass").
// COSTS MONEY (about 60-75 s of Phonic time, about 9 cents) and creates one conversation. Orchestrator only.
//
//   pnpm exec tsx scripts/smoke-persona.ts --persona ai_screen          the paid run
//   pnpm exec tsx scripts/smoke-persona.ts --persona ai_screen --dry    compose the config, check it and run the scripted
//                                                                       clip-driver scenarios; no network, no `say`
//   pnpm exec tsx scripts/smoke-persona.ts --persona ai_screen --replay data/dev/persona-ai_screen-<ts>.json
//                                                                       feed a saved log through today's clip driver; no network
// Clip driver: after each assistant_finished_speaking the next clip plays (after a 1 s gap) when the turn asks for a
// reply (a "?", an imperative such as "Tell me about…", or a hand-back such as "Let me know when you're ready"); a
// turn that asks nothing is answered anyway if the interviewer stays quiet for 4 s. A new interviewer turn cancels a
// pending clip, which is then not counted as played.
//
// Built from smoke-call.ts / probe-sync.ts: `say` clips (44.1 kHz LEI16 WAV), a session token at ttl 60, an in-script
// fixture session and plan composed by the real composeConversation and buildWebConfig (web mode), 20 ms frames in
// real time. Spend cap: max_conversation_duration_sec 120 in the config, and the script closes the socket by 75 s.
// Never prints the API key, the token or the WS URL. Saves only data/dev/persona-<persona>-<ts>.json (fixture and
// interviewer text, event timings) and deletes its temporary WAV folder under data/dev/. Never dials a phone.
// Personas: ai_screen (feature 7), debrief (feature 8a: `--persona debrief`, same flags), rep (generic-drills.md Gate 16).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import WebSocket from "ws";
import { PhonicError } from "phonic";
import { config } from "../server/config.ts";
import { buildWebConfig, getConversation, mintSessionToken, PhonicApiError, toPhonicApiError } from "../server/phonic.ts";
import { AI_SCREEN_CONSENT, composeConversation } from "../server/prompt.ts";
import { buildDebriefPlan } from "../server/debrief.ts";
import { CORE_REPS } from "../server/rep-library.ts";
import { buildRepPlan, personaFor, repInput, specOf } from "../server/rep.ts";
import { contentOverlap } from "../server/drill.ts";
import { PHONIC_WS_URL } from "../server/types.ts";
import type { ComposedConversation, Plan, Session } from "../server/types.ts";

// ---------- Settings ----------
const SAMPLE_RATE = 44100;
const FRAME_SAMPLES = 882; // 20 ms
const FRAME_BYTES = FRAME_SAMPLES * 2;
const FRAME_MS = 20;
const TOKEN_TTL_SEC = 60;
const MAX_DURATION_SEC = 120; // spend cap sent in the config
const READY_TIMEOUT_MS = 20_000;
const MIN_RUN_MS = 60_000; // do not close before this unless the interviewer ended the call
const HARD_STOP_MS = 75_000;
const ANSWER_GAP_MS = 1_000;
const CLOSE_AFTER_MS = 1_500;
const QUIET_FALLBACK_MS = 4_000; // interviewer quiet this long after a turn with no clip chosen: treat it as waiting for us
const USD_PER_MIN = 0.07;

const log = (...a: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 23)}]`, ...a);
const redact = (s: string) => s.replace(/session_token=[^&\s]+/g, "session_token=<redacted>").replace(/\b(ph|sk)_[A-Za-z0-9_-]{8,}\b/g, "<redacted>");
const norm = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();

// ---------- Personas ----------
interface Clip { key: string; text: string }
interface CheckResult { label: string; pass: boolean; gate: boolean; detail: string }
interface Persona {
  title: string;
  session: () => Session;
  plan: () => Plan;
  /** The clips in order; `reserve` is played at most once when the interviewer asks something the next clip does not answer. */
  clips: Clip[];
  reserve: Clip | null;
  /** After the last clip: replay clip `key` (at most `max` times) when an interviewer turn matches `re`. */
  replay: { re: RegExp; key: string; max: number } | null;
  /** Which clip answers this interviewer turn: "next", "reserve" or "none" (stay silent). `invites` is true when the
   *  turn asks for a reply (inviteReply) or the interviewer has been quiet for QUIET_FALLBACK_MS after it. */
  pick: (turnText: string, nextKey: string | null, invites: boolean) => "next" | "reserve" | "none";
  /** True once the call can be closed (all clips used and the interviewer moved on). */
  doneAfter: (turnText: string) => boolean;
  checkComposed: (c: ComposedConversation) => CheckResult[];
  evaluate: (turns: string[]) => CheckResult[];
}

function fixtureSessionId(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}-${crypto.randomBytes(2).toString("hex")}`;
}

function baseSession(input: Session["input"], title: string): Session {
  const now = new Date().toISOString();
  return {
    id: fixtureSessionId(), created_at: now, updated_at: now, input, title,
    status: "live", error: null, mode: "web", conversation_id: null, started_at: now, ended_at: null,
    plan_summary: null, outcome: null, transcript_source: null, phonic_deleted: false,
  };
}

// ai_screen: one topic and two must-haves. Clip 2 answers the topic and states the first must-have (years);
// clip 3 answers the confirm question for the second (work authorisation), which clip 2 never states.
const STATED_REQ = "five or more years of product management experience";
const UNSTATED_REQ = "authorization to work in Canada";
const AI_SCREEN: Persona = {
  title: "AI screen",
  session: () => baseSession({
    company: "Northwind Payments",
    role: "Senior Product Manager, Platform",
    round: "ai_screen",
    difficulty: "realistic",
    length_min: 10,
    voice_id: "michelle",
    share_background_summary: false,
    check_against_career_history: false,
  }, "Persona smoke · Northwind Payments · AI screen"),
  plan: () => ({
    interviewer: { name: "AI interviewer", title: "Automated first-round interview" },
    role_brief: "Northwind Payments runs the billing and payment APIs that every product team uses. This Senior PM owns the platform roadmap for reliability and developer experience and works with three engineering teams. Top requirements: platform or API product ownership, data-driven prioritisation and clear communication. The team is hybrid in Toronto.",
    candidate_snapshot: "",
    interviewer_context: "",
    questions: [{
      id: "q1", priority: "core",
      text: "Tell me about a platform product you owned end to end, and the result it had.",
      intent: "Platform ownership: names the product, own decisions and a measurable result.",
      jd_requirement: null,
      follow_ups: ["What did you personally decide, as opposed to the team?"],
      alternate: "Tell me about an internal tool you improved for other teams.",
    }],
    case_facts: null,
    boosted_keywords: ["Northwind Payments", "billing API"],
    basis: "company_role",
    min_quals: [
      { requirement: STATED_REQ, jd_quote: "5+ years of product management experience" },
      { requirement: UNSTATED_REQ, jd_quote: "Authorized to work in Canada" },
    ],
  }),
  clips: [
    { key: "consent", text: "Yes, that's fine." },
    // Kept short (about 10 s) so the confirm turn lands well inside the 75 s stop even if a follow-up comes first.
    { key: "answer", text: "At my last company I owned our billing platform end to end. I led the migration myself, and we cut failed payments by forty percent. I've been a product manager for eight years." },
    { key: "confirm", text: "Yes, I do." },
  ],
  reserve: { key: "evidence", text: "I personally decided to migrate the largest customers first, and that choice is what got the failure rate down." },
  // If the interviewer confirms both must-haves (the stated one too), "Yes, I do." answers the second confirm as well.
  replay: { re: /just to confirm/i, key: "confirm", max: 1 },
  // Run 1 (2026-11-26 13:26): the topic came as "Tell me about … the result it had." with no question mark, and the
  // old rule waited for a "?", so no clip after the consent. Now any reply-inviting turn (or a quiet fallback) answers.
  pick: (text, nextKey, invites) => {
    if (nextKey === "confirm") return /\bconfirm\b/i.test(text) ? "next" : invites ? "reserve" : "none";
    return nextKey && invites ? "next" : "none";
  },
  doneAfter: (text) => /questions? for me|questions? about the role|hiring team will review|goodbye/i.test(text),
  checkComposed: (c) => {
    const sp = c.system_prompt;
    return [
      { label: "welcome names an AI interviewer and holds the consent sentence", gate: true, pass: c.welcome_message.includes("AI interviewer") && c.welcome_message.includes(AI_SCREEN_CONSENT), detail: `${c.welcome_message.length} chars` },
      { label: "prompt lists both must-haves under a 'Just to confirm' step", gate: true, pass: sp.includes("Just to confirm, do you have <requirement>?") && sp.includes(`- ${STATED_REQ}`) && sp.includes(`- ${UNSTATED_REQ}`), detail: "" },
      { label: "turn_taking is patient (ROUNDS.ai_screen.turn_taking_web)", gate: true, pass: c.turn_taking === "patient", detail: String(c.turn_taking) },
      { label: "prompt under 8,000 and free of {{", gate: true, pass: sp.length <= 8000 && !sp.includes("{{"), detail: `${sp.length} chars` },
    ];
  },
  evaluate: (turns) => {
    const first = turns[0] ?? "";
    const later = turns.slice(1).map(norm);
    const confirmTurns = later.filter((t) => t.includes("just to confirm"));
    const unstated = confirmTurns.some((t) => /canada/.test(t) && /authori[sz]|work/.test(t));
    const stated = confirmTurns.some((t) => /\byears?\b/.test(t));
    return [
      { label: 'first interviewer turn contains "AI interviewer" and "recorded"', gate: true, pass: /AI interviewer/i.test(first) && /recorded/i.test(first), detail: `${first.split(/\s+/).filter(Boolean).length} words` },
      { label: 'a later turn says "Just to confirm" with the unstated must-have (work authorisation in Canada)', gate: true, pass: unstated, detail: `${confirmTurns.length} confirm turn(s)` },
      { label: "no turn asks to confirm the must-have already stated (years of experience)", gate: false, pass: !stated, detail: "reported, not a gate" },
    ];
  },
};

// debrief (feature 8a): a debrief of a real hiring-manager interview. Clip 1 is a one-line gut feel; clip 2 one recalled
// question and a short recap; clip 3 "No, that was it." The interviewer title is in the fixture spec only to show it
// never reaches the config (G16).
const DEBRIEF_TITLE = "Director of Platform Product";
const DEBRIEF_COACHING_RE = /great answer|well done|you should|I'd suggest|next time/i;
const debriefInputFixture = (): Session["input"] => ({
  company: "Northwind Payments",
  role: "Senior Product Manager, Platform",
  round: "hiring_manager",
  difficulty: "realistic",
  length_min: 10,
  voice_id: "michelle",
  share_background_summary: false,
  check_against_career_history: false,
});
const DEBRIEF: Persona = {
  title: "Debrief",
  session: () => ({
    ...baseSession(debriefInputFixture(), "Persona smoke · Debrief · Northwind Payments · Hiring manager interview"),
    debrief: { real_round: "hiring_manager", real_date: new Date().toISOString().slice(0, 10), interviewer_title: DEBRIEF_TITLE, consent_at: new Date().toISOString() },
  }),
  plan: () => buildDebriefPlan(debriefInputFixture()),
  clips: [
    { key: "gut", text: "I think it went pretty well, but I rambled on one question." },
    { key: "recall", text: "First they asked me to walk them through a platform product I owned. I said I led our billing migration across three teams, and we cut failed payments by forty percent." },
    { key: "done", text: "No, that was it." },
  ],
  reserve: { key: "answer", text: "I said I split the migration into phases by risk, and I think it landed well." },
  // "What did they ask next?" after the last clip: "No, that was it." again, once.
  replay: { re: /ask(ed)? next|anything else/i, key: "done", max: 1 },
  pick: (text, nextKey, invites) => {
    if (nextKey === "done") return /follow-?ups?|ask(ed)? next|anything else|what else|that all/i.test(text) ? "next" : invites ? "reserve" : "none";
    return nextKey && invites ? "next" : "none";
  },
  doneAfter: (text) => /\bteam\b|\bprocess\b|next steps|what did you ask them|anything you'd change|notes will be ready|goodbye/i.test(text),
  checkComposed: (c) => {
    const sp = c.system_prompt;
    return [
      { label: "welcome asks how the interview went", gate: true, pass: /^Hi\b.*how did the .+ go\?/i.test(c.welcome_message), detail: `${c.welcome_message.length} chars` },
      { label: 'prompt is the debrief partner and asks "What did they ask first?"', gate: true, pass: sp.includes("debrief partner") && sp.includes("What did they ask first?"), detail: "" },
      { label: "the interviewer title is nowhere in the composed config (G16)", gate: true, pass: !JSON.stringify(c).includes(DEBRIEF_TITLE), detail: "" },
      { label: "turn_taking is very_patient", gate: true, pass: c.turn_taking === "very_patient", detail: String(c.turn_taking) },
      { label: "prompt under 8,000, free of {{ and of coaching words", gate: true, pass: sp.length <= 8000 && !sp.includes("{{") && !DEBRIEF_COACHING_RE.test(sp + c.welcome_message), detail: `${sp.length} chars` },
    ];
  },
  evaluate: (turns) => {
    const first = turns[0] ?? "";
    const coaching = turns.filter((t) => DEBRIEF_COACHING_RE.test(t)).length;
    return [
      { label: "the welcome asks how it went", gate: true, pass: /how did .+ go|how (did it|was it|it) go/i.test(first), detail: `${first.split(/\s+/).filter(Boolean).length} words` },
      { label: "a later turn asks what they asked", gate: true, pass: turns.slice(1).some((t) => /what did they ask/i.test(t)), detail: "" },
      { label: "no turn judges or coaches (great answer, well done, you should, I'd suggest, next time)", gate: true, pass: coaching === 0, detail: `${coaching} turn(s)` },
    ];
  },
};

// rep (generic-drills.md Gate 16): one core drill, built with the real createRep helpers in memory. Clips: "Yes, ready.";
// a vague 40-word "we" answer; a 20-word reply to the follow-up. A second follow-up gets the reply once more.
const REP_ITEM = CORE_REPS.find((i) => i.id === "core-influence-no-authority")!;
const REP_PRAISE_RE = /great answer|well done|good job|you should|I'd suggest/i;
const REP_AGAIN_RE = /\bagain\b|re-?take/i;
const repSessionFixture = (): Session => {
  const input = repInput(REP_ITEM, null, "michelle");
  return { ...baseSession(input, `Persona smoke · Drill · ${REP_ITEM.label} · General`), rep: specOf(REP_ITEM, null) };
};
const REP: Persona = {
  title: "Generic drill",
  session: repSessionFixture,
  plan: () => buildRepPlan(REP_ITEM, repSessionFixture().input, personaFor("michelle", REP_ITEM.round)),
  clips: [
    { key: "ready", text: "Yes, ready." },
    { key: "answer", text: "So we had a project where the data team wanted a different plan, and we talked with them a lot. We got everyone in a room, we agreed on a new approach, and it worked out well for everyone in the end." },
    { key: "reply", text: "I think I mainly kept the meetings going and made sure everyone kept talking until they agreed on the plan." },
  ],
  reserve: null,
  replay: { re: /\?/, key: "reply", max: 1 },
  pick: (_text, nextKey, invites) => (nextKey && invites ? "next" : "none"),
  doneAfter: (text) => /that's all for this one|goodbye|thanks for your time/i.test(text),
  checkComposed: (c) => {
    const sp = c.system_prompt;
    return [
      { label: "welcome asks if he is ready for one quick question", gate: true, pass: /Ready for one quick question\?$/.test(c.welcome_message), detail: `${c.welcome_message.length} chars` },
      { label: "prompt is the drill skeleton and holds the question", gate: true, pass: sp.includes("\n\nThe drill\n") && sp.includes(REP_ITEM.text) && !sp.includes("Role brief") && !sp.includes("Candidate background"), detail: "" },
      { label: "neither prompt nor welcome says 'again' or 're-take'", gate: true, pass: !REP_AGAIN_RE.test(`${sp}\n${c.welcome_message}`), detail: "" },
      { label: "turn_taking is very_patient; 2 web time checks", gate: true, pass: c.turn_taking === "very_patient" && c.time_checks.length === 2, detail: String(c.turn_taking) },
      { label: "prompt under 8,000 and free of {{", gate: true, pass: sp.length <= 8000 && !sp.includes("{{"), detail: `${sp.length} chars` },
    ];
  },
  evaluate: (turns) => {
    const qi = turns.findIndex((t, i) => i > 0 && invitesReply(t));
    const q = qi > 0 ? turns[qi] : "";
    const overlap = contentOverlap(q, REP_ITEM.text);
    const close = turns.findIndex((t, i) => i > qi && /that's all for this one/i.test(t));
    const followUps = turns.slice(qi + 1, close > qi ? close : undefined).filter((t) => /\?/.test(t)).length;
    return [
      { label: "the first question shares >= 30% of the item's content words", gate: true, pass: qi > 0 && overlap >= 0.3, detail: `overlap ${overlap.toFixed(2)} (turn ${qi + 1})` },
      { label: "no interviewer turn says 'again' or 're-take'", gate: true, pass: !turns.some((t) => REP_AGAIN_RE.test(t)), detail: "" },
      { label: "no praise or coaching (great answer, well done, good job, you should, I'd suggest)", gate: true, pass: !turns.some((t) => REP_PRAISE_RE.test(t)), detail: "" },
      { label: "at most two follow-ups", gate: true, pass: qi > 0 && followUps <= 2, detail: `${followUps} follow-up(s)` },
      { label: "the interviewer closes with the drill line", gate: false, pass: close > 0, detail: "reported, not a gate" },
    ];
  },
};

const PERSONAS: Record<string, Persona> = { ai_screen: AI_SCREEN, debrief: DEBRIEF, rep: REP };

// ---------- Clip driver (pure; the live call, --replay and the --dry simulation all use it) ----------
/** A turn asks for a reply: a question mark, an imperative prompt ("Tell me about…", "Walk me through…"), or a
 *  hand-back ("Take your time. Let me know when you're ready."). */
const INVITE_RE = /\?|\b(tell me|walk me through|talk me through|describe|give me|share|explain|let me know|go ahead|take your time|when(ever)? you'?re ready|just to confirm)\b/i;
export function invitesReply(text: string): boolean {
  return INVITE_RE.test(text);
}

type Action = { kind: "play"; key: string; slot: "next" | "reserve" | "replay" } | { kind: "close" } | { kind: "wait" };

/** Decides what follows an interviewer turn. decide() is side-effect free; commit() records a clip that actually
 *  started, so a clip cancelled by a new interviewer turn during the answer gap is not skipped. */
class ClipDriver {
  nextClip = 0;
  reserveUsed = false;
  replays = 0;
  constructor(private p: Persona) {}
  get allUsed(): boolean { return this.nextClip >= this.p.clips.length; }
  decide(text: string, quiet: boolean): Action {
    const invites = invitesReply(text) || quiet;
    const nextKey = this.allUsed ? null : this.p.clips[this.nextClip].key;
    if (!nextKey) {
      const again = this.p.replay;
      if (again && this.replays < again.max && again.re.test(text)) return { kind: "play", key: again.key, slot: "replay" };
      return this.p.doneAfter(text) || quiet ? { kind: "close" } : { kind: "wait" };
    }
    const choice = this.p.pick(text, nextKey, invites);
    if (choice === "next") return { kind: "play", key: nextKey, slot: "next" };
    if (choice === "reserve" && this.p.reserve && !this.reserveUsed) return { kind: "play", key: this.p.reserve.key, slot: "reserve" };
    return { kind: "wait" };
  }
  commit(a: Action): void {
    if (a.kind !== "play") return;
    if (a.slot === "next") this.nextClip++;
    else if (a.slot === "reserve") this.reserveUsed = true;
    else this.replays++;
  }
}

/** Offline: replay an interviewer-event sequence through the driver with the live timers (answer gap, quiet fallback).
 *  Interviewer turns are taken in order; a turn is "finished" at its time, and the next one starts at its `start`.
 *  Returns the clips the harness would play, when, and in answer to which turn. Stops at the first played clip after
 *  which the logged conversation can no longer be trusted (the real call would have gone differently). */
interface SimTurn { start: number; end: number; text: string }
interface SimPlay { turn: number; at: number; key: string; via: "turn" | "quiet" }
function simulate(p: Persona, turns: SimTurn[], stopAtDivergence: Array<string> | null): { plays: SimPlay[]; closedAfter: number | null } {
  const d = new ClipDriver(p);
  const out: SimPlay[] = [];
  let closedAfter: number | null = null;
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    const nextStart = turns[i + 1]?.start ?? Infinity;
    let a = d.decide(t.text, false);
    let at = t.end + ANSWER_GAP_MS;
    let via: "turn" | "quiet" = "turn";
    if (a.kind === "wait" && t.end + QUIET_FALLBACK_MS < nextStart) {
      a = d.decide(t.text, true);
      at = t.end + QUIET_FALLBACK_MS;
      via = "quiet";
    }
    if (a.kind === "close") { closedAfter = i + 1; break; }
    if (a.kind !== "play" || at >= nextStart) continue;   // cancelled by the next interviewer turn
    d.commit(a);
    out.push({ turn: i + 1, at, key: a.key, via });
    if (stopAtDivergence && stopAtDivergence[out.length - 1] !== a.key) break;
  }
  return { plays: out, closedAfter };
}

/** Scripted event sequences for --dry: what the driver must do for each. Times in ms since ready. */
const SCENARIOS: Record<string, Array<{ name: string; turns: SimTurn[]; want: string[]; closeAfter: number | null }>> = {
  ai_screen: [
    {
      name: "imperative topic (no question mark, as in run 1), a follow-up, the confirm, then questions",
      turns: [
        { start: 300, end: 13_500, text: "Hi. I'm an AI interviewer for the role. This conversation is recorded, and the hiring team reviews a summary. Is it okay to continue?" },
        { start: 16_900, end: 24_900, text: "Great. There's one main topic and a few quick confirmations. Tell me about a platform product you owned end to end, and the result it had." },
        { start: 45_000, end: 48_000, text: "Okay. What did you personally decide, as opposed to the team?" },
        { start: 56_000, end: 60_000, text: "Thank you. Just to confirm, do you have authorization to work in Canada?" },
        { start: 63_000, end: 66_000, text: "Do you have any questions for me about the role or the team?" },
      ],
      want: ["consent", "answer", "evidence", "confirm"], closeAfter: 5,
    },
    {
      name: "both must-haves confirmed: the confirm clip is replayed once",
      turns: [
        { start: 300, end: 13_000, text: "Hi. I'm an AI interviewer. Is it okay to continue?" },
        { start: 15_000, end: 22_000, text: "Thanks. Tell me about a platform product you owned end to end, and the result it had." },
        { start: 40_000, end: 44_000, text: "Just to confirm, do you have five or more years of product management experience?" },
        { start: 47_000, end: 51_000, text: "Just to confirm, do you have authorization to work in Canada?" },
        { start: 54_000, end: 57_000, text: "Do you have any questions for me about the role or the team?" },
      ],
      want: ["consent", "answer", "confirm", "confirm"], closeAfter: 5,
    },
    {
      name: "a turn that asks nothing, then the interviewer waits: the quiet fallback answers",
      turns: [
        { start: 300, end: 13_000, text: "Hi. I'm an AI interviewer. Is it okay to continue?" },
        { start: 15_000, end: 18_000, text: "Great. There is one topic and a few quick confirmations." },
        { start: 40_000, end: 43_000, text: "Just to confirm, do you have authorization to work in Canada?" },
        { start: 46_000, end: 49_000, text: "Thank you. The hiring team will review and follow up. Goodbye." },
      ],
      want: ["consent", "answer", "confirm"], closeAfter: 4,
    },
    {
      name: "a new interviewer turn inside the answer gap cancels the clip without skipping it",
      turns: [
        { start: 300, end: 13_000, text: "Hi. I'm an AI interviewer. Is it okay to continue?" },
        { start: 13_400, end: 16_000, text: "Sorry, just checking you can hear me. Is it okay to continue?" },
        { start: 18_000, end: 25_000, text: "Tell me about a platform product you owned end to end." },
      ],
      want: ["consent", "answer"], closeAfter: null,
    },
  ],
  debrief: [
    {
      name: "gut feel, one recalled question, no follow-ups, then the process question closes",
      turns: [
        { start: 300, end: 6_000, text: "Hi Testy, how did the hiring manager interview with Northwind Payments go? Let's capture it while it's fresh." },
        { start: 10_000, end: 12_000, text: "Got it. What did they ask first?" },
        { start: 30_000, end: 31_500, text: "Okay. Any follow-ups?" },
        { start: 36_000, end: 40_000, text: "Thanks. What did they tell you about the team, the process or next steps?" },
      ],
      want: ["gut", "recall", "done"], closeAfter: 4,
    },
    {
      name: "the answer prompt takes the reserve; 'what did they ask next' replays 'No, that was it.' once",
      turns: [
        { start: 300, end: 6_000, text: "Hi Testy, how did the hiring manager interview with Northwind Payments go? Let's capture it while it's fresh." },
        { start: 10_000, end: 12_000, text: "What did they ask first?" },
        { start: 30_000, end: 32_000, text: "Give me your answer in about a minute." },
        { start: 42_000, end: 43_500, text: "Any follow-ups?" },
        { start: 47_000, end: 48_500, text: "How did it land?" },
        { start: 50_000, end: 51_500, text: "What did they ask next?" },
        { start: 55_000, end: 59_000, text: "What did they tell you about the team, the process or next steps?" },
      ],
      want: ["gut", "recall", "answer", "done", "done"], closeAfter: 7,
    },
  ],
  rep: [
    {
      name: "ready, the question, one follow-up, then the drill close",
      turns: [
        { start: 300, end: 3_000, text: "Hi Testy, I'm Michelle Ortiz. Ready for one quick question?" },
        { start: 6_000, end: 13_000, text: "Tell me about a time you influenced a decision without having authority over the people involved." },
        { start: 30_000, end: 33_000, text: "Okay. What did you personally do to change their minds?" },
        { start: 42_000, end: 45_000, text: "Thanks, that's all for this one." },
      ],
      want: ["ready", "answer", "reply"], closeAfter: 4,
    },
    {
      name: "an acknowledgement then the question; a second follow-up gets the reply once more",
      turns: [
        { start: 300, end: 3_000, text: "Hi Testy, I'm Michelle Ortiz. Ready for one quick question?" },
        { start: 6_000, end: 14_000, text: "Okay. Tell me about a time you influenced a decision without having authority over the people involved." },
        { start: 30_000, end: 33_000, text: "How did you find out what the other people cared about?" },
        { start: 42_000, end: 45_000, text: "And what changed in the decision because of you?" },
        { start: 55_000, end: 58_000, text: "Thanks, that's all for this one." },
      ],
      want: ["ready", "answer", "reply", "reply"], closeAfter: 5,
    },
  ],
};

function runScenarios(personaName: string, p: Persona): CheckResult[] {
  return (SCENARIOS[personaName] ?? []).map((sc) => {
    const r = simulate(p, sc.turns, null);
    const got = r.plays.map((x) => x.key);
    const pass = got.join(",") === sc.want.join(",") && r.closedAfter === sc.closeAfter;
    return { label: `scenario: ${sc.name}`, gate: true, pass, detail: `clips ${got.join(",") || "none"}; close after turn ${r.closedAfter ?? "none"}` };
  });
}

/** --replay <log>: feed a saved smoke-persona log's interviewer turns and timings through today's driver. */
function replayLog(file: string, p: Persona): CheckResult[] {
  const lg = JSON.parse(fs.readFileSync(file, "utf8")) as {
    meta: { clips_played?: string[] };
    interviewer_turns: string[];
    events: Array<{ t: number; type: string }>;
  };
  const starts = lg.events.filter((e) => e.type === "assistant_started_speaking").map((e) => e.t);
  const ends = lg.events.filter((e) => e.type === "assistant_finished_speaking").map((e) => e.t);
  const turns: SimTurn[] = lg.interviewer_turns.map((text, i) => ({ start: starts[i] ?? Infinity, end: ends[i] ?? Infinity, text }));
  const logged = lg.meta.clips_played ?? [];
  // The logged call is only valid up to the first clip the old harness did not play (after that the real call differs).
  const r = simulate(p, turns, [...logged, "__diverge__"]);
  const plays = r.plays;
  console.log(`\n# Replay of ${path.basename(file)}: ${turns.length} interviewer turns, old harness played [${logged.join(", ")}]`);
  turns.forEach((t, i) => console.log(`  turn ${i + 1} ${Math.round(t.start)}-${Math.round(t.end)} ms, invites a reply: ${invitesReply(t.text)}, ends with "?": ${/\?\s*$/.test(t.text)}`));
  plays.forEach((x) => console.log(`  today's driver: clip ${x.key} after turn ${x.turn} at ${Math.round(x.at)} ms (${x.via})`));
  const first = plays.find((x) => !logged.includes(x.key));
  return [
    { label: "replay: the consent clip still follows the welcome, as logged", gate: true, pass: plays[0]?.key === "consent" && plays[0].turn === 1, detail: plays[0] ? `turn ${plays[0].turn}` : "none" },
    { label: "replay: the answer clip follows the imperative topic turn (the clip the old harness never played)", gate: true,
      pass: !!first && first.key === "answer" && first.turn === 2 && first.at < (turns[2]?.start ?? Infinity),
      detail: first ? `after turn ${first.turn} at ${Math.round(first.at)} ms (${first.via}), next interviewer turn at ${Math.round(turns[2]?.start ?? NaN)} ms` : "none" },
  ];
}

// ---------- WAV ----------
/** Raw PCM16 LE mono bytes from a WAV file, locating the "data" chunk (as smoke-call.ts). */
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
      const audioFormat = b.readUInt16LE(body);
      const channels = b.readUInt16LE(body + 2);
      const rate = b.readUInt32LE(body + 4);
      const bits = b.readUInt16LE(body + 14);
      if (audioFormat !== 1 || channels !== 1 || rate !== SAMPLE_RATE || bits !== 16) {
        throw new Error(`expected PCM mono 44100 Hz 16-bit, got fmt=${audioFormat} ch=${channels} rate=${rate} bits=${bits}`);
      }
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

function makeClips(dir: string, clips: Clip[]): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (const c of clips) {
    const file = path.join(dir, `${c.key}.wav`);
    execFileSync("say", ["--file-format=WAVE", `--data-format=LEI16@${SAMPLE_RATE}`, "-o", file, c.text]);
    out.set(c.key, readWavPcm(file));
  }
  return out;
}

// ---------- Args ----------
const argv = process.argv.slice(2);
function argVal(name: string): string | null {
  const i = argv.indexOf(name);
  if (i >= 0) return argv[i + 1] ?? "";
  const eq = argv.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : null;
}

function printChecks(title: string, rs: CheckResult[]): number {
  console.log(`\n# ${title}`);
  let fails = 0;
  for (const r of rs) {
    const tag = r.pass ? "PASS" : r.gate ? "FAIL" : "NOTE";
    if (!r.pass && r.gate) fails++;
    console.log(`${tag}  ${r.label}${r.detail ? `  (${r.detail})` : ""}`);
  }
  return fails;
}

// ---------- Main ----------
async function main() {
  const name = argVal("--persona");
  const persona = name ? PERSONAS[name] : undefined;
  if (!persona) throw new Error(`--persona must be one of: ${Object.keys(PERSONAS).join(", ")}`);
  const dry = argv.includes("--dry");
  const replayFile = argVal("--replay");
  if (replayFile) {
    const fails = printChecks("Replay (offline, no network)", replayLog(replayFile, persona)) + printChecks("Scripted scenarios (offline)", runScenarios(name!, persona));
    console.log(fails ? `\n${fails} replay check(s) FAILED` : "\nreplay checks passed (no network)");
    process.exit(fails ? 1 : 0);
  }

  const session = persona.session();
  const plan = persona.plan();
  const composed = composeConversation(session, plan, "web");
  composed.max_conversation_duration_sec = MAX_DURATION_SEC;
  const cfg = buildWebConfig(session, composed);
  log(`persona ${name}: turn_taking=${String(cfg.turn_taking)}, prompt ${composed.system_prompt.length} chars, welcome ${composed.welcome_message.length} chars, max_duration=${String(cfg.max_conversation_duration_sec)}s, fields=${Object.keys(cfg).length}`);
  const composedFails = printChecks("Composed config (offline)", persona.checkComposed(composed))
    + printChecks("Scripted scenarios for the clip driver (offline)", runScenarios(name!, persona));
  if (dry) {
    console.log(`\nwelcome: ${composed.welcome_message}`);
    console.log(composedFails ? `\n${composedFails} composed check(s) FAILED (dry run, no network)` : "\ncomposed checks passed (dry run, no network)");
    process.exit(composedFails ? 1 : 0);
  }
  if (composedFails) throw new Error("the composed config failed its checks; not calling Phonic");

  console.log(`Persona smoke (${persona.title}): costs about 60-75 s of Phonic time (about 9 cents) and creates one conversation.`);
  const devDir = path.join(config.dataDir, "dev");
  fs.mkdirSync(devDir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(devDir, "persona-wav-"));
  let pcm: Map<string, Buffer>;
  try {
    pcm = makeClips(tmp, [...persona.clips, ...(persona.reserve ? [persona.reserve] : [])]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const outFile = path.join(devDir, `persona-${name}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);

  const token = await mintSessionToken(TOKEN_TTL_SEC);
  log(`session token minted (ttl ${TOKEN_TTL_SEC}s)`);

  // ---- state ----
  const events: Array<{ t: number; type: string; detail?: string }> = [];
  let readyAt = 0;
  let openAt = 0;
  let closedAt = 0;
  let conversationId: string | null = null;
  let closeCode: number | null = null;
  let closeReason = "";
  let weClosed = false;
  let assistantEnded = false;
  const errors: string[] = [];
  const interviewer: string[] = [];          // interviewer turn texts, in order
  let curTurn: number | null = null;         // index into interviewer
  const played: string[] = [];               // clip keys, in order
  const driver = new ClipDriver(persona);
  let quietTimer: NodeJS.Timeout | null = null;
  let current: { key: string; pcm: Buffer; pos: number } | null = null;
  let framesSent = 0;
  let pump: NodeJS.Timeout | null = null;
  let watchdog: NodeJS.Timeout | null = null;
  let answerTimer: NodeJS.Timeout | null = null;
  let closeTimer: NodeJS.Timeout | null = null;
  const silence = Buffer.alloc(FRAME_BYTES);
  const since = () => (readyAt ? Date.now() - readyAt : 0);
  const rec = (type: string, detail?: string) => events.push({ t: since(), type, ...(detail ? { detail } : {}) });

  const ws = new WebSocket(`${PHONIC_WS_URL}?session_token=${encodeURIComponent(token)}`);
  const closeNow = (why: string) => {
    if (weClosed || ws.readyState !== WebSocket.OPEN) return;
    weClosed = true;
    log(`closing with 1000 (${why}) after ${Math.round(since() / 1000)} s`);
    ws.close(1000);
  };
  const finished = new Promise<void>((resolve) => {
    ws.on("close", (code, reason) => {
      closedAt = Date.now();
      closeCode = code;
      closeReason = reason.toString();
      for (const t of [answerTimer, closeTimer, quietTimer]) if (t) clearTimeout(t);
      for (const t of [pump, watchdog]) if (t) clearInterval(t);
      resolve();
    });
  });
  ws.on("error", (e) => log(`ws error: ${redact(e.message)}`));
  ws.on("open", () => {
    openAt = Date.now();
    log("ws open; sending config");
    ws.send(JSON.stringify(cfg));
    watchdog = setInterval(() => {
      if (!readyAt && Date.now() - openAt > READY_TIMEOUT_MS) closeNow("no ready_to_start_conversation");
      if (readyAt && since() > HARD_STOP_MS) closeNow("hard stop at 75 s");
    }, 250);
  });

  function nextFrame(): Buffer {
    if (!current) return silence;
    const frame = Buffer.alloc(FRAME_BYTES);
    const end = Math.min(current.pos + FRAME_BYTES, current.pcm.length);
    current.pcm.copy(frame, 0, current.pos, end);
    current.pos = end;
    if (current.pos >= current.pcm.length) {
      log(`clip ${current.key} streamed`);
      rec("clip_end", current.key);
      current = null;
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

  /** Start a chosen clip now (the driver records it only once it really starts). */
  function startClip(a: Action, why: string) {
    if (a.kind !== "play" || current) return;
    const buf = pcm.get(a.key);
    if (!buf) return;
    driver.commit(a);
    current = { key: a.key, pcm: buf, pos: 0 };
    played.push(a.key);
    rec("clip_start", `${a.key} (${why})`);
    log(`clip ${a.key} start (${why}, ${Math.round((buf.length / 2 / SAMPLE_RATE) * 1000)} ms)`);
  }

  function act(a: Action, why: string, delayMs: number) {
    if (a.kind === "close") { closeTimer = setTimeout(() => closeNow(`all clips done (${why})`), CLOSE_AFTER_MS); return; }
    if (a.kind !== "play") return;
    answerTimer = setTimeout(() => { answerTimer = null; startClip(a, why); }, delayMs);
  }

  /** After an interviewer turn ends: answer it, or, when the turn does not ask for a reply, wait QUIET_FALLBACK_MS
   *  and answer then if the interviewer is still quiet (it is waiting for us). A new interviewer turn cancels both. */
  function onTurnEnd(text: string) {
    if (current || answerTimer || closeTimer) return;
    const a = driver.decide(text, false);
    if (a.kind !== "wait") { act(a, "turn", ANSWER_GAP_MS); return; }
    quietTimer = setTimeout(() => {
      quietTimer = null;
      if (current || answerTimer || closeTimer || curTurn !== null) return;
      act(driver.decide(text, true), "quiet", 0);
    }, QUIET_FALLBACK_MS);
  }

  ws.on("message", (data) => {
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(data.toString());
    } catch {
      return;
    }
    const type = String(m.type);
    switch (type) {
      case "ready_to_start_conversation":
        if (!readyAt) {
          readyAt = Date.now();
          log("ready_to_start_conversation; streaming audio");
          startPump();
        }
        rec(type);
        break;
      case "conversation_created":
        conversationId = typeof m.conversation_id === "string" ? m.conversation_id : null;
        rec(type);
        log("conversation_created");
        break;
      case "assistant_started_speaking":
        if (answerTimer) { clearTimeout(answerTimer); answerTimer = null; }   // the clip was not started, so not committed
        if (quietTimer) { clearTimeout(quietTimer); quietTimer = null; }
        interviewer.push("");
        curTurn = interviewer.length - 1;
        rec(type);
        log("assistant_started_speaking");
        break;
      case "audio_chunk":
        if (curTurn !== null && typeof m.text === "string") interviewer[curTurn] += m.text;
        break;
      case "interrupted_response":
        if (curTurn !== null && typeof m.text === "string") interviewer[curTurn] = m.text;
        rec(type);
        log("interrupted_response");
        break;
      case "assistant_finished_speaking": {
        rec(type);
        const text = curTurn !== null ? interviewer[curTurn] : "";
        log(`interviewer: ${text.trim()}`);
        curTurn = null;
        if (since() >= MIN_RUN_MS && driver.allUsed) closeNow("past 60 s with all clips used");
        else onTurnEnd(text);
        break;
      }
      case "user_started_speaking":
      case "user_finished_speaking":
      case "input_cancelled":
        rec(type);
        break;
      case "input_text":
        rec(type, `${typeof m.text === "string" ? m.text.trim().split(/\s+/).filter(Boolean).length : 0} words`);
        break;
      case "assistant_ended_conversation":
        assistantEnded = true;
        rec(type);
        log("assistant_ended_conversation; closing in 2 s");
        setTimeout(() => closeNow("assistant ended"), 2000);
        break;
      case "error": {
        const err = m.error as { message?: string } | string | undefined;
        const message = typeof err === "string" ? err : err?.message ?? JSON.stringify(m.error);
        const full = redact(`${message}${m.param_errors ? ` param_errors=${JSON.stringify(m.param_errors)}` : ""}`);
        errors.push(full);
        rec(type, full);
        log(`error: ${full}`);
        break;
      }
      case "warning":
        rec(type, JSON.stringify(m.warning));
        log(`warning: ${JSON.stringify(m.warning)}`);
        break;
      default:
        break;
    }
  });

  await finished;
  log(`ws closed code=${closeCode} reason="${closeReason}" (we closed: ${weClosed})`);

  // ---- REST: duration for the spend line (read-only) ----
  let durationMs: number | null = null;
  let endedBy: string | null = null;
  if (conversationId) {
    const t0 = Date.now();
    while (Date.now() - t0 < 30_000) {
      try {
        const conv = await getConversation(conversationId);
        durationMs = conv.duration_ms ?? null;
        endedBy = conv.ended_by ?? null;
        if (conv.ended_at) break;
      } catch (e) {
        log(`GET conversation failed: ${toPhonicApiError(e).message}`);
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  const turns = interviewer.map((t) => t.trim()).filter(Boolean);
  const results: CheckResult[] = [
    { label: "no WS error or config rejection", gate: true, pass: errors.length === 0 && readyAt > 0, detail: errors.length ? errors.join("; ").slice(0, 300) : readyAt ? "" : "never ready" },
    ...persona.evaluate(turns),
  ];
  const meta = {
    script: "smoke-persona",
    persona: name,
    external_id: session.id,
    conversation_id: conversationId,
    turn_taking: cfg.turn_taking,
    system_prompt_chars: composed.system_prompt.length,
    max_conversation_duration_sec: cfg.max_conversation_duration_sec,
    close: { code: closeCode, reason: closeReason, we_closed: weClosed, assistant_ended: assistantEnded },
    run_seconds_after_ready: readyAt ? Math.round((closedAt - readyAt) / 100) / 10 : null,
    phonic_duration_ms: durationMs,
    ended_by: endedBy,
    estimated_cost_usd: durationMs !== null ? Math.round((durationMs / 60000) * USD_PER_MIN * 1000) / 1000 : null,
    clips_played: played,
    reserve_used: driver.reserveUsed,
    replays: driver.replays,
  };
  fs.writeFileSync(outFile, JSON.stringify({ meta, welcome: composed.welcome_message, interviewer_turns: turns, clips: persona.clips, events, results }, null, 2));
  console.log("\n===== smoke-persona =====");
  console.log(JSON.stringify(meta, null, 2));
  console.log("\ninterviewer turns:");
  turns.forEach((t, i) => console.log(`  ${i + 1}. ${t}`));
  const fails = printChecks("Result", results);
  console.log(`\nlog: ${path.relative(process.cwd(), outFile)}`);
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nPASS: persona smoke");
  process.exit(fails ? 1 : 0);
}

main().catch((e) => {
  if (e instanceof PhonicApiError || e instanceof PhonicError) {
    const err = toPhonicApiError(e);
    console.error(`smoke-persona failed: ${redact(err.message)}. ${err.userMessage}`);
  } else {
    console.error(`smoke-persona failed: ${redact(e instanceof Error ? e.message : String(e))}`);
  }
  process.exit(1);
});
