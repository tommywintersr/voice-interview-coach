// Generic drills (docs/plans/generic-drills.md §5.2, Gate 5, 6, 9, 13, 15, 18). A rep is a standalone session with
// `rep: RepSpec` and a one-question plan built here in code (no planner, no Claude call). The core is pure so
// scripts/check-reps.ts can feed it fixtures; IO wrappers sit on top.
// Logging: ids, counts and ms only. Never question text, quotes or answer text.
import crypto from "node:crypto";
import {
  DrillSpec as DrillSpecSchema, Plan as PlanSchema, REP_DAILY_SOFT_CAP, REP_MIN_ANSWER_WORDS, RepResult as RepResultSchema,
  RepSpec as RepSpecSchema, SetupInput,
} from "./types.ts";
import type {
  DrillSpec, Pace, Plan, RepCreate, RepItem, RepItemView, RepLibraryFile, RepOverview, RepResult, RepRound, RepSet, RepSpec, RepTake,
  RepView, Session, Turn, VoiceId,
} from "./types.ts";
import { createSession, getSession, HttpError, listSessions, readJsonArtifact, updateSession, writeArtifact } from "./store.ts";
import { normalizeForMatch, resolveJob, summarizePlan } from "./planner.ts";
import { sessionTurns } from "./handoff.ts";
import { COMPETENCY_INFO } from "./competencies.ts";
import { buildProgress } from "./progress.ts";
import { CORE_REPS, generatingState, readLibrary } from "./rep-library.ts";
import { buildMix, pickItem, recentJobKeyOf, suggestReps, type RepPool } from "./rep-suggest.ts";

// ---------- Persona (§3.4, Gate 9) ----------

export const REP_PERSONA_NAME: Record<VoiceId, string> = { nolan: "Nolan Reed", michelle: "Michelle Ortiz", phillip: "Phillip Grant", eleanor: "Eleanor Shaw" };
export const REP_PERSONA_TITLE: Record<RepRound, string> = { recruiter: "Recruiter", hiring_manager: "Hiring Manager", behavioral: "Panel Interviewer" };
/** SetupInput needs a job or a topic; a drill with no job gets this topic. */
export const REP_TOPIC = "Practice drill";
export const REP_USD_PER_DRILL = 0.35;   // DRILL_MAX_SEC at $0.07/min

export function personaFor(voice: VoiceId, round: RepRound): { name: string; title: string } {
  return { name: REP_PERSONA_NAME[voice], title: REP_PERSONA_TITLE[round] };
}

// ---------- Pure helpers ----------

export function questionSha(text: string): string {
  return crypto.createHash("sha256").update(normalizeForMatch(text)).digest("hex");
}

/** Core items first, then generated sets. Templated text is already filled in. */
export function resolveItem(id: string, lib: RepLibraryFile): { item: RepItem; set: RepSet | null } | null {
  const c = CORE_REPS.find((i) => i.id === id);
  if (c) return { item: c, set: null };
  for (const set of lib.sets) {
    const item = set.items.find((i) => i.id === id);
    if (item) return { item, set };
  }
  return null;
}

/** Job fields from the set, else the practice topic; no background, no career check, no history; length 10 for the
 *  token TTL and phone window only. Pace is stored only when it is slower or brisk (Gate 6). */
export function repInput(item: RepItem, set: RepSet | null, voice: VoiceId, pace?: Pace): SetupInput {
  const company = set?.company?.trim() || "";
  const role = set?.role?.trim() || "";
  const hasJob = !!set?.jd_id || (!!company && !!role);
  return SetupInput.parse({
    ...(set?.jd_id ? { jd_id: set.jd_id } : {}),
    ...(company ? { company: company.slice(0, 120) } : {}),
    ...(role ? { role: role.slice(0, 160) } : {}),
    ...(hasJob ? {} : { topic: REP_TOPIC }),
    round: item.round,
    difficulty: "realistic",
    length_min: 10,
    voice_id: voice,
    share_background_summary: false,
    check_against_career_history: false,
    use_history: false,
    ...(pace === "slower" || pace === "brisk" ? { pace } : {}),
  });
}

