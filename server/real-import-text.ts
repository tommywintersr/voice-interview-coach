// Transcript import for real interviews (docs/plans/real-interview-lessons.md, phase 5, Gate review G28). Pure.
// A Zoom/Teams/Otter transcript (.vtt, .srt or "Name: text" .txt) becomes the same real_raw.json an audio import writes,
// so "Which voice is you?", the question pass and the notes run unchanged. Nothing here does IO or logs.
// Speaker names from the file are kept only as local display hints (RealRaw.names); turns carry labels A, B, ….
import type { RawSegment } from "./real-transcribe.ts";
import { labelFor, manualTurns, mergeTurns, type RealRaw } from "./real-turns.ts";

export type TextFormat = "vtt" | "srt" | "txt";
export const TRANSCRIPT_MAX_BYTES = 2 * 1024 * 1024;     // G28 cap
export const TRANSCRIPT_MIN_WORDS = 40;                   // fewer words than this is not an interview
export const TRANSCRIPT_MAX_SPEAKERS = 12;                // more distinct "Name:" prefixes means the parse went wrong
const EST_WPM = 150;                                      // untimed text: start times estimated from word counts
const NAME_MAX = 40;

export const TRANSCRIPT_MSG = {
  empty: "The transcript file is empty.",
  tooLarge: "The transcript is larger than 2 MB.",
  unreadable: "This file could not be read as a transcript. Use a .vtt, .srt or .txt file with speaker names.",
  noSpeakers: "The transcript has no speaker names or timings, so you and the interviewer can't be told apart. Use a file with speaker names (Name: text).",
  oneSpeaker: "The transcript has only one speaker. It needs you and the interviewer.",
  tooShort: "The transcript is too short to be an interview.",
} as const;

export class TranscriptError extends Error {
  constructor(public reason: keyof typeof TRANSCRIPT_MSG) {
    super(TRANSCRIPT_MSG[reason]);
    this.name = "TranscriptError";
  }
}

interface Seg { start_ms: number | null; end_ms: number | null; speaker: string | null; text: string }

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const wordCount = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);

/** Decodes UTF-8 (BOM dropped) or UTF-16 LE/BE with a BOM. Throws unreadable on binary content. */
export function decodeTranscript(buf: Buffer): string {
  let text: string;
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) text = buf.subarray(2).toString("utf16le");
  else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const sw = Buffer.from(buf.subarray(2));
    sw.swap16();
    text = sw.toString("utf16le");
  } else text = buf.toString("utf8").replace(/^﻿/, "");
  // Binary files (an audio file picked by mistake) carry NULs or many replacement characters.
  const bad = (text.match(/[\u0000�]/g) ?? []).length;
  if (bad > Math.max(4, text.length * 0.01)) throw new TranscriptError("unreadable");
  return text.replace(/\r\n?/g, "\n");
}

/** "WEBVTT" header → vtt; "a --> b" timing lines → srt; else txt. */
export function detectFormat(text: string): TextFormat {
  if (/^WEBVTT\b/.test(text.trimStart())) return "vtt";
  if (/^\s*\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}\s*-->\s*\d/m.test(text)) return "srt";
  return "txt";
}

/** "1:02:03.456", "02:03,456", "2:03" or "1:02:03" → ms; null when it is not a time. */
export function parseClock(s: string): number | null {
  const m = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/.exec(s.trim());
  if (!m) return null;
  const [, h, mi, se, frac] = m;
  if (Number(se) >= 60 || (h !== undefined && Number(mi) >= 60)) return null;
  const ms = frac ? Number(frac.padEnd(3, "0")) : 0;
  return ((Number(h ?? 0) * 60 + Number(mi)) * 60 + Number(se)) * 1000 + ms;
}

const cleanName = (s: string) => squash(s.replace(/[[\]()]/g, " "));
const looksLikeName = (s: string) => {
  const n = cleanName(s);
  return n.length >= 1 && n.length <= NAME_MAX && !/[.?!]$/.test(n) && wordCount(n) <= 5 && !/^(https?|note|notes)$/i.test(n) && !/\d{3,}/.test(n);
};

/** "Name: text" split, or null. */
function splitPrefix(line: string): { name: string; text: string } | null {
  const m = /^([^:]{1,60}?):\s+(\S.*)$/.exec(line);
  if (!m || !looksLikeName(m[1])) return null;
  return { name: cleanName(m[1]), text: m[2] };
}

// ---------- vtt / srt ----------
function parseCues(text: string): Seg[] {
  const out: Seg[] = [];
  for (const block of text.split(/\n\s*\n/)) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    const ti = lines.findIndex((l) => l.includes("-->"));
    if (ti < 0) continue;
    const [a, b] = lines[ti].split("-->");
    const start = parseClock(a);
    const end = parseClock((b ?? "").trim().split(/\s+/)[0] ?? "");
    if (start === null) continue;
    let speaker: string | null = null;
    const body = lines.slice(ti + 1).join(" ");
    const voice = /<v(?:\.[^\s>]*)?\s+([^>]+)>/i.exec(body);
    if (voice && looksLikeName(voice[1])) speaker = cleanName(voice[1]);
    const plain = squash(body.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " "));
    if (!plain) continue;
    out.push({ start_ms: start, end_ms: end !== null && end >= start ? end : null, speaker, text: plain });
  }
  return out;
}

// ---------- txt ----------
const OTTER_HEAD = /^(.{1,60}?)\s+(\d{1,2}:\d{2}(?::\d{2})?)\s*$/;          // "Jane Smith  0:03"
const LEAD_TIME = /^\[?(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)\]?\s*[-–]?\s*/;  // "[00:01:02] Jane: …" / "00:01 Jane: …"

