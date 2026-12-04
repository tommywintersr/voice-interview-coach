// Shared contract for server, scripts and web. Owned by the orchestrator.
// Builders: import from here; do not edit. If you need a change, say so in your reply.
import { z } from "zod";

// ---------- Fixed facts ----------
export const SERVER_HOST = "127.0.0.1";
export const SERVER_PORT = 8787;
export const WEB_PORT = 5173;
export const AGENT_NAME = "interview-practice";
export const PHONIC_WS_URL = "wss://api.phonic.ai/v1/sts/ws";
// Session ids: YYYYMMDD-HHmmss-<4 hex>. All timestamps ISO 8601 UTC strings.

// ---------- Enums ----------
export const RoundType = z.enum(["recruiter", "hiring_manager", "behavioral", "product_sense", "technical", "ai_screen"]);
export type RoundType = z.infer<typeof RoundType>;
export const Difficulty = z.enum(["friendly", "realistic", "tough"]);
export type Difficulty = z.infer<typeof Difficulty>;
export const VoiceId = z.enum(["nolan", "michelle", "phillip", "eleanor"]);
export type VoiceId = z.infer<typeof VoiceId>;
export const LengthMin = z.union([z.literal(10), z.literal(20), z.literal(30)]);
export type LengthMin = z.infer<typeof LengthMin>;
// Interviewer pace (docs/plans/interviewer-pace.md). Browser calls only; "normal" is the absence of the field.
export const Pace = z.enum(["slower", "normal", "brisk"]);
export type Pace = z.infer<typeof Pace>;
// Recruiter pay question (docs/plans/pay-rehearsal.md). Absent = today's prompt, plan and notes.
export const PayQuestion = z.enum(["expectations", "current", "logistics"]);
export type PayQuestion = z.infer<typeof PayQuestion>;
export const PmLevel = z.enum(["pm", "senior", "staff", "principal", "group"]);
export type PmLevel = z.infer<typeof PmLevel>;
export type SessionMode = "web" | "call_me" | "call_in";
export type SessionStatus =
  | "draft" | "planning" | "ready" | "live" | "wrapping_up" | "analyzing" | "done" | "error"
  | "needs_input";   // real interviews: waiting for "Which voice is you?"
export type ErrorStage = "plan" | "call" | "transcript" | "feedback";

export const SESSION_ID_RE = /^\d{8}-\d{6}-[0-9a-f]{4}$/;
export const RESUME_ID_RE = /^(json|pdf):[^/\\\0]{1,200}$/;

// ---------- Setup ----------
export const SetupInput = z
  .object({
    jd_id: z.string().min(1).optional(),          // id from JdListItem (path relative to 03-job-descriptions)
    jd_text: z.string().max(30_000).optional(),   // pasted JD
    company: z.string().max(120).optional(),
    role: z.string().max(160).optional(),
    topic: z.string().max(500).optional(),
    round: RoundType,
    difficulty: Difficulty,
    length_min: LengthMin,
    voice_id: VoiceId,
    share_background_summary: z.boolean(),       // interviewer sees <=1200-char snapshot (sent to Phonic)
    check_against_career_history: z.boolean(),   // feedback accuracy check (local only)
    prep_doc_id: z.string().min(1).optional(),   // id from PrepDocItem
    use_history: z.boolean().optional(),         // planner may use past notes (default true when absent)
    follow_up_of: z.string().regex(SESSION_ID_RE).optional(),
    share_handoff: z.boolean().optional(),            // default true when follow_up_of is set
    resume_id: z.string().regex(RESUME_ID_RE).optional(),
    use_linkedin: z.boolean().optional(),             // default false
    interviewer_notes: z.string().max(600).optional(),
    target_level: PmLevel.optional(),   // wizard sends it only on an override; POST /api/sessions fills it from the job title when it can; absent = no level read
    pay_question: PayQuestion.optional(),          // recruiter only; the wizard sends it by default for recruiter screens
    phonic_auto_delete: z.boolean().optional(),    // delete the call from Phonic once the local copies are saved; absent/false = kept until deleted by hand
    pace: Pace.optional(),                 // browser calls only; absent = normal (interviewer-pace.md)
  })
  .refine(
    (v) => !!(v.jd_id || v.jd_text?.trim() || (v.company?.trim() && v.role?.trim()) || v.topic?.trim()),
    { message: "Give a job listing, pasted JD, company + role, or a topic." },
  )
  .refine((v) => !(v.round === "ai_screen" && v.follow_up_of), { message: "An AI screen cannot follow an earlier round." })
  .refine((v) => !v.pay_question || v.round === "recruiter", { message: "The pay question is for recruiter screens." });
export type SetupInput = z.infer<typeof SetupInput>;

// ---------- Sources ----------
export type JdQuality = "full" | "stub";
export interface JdListItem {
  id: string;            // path relative to JOB_APPS_DIR/03-job-descriptions, e.g. "2026-11-25-acme-analytics-senior-pm-platform.md"
  company: string;
  role: string;
  date: string | null;   // YYYY-MM-DD if known
  location: string | null;
  chars: number;         // resolved JD text length
  jd_quality: JdQuality;
  raw: boolean;          // true if from a dated raw-pull subfolder
  url?: string | null;   // the JD header's URL field, when present
}
export interface JdDetail { item: JdListItem; text: string }   // text = stub header lines + resolved raw JD text
export interface ResumeItem {
  id: string; label: string; company: string | null; role: string | null; date: string | null;
  format: "json" | "pdf"; jd_id: string | null;
  status: "sent" | "draft" | "unknown"; sent_on: string | null; available: boolean;
}
export interface ProfileSources {
  linkedin: { date: string | null; available: boolean; reason: string | null } | null;
}
export interface PrepDocItem { id: string; title: string; date: string | null } // id relative to 05-interview-prep

