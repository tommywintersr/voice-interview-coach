// Summary card beside the review player on the Recording tab (review-player.md §4.5; ui-overhaul.md §7.3), the re-run
// banners (Gate 2) and the Assessment block (Summary tab, "Full assessment"). The title, round, date and outcome live in
// the page header; actions in the header and its menu; Start here on the Summary tab.
import { ChevronRight, Info, RotateCw } from "lucide-react";
import type { JobProgress, SessionDetail } from "../../../../server/types.ts";
import Callout from "../../components/Callout.tsx";
import CountUp from "../../components/stats/CountUp.tsx";
import Ring from "../../components/stats/Ring.tsx";
import StatTile from "../../components/stats/StatTile.tsx";
import { AnswerBars, PaceRange } from "./tileCharts.tsx";
import Pill from "../../components/Pill.tsx";
import { useElapsed } from "../../util.ts";
import { TimeRef } from "./bits.tsx";
import type { QuickStats } from "./derive.ts";
import { fmtLen } from "./derive.ts";
import { FILLERS_NOT_COUNTED } from "./real.ts";
import "./summary.css";

/** First sentence of the read (split at the first ". "), at most 180 characters, else cut at a word with an ellipsis. */
export function lede(read: string): string {
  const t = read.trim();
  const i = t.indexOf(". ");
  const first = i >= 0 ? t.slice(0, i + 1) : t;
  if (first.length <= 180) return first;
  const cut = first.slice(0, 180);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > 60 ? cut.slice(0, sp) : cut).replace(/[\s.,;:]+$/, "")}…`;
}

export const oneDecimal = (n: number) => String(Math.round(n * 10) / 10);

export default function SummaryCard({ detail, stats, onShowAssessment }: {
  detail: SessionDetail;
  stats: QuickStats;
  onShowAssessment: () => void;
}) {
  const s = detail.session;
  const fb = detail.feedback;
  const md = detail.feedback_markdown;
  const interviewer = s.plan_summary?.interviewer?.name?.trim() || "Interviewer";

  const you = stats.talkPct;
  const longestEmpty = stats.longestWhy === "not_measured"
    ? { text: "Not measured", why: "Delivery stats were not saved" }
    : { text: "None", why: "No answers detected" };
  const fillers = stats.fillersTotal;

  return (
    <section className="rs-card" aria-label="Call summary">
      <div className="rs-body">
        {you !== null && (
          <div className="rs-share">
            <Ring
              size={76}
              thickness={9}
              label={`You said ${you}% of the words; ${interviewer} ${100 - you}%`}
              segments={[
                { value: you / 100, tone: "primary", label: "You" },
                { value: (100 - you) / 100, tone: "muted", label: interviewer },
              ]}
            >
              {you}%
            </Ring>
            <ul className="rs-share-legend" aria-hidden="true">
              <li><span className="rs-key rs-key--you" /> You {you}%</li>
              <li><span className="rs-key rs-key--them" /> {interviewer} {100 - you}%</li>
              <li className="rs-share-note">share of words</li>
            </ul>
          </div>
        )}

        <dl className="st-grid rs-stats">
          <StatTile
            label="answers"
            value={stats.answers === null ? null : <CountUp value={stats.answers} />}
            empty={{ text: "Not measured", why: "Delivery stats were not saved" }}
            caption={stats.answers === 0 ? "No answers detected" : undefined}
            chart={detail.delivery ? <AnswerBars answers={detail.delivery.answers} highlightTurn={stats.longest?.turn_idx} /> : undefined}
          />
          <StatTile
            label="longest answer"
            value={stats.longest ? (
              <CountUp
                value={stats.longest.seconds}
                format={(n) => `${stats.longest?.estimated ? "~" : ""}${fmtLen(n)}`}
              />
            ) : null}
            extra={stats.longest ? <TimeRef turnIdx={stats.longest.turn_idx} /> : undefined}
            caption={stats.longest ? "guide: under 2:30" : undefined}
            empty={longestEmpty}
          />
          <StatTile
            label="um / uh"
            value={fillers === null ? null : fillers > 0 ? <>≥ <CountUp value={fillers} /></> : "None"}
            empty={stats.fillersUnreliable ? FILLERS_NOT_COUNTED : { text: "Not measured", why: "Speech stats were not saved" }}
            caption={fillers === null ? undefined : fillers > 0
              ? (stats.fillersPerMin !== null ? `about ${oneDecimal(stats.fillersPerMin)} a minute` : undefined)
              : "transcribed"}
          />
          <StatTile
            label="pace"
            value={stats.wpm === null ? null : <>about <CountUp value={stats.wpm} /></>}
            empty={{ text: "Not enough", why: "timed answers" }}
            caption={stats.wpm === null ? undefined : "words a minute · typical 110–180 wpm"}
            chart={stats.wpm !== null ? <PaceRange wpm={stats.wpm} /> : undefined}
          />
        </dl>

        {stats.askedQuestions !== null && (
          <p className="rs-asked">
            Asked the interviewer questions: <strong>{stats.askedQuestions ? "Yes" : "No"}</strong>
          </p>
        )}
      </div>

      {(fb || md) && (
        <div className="rs-read">
          {fb && (fb.enough_signal
            ? <p className="rs-lede">{lede(fb.overall.read)}</p>
            : <p className="rs-lede"><strong>Too short to judge.</strong></p>)}
          {fb && !s.real && (
            <p className="rs-fine"><Info size={14} aria-hidden="true" /> <span>One model's estimate from the transcript, not a prediction.</span></p>
          )}
          <button type="button" className="rs-link" onClick={onShowAssessment}>
            Read the full assessment <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>
      )}
    </section>
  );
}

/** Live progress (R5 exception, not a callout): spinner + elapsed seconds and, while the finish job runs, the active
 *  step. useElapsed lives here so its 1 s tick re-renders only this line. */
export function RerunBanner({ since, job }: { since: string; job: JobProgress | null }) {
  const live = job && job.state === "running" && job.kind === "finish" ? job : null;
  const sec = useElapsed(live?.started_at ?? since);
  const step = live?.steps.find((x) => x.state === "active") ?? null;
  const line = step ? (live?.live ? `${step.label} · ${live.live}` : step.label) : (live?.live ?? null);
  return (
    <div className="fb-progress">
      <RotateCw size={16} aria-hidden="true" className="fb-spin" />
      <span aria-hidden="true">
        <strong>Writing fresh notes… {sec}s</strong> You can leave this page; it keeps going.
        {line && <span className="rs-job">{line}</span>}
      </span>
      <span className="sr-only">Writing fresh notes. You can leave this page; it keeps going.</span>
    </div>
  );
}

/** The page's one callout (R5): a failed re-run, with Retry. */
export function RerunErrorBanner({ message, busy, onRetry }: { message: string; busy: boolean; onRetry: () => void }) {
  return (
    <Callout tone="danger" role="alert" title="Re-running the notes failed." className="fb-callout">
      <span>{message} The notes below are the previous ones.</span>{" "}
      <button type="button" className="btn btn-sm fb-callout-btn" disabled={busy} onClick={onRetry}>Retry</button>
    </Callout>
  );
}

/** The full read, the reason, and the quote-check line (Summary tab, "Full assessment"). */
export function Assessment({ detail }: { detail: SessionDetail }) {
  const fb = detail.feedback;
  const meta = detail.feedback_meta;
  if (!fb) return null;
  return (
    <div className="rs-assess">
      {fb.enough_signal ? (
        <>
          <p>{fb.overall.read}</p>
          {!detail.session.real && <p className="rs-reason"><span className="rs-reason-label">Why</span> {fb.overall.reason}</p>}
        </>
      ) : (
        <>
          <p><strong>Too short to judge.</strong></p>
          <p className="rs-muted">{fb.overall.read}</p>
        </>
      )}
      {meta && (
        <div className="rs-fine">
          <Info size={14} aria-hidden="true" />
          {meta.removed_count > 0
            ? <Pill size="sm" icon={Info}>{meta.removed_count} item{meta.removed_count === 1 ? "" : "s"} removed because {meta.removed_count === 1 ? "its quote" : "their quotes"} did not match the transcript</Pill>
            : <span>All quotes matched the transcript</span>}
        </div>
      )}
    </div>
  );
}
