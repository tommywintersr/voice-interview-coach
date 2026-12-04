// Note card bodies for the review transcript (review-player.md §8, Gate 14–16) and Next practice.
// Each *Item renders one note; the empty states keep every sentence of the old sections.
import RedoButton from "./retake/RedoButton.tsx";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, CheckCircle2, FileText, Mic } from "lucide-react";
import type { ChainRef, Feedback, FeedbackMeta, Plan, QuestionRef, Session } from "../../../../server/types.ts";
import Pill from "../../components/Pill.tsx";
import { CopyButton, EmptyState, QuoteBlock, TimeRef, usePage } from "./bits.tsx";
import { fmtClock, monthDay, ROUND_LABELS } from "./derive.ts";

type FB = Feedback;

// ---------- What went well ----------

export function WentWellEmpty({ fb, meta }: { fb: FB; meta: FeedbackMeta | null }) {
  if (fb.went_well.length) return null;
  if (!fb.enough_signal || fb.overall.outcome === "not_enough_signal") {
    return <EmptyState>Nothing quotable yet: answer at least three questions for strengths to show up.</EmptyState>;
  }
  return (
    <EmptyState>
      No verified quotes.{meta && meta.removed_count > 0 ? ` ${meta.removed_count} item${meta.removed_count === 1 ? " was" : "s were"} removed because the quotes did not match the transcript.` : ""}
    </EmptyState>
  );
}

export function WentWellItem({ w }: { w: FB["went_well"][number] }) {
  return (
    <>
      <p className="fb-point">{w.point}</p>
      <QuoteBlock quote={w.quote} turnIdx={w.turn_idx} />
    </>
  );
}

// ---------- Gaps ----------

export function GapsSubtitle({ basis }: { basis: Plan["basis"] | null }) {
  if (basis === null || basis === "jd") return null;
  return <p className="fb-subtitle">Assumed expectations for this round (no job description)</p>;
}

export function GapsEmpty({ fb }: { fb: FB }) {
  return fb.gaps.length ? null : <EmptyState>No gaps found.</EmptyState>;
}

export function GapItem({ g }: { g: FB["gaps"][number] }) {
  return (
    <>
      <div className="fb-gap-head">
        <span className="fb-gap-req">{g.requirement}</span>
        <span className="fb-spacer" />
        {g.turn_idx !== null ? <TimeRef turnIdx={g.turn_idx} /> : <span className="fb-muted fb-small">No single turn</span>}
      </div>
      <p className="fb-evidence">{g.evidence}</p>
    </>
  );
}

// ---------- Improvements ----------

const PLACEHOLDER = "[add your real number]";

function OutlineText({ text }: { text: string }) {
  const parts = text.split(PLACEHOLDER);
  if (parts.length === 1) return <>{text}</>;
  return (
    <>
      {parts.map((p, i) => (
        <span key={i}>
          {p}
          {i < parts.length - 1 && <Pill size="sm" tone="warning" className="fb-placeholder">add your real number</Pill>}
        </span>
      ))}
    </>
  );
}

export function ImprovementsEmpty({ fb }: { fb: FB }) {
  return fb.improvements.length ? null : <EmptyState>No improvements listed.</EmptyState>;
}

/** One improvement; `i` is its position in fb.improvements (never a filtered position). `compact` (the answer Sheet):
 *  problem and change only; the outline and facts used go in the Sheet's one "Show detail" (ImprovementDetail). */
export function ImprovementItem({ fb, i, questions, sessionId, compact = false, real = false }: { fb: FB; i: number; questions: QuestionRef[] | null; sessionId?: string; compact?: boolean; real?: boolean }) {
  const { offsets } = usePage();
  const im = fb.improvements[i];
  const q = im.question_id ? questions?.find((x) => x.id === im.question_id) : undefined;
  const off = offsets.get(im.turn_idx);
  const title = q?.label ?? (off !== null && off !== undefined ? `Answer at ${fmtClock(off)}` : `Answer (turn ${im.turn_idx})`);
  const pc = (
    <div className="fb-pc">
      <div className="fb-pc-cell">
        <span className="fb-label">Problem</span>
        <p>{im.problem}</p>
      </div>
      <ArrowRight className="fb-pc-arrow" size={18} aria-hidden="true" />
      <div className="fb-pc-cell fb-pc-cell--change">
        <span className="fb-label">Change</span>
        <p>{im.change}</p>
      </div>
    </div>
  );
  if (compact) {
    return (
      <>
        <div className="fb-imp-head">
          <span className="fb-spacer" />
          <TimeRef turnIdx={im.turn_idx} />
        </div>
        {pc}
      </>
    );
  }
  return (
    <>
      <div className="fb-imp-head">
        <h3 className="fb-imp-title">{title}</h3>
        {q && <Pill size="sm">{q.id} · {q.priority}</Pill>}
        <span className="fb-spacer" />
        <TimeRef turnIdx={im.turn_idx} />
        {sessionId && fb.enough_signal && <RedoButton parentId={sessionId} source={{ kind: "improvement", index: i }} real={real} />}
      </div>
      {pc}
      <ImprovementExtras fb={fb} i={i} firstOpen />
    </>
  );
}