// ---------- Plan (planner output; validated with zod; JSON schema via z.toJSONSchema) ----------
export const PlanQuestion = z.object({
  id: z.string(),                                  // "q1"...
  priority: z.enum(["core", "optional"]),
  text: z.string(),                                // spoken form, <= 45 words
  intent: z.string(),                              // what a strong answer shows
  jd_requirement: z.string().nullable(),           // verbatim phrase from JD or null (server-checked)
  follow_ups: z.array(z.string()).min(1).max(3),
  alternate: z.string().nullable(),
});
export type PlanQuestion = z.infer<typeof PlanQuestion>;
export interface ChainRef { id: string; title: string; created_at: string; round: RoundType; interviewer_name: string | null }
export interface ChainCandidate extends ChainRef {
  jd_id: string | null; company: string | null; role: string | null;
  voice_id: VoiceId; user_turns: number;
}
export const HandoffClaim = z.object({ claim: z.string(), turn_idx: z.number().int(), quote: z.string() });
export type HandoffClaim = z.infer<typeof HandoffClaim>;
export const HandoffDraft = z.object({
  summary: z.string(),
  summary_turn_idx: z.number().int().nullable(),
  summary_quote: z.string(),
  covered: z.array(z.string()).max(6),
  claims: z.array(HandoffClaim).max(5),
  open_questions: z.array(z.string()).max(3),
});
export type HandoffDraft = z.infer<typeof HandoffDraft>;
export const PlanHandoff = z.object({
  from_session_id: z.string(),
  from_name: z.string(), from_title: z.string(), from_round: RoundType,
  from_date: z.string(),                 // YYYY-MM-DD
  note: z.string(),                      // <= 600; the only chain text that can reach Phonic
  summary: z.string(),
  covered: z.array(z.string()),
  claims: z.array(HandoffClaim),
  open_questions: z.array(z.string()),
  shared: z.boolean(),
  dropped: z.number().int(),
});
export type PlanHandoff = z.infer<typeof PlanHandoff>;
export const PlanSources = z.object({
  resume_id: z.string().nullable(), resume_label: z.string().nullable(), resume_sent_on: z.string().nullable(),
  linkedin_date: z.string().nullable(),
  notes_chars: z.number().int(),
  handoff_status: z.enum(["none", "ok", "failed"]),
});
export type PlanSources = z.infer<typeof PlanSources>;
// LLM output schema for the planner (today's Plan fields + interviewer_context).
export const PlannerOutput = z.object({
  interviewer: z.object({ name: z.string(), title: z.string() }),
  role_brief: z.string(),            // <= 1500 chars
  candidate_snapshot: z.string(),    // <= 1200 chars, "" if share_background_summary is false
  interviewer_context: z.string(),   // <= 300; "" when no notes
  questions: z.array(PlanQuestion).min(1).max(12),
  case_facts: z.string().nullable(), // product_sense / technical only
  boosted_keywords: z.array(z.string()).max(20),
  basis: z.enum(["jd", "company_role", "topic"]),
});
export type PlannerOutput = z.infer<typeof PlannerOutput>;
export const MinQual = z.object({
  requirement: z.string(),               // spoken form, <= 80 chars
  jd_quote: z.string(),                  // verbatim span of the JD (server-checked)
});
export type MinQual = z.infer<typeof MinQual>;
export const Plan = PlannerOutput.extend({
  interviewer_context: z.string().optional(),
  handoff: PlanHandoff.nullable().optional(),
  sources: PlanSources.optional(),
  min_quals: z.array(MinQual).optional(),   // ai_screen plans only; <= 4
});
export type Plan = z.infer<typeof Plan>;
export interface PlanSummary {
  interviewer: { name: string; title: string };
  core_count: number;
  optional_count: number;
  topics: string[];                  // short labels, no question text (avoid priming)
  basis: Plan["basis"];
  context?: {
    follow_up: (ChainRef & { handoff_shared: boolean; handoff_ok: boolean }) | null;
    resume_label: string | null; resume_sent_on: string | null; linkedin_date: string | null; notes: boolean;
  };
}

// ---------- Composed conversation (prompt.ts output) ----------
export type TurnTaking = "eager" | "standard" | "relaxed" | "measured" | "patient" | "very_patient";
export interface TimeCheck { at_sec: number; message: string }
export interface ComposedConversation {
  system_prompt: string;             // <= 8000 chars, {{ }} sanitized
  welcome_message: string;
  boosted_keywords: string[];
  max_conversation_duration_sec: number; // length_min*60 + 300
  turn_taking: TurnTaking;
  audio_speed?: number;                  // web only; absent = WEB_AUDIO_SPEED (phonic.ts); interviewer-pace.md
  time_checks: TimeCheck[];          // browser only: 50%, 80%, 100%
}

// ---------- Transcript ----------
export interface Turn {
  idx: number;
  role: "assistant" | "user";
  text: string;
  started_at: string;
  duration_ms: number | null;
  source: "phonic" | "client" | "upload";
}
export interface ClientTranscriptPayload {
  turns: Turn[];
  interrupted_count: number;         // count of interrupted_response events (candidate cut in)
  conversation_id: string | null;
  close_code: number | null;
}

// ---------- Competencies and answer tags (docs/plans/progress.md) ----------
// Stable ids: never rename, only add.
export const Competency = z.enum([
  "motivation_fit", "communication", "ownership_impact", "stakeholder_influence",
  "prioritisation_execution", "product_sense", "metrics_analytics", "technical_depth", "self_awareness",
]);
export type Competency = z.infer<typeof Competency>;
// On-disk shape, after verifyAnswerTags. The LLM schema is a looser copy built in server/competencies.ts.
export const AnswerTag = z.object({
  turn_idx: z.number().int(),                 // a non-private Candidate turn listed in delivery.answers
  competencies: z.array(Competency).max(2),   // [] when the answer gives no evidence
  story: z.string().nullable(),               // 2–6 word label of the main real example; null if none
});
export type AnswerTag = z.infer<typeof AnswerTag>;

export const ConsistencyItem = z.object({
  kind: z.enum(["contradicts", "shifted"]),
  turn_idx: z.number().int(), quote: z.string(),
  earlier_turn_idx: z.number().int(), earlier_quote: z.string(),
  note: z.string(),
});
export type ConsistencyItem = z.infer<typeof ConsistencyItem>;

// ---------- Feedback (LLM output; validated) ----------
export const LevelRead = z.object({
  target: PmLevel,
  verdict: z.enum(["above", "at", "below", "unclear"]),
  confidence: z.enum(["low", "medium", "high"]),
  supports: PmLevel.nullable(),          // highest level the answers support; set only when verdict is "below"
  evidence: z.array(z.object({ turn_idx: z.number().int(), quote: z.string(), signal: z.string() })),  // <= 3, quotes verified
  to_reach_bar: z.array(z.string()),     // <= 3
});
export type LevelRead = z.infer<typeof LevelRead>;

