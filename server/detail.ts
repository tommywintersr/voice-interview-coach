// GET /api/sessions/:id payload (feedback-ui.md §2.3). Read-only: this never writes a file.
import { askedQuestionId } from "./drill.ts";
import { computeDelivery, questionLabel } from "./feedback.ts";
import { getJob } from "./jobs.ts";
import { filterPrivateTurns } from "./handoff.ts";
import { maskAmounts } from "./pay.ts";
import { getSession, listSessions, readJsonArtifact, readTextArtifact } from "./store.ts";
import type {
  AskedQuestion, ChainRef, ClientTranscriptPayload, DeliveryMetrics, FeedbackMeta, Plan, QuestionRef, Session, SessionDetail, Turn,
} from "./types.ts";
import { Feedback as FeedbackSchema } from "./types.ts";

function turnsOrNull(t: unknown): Turn[] | null {
  return Array.isArray(t) ? (t as Turn[]) : null;
}

/** The transcript the notes cite: picked by transcript_source, else the old fallback (Phonic file, then client). */
function pickTranscript(session: Session, client: ClientTranscriptPayload | null): Turn[] | null {
  const phonicTurns = () => turnsOrNull(readJsonArtifact<Turn[]>(session.id, "transcript.json"));
  const clientTurns = () => turnsOrNull(client?.turns);
  let chosen: Turn[] | null = null;
  if (session.transcript_source === "phonic") chosen = phonicTurns();
  else if (session.transcript_source === "client") chosen = clientTurns();
  return chosen ?? phonicTurns() ?? clientTurns();
}

function sessionMinutes(s: Session): number | null {
  if (!s.started_at || !s.ended_at) return null;
  const ms = Date.parse(s.ended_at) - Date.parse(s.started_at);
  return Number.isFinite(ms) && ms > 0 ? Math.round((ms / 60000) * 10) / 10 : null;
}

function chainRef(s: Session): ChainRef {
  const plan = readJsonArtifact<Plan>(s.id, "plan.json");
  return {
    id: s.id, title: s.title, created_at: s.created_at, round: s.input.round,
    interviewer_name: plan?.interviewer?.name ?? null,
  };
}

/** Parent and children of a session; reads session.json (and plan.json for the name) only. */
function buildChain(session: Session): { parent: ChainRef | null; children: ChainRef[] } {
  const parentId = session.input.follow_up_of;
  const parentSession = parentId ? getSession(parentId) : null;
  const children: ChainRef[] = [];
  for (const li of listSessions()) {
    if (li.follow_up_of !== session.id) continue;
    const c = getSession(li.id);
    if (c) children.push(chainRef(c));
  }
  return { parent: parentSession ? chainRef(parentSession) : null, children };
}

export function buildSessionDetail(session: Session): SessionDetail {
  const id = session.id;
  const client = readJsonArtifact<ClientTranscriptPayload>(id, "transcript.client.json");
  const transcript = pickTranscript(session, client);
  const feedback_markdown = readTextArtifact(id, "feedback.md");

  const parsed = FeedbackSchema.safeParse(readJsonArtifact<unknown>(id, "feedback.json"));
  const feedback = parsed.success ? parsed.data : null;
  const plan = readJsonArtifact<Plan>(id, "plan.json");

  let delivery = readJsonArtifact<DeliveryMetrics>(id, "delivery.json");
  // Recount when the file is missing or holds zero answers (a pre-da876d0 counter could leave a false zero).
  if ((!delivery || (Array.isArray(delivery.answers) && delivery.answers.length === 0)) && transcript && plan && (feedback_markdown !== null || feedback)) {
    try {
      delivery = computeDelivery(transcript, plan, {
        candidate_interruptions: delivery?.candidate_interruptions ?? (session.mode === "web" ? (client?.interrupted_count ?? null) : null),
        interruptions_both_directions: delivery?.interruptions_both_directions ?? null,
        call_minutes: delivery?.call_minutes ?? sessionMinutes(session),
      });
    } catch {
      delivery = null;
    }
  }

  const feedback_meta = readJsonArtifact<FeedbackMeta>(id, "feedback.meta.json");

  let questions: QuestionRef[] | null = null;
  let basis: Plan["basis"] | null = null;
  if (feedback && plan && Array.isArray(plan.questions)) {
    questions = plan.questions.map((q) => ({ id: q.id, label: questionLabel(plan, q.id) ?? q.id, priority: q.priority }));
    basis = plan.basis;
  }

  // Where each planned question was first asked (review player Q ticks). Ids and turn numbers only; never throws.
  let asked: AskedQuestion[] | null = null;
  try {
    if (feedback && plan && Array.isArray(plan.questions) && transcript) {
      const seen = new Set<string>();
      asked = [];
      for (const t of transcript) {
        if (t.role !== "assistant") continue;
        const qid = askedQuestionId(t.text, plan);
        if (qid && !seen.has(qid)) { seen.add(qid); asked.push({ turn_idx: t.idx, question_id: qid }); }
      }
    }
  } catch {
    asked = null;
  }

  // G18: the job is read only when the UI can show it (planning, analyzing, error).
  const job = session.status === "planning" || session.status === "analyzing" || session.status === "error" ? getJob(id) : null;

  return {
    session, feedback_markdown, transcript: session.real ? maskRealTranscript(transcript) : transcript,
    feedback, delivery, feedback_meta, questions, basis, chain: buildChain(session), job, asked,
  };
}

/** real-interview-lessons.md G22: on an uploaded real interview, amounts in pay and logistics turns are masked on the
 *  way out. transcript.json stays raw; practice sessions are returned unchanged. Pure. */
export function maskRealTranscript(turns: Turn[] | null): Turn[] | null {
  if (!turns) return turns;
  const priv = new Set(filterPrivateTurns(turns).omitted);
  if (!priv.size) return turns;
  return turns.map((t) => (priv.has(t.idx) && typeof t.text === "string" ? { ...t, text: maskAmounts(t.text, "strict") } : t));
}
