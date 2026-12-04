// pnpm check:reps [--record-baseline | --llm]   (docs/plans/generic-drills.md §8.1 and Gate review "Checks")
// Offline checks for generic drills (code "rep"). --record-baseline writes data/fixtures/rep-compose-baseline.json from
// every data/sessions/* plan (re-takes, debriefs and AI screens included) before prompt.ts is edited; it refuses if the
// file exists and never touches another baseline. --llm adds the Claude-only checks (claude -p; no Phonic).
// Section 1 reads data/sessions read-only. Every later section runs in a temporary data dir (config.dataDir is pointed
// at it), so no session or library file is written under data/ (Gate 20); the last check asserts nothing is left.
// Prints PASS/FAIL, counts, lengths, ids and keys only: never prompt, transcript, quote, resume or JD text.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { config } from "../server/config.ts";
import {
  DRILL_MAX_SEC, DrillSpec as DrillSpecSchema, Plan as PlanSchema, REP_DAILY_SOFT_CAP, REP_MAX_PRIORITIES, RepItem as RepItemSchema,
  RepResult as RepResultSchema, SetupInput,
} from "../server/types.ts";
import type {
  Competency, DrillCompareOutput, Pace, Plan, ProgressPayload, ProgressSession, RepCheckOutput, RepItem, RepItemView, RepLibraryFile,
  RepResult, RepSet, RepSetOutput, Session, SessionMode, Turn,
} from "../server/types.ts";
import { createSession, deleteSessionDir, getSession, HttpError, listSessions, readJsonArtifact, updateSession, writeArtifact } from "../server/store.ts";
import { composeConversation, DRILL_TIME_CHECKS, welcomeMessage } from "../server/prompt.ts";
import { PACE, ROUNDS } from "../server/rounds.ts";
import { computeDelivery } from "../server/feedback.ts";
import { assertChainable, blockedText, HANDOFF_GUARD_RE } from "../server/handoff.ts";
import { practiceHistory } from "../server/history.ts";
import { HISTORY_GUARD_RE, normalizeForMatch } from "../server/planner.ts";
import { buildProgress } from "../server/progress.ts";
import { createDrill, contentOverlap, wordCount } from "../server/drill.ts";
import { createDebrief } from "../server/debrief.ts";
import { plannerLevelRule } from "../server/levels.ts";
import { afterIdxOf, afterSide, beforeSide, buildComparePrompt, compareDrill } from "../server/drill-compare.ts";
import {
  addSet, buildRepSetPrompt, buildSet, checkGenerated, CORE_REPS, deleteSet, newSetId, readLibrary, REP_SEEDS, writeLibrary,
} from "../server/rep-library.ts";
import {
  asDrillSpec, buildRepPlan, createRep, isAnswered, itemView, personaFor, poolFrom, previousTake, questionSha, repInput, repOverview, repRefs,
  repView, resolveItem, specOf, startedInWindow, takesOf, viewFrom, type RepRef,
} from "../server/rep.ts";
import { buildMix, pickItem, suggestReps, weakSpots, type RepPool } from "../server/rep-suggest.ts";
import { checkRep, finishRep, reviewRep, verifyRepCheck } from "../server/rep-review.ts";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE = path.join(repo, "data/fixtures/rep-compose-baseline.json");
const FIXTURE = path.join(repo, "scripts/fixtures/reps/generated.json");
const MODES: SessionMode[] = ["web", "call_me", "call_in"];
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const PREFIX = "Repcheck";

let fails = 0;
function ok(cond: boolean, label: string, extra = ""): void {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
  if (!cond) fails++;
}
const note = (s: string) => console.log(`NOTE  ${s}`);
const codeOf = (f: () => unknown): string => {
  try { f(); return "ok"; } catch (e) { return e instanceof HttpError ? e.code : `throw:${(e as Error).message.slice(0, 60)}`; }
};
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const pause = () => new Promise((r) => setTimeout(r, 15));

// ---------- Baseline (identical to the recorder that ran before prompt.ts was edited) ----------

function smokeFixture(): { session: Session; plan: Plan } {
  const q = (id: string, priority: "core" | "optional", text: string, intent: string, fu: string[], alt: string | null) => ({
    id, priority, text, intent, jd_requirement: null, follow_ups: fu, alternate: alt,
  });
  const session: Session = {
    id: "20261126-000000-5a5a", created_at: "2026-11-26T00:00:00.000Z", updated_at: "2026-11-26T00:00:00.000Z",
    input: { company: "Northwind Payments", role: "Senior Product Manager, Platform", round: "hiring_manager", difficulty: "realistic",
      length_min: 10, voice_id: "nolan", share_background_summary: true, check_against_career_history: false },
    title: "Smoke test · Northwind Payments · Hiring manager", status: "live", error: null, mode: "web", conversation_id: null,
    started_at: null, ended_at: null, plan_summary: null, outcome: null, transcript_source: null, phonic_deleted: false,
  };
  const plan: Plan = {
    interviewer: { name: "Dana Reyes", title: "Director of Product, Platform" },
    role_brief: "Northwind Payments runs billing, invoicing and payment APIs used by every product team.",
    candidate_snapshot: "Product manager with about eight years in B2B software.",
    interviewer_context: "",
    questions: [
      q("q1", "core", "Tell me about a platform product you owned end to end. What problem did it solve for its users?", "Clear ownership, a real user problem, and a measurable outcome.", ["What did you personally decide, as opposed to the team?", "How did you measure whether it worked?", "What would you do differently now?"], "Tell me about any internal tool you improved."),
      q("q2", "core", "Walk me through a migration you led. How did you keep other teams on board?", "Planning, risk management, stakeholder alignment, sequencing.", ["What was the biggest risk and how did you reduce it?", "Who pushed back, and how did you handle it?", "How did you decide what to cut?"], "Tell me about a large change you had to roll out across teams."),
      q("q3", "optional", "Tell me about a decision you got wrong. What did you learn?", "Self-awareness, learning, accountability.", ["What signal did you miss?", "What do you do differently now?"], null),
    ],
    case_facts: null, boosted_keywords: ["Northwind", "billing API"], basis: "company_role",
  };
  return { session, plan };
}

type Case = { id: string; mode: SessionMode; bg: boolean; sha256: string };
function composeCases(): Case[] {
  const out: Case[] = [];
  const add = (id: string, s: Session, plan: Plan) => {
    for (const mode of MODES) for (const bg of [true, false]) {
      let text: string;
      try { text = JSON.stringify(composeConversation(s, plan, mode, { includeBackground: bg })); } catch (e) { text = `THROW:${(e as Error).message}`; }
      out.push({ id, mode, bg, sha256: sha(text) });
    }
  };
  const dir = path.join(config.dataDir, "sessions");
  for (const n of fs.readdirSync(dir).sort()) {
    const s = getSession(n);
    const plan = s ? readJsonArtifact<Plan>(n, "plan.json") : null;
    if (s && plan) add(n, s, plan);
  }
  const fx = smokeFixture();
  add("smoke-fixture", fx.session, fx.plan);
  return out;
}

if (process.argv.includes("--record-baseline")) {
  if (fs.existsSync(BASELINE)) { console.log("rep-compose-baseline.json exists; refusing to overwrite"); process.exit(1); }
  const cases = composeCases();
  fs.mkdirSync(path.dirname(BASELINE), { recursive: true });
  fs.writeFileSync(BASELINE, JSON.stringify({ candidate_name: config.candidateName, recorded_at: new Date().toISOString(), cases }, null, 2));
  console.log(`baseline written: ${cases.length} cases, ${new Set(cases.map((c) => c.id)).size} plans`);
  process.exit(0);
}

