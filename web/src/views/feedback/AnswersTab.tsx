// Notes page Answers tab (ui-overhaul.md §7.3, R8): one divider row per asked question (glance: note-count chips and
// length vs the 2:30 guide; summary: the top fix), and the answer Sheet (`?answer=<n>`) with its notes, one "Show
// detail" disclosure, and quiet "Re-take this answer" / "Play this answer". Grouping is review/answers.ts.
import { Play, RotateCcw } from "lucide-react";
import type { ChainRef, Feedback, QuestionRef, Session } from "../../../../server/types.ts";
import ListRow, { ListRows } from "../../components/ListRow.tsx";
import Sheet from "../../components/Sheet.tsx";
import { go } from "../../util.ts";
import { fmtLen, LONG_SEC, plural } from "./derive.ts";
import { AddAllWeak, AddToDrillsButton } from "./RealDrills.tsx";
import { weakQuestionIds } from "./real.ts";
import { Shape } from "./player/Timeline.tsx";
import { retakeState, targetForImprovement, targetForQuestion } from "./review/answers.ts";
import type { AnswerGroup } from "./review/answers.ts";
import type { NoteRef, NoteType } from "./review/model.ts";
import { NOTE_TYPES } from "./review/model.ts";
import RedoButton from "./retake/RedoButton.tsx";
import { BLOCK_REASON } from "./retake/RetakeSection.tsx";
import type { OverviewState } from "./retake/RetakeSection.tsx";
import {
  AccuracyItem, ConsistencyItem, GapItem, ImprovementDetail, ImprovementItem, KIND_PILL, WentWellItem,
} from "./sections.tsx";

const TYPE_WORD: Record<NoteType, [string, string]> = {
  good: ["went well", "went well"],
  gap: ["gap", "gaps"],
  improve: ["thing to improve", "things to improve"],
  accuracy: ["accuracy note", "accuracy notes"],
};

/** Up to four note-count chips (categorical, R12: not status pills), each with a number and words for screen readers. */
export function NoteChips({ counts }: { counts: Record<NoteType, number> }) {
  const types = NOTE_TYPES.filter((t) => counts[t] > 0);
  if (!types.length) return null;
  const sr = types.map((t) => `${counts[t]} ${TYPE_WORD[t][counts[t] === 1 ? 0 : 1]}`).join(", ");
  return (
    <span className="fb-nchips">
      <span className="sr-only">{sr}</span>
      {types.map((t) => (
        <span key={t} className={`fb-nchip fb-nchip--${t}`} aria-hidden="true"><Shape type={t} />{counts[t]}</span>
      ))}
    </span>
  );
}

/** Length against the 2:30 guide (R13): plain text, "over 2:30" when it runs long. */
export function AnswerLength({ g }: { g: AnswerGroup }) {
  if (g.seconds === null) return null;
  const len = `${g.estimated ? "~" : ""}${fmtLen(g.seconds)}`;
  return (
    <span className={`fb-alen${g.long ? " is-long" : ""}`} title={`Guide: under ${fmtLen(LONG_SEC)}`}>
      {len}{g.long ? ` · over ${fmtLen(LONG_SEC)}` : ""}
    </span>
  );
}

/** `drills` is set only for a real interview with notes (G26): it adds the "Add all weak" action above the list. */
export function AnswersList({ groups, openN, onOpen, drills }: {
  groups: AnswerGroup[]; openN: number | null; onOpen: (n: number) => void; drills?: { session: Session; fb: Feedback };
}) {
  return (
    <>
      {drills && drills.fb.enough_signal && <AddAllWeak sessionId={drills.session.id} questionIds={weakQuestionIds(groups)} />}
      <ListRows label="Answers by question" className="fb-answers">
        {groups.map((g) => (
          <ListRow
            key={g.n}
            onClick={() => onOpen(g.n)}
            selected={openN === g.n}
            leading={<span className="fb-qn">{g.qLabel}</span>}
            title={g.question}
            subtitle={g.topFix ?? undefined}
            meta={<><NoteChips counts={g.counts} /><AnswerLength g={g} /></>}
          />
        ))}
      </ListRows>
    </>
  );
}

// ---------- the answer Sheet ----------

