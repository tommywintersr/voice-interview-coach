// Filterable transcript with inline note cards (review-player.md §8, Gate 14–16). One DOM node per turn and per card,
// always mounted: a filter only sets `hidden` on wrappers and data-context on the asking row (print shows everything).
import { Fragment, memo, useMemo } from "react";
import { ArrowDown, ArrowUp, CheckCircle2, Play, Square } from "lucide-react";
import type { ChainRef, DeliveryMetrics, Feedback, FeedbackMeta, Plan, QuestionRef, Session, Turn } from "../../../../../server/types.ts";
import Pill from "../../../components/Pill.tsx";
import { EmptyState, usePage } from "../bits.tsx";
import type { Highlight } from "../bits.tsx";
import { fmtClock, fmtLen, sectionCounts, spokenClock } from "../derive.ts";
import { usePlayback, usePlaybackNow } from "../player/playback.tsx";
import { Shape } from "../player/Timeline.tsx";
import {
  AccuracyEmpty, AccuracyFootnote, AccuracyItem, ConsistencyEmpty, ConsistencyItem, GapItem, GapsEmpty, GapsSubtitle,
  ImprovementItem, ImprovementsEmpty, KIND_PILL, WentWellEmpty, WentWellItem,
} from "../sections.tsx";
import { notesByTurn } from "./model.ts";
import type { NoteRef, ReviewTab, RowShow, RowsModel } from "./model.ts";
import { useFollow } from "./useFollow.ts";

type Answer = DeliveryMetrics["answers"][number];

export interface TranscriptProps {
  textSize?: "s" | "m" | "l";            // transcript text size (display pref); default m
  turns: Turn[] | null;
  notes: NoteRef[];
  rows: RowsModel;
  tab: ReviewTab;
  fb: Feedback | null;
  answers: Map<number, Answer>;
  cardHl: { id: string; n: number } | null;
  session: Session;
  meta: FeedbackMeta | null;
  basis: Plan["basis"] | null;
  questions: QuestionRef[] | null;
  parent: ChainRef | null;
  showConsistency: boolean;
  accuracyOn: boolean;
  visible?: boolean;      // the page's Recording tab is selected (auto-follow only scrolls a visible transcript)
}