// ===================== 1. Existing prompts byte-identical (real data, read only) =====================
console.log("\n# 1. Existing prompts byte-identical");
{
  if (!fs.existsSync(BASELINE)) ok(false, "rep-compose-baseline.json exists (run --record-baseline before editing prompt.ts)");
  else {
    const base = JSON.parse(fs.readFileSync(BASELINE, "utf8")) as { candidate_name: string; cases: Case[] };
    if (base.candidate_name !== config.candidateName) note("CANDIDATE_NAME differs from the baseline; hashes cannot match");
    const now = new Map(composeCases().map((c) => [`${c.id}|${c.mode}|${c.bg}`, c.sha256]));
    let compared = 0, mismatched = 0, gone = 0;
    for (const c of base.cases) {
      const h = now.get(`${c.id}|${c.mode}|${c.bg}`);
      if (h === undefined) { gone++; continue; }
      compared++;
      if (h !== c.sha256) { mismatched++; console.log(`      mismatch ${c.id} ${c.mode} bg=${c.bg}`); }
    }
    if (gone) note(`${gone} baseline case(s) no longer on disk; skipped`);
    ok(compared > 0 && mismatched === 0, "composeConversation byte-identical to rep-compose-baseline.json (interviews, re-takes, debriefs, AI screens)", `${compared} compared, ${mismatched} mismatched`);
  }
  // git diff server/prompt.ts: one added line in composeConversation, the rest appended at the end of the file.
  let head: string | null = null;
  try { head = execFileSync("git", ["show", "HEAD:server/prompt.ts"], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { head = null; }
  const cur = fs.readFileSync(path.join(repo, "server/prompt.ts"), "utf8");
  const drillLine = "  if (session.drill) return composeDrillConversation(session, plan, mode);   // NEW (drills.md §4.2)\n";
  const repLine = "  if (session.rep) return composeRepConversation(session, plan, mode);       // NEW (generic-drills.md §5.1)\n";
  if (head === null) note("git show HEAD:server/prompt.ts failed; diff shape not checked");
  else if (head.includes(repLine)) note("prompt.ts at HEAD already has the rep dispatch line; diff shape not re-checked");
  else {
    const withLine = head.replace(drillLine, drillLine + repLine);
    ok(withLine !== head && cur.startsWith(withLine) && cur.length > withLine.length && !cur.slice(withLine.length).includes(drillLine),
      "prompt.ts = HEAD + the one dispatch line after the drill line + one appended block", `${cur.length - withLine.length} chars appended`);
  }
}

// ---------- From here on: a temporary data dir ----------
const realDataDir = config.dataDir;
const realLib = path.join(realDataDir, "reps", "library.json");
const libStamp = (f: string) => { try { const st = fs.statSync(f); return `${st.size}@${st.mtimeMs}`; } catch { return "absent"; } };
const realLibBefore = libStamp(realLib);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "check-reps-"));
(config as { dataDir: string }).dataDir = tmpDir;
fs.mkdirSync(path.join(tmpDir, "sessions"), { recursive: true });

const fx = JSON.parse(fs.readFileSync(FIXTURE, "utf8")) as {
  company: string; role: string; jd_text: string; jd_text_no_ai: string; resume_text: string; raw: Array<RepSetOutput["items"][number] & { _expect: string }>;
};
const RAW: RepSetOutput = { items: fx.raw.map(({ _expect: _e, ...r }) => r) };
const at = (s: number) => new Date(Date.UTC(2026, 10, 27, 12, 0, s)).toISOString();
const T = (idx: number, role: Turn["role"], text: string, durMs: number | null = null): Turn => ({ idx, role, text, started_at: at(idx * 10), duration_ms: durMs, source: "client" });
const item = (id: string) => CORE_REPS.find((i) => i.id === id)!;
const INFL = item("core-influence-no-authority");

// ===================== 2. Core library =====================
console.log("\n# 2. Core library");
{
  const parsed = CORE_REPS.filter((i) => RepItemSchema.safeParse(i).success).length;
  ok(CORE_REPS.length === 18 && parsed === 18 && new Set(CORE_REPS.map((i) => i.id)).size === 18, "18 core items parse as RepItem; ids unique", `${parsed} parse`);
  const per = new Map<Competency, number>();
  for (const i of CORE_REPS) for (const c of i.competencies) per.set(c, (per.get(c) ?? 0) + 1);
  const comps: Competency[] = ["motivation_fit", "communication", "ownership_impact", "stakeholder_influence", "prioritisation_execution", "product_sense", "metrics_analytics", "technical_depth", "self_awareness"];
  ok(comps.every((c) => (per.get(c) ?? 0) >= 2), "each of the 9 competencies has >= 2 items", comps.map((c) => `${c}=${per.get(c) ?? 0}`).join(" "));
  const shape = CORE_REPS.filter((i) => wordCount(i.text) > 40 || (i.text.match(/\?/g) ?? []).length > 1);
  ok(shape.length === 0, "text <= 40 words and <= 1 '?'", shape.map((i) => i.id).join(","));
  const intents = CORE_REPS.filter((i) => !/^[^:]{2,40}:/.test(i.intent) || wordCount(i.intent.split(":").slice(1).join(":")) > 15);
  ok(intents.length === 0, "intent matches /^[^:]{2,40}:/ with <= 15 words after the colon", intents.map((i) => i.id).join(","));
  const fu = CORE_REPS.filter((i) => i.follow_ups.length !== 2 || i.follow_ups.some((f) => wordCount(f) > 15 || (f.match(/\?/g) ?? []).length !== 1));
  ok(fu.length === 0, "2 follow-ups each, <= 15 words, one question each", fu.map((i) => i.id).join(","));
  const tmat = CORE_REPS.filter((i) => /^tell me about a time/i.test(i.text) && !i.alternate);
  ok(tmat.length === 0, "every 'tell me about a time' item has an alternate");
  const blocked = CORE_REPS.filter((i) => [i.label, i.text, i.intent, ...i.follow_ups, i.alternate ?? ""].some((f) => blockedText(f) || /\bagain\b|re-?take/i.test(f)));
  ok(blocked.length === 0, "no blockedText hit and no 'again'/'re-take' in any spoken field", blocked.map((i) => i.id).join(","));
  ok(CORE_REPS.every((i) => i.origin === "core" && i.anchor === null && i.keywords.length === 0), "core items: origin core, no anchor, no keywords");
}

// ===================== 3. Rep prompts =====================
console.log("\n# 3. Rep prompts");
const FX_SET = (over: Partial<RepSet> = {}): RepSet => ({
  id: "set-20261127-120000-ab12", created_at: "2026-11-27T12:00:00.000Z", jd_id: null, company: fx.company, role: fx.role,
  resume_id: null, resume_label: null, used_career_history: false, items: [], dropped: 0, ...over,
});
function repSession(it: RepItem, set: RepSet | null, voice: Session["input"]["voice_id"] = "michelle", pace?: Pace): { s: Session; plan: Plan } {
  const input = repInput(it, set, voice, pace);
  const plan = buildRepPlan(it, input, personaFor(voice, it.round));
  const s: Session = {
    id: "20261127-120000-e0e0", created_at: at(0), updated_at: at(0), input, title: `${PREFIX} drill`, status: "ready", error: null, mode: null,
    conversation_id: null, started_at: null, ended_at: null, plan_summary: null, outcome: null, transcript_source: null, phonic_deleted: false,
    rep: specOf(it, set?.id ?? null),
  };
  return { s, plan };
}
{
  let combos = 0, maxLen = 0;
  const failsBy: Record<string, number> = {};
  const bump = (k: string) => { failsBy[k] = (failsBy[k] ?? 0) + 1; };
  const hints = REP_SEEDS.flatMap((t) => t.hints);
  for (const it of CORE_REPS) {
    for (const set of [null, FX_SET()]) {
      const { s, plan } = repSession(it, set);
      if (!SetupInput.safeParse(s.input).success || s.input.length_min !== 10 || s.input.share_background_summary || s.input.check_against_career_history || s.input.use_history !== false) bump("repInput");
      if (!PlanSchema.safeParse(plan).success) bump("Plan.parse");
      if (!set && s.input.topic !== "Practice drill") bump("topic");
      const variable = [it.text, it.intent, ...it.follow_ups, it.alternate ?? ""];
      if (variable.some((v) => HISTORY_GUARD_RE.test(v) || HANDOFF_GUARD_RE.test(v))) bump("guard regex in variable text");
      for (const mode of MODES) {
        combos++;
        let c;
        try { c = composeConversation(s, plan, mode); } catch { bump("compose threw"); continue; }
        const sp = c.system_prompt;
        maxLen = Math.max(maxLen, sp.length);
        if (sp.length > 8000) bump("over 8000");
        if (sp.includes("{{")) bump("{{");
        if (!sp.includes(it.text)) bump("text missing");
        if (/\bagain\b|re-?take/i.test(sp + "\n" + c.welcome_message)) bump("again/re-take");
        if (!sp.includes("\n\nThe drill\n") || sp.includes("Role brief") || sp.includes("Candidate background")) bump("skeleton");
        if (c.max_conversation_duration_sec !== DRILL_MAX_SEC || c.turn_taking !== "very_patient") bump("duration/turn_taking");
        if (c.time_checks.length !== (mode === "web" ? 2 : 0)) bump("time checks");
        if ("audio_speed" in c) bump("audio_speed without pace");
        if (mode === "call_in" && c.welcome_message !== welcomeMessage(s, plan, "call_in")) bump("call_in welcome");
        if (mode === "web" && !/Ready for one quick question\?$/.test(c.welcome_message)) bump("web welcome");
        if (set && !sp.startsWith(`You are ${plan.interviewer.name}, ${plan.interviewer.title} at ${fx.company}. You are interviewing`)) bump("persona line (job)");
        if (!set && !sp.includes("in a short practice drill")) bump("persona line (no job)");
        if (hints.some((h) => normalizeForMatch(sp).includes(normalizeForMatch(h)))) bump("seed hint in prompt");
        if ((mode !== "web") !== sp.includes("This is a phone call.")) bump("phone line");
      }
    }
  }
  ok(combos === 18 * 2 * 3 && Object.keys(failsBy).length === 0,
    "18 core items x (no job; company and role) x 3 modes: <= 8,000, no {{, text present, no again/re-take, skeleton, 300 s, very_patient, time checks, welcomes, no seed hint",
    Object.entries(failsBy).map(([k, v]) => `${k} x${v}`).join("; ") || `max ${maxLen} chars`);
  ok(DRILL_TIME_CHECKS.every((t) => !/\bagain\b|re-?take/i.test(t.message)), "the reused time checks say neither 'again' nor 're-take'");
  const persona = repSession(INFL, null).plan.interviewer;
  ok(persona.name === "Michelle Ortiz" && persona.title === "Panel Interviewer", "persona: voice name and round title", `${persona.name} / ${persona.title}`);
  ok(personaFor("nolan", "recruiter").name === "Nolan Reed" && personaFor("eleanor", "hiring_manager").title === "Hiring Manager", "persona table (nolan, eleanor)");

  // Pace (Gate 6)
  let paceBad = 0, tt = 0;
  for (const p of [undefined, "slower", "brisk"] as const) for (const mode of MODES) {
    const { s, plan } = repSession(INFL, null, "michelle", p);
    const c = composeConversation(s, plan, mode);
    if (c.turn_taking === "very_patient") tt++;
    const want = mode === "web" && p ? PACE[p].audio_speed : undefined;
    if (want === undefined ? "audio_speed" in c : c.audio_speed !== want) paceBad++;
  }
  ok(paceBad === 0, "pace: none -> no audio_speed key; slower/brisk on web -> PACE values; phone modes never carry the key", `slower=${PACE.slower.audio_speed} brisk=${PACE.brisk.audio_speed}`);
  ok(tt === 9, "turn_taking very_patient in all nine pace x mode cases");
  ok(repInput(INFL, null, "michelle", "normal").pace === undefined && repInput(INFL, null, "michelle", "brisk").pace === "brisk", "repInput stores pace only when slower or brisk");

  // Dispatch
  const { s: rs, plan: rp } = repSession(INFL, null);
  const fxs = smokeFixture();
  const drillS: Session = { ...fxs.session, drill: DrillSpecSchema.parse({ parent_id: fxs.session.id, source: { kind: "question", question_id: "q1" }, target_key: "q:q1", label: "x",
    question_id: "q1", question_text: fxs.plan.questions[0].text, question_origin: "plan", parent_question: null, case_setup: null, intent: "", improvement: null, source_turn_idxs: [1] }) };
  const debS: Session = { ...fxs.session, debrief: { real_round: "hiring_manager", real_date: "2026-11-25", interviewer_title: null, consent_at: at(0) } };
  const aiS: Session = { ...fxs.session, input: { ...fxs.session.input, round: "ai_screen" } };
  const head = (s: Session, p: Plan) => composeConversation(s, p, "web").system_prompt;
  ok(head(rs, rp).includes("\n\nThe drill\n"), "a session with rep composes through composeRepConversation");
  ok(!head(drillS, fxs.plan).includes("\n\nThe drill\n") && head(drillS, fxs.plan).includes("\n\nThe re-take\n"), "a re-take still composes as a re-take");
  ok(!head(debS, fxs.plan).includes("\n\nThe drill\n") && head(debS, fxs.plan).includes("\n\nThe debrief\n"), "a debrief still composes as a debrief");
  ok(!head(aiS, fxs.plan).includes("\n\nThe drill\n") && head(aiS, fxs.plan).includes("\n\nThe screen\n"), "an AI screen still composes as an AI screen");
}