/** Better outline (with copy) and facts used for one improvement. In a transcript card each is its own disclosure
 *  (as today); in the answer Sheet they sit, open, inside the Sheet's one "Show detail". */
function ImprovementExtras({ fb, i, firstOpen = false, plain = false }: { fb: FB; i: number; firstOpen?: boolean; plain?: boolean }) {
  const im = fb.improvements[i];
  const outlineText = im.better_outline.map((b) => `- ${b}`).join("\n");
  const outline = im.better_outline.length > 0 && (
    <div className="fb-outline">
      <ol>
        {im.better_outline.map((b, j) => <li key={j}><OutlineText text={b} /></li>)}
      </ol>
      <CopyButton text={outlineText} label="Copy outline" done="Outline copied" compact={false} />
    </div>
  );
  const facts = im.facts_used.length > 0 && (
    <ul className="fb-facts-used">
      {im.facts_used.map((f, j) => (
        <li key={j}>
          <span>{f.fact}</span>
          {f.source === "career_history"
            ? <Pill size="sm" icon={FileText}>career history</Pill>
            : <Pill size="sm" tone="neutral" icon={Mic}>transcript</Pill>}
        </li>
      ))}
    </ul>
  );
  if (plain) {
    return (
      <>
        {outline && <><p className="fb-detail-h">Better answer outline</p>{outline}</>}
        {facts && <><p className="fb-detail-h">Facts used ({im.facts_used.length})</p>{facts}</>}
      </>
    );
  }
  return (
    <>
      {outline && (
        <details className="fb-details" open={firstOpen && i === 0}>
          <summary>
            <span className="fb-details-label">{firstOpen && i === 0 ? "Better answer outline" : "Show outline"}</span>
          </summary>
          {outline}
        </details>
      )}
      {facts && (
        <details className="fb-details fb-details--quiet">
          <summary><span className="fb-details-label">Facts used ({im.facts_used.length})</span></summary>
          {facts}
        </details>
      )}
    </>
  );
}

/** The answer Sheet's one "Show detail" disclosure: every improvement's outline (with copy) and facts used. */
export function ImprovementDetail({ fb, indexes }: { fb: FB; indexes: number[] }) {
  const withDetail = indexes.filter((i) => fb.improvements[i] && (fb.improvements[i].better_outline.length > 0 || fb.improvements[i].facts_used.length > 0));
  if (!withDetail.length) return null;
  return (
    <details className="fb-details fb-sheet-detail">
      <summary><span className="fb-details-label">Show detail</span></summary>
      {withDetail.map((i) => (
        <div key={i} className="fb-sheet-detail-item">
          {withDetail.length > 1 && <p className="fb-detail-q">{fb.improvements[i].problem}</p>}
          <ImprovementExtras fb={fb} i={i} plain />
        </div>
      ))}
    </details>
  );
}

// ---------- Accuracy ----------

export const KIND_PILL: Record<FB["accuracy"][number]["kind"], { label: string; tone: "danger" | "warning" | "neutral" }> = {
  contradicts_record: { label: "Contradicts your record", tone: "danger" },
  possible_mishearing: { label: "Possible mishearing", tone: "warning" },
  not_in_record: { label: "Not in your record", tone: "neutral" },
};

export function accuracyChecked(session: Session, meta: FeedbackMeta | null): boolean {
  return meta?.career_checked ?? session.input.check_against_career_history;
}