export const ScreenReport = z.object({
  summary: z.string(),
  pros: z.array(z.string()),             // <= 4
  cons: z.array(z.string()),             // <= 4
  topics: z.array(z.object({
    question_id: z.string(),             // plan id; label via SessionDetail.questions
    rating: z.enum(["meets", "partial", "not_shown"]),
    finding: z.string(),
    turn_idx: z.number().int().nullable(),
  })),
  min_quals: z.array(z.object({          // one per Plan.min_quals item, in plan order
    requirement: z.string(),
    confirmed: z.enum(["yes", "no", "unclear"]),
    turn_idx: z.number().int().nullable(),
    quote: z.string().nullable(),        // verified, else null
  })),
  questions_asked: z.array(z.object({ turn_idx: z.number().int(), quote: z.string(), note: z.string() })),  // <= 3
});
export type ScreenReport = z.infer<typeof ScreenReport>;

export const PracticalReview = z.object({
  kind: PayQuestion,                                        // set in code from the input
  asked: z.boolean(),                                       // set in code from interviewer turns
  rating: z.enum(["strong", "ok", "weak", "not_asked"]),
  note: z.string(),                                         // amounts masked as [amount]
  turn_idx: z.number().int().nullable(),                    // a private Candidate turn, or null
  quote: z.string(),                                        // verified on the raw turn, stored masked
  try_next: z.string(),
});
export type PracticalReview = z.infer<typeof PracticalReview>;

export const Feedback = z.object({
  enough_signal: z.boolean(),
  overall: z.object({
    read: z.string(),
    outcome: z.enum(["would_advance", "borderline", "would_not_advance", "not_enough_signal"]),
    reason: z.string(),
  }),
  went_well: z.array(z.object({ point: z.string(), turn_idx: z.number().int(), quote: z.string() })),
  gaps: z.array(z.object({
    requirement: z.string(),
    status: z.enum(["not_shown", "weak"]),
    evidence: z.string(),
    turn_idx: z.number().int().nullable(),
  })),
  improvements: z.array(z.object({
    question_id: z.string().nullable(),
    turn_idx: z.number().int(),
    problem: z.string(),
    change: z.string(),
    better_outline: z.array(z.string()),
    facts_used: z.array(z.object({ fact: z.string(), source: z.enum(["transcript", "career_history"]) })),
  })),
  accuracy: z.array(z.object({
    turn_idx: z.number().int(),
    quote: z.string(),
    kind: z.enum(["contradicts_record", "not_in_record", "possible_mishearing"]),
    record_excerpt: z.string().nullable(),
    note: z.string(),
  })),
  asked_questions: z.boolean(),
  next_practice: z.object({ drills: z.array(z.string()), suggested_setup: z.string() }),
  consistency: z.array(ConsistencyItem).optional(),   // chained sessions only
  level_read: LevelRead.optional(),      // only on sessions with input.target_level
  screen_report: ScreenReport.optional(),   // ai_screen sessions only
  practical: PracticalReview.optional(),   // pay-question sessions only
  answer_tags: z.array(AnswerTag).optional(),          // absent on notes written before progress tracking
});
export type Feedback = z.infer<typeof Feedback>;
export const FeedbackChained = Feedback.extend({ consistency: z.array(ConsistencyItem) });

export interface DeliveryMetrics {
  answers: Array<{ turn_idx: number; words: number; seconds: number; estimated: boolean; flag: "long" | "short" | null }>;
  talk_ratio: number;                // user words / all words
  candidate_interruptions: number | null; // browser only
  interruptions_both_directions: number | null; // from Phonic analysis, if present
  hedges: Record<string, number>;    // "kind of", "sort of", "I guess", "you know", "basically"
  call_minutes: number | null;
  speech?: SpeechStats | null;       // um/uh and pace (server/speech.ts); absent on older sessions
}
export interface SpeechStats {
  fillers_unreliable?: boolean;      // uploaded recordings: the transcriber drops um/uh, so counts are not shown
  fillers: Record<string, number>;   // "um", "uh", "erm" counts (lower bound: ASR may drop some)
  fillers_per_min: number | null;    // null under 60 s of timed speech
  wpm_median: number | null;         // null with < 3 qualifying turns
  user_speaking_sec: number;
}

// ---------- Feedback run metadata (persisted as feedback.meta.json) ----------
export interface FeedbackMeta {
  removed_count: number;      // items dropped by the verbatim checks in the attempt that was kept
  generated_at: string;       // ISO UTC, set when feedback.json is written
  career_checked: boolean;    // career history was actually read (setting on AND file present)
  chain_checked?: boolean;    // consistency vs the earlier round was checked
}

// ---------- Background job progress (docs/plans/live-progress.md) ----------
export type JobKind = "plan" | "finish" | "drill_compare" | "debrief" | "rep_review" | "real_import" | "real_notes";
export type JobStepState = "pending" | "active" | "done" | "error";
export interface JobStep {
  key: string;
  label: string;
  state: JobStepState;
  started_at: string | null;
  ended_at: string | null;
  detail?: string | null;
}
export interface JobProgress {
  run_id: string;
  kind: JobKind;
  state: "running" | "done" | "error";
  started_at: string;
  ended_at: string | null;
  steps: JobStep[];
  live: string | null;
}
// ---------- Question labels for improvements (from plan.json) ----------
export interface QuestionRef {
  id: string;                 // "q2"
  label: string;              // feedback.questionLabel(plan, id)
  priority: "core" | "optional";
}

// ---------- Phone line: "I call the interviewer" (docs/plans/phone-in.md) ----------
export interface CallInInfo {
  state: "armed" | "on_call" | "ended" | "expired" | "disarmed" | "error";
  armed_at: string;
  expires_at: string;
  disarmed_at: string | null;
  watch_until: string;
  prompt_sha256: string;
  include_background: boolean;
  matched_by: "prompt" | "welcome_window" | null;
  caller_hint: string | null;
  caller_match: "match" | "mismatch" | "unknown" | null;
  attempts: string[];
  message: string | null;
}
export interface PhoneLine {
  state: "idle" | "armed" | "unknown" | "no_number";
  number_e164: string | null;        // the Phonic business line (not the user's own number)
  number_display: string | null;
  armed_session_id: string | null;
}
export interface InboundStatus {
  state: CallInInfo["state"] | "idle";
  expires_at: string | null;
  server_now: string;
  conversation_id: string | null;
  started_at: string | null;
  caller_hint: string | null;
  caller_match: CallInInfo["caller_match"];
  pending_signal: boolean;
  message: string | null;
  line: PhoneLine["state"];
}
export interface ArmInboundRequest { include_background: boolean }