// ===================== 4. Generation checks =====================
console.log("\n# 4. Generation checks (invented fixture)");
const SET_ID = "set-20261127-120000-ab12";
const genCtx = { setId: SET_ID, company: fx.company, jdText: fx.jd_text, background: fx.resume_text };
{
  const r = checkGenerated(RAW, genCtx);
  const byText = (t: string) => r.items.find((i) => normalizeForMatch(i.text) === normalizeForMatch(t)) ?? null;
  const expect = (k: string) => fx.raw.filter((x) => x._expect === k);
  const keeps = fx.raw.filter((x) => x._expect.startsWith("keep"));
  const drops = fx.raw.filter((x) => x._expect.startsWith("drop"));
  ok(keeps.every((x) => !!byText(x.text)), "every 'keep' fixture item is kept", `${keeps.length} keep`);
  for (const k of ["drop_anchor", "drop_pay_text", "drop_competencies", "drop_long_text", "drop_two_questions", "drop_pay_intent", "drop_number_not_in_background"]) {
    const x = expect(k)[0];
    ok(!!x && !byText(x.text), `dropped: ${k.replace("drop_", "")}`);
  }
  const dup = expect("drop_duplicate")[0];
  ok(r.items.filter((i) => normalizeForMatch(i.text).startsWith("tell me about a developer-facing api")).length === 1 && !!dup, "dropped: a duplicate text (normalised)");
  ok(r.dropped === drops.length && r.items.length === 2 + keeps.length, "dropped equals the removed count; 2 templated + kept", `dropped ${r.dropped}, items ${r.items.length}`);
  ok(r.items[0].id === `gen-ab12-20261127120000-why-company` && r.items[1].id.endsWith("-why-role") && r.items[0].text === `Why do you want to work at ${fx.company}?`,
    "templated items first, ids gen-<suffix>-why-company / why-role");
  ok(r.items.every((i) => RepItemSchema.safeParse(i).success), "every kept item parses as RepItem (ids match REP_ITEM_ID_RE)");
  const ung = byText(expect("keep_ungrounded_follow_up_removed")[0].text)!;
  ok(ung.follow_ups.length === 1 && !/move from/i.test(ung.follow_ups[0]), "a follow-up with an ungrounded 'move from A to B' is removed");
  const grounded = byText(fx.raw.find((x) => x.label === "Invoicing platform rebuild")!.text)!;
  ok(grounded.follow_ups.some((f) => /move from Globex to Acme Ledger/.test(f)), "a grounded 'move from A to B' follow-up is kept");
  const three = byText(expect("keep_first_two_competencies")[0].text)!;
  ok(eq(three.competencies, ["communication", "ownership_impact"]), "3 competencies keep the first 2");
  const kwItem = byText(expect("keep_blocked_keyword_dropped")[0].text)!;
  ok(eq(kwItem.keywords, ["Globex"]), "a blocked keyword is dropped, the item kept");
  ok(!!byText(expect("keep_number_in_background")[0].text), "a background item whose number occurs in the background text is kept");
  ok(r.items.filter((i) => i.anchor).every((i) => normalizeForMatch(fx.jd_text + "\n" + fx.resume_text).includes(normalizeForMatch(i.anchor!))), "every kept anchor is verbatim in its source");
  const bad = { items: [{ ...RAW.items[0], round: "ai_screen", text: "Tell me about the API decisions you owned for developers." }] };
  ok(checkGenerated(bad, genCtx).items.find((i) => i.origin === "job" && i.id.endsWith("-1"))?.round === "behavioral", "an unknown round becomes behavioral");
  const noBg = checkGenerated(RAW, { ...genCtx, background: null });
  ok(!noBg.items.some((i) => i.origin === "background"), "background items need background text");
  const noCo = checkGenerated(RAW, { ...genCtx, company: null });
  ok(!noCo.items.some((i) => i.id.endsWith("why-company")), "no company -> no templated items");

  // 15 valid items -> 12 with the templated items first.
  const words = ["planning", "testing", "rollout", "staffing", "design", "pricing", "support", "security", "migration", "reporting", "budgeting", "hiring", "tooling", "review", "launch"];
  const many: RepSetOutput = { items: words.map((w) => ({ ...RAW.items[3], label: `Rebuild ${w}`, text: `Tell me more about the ${w} side of the invoicing platform rebuild.` })) };
  const capped = checkGenerated(many, genCtx);
  ok(capped.items.length === 12 && capped.items[0].id.endsWith("why-company") && capped.dropped === 5, "15 valid items come back as 12 with the templated items first; dropped 5", `${capped.items.length} items, dropped ${capped.dropped}`);

  // Prompt: themes, AI line, level rule, focus.
  const base = { company: fx.company, role: fx.role, background: fx.resume_text, backgroundKind: "resume" as const, focus: [] as Competency[] };
  const pAi = buildRepSetPrompt({ ...base, jdText: fx.jd_text });
  const pNo = buildRepSetPrompt({ ...base, jdText: fx.jd_text_no_ai });
  const aiHint = REP_SEEDS.find((t) => t.ai_only)!.hints[0];
  ok(pAi.includes("# Question themes (hints, not scripts)") && pNo.includes("# Question themes (hints, not scripts)"), "the prompt holds the themes section");
  ok(pAi.includes(aiHint) && !pNo.includes(aiHint), "the ai theme appears only for a JD that mentions AI");
  ok(pAi.includes(plannerLevelRule("senior")) && !buildRepSetPrompt({ ...base, role: null, jdText: fx.jd_text }).includes("Calibrate the scope"), "a Senior role gets the level rule line; no role gets none");
  const pF = buildRepSetPrompt({ ...base, jdText: fx.jd_text, focus: ["self_awareness", "metrics_analytics", "communication"] });
  ok(pF.includes("# Focus\nInclude at least one drill for each of: self_awareness, metrics_analytics.") && !pAi.includes("# Focus"), "focus names at most 2 ids; none without suggestions");
  ok(pAi.includes("# Background (private; the interviewer has NOT read it)") && !buildRepSetPrompt({ ...base, background: null, backgroundKind: null, jdText: fx.jd_text }).includes("# Background"), "background section only with background text");
}