export function buildRepPlan(item: RepItem, input: SetupInput, persona: { name: string; title: string }): Plan {
  const job = resolveJob(input);
  const seen = new Set<string>();
  const keywords: string[] = [];
  for (const raw of [job.company ?? "", ...item.keywords]) {
    const k = raw.replace(/\s+/g, " ").trim();
    if (!k || k.length >= 50 || seen.has(k.toLowerCase())) continue;
    seen.add(k.toLowerCase());
    keywords.push(k);
    if (keywords.length >= 20) break;
  }
  return PlanSchema.parse({
    interviewer: { ...persona },
    role_brief: "",
    candidate_snapshot: "",
    questions: [{
      id: "q1", priority: "core", text: item.text, intent: item.intent, jd_requirement: null,
      follow_ups: item.follow_ups.slice(0, 3), alternate: item.alternate,
    }],
    case_facts: null,
    boosted_keywords: keywords,
    basis: job.basis,
  });
}

export function specOf(item: RepItem, setId: string | null): RepSpec {
  return RepSpecSchema.parse({
    item_id: item.id, set_id: setId, origin: item.origin, competencies: item.competencies, label: item.label,
    question_text: item.text, intent: item.intent, question_sha: questionSha(item.text),
  });
}

/** In-memory DrillSpec so compareDrill runs unedited: the question source takes buildComparePrompt's rubric branch. */
export function asDrillSpec(spec: RepSpec, prev: { id: string; turn_idxs: number[] }): DrillSpec {
  const ids = prev.turn_idxs.length ? [...new Set([prev.turn_idxs[0], prev.turn_idxs[prev.turn_idxs.length - 1]])] : [];
  return DrillSpecSchema.parse({
    parent_id: prev.id,
    source: { kind: "question", question_id: "q1" },
    target_key: `rep:${spec.item_id}`,
    label: spec.label,
    question_id: "q1",
    question_text: spec.question_text,
    question_origin: "plan",
    parent_question: null,
    case_setup: null,
    intent: spec.intent,
    improvement: null,
    source_turn_idxs: ids,
  });
}

export interface RepRef { session: Session; result: RepResult | null }
const ACTIVE = new Set(["live", "wrapping_up", "analyzing"]);
const isPending = (s: Session) => s.status === "ready" && !s.started_at;
const byCreated = (a: RepRef, b: RepRef) =>
  a.session.created_at < b.session.created_at ? -1 : a.session.created_at > b.session.created_at ? 1 : a.session.id.localeCompare(b.session.id);
const earlier = (a: Session, b: Session) => a.created_at < b.created_at || (a.created_at === b.created_at && a.id < b.id);
const sameDrill = (r: RepRef, itemId: string, sha: string) => r.session.rep?.item_id === itemId && r.session.rep?.question_sha === sha;

/** A finished take with a real answer: the only kind that can be the "before" or unlock a mixed set. */
export function isAnswered(r: RepRef): boolean {
  return r.session.status === "done" && !!r.result && r.result.mode !== "not_answered" && r.result.answer.words >= REP_MIN_ANSWER_WORDS;
}

export function takeOf(r: RepRef): RepTake {
  const res = r.result;
  return {
    id: r.session.id, created_at: r.session.created_at, status: r.session.status, mode: r.session.mode,
    result: res?.mode ?? null,
    verdict: res?.compare?.verdict ?? null,
    target_met: res?.check?.target_met ?? res?.compare?.target_met?.after ?? null,
    seconds: res ? res.answer.seconds : null,
  };
}

/** Started takes of one wording (item_id + question_sha), oldest first (Gate 18). */
export function takesOf(refs: RepRef[], itemId: string, sha: string): RepTake[] {
  return refs.filter((r) => sameDrill(r, itemId, sha) && !!r.session.started_at).sort(byCreated).map(takeOf);
}

/** §2: the newest earlier take of the same wording, done, answered with >= REP_MIN_ANSWER_WORDS words. */
export function previousTake(cur: Session, refs: RepRef[]): RepRef | null {
  const spec = cur.rep;
  if (!spec) return null;
  const c = refs.filter((r) => r.session.id !== cur.id && sameDrill(r, spec.item_id, spec.question_sha) && isAnswered(r) && earlier(r.session, cur));
  c.sort(byCreated);
  return c[c.length - 1] ?? null;
}

