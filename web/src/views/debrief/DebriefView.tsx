// The finished debrief (G19): gut read, questions, process facts, follow-ups, next round, deletes.
// An object page (R3): header with key facts, URL tabs, a Details rail, and one next-step card (R11).
import { useState } from "react";
import { ArrowRight, Check, CloudOff, Copy, EyeOff, RotateCcw, Trash2 } from "lucide-react";
import type { DebriefView as DebriefViewData, Session } from "../../../../server/types.ts";
import { api } from "../../api.ts";
import { errMsg, ROUND_LABEL } from "../../util.ts";
import { hrefs, useHashParam } from "../../shell/routes.ts";
import Callout from "../../components/Callout.tsx";
import Collapsible from "../../components/Collapsible.tsx";
import DetailsRail, { DetailsToggle } from "../../components/DetailsRail.tsx";
import Menu from "../../components/Menu.tsx";
import NextStepCard from "../../components/NextStepCard.tsx";
import Page from "../../components/Page.tsx";
import PageHeader from "../../components/PageHeader.tsx";
import Pill from "../../components/Pill.tsx";
import Section from "../../components/Section.tsx";
import Tabs, { TabPanel } from "../../components/Tabs.tsx";
import { toneToStatus } from "../../components/status.ts";
import { goHref } from "../drill/pills.tsx";
import { canRetake, followUpText, nextRoundHref, offersRetake, REAL_ROUNDS, STATUS_LABEL, STATUS_TONE } from "./form.ts";
import "./debrief.css";
import PhonicCleanupLine from "../../components/PhonicCleanupLine.tsx";

export const DEBRIEF_RAIL_KEY = "app.rail.debrief";
const TAB_KEYS = ["questions", "process", "next"] as const;
type TabKey = typeof TAB_KEYS[number];
const STATUS_RANK = { weak: 0, unsure: 1, solid: 2 } as const;

