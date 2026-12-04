// Pure logic for the "Add a real interview" form (real-interview-lessons.md G6, G11, G18). No React, no DOM.
// The file itself never appears here beyond its size and type: buildMeta cannot carry a file name (G5, G11).
import type { RealCreate, RealRound } from "../../../../server/types.ts";
import { COMPANY_MAX, isIsoDate, REAL_ROUNDS, ROLE_MAX, TITLE_MAX, todayIso } from "../debrief/form.ts";

export { COMPANY_MAX, isIsoDate, REAL_ROUNDS, ROLE_MAX, TITLE_MAX, todayIso };

export const MAX_BYTES = 512 * 1024 * 1024;
export const TRANSCRIPT_MAX_BYTES = 2 * 1024 * 1024;     // server/real-import-text.ts (G28)
/** What the file picker accepts: audio, video, or a .vtt/.srt/.txt transcript (phase 5). */
export const FILE_ACCEPT = "audio/*,video/*,.vtt,.srt,.txt,text/plain,text/vtt";
export const HIDE_NAMES_MAX = 8;
export const HIDE_NAME_MIN = 2;
export const HIDE_NAME_MAX = 40;

/** What the form knows about the chosen file: size, type and kind only, never the name. */
export interface FileFacts { size: number; type: string; kind?: FileKind }
export type FileKind = "audio" | "transcript";

/**
 * A transcript by extension (.vtt, .srt, .txt) or text type; everything else is a recording. The name is read here, in
 * the browser, and never leaves it (buildMeta has no name field).
 */
export function fileKind(name: string, type: string): FileKind {
  if (/\.(vtt|srt|txt)$/i.test(name) || /^text\/(plain|vtt)$/i.test(type) || /subrip/i.test(type)) return "transcript";
  return "audio";
}
/** The Content-Type a transcript is sent with (the server accepts text/plain and text/vtt only). */
export const transcriptType = (name: string): "text/vtt" | "text/plain" => (/\.vtt$/i.test(name) ? "text/vtt" : "text/plain");
const isTranscript = (f: FileFacts | null) => !!f && (f.kind ?? (/^text\/(plain|vtt)$/i.test(f.type) ? "transcript" : "audio")) === "transcript";

export interface RealFormState {
  file: FileFacts | null;
  jdId: string;            // "" = none chosen
  company: string;
  role: string;
  round: RealRound;
  date: string;            // YYYY-MM-DD, local
  title: string;           // interviewer title, never a name
  hideNames: string;       // raw comma-separated text
  channelSplit: boolean;
  careerCheck: boolean;
  recordingConsent: boolean;
  claudeConsent: boolean;
}

export const emptyForm = (round: RealRound = "hiring_manager"): RealFormState => ({
  file: null, jdId: "", company: "", role: "", round, date: todayIso(), title: "", hideNames: "",
  channelSplit: false, careerCheck: false, recordingConsent: false, claudeConsent: false,
});

export function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "";
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

/** First names from comma, semicolon or line-break separated text: trimmed, de-duplicated (case-insensitive), empties dropped. */
export function parseHideNames(text: string): { names: string[]; problem: string | null } {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const part of text.split(/[,;\n]/)) {
    const n = part.replace(/\s+/g, " ").trim();
    if (!n) continue;
    const k = n.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    names.push(n);
  }
  if (names.length > HIDE_NAMES_MAX) return { names, problem: `Hide at most ${HIDE_NAMES_MAX} names.` };
  const short = names.find((n) => n.length < HIDE_NAME_MIN);
  if (short) return { names, problem: `Each name needs at least ${HIDE_NAME_MIN} letters.` };
  if (names.some((n) => n.length > HIDE_NAME_MAX)) return { names, problem: `Each name is limited to ${HIDE_NAME_MAX} characters.` };
  return { names, problem: null };
}

