// Turns for uploaded real interviews (docs/plans/real-interview-lessons.md, Gate review G6, G13, G14, G16). Pure.
// Segments + speaker spans → raw turns with labels A, B, … (real_raw.json); after "Which voice is you?" → Turn[]
// (transcript.json). Also the voice-pick view model. Nothing here does IO or logs.
import type { RealSpeakersView, Turn } from "./types.ts";
import { filterPrivateTurns } from "./handoff.ts";
import type { RawSegment } from "./real-transcribe.ts";
import type { SpeakerSpan } from "./real-diarize.ts";
import { GUESS_MIN_WORDS, MANUAL_PAUSE_MS, SAMPLE_CHARS } from "./real.ts";

export type VoicesMode = "channels" | "diarized" | "manual";
export interface RawTurn { idx: number; label: string; start_ms: number; end_ms: number; text: string }
export interface RealRaw {
  mode: VoicesMode;
  turns: RawTurn[];
  from_file?: boolean;                   // phase 5: imported from a transcript file (no audio)
  names?: Record<string, string>;        // phase 5: label → the speaker name in the file; local display only, never sent
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const wordCount = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);

/** "A".."Z", then "S27"… (more than 26 voices does not happen in practice). */
export function labelFor(n: number): string {
  return n < 26 ? String.fromCharCode(65 + n) : `S${n + 1}`;
}