// ===================== 5. Previous take, takes, wording change =====================
console.log("\n# 5. Previous take");
let rid = 0;
function mkRef(it: RepItem, opts: { status?: Session["status"]; created?: string; started?: boolean; result?: RepResult | null; sha?: string; setId?: string | null }): RepRef {
  rid++;
  const spec = { ...specOf(it, opts.setId ?? null), ...(opts.sha ? { question_sha: opts.sha } : {}) };
  const created = opts.created ?? at(rid);
  const s: Session = {
    id: `20261127-12${String(rid).padStart(4, "0")}-beef`, created_at: created, updated_at: created,
    input: repInput(it, null, "michelle"), title: `${PREFIX} ref`, status: opts.status ?? "done", error: null,
    mode: opts.started === false ? null : "web", conversation_id: null, started_at: opts.started === false ? null : created, ended_at: null,
    plan_summary: null, outcome: null, transcript_source: null, phonic_deleted: false, rep: spec,
  };
  return { session: s, result: opts.result === undefined ? mkResult("check", 60) : opts.result };
}
function mkResult(mode: RepResult["mode"], words: number, missing: string[] = ["a measurable result"], idxs = [3, 5]): RepResult {
  const stats = { turn_idxs: idxs, words, seconds: 60, estimated: false, fillers: 0 };
  return RepResultSchema.parse({
    generated_at: at(0), mode, answer: stats, question_drift: false,
    check: mode === "check" ? { target_met: "partly", points: [], still_missing: missing, removed_count: 0 } : null,
    compare: mode === "compare" ? { generated_at: at(0), verdict: "improved", target_met: { before: "partly", after: "yes" }, deltas: [], still_missing: missing, before: stats, after: stats, removed_count: 0, question_drift: false, order: "before_first" } : null,
    compared_with: mode === "compare" ? "20261127-120000-0000" : null,
  });
}
{
  const old = mkRef(INFL, { created: at(10) });
  const newer = mkRef(INFL, { created: at(20) });
  const cur = mkRef(INFL, { status: "analyzing", created: at(30), result: null });
  const otherSha = mkRef(INFL, { created: at(25), sha: "0".repeat(64) });
  const errored = mkRef(INFL, { created: at(26), status: "error" });
  const notAns = mkRef(INFL, { created: at(27), result: mkResult("not_answered", 60) });
  const short = mkRef(INFL, { created: at(28), result: mkResult("check", 12) });
  const later = mkRef(INFL, { created: at(40) });
  const refs = [old, newer, cur, otherSha, errored, notAns, short, later];
  ok(previousTake(cur.session, refs)?.session.id === newer.session.id, "the newest earlier done take of the same item and sha with >= 20 words is the previous take");
  ok(previousTake(cur.session, [old, cur, otherSha, errored, notAns, short, later])?.session.id === old.session.id, "skipped: a different sha, status error, not_answered, < 20 words and a later created_at");
  ok(previousTake(cur.session, [cur, otherSha, errored, notAns, short, later]) === null, "none of those alone is a previous take");
  ok(isAnswered(newer) && !isAnswered(notAns) && !isAnswered(short) && !isAnswered(errored), "isAnswered rule");
  const t = takesOf(refs, INFL.id, questionSha(INFL.text));
  ok(!t.some((x) => x.id === otherSha.session.id) && t.length === 7 && t[0].id === old.session.id, "takes: same wording only, oldest first (an older wording is not a chip)", `${t.length} takes`);
  const v = itemView(INFL, null, refs);
  ok(v.busy && v.takes.length === 7 && v.pending_id === null, "itemView: analyzing take -> busy; started takes listed");
  const pend = mkRef(INFL, { status: "ready", started: false, result: null });
  ok(itemView(INFL, null, [pend]).pending_id === pend.session.id && itemView(INFL, null, [pend]).takes.length === 0, "an unstarted ready take is pending, not a take");
}

// ===================== 6. Compare adapter =====================
console.log("\n# 6. Compare adapter");
const PREV_TURNS: Turn[] = [
  T(0, "assistant", "Hi Testy, I'm Michelle Ortiz. Ready for one quick question?"),
  T(1, "user", "Yes, ready."),
  T(2, "assistant", INFL.text),
  T(3, "user", "We worked with the data team and we agreed on a plan together after a few meetings, and in the end everyone was happy with the result of the work.", 9000),
  T(4, "assistant", "What did you personally do?"),
  T(5, "user", "I mostly set up the meetings and kept the notes for the group so that everyone knew what was decided each week.", 7000),
  T(6, "assistant", "Thanks, that's all for this one."),
];
const CUR_TURNS: Turn[] = [
  T(0, "assistant", "Hi Testy, I'm Michelle Ortiz. Ready for one quick question?"),
  T(1, "user", "Yes, ready."),
  T(2, "assistant", INFL.text),
  T(3, "user", "I persuaded the data team lead to move the fraud model launch by two weeks. I showed her the false positive numbers from our pilot and I proposed a smaller first release.", 11000),
  T(4, "assistant", "What changed in the decision because of you?"),
  T(5, "user", "She agreed to the smaller release, and false positives dropped by half in the first month after launch.", 6000),
  T(6, "assistant", "Thanks, that's all for this one."),
];
const emptyDelivery = { candidate_interruptions: null, interruptions_both_directions: null, call_minutes: null };
{
  const spec = specOf(INFL, null);
  const ds = asDrillSpec(spec, { id: "20261127-110000-aaaa", turn_idxs: [3, 5] });
  ok(DrillSpecSchema.safeParse(ds).success && ds.source.kind === "question" && ds.improvement === null && ds.target_key === `rep:${INFL.id}` && eq(ds.source_turn_idxs, [3, 5]),
    "asDrillSpec passes DrillSpec.parse: question source, no improvement, first and last answer turns");
  ok(eq(asDrillSpec(spec, { id: "20261127-110000-aaaa", turn_idxs: [3] }).source_turn_idxs, [3]), "a one-turn answer gives source_turn_idxs [n] (deduped)");
  ok(eq(beforeSide(ds, PREV_TURNS).lines.map((l) => l.turn.idx), [3, 4, 5]), "beforeSide spans exactly the previous answer turns");
  const { s } = repSession(INFL, null);
  const plan = repSession(INFL, null).plan;
  const delivery = computeDelivery(CUR_TURNS, plan, emptyDelivery);
  ok(eq(afterIdxOf(CUR_TURNS, delivery), [3, 5]), "this take's answer turns from delivery: [3, 5]");
  let seen = "";
  const raw: DrillCompareOutput = {
    answered: { a: true, b: true }, target_met: { a: "no", b: "yes" },
    deltas: [{ aspect: "own action", favours: "B", a_note: "team only", b_note: "own persuasion", a_turn: 1, a_quote: "we agreed on a plan together after a few meetings", b_turn: 1, b_quote: "I persuaded the data team lead to move the fraud model launch" }],
    missing: { a: ["own action"], b: [] },
  };
  const swap = (r: DrillCompareOutput): DrillCompareOutput => ({
    answered: { a: r.answered.b, b: r.answered.a }, target_met: { a: r.target_met.b, b: r.target_met.a },
    deltas: r.deltas.map((d) => ({ aspect: d.aspect, favours: d.favours === "A" ? "B" : d.favours === "B" ? "A" : "neither", a_note: d.b_note, b_note: d.a_note, a_turn: d.b_turn, a_quote: d.b_quote, b_turn: d.a_turn, b_quote: d.a_quote })),
    missing: { a: r.missing.b, b: r.missing.a },
  });
  const bf = await compareDrill(s, ds, PREV_TURNS, CUR_TURNS, delivery, { order: "before_first", complete: async ({ prompt }) => { seen = prompt; return raw; } });
  const af = await compareDrill(s, ds, PREV_TURNS, CUR_TURNS, delivery, { order: "after_first", complete: async () => swap(raw) });
  const d0 = bf.result.deltas[0];
  ok(bf.result.verdict === "improved" && d0?.direction === "better" && d0.before?.turn_idx === 3 && d0.after?.turn_idx === 3 && eq(bf.result.target_met, { before: "no", after: "yes" }),
    "before_first with a stub: before = previous take, after = this take, verdict improved");
  ok(eq({ ...bf.result, generated_at: "", order: "" }, { ...af.result, generated_at: "", order: "" }), "both orders give the same result");
  ok(seen.includes(INFL.intent) && seen.includes(ROUNDS.behavioral.rubric) && seen.includes("No specific target was set."), "the compare prompt holds the item intent and the round rubric");
  ok(!seen.includes("Ready for one quick question") && !seen.includes("that's all for this one") && !seen.includes(`Interviewer: ${INFL.text}`), "no welcome, asking turn or close in the compare prompt");
}