// ---------- Call recording (docs/plans/audio.md) ----------
export type AudioState = "pending" | "saved" | "failed" | "unavailable";
export interface SessionAudio {
  state: AudioState;
  file: "audio.m4a" | "audio.wav" | null;   // in data/sessions/<id>/; null unless saved
  bytes: number | null;                     // size of `file`
  duration_ms: number | null;               // from the WAV header (before any transcode)
  t0: string | null;                        // ISO instant of recording position 0; null = saved but not linked to turns
  saved_at: string | null;
  message: string | null;                   // user-facing reason for failed/unavailable; never a URL
}

// ---------- Re-take drills (docs/plans/drills.md) ----------
export const DRILL_MAX_ATTEMPTS = 3;          // started re-takes per target_key per parent
export const DRILL_SHOWN_MIN = 4;             // green room + timer only
export const DRILL_MAX_SEC = 300;             // max_conversation_duration_sec (5 min ≈ $0.35 at $0.07/min)

export const DrillSource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("improvement"), index: z.number().int().min(0) }),
  z.object({ kind: z.literal("question"), question_id: z.string().regex(/^q\d{1,2}$/) }),
  z.object({ kind: z.literal("debrief"), index: z.number().int().min(0) }),   // feature 8b: a debrief question
]);
export type DrillSource = z.infer<typeof DrillSource>;

export const DrillSpec = z.object({
  parent_id: z.string().regex(SESSION_ID_RE),
  source: DrillSource,
  target_key: z.string(),                        // "q:q3" (planned question) | "t:21" (improvement with question_id null) | "d:2" (debrief question index)
  label: z.string(),                             // questionLabel(plan, id), else "Answer at mm:ss"
  question_id: z.string().nullable(),            // parent plan id; null for a follow-up with no governing question
  question_text: z.string(),                     // what the interviewer re-asks
  question_origin: z.enum(["plan", "follow_up"]),
  parent_question: z.string().nullable(),        // follow_up origin: the planned question it came under
  case_setup: z.string().nullable(),             // case rounds, stage other than q1: the parent's q1 text
  intent: z.string(),                            // parent PlanQuestion.intent, "" when none
  improvement: z.object({                        // local only: never in the Phonic prompt
    problem: z.string(), change: z.string(), better_outline: z.array(z.string()),
  }).nullable(),
  source_turn_idxs: z.array(z.number().int()).min(1).max(4), // parent Candidate turns of the first answer
});
export type DrillSpec = z.infer<typeof DrillSpec>;

// LLM output of the compare pass (blind: A/B in random order). No .default() and no .max() here; code caps.
const DrillMet = z.enum(["yes", "partly", "no"]);
export const DrillCompareOutput = z.object({
  answered: z.object({ a: z.boolean(), b: z.boolean() }),
  target_met: z.object({ a: DrillMet, b: DrillMet }),
  deltas: z.array(z.object({
    aspect: z.string(),                          // 2–5 words
    favours: z.enum(["A", "B", "neither"]),
    a_note: z.string(), b_note: z.string(),      // <= 15 words each
    a_turn: z.number().int().nullable(), a_quote: z.string(),   // n from "[A n]" in the prompt (local number)
    b_turn: z.number().int().nullable(), b_quote: z.string(),   // n from "[B n]"
  })),
  missing: z.object({ a: z.array(z.string()), b: z.array(z.string()) }),
});
export type DrillCompareOutput = z.infer<typeof DrillCompareOutput>;

export const DrillVerdict = z.enum(["improved", "partly", "same", "worse", "not_answered"]);
export type DrillVerdict = z.infer<typeof DrillVerdict>;
export const DrillDelta = z.object({
  aspect: z.string(),
  direction: z.enum(["better", "same", "worse"]),                                  // re-take vs first answer
  before_note: z.string(),                                                         // "" when its quote failed the check
  after_note: z.string(),
  before: z.object({ turn_idx: z.number().int(), quote: z.string() }).nullable(),  // parent Turn.idx, verified
  after: z.object({ turn_idx: z.number().int(), quote: z.string() }).nullable(),   // drill Turn.idx, verified
});
export type DrillDelta = z.infer<typeof DrillDelta>;
export const AnswerStats = z.object({
  turn_idxs: z.array(z.number().int()),          // Candidate turns counted
  words: z.number().int(),
  seconds: z.number().int(),
  estimated: z.boolean(),                        // any turn timed from word count
  fillers: z.number().int(),                     // um/uh/erm, lower bound
});
export type AnswerStats = z.infer<typeof AnswerStats>;
export const DrillResult = z.object({            // drill_result.json in the drill's folder
  generated_at: z.string(),
  verdict: DrillVerdict,
  target_met: z.object({ before: DrillMet, after: DrillMet }).nullable(),   // null when not compared (not_answered under 20 words)
  deltas: z.array(DrillDelta),                   // <= 5
  still_missing: z.array(z.string()),            // <= 3, the re-take's `missing`
  before: AnswerStats,
  after: AnswerStats,
  removed_count: z.number().int(),
  question_drift: z.boolean(),                   // the asked question kept < 30% of question_text's content words
  order: z.enum(["before_first", "after_first"]),  // how A/B were assigned (audit)
});
export type DrillResult = z.infer<typeof DrillResult>;

export interface DrillAttempt {
  id: string; created_at: string; status: SessionStatus; mode: SessionMode | null;
  attempt: number;                               // 1-based among started attempts on this target (computed on read)
  verdict: DrillVerdict | null;                  // null until compared (or compare failed)
  after_sec: number | null;
}
export interface DrillTarget {
  key: string;                                   // DrillSpec.target_key
  label: string;
  question_id: string | null;
  priority: "core" | "optional" | null;
  source: DrillSource | null;                    // what POST /drills should send; null when not drillable
  attempts: DrillAttempt[];                      // started ones, oldest first
  pending_id: string | null;                     // a created, never-started drill to continue
  blocked: "not_asked" | "cap" | "busy" | null;
}
export interface DrillOverview { parent_id: string; cap: number; targets: DrillTarget[] }
export interface DrillView {
  spec: DrillSpec;
  parent: { id: string; title: string; created_at: string; real?: boolean; real_date?: string | null } | null;  // null if deleted; real: an uploaded real interview (Gate G23)
  before_turns: Turn[];                          // parent turns: the asking turn through the last source turn (display)
  result: DrillResult | null;
  attempts: DrillAttempt[];                      // started siblings on the same target, this one included once started
}
// POST /api/sessions/:id/drills  body { source: DrillSource } -> 201 { id } (200 { id } when a pending one is reused)
//                                 409 drill_cap | drill_busy | not_drillable | parent_not_done | is_drill
// GET  /api/sessions/:id/drills                -> DrillOverview   (parent only; 409 is_drill)
// GET  /api/sessions/:id/drill                 -> DrillView       (drill only; 409 not_drill)

