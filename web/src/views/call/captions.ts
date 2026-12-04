// Caption clock: interviewer text revealed in step with what the candidate can hear
// (docs/plans/call-sync.md §2.3 as amended by the Gate review G3–G6, G9; Path A per Step 0).
// Pure: no DOM, no React, no audio graph, never imports client.ts (G3). Node-testable.
//
// Model. The clock mirrors web/public/player-worklet.js on the AudioContext render clock (seconds):
// a FIFO queue whose tail is `cursor`. Audio pushed at render time t while not held plays over
// [max(cursor, t), +dur). While held it queues unscheduled and is scheduled on release from
// max(cursor, t). flush drops everything not yet rendered (cut at the render time, G5) and sets
// the hold. Text pieces are markers in that queue: a piece's words are heard from the marker's
// time onwards; a span runs to the next piece's marker (or a cps estimate while that is unknown).
// reveal(audible) is a pure function of the model and the audible time, so a suspended context
// or a throttled tab needs no special case: the model and the worklet both stop with the context
// clock, and nothing is revealed while it is stopped (G5, tested).
//
// Path A (callbackSource.ts) feeds text markers without sample counts plus synthetic audio for
// Phonic's continuous real-time stream; Path B would feed real chunk sample counts. Same clock.

export const SR = 44100;
/** chars/s at audio_speed 1.2 (Step 0: 16.4). Used only while a span's end is unknown. */
export const DEFAULT_CPS = 16;
export const CPS_MIN = 8;
export const CPS_MAX = 30;
export const CPS_EMA = 0.3;
/** A span must last this long (s) before it teaches the cps estimate. */
export const CPS_LEARN_MIN_S = 0.3;
/** Step 0 (G1): median queue depth ahead of a text piece, rounded to 50 ms. Subtracted from the audible time. */
export const CAPTION_EXTRA_LAG_MS = 150;   // was 50 (G1 per-turn lead); replay of run 1 showed up to 110 ms early at 50, 10 ms at 150
/** Text pieces without their own audio length are never placed closer than this pace (bursts, jitter). */
export const PACE_CPS = CPS_MAX;

export type SyncEvent =
  | { t: "turn"; turnAt: string }
  | { t: "text"; turnAt: string; delta: string; at: number; samples?: number }  // samples: Path B only
  | { t: "audio"; turnAt: string | null; at: number; samples: number }           // Path B, or Path A's synthetic stream
  | { t: "gen_done"; turnAt: string | null }
  | { t: "final"; turnAt: string; text: string }
  | { t: "flush"; hold: boolean; at: number }
  | { t: "release"; at: number }
  | { t: "drained" } | { t: "reset" };

export type TextTiming = "synced" | "after";

/** One clock turn ("part") as the panel should show it. `interrupted`: Phonic's interrupted_response
 *  replaced the text, and `text` holds only the words that were heard. */
export interface RevealEntry { readonly text: string; readonly done: boolean; readonly interrupted: boolean }
/** Keyed by the turn's started_at (Path A sub-parts: `${started_at}#n`, which sorts inside the row's range). */
export type Reveal = ReadonlyMap<string, RevealEntry>;
export const EMPTY_REVEAL: Reveal = new Map();

/** Exact sample count of a base64 Int16 LE chunk, as pcm16FromBase64(b64).byteLength / 2, without decoding. */
export function samplesFromB64(b64: string): number {
  let s = b64;
  if (/\s/.test(s)) s = s.replace(/\s/g, "");
  let n = s.length;
  while (n > 0 && s.charCodeAt(n - 1) === 61 /* = */) n--;
  if (n % 4 === 1) return 0; // invalid; the engine drops it
  const bytes = Math.floor((n * 3) / 4);
  return bytes >> 1;
}