// ===================== 7. Check verification =====================
console.log("\n# 7. Check verification");
{
  const side = afterSide(CUR_TURNS, [3, 5]);   // [A 1] = turn 3, [A 2] = turn 4 (interviewer), [A 3] = turn 5
  const P = (kind: "strength" | "missing", turn: number | null, quote: string, aspect = "aspect", note = "a note") => ({ kind, aspect, note, turn, quote });
  const raw: RepCheckOutput = {
    answered: true, target_met: "partly",
    points: [
      P("strength", 1, "I showed her the false positive numbers from our pilot", "evidence", "uses pilot data"),   // kept
      P("strength", null, "", "no quote"),                                                                       // strength with no quote -> dropped
      P("strength", 2, "What changed in the decision because of you", "interviewer"),                            // interviewer turn -> dropped
      P("strength", 1, "I persuaded the", "short"),                                                              // 3 words -> dropped
      P("missing", null, "", "stakeholder view", "no word on her concerns"),                                     // missing without quote -> kept with note
      P("missing", 3, "false positives went up by a lot", "result size", "note to clear"),                       // failed quote -> kept, note cleared
      P("strength", 3, "false positives dropped by half in the first month", "result", "halved"),               // kept
      P("missing", null, "", "m3"), P("missing", null, "", "m4"), P("missing", null, "", "m5"),
    ],
    missing: ["a", "b", "c", "d"],
  };
  const v = verifyRepCheck(raw, side);
  ok(v.points.filter((p) => p.kind === "strength").map((p) => p.aspect).join(",") === "evidence,result", "kept strengths: only the two with verified quotes");
  ok(!v.points.some((p) => ["no quote", "interviewer", "short"].includes(p.aspect)), "dropped: a strength with no quote, a quote on an interviewer turn, a 3-word quote");
  const sv = v.points.find((p) => p.aspect === "stakeholder view");
  ok(!!sv && sv.quote === null && sv.note === "no word on her concerns", "a missing point without a quote is kept with its note");
  const rs = v.points.find((p) => p.aspect === "result size");
  ok(!!rs && rs.quote === null && rs.note === "", "a failed quote clears that point's note");
  ok(v.points.length === 5 && v.still_missing.length === 3, "caps: 5 points, 3 missing", `${v.points.length} points`);
  ok(v.points.find((p) => p.aspect === "result")?.quote?.turn_idx === 5, "local [A n] maps back to the real Turn.idx");
  ok(v.checked === 5 && v.removed === 3, "5 quotes checked, 3 removed", `${v.checked}/${v.removed}`);

  const { s } = repSession(INFL, null);
  const spec = specOf(INFL, null);
  let calls = 0;
  const failing: RepCheckOutput = { answered: true, target_met: "partly", points: [P("strength", 1, "words that are not in the answer at all"), P("strength", 3, "nor are these words in it")], missing: [] };
  const clean: RepCheckOutput = { ...raw, points: raw.points.filter((p) => ["evidence", "result", "stakeholder view"].includes(p.aspect)) };
  const r1 = await checkRep(s, spec, side, { complete: async () => { calls++; return calls === 1 ? failing : clean; } });
  ok(calls === 2 && r1.check.removed_count === 0 && r1.check.points.length === 3 && r1.stats.llm_calls === 2, "removed * 2 > checked -> one retry; the attempt with fewer removed is kept", `${calls} calls`);
  let calls2 = 0;
  const r2 = await checkRep(s, spec, side, { complete: async () => { calls2++; return calls2 === 1 ? failing : failing; } });
  ok(calls2 === 2 && r2.check.removed_count === 2 && r2.check.points.length === 0, "a retry that is no better keeps the first attempt");
  let prompt = "";
  await checkRep(s, spec, side, { complete: async (o) => { prompt = o.prompt; return raw; } });
  ok(prompt.includes("# Target\nNo specific target was set.") && prompt.includes(ROUNDS.behavioral.rubric) && prompt.includes("[A 1] Candidate:") && !prompt.includes("Answer B"),
    "check prompt: question, rubric target, one renumbered answer, no second answer");
}

// ===================== 8. Suggestions and mixed sets =====================
console.log("\n# 8. Suggestions and mixed sets");
function ps(i: number, enough: boolean, tagged: boolean, comps: Array<[Competency, number, number]>, job_key = "co:northwind payments"): ProgressSession {
  return {
    id: `20261120-0000${String(i).padStart(2, "0")}-aaaa`, created_at: at(i), title: "x", job_key, job_label: "x", round: "behavioral", outcome: null,
    enough_signal: enough, tagged,
    competencies: comps.map(([id, to_fix, praised]) => ({ id, to_fix, praised, answers: to_fix + praised, signal: to_fix && praised ? "mixed" : to_fix ? "to_fix" : praised ? "praised" : "none" })),
    unplaced_gaps: 0, delivery: null, story_keys: [],
  };
}
const prog = (sessions: ProgressSession[]): ProgressPayload => ({ built_at: at(0), competencies: [], sessions, jobs: [], stories: [] });
{
  const p = prog([
    ps(1, true, true, [["communication", 2, 0], ["metrics_analytics", 1, 1], ["ownership_impact", 0, 2]]),
    ps(2, true, true, [["stakeholder_influence", 3, 0], ["communication", 1, 1]]),
    ps(3, false, true, [["self_awareness", 9, 0]]),          // short session: ignored
    ps(4, true, false, [["product_sense", 9, 0]]),           // untagged: ignored
  ]);
  const w = weakSpots(p);
  ok(eq(w.map((x) => x.competency), ["stakeholder_influence", "communication"]) && w.length === REP_MAX_PRIORITIES, "ranked by to_fix - praised; never more than 2", w.map((x) => `${x.competency}:${x.to_fix}-${x.praised}`).join(" "));
  ok(w[1].sessions === 2 && w[1].to_fix === 3 && w[1].praised === 1, "counts summed over the counted sessions");
  ok(!w.some((x) => x.competency === "self_awareness" || x.competency === "product_sense"), "untagged and short sessions are ignored");
  const praisedOnly = weakSpots(prog([ps(1, true, true, [["motivation_fit", 0, 2], ["ownership_impact", 0, 1]])]));
  ok(eq(praisedOnly.map((x) => x.competency), ["communication", "stakeholder_influence"]) && praisedOnly.every((x) => x.basis === "not_observed"), "nothing to fix -> not_observed in COMPETENCY_INFO order");
  ok(weakSpots(prog([ps(1, false, true, [["communication", 2, 0]])])).length === 0, "0 counted sessions -> []");

  // pickItem and buildMix on views.
  const setItem = (n: number, comps: Competency[]): RepItem => ({ ...INFL, id: `gen-ab12-20261127120000-${n}`, origin: "job", competencies: comps, label: `Gen ${n}`, text: `Generated question number ${"x".repeat(n)}?` });
  const v = (it: RepItem, refs: RepRef[] = [], setId: string | null = null) => itemView(it, setId, refs);
  const g1 = setItem(1, ["stakeholder_influence"]);
  const g2 = setItem(2, ["stakeholder_influence"]);
  const takenG1 = mkRef(g1, { setId: SET_ID });
  const pool: RepPool = {
    core: CORE_REPS.map((i) => v(i)),
    sets: [{ set: { id: SET_ID, jd_id: null, company: "Northwind Payments", created_at: at(0) }, items: [v(g1, [takenG1], SET_ID), v(g2, [], SET_ID)] }],
  };
  ok(pickItem("stakeholder_influence", pool, "co:northwind payments") === g2.id, "pickItem prefers a never-taken item from the latest job's set");
  ok(pickItem("stakeholder_influence", pool, "co:other co") === "core-influence-no-authority", "no matching set -> core items (never-taken, first competency first)");
  const busyPool: RepPool = { ...pool, sets: [{ ...pool.sets[0], items: [v(g1, [takenG1], SET_ID), { ...v(g2, [], SET_ID), busy: true }] }] };
  ok(pickItem("stakeholder_influence", busyPool, "co:northwind payments") === g1.id, "a busy item is skipped");
  const sugg = suggestReps(p, pool);
  ok(sugg.length === 2 && sugg[0].item_id === g2.id && sugg.every((x) => !!x.item_id), "suggestReps fills item_id from the most recent interview's job", sugg.map((x) => x.item_id).join(","));

  const answered = (id: string) => [mkRef(item(id), {})];
  const mk = (ids: string[]): RepPool => ({ core: CORE_REPS.map((i) => v(i, ids.includes(i.id) ? answered(i.id) : [])), sets: [] });
  ok(buildMix(mk(["core-got-it-wrong"]), []) === null, "buildMix: null with one eligible skill");
  const m2 = buildMix(mk(["core-got-it-wrong", "core-cut-scope"]), []);
  ok(m2?.item_ids.length === 2 && new Set(m2.competencies).size === 2, "buildMix: 2 items with two eligible skills", m2?.competencies.join(","));
  const pool4 = mk(["core-got-it-wrong", "core-cut-scope", "core-define-success", "core-tech-tradeoff"]);
  const m3 = buildMix(pool4, [{ competency: "technical_depth" }, { competency: "metrics_analytics" }, { competency: "product_sense" }]);
  ok(m3?.item_ids.length === 3 && new Set(m3.competencies).size === 3, "buildMix: 3 items with three or more; first competencies distinct", m3?.competencies.join(","));
  ok(!!m3 && m3.competencies[0] === "technical_depth" && m3.competencies[1] === "metrics_analytics", "weak-spot skills first, at most 2 of them");
  const firsts = m3 ? m3.item_ids.map((id) => CORE_REPS.find((i) => i.id === id)!.competencies[0]) : [];
  ok(eq(firsts, m3?.competencies), "each item's first competency is the skill it stands for");
  const busy4: RepPool = { ...pool4, core: pool4.core.map((x) => (x.item.id === "core-tech-tradeoff" || x.item.id === "core-explain-system" ? { ...x, busy: true } : x)) };
  const mb = buildMix(busy4, [{ competency: "technical_depth" }]);
  ok(!!mb && !mb.item_ids.includes("core-tech-tradeoff") && !mb.item_ids.includes("core-explain-system"), "buildMix skips busy items");
  const notAnsPool: RepPool = { core: CORE_REPS.map((i) => v(i, ["core-got-it-wrong", "core-cut-scope"].includes(i.id) ? [mkRef(i, { result: mkResult("not_answered", 5) })] : [])), sets: [] };
  ok(buildMix(notAnsPool, []) === null, "a not_answered take does not unlock a skill");
}

