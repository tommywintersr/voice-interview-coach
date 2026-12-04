// Pure logic for the debrief start form and view (G16, G19). No React, no DOM.
import type { DebriefCreate, DebriefQuestion, RealRound, VoiceId } from "../../../../server/types.ts";

export const REAL_ROUNDS: Array<{ id: RealRound; label: string }> = [
  { id: "recruiter", label: "Recruiter screen" },
  { id: "hiring_manager", label: "Hiring manager interview" },
  { id: "behavioral", label: "Behavioral" },
  { id: "product_sense", label: "Product sense" },
  { id: "technical", label: "Technical" },
  { id: "ai_screen", label: "AI screen" },
  { id: "other", label: "Other" },
];

export const TITLE_MAX = 80;
export const COMPANY_MAX = 120;
export const ROLE_MAX = 160;

export interface DebriefFormState {
  jdId: string;          // "" = none chosen
  company: string;
  role: string;
  round: RealRound;
  date: string;          // YYYY-MM-DD
  title: string;         // interviewer title, never a name
  voice: VoiceId;
  careerCheck: boolean;
  consent: boolean;
}

export const isIsoDate = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

export function todayIso(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** Blocking problems, in order; empty means the form can be submitted. */
export function formProblems(f: DebriefFormState): string[] {
  const out: string[] = [];
  if (!f.jdId && !f.company.trim()) out.push("Pick a saved listing or give a company.");
  if (f.company.length > COMPANY_MAX) out.push(`Company is limited to ${COMPANY_MAX} characters.`);
  if (f.role.length > ROLE_MAX) out.push(`Role is limited to ${ROLE_MAX} characters.`);
  if (!isIsoDate(f.date)) out.push("Give the interview date.");
  if (f.title.trim().length > TITLE_MAX) out.push(`The interviewer title is limited to ${TITLE_MAX} characters.`);
  if (!f.consent) out.push("Tick the box to say your recap may go to Phonic and Claude.");
  return out;
}

export const canSubmit = (f: DebriefFormState): boolean => formProblems(f).length === 0;

/** Null when the form is not submittable, so consent: true can never be sent by accident. */
export function buildCreate(f: DebriefFormState): DebriefCreate | null {
  if (!canSubmit(f)) return null;
  const body: DebriefCreate = {
    real_round: f.round,
    real_date: f.date,
    voice_id: f.voice,
    check_against_career_history: f.careerCheck,
    consent: true,
  };
  if (f.jdId) body.jd_id = f.jdId;
  else {
    body.company = f.company.trim();
    if (f.role.trim()) body.role = f.role.trim();
  }
  if (f.title.trim()) body.interviewer_title = f.title.trim();
  return body;
}

export const STATUS_LABEL: Record<DebriefQuestion["status"], string> = { solid: "Solid", unsure: "Unsure", weak: "Weak" };
export const STATUS_TONE: Record<DebriefQuestion["status"], "success" | "warning" | "danger"> = { solid: "success", unsure: "warning", weak: "danger" };

/** G16: private (pay/logistics) questions are never re-taken. */
export const canRetake = (q: Pick<DebriefQuestion, "private">): boolean => !q.private;
export const offersRetake = (qs: Array<Pick<DebriefQuestion, "private">>): boolean => qs.some(canRetake);
/** A drill whose target is a debrief question ("d:<index>") compares against the recap. */
export const isDebriefTarget = (targetKey: string): boolean => targetKey.startsWith("d:");

/** Plain text for the copy button. */
export function followUpText(points: string[]): string {
  return points.map((p) => `- ${p}`).join("\n");
}

/** Link into Setup, prefilled; company, role and round. */
export function nextRoundHref(p: { company?: string | null; role?: string | null; round?: string | null }): string {
  const q = new URLSearchParams();
  if (p.company) q.set("company", p.company);
  if (p.role) q.set("role", p.role);
  if (p.round) q.set("round", p.round);
  const s = q.toString();
  return s ? `#/new?${s}` : "#/new";
}
