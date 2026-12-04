// Tile charts for a session's delivery numbers (Notes Summary, Delivery and Recording tabs). Built on MiniCharts.
import type { DeliveryMetrics } from "../../../../server/types.ts";
import { MiniBars, RangeBar, SplitBar } from "../../components/stats/MiniCharts.tsx";
import type { BarPoint } from "../../components/stats/MiniCharts.tsx";
import { fmtLen, LONG_SEC } from "./derive.ts";

/** Typical pace for a spoken interview answer, words a minute (the caption's "typical 110–180 wpm"). */
export const PACE_BAND: [number, number] = [110, 180];
const PACE_SCALE: [number, number] = [60, 240];

/** One bar per answer in call order, the 2:30 guide dashed once an answer nears it; answers over it in the warning colour. */
export function AnswerBars({ answers, highlightTurn }: { answers: DeliveryMetrics["answers"]; highlightTurn?: number }) {
  if (answers.length < 2) return null;
  const long = answers.filter((a) => a.flag === "long").length;
  // Draw the 2:30 guide only once an answer gets near it; otherwise it sets the scale and short answers shrink to dashes.
  const near = Math.max(...answers.map((a) => a.seconds)) >= LONG_SEC * 0.6;
  const points: BarPoint[] = answers.map((a, i) => ({
    value: a.seconds,
    title: `Answer ${i + 1}: ${a.estimated ? "~" : ""}${fmtLen(a.seconds)}${a.flag === "long" ? " (over 2:30)" : ""}`,
    tone: a.flag === "long" ? "warn" : a.turn_idx === highlightTurn ? "current" : "base",
  }));
  return (
    <MiniBars
      points={points}
      guide={near ? { value: LONG_SEC, title: `Guide: under ${fmtLen(LONG_SEC)}` } : undefined}
      label={`Answer lengths in order, ${answers.length} answers, ${long} over ${fmtLen(LONG_SEC)}`}
    />
  );
}

/** Your share of the words against the interviewer's, last session as a tick. */
export function TalkSplit({ pct, prevPct, interviewer = "Interviewer" }: { pct: number; prevPct?: number | null; interviewer?: string }) {
  return (
    <SplitBar
      share={pct / 100}
      youTitle={`You: ${pct}%`}
      themTitle={`${interviewer}: ${100 - pct}%`}
      marker={prevPct != null ? { value: prevPct / 100, title: `Last session: ${prevPct}%` } : undefined}
      label={`You said ${pct}% of the words, ${interviewer} ${100 - pct}%${prevPct != null ? `; last session ${prevPct}%` : ""}`}
    />
  );
}

/** Pace on a 60–240 scale with the typical band shaded, last session as a tick. */
export function PaceRange({ wpm, prevWpm }: { wpm: number; prevWpm?: number | null }) {
  const [lo, hi] = PACE_SCALE;
  const clampW = (v: number) => Math.max(lo, Math.min(hi, v));
  const where = wpm < PACE_BAND[0] ? "below" : wpm > PACE_BAND[1] ? "above" : "inside";
  return (
    <RangeBar
      value={clampW(wpm)} min={lo} max={hi} band={PACE_BAND}
      valueTitle={`This session: about ${wpm} wpm`}
      bandTitle={`Typical: ${PACE_BAND[0]}–${PACE_BAND[1]} wpm`}
      marker={prevWpm != null ? { value: clampW(prevWpm), title: `Last session: about ${prevWpm} wpm` } : undefined}
      label={`Pace about ${wpm} words a minute, ${where} the typical ${PACE_BAND[0]} to ${PACE_BAND[1]}${prevWpm != null ? `; last session about ${prevWpm}` : ""}`}
    />
  );
}