// ---------- Review player (docs/plans/review-player.md) ----------
export interface AskedQuestion {
  turn_idx: number;        // the interviewer turn that first asks it
  question_id: string;     // plan id, "q3"
}


// ---------- Real-interview debrief (docs/plans/competitor-features.md, feature 8) ----------
export const RealRound = z.enum(["recruiter", "hiring_manager", "behavioral", "product_sense", "technical", "ai_screen", "other"]);
export type RealRound = z.infer<typeof RealRound>;
export const DebriefSpec = z.object({
  real_round: RealRound,
  real_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  interviewer_title: z.string().max(80).nullable(),   // a title, never a name; local and Claude only, never in the Phonic prompt
  consent_at: z.string(),                             // ISO UTC: when he accepted that the recap goes to Phonic and Claude
});
export type DebriefSpec = z.infer<typeof DebriefSpec>;

// ---------- Real interviews from recordings (docs/plans/real-interview-lessons.md, Gate review) ----------
export const RealSpec = z.object({
  real_round: RealRound,
  real_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  interviewer_title: z.string().max(80).nullable(),          // a title, never a name; local and Claude only
  source: z.enum(["recording", "transcript"]),
  recording_consent_at: z.string().nullable(),               // ISO UTC; null only for source "transcript"
  claude_consent_at: z.string(),
  hide_names: z.array(z.string().min(2).max(40)).max(8),      // local only; never logged
  speakers: z.object({ mode: z.enum(["channels", "diarized", "manual"]), labels: z.array(z.string()), me: z.string().nullable() }).nullable(),
  engine: z.object({ transcriber: z.string(), model: z.string(), diarizer: z.enum(["sherpa-onnx", "channels", "none"]) }).nullable(),
});
export type RealSpec = z.infer<typeof RealSpec>;
export const RealCreate = z.object({
  jd_id: z.string().min(1).optional(), company: z.string().max(120).optional(), role: z.string().max(160).optional(),
  real_round: RealRound, real_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  interviewer_title: z.string().max(80).optional(),
  hide_names: z.array(z.string().min(2).max(40)).max(8).optional(),
  channel_split: z.boolean().optional(),
  check_against_career_history: z.boolean(),
  voice_id: VoiceId.optional(),                               // re-takes only; absent = nolan
  source: z.enum(["recording", "transcript"]).optional(),     // absent = recording
  recording_consent: z.literal(true).optional(),              // required unless source is "transcript" (checked in the handler)
  claude_consent: z.literal(true),
}).refine((v) => !!(v.jd_id || v.company?.trim()), { message: "Give a job listing or a company." });
export type RealCreate = z.infer<typeof RealCreate>;
export interface RealSpeakersView {
  mode: "channels" | "diarized" | "manual"; guess: string | null;
  from_file: boolean;                                         // phase 5: a transcript import (no audio to play)
  speakers: Array<{ label: string; name: string | null; turns: number; words: number; seconds: number;
    samples: Array<{ turn_idx: number; start_ms: number; end_ms: number; text: string }> }>;
  turns: Array<{ idx: number; label: string; start_ms: number; end_ms: number; text: string }>;
}
// POST /api/real-interviews  raw body + X-Real-Meta (base64url JSON of RealCreate) -> 201 { id }
//      (400 consent_required | bad_request · 403 bad_origin · 409 no_ffmpeg | no_transcriber | disk_full · 413 too_large · 415 bad_content_type)
// GET  /api/sessions/:id/speakers                    -> RealSpeakersView   (409 not_real | no_speakers)
// POST /api/sessions/:id/speakers { me, flips? }     -> 202 { status }     (400 bad_speaker · 409 not_real | bad_state)
export const DebriefCreate = z
  .object({
    jd_id: z.string().min(1).optional(),
    company: z.string().max(120).optional(),
    role: z.string().max(160).optional(),
    real_round: RealRound,
    real_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    interviewer_title: z.string().max(80).optional(),
    voice_id: VoiceId,
    check_against_career_history: z.boolean(),
    consent: z.literal(true),
  })
  .refine((v) => !!(v.jd_id || v.company?.trim()), { message: "Give a job listing or a company." });
export type DebriefCreate = z.infer<typeof DebriefCreate>;
export const DebriefQuestion = z.object({
  text: z.string(),                       // the question as he recalled it
  recap_turn_idx: z.number().int(),       // Candidate turn where he recalled it
  quote: z.string(),                      // verbatim span of that turn (verified)
  status: z.enum(["solid", "unsure", "weak"]),
  assessment: z.string(),                 // one sentence, based on the recap
  better_outline: z.array(z.string()),    // <= 5, numbers scrubbed
  facts_used: z.array(z.object({ fact: z.string(), source: z.enum(["transcript", "career_history"]) })),
  private: z.boolean(),                   // pay or logistics: shown to him, never passed to the planner or a re-take
});
export type DebriefQuestion = z.infer<typeof DebriefQuestion>;
export const Debrief = z.object({         // debrief.json, after the code checks
  generated_at: z.string(),
  enough_signal: z.boolean(),
  removed_count: z.number().int(),
  career_checked: z.boolean(),
  gut_read: z.string(),
  questions: z.array(DebriefQuestion),    // <= 15, in the order asked
  process_facts: z.array(z.object({ fact: z.string(), turn_idx: z.number().int(), quote: z.string() })),  // <= 8, verified
  follow_up_points: z.array(z.string()),  // <= 3
  next_round: z.object({ likely_round: RoundType.nullable(), focus: z.array(z.string()) }).nullable(),     // focus <= 3
});
export type Debrief = z.infer<typeof Debrief>;
export interface DebriefView { spec: DebriefSpec; debrief: Debrief | null; markdown: string | null }
// POST /api/debriefs  body DebriefCreate -> 201 { id }   (session is created ready with a code-built plan; no planner run)
// GET  /api/sessions/:id/debrief          -> DebriefView  (409 not_debrief)