/** G5 audible-time rule, pure. ts: getOutputTimestamp().contextTime (or undefined). */
export function pickAudible(p: {
  currentTime: number; outputTs: number | undefined; outputLatency: number; baseLatency: number; prev: number; closed: boolean;
}): number {
  if (p.closed) return p.prev;
  const cur = p.currentTime;
  let t = Math.max(0, cur - (p.outputLatency || 0) - (p.baseLatency || 0));
  const ts = p.outputTs;
  if (typeof ts === "number" && Number.isFinite(ts) && ts > 0 && ts <= cur && ts >= cur - 1) t = ts;
  t = Math.min(t, cur);
  return Math.max(p.prev, t);
}

// ---------- text helpers ----------
const isWs = (c: string) => c === " " || c === "\n" || c === "\t" || c === "\r";

/** Every word whose first character is at or before char index `pos`, trimmed. */
export function wordSnap(text: string, pos: number): string {
  if (pos < 0) return "";
  const i = Math.floor(pos);
  if (i >= text.length) return text.trimEnd();
  if (isWs(text[i])) return text.slice(0, i).trimEnd();
  let j = i;
  while (j < text.length && !isWs(text[j])) j++;
  return text.slice(0, j).trimEnd();
}

export function countWords(s: string): number {
  return s.trim().split(/\s+/).filter(Boolean).length;
}

/** The first k words of s, with s's own spacing (always a whole-word prefix, G9). */
export function firstWords(s: string, k: number): string {
  if (k <= 0) return "";
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  let n = 0;
  let end = 0;
  while ((m = re.exec(s)) !== null) {
    end = m.index + m[0].length;
    if (++n >= k) break;
  }
  return s.slice(0, end).trim();
}

function firstNonWs(text: string, from: number, to: number): number {
  let i = from;
  while (i < to && isWs(text[i])) i++;
  return i;
}

// ---------- clock ----------
interface Seg { t0: number | null; dur: number; cut: number | null; dropped: boolean }
interface Span { from: number; to: number; seg: Seg; learned: boolean }
interface Part {
  key: string;
  text: string;
  spans: Span[];
  genDone: boolean;
  final: string | null;
  drained: boolean;
  /** Latest render time at which a flush cut this part's audio. */
  lastCut: number | null;
  /** Path B: end of the last audio attributed to this part. */
  lastAudioEnd: number | null;
  shown: number;
  done: boolean;
  entry: RevealEntry;
}
interface HeldMark { seg: Seg; offset: number }

export class CaptionClock {
  private parts = new Map<string, Part>();
  private cursor = 0;
  private held = false;
  private heldDur = 0;
  private heldMarks: HeldMark[] = [];
  private lastAudible = 0;
  private cpsEst = DEFAULT_CPS;
  private out: Reveal = EMPTY_REVEAL;
  private speakingNow = false;
  /** Called once per part when it becomes done (dev logging). */
  onPartDone: ((info: { words: number; cps: number; interrupted: boolean }) => void) | null = null;

  get cps(): number { return this.cpsEst; }

  ingest(e: SyncEvent): void {
    switch (e.t) {
      case "turn":
        this.part(e.turnAt);
        break;
      case "text":
        this.onText(e.turnAt, e.delta, e.at, e.samples);
        break;
      case "audio":
        this.onAudio(e.turnAt, e.at, e.samples);
        break;
      case "gen_done":
        for (const p of this.parts.values()) if (e.turnAt === null || p.key === e.turnAt) p.genDone = true;
        break;
      case "final": {
        const p = this.part(e.turnAt);
        p.final = e.text;
        p.genDone = true;
        break;
      }
      case "flush":
        this.onFlush(e.hold, e.at);
        break;
      case "release":
        this.onRelease(e.at);
        break;
      case "drained":
        // The player queue is empty: everything scheduled has been rendered (heard within the output latency).
        for (const p of this.parts.values()) if (!p.done) { p.drained = true; p.genDone = true; }
        this.heldMarks = [];
        this.heldDur = 0;
        this.held = false;
        this.cursor = 0; // any value <= now: the next audio plays at its arrival
        break;
      case "reset":
        this.parts.clear();
        this.cursor = 0;
        this.held = false;
        this.heldDur = 0;
        this.heldMarks = [];
        this.lastAudible = 0;
        this.out = EMPTY_REVEAL;
        this.speakingNow = false;
        break;
    }
  }