export function itemView(item: RepItem, setId: string | null, refs: RepRef[]): RepItemView {
  const sha = questionSha(item.text);
  const mine = refs.filter((r) => sameDrill(r, item.id, sha)).sort(byCreated);
  return {
    item, set_id: setId,
    takes: mine.filter((r) => !!r.session.started_at).map(takeOf),
    pending_id: mine.find((r) => isPending(r.session))?.session.id ?? null,
    busy: refs.some((r) => r.session.rep?.item_id === item.id && ACTIVE.has(r.session.status)),
  };
}

export function poolFrom(lib: RepLibraryFile, refs: RepRef[]): RepPool & { setsFull: Array<{ set: Omit<RepSet, "items">; items: RepItemView[] }> } {
  const core = CORE_REPS.map((i) => itemView(i, null, refs));
  const setsFull = [...lib.sets]
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : b.id.localeCompare(a.id)))
    .map(({ items, ...set }) => ({ set, items: items.map((i) => itemView(i, set.id, refs)) }));
  return { core, sets: setsFull, setsFull };
}

/** Drills started in the 24 hours before `now` (a rolling window; created-but-never-started takes do not count). */
export function startedInWindow(refs: RepRef[], now: number): number {
  return refs.filter((r) => {
    const t = Date.parse(r.session.started_at ?? "");
    return Number.isFinite(t) && t > now - 24 * 3600_000 && t <= now;
  }).length;
}

/** The previous take's turns from the asking turn through its last answer turn (display only). */
function previousTurns(r: RepRef): Turn[] {
  const turns = sessionTurns(r.session) ?? [];
  const ids = r.result?.answer.turn_idxs ?? [];
  if (!ids.length) return [];
  const first = turns.findIndex((t) => t.idx === ids[0]);
  const last = turns.findIndex((t) => t.idx === ids[ids.length - 1]);
  if (first < 0 || last < first) return [];
  let from = first;
  for (let i = first - 1; i >= 0; i--) if (turns[i].role === "assistant") { from = i; break; }
  return turns.slice(from, last + 1);
}

/** Pure part of GET /api/sessions/:id/rep (Gate 12, 13). */
export function viewFrom(s: Session, result: RepResult | null, refs: RepRef[], lib: RepLibraryFile): RepView {
  const spec = RepSpecSchema.parse(s.rep);
  const prevRef = result?.compared_with
    ? refs.find((r) => r.session.id === result.compared_with) ?? null
    : s.status !== "done" ? previousTake(s, refs) : null;
  const first = spec.competencies[0];
  const transfer = refs
    .filter((r) => r.session.id !== s.id && r.session.rep && r.session.rep.item_id !== spec.item_id && r.session.rep.competencies[0] === first
      && isAnswered(r) && earlier(r.session, s))
    .sort(byCreated).pop() ?? null;
  let relation: RepView["relation"] = "first";
  if (result?.mode === "compare" || (s.status !== "done" && !!prevRef)) relation = "same_question";
  else if (!previousTake(s, refs) && transfer) relation = "new_question";
  const pool = poolFrom(lib, refs);
  return {
    spec,
    in_library: !!resolveItem(spec.item_id, lib),
    result,
    previous: prevRef ? { id: prevRef.session.id, created_at: prevRef.session.created_at, turns: previousTurns(prevRef) } : null,
    takes: takesOf(refs, spec.item_id, spec.question_sha),
    relation,
    transfer_from: relation === "new_question" && transfer
      ? { id: transfer.session.id, label: transfer.session.rep!.label, created_at: transfer.session.created_at, target_met: takeOf(transfer).target_met }
      : null,
    focus: prevRef?.result?.check?.still_missing[0] ?? prevRef?.result?.compare?.still_missing[0] ?? null,
    another_item_id: pickItem(first, pool, null, { primaryOnly: true, exclude: new Set([spec.item_id]) }),
  };
}

// ---------- IO ----------

export function readRepResult(id: string): RepResult | null {
  const r = RepResultSchema.safeParse(readJsonArtifact<unknown>(id, "rep_result.json"));
  return r.success ? r.data : null;
}

