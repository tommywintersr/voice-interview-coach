// Review player model (docs/plans/review-player.md §5, §8; Gate 6, 10, 20; orchestrator amendments C1, C6).
// Pure: imports types and audioSync.ts only. No React, no CSS, no api.ts, so scripts can import it in Node.
import type { AskedQuestion, DeliveryMetrics, Feedback, QuestionRef, Turn } from "../../../../../server/types.ts";
import { END_GAP_SEC, PREROLL_SEC, turnStarts } from "../audioSync.ts";

export const SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;
export const SKIP_SEC = 10;
export const LOOKAHEAD_SEC = PREROLL_SEC + 0.02;
/** Smallest hit area (and so the smallest centre spacing) of a timeline marker or Q tick, at every width (C1, WCAG 2.5.8). */
export const MIN_HIT_PX = 24;
/** Q tick labels hide (dot only) when two ticks are closer than this (§5.4). */
export const TICK_LABEL_GAP_PX = 28;
const WPM = 150;

// ---------- notes ----------

export type NoteType = "good" | "gap" | "improve" | "accuracy";
export const NOTE_TYPES: NoteType[] = ["good", "gap", "improve", "accuracy"];
export type AccKind = "contradicts_record" | "possible_mishearing" | "not_in_record" | "contradicts" | "shifted";
/** Strongest first (C6): a clustered accuracy marker shows the strongest kind it holds. */
export const ACC_KIND_ORDER: AccKind[] = ["contradicts_record", "contradicts", "possible_mishearing", "shifted", "not_in_record"];

export interface NoteRef {
  id: string;                         // "good-0", "gap-3", "improve-1", "acc-4", "cons-0" (index in its source array)
  type: NoteType;
  source: "went_well" | "gaps" | "improvements" | "accuracy" | "consistency";
  index: number;                      // position in the source array (RedoButton uses this for improvements)
  turnIdx: number | null;
  accKind?: AccKind;                  // accuracy and consistency notes only
}

const SOURCE_ORDER: NoteRef["source"][] = ["went_well", "gaps", "improvements", "accuracy", "consistency"];

export function collectNotes(fb: Feedback | null, opts: { accuracyOn: boolean; showConsistency: boolean }): NoteRef[] {
  if (!fb) return [];
  const out: NoteRef[] = [];
  fb.went_well.forEach((w, i) => out.push({ id: `good-${i}`, type: "good", source: "went_well", index: i, turnIdx: w.turn_idx }));
  fb.gaps.forEach((g, i) => out.push({ id: `gap-${i}`, type: "gap", source: "gaps", index: i, turnIdx: g.turn_idx }));
  fb.improvements.forEach((im, i) => out.push({ id: `improve-${i}`, type: "improve", source: "improvements", index: i, turnIdx: im.turn_idx }));
  if (opts.accuracyOn) {
    fb.accuracy.forEach((a, i) => out.push({ id: `acc-${i}`, type: "accuracy", source: "accuracy", index: i, turnIdx: a.turn_idx, accKind: a.kind }));
  }
  if (opts.showConsistency && fb.consistency) {
    fb.consistency.forEach((c, i) => out.push({ id: `cons-${i}`, type: "accuracy", source: "consistency", index: i, turnIdx: c.turn_idx, accKind: c.kind }));
  }
  return out;
}

/** Inline order within one turn: good → gap → improve → accuracy → consistency, then source order. */
export function noteOrder(a: NoteRef, b: NoteRef): number {
  return SOURCE_ORDER.indexOf(a.source) - SOURCE_ORDER.indexOf(b.source) || a.index - b.index;
}

export function strongestAccKind(kinds: Array<AccKind | undefined>): AccKind | null {
  let best: AccKind | null = null;
  for (const k of kinds) {
    if (!k) continue;
    if (best === null || ACC_KIND_ORDER.indexOf(k) < ACC_KIND_ORDER.indexOf(best)) best = k;
  }
  return best;
}

// ---------- timeline ----------

export interface Segment { turnIdx: number; role: Turn["role"]; start: number; end: number; long: boolean; estimated: boolean }
export interface Marker {
  key: string; type: NoteType; turnIdx: number; at: number; noteIds: string[];
  accKind: AccKind | null;            // accuracy markers: the strongest kind (C6); null otherwise
  filled: boolean;                    // false only for accuracy markers without a contradicts_record note (C6)
}
export interface QTick { turnIdx: number; questionId: string; label: string; name: string; priority: "core" | "optional" | null; at: number }
export interface Timeline {
  axis: "audio" | "transcript" | "none";
  duration: number;
  segments: Segment[];               // sorted by start
  starts: Map<number, number>;       // turnIdx → axis seconds (positioned turns only)
  markers: Marker[];
  ticks: QTick[];
}

