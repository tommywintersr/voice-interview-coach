// Hand-written SVG for the Progress page (docs/plans/progress.md §5, gate override). Tokens only.
import type { CompetencySignal, ProgressSession } from "../../../../server/types.ts";
import { fmtMetric, latestAndPrevious, metricSeries, monthDay, plural, ROUND_SHORT, type MetricKey } from "./derive.ts";
import { ROUND_LABEL } from "../../util.ts";
import Card from "../../components/Card.tsx";

/** One mark per signal in one hue (--viz-1); the shape carries the meaning as well as the fill. 16 x 16 box. */
export function SignalMark({ signal }: { signal: CompetencySignal }) {
  return (
    <svg className={`pg-mark pg-mark--${signal}`} viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      {signal === "praised" && <circle cx="8" cy="8" r="5.5" fill="var(--viz-1)" />}
      {signal === "mixed" && (
        <>
          <circle cx="8" cy="8" r="5" fill="none" stroke="var(--viz-1)" strokeWidth="1.8" />
          <path d="M8 3 A5 5 0 0 1 8 13 Z" fill="var(--viz-1)" />
        </>
      )}
      {signal === "to_fix" && <path d="M8 2.8 L13.6 12.8 L2.4 12.8 Z" fill="none" stroke="var(--viz-1)" strokeWidth="1.8" strokeLinejoin="round" />}
      {signal === "none" && <circle cx="8" cy="8" r="3" fill="none" stroke="var(--text-muted)" strokeWidth="1.5" />}
    </svg>
  );
}

const META: Record<MetricKey, { title: string; unit: (v: number | null) => string }> = {
  length: { title: "Answer length (median)", unit: () => "per answer" },
  talk: { title: "Talk ratio", unit: () => "you" },
  fillers: { title: "Um / uh", unit: () => "a minute" },
  pace: { title: "Pace", unit: () => "words a minute" },
};

const PITCH = 36;
const H = 56;
const TOP = 10;
const BOT = 46;

export interface MetricCardProps {
  metric: MetricKey;
  sessions: ProgressSession[];          // columns, oldest left
}

export function MetricCard({ metric, sessions }: MetricCardProps) {
  const series = metricSeries(sessions, metric);
  const { latest, previous, latestIdx } = latestAndPrevious(series);
  const cols = Math.max(sessions.length, 6);
  const W = cols * PITCH;
  const vals = series.filter((v): v is number => v != null);
  let lo = vals.length ? Math.min(...vals) : 0;
  let hi = vals.length ? Math.max(...vals) : 1;
  if (metric === "length") { lo = Math.min(lo, 150); hi = Math.max(hi, 150); }
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.1;
  lo -= pad; hi += pad;
  const y = (v: number) => BOT - ((v - lo) / (hi - lo)) * (BOT - TOP);
  const cx = (i: number) => PITCH / 2 + PITCH * i;
  const pts = series.map((v, i) => (v == null ? null : { v, i, x: cx(i), y: y(v) })).filter((p): p is NonNullable<typeof p> => p != null);
  const label = `${META[metric].title}: ${plural(sessions.length, "session")}${latest != null ? `, latest ${fmtMetric(metric, latest)}` : ", no data"}`;
  const latestSession = latestIdx >= 0 ? sessions[latestIdx] : undefined;
  const est = metric === "length" && latestSession?.delivery?.estimated;
  return (
    <Card className="pg-card" padding="compact">
      <div className="pg-card-title">{META[metric].title}</div>
      <div className="pg-card-value">
        <span className="pg-big">{fmtMetric(metric, latest)}</span>
        {latest != null && <span className="pg-unit">{metric === "talk" ? "% you" : META[metric].unit(latest)}</span>}
        {previous != null && <span className="pg-prev">previous session: {fmtMetric(metric, previous)}</span>}
      </div>
      {metric === "fillers" && latestSession?.delivery?.fillers_total != null && (
        <div className="pg-sub">at least {latestSession.delivery.fillers_total} in total; speech recognition may drop some</div>
      )}
      {vals.length >= 2 && (
        <div className="pg-sub">range {fmtMetric(metric, Math.min(...vals))} to {fmtMetric(metric, Math.max(...vals))} across {plural(vals.length, "session")}</div>
      )}
      <svg className="pg-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
        <line x1="0" x2={W} y1={BOT + 6} y2={BOT + 6} stroke="var(--border)" strokeWidth="1" />
        {metric === "length" && (
          <g>
            <line x1="0" x2={W} y1={y(150)} y2={y(150)} stroke="var(--text-muted)" strokeWidth="1" strokeDasharray="4 3" opacity="0.7" />
            <text x={W - 2} y={y(150) - 2} textAnchor="end" fontSize="6" fill="var(--text-muted)">2:30 guide</text>
          </g>
        )}
        {pts.length >= 3 && (
          <polyline className="pg-line" points={pts.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke="var(--viz-1)" strokeOpacity="0.6" strokeWidth="1.5" strokeLinejoin="round" />
        )}
        {pts.map((p) => {
          const s = sessions[p.i]!;
          const isLatest = p.i === latestIdx;
          return (
            <a key={s.id} href={`#/s/${encodeURIComponent(s.id)}`}>
              <title>{`${monthDay(s.created_at)} · ${ROUND_LABEL[s.round] ?? s.round}: ${fmtMetric(metric, p.v)}`}</title>
              <circle cx={p.x} cy={p.y} r={isLatest ? 4.5 : 3.5} fill="var(--viz-1)" />
              {isLatest && <text x={p.x} y={p.y - 7} textAnchor="middle" fontSize="7" fontWeight="600" fill="var(--text)">{fmtMetric(metric, p.v)}</text>}
            </a>
          );
        })}
      </svg>
      <div className="pg-cap">
        {plural(sessions.length, "session")}
        {metric === "fillers" ? " · Lower bound; no target." : metric !== "length" ? " · No target." : ""}
        {est && " · ~ estimated"}
      </div>
    </Card>
  );
}

export function sessionLabel(s: ProgressSession): string {
  return `${monthDay(s.created_at)} ${ROUND_SHORT[s.round] ?? s.round}`;
}
