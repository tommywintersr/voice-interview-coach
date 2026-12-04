// Invented fixtures for the dev gallery (/?gallery=1). No real names or data. Dev only: main.tsx loads the gallery lazily
// behind import.meta.env.DEV, so none of this reaches the production build. Kit components only (no views/ types).
import type { JobStep } from "../../../server/types.ts";

const t0 = Date.now();
export const ago = (ms: number) => new Date(t0 - ms).toISOString();

const step = (key: string, label: string, state: JobStep["state"], startAgo: number | null, endAgo: number | null, detail: string | null = null): JobStep => ({
  key, label, state,
  started_at: startAgo === null ? null : ago(startAgo),
  ended_at: endAgo === null ? null : ago(endAgo),
  detail,
});

// ---------- StageProgress ----------
export const STEPS_PENDING: JobStep[] = [
  step("transcript", "Fetch the transcript from Phonic", "pending", null, null),
  step("analyze", "Analyze your answers", "pending", null, null),
  step("compile", "Compile the notes", "pending", null, null),
];
export const STEPS_ACTIVE: JobStep[] = [
  step("transcript", "Fetch the transcript from Phonic", "done", 48_000, 42_000),
  step("analyze", "Analyze your answers", "active", 42_000, null, "14 answers"),
  step("compile", "Compile the notes", "pending", null, null),
];
export const STEPS_DONE: JobStep[] = [
  step("transcript", "Fetch the transcript from Phonic", "done", 130_000, 124_000),
  step("analyze", "Analyze your answers", "done", 124_000, 52_000, "14 answers"),
  step("compile", "Compile the notes", "done", 52_000, 40_000),
];
export const STEPS_ERROR: JobStep[] = [
  step("transcript", "Fetch the transcript from Phonic", "done", 70_000, 64_000),
  step("analyze", "Analyze your answers", "error", 64_000, 20_000, "Stopped after 44s"),
  step("compile", "Compile the notes", "pending", null, null),
];

// ---------- DataTable / Pagination (a long list) ----------
export type GalleryRating = "Strong" | "Mixed" | "Weak";
export interface GalleryJob {
  id: string;
  company: string;
  role: string;
  rating: GalleryRating;
  status: string | null;
  added: string;          // YYYY-MM-DD
  practised: number;
}

const COMPANIES = ["Northwind Labs", "Fabrikam", "Contoso", "Adatum", "Litware", "Tailspin Toys", "Wingtip", "Proseware", "Fourth Coffee", "Lamna Health"];
const ROLES = ["Senior PM", "Product Manager", "Group PM", "Staff PM, Platform", "PM, Growth and Monetisation Experiments", "Principal PM"];
const STATUSES: Array<string | null> = [null, null, "Queued", "Started", null, "In review", "Archived", null, "Final check", "Stalled"];
const RATINGS: GalleryRating[] = ["Strong", "Mixed", "Weak", "Strong", "Weak"];

const day = (n: number) => {
  const d = new Date(t0);
  d.setDate(d.getDate() - n);
  return d.toISOString().slice(0, 10);
};

/** 64 invented jobs: enough for two pages of 50, every rating, a few statuses, one very long role. */
export const JOBS: GalleryJob[] = Array.from({ length: 64 }, (_, i) => ({
  id: `job-${String(i + 1).padStart(3, "0")}`,
  company: COMPANIES[i % COMPANIES.length],
  role: ROLES[(i * 7) % ROLES.length],
  rating: RATINGS[i % RATINGS.length],
  status: STATUSES[(i * 3) % STATUSES.length],
  added: day((i * 5) % 90),
  practised: (i * 11) % 4,
}));

// ---------- ListRow / FilterChips (a sessions-like list) ----------
export type GalleryKind = "all" | "review" | "practice" | "drills" | "debriefs";
export interface GallerySession {
  id: string;
  title: string;
  kind: Exclude<GalleryKind, "all">;
  when: string;
  state: "ready" | "live" | "analyzing" | "done" | "error" | "draft";
  outcome?: "would_advance" | "borderline" | "would_not_advance";
  followUp?: boolean;
}

export const SESSIONS: GallerySession[] = [
  { id: "s1", title: "Northwind Labs · Senior PM · Hiring manager interview", kind: "review", when: "Today, 9:15", state: "done", outcome: "would_advance" },
  { id: "s2", title: "Fabrikam · Product Manager · Recruiter screen", kind: "practice", when: "Today, 8:15", state: "analyzing" },
  { id: "s3", title: "Contoso · Group PM · Behavioral, with a title long enough to truncate on a phone screen", kind: "practice", when: "Yesterday, 16:15", state: "ready", followUp: true },
  { id: "s4", title: "Drill: Tell me about a time you disagreed", kind: "drills", when: "Yesterday, 11:15", state: "done" },
  { id: "s5", title: "Debrief: Adatum final round", kind: "debriefs", when: "Mon, 15:15", state: "error" },
  { id: "s6", title: "Litware · Principal PM · Technical", kind: "review", when: "Mon, 10:15", state: "done", outcome: "borderline" },
  { id: "s7", title: "Tailspin Toys · PM · Product sense", kind: "practice", when: "Last week", state: "live" },
  { id: "s8", title: "Wingtip · Staff PM · Draft", kind: "practice", when: "Last week", state: "draft" },
];

// ---------- DetailsRail ----------
export const RAIL_FACTS: Array<{ label: string; value: string }> = [
  { label: "Date", value: "Thu 27 Nov, 09:15" },
  { label: "Mode", value: "Browser call" },
  { label: "Interviewer", value: "Nolan, hiring manager" },
  { label: "Length", value: "18 min of 20" },
  { label: "Cost", value: "About $0.42 for this call" },
  { label: "Recording", value: "Kept in Phonic" },
  { label: "Notes model", value: "Invented model name" },
];

// ---------- CompareView ----------
export const COMPARE_ROWS: Array<{ key: string; label: string; before: string; after: string }> = [
  { key: "situation", label: "Situation", before: "Set the scene in four sentences before the conflict came up.", after: "One sentence of context, then straight to the disagreement." },
  { key: "action", label: "What you did", before: "Not in this answer", after: "Named the trade-off and the data you used to settle it." },
  { key: "result", label: "Result", before: "Ended on the launch date.", after: "Ended on the retention change and what you would repeat." },
];