/** Why a chosen file cannot be used, or null. A null file is "no file yet", reported by formProblems. */
export function fileProblem(f: FileFacts | null): string | null {
  if (!f) return null;
  if (f.size <= 0) return "That file is empty.";
  if (isTranscript(f)) return f.size > TRANSCRIPT_MAX_BYTES ? `That transcript is ${fmtBytes(f.size)}. The limit is ${fmtBytes(TRANSCRIPT_MAX_BYTES)}.` : null;
  if (f.size > MAX_BYTES) return `That recording is ${fmtBytes(f.size)}. The limit is ${fmtBytes(MAX_BYTES)}.`;
  if (f.type && !/^(audio|video)\//.test(f.type) && f.type !== "application/octet-stream") return "That doesn't look like an audio or video file, or a .vtt, .srt or .txt transcript.";
  return null;
}

/** Blocking problems, in order; empty means the form can be submitted. */
export function formProblems(f: RealFormState): string[] {
  const out: string[] = [];
  if (!f.file) out.push("Choose the recording or transcript.");
  else {
    const p = fileProblem(f.file);
    if (p) out.push(p);
  }
  if (!f.jdId && !f.company.trim()) out.push("Pick a saved listing or give a company.");
  if (f.company.length > COMPANY_MAX) out.push(`Company is limited to ${COMPANY_MAX} characters.`);
  if (f.role.length > ROLE_MAX) out.push(`Role is limited to ${ROLE_MAX} characters.`);
  if (!isIsoDate(f.date)) out.push("Give the interview date.");
  if (f.title.trim().length > TITLE_MAX) out.push(`The interviewer title is limited to ${TITLE_MAX} characters.`);
  const names = parseHideNames(f.hideNames);
  if (names.problem) out.push(names.problem);
  if (!f.recordingConsent && !isTranscript(f.file)) out.push("Tick the box to say everyone knew it was being recorded.");
  if (!f.claudeConsent) out.push("Tick the box to say the transcript goes to Claude.");
  return out;
}

export const canSubmit = (f: RealFormState): boolean => formProblems(f).length === 0;

/**
 * The X-Real-Meta body, or null when the form is not submittable, so a consent of true can never be sent by accident.
 * Built from fields only: the file contributes nothing (no name, no path).
 */
export function buildMeta(f: RealFormState): RealCreate | null {
  if (!canSubmit(f)) return null;
  const transcript = isTranscript(f.file);
  const body: RealCreate = {
    real_round: f.round,
    real_date: f.date,
    check_against_career_history: f.careerCheck,
    ...(transcript ? { source: "transcript" as const } : { recording_consent: true as const }),
    claude_consent: true,
  };
  if (f.jdId) body.jd_id = f.jdId;
  else {
    body.company = f.company.trim();
    if (f.role.trim()) body.role = f.role.trim();
  }
  if (f.title.trim()) body.interviewer_title = f.title.trim();
  const { names } = parseHideNames(f.hideNames);
  if (names.length) body.hide_names = names;
  if (f.channelSplit && !transcript) body.channel_split = true;
  return body;
}

/** Plain-language message for a server or network error code (G11); null for a code with no fixed message. */
export function uploadErrorMessage(code: string): string | null {
  switch (code) {
    case "consent_required": return "Tick the consent boxes before the interview can be added.";
    case "no_ffmpeg": return "ffmpeg isn't installed on this computer, so the recording can't be prepared.";
    case "no_transcriber": return "Speech-to-text isn't installed on this computer.";
    case "disk_full": return "There isn't enough free disk space for this recording.";
    case "too_large": return `That recording is over ${fmtBytes(MAX_BYTES)}.`;
    case "bad_content_type": return "That file type isn't supported. Use an audio or video file, or a .vtt, .srt or .txt transcript.";
    case "network": return "The upload didn't reach the app's server. Check that it is running, then try again.";
    default: return null;
  }
}


/** The voice step's first line for a transcript file: the speakers are the file's own names. */
export const FROM_FILE_LINE = "Speakers come from the transcript file.";

export const MODE_LINE: Record<"channels" | "diarized" | "manual", string> = {
  channels: "Each channel is one speaker.",
  diarized: "Voices told apart automatically.",
  manual: "We couldn't tell voices apart; check the turns.",
};

/** The error the notes pass stores when the speakers were probably swapped (server/real-plan.ts, G19). */
export const isSwappedError = (message: string | null | undefined): boolean => !!message && /voices may be swapped/i.test(message);

/** "m:ss" for a millisecond offset. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