// ===================== 9. Relation, focus, transfer (pure) =====================
console.log("\n# 9. Relation, focus and transfer");
{
  const lib: RepLibraryFile = { version: 1, sets: [] };
  const A = item("core-got-it-wrong");      // self_awareness
  const B = item("core-hard-feedback");     // self_awareness
  const solo = mkRef(A, { status: "ready", started: false, result: null, created: at(100) });
  ok(viewFrom(solo.session, null, [solo], lib).relation === "first", "a lone first take -> first");
  const prevA = mkRef(A, { created: at(110), result: mkResult("check", 60, ["the cause of the mistake"]) });
  const curA = mkRef(A, { created: at(120), result: null, status: "ready", started: false });
  const vPrep = viewFrom(curA.session, null, [prevA, curA], lib);
  ok(vPrep.relation === "same_question" && vPrep.previous?.id === prevA.session.id && vPrep.focus === "the cause of the mistake",
    "a repeat before it starts: same_question, previous = the candidate, focus = its first still-missing point");
  const doneRes: RepResult = { ...mkResult("compare", 60), compared_with: prevA.session.id };
  const doneA = { ...curA, session: { ...curA.session, status: "done" as const, started_at: at(121) }, result: doneRes };
  const vDone = viewFrom(doneA.session, doneRes, [prevA, doneA], lib);
  ok(vDone.relation === "same_question" && vDone.previous?.id === prevA.session.id && vDone.transfer_from === null, "a compared take: same_question, previous = compared_with, no transfer_from");
  const firstB = mkRef(B, { created: at(130), status: "ready", started: false, result: null });
  const vB = viewFrom(firstB.session, null, [prevA, firstB], lib);
  ok(vB.relation === "new_question" && vB.transfer_from?.id === prevA.session.id && vB.transfer_from.target_met === "partly", "first take of another item on the same skill: new_question with transfer_from");
  ok(vB.another_item_id !== null && vB.another_item_id !== B.id && CORE_REPS.find((i) => i.id === vB.another_item_id)?.competencies[0] === "self_awareness", "another_item_id: a different item with the same first competency", vB.another_item_id ?? "");
  ok(vPrep.transfer_from === null && viewFrom(solo.session, null, [solo], lib).transfer_from === null, "transfer_from only for new_question");
  // focus never reaches Phonic or the compare prompt
  const { s, plan } = repSession(A, null);
  const composedAll = MODES.map((m) => JSON.stringify(composeConversation(s, plan, m))).join("\n");
  const ds = asDrillSpec(specOf(A, null), { id: prevA.session.id, turn_idxs: [3, 5] });
  const cp = buildComparePrompt(s, ds, beforeSide(ds, PREV_TURNS), afterSide(CUR_TURNS, [3, 5]), null);
  ok(!!vPrep.focus && !composedAll.includes(vPrep.focus) && !cp.includes(vPrep.focus), "focus is in neither the composed Phonic prompt nor the compare prompt");
  // wording change (Gate 18)
  const oldWording = mkRef(A, { created: at(105), sha: "f".repeat(64) });
  ok(previousTake(curA.session, [oldWording, curA]) === null && !itemView(A, null, [oldWording]).takes.length, "a take of an older wording is not in takes and is never the previous take");
  ok(viewFrom(oldWording.session, oldWording.result, [oldWording], lib).in_library, "an older-wording take still opens (in_library while the item exists)");
}