function NoteBlock({ note, fb, questions, parent }: { note: NoteRef; fb: Feedback; questions: QuestionRef[] | null; parent: ChainRef | null }) {
  let label = "";
  let body: React.ReactNode = null;
  if (note.source === "went_well") {
    label = "Went well";
    body = <WentWellItem w={fb.went_well[note.index]} />;
  } else if (note.source === "gaps") {
    const g = fb.gaps[note.index];
    label = `Gap · ${g.status === "weak" ? "Weak" : "Not shown"}`;
    body = <GapItem g={g} />;
  } else if (note.source === "improvements") {
    label = "Improve";
    body = <ImprovementItem fb={fb} i={note.index} questions={questions} compact />;
  } else if (note.source === "accuracy") {
    const a = fb.accuracy[note.index];
    label = `Accuracy · ${KIND_PILL[a.kind].label}`;
    body = <AccuracyItem a={a} />;
  } else {
    const c = fb.consistency![note.index];
    label = `Consistency · ${c.kind === "contradicts" ? "Contradicts" : "Shifted"}`;
    body = <ConsistencyItem c={c} parent={parent} />;
  }
  const outline = note.type === "accuracy" && note.accKind !== "contradicts_record";
  return (
    <article className={`fb-snote rp-note--${note.type}`} aria-label={label}>
      <p className="fb-snote-type"><Shape type={note.type} outline={outline} />{label}</p>
      {body}
    </article>
  );
}

function RetakeAction({ session, g, fb, overview }: { session: Session; g: AnswerGroup; fb: Feedback; overview: OverviewState }) {
  if (!fb.enough_signal) return null;
  const top = g.improvements[0];
  const im = top !== undefined ? fb.improvements[top] : null;
  if (overview.data === undefined) return null;
  const real = !!session.real;
  if (overview.data === null) {
    return im ? <RedoButton parentId={session.id} source={{ kind: "improvement", index: top! }} label="Re-take this answer" real={real} /> : null;
  }
  const t = targetForQuestion(overview.data, g.questionId) ?? targetForImprovement(overview.data, im);
  const st = retakeState(t);
  if (st.kind === "start") return <RedoButton parentId={session.id} source={st.source} label="Re-take this answer" real={real} />;
  if (st.kind === "continue") {
    return (
      <button type="button" className="btn btn-quiet" onClick={() => go(`/s/${st.id}`)}>
        <RotateCcw size={14} aria-hidden="true" /> Continue re-take
      </button>
    );
  }
  if (st.kind === "blocked" && st.reason) {
    const why = BLOCK_REASON[st.reason];
    return st.liveId ? <a className="fb-muted" href={`#/s/${st.liveId}`}>{why}</a> : <span className="fb-muted">Re-take: {why}</span>;
  }
  return null;
}

export function AnswerSheet({ group, onClose, fb, notes, questions, session, parent, overview, canPlay, onPlay }: {
  group: AnswerGroup | null;
  onClose: () => void;
  fb: Feedback | null;
  notes: NoteRef[];
  questions: QuestionRef[] | null;
  session: Session;
  parent: ChainRef | null;
  overview: OverviewState;
  canPlay: (turnIdx: number) => boolean;
  onPlay: (g: AnswerGroup) => void;
}) {
  const g = group;
  const byId = new Map(notes.map((n) => [n.id, n]));
  const playTurn = g ? g.answerTurns[0] ?? g.askTurn : null;
  const linked = playTurn !== null && canPlay(playTurn);
  const actions = g ? (
    <div className="fb-sheet-actions">
      {fb && <RetakeAction session={session} g={g} fb={fb} overview={overview} />}
      <button type="button" className="btn btn-quiet" onClick={() => onPlay(g)}>
        <Play size={14} aria-hidden="true" /> {linked ? "Play this answer" : "Show in transcript"}
      </button>
    </div>
  ) : undefined;
  // G26: a real interview's answer can go to the drills; the Phonic notice is visible beside the button (R7).
  const footer = g && session.real && fb?.enough_signal ? (
    <div className="fb-sheet-foot">
      <AddToDrillsButton key={g.questionId} sessionId={session.id} questionId={g.questionId} />
      {actions}
    </div>
  ) : actions;
  return (
    <Sheet open={!!g} onClose={onClose} title={g ? `${g.qLabel} · ${g.question}` : "Answer"} footer={footer} className="fb-sheet">
      {g && (
        <div className="fb-sheet-body">
          <p className="fb-sheet-facts">
            {g.priority && <span>{g.priority === "core" ? "Core question" : "Optional question"}</span>}
            {g.seconds !== null && <span><AnswerLength g={g} /></span>}
            {g.answerTurns.length > 1 && <span>{plural(g.answerTurns.length, "answer turn")}</span>}
          </p>
          {fb && g.noteIds.length > 0 ? (
            <>
              <div className="fb-snotes">
                {g.noteIds.map((id) => {
                  const n = byId.get(id);
                  return n ? <NoteBlock key={id} note={n} fb={fb} questions={questions} parent={parent} /> : null;
                })}
              </div>
              <ImprovementDetail fb={fb} indexes={g.improvements} />
            </>
          ) : (
            <p className="fb-muted">No notes on this answer.</p>
          )}
        </div>
      )}
    </Sheet>
  );
}