// ---------- Generic drills (docs/plans/generic-drills.md; UI "Drills", code "rep") ----------
// A rep is a standalone one-question session (Session.rep), not tied to a past session.
// It reuses DRILL_MAX_SEC, DRILL_SHOWN_MIN, AnswerStats and DrillResult from the re-take block above.
export const REP_SET_MAX_ITEMS = 12;               // generated items kept per set (templated job items included)
export const REP_MIN_ANSWER_WORDS = 20;            // fewer Candidate words: "not_answered", never a previous take
export const REP_DAILY_SOFT_CAP = 12;              // drills started in the last 24 h before POST /api/reps wants over_cap (12 x $0.35 = $4.20 at most)
export const REP_MAX_PRIORITIES = 2;               // weak-spot competencies named per page, per mixed set and per generation
export const REP_MIX_SIZE = 3;                     // drills in a mixed set
export const REP_ITEM_ID_RE = /^(core|gen)-[a-z0-9-]{1,80}$/;
export const REP_SET_ID_RE = /^set-\d{8}-\d{6}-[0-9a-f]{4}$/;
export const RepRound = z.enum(["recruiter", "hiring_manager", "behavioral"]);
export type RepRound = z.infer<typeof RepRound>;
export const RepOrigin = z.enum(["core", "job", "background", "real"]);   // real: copied from an uploaded real interview (Gate G26)
export type RepOrigin = z.infer<typeof RepOrigin>;

export const RepItem = z.object({
  id: z.string().regex(REP_ITEM_ID_RE),
  origin: RepOrigin,
  competencies: z.array(Competency).min(1).max(2),  // the first one is the drill's one priority
  round: RepRound,                                 // rubric for check/compare and the persona title
  label: z.string(),                               // 2–6 words, for lists
  text: z.string(),                                // spoken question, <= 40 words, at most one "?"
  intent: z.string(),                              // "Topic: what a strong answer shows"
  follow_ups: z.array(z.string()).min(1).max(3),
  alternate: z.string().nullable(),
  anchor: z.string().nullable(),                   // generated only: verbatim JD / resume / career phrase (local only, never to Phonic)
  keywords: z.array(z.string()).max(5),            // speech-recognition hints (sent to Phonic)
});
export type RepItem = z.infer<typeof RepItem>;
export const RepSet = z.object({
  id: z.string().regex(REP_SET_ID_RE),
  created_at: z.string(),
  jd_id: z.string().nullable(), company: z.string().nullable(), role: z.string().nullable(),
  resume_id: z.string().regex(RESUME_ID_RE).nullable(), resume_label: z.string().nullable(),
  used_career_history: z.boolean(),
  items: z.array(RepItem),
  dropped: z.number().int(),                       // generated items removed by the checks
  source_session_id: z.string().regex(SESSION_ID_RE).optional(),   // origin "real" sets: the real interview they came from (one set per session)
});
export type RepSet = z.infer<typeof RepSet>;
export const RepLibraryFile = z.object({ version: z.literal(1), sets: z.array(RepSet) });   // data/reps/library.json
export type RepLibraryFile = z.infer<typeof RepLibraryFile>;

// LLM output of set generation. Lenient on purpose (no enums, no .min()/.max()): code checks and caps.
export const RepSetOutput = z.object({
  items: z.array(z.object({
    origin: z.string(), competencies: z.array(z.string()), round: z.string(),
    label: z.string(), text: z.string(), intent: z.string(),
    follow_ups: z.array(z.string()), alternate: z.string().nullable(),
    anchor: z.string(), keywords: z.array(z.string()),
  })),
});
export type RepSetOutput = z.infer<typeof RepSetOutput>;
export const RepSetRequest = z.object({
  jd_id: z.string().min(1).optional(),
  resume_id: z.string().regex(RESUME_ID_RE).optional(),
  use_career_history: z.boolean(),
}).refine((v) => !!(v.jd_id || v.resume_id || v.use_career_history), { message: "Pick a job listing, a resume, or your career history." });
export type RepSetRequest = z.infer<typeof RepSetRequest>;
export const RepCreate = z.object({
  item_id: z.string().regex(REP_ITEM_ID_RE),
  voice_id: VoiceId,
  pace: Pace.optional(),                           // speech speed only, browser calls; absent = normal (Gate 6)
  over_cap: z.boolean().optional(),                // true = he confirmed going past REP_DAILY_SOFT_CAP (Gate 15)
});
export type RepCreate = z.infer<typeof RepCreate>;

export const RepSpec = z.object({                  // session.rep: a snapshot taken at creation, never changed
  item_id: z.string().regex(REP_ITEM_ID_RE),
  set_id: z.string().regex(REP_SET_ID_RE).nullable(),
  origin: RepOrigin,
  competencies: z.array(Competency).min(1).max(2),
  label: z.string(),
  question_text: z.string(),                       // as asked (templated company already filled in)
  intent: z.string(),
  question_sha: z.string(),                        // sha256 of normalizeForMatch(question_text); "same drill" = item_id + sha
});
export type RepSpec = z.infer<typeof RepSpec>;

// LLM output of a first-take check (one answer). No caps here; code caps.
export const RepCheckOutput = z.object({
  answered: z.boolean(),
  target_met: DrillMet,
  points: z.array(z.object({
    kind: z.enum(["strength", "missing"]),
    aspect: z.string(), note: z.string(),          // aspect 2–5 words; note <= 15 words
    turn: z.number().int().nullable(), quote: z.string(),   // n from "[A n]"; "" when none
  })),
  missing: z.array(z.string()),
});
export type RepCheckOutput = z.infer<typeof RepCheckOutput>;
export const RepPoint = z.object({
  kind: z.enum(["strength", "missing"]),
  aspect: z.string(), note: z.string(),
  quote: z.object({ turn_idx: z.number().int(), quote: z.string() }).nullable(),   // verified; a kept strength always has one
});
export type RepPoint = z.infer<typeof RepPoint>;
export const RepResult = z.object({               // rep_result.json in the rep's folder
  generated_at: z.string(),
  mode: z.enum(["check", "compare", "not_answered"]),
  answer: AnswerStats,                             // this take
  question_drift: z.boolean(),
  check: z.object({                                // mode "check" (first take) only
    target_met: DrillMet, points: z.array(RepPoint), still_missing: z.array(z.string()), removed_count: z.number().int(),
  }).nullable(),
  compare: DrillResult.nullable(),                 // mode "compare" only: before = previous take, after = this take
  compared_with: z.string().regex(SESSION_ID_RE).nullable(),
});
export type RepResult = z.infer<typeof RepResult>;