export function repRefs(): RepRef[] {
  const out: RepRef[] = [];
  for (const li of listSessions()) {
    if (!li.rep_item) continue;
    const s = getSession(li.id);
    if (!s?.rep) continue;
    out.push({ session: s, result: readRepResult(s.id) });
  }
  return out;
}

/** POST /api/reps. Synchronous from the checks to the last write (no await), as createDrill is. */
export function createRep(body: RepCreate, opts: { now?: number } = {}): { id: string; reused: boolean } {
  const lib = readLibrary();
  const found = resolveItem(body.item_id, lib);
  if (!found) throw new HttpError(404, "no_item", "That drill is not in the library any more.");
  const { item, set } = found;
  const refs = repRefs();
  const started = startedInWindow(refs, opts.now ?? Date.now());
  if (started >= REP_DAILY_SOFT_CAP && !body.over_cap) {
    throw new HttpError(409, "rep_daily_cap", `You've started ${started} drills in the last 24 hours (up to about $${(started * REP_USD_PER_DRILL).toFixed(2)}). Start another?`);
  }
  const sha = questionSha(item.text);
  const mine = refs.filter((r) => r.session.rep?.item_id === item.id).sort(byCreated);
  const pending = mine.find((r) => r.session.rep?.question_sha === sha && isPending(r.session))?.session ?? null;
  const pace = body.pace === "slower" || body.pace === "brisk" ? body.pace : undefined;
  if (pending) {
    if (pending.input.voice_id !== body.voice_id || pending.input.pace !== pace) {
      // Unstarted, so nothing has been sent anywhere yet: follow the voice and pace he picked this time.
      const input = repInput(item, set, body.voice_id, pace);
      const plan = buildRepPlan(item, input, personaFor(body.voice_id, item.round));
      writeArtifact(pending.id, "plan.json", plan);
      updateSession(pending.id, { input, plan_summary: summarizePlan(plan) });
    }
    console.log(`[rep] item=${item.id} reused=${pending.id}`);
    return { id: pending.id, reused: true };
  }
  if (mine.some((r) => ACTIVE.has(r.session.status))) throw new HttpError(409, "rep_busy", "A take of this drill is still in progress.");

  const input = repInput(item, set, body.voice_id, pace);
  const plan = buildRepPlan(item, input, personaFor(body.voice_id, item.round));
  const spec = specOf(item, set?.id ?? null);
  const title = `Drill · ${item.label} · ${set?.company?.trim() || "General"}`.slice(0, 160);
  const s = createSession(input, title);
  writeArtifact(s.id, "plan.json", plan);
  updateSession(s.id, { rep: spec, status: "ready", plan_summary: summarizePlan(plan) });
  console.log(`[rep] item=${item.id} created=${s.id} takes=${mine.filter((r) => !!r.session.started_at).length} today=${started}${body.over_cap ? " over_cap=1" : ""}`);
  return { id: s.id, reused: false };
}

export function repOverview(opts: { now?: number } = {}): RepOverview {
  const lib = readLibrary();
  const refs = repRefs();
  const pool = poolFrom(lib, refs);
  let progress = null;
  try { progress = buildProgress(); } catch { progress = null; }
  const suggestions = progress ? suggestReps(progress, pool) : [];
  return {
    competencies: COMPETENCY_INFO,
    core: pool.core,
    sets: pool.setsFull,
    suggestions,
    mix: buildMix(pool, suggestions, progress ? recentJobKeyOf(progress) : null),
    today: { started: startedInWindow(refs, opts.now ?? Date.now()), cap: REP_DAILY_SOFT_CAP },
    generating: generatingState(),
    recent: refs.filter((r) => !!r.session.started_at).sort(byCreated).reverse().slice(0, 10)
      .map((r) => ({ ...takeOf(r), item_id: r.session.rep!.item_id, label: r.session.rep!.label })),
  };
}

export function repView(id: string): RepView {
  const s = getSession(id);
  if (!s) throw new HttpError(404, "not_found", "Session not found.");
  if (!s.rep) throw new HttpError(409, "not_rep", "This session is not a drill.");
  return viewFrom(s, readRepResult(s.id), repRefs(), readLibrary());
}