function wordsOf(text: string): number {
  const m = text.trim().match(/\S+/g);
  return m ? m.length : 0;
}

function turnLenSec(t: Turn): number {
  if (t.duration_ms !== null && Number.isFinite(t.duration_ms) && t.duration_ms > 0) return t.duration_ms / 1000;
  return Math.max(1, (wordsOf(t.text) / WPM) * 60);
}

/** Seconds (not rounded) from the first parseable started_at; an unparseable start lands at the previous turn's estimated end. */
export function preciseOffsets(turns: Turn[]): Map<number, { sec: number; estimated: boolean }> {
  const out = new Map<number, { sec: number; estimated: boolean }>();
  let base: number | null = null;
  for (const t of turns) {
    const ms = Date.parse(t.started_at);
    if (Number.isFinite(ms)) { base = ms; break; }
  }
  let prev: { sec: number; turn: Turn } | null = null;
  for (const t of turns) {
    const ms = Date.parse(t.started_at);
    let sec: number;
    let estimated = false;
    if (base !== null && Number.isFinite(ms)) sec = Math.max(0, (ms - base) / 1000);
    else { sec = prev ? prev.sec + turnLenSec(prev.turn) : 0; estimated = true; }
    out.set(t.idx, { sec, estimated });
    prev = { sec, turn: t };
  }
  return out;
}

export function buildTimeline(i: {
  turns: Turn[] | null;
  audio: { t0: string | null; durationSec: number } | null;   // null unless saved
  delivery: DeliveryMetrics | null;
  notes: NoteRef[];
  asked: AskedQuestion[] | null | undefined;
  questions: QuestionRef[] | null;
}): Timeline {
  const turns = i.turns ?? [];
  if (!turns.length) {
    return { axis: "none", duration: i.audio?.durationSec ?? 0, segments: [], starts: new Map(), markers: [], ticks: [] };
  }
  const linked = i.audio ? turnStarts(turns, i.audio.t0, i.audio.durationSec) : new Map<number, number>();
  const axis: Timeline["axis"] = linked.size > 0 ? "audio" : "transcript";
  const starts = new Map<number, number>();
  const est = new Map<number, boolean>();
  if (axis === "audio") {
    for (const [k, v] of linked) { starts.set(k, v); est.set(k, false); }
  } else {
    for (const [k, v] of preciseOffsets(turns)) { starts.set(k, v.sec); est.set(k, v.estimated); }
  }
  const byIdx = new Map(turns.map((t) => [t.idx, t]));
  const longSet = new Set((i.delivery?.answers ?? []).filter((a) => a.flag === "long").map((a) => a.turn_idx));
  const order = turns.filter((t) => starts.has(t.idx)).map((t) => ({ t, start: starts.get(t.idx)! }));
  order.sort((a, b) => a.start - b.start || a.t.idx - b.t.idx);

  const axisMax = axis === "audio" ? i.audio!.durationSec : Infinity;
  const segments: Segment[] = order.map((o, k) => {
    const next = order[k + 1];
    let end = next ? next.start - END_GAP_SEC : o.start + turnLenSec(o.t);
    if (axisMax > 0 && Number.isFinite(axisMax)) end = Math.min(end, axisMax);
    end = Math.max(o.start, end);
    return { turnIdx: o.t.idx, role: o.t.role, start: o.start, end, long: longSet.has(o.t.idx) && o.t.role === "user", estimated: est.get(o.t.idx) ?? false };
  });
  const duration = axis === "audio" ? i.audio!.durationSec : (segments.length ? segments[segments.length - 1].end : 0);

  // markers: one per (turn, type)
  const groups = new Map<string, Marker>();
  for (const n of i.notes) {
    if (n.turnIdx === null || !byIdx.has(n.turnIdx)) continue;
    const at = starts.get(n.turnIdx);
    if (at === undefined) continue;
    const key = `${n.type}-${n.turnIdx}`;
    const g = groups.get(key);
    if (g) g.noteIds.push(n.id);
    else groups.set(key, { key, type: n.type, turnIdx: n.turnIdx, at, noteIds: [n.id], accKind: null, filled: true });
  }
  const noteById = new Map(i.notes.map((n) => [n.id, n]));
  const markers = [...groups.values()];
  for (const m of markers) {
    if (m.type !== "accuracy") continue;
    m.accKind = strongestAccKind(m.noteIds.map((id) => noteById.get(id)?.accKind));
    m.filled = m.accKind === "contradicts_record";
  }
  markers.sort((a, b) => a.at - b.at || NOTE_TYPES.indexOf(a.type) - NOTE_TYPES.indexOf(b.type));

  // Q ticks from `asked` (plan ids; Q1 answer)
  const ticks: QTick[] = [];
  for (const a of i.asked ?? []) {
    const at = starts.get(a.turn_idx);
    if (at === undefined) continue;
    const q = i.questions?.find((x) => x.id === a.question_id);
    ticks.push({
      turnIdx: a.turn_idx, questionId: a.question_id, label: tickLabel(a.question_id),
      name: q?.label ?? a.question_id, priority: q?.priority ?? null, at,
    });
  }
  ticks.sort((a, b) => a.at - b.at);
  return { axis, duration, segments, starts, markers, ticks };
}