function parseText(text: string): Seg[] {
  const out: Seg[] = [];
  let cur: Seg | null = null;
  const push = () => { if (cur && squash(cur.text)) out.push({ ...cur, text: squash(cur.text) }); cur = null; };
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) { push(); continue; }
    const otter = OTTER_HEAD.exec(line);
    if (otter && looksLikeName(otter[1]) && parseClock(otter[2]) !== null) {
      push();
      cur = { start_ms: parseClock(otter[2]), end_ms: null, speaker: cleanName(otter[1]), text: "" };
      continue;
    }
    let rest = line;
    let at: number | null = null;
    const lt = LEAD_TIME.exec(rest);
    if (lt && parseClock(lt[1]) !== null) { at = parseClock(lt[1]); rest = rest.slice(lt[0].length); }
    const pre = splitPrefix(rest);
    if (pre) {
      push();
      cur = { start_ms: at, end_ms: null, speaker: pre.name, text: pre.text };
      continue;
    }
    if (cur) cur.text += ` ${rest}`;
    else cur = { start_ms: at, end_ms: null, speaker: null, text: rest };
  }
  push();
  return out;
}

/** A "Name:" prefix inside a cue (Zoom .vtt) becomes the speaker when the same name opens two or more cues. */
function promotePrefixes(segs: Seg[]): Seg[] {
  if (segs.some((s) => s.speaker)) return segs;
  const counts = new Map<string, number>();
  const split = segs.map((s) => splitPrefix(s.text));
  for (const p of split) if (p) counts.set(p.name, (counts.get(p.name) ?? 0) + 1);
  return segs.map((s, i) => {
    const p = split[i];
    return p && (counts.get(p.name) ?? 0) >= 2 ? { ...s, speaker: p.name, text: p.text } : s;
  });
}

/** Missing times: carried forward from the last known time plus words at 150 wpm. */
function fillTimes(segs: Seg[]): { segs: RawSegment[]; timed: boolean } {
  const timed = segs.filter((s) => s.start_ms !== null).length >= Math.max(2, Math.ceil(segs.length * 0.5));
  let clock = 0;
  const out: RawSegment[] = segs.map((s, i) => {
    const est = Math.round((wordCount(s.text) / EST_WPM) * 60_000);
    const start = timed && s.start_ms !== null ? Math.max(clock, s.start_ms) : clock;
    // A cue's own end, else the next cue's start, else an estimate. Untimed text gets zero-length turns (estimated).
    const nextStart = timed ? segs.slice(i + 1).find((n) => n.start_ms !== null)?.start_ms ?? null : null;
    let end: number;
    if (!timed) end = start;
    else if (s.end_ms !== null && s.end_ms >= start) end = s.end_ms;
    else if (nextStart !== null && nextStart > start) end = Math.min(nextStart, start + est * 2 + 2000);
    else end = start + est;
    clock = timed ? end : start + est;
    return { start_ms: start, end_ms: end, text: s.text, words: [] };
  });
  return { segs: out, timed };
}

export interface ParsedTranscript { format: TextFormat; timed: boolean; raw: RealRaw }

/**
 * Text → real_raw.json content. Speakers from the file get labels A, B, … in order of first speech and are kept as
 * `names` (local display only). Without names, a timed file falls back to the audio path's manual mode (pauses of
 * 1 s alternate the speaker); an untimed file without names is refused.
 */
export function parseTranscript(text: string): ParsedTranscript {
  if (!text.trim()) throw new TranscriptError("empty");
  const format = detectFormat(text);
  let segs = format === "txt" ? parseText(text) : parseCues(text);
  if (!segs.length) throw new TranscriptError("unreadable");
  segs = promotePrefixes(segs);
  const words = segs.reduce((n, s) => n + wordCount(s.text), 0);
  if (words < TRANSCRIPT_MIN_WORDS) throw new TranscriptError("tooShort");

  const named = segs.filter((s) => s.speaker).length;
  const { segs: rawSegs, timed } = fillTimes(segs);
  if (named === 0) {
    if (!timed) throw new TranscriptError("noSpeakers");
    const turns = manualTurns(rawSegs);
    if (new Set(turns.map((t) => t.label)).size < 2) throw new TranscriptError("oneSpeaker");
    return { format, timed, raw: { mode: "manual", turns, from_file: true } };
  }

  // Unnamed lines (a continuation before the first name) join the nearest earlier speaker, else the first one.
  let last = segs.find((s) => s.speaker)!.speaker!;
  const byName = new Map<string, { id: number; name: string }>();
  const spk = segs.map((s) => {
    const name = s.speaker ?? last;
    last = name;
    const k = name.toLowerCase();
    if (!byName.has(k)) byName.set(k, { id: byName.size, name });
    return byName.get(k)!.id;
  });
  if (byName.size < 2) throw new TranscriptError("oneSpeaker");
  if (byName.size > TRANSCRIPT_MAX_SPEAKERS) throw new TranscriptError("unreadable");
  const turns = mergeTurns(rawSegs, spk);
  // mergeTurns labels speakers A, B, … by first speech (starts are monotonic here, so that is file order).
  const nameOf = new Map([...byName.values()].map((v) => [v.id, v.name]));
  const order: number[] = [];
  for (const id of spk) if (!order.includes(id)) order.push(id);
  const names: Record<string, string> = {};
  order.forEach((id, n) => { names[labelFor(n)] = (nameOf.get(id) ?? "").slice(0, NAME_MAX); });
  return { format, timed, raw: { mode: "manual", turns, from_file: true, names } };
}