export default function ReviewTranscript(p: TranscriptProps) {
  const { offsets, highlighted, turnsByIdx, announce } = usePage();
  const { isLinked, playAnswer } = usePlayback();
  const { currentIdx, answerIdx } = usePlaybackNow();
  const follow = useFollow(p.rows, p.tab, p.visible ?? true);
  const byTurn = useMemo(() => notesByTurn(p.notes), [p.notes]);
  const noteById = useMemo(() => new Map(p.notes.map((n) => [n.id, n])), [p.notes]);
  const headerShown = new Set(p.rows.header);
  const turns = p.turns ?? [];

  const onJump = (e: React.MouseEvent) => {
    const idx = follow.jump(e.detail === 0);
    if (idx === null) return;
    const off = offsets.get(idx);
    const who = turnsByIdx.get(idx)?.role === "user" ? "your answer" : "the interviewer";
    announce(`Jumped to ${off === null || off === undefined ? `turn ${idx}` : fmtClock(off)}, ${who}`);
  };

  return (
    <div id="fb-transcript" className="fb-tx rp-tx" data-size={p.textSize ?? "m"} tabIndex={-1} role="region" aria-label="Transcript" hidden={p.tab === "summary"}>
      {p.fb && p.tab !== "all" && p.tab !== "summary" && <TabHeader {...p} fb={p.fb} />}

      {p.fb && p.rows.headerAll.length > 0 && (
        <section className="rp-across" aria-label="Across the interview" hidden={p.rows.header.length === 0}>
          <h3 className="rp-across-h">Across the interview</h3>
          <ul className="rp-across-list">
            {p.rows.headerAll.map((id) => {
              const n = noteById.get(id)!;
              return (
                <li key={id} hidden={!headerShown.has(id)}>
                  <NoteCard note={n} fb={p.fb!} questions={p.questions} sessionId={p.session.id} real={!!p.session.real} parent={p.parent} hlN={p.cardHl?.id === id ? p.cardHl.n : null} />
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {!turns.length ? (
        <EmptyState>No transcript was saved.</EmptyState>
      ) : (
        <ol className="fb-turns">
          {turns.map((t) => (
            <Fragment key={t.idx}>
              <TurnRow
                turn={t}
                offset={offsets.get(t.idx) ?? null}
                answer={p.answers.get(t.idx) ?? null}
                hl={highlighted && highlighted.idx === t.idx ? highlighted : null}
                show={p.rows.turns.get(t.idx) ?? "shown"}
                playing={currentIdx === t.idx}
                answerPlaying={answerIdx === t.idx}
                canPlay={t.role === "user" && isLinked(t.idx)}
                onPlay={playAnswer}
              />
              {p.fb && (byTurn.get(t.idx) ?? []).map((n) => (
                <li key={n.id} className="rp-card-li" hidden={!p.rows.notes.get(n.id)}>
                  <NoteCard note={n} fb={p.fb!} questions={p.questions} sessionId={p.session.id} real={!!p.session.real} parent={p.parent} hlN={p.cardHl?.id === n.id ? p.cardHl.n : null} />
                </li>
              ))}
            </Fragment>
          ))}
        </ol>
      )}

      {follow.showJump && (
        <div className="rp-jump-wrap">
          <button type="button" className="rp-jump" onClick={onJump}>
            {follow.dir === "up" ? <ArrowUp size={16} aria-hidden="true" /> : <ArrowDown size={16} aria-hidden="true" />} Jump to current
          </button>
        </div>
      )}
    </div>
  );
}

// ---------- type tab header: heading, state pills, empty states (rendered only on that tab, never printed) ----------

function TabHeader(p: TranscriptProps & { fb: Feedback }) {
  const fb = p.fb;
  const counts = sectionCounts(fb);
  if (p.tab === "good") {
    return <div className="rp-tab-head"><h2 className="rp-tab-h">What went well</h2><WentWellEmpty fb={fb} meta={p.meta} /></div>;
  }
  if (p.tab === "gap") {
    return (
      <div className="rp-tab-head">
        <div className="rp-tab-row">
          <h2 className="rp-tab-h">Gaps</h2>
          {counts.gapsWeak > 0 && <Pill size="sm" tone="warning" srLabel={`${counts.gapsWeak} weak`}>{counts.gapsWeak} weak</Pill>}
          {counts.gapsNotShown > 0 && <Pill size="sm" tone="danger" srLabel={`${counts.gapsNotShown} not shown`}>{counts.gapsNotShown} not shown</Pill>}
        </div>
        <GapsSubtitle basis={p.basis} />
        <GapsEmpty fb={fb} />
      </div>
    );
  }
  if (p.tab === "improve") {
    return <div className="rp-tab-head"><h2 className="rp-tab-h">Improvements</h2><ImprovementsEmpty fb={fb} /></div>;
  }
  return (
    <div className="rp-tab-head">
      <div className="rp-tab-row">
        <h2 className="rp-tab-h">Accuracy check</h2>
        {p.accuracyOn ? (fb.accuracy.length ? <>
          {counts.contradicts > 0 && <Pill size="sm" tone="danger" srLabel={`${counts.contradicts} contradicts your record`}>{counts.contradicts} contradicts</Pill>}
          {counts.mishearing > 0 && <Pill size="sm" tone="warning" srLabel={`${counts.mishearing} possible mishearing`}>{counts.mishearing} mishearing</Pill>}
          {counts.notInRecord > 0 && <Pill size="sm" srLabel={`${counts.notInRecord} not in your record`}>{counts.notInRecord} not in record</Pill>}
        </> : <Pill size="sm" tone="success" icon={CheckCircle2} srLabel="all clear">Clear</Pill>) : <Pill size="sm" srLabel="skipped">Skipped</Pill>}
      </div>
      <AccuracyEmpty fb={fb} session={p.session} meta={p.meta} />
      <AccuracyFootnote fb={fb} />
      {p.showConsistency && (
        <>
          <div className="rp-tab-row">
            <h3 className="rp-tab-h rp-tab-h--sub">Consistency</h3>
            {fb.consistency !== undefined ? (fb.consistency.length ? <>
              {counts.contradicts_earlier > 0 && <Pill size="sm" tone="danger" srLabel={`${counts.contradicts_earlier} contradicts the earlier round`}>{counts.contradicts_earlier} contradicts</Pill>}
              {counts.consistency - counts.contradicts_earlier > 0 && <Pill size="sm" tone="warning" srLabel={`${counts.consistency - counts.contradicts_earlier} shifted`}>{counts.consistency - counts.contradicts_earlier} shifted</Pill>}
            </> : <Pill size="sm" tone="success" icon={CheckCircle2} srLabel="matched the earlier round">Matched</Pill>) : <Pill size="sm" srLabel="not checked">Not checked</Pill>}
          </div>
          <ConsistencyEmpty fb={fb} parent={p.parent} followedUp={!!p.session.input.follow_up_of} />
        </>
      )}
    </div>
  );
}

// ---------- one note card ----------

const NoteCard = memo(function NoteCard({ note, fb, questions, sessionId, real, parent, hlN }: {
  note: NoteRef; fb: Feedback; questions: QuestionRef[] | null; sessionId: string; real: boolean; parent: ChainRef | null; hlN: number | null;
}) {
  const hid = `rp-note-${note.id}-h`;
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
    body = <ImprovementItem fb={fb} i={note.index} questions={questions} sessionId={sessionId} real={real} />;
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
    <article id={`rp-note-${note.id}`} className={`rp-note rp-note--${note.type}${hlN !== null ? " is-hl" : ""}`} aria-labelledby={hid} tabIndex={-1}>
      {hlN !== null && <span className="fb-flash" key={hlN} aria-hidden="true" />}
      <p className="rp-note-type" id={hid}><Shape type={note.type} outline={outline} />{label}</p>
      {body}
    </article>
  );
});

// ---------- one turn row (memoised; props are primitives or stable) ----------

const TurnRow = memo(function TurnRow({ turn, offset, answer, hl, show, playing, answerPlaying, canPlay, onPlay }: {
  turn: Turn; offset: number | null; answer: Answer | null; hl: Highlight | null; show: RowShow;
  playing: boolean; answerPlaying: boolean; canPlay: boolean; onPlay: (idx: number) => void;
}) {
  const user = turn.role === "user";
  let body: React.ReactNode = turn.text;
  if (hl?.range) {
    const [a, b] = hl.range;
    body = <>{turn.text.slice(0, a)}<mark className="fb-mark">{turn.text.slice(a, b)}</mark>{turn.text.slice(b)}</>;
  }
  const context = show === "context";
  return (
    <li
      id={`fb-turn-${turn.idx}`}
      tabIndex={-1}
      hidden={show === "hidden"}
      data-context={context ? "true" : undefined}
      className={`fb-turn fb-turn--${user ? "user" : "assistant"}${hl ? " is-hl" : ""}${hl && !hl.range ? " is-hl-row" : ""}${playing ? " is-playing" : ""}`}
      aria-current={playing ? "true" : undefined}
    >
      {hl && <span className="fb-flash" key={hl.n} aria-hidden="true" />}
      <div className="fb-turn-meta">
        <span className="fb-turn-time">{offset === null ? `#${turn.idx}` : fmtClock(offset)}</span>
        <span className={`fb-who fb-who--${user ? "you" : "them"}`}>{user ? "You" : "Interviewer"}</span>
        {context && <span className="rp-ctx-label">Asked</span>}
        {answer && (
          <Pill size="sm" tone={answer.flag ? "warning" : "neutral"} srLabel={`answer ${answer.estimated ? "about " : ""}${fmtLen(answer.seconds)} long, ${answer.words} words${answer.flag ? `, flagged ${answer.flag}` : ""}`}>
            {answer.estimated ? "~" : ""}{fmtLen(answer.seconds)} · {answer.words}w
          </Pill>
        )}
        {canPlay && (
          <button
            type="button"
            className="fb-play"
            aria-pressed={answerPlaying}
            aria-label={answerPlaying ? "Stop playing your answer" : offset === null ? `Play your answer, turn ${turn.idx}` : `Play your answer at ${spokenClock(offset)}`}
            onClick={() => onPlay(turn.idx)}
          >
            {answerPlaying ? <Square size={12} aria-hidden="true" /> : <Play size={12} aria-hidden="true" />}
            {answerPlaying ? "Stop" : "Play answer"}
          </button>
        )}
      </div>
      <p className="fb-turn-text">{body}</p>
    </li>
  );
});