// ===================== 10. IO: create, cap, review, exclusions =====================
console.log("\n# 10. Create, cap, review and exclusions (temporary data dir)");
const tmpIds = new Set<string>();
const track = (id: string) => { tmpIds.add(id); return id; };
const writeTake = (id: string, turns: Turn[]) => {
  writeArtifact(id, "transcript.client.json", { turns, interrupted_count: 0, conversation_id: null, close_code: 1000 });
  updateSession(id, { status: "live", mode: "web", started_at: new Date().toISOString(), transcript_source: "client", conversation_id: null });
};
try {
  // Library with one generated set (company only, no listing).
  const genSet: RepSet = { ...FX_SET({ id: newSetId() }), items: [] };
  const gen = checkGenerated(RAW, { ...genCtx, setId: genSet.id });
  genSet.items = gen.items;
  addSet(genSet);
  ok(readLibrary().sets.length === 1 && resolveItem(gen.items[0].id, readLibrary())?.set?.id === genSet.id, "addSet writes the temporary library; resolveItem finds a generated item");

  // create, reuse, busy, voice change
  const c1 = createRep({ item_id: INFL.id, voice_id: "michelle" });
  track(c1.id);
  const s1 = getSession(c1.id)!;
  ok(!c1.reused && s1.status === "ready" && s1.rep?.item_id === INFL.id && s1.rep.question_sha === questionSha(INFL.text) && !!s1.plan_summary && s1.title.startsWith("Drill · Influence without authority · General"),
    "createRep: ready, RepSpec snapshot, plan summary, title");
  ok(PlanSchema.safeParse(readJsonArtifact<unknown>(c1.id, "plan.json")).success && readJsonArtifact<Plan>(c1.id, "plan.json")!.interviewer.name === "Michelle Ortiz", "plan.json passes Plan.parse; persona from the voice");
  const c2 = createRep({ item_id: INFL.id, voice_id: "nolan", pace: "slower" });
  ok(c2.reused && c2.id === c1.id && getSession(c1.id)!.input.voice_id === "nolan" && getSession(c1.id)!.input.pace === "slower" && readJsonArtifact<Plan>(c1.id, "plan.json")!.interviewer.name === "Nolan Reed",
    "an unstarted take is reused and follows the new voice and pace");
  ok(codeOf(() => createRep({ item_id: "core-nope", voice_id: "nolan" })) === "no_item", "unknown item -> 404 no_item");
  updateSession(c1.id, { status: "analyzing", started_at: new Date().toISOString(), mode: "web" });
  ok(codeOf(() => createRep({ item_id: INFL.id, voice_id: "nolan" })) === "rep_busy", "a take analyzing -> 409 rep_busy");
  updateSession(c1.id, { status: "done" });
  ok(listSessions().find((li) => li.id === c1.id)?.rep_item === INFL.id, "listSessions item carries rep_item");
  ok(codeOf(() => repView(c1.id)) === "ok" && codeOf(() => repView(createSession(SetupInput.parse({ topic: "x", round: "behavioral", difficulty: "realistic", length_min: 10, voice_id: "nolan", share_background_summary: false, check_against_career_history: false }), `${PREFIX} plain`).id)) === "not_rep",
    "GET /rep on a rep works; on an interview -> 409 not_rep");
  for (const li of listSessions()) if (li.title.startsWith(PREFIX)) track(li.id);
  const ov = repOverview();
  ok(ov.core.length === 18 && ov.sets.length === 1 && !("items" in ov.sets[0].set) && ov.sets[0].items.length === gen.items.length && ov.today.cap === REP_DAILY_SOFT_CAP && ov.generating.state === "idle",
    "repOverview: 18 core, the set without items in its header, today, generating idle");
  ok(ov.suggestions.length === 0 && ov.mix === null && ov.recent[0]?.id === c1.id, "no counted session -> no suggestions; no mix; recent lists the take");

  // Daily cap (Gate 15)
  const capItem = item("core-cut-scope");
  const startOne = (agoMs: number) => {
    const r = createRep({ item_id: capItem.id, voice_id: "michelle", over_cap: true });
    track(r.id);
    updateSession(r.id, { status: "done", started_at: new Date(Date.now() - agoMs).toISOString(), mode: "web" });
    return r.id;
  };
  // c1 is one started take already; add 10 more -> 11 in the window.
  for (let i = 0; i < 10; i++) startOne(3600_000);
  ok(startedInWindow(repRefs(), Date.now()) === 11, "11 started takes in the window");
  const eleventh = createRep({ item_id: capItem.id, voice_id: "michelle" });
  track(eleventh.id);
  ok(!eleventh.reused, "with 11 started, a new take is created normally (a created-but-never-started take does not count)");
  updateSession(eleventh.id, { status: "done", started_at: new Date().toISOString(), mode: "web" });
  ok(codeOf(() => createRep({ item_id: capItem.id, voice_id: "michelle" })) === "rep_daily_cap", "12 started -> 409 rep_daily_cap");
  const over = createRep({ item_id: capItem.id, voice_id: "michelle", over_cap: true });
  track(over.id);
  ok(!over.reused && !!getSession(over.id), "with over_cap it creates");
  ok(codeOf(() => createRep({ item_id: capItem.id, voice_id: "michelle" })) === "rep_daily_cap", "the cap is checked before the pending-reuse return");
  updateSession(eleventh.id, { started_at: new Date(Date.now() - 25 * 3600_000).toISOString() });
  ok(startedInWindow(repRefs(), Date.now()) === 11 && codeOf(() => createRep({ item_id: capItem.id, voice_id: "michelle" })) === "ok", "a take started 25 hours ago does not count");

  // Review end to end with stubs: first take -> check; second -> compare; previous gone -> check (Gate 19).
  const R = item("core-data-changed-mind");
  const plan = repSession(R, null).plan;
  const turnsFor = (t: Turn[]) => t.map((x) => (x.idx === 2 ? { ...x, text: R.text } : x));
  const checkRaw: RepCheckOutput = { answered: true, target_met: "partly", points: [{ kind: "strength", aspect: "own action", note: "set up meetings", turn: 3, quote: "I mostly set up the meetings and kept the notes" }], missing: ["what the data showed"] };
  const run = <X>(fn: () => Promise<X>) => fn();
  const t1 = createRep({ item_id: R.id, voice_id: "michelle", over_cap: true });
  track(t1.id);
  writeTake(t1.id, turnsFor(PREV_TURNS));
  const d1 = computeDelivery(turnsFor(PREV_TURNS), plan, emptyDelivery);
  let compareCalls = 0;
  await finishRep(getSession(t1.id)!, turnsFor(PREV_TURNS), d1, run, { checkComplete: async () => checkRaw, compareComplete: async () => { compareCalls++; throw new Error("no"); } });
  const r1 = readJsonArtifact<RepResult>(t1.id, "rep_result.json");
  ok(getSession(t1.id)?.status === "done" && r1?.mode === "check" && r1.check?.points.length === 1 && r1.check.points[0].quote?.turn_idx === 5 && compareCalls === 0 && RepResultSchema.safeParse(r1).success,
    "first take -> mode check, verified quote, status done, RepResult parses", `mode ${r1?.mode}`);
  await pause();
  const t2 = createRep({ item_id: R.id, voice_id: "michelle", over_cap: true });
  track(t2.id);
  ok(t2.id !== t1.id, "after a done take, Again creates a new take");
  writeTake(t2.id, turnsFor(CUR_TURNS));
  const d2 = computeDelivery(turnsFor(CUR_TURNS), plan, emptyDelivery);
  const cmp: DrillCompareOutput = { answered: { a: true, b: true }, target_met: { a: "partly", b: "yes" }, deltas: [{ aspect: "own action", favours: "B", a_note: "", b_note: "", a_turn: null, a_quote: "", b_turn: 1, b_quote: "I persuaded the data team lead to move the fraud model launch" }], missing: { a: [], b: [] } };
  const rv = await reviewRep(getSession(t2.id)!, turnsFor(CUR_TURNS), d2, run, { order: "before_first", compareComplete: async () => cmp, checkComplete: async () => { throw new Error("no"); } });
  ok(rv.result.mode === "compare" && rv.result.compared_with === t1.id && rv.result.compare?.verdict === "improved" && rv.result.question_drift === false && eq(rv.result.compare.before.turn_idxs, [3, 5]),
    "second take -> mode compare with the first take, verdict improved, no drift");
  const vv = viewFrom(getSession(t2.id)!, null, repRefs(), readLibrary());
  ok(vv.relation === "same_question" && vv.previous?.id === t1.id && vv.focus === "what the data showed" && eq(vv.previous.turns.map((t) => t.idx), [2, 3, 4, 5]),
    "RepView before the review: same_question, previous turns from the asking turn, focus from take 1");
  deleteSessionDir(t1.id);
  const rg = await reviewRep(getSession(t2.id)!, turnsFor(CUR_TURNS), d2, run, { checkComplete: async () => checkRaw, compareComplete: async () => { throw new Error("no"); } });
  ok(rg.result.mode === "check", "previous take deleted by finish time -> check pass, no throw (Gate 19)");
  const shortTurns = turnsFor(CUR_TURNS).slice(0, 4).map((t) => (t.idx === 3 ? { ...t, text: "Sorry, I am not sure." } : t));
  const rs = await reviewRep(getSession(t2.id)!, shortTurns, null, run, { checkComplete: async () => { throw new Error("no call"); } });
  ok(rs.result.mode === "not_answered" && rs.result.check === null && rs.result.compare === null, "under 20 words -> not_answered with no model call");
  const unans = await reviewRep(getSession(t2.id)!, turnsFor(CUR_TURNS), d2, run, { refs: [], checkComplete: async () => ({ ...checkRaw, answered: false }) });
  ok(unans.result.mode === "not_answered", "check says answered: false -> not_answered");
  const ghost = { ...getSession(t2.id)!, id: "20261127-000000-dead" };
  await finishRep(ghost, turnsFor(CUR_TURNS), d2, run, { refs: [], checkComplete: async () => checkRaw });
  ok(!getSession(ghost.id), "finishRep writes nothing when the session was deleted while reviewing");

  // Exclusions (Gate 5)
  const company = fx.company;
  const genItem = gen.items.find((i) => i.origin === "job" && !i.id.includes("why"))!;
  const ex = createRep({ item_id: genItem.id, voice_id: "michelle", over_cap: true });
  track(ex.id);
  writeTake(ex.id, turnsFor(CUR_TURNS).map((t) => (t.idx === 2 ? { ...t, text: genItem.text } : t)));
  updateSession(ex.id, { status: "done" });
  writeArtifact(ex.id, "rep_result.json", mkResult("check", 60));
  ok(getSession(ex.id)?.input.company === company, "a rep from a set carries the set's company");
  const deb = createDebrief({ company: `${PREFIX} Debrief Co`, real_round: "behavioral", real_date: "2026-11-25", voice_id: "nolan", check_against_career_history: false, consent: true });
  track(deb.id);
  const listed = listSessions().filter((i) => !i.drill_of && !i.rep_item);
  ok(!listed.some((i) => i.id === ex.id) && listed.some((i) => i.id === deb.id), "GET /api/sessions' filter drops the rep; a debrief still lists");
  const ctrlInput = SetupInput.parse({ company, role: "Senior PM", round: "behavioral", difficulty: "realistic", length_min: 10, voice_id: "nolan", share_background_summary: false, check_against_career_history: false });
  const ctrl = track(createSession(ctrlInput, `${PREFIX} control`).id);
  const ctext = `Repcheck control question ${crypto.randomBytes(3).toString("hex")} about the rollout?`;
  writeArtifact(ctrl, "plan.json", { ...plan, questions: [{ ...plan.questions[0], text: ctext }] });
  writeArtifact(ctrl, "transcript.json", turnsFor(CUR_TURNS));
  updateSession(ctrl, { status: "done", transcript_source: "phonic" });
  await pause();
  const later = track(createSession(ctrlInput, `${PREFIX} later`).id);
  const asked = practiceHistory(getSession(later)!)?.asked_before ?? [];
  ok(asked.includes(ctext) && !asked.includes(genItem.text), "practiceHistory for the same company lists the control's question, not the rep's", `${asked.length} asked_before`);
  ok(codeOf(() => assertChainable(ex.id, { company })) === "not_chainable", "assertChainable(rep) -> 409 not_chainable");
  ok(!buildProgress().sessions.some((p) => p.id === ex.id), "buildProgress().sessions does not include the rep");
  ok(codeOf(() => createDrill(ex.id, { kind: "question", question_id: "q1" })) === "parent_not_done", "createDrill on a rep -> 409 parent_not_done");
  const exS = getSession(ex.id)!;
  ok(composeConversation(exS, readJsonArtifact<Plan>(ex.id, "plan.json")!, "web").system_prompt.includes("\n\nThe drill\n"), "the stored rep composes with the rep prompt");

  // Deleted set: takes keep their snapshot and still render.
  ok(deleteSet(genSet.id) && readLibrary().sets.length === 0 && !deleteSet(genSet.id), "deleteSet removes the library entry once");
  const rvx = repView(ex.id);
  ok(!rvx.in_library && rvx.spec.item_id === genItem.id && rvx.result?.mode === "check", "a take of a deleted set still renders (in_library false)");
  ok(codeOf(() => createRep({ item_id: genItem.id, voice_id: "michelle", over_cap: true })) === "no_item", "Again on a deleted set's item -> 404 no_item");
} finally {
  for (const id of tmpIds) deleteSessionDir(id);
  for (const li of listSessions()) if (li.title.startsWith(PREFIX) || li.rep_item || li.debrief) deleteSessionDir(li.id);
}