export default function DebriefViewPanel(props: { session: Session; view: DebriefViewData; onChanged: () => void }) {
  const { session: s, view, onChanged } = props;
  const d = view.debrief;
  const spec = view.spec;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [outline, setOutline] = useState<Record<number, boolean>>({});
  const [tab, setTab] = useHashParam<TabKey>("tab", TAB_KEYS, "questions");

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const delPhonic = () => {
    if (!window.confirm("Delete the audio and transcript of this call from Phonic? Your notes here stay.")) return;
    void run(async () => { await api.deletePhonicData(s.id); onChanged(); });
  };
  const delSession = () => {
    if (!window.confirm("Delete this debrief from this computer? This can't be undone.")) return;
    void run(async () => { await api.deleteSession(s.id); goHref(hrefs.list()); });
  };
  const retake = (index: number) => {
    void run(async () => {
      const { id } = await api.createDrill(s.id, { kind: "debrief", index });
      goHref(hrefs.session(id));
    });
  };
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { setErr("Couldn't copy. Select the text and copy it by hand."); }
  };

  const roundLabel = REAL_ROUNDS.find((r) => r.id === spec.real_round)?.label ?? ROUND_LABEL[spec.real_round] ?? spec.real_round;
  const meta = <span className="rt-meta">Debrief · {roundLabel} · {spec.real_date}</span>;
  const errLine = err && <Callout tone="danger" role="alert" className="db-callout">{err}</Callout>;
  const menu = (
    <Menu label="More actions" items={[
      ...(!s.phonic_deleted ? [{ label: "Delete from Phonic", icon: CloudOff, disabled: busy, onSelect: delPhonic }] : []),
      { label: "Delete session", icon: Trash2, danger: true, disabled: busy, onSelect: delSession },
    ]} />
  );
  const rail = (
    <DetailsRail
      persistKey={DEBRIEF_RAIL_KEY}
      facts={[
        { label: "Round", value: roundLabel },
        { label: "Date", value: spec.real_date },
        { label: "Recap", value: s.phonic_deleted ? "Deleted from Phonic" : "Still stored at Phonic" },
        ...(d && d.removed_count > 0 ? [{ label: "Checked", value: `${d.removed_count} point${d.removed_count === 1 ? "" : "s"} removed because the recap didn't support ${d.removed_count === 1 ? "it" : "them"}.` }] : []),
      ]}
    >
      {!s.phonic_deleted && (
        <div className="db-rail-extra">
          <p>Your recap includes the company's questions. Delete it from Phonic when you have what you need.</p>
          <button type="button" className="btn btn-sm db-btn" disabled={busy} onClick={delPhonic}><CloudOff size={16} aria-hidden="true" /> Delete from Phonic</button>
        </div>
      )}
      <PhonicCleanupLine id={s.id} cleanup={s.phonic_cleanup} onChanged={onChanged} />
    </DetailsRail>
  );

  if (!d) {
    return (
      <Page
        header={<PageHeader size="object" back={{ label: "Sessions", href: hrefs.list() }} title={s.title} meta={meta} actions={<><DetailsToggle persistKey={DEBRIEF_RAIL_KEY} />{menu}</>} />}
        rail={rail}
      >
        <p className="db-muted">No notes were saved for this debrief.</p>
        {errLine}
      </Page>
    );
  }

  const next = d.next_round;
  const nextHref = nextRoundHref({ company: s.input.company, role: s.input.role, round: next?.likely_round });
  const hasProcess = d.process_facts.length > 0 || d.follow_up_points.length > 0;
  const tabs: Array<{ key: TabKey; label: string; count?: number }> = [
    { key: "questions", label: "Questions", count: d.questions.length },
    ...(hasProcess ? [{ key: "process" as const, label: "Process and follow-up" }] : []),
    ...(next ? [{ key: "next" as const, label: "Next round" }] : []),
  ];
  const active: TabKey = tabs.some((t) => t.key === tab) ? tab : "questions";

  // The weakest recalled question that can be re-taken (private ones never are).
  let weakest = -1;
  d.questions.forEach((q, i) => {
    if (!canRetake(q)) return;
    if (weakest < 0 || STATUS_RANK[q.status] < STATUS_RANK[d.questions[weakest].status]) weakest = i;
  });
  const weakQ = weakest >= 0 && d.questions[weakest].status !== "solid" ? d.questions[weakest] : null;

  return (
    <Page
      header={(
        <PageHeader
          size="object"
          back={{ label: "Sessions", href: hrefs.list() }}
          title={s.title}
          meta={meta}
          subtitle="Based on your recap, so read it as your memory of the interview, not a record of it."
          actions={<><DetailsToggle persistKey={DEBRIEF_RAIL_KEY} />{menu}</>}
          tabs={<Tabs idBase="db" tabs={tabs} active={active} onSelect={setTab} label="Debrief sections" />}
        />
      )}
      rail={rail}
    >
      <TabPanel idBase="db" k="questions" active={active}>
        <div className="db-stack">
          {!d.enough_signal && (
            <Callout tone="warning" className="db-callout">There wasn't much to work with in this recap, so the notes below are thin.</Callout>
          )}
          <Section id="db-gut" title="Gut read"><p className="db-p">{d.gut_read}</p></Section>

          <Section id="db-q" title="Questions you recalled">
            {offersRetake(d.questions) && (
              <p className="db-note">A re-take puts the question, as you recalled it, into the interviewer's prompt at Phonic.</p>
            )}
            {d.questions.length === 0 ? <p className="db-muted">No questions came through.</p> : (
              <ol className="db-qs">
                {d.questions.map((q, i) => (
                  <li key={i} className="db-q">
                    <div className="db-q-head">
                      <Pill status={toneToStatus(STATUS_TONE[q.status])}>{STATUS_LABEL[q.status]}</Pill>
                      {q.private && <span className="db-hint db-private" title="Pay or logistics: shown here only, never reused in a re-take"><EyeOff size={14} aria-hidden="true" /> Private</span>}
                    </div>
                    <p className="db-q-text">{q.text}</p>
                    {q.quote && <blockquote className="db-quote">{q.quote}</blockquote>}
                    <p className="db-p">{q.assessment}</p>
                    {q.better_outline.length > 0 && (
                      <Collapsible id={`db-outline-${i}`} headingLevel={3} title="A stronger outline" open={!!outline[i]} onOpenChange={(v) => setOutline((o) => ({ ...o, [i]: v }))}>
                        <ol className="db-list">{q.better_outline.map((b, j) => <li key={j}>{b}</li>)}</ol>
                      </Collapsible>
                    )}
                    {q.facts_used.length > 0 && (
                      <p className="db-hint">Used: {q.facts_used.map((f) => `${f.fact} (${f.source === "career_history" ? "career history" : "your recap"})`).join("; ")}</p>
                    )}
                    {canRetake(q) ? (
                      <div className="db-actions">
                        <button type="button" className="btn btn-sm db-btn" disabled={busy} onClick={() => retake(i)}>
                          <RotateCcw size={16} aria-hidden="true" /> Re-take this question
                        </button>
                      </div>
                    ) : (
                      <p className="db-hint">Private items are not re-taken.</p>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </Section>

          {errLine}

          {weakQ ? (
            <NextStepCard
              title="Re-take your weakest question"
              reason={weakQ.text}
              action={(
                <button type="button" className="btn btn-primary db-btn" disabled={busy} onClick={() => retake(weakest)}>
                  <RotateCcw size={16} aria-hidden="true" /> Re-take it
                </button>
              )}
            />
          ) : next ? (
            <NextStepCard
              title="Plan the next round"
              reason={next.likely_round ? `Likely: ${ROUND_LABEL[next.likely_round] ?? next.likely_round}.` : "Set up your next practice."}
              action={<a className="btn db-btn" href={nextHref}>Practise the next round <ArrowRight size={16} aria-hidden="true" /></a>}
            />
          ) : null}
        </div>
      </TabPanel>

      {hasProcess && (
        <TabPanel idBase="db" k="process" active={active}>
          <div className="db-stack">
            {d.process_facts.length > 0 && (
              <Section id="db-pf" title="What you learned about the process">
                <ul className="db-list">
                  {d.process_facts.map((f, i) => (
                    <li key={i}>{f.fact}{f.quote && <blockquote className="db-quote">{f.quote}</blockquote>}</li>
                  ))}
                </ul>
              </Section>
            )}
            {d.follow_up_points.length > 0 && (
              <Section
                id="db-fu" title="Points for your follow-up note"
                actions={(
                  <button type="button" className="btn btn-sm db-btn" onClick={() => void copy(followUpText(d.follow_up_points))}>
                    {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />} {copied ? "Copied" : "Copy"}
                  </button>
                )}
              >
                <ul className="db-list">{d.follow_up_points.map((p, i) => <li key={i}>{p}</li>)}</ul>
                <span className="sr-only" role="status">{copied ? "Copied to the clipboard" : ""}</span>
              </Section>
            )}
          </div>
        </TabPanel>
      )}

      {next && (
        <TabPanel idBase="db" k="next" active={active}>
          <Section id="db-nx" title="Next round">
            {next.likely_round && <p className="db-p">Likely: <b>{ROUND_LABEL[next.likely_round] ?? next.likely_round}</b></p>}
            {next.focus.length > 0 && <ul className="db-list">{next.focus.map((f, i) => <li key={i}>{f}</li>)}</ul>}
            <div className="db-actions">
              <a className="btn db-btn" href={nextHref}>Practise the next round <ArrowRight size={16} aria-hidden="true" /></a>
            </div>
          </Section>
        </TabPanel>
      )}
    </Page>
  );
}