  /** Something is left to reveal or resolve (drives the rAF loop). */
  active(): boolean {
    for (const p of this.parts.values()) if (!p.done) return true;
    return false;
  }

  /** Interviewer audio with text was audible at the last reveal() (not the raw assistantSpeaking flag). */
  speaking(): boolean { return this.speakingNow; }

  /** Display state at audible render time `audible` (seconds; the caller subtracts CAPTION_EXTRA_LAG_MS).
   *  Returns the previous Map object when nothing visible changed. */
  reveal(audibleIn: number): Reveal {
    const A = Math.max(this.lastAudible, audibleIn);
    this.lastAudible = A;
    let changed = this.out.size !== this.parts.size;
    let speaking = false;
    for (const p of this.parts.values()) {
      if (!p.done) {
        const r = this.evalPart(p, A);
        if (r.speaking) speaking = true;
        if (r.entry.text !== p.entry.text || r.entry.done !== p.entry.done || r.entry.interrupted !== p.entry.interrupted) {
          p.entry = r.entry;
          changed = true;
        }
        if (r.entry.done) {
          p.done = true;
          this.onPartDone?.({ words: countWords(p.entry.text), cps: Math.round(this.cpsEst * 10) / 10, interrupted: p.final !== null });
        }
      } else if (this.out.get(p.key) !== p.entry) {
        changed = true;
      }
    }
    this.speakingNow = speaking;
    if (!changed) return this.out;
    const m = new Map<string, RevealEntry>();
    for (const p of this.parts.values()) m.set(p.key, p.entry);
    this.out = m;
    return m;
  }

  // ---------- internals ----------
  private part(key: string): Part {
    let p = this.parts.get(key);
    if (!p) {
      p = {
        key, text: "", spans: [], genDone: false, final: null, drained: false, lastCut: null, lastAudioEnd: null,
        shown: -1, done: false, entry: { text: "", done: false, interrupted: false },
      };
      this.parts.set(key, p);
    }
    return p;
  }

  private onText(key: string, delta: string, at: number, samples: number | undefined): void {
    if (!delta) return;
    const p = this.part(key);
    if (p.done || p.genDone || p.drained) {
      // Defensive (the sources start a new part instead): text after the end reopens the part.
      p.done = false;
      p.genDone = false;
      p.drained = false;
    }
    const dur = samples !== undefined ? samples / SR : 0;
    const seg: Seg = { t0: null, dur, cut: null, dropped: false };
    const prevSpan = p.spans[p.spans.length - 1];
    if (this.held) {
      this.heldMarks.push({ seg, offset: this.heldDur });
      this.heldDur += dur;
    } else {
      seg.t0 = this.place(Math.max(this.cursor, at), prevSpan, dur === 0);
      if (dur > 0) this.cursor = seg.t0 + dur;
    }
    p.spans.push({ from: p.text.length, to: p.text.length + delta.length, seg, learned: false });
    p.text += delta;
    if (prevSpan) this.learn(prevSpan, seg);
  }

  /** Pace floor for markers without their own audio length (never earlier than the previous piece at PACE_CPS). */
  private place(t: number, prev: Span | undefined, marker: boolean): number {
    if (!marker || !prev || prev.seg.t0 === null || prev.seg.dropped) return t;
    return Math.max(t, prev.seg.t0 + (prev.to - prev.from) / PACE_CPS);
  }

  private learn(span: Span, next: Seg): void {
    if (span.learned || span.seg.t0 === null || next.t0 === null || span.seg.dropped || next.dropped) return;
    const d = next.t0 - span.seg.t0;
    if (d < CPS_LEARN_MIN_S) return;
    span.learned = true;
    const c = Math.min(CPS_MAX, Math.max(CPS_MIN, (span.to - span.from) / d));
    this.cpsEst = Math.min(CPS_MAX, Math.max(CPS_MIN, this.cpsEst + CPS_EMA * (c - this.cpsEst)));
  }