/** "q3" → "Q3"; an id that is not q<number> is shown as is. */
export function tickLabel(id: string): string {
  return /^q\d+$/i.test(id) ? `Q${id.slice(1)}` : id;
}

/** Index of the last segment with start <= t, or -1. */
export function segmentIndexAt(segs: Segment[], t: number): number {
  let lo = 0, hi = segs.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid].start <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

/** That segment if t < its end, else null (a gap, or after the last end). */
export function segmentAt(segs: Segment[], t: number): Segment | null {
  const k = segmentIndexAt(segs, t);
  return k >= 0 && t < segs[k].end ? segs[k] : null;
}

/** Turn under the playhead for the row highlight: the lookahead rule of today's player. */
export function turnIdxAt(segs: Segment[], t: number): number | null {
  const k = segmentIndexAt(segs, t + LOOKAHEAD_SEC);
  return k >= 0 ? segs[k].turnIdx : null;
}

/** Who is speaking (Gate 10): your turn counts from start − PREROLL, the interviewer's from its start. */
export function speakerAt(segs: Segment[], t: number): Turn["role"] | null {
  const k = segmentIndexAt(segs, t);
  const next = segs[k + 1];
  if (next && next.role === "user" && t >= next.start - PREROLL_SEC && t < next.end) return "user";
  const s = k >= 0 && t < segs[k].end ? segs[k] : null;
  return s ? s.role : null;
}

// ---------- clustering ----------

export interface MarkerStack {
  key: string; at: number; leftPct: number;
  turnIdx: number;                    // earliest turn in the stack (activation seeks here)
  firstNoteId: string;                // first card to scroll to
  markers: Marker[];                  // ≤ 1 marker per type after merge, in NOTE_TYPES order
}

export function clusterMarkers(m: Marker[], duration: number, widthPx: number, minGapPx = MIN_HIT_PX): MarkerStack[] {
  if (duration <= 0 || widthPx <= 0) return [];
  const sorted = [...m].sort((a, b) => a.at - b.at || NOTE_TYPES.indexOf(a.type) - NOTE_TYPES.indexOf(b.type));
  const groups: Marker[][] = [];
  let anchorX = -Infinity;
  for (const mk of sorted) {
    const x = (mk.at / duration) * widthPx;
    if (groups.length && x - anchorX < minGapPx) groups[groups.length - 1].push(mk);
    else { groups.push([mk]); anchorX = x; }
  }
  return groups.map((g) => {
    const byType = new Map<NoteType, Marker>();
    for (const mk of g) {
      const cur = byType.get(mk.type);
      if (!cur) { byType.set(mk.type, { ...mk, noteIds: [...mk.noteIds] }); continue; }
      cur.noteIds.push(...mk.noteIds);
      if (mk.type === "accuracy") {
        cur.accKind = strongestAccKind([cur.accKind ?? undefined, mk.accKind ?? undefined]);
        cur.filled = cur.accKind === "contradicts_record";
      }
    }
    const first = g[0];
    const merged = NOTE_TYPES.map((t) => byType.get(t)).filter((x): x is Marker => !!x);
    return {
      key: g.map((x) => x.key).join("|"),
      at: first.at,
      leftPct: Math.min(100, Math.max(0, (first.at / duration) * 100)),
      turnIdx: first.turnIdx,
      firstNoteId: first.noteIds[0],
      markers: merged,
    };
  });
}

export interface TickStack { key: string; at: number; leftPct: number; turnIdx: number; ticks: QTick[]; showLabel: boolean }

