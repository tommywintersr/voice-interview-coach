// Progress tab panels (docs/plans/ui-overhaul.md §7.7; docs/plans/progress.md §5 with the gate override applied).
// Each export is the body of one tab: Competencies (matrix, then the Drills section, then the next-step card),
// Delivery (charts or table), Outcomes and Stories (divider rows; a story opens a Sheet).
import { useState } from "react";
import type { CompetencyObs, ProgressPayload, ProgressSession, ProgressStory, RepOverview, RepSuggestion } from "../../../../server/types.ts";
import InfoTip from "../../components/InfoTip.tsx";
import { ListRow, ListRows } from "../../components/ListRow.tsx";
import NextStepCard from "../../components/NextStepCard.tsx";
import Pill from "../../components/Pill.tsx";
import Section from "../../components/Section.tsx";
import SegmentedControl from "../../components/SegmentedControl.tsx";
import Sheet from "../../components/Sheet.tsx";
import { outcomeStatus, toneToStatus } from "../../components/status.ts";
import { hrefs, useHashParam } from "../../shell/routes.ts";
import { errMsg, go, OUTCOME_LABEL, ROUND_LABEL } from "../../util.ts";
import { betterLine, calloutText, drillRows, drillsHref, readVoice } from "../reps/derive.ts";
import { startRep } from "../reps/start.ts";
import "../reps/reps.css";
import Card from "../../components/Card.tsx";
import { MetricCard, SignalMark, sessionLabel } from "./charts.tsx";
import { FILLERS_NOT_COUNTED_LINE, fillersNotCounted } from "./real.ts";
import "./real.css";

/** Mirrors server/stories.ts OPENING_WORDS (the web never imports server values). */
const OPENING_WORDS = 20;
import { fmtMetric, lastColumns, metricValue, monthDay, MAX_COLUMNS, obsWords, plural, ROUND_SHORT, SIGNAL_WORD, type MetricKey } from "./derive.ts";

const sessionHref = (id: string) => hrefs.session(id);

/** The "How this is counted" text for the competency matrix (lives in the header InfoTip). */
export function CountingNote() {
  return (
    <>
      <p>The notes tag each of your answers with up to two competencies. Counting is done in code from the notes you already read: &ldquo;What went well&rdquo; on one side, &ldquo;Improvements&rdquo; and &ldquo;Gaps&rdquo; on the other. The model never gives a score.</p>
      <ul className="pg-how-list">
        <li><b>Praised</b>: at least one tagged answer has a strength, none has a fix.</li>
        <li><b>Mixed</b>: both a strength and a fix on tagged answers.</li>
        <li><b>To fix</b>: only fixes.</li>
        <li><b>No comment</b>: tagged, but no strength or fix landed on it.</li>
      </ul>
      <p>The notes always list a few strengths and a few fixes, so one competency often rests on one to three answers. Read it as a pointer to the notes, not a grade. Gaps with no answer attached are not counted.</p>
    </>
  );
}

/* ---------------- Competencies ---------------- */