// ===================== 11. Library file =====================
console.log("\n# 11. Library file");
{
  const dir = fs.mkdtempSync(path.join(tmpDir, "lib-"));
  const f = path.join(dir, "library.json");
  ok(eq(readLibrary(f), { version: 1, sets: [] }), "a missing file reads as empty");
  const set: RepSet = { ...FX_SET({ id: "set-20261127-130000-cd34" }), items: checkGenerated(RAW, { ...genCtx, setId: "set-20261127-130000-cd34" }).items };
  writeLibrary({ version: 1, sets: [set] }, f);
  ok(eq(readLibrary(f), { version: 1, sets: [set] }), "round trip through a temporary path");
  fs.writeFileSync(f, "{ not json");
  const empty = readLibrary(f);
  const aside = fs.readdirSync(dir).filter((n) => n.startsWith("library.json.bad-"));
  ok(empty.sets.length === 0 && aside.length === 1 && !fs.existsSync(f), "a corrupt file reads as empty and is renamed to library.json.bad-<ts> first");
  addSet(set, f);
  ok(readLibrary(f).sets.length === 1 && fs.readdirSync(dir).filter((n) => n.startsWith("library.json.bad-")).length === 1, "a later write creates a new file; the bad copy is kept");
  fs.writeFileSync(f, JSON.stringify({ version: 2, sets: [] }));
  readLibrary(f);
  ok(fs.readdirSync(dir).filter((n) => n.startsWith("library.json.bad-")).length === 2, "a file of the wrong shape is moved aside too");
  fs.rmSync(dir, { recursive: true, force: true });
}

// ===================== 12. Privacy =====================
console.log("\n# 12. Privacy");
{
  const gen = checkGenerated(RAW, genCtx);
  const bgItems = gen.items.filter((i) => i.origin === "background");
  const set: RepSet = { ...FX_SET(), items: gen.items };
  const resumeN = normalizeForMatch(fx.resume_text);
  const windows: string[] = [];
  for (let i = 0; i + 30 <= resumeN.length; i += 5) windows.push(resumeN.slice(i, i + 30));
  let leaks = 0, anchors = 0, prompts = 0;
  for (const it of bgItems) {
    const { s, plan } = repSession(it, set);
    const spoken = normalizeForMatch([it.text, it.intent, ...it.follow_ups, it.alternate ?? "", ...it.keywords].join(" \n "));
    for (const mode of MODES) {
      prompts++;
      const c = composeConversation(s, plan, mode);
      const all = normalizeForMatch(`${c.system_prompt}\n${c.welcome_message}\n${c.boosted_keywords.join("\n")}`);
      leaks += windows.filter((w) => all.includes(w) && !spoken.includes(w)).length;
      if (it.anchor && all.includes(normalizeForMatch(it.anchor)) && !spoken.includes(normalizeForMatch(it.anchor))) anchors++;
    }
  }
  ok(prompts > 0 && leaks === 0, "no 30-character window of the fixture resume outside the item's own spoken fields reaches a composed prompt", `${prompts} prompts, ${bgItems.length} background items`);
  note(`anchor text found in a composed prompt outside the spoken fields: ${anchors} (a count, not a gate)`);
  const { s, plan } = repSession(bgItems[0], set);
  const c = JSON.stringify(composeConversation(s, plan, "web"));
  ok(!c.includes("Background (private") && !c.includes(fx.jd_text.slice(0, 60)), "no background or JD section reaches Phonic");
}

// ===================== --llm (Claude only, no Phonic) =====================
if (process.argv.includes("--llm")) {
  console.log("\n# --llm: generation, check and compare with Claude (claude -p; no Phonic)");
  const { listJds, listResumes } = await import("../server/sources.ts");
  try {
    const jds = listJds({}).filter((j) => j.jd_quality === "full");
    const jd = jds.find((j) => listResumes().some((r) => r.jd_id === j.id && r.format === "json")) ?? jds[0];
    if (!jd) ok(false, "a full JD listing exists");
    else {
      const resume = listResumes().find((r) => r.jd_id === jd.id && r.format === "json") ?? null;
      const f = path.join(tmpDir, "llm-library.json");
      const { set, stats } = await buildSet({ jd_id: jd.id, ...(resume ? { resume_id: resume.id } : {}), use_career_history: false }, { file: f, focus: [] });
      const comps = new Set(set.items.flatMap((i) => i.competencies));
      const themed = set.items.filter((i) => REP_SEEDS.some((t) => t.hints.some((h) => contentOverlap(`${i.text} ${i.intent}`, h) >= 0.3))).length;
      console.log(`      set items=${set.items.length} raw=${stats.raw} dropped=${stats.dropped} reasons=${JSON.stringify(stats.reasons)} competencies=${comps.size} resume=${resume ? 1 : 0} themed=${themed} ms=${stats.ms} prompt_chars=${stats.prompt_chars}`);
      ok(set.items.length >= 6, "generated set keeps >= 6 items", `${set.items.length}`);
      ok(comps.size >= 4, ">= 4 distinct competencies", `${comps.size}`);
      ok(set.items.every((i) => RepItemSchema.safeParse(i).success && (!i.anchor || i.anchor.length > 0)), "every item parses; anchors were checked verbatim in code");
      fs.rmSync(f, { force: true });
    }
  } catch (e) {
    ok(false, "generation ran", (e as Error).message.slice(0, 160));
  }
  try {
    const { s } = repSession(INFL, null);
    const spec = specOf(INFL, null);
    const c = await checkRep(s, spec, afterSide(CUR_TURNS, [3, 5]));
    const strengths = c.check.points.filter((p) => p.kind === "strength").length;
    console.log(`      check target_met=${c.check.target_met} points=${c.check.points.length} strengths=${strengths} checked=${c.stats.checked} removed=${c.stats.removed} calls=${c.stats.llm_calls} ms=${c.stats.ms}`);
    ok(c.answered && ["yes", "partly", "no"].includes(c.check.target_met) && strengths >= 1, "check pass: target_met and >= 1 verified strength");
    const ds = asDrillSpec(spec, { id: "20261127-110000-aaaa", turn_idxs: [3, 5] });
    const plan = repSession(INFL, null).plan;
    const r = await compareDrill(s, ds, PREV_TURNS, CUR_TURNS, computeDelivery(CUR_TURNS, plan, emptyDelivery));
    console.log(`      compare verdict=${r.result.verdict} deltas=${r.result.deltas.length} checked=${r.stats.checked} removed=${r.stats.removed} calls=${r.stats.llm_calls} ms=${r.stats.ms}`);
    ok(["improved", "partly"].includes(r.result.verdict), "compare: a vague take, then one with an own decision and result -> improved or partly", r.result.verdict);
  } catch (e) {
    ok(false, "check and compare ran", (e as Error).message.slice(0, 160));
  }
}

// ===================== Nothing left behind (Gate 20) =====================
console.log("\n# Nothing left behind");
{
  const left = listSessions();
  ok(left.length === 0, "no temporary session is left in the temporary data dir", `${left.length}`);
  ok(!fs.existsSync(path.join(tmpDir, "reps", "library.json")) || readLibrary().sets.length === 0, "the temporary library holds no set");
  fs.rmSync(tmpDir, { recursive: true, force: true });
  (config as { dataDir: string }).dataDir = realDataDir;
  const real = listSessions().filter((li) => li.title.startsWith(PREFIX));
  ok(!fs.existsSync(tmpDir) && real.length === 0, "temporary data dir removed; no 'Repcheck' session under data/", `${real.length}`);
  ok(libStamp(realLib) === realLibBefore, "data/reps/library.json untouched by the checks", realLibBefore);
}

console.log(fails ? `\n${fails} check(s) FAILED` : "\nall rep checks passed");
process.exit(fails ? 1 : 0);
