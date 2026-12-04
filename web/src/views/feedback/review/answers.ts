// Notes page model for the five page tabs and the Answers tab (ui-overhaul.md §7.3). Pure: types, model.ts and
// derive.ts only, so feedback/check-answers.ts runs it in Node.
import type { AskedQuestion, DeliveryMetrics, DrillOverview, DrillSource, DrillTarget, Feedback, QuestionRef, Turn } from "../../../../../server/types.ts";
import { LONG_SEC } from "../derive.ts";
import { noteOrder, tickLabel } from "./model.ts";
import type { NoteRef, NoteType } from "./model.ts";

// ---------- page tabs ----------

export type NotesTab = "summary" | "answers" | "delivery" | "recording";
export const NOTES_TAB_LABEL: Record<NotesTab, string> = {
  summary: "Summary", answers: "Answers", delivery: "Delivery", recording: "Recording",
};

/** Visible tabs in page order: Summary always; Answers with an asked question; Delivery with delivery stats;
 *  Recording with a transcript; Prep when the prep-notes panel would render. */
export function notesTabKeys(i: { answers: number; delivery: boolean; transcript: boolean }): NotesTab[] {
  const out: NotesTab[] = ["summary"];
  if (i.answers > 0) out.push("answers");
  if (i.delivery) out.push("delivery");
  if (i.transcript) out.push("recording");
  return out;
}

// ---------- answers: one group per asked planned question ----------

export interface AnswerGroup {
  n: number;                          // 1-based position in asked order (the ?answer= value)
  questionId: string;                 // plan id, "q3"
  qLabel: string;                     // "Q3"
  question: string;                   // plan label, else the asking turn's text
  priority: "core" | "optional" | null;
  askTurn: number;                    // the interviewer turn that asks it
  answerTurns: number[];              // your turns in the span, transcript order
  seconds: number | null;             // summed delivery answer length in the span; null when none was measured
  estimated: boolean;                 // any of those lengths estimated from words
  long: boolean;                      // seconds over LONG_SEC (the 2:30 guide)
  counts: Record<NoteType, number>;
  noteIds: string[];                  // notes on this answer, in inline order
  improvements: number[];             // fb.improvements indexes on this answer, in order
  topFix: string | null;              // the first improvement's problem
}

const emptyCounts = (): Record<NoteType, number> => ({ good: 0, gap: 0, improve: 0, accuracy: 0 });

/** Groups the transcript by asked question: a span runs from the asking turn up to the next asked question's turn.
 *  An improvement with a question_id goes to that question's group; every other note goes by its turn. Notes with
 *  no turn, or before the first asked question, belong to no group (they stay in the Recording tab). */
