// Pure wizard helpers (ui-shell-wizard.md §4.6, §4.7, Gate 16 and 17): the submitted SetupInput, the collapsed
// step summaries and the "Where your information goes" lines. No React, no CSS, no I/O.
// Checked offline by setup/check-setup.ts (pnpm exec tsx web/src/views/setup/check-setup.ts).
import type {
  ChainCandidate, Difficulty, JdListItem, LengthMin, Pace, PayQuestion, PmLevel, PrepDocItem, ResumeItem, RoundType, SetupInput, VoiceId,
} from "../../../../server/types.ts";
import { LEVEL_LABEL, ROUND_LABEL } from "../../util.ts";
import { DIFFICULTIES, VOICES } from "./choices.ts";

export interface SetupFormValues {
  jd: JdListItem | null; jdText: string; company: string; role: string; topic: string;
  round: RoundType; difficulty: Difficulty; length: LengthMin; voice: VoiceId;
  /** Interviewer pace, browser calls only; "normal" is never sent (the key is absent). */
  pace: Pace;
  followId: string; shareHandoff: boolean; resumeId: string;
  useLinkedin: boolean; linkedinAvailable: boolean; notes: string; prepId: string;
  share: boolean; check: boolean; careerOk: boolean; useHistory: boolean;
  /** Level bar override; "" = Auto (the server reads the job title). */
  level: PmLevel | "";
  /** Recruiter screens only; null/absent = no pay question. Sent only with round "recruiter". */
  payQuestion?: PayQuestion | null;
  /** Delete the call from Phonic once the local copies are saved. Absent/false = not sent. */
  autoDelete?: boolean;
}

// ---------- recruiter pay question (docs/plans/pay-rehearsal.md §2.7, Gate 24) ----------

export const PAY_VARIANTS: ReadonlyArray<{ id: PayQuestion; label: string; short: string }> = [
  { id: "expectations", label: "What you're looking for", short: "what you're looking for" },
  { id: "current", label: "What you make now", short: "what you make now" },
  { id: "logistics", label: "Notice and start date", short: "notice and start date" },
];
export const PAY_DEFAULT: PayQuestion = "expectations";

export function payVariantLabel(p: PayQuestion): string {
  return PAY_VARIANTS.find((x) => x.id === p)?.label ?? p;
}

/** The ready-screen line (PayReadyNote); null when the session has neither the pay question nor auto-delete. */
export function payReadyText(input: Pick<SetupInput, "pay_question" | "phonic_auto_delete">): string | null {
  const parts: string[] = [];
  if (input.pay_question) {
    const v = PAY_VARIANTS.find((x) => x.id === input.pay_question);
    parts.push(`Pay question: on (${v?.short ?? input.pay_question}).`);
  }
  if (input.pay_question || input.phonic_auto_delete) parts.push(`Delete from Phonic after the call: ${input.phonic_auto_delete ? "on" : "off"}.`);
  return parts.length ? parts.join(" ") : null;
}

/** Exactly today's Setup.tsx `submit` body (same keys, same order, same conditions). */
export function buildInput(v: SetupFormValues): SetupInput {
  const input: SetupInput = {
    round: v.round, difficulty: v.difficulty, length_min: v.length, voice_id: v.voice,
    share_background_summary: v.share,
    check_against_career_history: v.careerOk && v.check,
    use_history: v.useHistory,
  };
  if (v.jd) input.jd_id = v.jd.id;
  if (v.jdText.trim()) input.jd_text = v.jdText.trim();
  if (v.company.trim()) input.company = v.company.trim();
  if (v.role.trim()) input.role = v.role.trim();
  if (v.topic.trim()) input.topic = v.topic.trim();
  if (v.prepId) input.prep_doc_id = v.prepId;
  if (v.followId && v.round !== "ai_screen") { input.follow_up_of = v.followId; input.share_handoff = v.shareHandoff; }
  if (v.resumeId) input.resume_id = v.resumeId;
  if (v.useLinkedin && v.linkedinAvailable) input.use_linkedin = true;
  if (v.notes.trim()) input.interviewer_notes = v.notes.trim();
  if (v.level) input.target_level = v.level; // after notes, and only on an override
  if (v.round === "recruiter" && v.payQuestion) input.pay_question = v.payQuestion; // just before pace
  if (v.autoDelete) input.phonic_auto_delete = true; // any round; absent otherwise (byte-identical inputs)
  if (v.pace !== "normal") input.pace = v.pace; // last key, and only when not normal (byte-identical inputs otherwise)
  return input;
}