  private onAudio(key: string | null, at: number, samples: number): void {
    const dur = samples / SR;
    if (!(dur > 0)) return;
    if (this.held) {
      this.heldDur += dur;
      return;
    }
    const t0 = Math.max(this.cursor, at);
    this.cursor = t0 + dur;
    if (key !== null) {
      const p = this.parts.get(key);
      if (p) p.lastAudioEnd = this.cursor;
    }
  }

  private onFlush(hold: boolean, at: number): void {
    for (const m of this.heldMarks) m.seg.dropped = true;
    this.heldMarks = [];
    this.heldDur = 0;
    // Not yet rendered: dropped. Started: cut at the render time (G5: heard until audible reaches the cut).
    for (const p of this.parts.values()) {
      if (p.done) continue;
      let cut = false;
      for (const sp of p.spans) {
        const s = sp.seg;
        if (s.t0 === null || s.dropped || s.cut !== null) continue;
        if (s.t0 >= at) s.dropped = true;
        else { s.cut = at; cut = true; }
      }
      if (cut || (p.lastCut === null && p.spans.length)) p.lastCut = at;
      if (p.lastAudioEnd !== null && p.lastAudioEnd > at) p.lastAudioEnd = at;
    }
    this.cursor = at;
    this.held = hold;
  }

  private onRelease(at: number): void {
    if (!this.held) return;
    this.held = false;
    const base = Math.max(this.cursor, at);
    const prevBySeg = new Map<Seg, Span | undefined>();
    const open = [...this.parts.values()].filter((p) => !p.done);
    for (const p of open) {
      for (let i = 0; i < p.spans.length; i++) prevBySeg.set(p.spans[i].seg, p.spans[i - 1]);
    }
    for (const m of this.heldMarks) {
      m.seg.t0 = this.place(base + m.offset, prevBySeg.get(m.seg), m.seg.dur === 0);
    }
    this.cursor = base + this.heldDur;
    this.heldMarks = [];
    this.heldDur = 0;
    for (const p of open) {
      for (let i = 1; i < p.spans.length; i++) this.learn(p.spans[i - 1], p.spans[i].seg);
    }
  }

  private spanEnd(p: Part, i: number): number {
    const sp = p.spans[i];
    const t0 = sp.seg.t0 as number;
    for (let j = i + 1; j < p.spans.length; j++) {
      const n = p.spans[j].seg;
      if (n.dropped) continue;
      if (n.t0 !== null) return Math.max(n.t0, t0 + 1e-3);
      break; // held: unknown
    }
    const est = t0 + Math.max(sp.seg.dur, (sp.to - sp.from) / this.cpsEst);
    const last = i === p.spans.length - 1;
    if (last && p.lastAudioEnd !== null && p.genDone) return Math.max(t0 + sp.seg.dur, p.lastAudioEnd, t0 + 1e-3);
    return est;
  }