export function AccuracyEmpty({ fb, session, meta }: { fb: FB; session: Session; meta: FeedbackMeta | null }) {
  if (!accuracyChecked(session, meta)) {
    return <EmptyState>Skipped: the career-history check was off for this session.</EmptyState>;
  }
  if (!fb.accuracy.length) {
    return (
      <EmptyState tone="success" icon={<CheckCircle2 size={16} aria-hidden="true" />}>
        No claims found that contradict or go beyond your career history.
      </EmptyState>
    );
  }
  return null;
}

export function AccuracyFootnote({ fb }: { fb: FB }) {
  if (!fb.accuracy.some((a) => a.kind === "not_in_record")) return null;
  return <p className="fb-footnote">“Not in your record” means your career history does not mention it, not that it is false.</p>;
}

export function AccuracyItem({ a }: { a: FB["accuracy"][number] }) {
  return (
    <>
      <QuoteBlock quote={a.quote} turnIdx={a.turn_idx} />
      {a.record_excerpt && (
        <blockquote className="fb-record">
          <span className="fb-label">Record</span>
          <span>“{a.record_excerpt}”</span>
        </blockquote>
      )}
      <p className="fb-note">{a.note}</p>
    </>
  );
}

// ---------- Consistency with the earlier round ----------

export function ConsistencyEmpty({ fb, parent, followedUp }: { fb: FB; parent: ChainRef | null; followedUp: boolean }) {
  const items = fb.consistency;
  const round = parent ? ROUND_LABELS[parent.round] : "earlier round";
  if (items === undefined) {
    return (
      <EmptyState>
        {followedUp && !parent
          ? "The earlier round was deleted, so consistency was not checked."
          : "Consistency was not checked for this session."}
      </EmptyState>
    );
  }
  if (!items.length) {
    return (
      <EmptyState tone="success" icon={<CheckCircle2 size={16} aria-hidden="true" />}>
        {parent ? `Your story matched the ${round.toLowerCase()}.` : "Your story matched the earlier round."}
      </EmptyState>
    );
  }
  return null;
}

export function ConsistencyItem({ c, parent }: { c: NonNullable<FB["consistency"]>[number]; parent: ChainRef | null }) {
  const round = parent ? ROUND_LABELS[parent.round] : "earlier round";
  return (
    <div className="fb-cons">
      <span className="fb-label">This round</span>
      <QuoteBlock quote={c.quote} turnIdx={c.turn_idx} />
      <blockquote className="fb-record">
        <span className="fb-label">{round}{parent ? `, ${monthDay(parent.created_at)}` : ""}</span>
        <span>“{c.earlier_quote}”</span>
        <span className="fb-muted fb-small">
          earlier turn {c.earlier_turn_idx}
          {parent && <> · <a href={`#/s/${encodeURIComponent(parent.id)}`}>Open that session</a></>}
        </span>
      </blockquote>
      <p className="fb-note">{c.note}</p>
    </div>
  );
}

// ---------- Next practice ----------

function readChecked(key: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Drill checklist state, per viewer, in localStorage["fb:drills:<id>"] (checked drill strings). */
export function useDrills(sessionId: string, drills: string[]) {
  const key = `fb:drills:${sessionId}`;
  const [checked, setChecked] = useState<string[]>(() => readChecked(key));
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    try { localStorage.setItem(key, JSON.stringify(checked)); } catch { /* storage blocked */ }
  }, [key, checked]);
  const done = drills.filter((d) => checked.includes(d)).length;
  const toggle = (d: string, on: boolean) => setChecked((c) => (on ? [...c.filter((x) => x !== d), d] : c.filter((x) => x !== d)));
  return { checked, done, toggle };
}

export function NextPractice({ fb, drills }: { fb: FB; drills: ReturnType<typeof useDrills> }) {
  const list = fb.next_practice.drills;
  return (
    <>
      {list.length ? (
        <ul className="fb-drills">
          {list.map((d, i) => {
            const id = `fb-drill-${i}`;
            const on = drills.checked.includes(d);
            return (
              <li key={i} className={on ? "is-done" : undefined}>
                <input type="checkbox" id={id} checked={on} onChange={(e) => drills.toggle(d, e.target.checked)} />
                <label htmlFor={id}>{d}</label>
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState>No practice steps.</EmptyState>
      )}
      {fb.next_practice.suggested_setup.trim() && (
        <p className="fb-suggest"><span className="fb-label">Suggested next session</span> {fb.next_practice.suggested_setup}</p>
      )}
    </>
  );
}