/** The unchanged canSubmit rule (step 1 validity). */
export function hasSourceOf(v: Pick<SetupFormValues, "jd" | "jdText" | "company" | "role" | "topic">): boolean {
  return !!(v.jd || v.jdText.trim() || (v.company.trim() && v.role.trim()) || v.topic.trim());
}

// ---------- labels ----------

/** "Nov 26" from an ISO date or timestamp; "" when it does not parse (moved from Setup.tsx). */
export function monDay(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T12:00:00` : iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function followOptionLabel(c: ChainCandidate): string {
  return `${c.title} · ${monDay(c.created_at)}${c.interviewer_name ? ` · with ${c.interviewer_name}` : ""}`;
}

export function resumeOptionLabel(r: ResumeItem): string {
  return `${r.label} (${r.sent_on ? `sent ${monDay(r.sent_on)}` : r.status === "draft" ? "draft" : monDay(r.date) || "undated"})${r.available ? "" : " (needs pdftotext)"}`;
}

export function prepOptionLabel(d: PrepDocItem): string {
  return `${d.title}${d.date ? ` (${d.date})` : ""}`;
}

export function suggestionText(c: Pick<ChainCandidate, "round" | "created_at">): string {
  return `Follow up on your ${ROUND_LABEL[c.round].toLowerCase()} from ${monDay(c.created_at)}?`;
}

const chars = (n: number) => `${n.toLocaleString("en-US")} characters`;
const companyRole = (company: string, role: string) => [company.trim(), role.trim()].filter(Boolean).join(" · ");
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);

export function voiceLabel(id: VoiceId): string {
  const v = VOICES.find((x) => x.id === id);
  return v ? `${v.name}: ${v.desc}` : id;
}
export function difficultyLabel(id: Difficulty): string {
  return DIFFICULTIES.find((x) => x.id === id)?.label ?? id;
}

// ---------- step summaries (§4.6) ----------

type Followed = Pick<ChainCandidate, "title" | "round" | "created_at"> | null;

/** Every filled source, so nothing hidden behind a tab is sent unseen. */
export function sourceParts(v: SetupFormValues, followed: Followed, full = false): string[] {
  const parts: string[] = [];
  if (v.jd) {
    const where = full ? [monDay(v.jd.date), v.jd.location].filter(Boolean).join(" · ") : "";
    parts.push(`${v.jd.company} · ${v.jd.role} (saved listing)${where ? ` · ${where}` : ""}`);
  }
  if (v.jdText.trim()) parts.push(`Pasted JD (${chars(v.jdText.trim().length)})`);
  const cr = companyRole(v.company, v.role);
  if (cr) parts.push(cr);
  if (v.topic.trim()) parts.push(`Focus: "${full ? v.topic.trim() : clip(v.topic.trim(), 40)}"`);
  if (parts.length === 0 && followed) parts.push(`Follow-up to ${followed.title}`);
  return parts;
}

export function sourceSummary(v: SetupFormValues, followed: Followed): string {
  const parts = sourceParts(v, followed);
  return parts.length ? parts.join(" + ") : "Nothing chosen yet";
}

export function formatSummary(v: Pick<SetupFormValues, "round" | "difficulty" | "length"> & { level?: PmLevel | ""; pace?: Pace; payQuestion?: PayQuestion | null }): string {
  const bar = v.level ? ` · ${LEVEL_LABEL[v.level]} bar` : "";
  const pace = v.pace === "slower" ? " · Slower pace" : v.pace === "brisk" ? " · Brisk pace" : "";
  const pay = v.round === "recruiter" && v.payQuestion ? " · Pay question" : "";
  return `${ROUND_LABEL[v.round]} · ${difficultyLabel(v.difficulty)} · ${v.length} min${bar}${pace}${pay}`;
}

/** "Slower pace" / "Brisk pace" for a non-normal pace, else null (Prepare's pill). */
export function paceName(p: Pace | undefined): string | null {
  return p === "slower" ? "Slower pace" : p === "brisk" ? "Brisk pace" : null;
}

// ---------- remembered pace (the wizard default) ----------
export const PACE_STORAGE_KEY = "phonic-interview.pace";

/** The last chosen pace; "normal" when nothing is stored or storage is unavailable. */
export function readStoredPace(): Pace {
  try {
    const v = globalThis.localStorage?.getItem(PACE_STORAGE_KEY);
    return v === "slower" || v === "brisk" ? v : "normal";
  } catch { return "normal"; }
}

export function storePace(p: Pace): void {
  try { globalThis.localStorage?.setItem(PACE_STORAGE_KEY, p); } catch { /* storage unavailable: the choice just is not remembered */ }
}

export function interviewerSummary(v: Pick<SetupFormValues, "voice">): string {
  return voiceLabel(v.voice);
}

export interface ContextExtras {
  followed: Followed;
  resume: Pick<ResumeItem, "label"> | null;
  prepDoc: Pick<PrepDocItem, "title"> | null;
}

export function contextParts(v: SetupFormValues, x: ContextExtras): string[] {
  const out: string[] = [];
  if (v.followId && v.round !== "ai_screen" && x.followed) {
    const d = monDay(x.followed.created_at);
    out.push(`Follow-up to ${ROUND_LABEL[x.followed.round]}${d ? ` (${d})` : ""}`);
    out.push(v.shareHandoff ? "handoff shared" : "handoff for planning only");
  }
  if (v.resumeId && x.resume) out.push(`Resume: ${x.resume.label}`);
  if (v.useLinkedin && v.linkedinAvailable) out.push("LinkedIn");
  if (v.notes.trim()) out.push(`Notes (${chars(v.notes.trim().length)})`);
  if (v.prepId && x.prepDoc) out.push(`Prep doc: ${x.prepDoc.title}`);
  out.push(`Background summary ${v.share ? "on" : "off"}`);
  out.push(`Past notes ${v.useHistory ? "on" : "off"}`);
  return out;
}

export function contextSummary(v: SetupFormValues, x: ContextExtras): string {
  return contextParts(v, x).join(" · ");
}

// ---------- "Where your information goes" (Gate 17) ----------

export const RETENTION_LINE = "Phonic keeps the audio and transcript of this call until you delete it.";

/** Retention line when the call is deleted from Phonic automatically (Gate 24: ends with the held-call sentence). */
export const RETENTION_LINE_AUTO =
  "After the call, once the transcript and recording are saved here, the app deletes the call from Phonic and checks it is gone. Phonic does not say how long its backups keep data. If the recording can't be saved, the call stays on Phonic until you choose.";

export function retentionLine(v: Pick<SetupFormValues, "autoDelete">): string {
  return v.autoDelete ? RETENTION_LINE_AUTO : RETENTION_LINE;
}

export interface PrivacyLines { phonic: string[]; planner: string[]; local: string[]; after: string[] }

export function privacyLines(v: SetupFormValues): PrivacyLines {
  const phonic = [
    "The interview plan: company and role, a role brief and the questions.",
    "Your name, for the greeting.",
  ];
  if (v.share) phonic.push("A short summary of your background");
  if (v.followId && v.round !== "ai_screen" && v.shareHandoff) phonic.push("A short handoff note from the earlier round");
  if (v.notes.trim()) phonic.push("A short note from your notes (at most 300 characters)");
  if (v.resumeId) phonic.push("Questions may name employers, titles, projects and numbers from your resume");
  const pay = v.round === "recruiter" && !!v.payQuestion;
  if (pay) {
    phonic.push("One practice pay question, worded by the app. No figures, not yours and not the job's.");
    phonic.push("Whatever you say on the call, numbers included, is in Phonic's audio and transcript until the call is deleted.");
  }

  const planner: string[] = [];
  if (v.jd) planner.push("The saved job listing");
  if (v.jdText.trim()) planner.push("The pasted job description");
  if (companyRole(v.company, v.role)) planner.push("The company and role you typed");
  if (v.topic.trim()) planner.push("Your topic or focus");
  if (v.resumeId) planner.push("Your resume");
  if (v.useLinkedin && v.linkedinAvailable) planner.push("Your LinkedIn profile");
  if (v.notes.trim()) planner.push("Your notes for the interviewer");
  if (v.followId && v.round !== "ai_screen") planner.push("The earlier round's transcript");
  if (v.useHistory) planner.push("Up to three problems from earlier notes");
  if (v.prepId) planner.push("The prep doc (pay sections and pay lines removed)");
  if (v.share && v.careerOk) planner.push("Your career history file, to write the background summary");

  const local: string[] = [];
  if (v.careerOk && v.check) local.push("The career-history check");

  const after = ["Claude on this computer reads the transcript to write your notes."];
  if (pay) after.push("Amounts you say are masked in the saved notes. The transcript and recording on this computer keep them.");

  return { phonic, planner, local, after };
}