export function groupAnswers(i: {
  turns: Turn[] | null;
  asked: AskedQuestion[] | null | undefined;
  notes: NoteRef[];
  fb: Feedback | null;
  delivery: DeliveryMetrics | null;
  questions: QuestionRef[] | null;
}): AnswerGroup[] {
  const turns = i.turns ?? [];
  const pos = new Map(turns.map((t, k) => [t.idx, k]));
  const asked = (i.asked ?? []).filter((a) => pos.has(a.turn_idx));
  asked.sort((a, b) => pos.get(a.turn_idx)! - pos.get(b.turn_idx)!);
  if (!asked.length) return [];

  const starts = asked.map((a) => pos.get(a.turn_idx)!);
  const groupOfPos = (p: number): number => {
    let g = -1;
    for (let k = 0; k < starts.length; k++) if (starts[k] <= p) g = k;
    return g;
  };
  const byQuestion = new Map(asked.map((a, k) => [a.question_id, k]));

  const groups: AnswerGroup[] = asked.map((a, k) => {
    const from = starts[k];
    const to = k + 1 < starts.length ? starts[k + 1] : turns.length;
    const span = turns.slice(from, to);
    const q = i.questions?.find((x) => x.id === a.question_id) ?? null;
    const askText = turns[from]?.text.replace(/\s+/g, " ").trim() ?? "";
    return {
      n: k + 1,
      questionId: a.question_id,
      qLabel: tickLabel(a.question_id),
      question: q?.label || askText || tickLabel(a.question_id),
      priority: q?.priority ?? null,
      askTurn: a.turn_idx,
      answerTurns: span.filter((t) => t.role === "user").map((t) => t.idx),
      seconds: null, estimated: false, long: false,
      counts: emptyCounts(), noteIds: [], improvements: [], topFix: null,
    };
  });

  // lengths
  for (const ans of i.delivery?.answers ?? []) {
    const p = pos.get(ans.turn_idx);
    if (p === undefined) continue;
    const g = groupOfPos(p);
    if (g < 0) continue;
    const G = groups[g];
    G.seconds = (G.seconds ?? 0) + ans.seconds;
    if (ans.estimated) G.estimated = true;
  }
  for (const G of groups) G.long = G.seconds !== null && G.seconds > LONG_SEC;

  // notes
  const placed = new Map<number, NoteRef[]>();
  for (const n of i.notes) {
    let g = -1;
    if (n.source === "improvements") {
      const qid = i.fb?.improvements[n.index]?.question_id ?? null;
      if (qid && byQuestion.has(qid)) g = byQuestion.get(qid)!;
    }
    if (g < 0 && n.turnIdx !== null) {
      const p = pos.get(n.turnIdx);
      if (p !== undefined) g = groupOfPos(p);
    }
    if (g < 0) continue;
    const l = placed.get(g);
    if (l) l.push(n); else placed.set(g, [n]);
  }
  for (const [g, list] of placed) {
    list.sort((a, b) => (pos.get(a.turnIdx ?? -1) ?? 0) - (pos.get(b.turnIdx ?? -1) ?? 0) || noteOrder(a, b));
    const G = groups[g];
    for (const n of list) {
      G.counts[n.type] += 1;
      G.noteIds.push(n.id);
      if (n.source === "improvements") G.improvements.push(n.index);
    }
    G.improvements.sort((a, b) => a - b);
    const first = G.improvements[0];
    G.topFix = first !== undefined ? i.fb?.improvements[first]?.problem ?? null : null;
  }
  return groups;
}

// ---------- re-takes (drill overview) ----------

export type RetakeState =
  | { kind: "start"; source: DrillSource }
  | { kind: "continue"; id: string }
  | { kind: "blocked"; reason: DrillTarget["blocked"]; liveId: string | null }
  | { kind: "none" };

/** The overview target for an improvement: "q:<id>" when it names a planned question, else "t:<turn>". */
export function targetForImprovement(ov: DrillOverview | null, im: { question_id: string | null; turn_idx: number } | null | undefined): DrillTarget | null {
  if (!ov || !im) return null;
  const key = im.question_id ? `q:${im.question_id}` : `t:${im.turn_idx}`;
  return ov.targets.find((t) => t.key === key) ?? null;
}

export function targetForQuestion(ov: DrillOverview | null, questionId: string): DrillTarget | null {
  return ov?.targets.find((t) => t.key === `q:${questionId}`) ?? null;
}

/** What a re-take control should offer for one target: continue a pending drill, start one, or say why not. */
export function retakeState(t: DrillTarget | null): RetakeState {
  if (!t) return { kind: "none" };
  if (t.pending_id) return { kind: "continue", id: t.pending_id };
  if (t.blocked) {
    const live = t.attempts.find((a) => a.status === "live" || a.status === "wrapping_up" || a.status === "analyzing");
    return { kind: "blocked", reason: t.blocked, liveId: live?.id ?? null };
  }
  return t.source ? { kind: "start", source: t.source } : { kind: "none" };
}

/** The Summary tab's next step (R11): re-take the weakest answer, the first improvement. null = no card.
 *  `overview` undefined = still loading (no card yet); null = the overview failed (fall back to the improvement). */
export function weakestRetake(fb: Feedback | null, overview: DrillOverview | null | undefined): { state: RetakeState; index: number } | null {
  if (!fb || !fb.enough_signal || fb.improvements.length === 0) return null;
  if (overview === undefined) return null;
  const im = fb.improvements[0];
  if (overview === null) return { state: { kind: "start", source: { kind: "improvement", index: 0 } }, index: 0 };
  const st = retakeState(targetForImprovement(overview, im));
  if (st.kind === "start") return { state: { kind: "start", source: { kind: "improvement", index: 0 } }, index: 0 };
  if (st.kind === "continue") return { state: st, index: 0 };
  return null;
}