export function Competencies({ data, counted, reps }: { data: ProgressPayload; counted: ProgressSession[]; reps: RepOverview | null }) {
  const tagged = counted.filter((s) => s.tagged);
  const untagged = counted.filter((s) => !s.tagged);
  const cols = lastColumns(tagged);
  const info = data.competencies;
  const obsOf = (s: ProgressSession, id: string): CompetencyObs | undefined => s.competencies.find((c) => c.id === id);
  const rows = info.filter((c) => cols.some((s) => obsOf(s, c.id)));
  const unobserved = info.filter((c) => !rows.includes(c));
  const withUnplaced = cols.filter((s) => s.unplaced_gaps > 0);
  const unplacedTotal = withUnplaced.reduce((n, s) => n + s.unplaced_gaps, 0);
  const suggestion = reps?.suggestions[0] ?? null;
  const drills = reps ? drillRows(reps, Date.now()) : [];
  return (
    <div className="pg-panel">
      {counted.length === 0 && <p className="muted">No counted session yet, so there is nothing to compare.</p>}
      {cols.length > 0 && (
        <div className="pg-block">
          {tagged.length > cols.length && <p className="muted small pg-cap-line">Showing the last {MAX_COLUMNS} of {tagged.length}.</p>}
          <div className="pg-scroll">
            <table className="pg-table pg-comp">
              <thead>
                <tr>
                  <th scope="col" className="pg-th-name"><span className="sr-only">Competency</span></th>
                  {cols.map((s) => (
                    <th scope="col" key={s.id} className="pg-th-col">
                      <a href={sessionHref(s.id)} title={s.title}>
                        <span className="pg-th-date">{monthDay(s.created_at)}</span>
                        <span className="pg-th-round">{ROUND_SHORT[s.round] ?? s.round}</span>
                      </a>
                    </th>
                  ))}
                  <th scope="col" className="pg-th-latest">Latest</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => {
                  let latest: CompetencyObs | undefined;
                  for (const s of cols) latest = obsOf(s, c.id) ?? latest;
                  return (
                    <tr key={c.id}>
                      <th scope="row" className="pg-td-name" title={c.blurb}>{c.label}</th>
                      {cols.map((s) => {
                        const o = obsOf(s, c.id);
                        if (!o) return <td key={s.id} className="pg-cell" />;
                        const words = `${SIGNAL_WORD[o.signal]}: ${obsWords(o)}`;
                        return (
                          <td key={s.id} className="pg-cell">
                            <a href={sessionHref(s.id)} title={`${monthDay(s.created_at)} · ${ROUND_LABEL[s.round] ?? s.round} · ${words}`} className="pg-markLink">
                              <SignalMark signal={o.signal} />
                              <span className="sr-only">{words}</span>
                            </a>
                          </td>
                        );
                      })}
                      <td className="pg-td-latest">
                        {latest && <>{SIGNAL_WORD[latest.signal]} · {plural(latest.answers, "answer")}</>}
                        <a className="pg-practise" href={drillsHref({ competency: c.id })}>Practise<span className="sr-only"> {c.label}</span></a>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <ul className="pg-legend" aria-label="Legend">
            {(["praised", "mixed", "to_fix", "none"] as const).map((k) => (
              <li key={k}><SignalMark signal={k} /> {SIGNAL_WORD[k]}</li>
            ))}
            <li className="muted">Empty: no answer was tagged with it.</li>
          </ul>
          {unobserved.length > 0 && (
            <p className="muted small">
              Not tagged in any answer yet:{" "}
              {unobserved.map((c, i) => (
                <span key={c.id}>
                  {i > 0 && " · "}{c.label}
                  <a className="pg-practise-line" href={drillsHref({ competency: c.id })}> Practise<span className="sr-only"> {c.label}</span></a>
                </span>
              ))}
            </p>
          )}
          {unplacedTotal > 0 && (
            <p className="muted small">
              {plural(unplacedTotal, "gap")} in the notes {unplacedTotal === 1 ? "is" : "are"} not tied to an answer and {unplacedTotal === 1 ? "is" : "are"} not counted here:{" "}
              {withUnplaced.map((s, i) => (
                <span key={s.id}>{i > 0 && ", "}<a href={sessionHref(s.id)}>{monthDay(s.created_at)} {ROUND_SHORT[s.round] ?? s.round}</a></span>
              ))}
            </p>
          )}
        </div>
      )}
      {untagged.length > 0 && (
        <p className="muted small">
          {plural(untagged.length, "session")} {untagged.length === 1 ? "has" : "have"} notes from before competency tags:{" "}
          {untagged.map((s, i) => (
            <span key={s.id}>{i > 0 && ", "}<a href={sessionHref(s.id)}>{s.title}</a></span>
          ))}
          . Re-run {untagged.length === 1 ? "its" : "their"} notes to include {untagged.length === 1 ? "it" : "them"}.
        </p>
      )}

      {drills.length > 0 && (
        <Section id="pg-drills" title="Drills" divider
          info={<InfoTip label="What drills are here">Drills are short practice reps. They are shown here, not counted in the competency table. Last 30 days.</InfoTip>}>
          <ListRows label="Drill takes by competency">
            {drills.map((r) => (
              <ListRow
                key={r.id} href={drillsHref({ competency: r.id })} title={r.label} subtitle={betterLine(r)}
                meta={r.last ? <Pill size="sm" status={toneToStatus(r.last.tone)} srLabel={`Last: ${r.last.label}`}>{r.last.label}</Pill> : undefined}
              />
            ))}
          </ListRows>
        </Section>
      )}

      {suggestion && <PractiseCard suggestion={suggestion} />}
    </div>
  );
}

/* ---------------- Delivery ---------------- */

const METRICS: Array<{ key: MetricKey; head: string }> = [
  { key: "length", head: "Answer length (median)" },
  { key: "talk", head: "Talk ratio (% you)" },
  { key: "fillers", head: "Um / uh per minute" },
  { key: "pace", head: "Words per minute" },
];

export function Delivery({ counted, real = false }: { counted: ProgressSession[]; real?: boolean }) {
  const cols = lastColumns(counted);
  // `dview`, not `view`: the page's Practice / Real switch owns `view` (G27).
  const [view, setView] = useHashParam("dview", ["charts", "table"] as const, "charts", { persistKey: "progress:delivery-view" });
  // G17: uploaded recordings carry no um/uh counts; say so instead of showing dashes.
  const noFillers = real && fillersNotCounted(counted);
  if (counted.length === 0) return <div className="pg-panel"><p className="muted">No counted session yet, so there is no delivery to show.</p></div>;
  return (
    <div className="pg-panel">
      <div className="pg-delivery-head">
        <p className="muted small pg-cap-line">Rounds and lengths differ, so compare like with like.{counted.length > cols.length && ` Showing the last ${MAX_COLUMNS} of ${counted.length}.`}</p>
        <SegmentedControl label="Delivery view" value={view} onChange={setView}
          options={[{ value: "charts", label: "Charts" }, { value: "table", label: "Table" }]} />
      </div>
      <div hidden={view !== "charts"}>
        <div className="pg-cards">
          {METRICS.map((m) => (m.key === "fillers" && noFillers
            ? (
              <Card key={m.key} className="pg-card" padding="compact">
                <div className="pg-card-title">Um / uh</div>
                <p className="pg-fillers-note">{FILLERS_NOT_COUNTED_LINE}</p>
              </Card>
            )
            : <MetricCard key={m.key} metric={m.key} sessions={cols} />))}
        </div>
      </div>
      <div hidden={view !== "table"}>
        <div className="pg-scroll">
          <table className="pg-table">
            <thead>
              <tr>
                <th scope="col">Session</th>
                {METRICS.map((m) => <th scope="col" key={m.key}>{m.head}</th>)}
              </tr>
            </thead>
            <tbody>
              {cols.map((s) => (
                <tr key={s.id}>
                  <th scope="row"><a href={sessionHref(s.id)}>{sessionLabel(s)}</a></th>
                  {METRICS.map((m) => (
                    <td key={m.key}>
                      {m.key === "fillers" && real && metricValue(s, m.key) == null ? "Not counted" : fmtMetric(m.key, metricValue(s, m.key))}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/* ---------------- Outcomes ---------------- */

export function Outcomes({ sessions }: { sessions: ProgressSession[] }) {
  const list = [...sessions].reverse();
  const short = sessions.filter((s) => !s.enough_signal).length;
  return (
    <div className="pg-panel">
      <p className="muted small pg-cap-line">
        Each is the notes&rsquo; estimate for one session, not a prediction.
        {short > 0 && ` ${plural(short, "short session")} listed here, not counted elsewhere.`}
      </p>
      <ListRows label="Session outcomes">
        {list.map((s) => (
          <ListRow
            key={s.id} href={sessionHref(s.id)} title={s.title}
            subtitle={`${monthDay(s.created_at)} · ${ROUND_LABEL[s.round] ?? s.round}`}
            meta={!s.enough_signal
              ? <Pill status="neutral">Too short</Pill>
              : s.outcome
                ? <Pill status={outcomeStatus(s.outcome)}>{OUTCOME_LABEL[s.outcome] ?? s.outcome}</Pill>
                : <Pill status="neutral">No estimate</Pill>}
          />
        ))}
      </ListRows>
    </div>
  );
}

/* ---------------- Stories ---------------- */

export function Stories({ data }: { data: ProgressPayload }) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const labels = new Map(data.competencies.map((c) => [c.id, c.label]));
  const byId = new Map(data.sessions.map((s) => [s.id, s]));
  const reused = data.stories.filter((s) => s.session_count >= 2);
  const once = data.stories.filter((s) => s.session_count < 2);
  const current = openKey ? data.stories.find((s) => s.key === openKey) ?? null : null;

  const row = (st: ProgressStory) => {
    const first = st.uses[0] ? byId.get(st.uses[0].session_id) : undefined;
    const when = first ? `${monthDay(first.created_at)} · ${ROUND_LABEL[first.round] ?? first.round}` : null;
    const comps = st.competencies.map((c) => labels.get(c) ?? c).join(", ");
    const summary = st.session_count >= 2 ? comps : [when, comps].filter(Boolean).join(" · ");
    return (
      <ListRow
        key={st.key} onClick={() => setOpenKey(st.key)} title={st.label} subtitle={summary || undefined} selected={st.key === openKey}
        meta={(
          <span className="pg-story-meta">
            {st.word_for_word >= 2 && <Pill size="sm" status="watch">Word for word</Pill>}
            <Pill size="sm" status="neutral">{plural(st.session_count, "session")}</Pill>
          </span>
        )}
      />
    );
  };

  const uses = current
    ? [...new Set(current.uses.map((u) => u.session_id))].map((id) => byId.get(id)).filter((s): s is ProgressSession => !!s)
    : [];
  return (
    <div className="pg-panel">
      {data.stories.length === 0 && <p className="muted">No stories found in the notes yet.</p>}
      {reused.length > 0
        ? (
          <Section id="pg-reused" title="Used in more than one session">
            <ListRows label="Stories used in more than one session">{reused.map(row)}</ListRows>
          </Section>
        )
        : data.stories.length > 0 && <p className="muted">No example used in more than one session yet.</p>}
      {once.length > 0 && (
        <Section id="pg-once" title={`Used once (${once.length})`} divider>
          <ListRows label="Stories used once">{once.map(row)}</ListRows>
        </Section>
      )}
      <Sheet open={!!current} onClose={() => setOpenKey(null)} title={current?.label ?? "Story"}>
        {current && (
          <div className="pg-sheet">
            <div className="pg-story-facts">
              <Pill size="sm" status="neutral">{plural(current.session_count, "session")}</Pill>
              {current.job_count > 1 && <Pill size="sm" status="neutral">{plural(current.job_count, "job")}</Pill>}
              {current.competencies.map((c) => <Pill size="sm" status="neutral" key={c}>{labels.get(c) ?? c}</Pill>)}
            </div>
            {current.other_labels.length > 0 && <p className="muted small">Also called: {current.other_labels.join("; ")}</p>}
            {current.word_for_word >= 2 && (
              <p className="pg-wfw small">
                You opened this story with the same {OPENING_WORDS} words in {plural(current.word_for_word, "session")}. A story that comes out word for word can sound rehearsed: next time, tell it from another angle (start with the result, or with the person you had to convince).
              </p>
            )}
            <h3 className="pg-sheet-h">Used in</h3>
            <ListRows label="Sessions that used this story">
              {uses.map((s) => (
                <ListRow key={s.id} href={sessionHref(s.id)} title={s.title} subtitle={`${monthDay(s.created_at)} · ${ROUND_LABEL[s.round] ?? s.round}`} />
              ))}
            </ListRows>
          </div>
        )}
      </Sheet>
    </div>
  );
}

/* ---------------- Next step (generic-drills.md §7.4, Gates 12 and 14) ---------------- */

/** "Weakest right now: X (n to fix, k praised over s sessions)." It names one competency, always with its counts. The tab's NextStepCard. */
export function PractiseCard({ suggestion }: { suggestion: RepSuggestion }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const start = async () => {
    if (!suggestion.item_id) return;
    setBusy(true); setErr(null);
    try {
      const id = await startRep(suggestion.item_id, readVoice());
      if (id) go(`/s/${id}`);
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <NextStepCard
      title="Practise next"
      reason={<>{calloutText(suggestion)} <a href={drillsHref({ competency: suggestion.competency })}>See the drills</a></>}
      action={
        <>
          {suggestion.item_id
            ? <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void start()}>Practise it</button>
            : <a className="btn btn-primary" href={drillsHref({ competency: suggestion.competency })}>Practise it</a>}
          {err && <p className="muted small" role="alert">{err}</p>}
        </>
      }
    />
  );
}
