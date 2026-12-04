// Delivery visuals (§4.5): answer-length bars, talk ratio, hedges, facts. No chart library.
import type { DeliveryMetrics, Feedback } from "../../../../server/types.ts";
import InfoTip from "../../components/InfoTip.tsx";
import Pill from "../../components/Pill.tsx";
import { EmptyState, TimeRef } from "./bits.tsx";
import { fmtLen, LONG_SEC, plural, SHORT_SEC } from "./derive.ts";
import { FILLERS_NOT_COUNTED_LINE } from "./real.ts";

export default function Delivery({ delivery, feedback }: { delivery: DeliveryMetrics | null; feedback: Feedback | null }) {
  if (!delivery) return <EmptyState>Delivery stats were not saved for this session.</EmptyState>;
  const d = delivery;
  const maxSec = d.answers.reduce((m, a) => Math.max(m, a.seconds), 0);
  const scaleMax = Math.max(LONG_SEC * 1.15, maxSec);
  const pct = (s: number) => `${Math.min(100, (s / scaleMax) * 100)}%`;
  const talk = Math.round(d.talk_ratio * 100);
  const hedges = Object.entries(d.hedges).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const anyEstimated = d.answers.some((a) => a.estimated);

  return (
    <div className="fb-delivery">
      <div className="fb-block">
        <div className="fb-head-row">
          <h2 className="fb-head">Answer length</h2>
          {d.answers.length > 0 && (
            <InfoTip label="What the guides mean">
              Guides at {SHORT_SEC}s and {fmtLen(LONG_SEC)}: answers to planned questions under {SHORT_SEC}s are flagged short, any answer over {fmtLen(LONG_SEC)} long.
              {anyEstimated && " ~ = estimated from word count at 150 words per minute."}
            </InfoTip>
          )}
        </div>
        {d.answers.length ? (
          <>
            <div className="fb-bars-wrap" style={{ "--g1": pct(SHORT_SEC), "--g2": pct(LONG_SEC) } as React.CSSProperties}>
              <div className="fb-bar-row fb-bar-head" aria-hidden="true">
                <span />
                <span className="fb-bar-track fb-bar-track--head">
                  <span className="fb-guide-label" style={{ left: pct(SHORT_SEC) }}>{SHORT_SEC}s</span>
                  <span className="fb-guide-label" style={{ left: pct(LONG_SEC) }}>{fmtLen(LONG_SEC)}</span>
                </span>
                <span />
              </div>
              <ol className="fb-bars">
                {d.answers.map((a) => (
                  <li key={a.turn_idx} className={a.flag ? `is-${a.flag}` : undefined}>
                    <TimeRef
                      turnIdx={a.turn_idx}
                      className="fb-bar-row fb-bar-btn"
                      srExtra={`${a.estimated ? "about " : ""}${fmtLen(a.seconds)} long, ${plural(a.words, "word")}${a.flag ? `, flagged ${a.flag}` : ""}`}
                    >
                      <span className="fb-bar-track" aria-hidden="true">
                        <span className="fb-bar" style={{ width: pct(a.seconds) }} />
                      </span>
                      <span className="fb-bar-label" aria-hidden="true">
                        {a.estimated ? "~" : ""}{fmtLen(a.seconds)} · {plural(a.words, "word")}
                        {a.flag === "long" && <Pill size="sm" tone="warning">Long</Pill>}
                        {a.flag === "short" && <Pill size="sm" tone="neutral">Short</Pill>}
                      </span>
                    </TimeRef>
                  </li>
                ))}
              </ol>
            </div>
          </>
        ) : (
          <EmptyState>No answers to interview questions were detected.</EmptyState>
        )}
      </div>

      <div className="fb-block">
        <h2 className="fb-head">Talk ratio</h2>
        <div className="fb-ratio" role="img" aria-label={`${talk}% of the words were yours`}>
          <span className="fb-ratio-you" style={{ width: `${talk}%` }} />
        </div>
        <p className="fb-ratio-text" aria-hidden="true">
          <span><span className="fb-dot fb-dot--you" />You {talk}%</span>
          <span><span className="fb-dot fb-dot--them" />Interviewer {100 - talk}%</span>
        </p>
      </div>

      <div className="fb-block">
        <h2 className="fb-head">Hedges</h2>
        {hedges.length ? (
          <ul className="fb-chips">
            {hedges.map(([h, n]) => <li key={h}><Pill tone="neutral" srLabel={`“${h}” ${plural(n, "time")}`}>“{h}” ×{n}</Pill></li>)}
          </ul>
        ) : (
          <p className="fb-muted">None detected</p>
        )}
      </div>

      <dl className="fb-facts">
        {d.speech && <SpeechRow speech={d.speech} />}
        {d.candidate_interruptions !== null && (
          <div><dt>You cut in</dt><dd>{plural(d.candidate_interruptions, "time")}</dd></div>
        )}
        {d.interruptions_both_directions !== null && (
          <div><dt>Interruptions (both directions)</dt><dd>{d.interruptions_both_directions}</dd></div>
        )}
        {d.call_minutes !== null && (
          <div><dt>Call length</dt><dd>{Math.round(d.call_minutes * 10) / 10} minutes</dd></div>
        )}
        {feedback && (
          <div><dt>Asked the interviewer questions</dt><dd>{feedback.asked_questions ? "Yes" : "No"}</dd></div>
        )}
      </dl>
    </div>
  );
}

/** Um/uh and pace (improvements B1): a lower bound, neutral, no target. */
function SpeechRow({ speech }: { speech: NonNullable<DeliveryMetrics["speech"]> }) {
  const total = Object.values(speech.fillers).reduce((n, v) => n + v, 0);
  const fillers = total > 0
    ? `at least ${total}${speech.fillers_per_min !== null ? ` (about ${Number(speech.fillers_per_min.toFixed(1))} a minute)` : ""}`
    : "none transcribed";
  return (
    <>
      <div>
        <dt>Um / uh</dt>
        {speech.fillers_unreliable
          ? <dd>{FILLERS_NOT_COUNTED_LINE}</dd>
          : <dd>{fillers} <span className="fb-muted">· speech recognition may drop some</span></dd>}
      </div>
      {speech.wpm_median !== null && (
        <div><dt>Pace</dt><dd>about {Math.round(speech.wpm_median)} words a minute</dd></div>
      )}
    </>
  );
}
