// Shared pieces of a before/after result, used by the re-take result (DrillResult.tsx) and the Drills result page
// (reps/RepResult.tsx). The two takes sit side by side in one CompareView (R18); the numbers are four tiles with the
// earlier take as the comparison (R13).
import type { AnswerStats, DrillDelta, Turn } from "../../../../server/types.ts";
import { fmtDuration } from "../../util.ts";
import CountUp from "../../components/stats/CountUp.tsx";
import { PairBars } from "../../components/stats/MiniCharts.tsx";
import StatTile from "../../components/stats/StatTile.tsx";
import type { PillTone } from "../../components/Pill.tsx";
import { StatusText } from "./pills.tsx";
import "./drill.css";

export const MET: Record<string, string> = { yes: "met the target", partly: "partly met the target", no: "did not meet the target" };

export const DIR: Record<DrillDelta["direction"], { label: string; tone: PillTone }> = {
  better: { label: "Better", tone: "success" },
  same: { label: "Same", tone: "neutral" },
  worse: { label: "Weaker", tone: "warning" },
};

/** Interviewer turns between the first and last counted answer turn. */
export function followUps(turns: Turn[] | { idx: number; role: string }[], idxs: number[]): number {
  if (idxs.length === 0) return 0;
  const lo = Math.min(...idxs), hi = Math.max(...idxs);
  return turns.filter((t) => t.role === "assistant" && t.idx > lo && t.idx < hi).length;
}

const lengthText = (st: AnswerStats) => `${st.estimated ? "~" : ""}${fmtDuration(st.seconds)}`;

/** Four tiles for one answer; with `before` each shows the earlier take as its comparison. */
export function StatRow(props: { after: AnswerStats; fuAfter: number; before?: AnswerStats; fuBefore?: number; beforeLabel?: string; hideFillers?: boolean }) {
  const { after, fuAfter, before, fuBefore = 0, beforeLabel = "Before", hideFillers = false } = props;
  const cmp = (text: string) => (before ? `${beforeLabel}: ${text}` : undefined);
  const pair = (what: string, b: number, a: number, fmt: (n: number) => string = String) => (before
    ? <PairBars before={b} after={a} beforeLabel={beforeLabel} label={`${what}: ${beforeLabel.toLowerCase()} ${fmt(b)}, now ${fmt(a)}`} fmt={fmt} />
    : undefined);
  const len = (n: number) => fmtDuration(n);
  return (
    <dl className="st-grid rt-stats">
      <StatTile label="Length" value={lengthText(after)} compare={before ? cmp(lengthText(before)) : undefined} chart={before && pair("Length", before.seconds, after.seconds, len)} />
      <StatTile label="Words" value={<CountUp value={after.words} />} compare={before ? cmp(String(before.words)) : undefined} chart={before && pair("Words", before.words, after.words)} />
      {/* G17: the real answer came from an uploaded recording, whose um/uh are not counted, so the pair would mislead. */}
      {!hideFillers && <StatTile label="um/uh" value={<>at least <CountUp value={after.fillers} /></>} compare={before ? cmp(`at least ${before.fillers}`) : undefined} chart={before && pair("um/uh", before.fillers, after.fillers)} />}
      <StatTile label="Follow-ups" value={<CountUp value={fuAfter} />} compare={before ? cmp(String(fuBefore)) : undefined} chart={before && pair("Follow-ups", fuBefore, fuAfter)} />
    </dl>
  );
}

export function Cell({ label, note, side }: { label: string; note: string; side: { quote: string } | null }) {
  return (
    <div className="rt-cell">
      <span className="rt-label">{label}</span>
      {note && <p>{note}</p>}
      {side ? <blockquote className="rt-quote">{side.quote}</blockquote> : <p className="rt-none">Not in this answer</p>}
    </div>
  );
}

/** One side of a paired row in the CompareView: the aspect (and, on the after side, the direction pill), the note and the quote. */
export function DeltaSide({ aspect, direction, note, side }: { aspect: string; direction?: DrillDelta["direction"]; note: string; side: { quote: string } | null }) {
  return (
    <div className="rt-delta">
      <div className="rt-delta-head">
        <h3 className="rt-delta-aspect">{aspect}</h3>
        {direction && <StatusText size="sm" p={DIR[direction]} />}
      </div>
      {note && <p className="rt-delta-note">{note}</p>}
      {side ? <blockquote className="rt-quote">{side.quote}</blockquote> : <p className="rt-none">Not in this answer</p>}
    </div>
  );
}