// ---------- assignment ----------
function overlap(a0: number, a1: number, b0: number, b1: number): number {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

/** G14: each segment goes to the speaker with the most overlap, else the nearest span. -1 when there are no spans. */
export function assignSpeakers(segs: RawSegment[], spans: SpeakerSpan[]): number[] {
  return segs.map((s) => {
    if (!spans.length) return -1;
    const byOverlap = new Map<number, number>();
    for (const sp of spans) {
      const o = overlap(s.start_ms, s.end_ms, sp.start_ms, sp.end_ms);
      if (o > 0) byOverlap.set(sp.speaker, (byOverlap.get(sp.speaker) ?? 0) + o);
    }
    if (byOverlap.size) {
      let best = -1;
      let bestO = -1;
      for (const [spk, o] of byOverlap) if (o > bestO || (o === bestO && spk < best)) { best = spk; bestO = o; }
      return best;
    }
    let near = spans[0].speaker;
    let dist = Infinity;
    for (const sp of spans) {
      const d = sp.end_ms <= s.start_ms ? s.start_ms - sp.end_ms : sp.start_ms - s.end_ms;
      if (d < dist) { dist = d; near = sp.speaker; }
    }
    return near;
  });
}

/** G14: consecutive segments of one speaker become one raw turn; labels A, B, … by first speech. */
export function mergeTurns(segs: RawSegment[], speakers: number[]): RawTurn[] {
  const order = segs.map((s, i) => ({ s, spk: speakers[i] })).sort((a, b) => a.s.start_ms - b.s.start_ms);
  const labels = new Map<number, string>();
  const out: RawTurn[] = [];
  let lastSpk: number | null = null;
  for (const { s, spk } of order) {
    const text = squash(s.text);
    if (!text) continue;
    if (!labels.has(spk)) labels.set(spk, labelFor(labels.size));
    const prev = out[out.length - 1];
    if (prev && lastSpk === spk) {
      prev.text = `${prev.text} ${text}`;
      prev.end_ms = Math.max(prev.end_ms, s.end_ms);
    } else {
      out.push({ idx: out.length, label: labels.get(spk)!, start_ms: s.start_ms, end_ms: Math.max(s.start_ms, s.end_ms), text });
      lastSpk = spk;
    }
  }
  return out;
}

/** G13 manual mode: blocks split at pauses of 1.0 s or more, labelled A, B alternately. */
export function manualTurns(segs: RawSegment[]): RawTurn[] {
  const sorted = [...segs].filter((s) => squash(s.text)).sort((a, b) => a.start_ms - b.start_ms);
  const speakers: number[] = [];
  let cur = 0;
  sorted.forEach((s, i) => {
    if (i > 0 && s.start_ms - sorted[i - 1].end_ms >= MANUAL_PAUSE_MS) cur = 1 - cur;
    speakers.push(cur);
  });
  // Labels follow first speech, so the first block is always A.
  return mergeTurns(sorted, speakers);
}

/** G13 channels mode: segments of channel k belong to speaker k. */
export function channelTurns(perChannel: RawSegment[][]): RawTurn[] {
  const segs: RawSegment[] = [];
  const spk: number[] = [];
  perChannel.forEach((list, k) => { for (const s of list) { segs.push(s); spk.push(k); } });
  return mergeTurns(segs, spk);
}

/** Distinct speakers in a span list. */
export function speakerCount(spans: SpeakerSpan[]): number {
  return new Set(spans.map((s) => s.speaker)).size;
}

// ---------- hidden names (G6) ----------
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Case-insensitive, on word boundaries, possessive included; each name becomes "the interviewer". */
export function hideNames(text: string, names: string[]): string {
  let out = text;
  const list = names.map((n) => n.trim()).filter((n) => n.length >= 2).sort((a, b) => b.length - a.length);
  for (const n of list) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(n)}(['’]s)?(?![\\p{L}\\p{N}_])`, "giu");
    out = out.replace(re, (_m, poss: string | undefined) => (poss ? `the interviewer${poss}` : "the interviewer"));
  }
  return out;
}

export function hideNamesInRaw(raw: RealRaw, names: string[]): RealRaw {
  if (!names.length) return raw;
  return { ...raw, turns: raw.turns.map((t) => ({ ...t, text: hideNames(t.text, names) })) };
}

/** Labels in order of first speech. */
export function rawLabels(raw: RealRaw): string[] {
  const seen: string[] = [];
  for (const t of raw.turns) if (!seen.includes(t.label)) seen.push(t.label);
  return seen;
}

// ---------- after the pick (G14) ----------
/** role from the pick, flips invert single raw turns, adjacent same-role turns merge, re-indexed from 0. */
export function buildTranscript(raw: RealRaw, me: string, flips: number[], t0: string): Turn[] {
  const base = Date.parse(t0);
  const flip = new Set(flips);
  const out: Array<{ role: Turn["role"]; start: number; end: number; text: string }> = [];
  for (const t of [...raw.turns].sort((a, b) => a.start_ms - b.start_ms || a.idx - b.idx)) {
    let role: Turn["role"] = t.label === me ? "user" : "assistant";
    if (flip.has(t.idx)) role = role === "user" ? "assistant" : "user";
    const prev = out[out.length - 1];
    if (prev && prev.role === role) {
      prev.text = `${prev.text} ${t.text}`;
      prev.end = Math.max(prev.end, t.end_ms);
    } else {
      out.push({ role, start: t.start_ms, end: t.end_ms, text: t.text });
    }
  }
  return out.map((t, i) => ({
    idx: i,
    role: t.role,
    text: t.text,
    started_at: new Date(base + t.start).toISOString(),
    duration_ms: Math.max(0, t.end - t.start),
    source: "upload" as const,
  }));
}

/** G12 clock: noon UTC of the interview day keeps the local calendar day right. */
export function realT0(realDate: string): string {
  return `${realDate}T12:00:00.000Z`;
}

// ---------- "Which voice is you?" (G16) ----------
function asTurns(raw: RealRaw): Turn[] {
  return raw.turns.map((t) => ({ idx: t.idx, role: "assistant", text: t.text, started_at: "", duration_ms: t.end_ms - t.start_ms, source: "upload" }));
}

/** The speaker with the most words in turns of 25+ words that do not end in "?"; null when none. */
export function guessMe(raw: RealRaw): string | null {
  const words = new Map<string, number>();
  for (const t of raw.turns) {
    const n = wordCount(t.text);
    if (n < GUESS_MIN_WORDS || /\?\s*$/.test(t.text)) continue;
    words.set(t.label, (words.get(t.label) ?? 0) + n);
  }
  let best: string | null = null;
  let bestN = 0;
  for (const l of rawLabels(raw)) {
    const n = words.get(l) ?? 0;
    if (n > bestN) { best = l; bestN = n; }
  }
  return best;
}

export function speakersView(raw: RealRaw): RealSpeakersView {
  const omitted = new Set(filterPrivateTurns(asTurns(raw)).omitted);
  const speakers = rawLabels(raw).map((label) => {
    const mine = raw.turns.filter((t) => t.label === label);
    const samples = mine
      .filter((t) => !omitted.has(t.idx))
      .sort((a, b) => wordCount(b.text) - wordCount(a.text) || a.idx - b.idx)
      .slice(0, 3)
      .sort((a, b) => a.idx - b.idx)
      .map((t) => ({ turn_idx: t.idx, start_ms: t.start_ms, end_ms: t.end_ms, text: cut(t.text) }));
    return {
      label,
      name: raw.names?.[label] ?? null,
      turns: mine.length,
      words: mine.reduce((n, t) => n + wordCount(t.text), 0),
      seconds: Math.round(mine.reduce((n, t) => n + Math.max(0, t.end_ms - t.start_ms), 0) / 1000),
      samples,
    };
  });
  return {
    mode: raw.mode,
    from_file: raw.from_file === true,
    guess: guessMe(raw),
    speakers,
    turns: raw.turns.map((t) => ({ idx: t.idx, label: t.label, start_ms: t.start_ms, end_ms: t.end_ms, text: t.text })),
  };
}

function cut(s: string): string {
  if (s.length <= SAMPLE_CHARS) return s;
  const head = s.slice(0, SAMPLE_CHARS - 1);
  const sp = head.lastIndexOf(" ");
  return `${(sp > SAMPLE_CHARS * 0.6 ? head.slice(0, sp) : head).trimEnd()}…`;
}

/** Validates a parsed real_raw.json. */
export function isRealRaw(v: unknown): v is RealRaw {
  if (!v || typeof v !== "object") return false;
  const r = v as Partial<RealRaw>;
  if (r.names !== undefined && (!r.names || typeof r.names !== "object" || Object.values(r.names).some((n) => typeof n !== "string"))) return false;
  return (r.mode === "channels" || r.mode === "diarized" || r.mode === "manual") && Array.isArray(r.turns)
    && r.turns.every((t) => t && typeof t.idx === "number" && typeof t.label === "string" && typeof t.start_ms === "number"
      && typeof t.end_ms === "number" && typeof t.text === "string");
}