export interface RepTake {
  id: string; created_at: string; status: SessionStatus; mode: SessionMode | null;
  result: RepResult["mode"] | null;               // null until reviewed
  verdict: DrillVerdict | null;                    // compare takes only
  target_met: "yes" | "partly" | "no" | null;      // check.target_met, or compare.target_met.after
  seconds: number | null;                          // answer.seconds
}
export interface RepItemView {
  item: RepItem;                                   // text with the company filled in
  set_id: string | null;
  takes: RepTake[];                                // started takes of the current wording (item_id + question_sha), oldest first
  pending_id: string | null;                       // created, never started
  busy: boolean;                                   // a take is live, wrapping_up or analyzing
}
export interface RepSuggestion {
  competency: Competency;
  basis: "to_fix" | "not_observed";
  sessions: number; to_fix: number; praised: number;   // over the last 12 counted, tagged interview sessions
  item_id: string | null;                          // null when no library item carries the competency
}
export interface RepOverview {
  competencies: CompetencyInfo[];
  core: RepItemView[];
  sets: Array<{ set: Omit<RepSet, "items">; items: RepItemView[] }>;   // newest first
  suggestions: RepSuggestion[];                    // at most REP_MAX_PRIORITIES, weakest first; [] with no counted session
  mix: { item_ids: string[]; competencies: Competency[] } | null;      // a mixed set; null until two skills each have a finished take (Gate 11)
  today: { started: number; cap: number };         // drills started in the last 24 h; cap = REP_DAILY_SOFT_CAP
  generating: { state: "idle" | "running" | "error"; started_at: string | null; message: string | null };
  recent: Array<RepTake & { item_id: string; label: string }>;          // last 10 takes, newest first
}
export interface RepView {
  spec: RepSpec;
  in_library: boolean;                             // false when its set was deleted ("Again" hidden)
  result: RepResult | null;
  previous: { id: string; created_at: string; turns: Turn[] } | null;  // compared_with when done, else the current candidate
  takes: RepTake[];                                // started takes of this wording, this one included once started
  relation: "first" | "same_question" | "new_question";                // Gate 13; computed on read
  transfer_from: { id: string; label: string; created_at: string; target_met: "yes" | "partly" | "no" | null } | null;   // relation "new_question" only
  focus: string | null;                            // the previous take's first still-missing point; shown locally before a repeat, never sent anywhere
  another_item_id: string | null;                  // a different library item with the same first competency; null when none
}
// GET    /api/reps                          -> RepOverview
// GET    /api/reps/generating               -> RepOverview["generating"]   (cheap; polled while a set is building)
// POST   /api/reps/sets  body RepSetRequest -> 202 { set_id }  (409 rep_generating; 400 bad_request)
// DELETE /api/reps/sets/:setId              -> { ok: true }    (library entry only; takes stay)
// POST   /api/reps       body RepCreate     -> 201 { id } | 200 { id } (pending reused); 409 rep_busy | rep_daily_cap; 404 no_item
// GET    /api/sessions/:id/rep              -> RepView         (409 not_rep)


// ---------- Phonic clean-up (docs/plans/pay-rehearsal.md Gate 10–20) ----------
export interface PhonicCleanup {
  state: "waiting" | "deleting" | "deleted" | "held" | "failed";
  trigger: "auto" | "manual" | "session_delete";
  reason: "no_transcript" | "audio_not_saved" | "call_active" | "not_matched" | "phonic_error" | null;   // held and failed only
  verified: boolean;          // every deleted conversation answered 404 afterwards
  audio_kept: boolean;        // a local recording was saved before the delete
  conversations: number;      // Phonic conversations found for this session (reconnects and dropped dial-ins included)
  attempts: number;
  at: string | null;          // ISO UTC of the last state change
  message: string | null;     // user-facing, from a fixed list; never a URL or an id
}

// ---------- Session ----------
export interface Session {
  id: string;
  created_at: string;
  updated_at: string;
  input: SetupInput;
  title: string;                     // e.g. "Acme Analytics · Senior PM, Platform · Hiring manager"
  status: SessionStatus;
  error: { stage: ErrorStage; message: string } | null;
  mode: SessionMode | null;
  conversation_id: string | null;
  started_at: string | null;
  ended_at: string | null;
  plan_summary: PlanSummary | null;
  outcome: Feedback["overall"]["outcome"] | null;
  transcript_source: "phonic" | "client" | "upload" | null;
  phonic_deleted: boolean;
  call_in?: CallInInfo | null;       // absent/null on sessions that never used the phone line
  audio?: SessionAudio | null;       // absent on sessions from before audio.md; null after "Delete recording"
  drill?: DrillSpec | null;          // absent/null = interview; set once at creation, never changed
  debrief?: DebriefSpec | null;      // absent/null = not a debrief; set once at creation
  real?: RealSpec | null;            // absent/null = not an uploaded real interview; set once at creation
  phonic_cleanup?: PhonicCleanup | null;   // absent on sessions the clean-up core never touched
  rep?: RepSpec | null;             // absent/null = not a generic drill; set once at creation, never changed
}
export interface SessionListItem {
  id: string; title: string; created_at: string; status: SessionStatus;
  mode: SessionMode | null; outcome: Session["outcome"];
  follow_up_of?: string | null;
  drill_of?: string | null;          // parent session id for re-take drills
  debrief?: boolean;                 // true for real-interview debrief sessions
  real?: boolean;                    // true for uploaded real interviews (Session.real)
  real_source?: "transcript";        // phase 5: set only for an imported transcript (absent = a recording)
  real_date?: string | null;         // from real or debrief
  rep_item?: string | null;          // RepSpec.item_id for generic drills
}
export interface SessionDetail {
  session: Session;
  feedback_markdown: string | null;   // kept: export + legacy fallback
  transcript: Turn[] | null;          // chosen by session.transcript_source; old fallback otherwise
  feedback: Feedback | null;          // feedback.json after Feedback.safeParse; null if missing or invalid
  delivery: DeliveryMetrics | null;   // delivery.json, else recomputed on read; null without transcript or plan
  feedback_meta: FeedbackMeta | null; // null for sessions written before this change
  questions: QuestionRef[] | null;    // non-null only when feedback and plan.json exist
  basis: Plan["basis"] | null;        // same condition as `questions`
  chain?: { parent: ChainRef | null; children: ChainRef[] };
  job?: JobProgress | null;    // set for planning, analyzing and error sessions; null or absent otherwise
  asked?: AskedQuestion[] | null;   // planned questions in the order first asked; same condition as `questions`
}