  private evalPart(p: Part, A: number): { entry: RevealEntry; speaking: boolean } {
    let pos = -1;
    let pending = false; // a span is held or not yet heard
    let lastEnd = -Infinity;
    let speaking = false;
    for (let i = 0; i < p.spans.length; i++) {
      const sp = p.spans[i];
      const s = sp.seg;
      if (s.dropped) continue;
      if (s.t0 === null) { pending = true; continue; }
      const endRaw = this.spanEnd(p, i);
      const end = s.cut !== null ? Math.min(endRaw, s.cut) : endRaw;
      if (end > lastEnd) lastEnd = end;
      if (A < s.t0) { pending = true; continue; }
      const tEval = s.cut !== null ? Math.min(A, s.cut) : A;
      const span = endRaw - s.t0;
      const f = span > 0 ? Math.min(1, Math.max(0, (tEval - s.t0) / span)) : 1;
      const fw = firstNonWs(p.text, sp.from, sp.to);
      // Word snap: a word shows from its first character; never reach into the next span's text.
      const at = Math.min(sp.to - 1e-6, Math.max(fw < sp.to ? fw : sp.from, sp.from + (sp.to - sp.from) * f));
      if (at > pos) pos = at;
      if (A < end) speaking = true;
    }
    const allHeard = !pending && A >= lastEnd;
    let shownText: string;
    let done: boolean;
    // Precedence (G5): final (interrupted) beats done; done beats the flush cap.
    if (p.final !== null) {
      done = p.drained || p.lastCut === null || A >= p.lastCut;
      if (done) speaking = false;
    } else if (p.drained) {
      done = true;
      pos = p.text.length;
    } else {
      done = p.genDone && allHeard;
      if (done) pos = p.text.length;
    }
    if (pos > p.shown) p.shown = pos;
    shownText = p.shown >= p.text.length ? p.text.trim() : wordSnap(p.text, p.shown).trim();
    if (p.final !== null) {
      const k = countWords(shownText);
      shownText = firstWords(p.final, k);
      return { entry: { text: shownText, done, interrupted: true }, speaking };
    }
    return { entry: { text: shownText, done, interrupted: false }, speaking: speaking && !done };
  }
}

// ---------- applyReveal (G6) ----------
interface TurnLike { idx: number; role: "assistant" | "user"; text: string; started_at: string }

export interface RevealResult<T> {
  /** The same array that came in when nothing is held back (G6). */
  turns: T[];
  /** idx of a dropped trailing assistant row: the thinking placeholder reuses it as its key. */
  hiddenIdx: number | null;
}

/**
 * Rows as the panel should show them. A row's parts are the clock entries with key in
 * [row.started_at, nextAssistantRow.started_at). Rows with no parts pass through. `ended`
 * (phase "ended") fails open: the input comes back unchanged (G5).
 */
export function applyReveal<T extends TurnLike>(turns: T[], reveal: Reveal, mode: TextTiming, ended = false): RevealResult<T> {
  if (ended || reveal.size === 0 || turns.length === 0) return { turns, hiddenIdx: null };
  const keys = [...reveal.keys()].sort();
  const asst: number[] = [];
  for (let i = 0; i < turns.length; i++) if (turns[i].role === "assistant") asst.push(i);
  let out: T[] | null = null;
  let hiddenIdx: number | null = null;
  const drop = new Set<number>();
  for (let a = 0; a < asst.length; a++) {
    const i = asst[a];
    const row = turns[i];
    const lo = row.started_at;
    const hi = a + 1 < asst.length ? turns[asst[a + 1]].started_at : null;
    const parts: RevealEntry[] = [];
    for (const k of keys) {
      if (k < lo) continue;
      if (hi !== null && k >= hi) break;
      parts.push(reveal.get(k)!);
    }
    if (parts.length === 0) continue;
    const texts: string[] = [];
    let interrupted = false;
    for (const p of parts) {
      if (p.interrupted) interrupted = true;
      const t = (mode === "after" && !p.done ? "" : p.text).trim();
      if (t) texts.push(t);
    }
    const text = texts.join(" ");
    if (text === row.text) continue;
    if (!text) {
      const trailing = i === turns.length - 1;
      const nothingHeard = interrupted && parts.every((p) => p.done);
      if (trailing || nothingHeard) {
        drop.add(i);
        if (trailing) hiddenIdx = row.idx;
      }
      continue; // otherwise fail open: row.text
    }
    if (!out) out = turns.slice();
    out[i] = { ...row, text };
  }
  if (!out && drop.size === 0) return { turns, hiddenIdx: null };
  const base = out ?? turns;
  return { turns: drop.size ? base.filter((_, i) => !drop.has(i)) : base.slice(), hiddenIdx };
}