/** Ticks closer than minGapPx share one button (C1); a label shows only when its neighbours are ≥ TICK_LABEL_GAP_PX away. */
export function clusterTicks(t: QTick[], duration: number, widthPx: number, minGapPx = MIN_HIT_PX): TickStack[] {
  if (duration <= 0 || widthPx <= 0) return [];
  const sorted = [...t].sort((a, b) => a.at - b.at);
  const groups: QTick[][] = [];
  let anchorX = -Infinity;
  for (const tk of sorted) {
    const x = (tk.at / duration) * widthPx;
    if (groups.length && x - anchorX < minGapPx) groups[groups.length - 1].push(tk);
    else { groups.push([tk]); anchorX = x; }
  }
  const xs = groups.map((g) => (g[0].at / duration) * widthPx);
  return groups.map((g, k) => {
    const gapPrev = k > 0 ? xs[k] - xs[k - 1] : Infinity;
    const gapNext = k < xs.length - 1 ? xs[k + 1] - xs[k] : Infinity;
    return {
      key: g.map((x) => `${x.questionId}-${x.turnIdx}`).join("|"),
      at: g[0].at,
      leftPct: Math.min(100, Math.max(0, (g[0].at / duration) * 100)),
      turnIdx: g[0].turnIdx,
      ticks: g,
      showLabel: g.length === 1 && Math.min(gapPrev, gapNext) >= TICK_LABEL_GAP_PX,
    };
  });
}

// ---------- filters ----------

export type ReviewTab = "all" | NoteType | "summary";
export type RowShow = "shown" | "context" | "hidden";
export interface RowsModel {
  turns: Map<number, RowShow>;
  notes: Map<string, boolean>;        // note id → visible inline
  header: string[];                   // notes with no (known) turn, visible in "Across the interview"
  headerAll: string[];                // every note with no (known) turn (always mounted, for print)
}

export function visibleRows(turns: Turn[] | null, notes: NoteRef[], tab: ReviewTab): RowsModel {
  const list = turns ?? [];
  const known = new Set(list.map((t) => t.idx));
  const rows = new Map<number, RowShow>();
  const vis = new Map<string, boolean>();
  const headerAll = notes.filter((n) => n.turnIdx === null || !known.has(n.turnIdx)).map((n) => n.id);
  const headerSet = new Set(headerAll);
  for (const t of list) rows.set(t.idx, tab === "all" ? "shown" : "hidden");
  for (const n of notes) if (!headerSet.has(n.id)) vis.set(n.id, tab === "all");
  let header: string[] = [];
  if (tab === "all") header = headerAll;
  else if (tab !== "summary") {
    header = notes.filter((n) => n.type === tab && headerSet.has(n.id)).map((n) => n.id);
    const pos = new Map(list.map((t, k) => [t.idx, k]));
    for (const n of notes) {
      if (n.type !== tab || headerSet.has(n.id) || n.turnIdx === null) continue;
      vis.set(n.id, true);
      rows.set(n.turnIdx, "shown");
      const k = pos.get(n.turnIdx)!;
      if (list[k].role !== "user") continue;
      for (let j = k - 1; j >= 0; j--) {
        if (list[j].role === "assistant") {
          if (rows.get(list[j].idx) === "hidden") rows.set(list[j].idx, "context");
          break;
        }
      }
    }
  }
  return { turns: rows, notes: vis, header, headerAll };
}

/** Turn whose row auto-follow keeps in view: the last shown row whose start ≤ position + LOOKAHEAD. */
export function followTarget(rows: RowsModel, starts: Map<number, number>, position: number): number | null {
  let best: { idx: number; at: number } | null = null;
  const t = position + LOOKAHEAD_SEC;
  for (const [idx, show] of rows.turns) {
    if (show !== "shown") continue;
    const at = starts.get(idx);
    if (at === undefined || at > t) continue;
    if (!best || at > best.at || (at === best.at && idx > best.idx)) best = { idx, at };
  }
  return best ? best.idx : null;
}

/** Notes per turn, in inline order. */
export function notesByTurn(notes: NoteRef[]): Map<number, NoteRef[]> {
  const out = new Map<number, NoteRef[]>();
  for (const n of notes) {
    if (n.turnIdx === null) continue;
    const l = out.get(n.turnIdx);
    if (l) l.push(n); else out.set(n.turnIdx, [n]);
  }
  for (const l of out.values()) l.sort(noteOrder);
  return out;
}
