// Weak-spot suggestions and mixed sets for generic drills (docs/plans/generic-drills.md §7.1, Gate 11, 12).
// Pure: no I/O. Code picks from the same counts Progress shows; no model grades or chooses.
import { REP_MAX_PRIORITIES, REP_MIX_SIZE } from "./types.ts";
import type { Competency, ProgressPayload, RepItemView, RepSet, RepSuggestion } from "./types.ts";
import { COMPETENCY_INFO } from "./competencies.ts";

export const REP_SUGGEST_WINDOW = 12;   // last N counted, tagged interview sessions

export type WeakSpot = Omit<RepSuggestion, "item_id">;

/** Up to REP_MAX_PRIORITIES competencies, weakest first; [] with no counted, tagged session. */
export function weakSpots(p: ProgressPayload): WeakSpot[] {
  const counted = p.sessions.filter((s) => s.enough_signal && s.tagged).slice(-REP_SUGGEST_WINDOW);
  if (!counted.length) return [];
  const acc = new Map<Competency, { sessions: number; to_fix: number; praised: number; last: number; lastSignal: string }>();
  counted.forEach((s, i) => {
    for (const o of s.competencies) {
      const a = acc.get(o.id) ?? { sessions: 0, to_fix: 0, praised: 0, last: -1, lastSignal: "none" };
      a.sessions++;
      a.to_fix += o.to_fix;
      a.praised += o.praised;
      a.last = i;
      a.lastSignal = o.signal;
      acc.set(o.id, a);
    }
  });
  const sigRank = (s: string) => (s === "to_fix" ? 0 : s === "mixed" ? 1 : 2);
  const rank1: WeakSpot[] = [...acc.entries()]
    .filter(([, a]) => a.to_fix >= 1)
    .sort(([, a], [, b]) => (b.to_fix - b.praised) - (a.to_fix - a.praised) || sigRank(a.lastSignal) - sigRank(b.lastSignal) || b.last - a.last)
    .map(([id, a]) => ({ competency: id, basis: "to_fix" as const, sessions: a.sessions, to_fix: a.to_fix, praised: a.praised }));
  const rank2: WeakSpot[] = COMPETENCY_INFO.filter((c) => !acc.has(c.id))
    .map((c) => ({ competency: c.id, basis: "not_observed" as const, sessions: 0, to_fix: 0, praised: 0 }));
  return [...rank1, ...rank2].slice(0, REP_MAX_PRIORITIES);
}

export interface RepPool {
  core: RepItemView[];
  sets: Array<{ set: Pick<RepSet, "id" | "jd_id" | "company" | "created_at">; items: RepItemView[] }>;   // newest first
}

const lastTakeAt = (v: RepItemView): string => v.takes.length ? v.takes[v.takes.length - 1].created_at : "";
const setMatches = (set: RepPool["sets"][number]["set"], jobKey: string | null) =>
  !!jobKey && ((!!set.jd_id && jobKey === `jd:${set.jd_id}`) || (!!set.company && jobKey === `co:${set.company.trim().toLowerCase()}`));

/** Best item in one group: never-taken first (an item whose first competency is `c` before one that only carries it),
 *  then the item whose last take is oldest. Busy items are skipped. */
function bestIn(views: RepItemView[], c: Competency, primaryOnly: boolean): RepItemView | null {
  const cand = views.filter((v) => !v.busy && (primaryOnly ? v.item.competencies[0] === c : v.item.competencies.includes(c)));
  cand.sort((a, b) => {
    const ta = a.takes.length ? 1 : 0, tb = b.takes.length ? 1 : 0;
    if (ta !== tb) return ta - tb;
    const pa = a.item.competencies[0] === c ? 0 : 1, pb = b.item.competencies[0] === c ? 0 : 1;
    if (!ta && pa !== pb) return pa - pb;
    return lastTakeAt(a).localeCompare(lastTakeAt(b));
  });
  return cand[0] ?? null;
}

/** Items from the newest set matching the most recent interview's job first, then core, then any other set. */
export function pickItem(c: Competency, pool: RepPool, recentJobKey: string | null, opts: { primaryOnly?: boolean; exclude?: Set<string> } = {}): string | null {
  const ex = opts.exclude ?? new Set<string>();
  const keep = (vs: RepItemView[]) => vs.filter((v) => !ex.has(v.item.id));
  const matching = pool.sets.find((s) => setMatches(s.set, recentJobKey));
  const groups: RepItemView[][] = [
    matching ? keep(matching.items) : [],
    keep(pool.core),
    ...pool.sets.filter((s) => s !== matching).map((s) => keep(s.items)),
  ];
  for (const g of groups) {
    const v = bestIn(g, c, !!opts.primaryOnly);
    if (v) return v.item.id;
  }
  return null;
}

export function recentJobKeyOf(p: ProgressPayload): string | null {
  return p.sessions.length ? p.sessions[p.sessions.length - 1].job_key : null;
}

export function suggestReps(p: ProgressPayload, pool: RepPool): RepSuggestion[] {
  const key = recentJobKeyOf(p);
  return weakSpots(p).map((w) => ({ ...w, item_id: pickItem(w.competency, pool, key) }));
}

/** Gate 11: a mixed set of 3 (or 2) items with distinct first competencies, once two skills each have a finished,
 *  answered take; else null. Weak-spot skills first (at most REP_MAX_PRIORITIES), then by oldest last take. */
export function buildMix(pool: RepPool, suggestions: Pick<RepSuggestion, "competency">[], recentJobKey: string | null = null):
  { item_ids: string[]; competencies: Competency[] } | null {
  const all = [...pool.core, ...pool.sets.flatMap((s) => s.items)];
  const lastAnswered = new Map<Competency, string>();
  for (const v of all) {
    const c = v.item.competencies[0];
    for (const t of v.takes) {
      if (t.status !== "done" || (t.result !== "check" && t.result !== "compare")) continue;
      if ((lastAnswered.get(c) ?? "") < t.created_at) lastAnswered.set(c, t.created_at);
    }
  }
  const eligible = [...lastAnswered.keys()];
  if (eligible.length < 2) return null;
  const size = eligible.length >= REP_MIX_SIZE ? REP_MIX_SIZE : 2;
  const weak = suggestions.map((s) => s.competency).filter((c) => lastAnswered.has(c)).slice(0, REP_MAX_PRIORITIES);
  const rest = eligible.filter((c) => !weak.includes(c)).sort((a, b) => lastAnswered.get(a)!.localeCompare(lastAnswered.get(b)!));
  const item_ids: string[] = [];
  const competencies: Competency[] = [];
  const used = new Set<string>();
  for (const c of [...weak, ...rest]) {
    if (item_ids.length >= size) break;
    const id = pickItem(c, pool, recentJobKey, { primaryOnly: true, exclude: used });
    if (!id) continue;
    used.add(id);
    item_ids.push(id);
    competencies.push(c);
  }
  return item_ids.length >= 2 ? { item_ids, competencies } : null;
}