// ---------- Progress (GET /api/progress; derived on read, never stored) ----------
// praised: praised > 0, to_fix = 0 · mixed: both > 0 · to_fix: praised = 0, to_fix > 0 · none: both 0
export type CompetencySignal = "praised" | "mixed" | "to_fix" | "none";
export interface CompetencyInfo { id: Competency; label: string; blurb: string }
export interface CompetencyObs {
  id: Competency;
  signal: CompetencySignal;
  answers: number;                 // answer turns tagged with this competency
  praised: number;                 // of those, turns with a went_well item
  to_fix: number;                  // of those, turns with an improvements or gaps item
}
export interface ProgressDelivery {
  answers: number;                 // delivery.answers.length
  median_answer_sec: number | null;
  long_answers: number;            // flag === "long" (over 2:30)
  estimated: boolean;              // any answer length estimated from words
  talk_ratio: number | null;       // 0..1; null with no answers
  fillers_total: number | null;    // um + uh + erm, a lower bound; null without speech stats
  fillers_per_min: number | null;  // null under 60 s of timed speech
  wpm_median: number | null;       // null with < 3 qualifying turns
  call_minutes: number | null;
}
export interface ProgressSession {
  id: string; created_at: string; title: string;
  job_key: string; job_label: string;
  round: RoundType;
  outcome: Session["outcome"];
  enough_signal: boolean;          // feedback.enough_signal; false without parseable feedback
  tagged: boolean;                 // feedback.answer_tags present
  competencies: CompetencyObs[];   // observed ones only, in CompetencyInfo order; [] when untagged or short
  unplaced_gaps: number;           // gaps with turn_idx null (counted per session, never scored)
  delivery: ProgressDelivery | null;
  story_keys: string[];            // ProgressStory.key values used in this session
}
export interface ProgressStory {
  key: string;                     // opaque, stable for one payload only
  label: string;                   // most recent wording
  other_labels: string[];          // earlier wordings merged into this story
  uses: Array<{ session_id: string; turn_idx: number }>;
  session_count: number;
  job_count: number;
  competencies: Competency[];      // union over its tagged uses
  word_for_word: number;           // sessions that opened it with the same 20 words (0 = none, else >= 2); no text
}
export interface ProgressJob { key: string; label: string; session_ids: string[] }   // ids oldest first; filter options only
export interface ProgressPayload {
  built_at: string;
  competencies: CompetencyInfo[];  // fixed order; the web takes labels from here (no mirror)
  sessions: ProgressSession[];     // oldest first; finished interview sessions only
  jobs: ProgressJob[];             // most recent activity first
  stories: ProgressStory[];        // session_count desc, then most recent use
  view?: "practice" | "real";      // absent = practice
  repeated_questions?: RepeatedQuestion[];   // real view only
}
export interface RepeatedQuestion { text: string; count: number; jobs: number; session_ids: string[] }
// GET  /api/progress?view=real                       -> ProgressPayload (real sessions only, plus repeated_questions)
// POST /api/reps/from-real { session_id, question_ids? } -> 201 { set_id, added, skipped }  (409 not_real | not_done | no_items); with question_ids, those items are replaced and the set keeps the rest

// ---------- Route payloads ----------
export interface ApiError { error: { code: string; message: string } }
// GET  /api/sources/jds?q=&raw=0|1            -> JdListItem[]
// GET  /api/sources/jd?id=                     -> JdDetail
// GET  /api/sources/prep-docs                  -> PrepDocItem[]
// GET  /api/config                             -> AppConfigPublic
// POST /api/sessions        body SetupInput    -> { id: string }
// GET  /api/sessions                           -> SessionListItem[]
// GET  /api/sessions/:id                       -> SessionDetail
// DELETE /api/sessions/:id[?keep_on_phonic=1]  -> { ok: true }   (409 phonic_delete_failed | phonic_not_matched | cleanup_busy for an auto-delete session; keep_on_phonic=1 deletes here only)
// POST /api/sessions/:id/plan                  -> 202 { status }      (background planner)
// GET  /api/sessions/:id/plan                  -> Plan                ("peek")
// POST /api/sessions/:id/start-web             -> StartWebResponse    (status -> live, mode web)
// POST /api/sessions/:id/token                 -> { token: string }   (only while live)
// POST /api/sessions/:id/web-conversation  body { conversation_id } -> { ok: true }
// PUT  /api/sessions/:id/client-transcript body ClientTranscriptPayload -> { ok: true }
// POST /api/sessions/:id/call-me               -> { conversation_id } (dry run first; status -> live, mode call_me)
// POST /api/sessions/:id/cancel-call           -> { ok: true }
// GET  /api/sessions/:id/call-status           -> CallStatus
// POST /api/sessions/:id/finish                -> 202 { status }      (transcript, then feedback; idempotent)
// POST /api/sessions/:id/feedback/retry        -> 202 { status }
// DELETE /api/sessions/:id/phonic-data[?without_audio=1] -> { ok: true }   (409 audio_not_saved | no_transcript | not_matched | call_active | cleanup_busy; confirmation continues in session.phonic_cleanup)
// GET  /api/sources/resumes                   -> ResumeItem[]
// GET  /api/sources/profile                   -> ProfileSources
// GET  /api/chain-candidates?jd_id=&company=  -> ChainCandidate[]   (same job only)
// GET    /api/sessions/:id/audio                 -> recording bytes (Range -> 206; 404 no_audio; 416 bad_range)
// POST   /api/sessions/:id/audio/fetch           -> 202 { audio: SessionAudio }   (copy from Phonic; idempotent)
// DELETE /api/sessions/:id/audio                 -> { ok: true }                  (local file only)
// GET  /api/progress                           -> ProgressPayload    (derived on read; writes nothing)
// GET  /api/phone/line                         -> PhoneLine
// POST /api/sessions/:id/arm-inbound body ArmInboundRequest -> InboundStatus
// POST /api/sessions/:id/extend-inbound        -> InboundStatus
// POST /api/phone/disarm                       -> PhoneLine
// GET  /api/sessions/:id/inbound-status        -> InboundStatus
export interface AppConfigPublic {
  candidate_name: string;
  phone_enabled: boolean;            // MY_PHONE_NUMBER set and valid
  phone_hint: string | null;         // last two digits only, e.g. "••34"
  career_history_available: boolean;
}
export interface StartWebResponse {
  token: string;
  ws_url: string;                    // PHONIC_WS_URL (client appends ?session_token=)
  config: Record<string, unknown>;   // the full WS `config` message, type:"config" included
  time_checks: TimeCheck[];
  length_min: number;
}
export interface CallStatus { ended: boolean; ended_by: string | null }
