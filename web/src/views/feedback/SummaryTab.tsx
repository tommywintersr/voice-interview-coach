// Notes page Summary tab (ui-overhaul.md §7.3): the verdict, Start here, quick stat tiles, the extras (Level read,
// Screen report, Pay question), "Full assessment" as a closed section, and the NextStepCard last. Mounted from page
// load and hidden with `hidden` (print shows every panel).
import type { ReactNode } from "react";
import type { ProgressDelivery, SessionDetail } from "../../../../server/types.ts";
import Collapsible from "../../components/Collapsible.tsx";
import InfoTip from "../../components/InfoTip.tsx";
import Section from "../../components/Section.tsx";
import { Meter } from "../../components/stats/MiniCharts.tsx";
import StatTile from "../../components/stats/StatTile.tsx";
import { AnswerBars, PaceRange, TalkSplit } from "./tileCharts.tsx";
import { OUTCOME_LABEL } from "../../util.ts";
import { EmptyState, TimeRef } from "./bits.tsx";
import type { QuickStats } from "./derive.ts";
import { fmtLen, LONG_SEC } from "./derive.ts";
import NotesExtras from "./extras/NotesExtras.tsx";
import LegacyNotes from "./LegacyNotes.tsx";
import { REAL_VERDICT_HEADING } from "./real.ts";
import { NextPractice } from "./sections.tsx";
import type { useDrills } from "./sections.tsx";
import { Assessment, lede } from "./SummaryCard.tsx";

export const FULL_ASSESSMENT_ID = "fb-full";

export default function SummaryTab({ detail, stats, prev, drills, fullOpen, onFullOpen, nextStep, extra, busy, rerunning, onRerun }: {
  detail: SessionDetail;
  stats: QuickStats;
  prev: ProgressDelivery | null;       // the last counted session's delivery, for "last session" comparisons (R13)
  drills: ReturnType<typeof useDrills>;
  fullOpen: boolean;
  onFullOpen: (open: boolean) => void;
  nextStep: ReactNode;                 // the NextStepCard, or null (R11)
  extra?: ReactNode;                   // the re-take section when the Answers tab is not shown
  busy: boolean;
  rerunning: boolean;
  onRerun: () => void;
}) {
  const s = detail.session;
  const fb = detail.feedback;
  const md = detail.feedback_markdown;
  const outcome = fb?.overall.outcome ?? s.outcome;
  const good = fb?.went_well[0] ?? null;
  const tops = (fb?.improvements ?? []).slice(0, 2);
  const longN = detail.delivery ? detail.delivery.answers.filter((a) => a.flag === "long").length : null;
  const prevTalk = prev?.talk_ratio != null ? Math.round(prev.talk_ratio * 100) : null;
  const prevWpm = prev?.wpm_median != null ? Math.round(prev.wpm_median) : null;

  return (
    <div className="fb-sum">
      {fb ? (
        <section className="fb-verdict" aria-labelledby="fb-verdict-h">
          <div className="fb-verdict-row">
            <h2 className="fb-verdict-h" id="fb-verdict-h">{s.real ? REAL_VERDICT_HEADING : outcome ? OUTCOME_LABEL[outcome] ?? outcome : "No verdict"}</h2>
            {!s.real && (
              <InfoTip label="One model's estimate">
                One model's estimate from the transcript, not a prediction. The full read and its reason are under Full assessment.
              </InfoTip>
            )}
          </div>
          {fb.enough_signal
            ? <p className="fb-lede">{lede(fb.overall.read)}</p>
            : <p className="fb-lede"><strong>Too short to judge.</strong></p>}
        </section>
      ) : md ? (
        <Section id="fb-legacy" title="Notes" titleClassName="fb-head">
          <LegacyNotes markdown={md} />
        </Section>
      ) : (
        <div className="fb-none">
          <EmptyState>No notes were saved for this session.</EmptyState>
          <button type="button" className="btn" disabled={busy || rerunning} onClick={onRerun}>Re-run notes</button>
        </div>
      )}

      {fb && fb.enough_signal && (good || tops.length > 0) && (
        <Section id="fb-start" title="Start here" titleClassName="fb-head">
          <ul className="fb-start">
            {good && (
              <li className="fb-start-item">
                <span className="fb-start-kind">Went well</span>
                <span className="fb-start-text">{good.point}</span>
                <span className="fb-start-acts"><TimeRef turnIdx={good.turn_idx} quote={good.quote} /></span>
              </li>
            )}
            {tops.map((imp, index) => (
              <li className="fb-start-item" key={index}>
                <span className="fb-start-kind">Improve</span>
                <span className="fb-start-text">{imp.problem}</span>
                <span className="fb-start-acts"><TimeRef turnIdx={imp.turn_idx} /></span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {detail.delivery && (
        <section className="fb-tiles-wrap" aria-label="Quick stats">
          <dl className="st-grid fb-tiles">
            <StatTile
              label="Answers"
              value={stats.answers}
              empty={{ text: "Not measured", why: "Delivery stats were not saved" }}
              caption={stats.answers === 0 ? "No answers detected" : undefined}
              chart={detail.delivery ? <AnswerBars answers={detail.delivery.answers} /> : undefined}
            />
            <StatTile
              label="Long answers"
              value={longN}
              compare={longN !== null && stats.answers ? `of ${stats.answers} · guide under ${fmtLen(LONG_SEC)}` : `guide under ${fmtLen(LONG_SEC)}`}
              empty={{ text: "Not measured", why: "Delivery stats were not saved" }}
              chart={longN !== null && stats.answers ? <Meter value={longN} max={stats.answers} tone="warn" label={`${longN} of ${stats.answers} answers over ${fmtLen(LONG_SEC)}`} /> : undefined}
            />
            <StatTile
              label="Talk share"
              value={stats.talkPct === null ? null : `${stats.talkPct}%`}
              compare={prevTalk !== null ? `last session: ${prevTalk}%` : undefined}              caption="your share of the words"
              empty={{ text: "Not measured", why: "Delivery stats were not saved" }}
              chart={stats.talkPct !== null ? <TalkSplit pct={stats.talkPct} prevPct={prevTalk} interviewer={detail.session.plan_summary?.interviewer?.name?.trim() || undefined} /> : undefined}
            />
            <StatTile
              label="Pace"
              value={stats.wpm === null ? null : <>about {stats.wpm}</>}
              compare={prevWpm !== null ? `last session: about ${prevWpm}` : undefined}
              caption="words a minute"
              empty={{ text: "Not enough", why: "timed answers" }}
              chart={stats.wpm !== null ? <PaceRange wpm={stats.wpm} prevWpm={prevWpm} /> : undefined}
            />
          </dl>
        </section>
      )}

      <NotesExtras detail={detail} />

      {fb && (
        <Collapsible id={FULL_ASSESSMENT_ID} title="Full assessment" open={fullOpen} onOpenChange={onFullOpen} className="fb-full">
          <div className="fb-full-body">
            <Assessment detail={detail} />
            <h3 className="fb-subhead">Practice steps</h3>
            <NextPractice fb={fb} drills={drills} />
          </div>
        </Collapsible>
      )}

      {extra}
      {nextStep}
    </div>
  );
}
