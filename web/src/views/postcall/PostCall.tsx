// Post-call and planning views (ui-shell-wizard.md §9.1, Gate 18-21). App.tsx and Prepare import these.
import { useState } from "react";
import type { ReactNode } from "react";
import { CircleDot, TriangleAlert } from "lucide-react";
import type { ErrorStage, JobProgress, Session, SessionDetail } from "../../../../server/types.ts";
import { api } from "../../api.ts";
import { errMsg, fmtDuration, MODE_LABEL, ROUND_LABEL } from "../../util.ts";
import { monthDay } from "../feedback/derive.ts";
import Callout from "../../components/Callout.tsx";
import Card from "../../components/Card.tsx";
import Page from "../../components/Page.tsx";
import PageHeader from "../../components/PageHeader.tsx";
import Pill from "../../components/Pill.tsx";
import StageProgress from "../../components/StageProgress.tsx";
import { hrefs } from "../../shell/routes.ts";
import { errorSteps, processingSteps } from "./stages.ts";
import type { ProcessingPhase } from "./stages.ts";
import "./postcall.css";

const LEAVE_NOTE = "You can leave this page; it keeps going.";
const BACK = { label: "Sessions", href: hrefs.list() };

/** Post-call views are narrow reading pages. `bare` skips the Page for a caller that already renders inside one. */
function Shell({ bare, children }: { bare?: boolean; children: ReactNode }) {
  return bare ? <>{children}</> : <Page width="narrow">{children}</Page>;
}

function titleFor(phase: ProcessingPhase): string {
  return phase === "planning" ? "Planning your interview" : phase === "wrapping_up" ? "Getting your transcript" : "Writing your notes";
}
function estimateFor(phase: ProcessingPhase, session: Session): string | null {
  if (phase === "planning") {
    return `Usually under a minute${session.input.follow_up_of ? " (up to two for a follow-up round)" : ""}.`;
  }
  return phase === "analyzing" ? "This takes about a minute." : null;
}

function metaFor(session: Session, phase: ProcessingPhase) {
  const i = session.input;
  if (phase === "planning") {
    return (
      <>
        <Pill>{ROUND_LABEL[i.round] ?? i.round}</Pill>
        <Pill>{i.difficulty[0].toUpperCase() + i.difficulty.slice(1)}</Pill>
        <Pill>{i.length_min} min</Pill>
        {i.follow_up_of && <span className="muted small">Follow-up</span>}
      </>
    );
  }
  const callSec = session.started_at && session.ended_at
    ? Math.max(0, Math.round((Date.parse(session.ended_at) - Date.parse(session.started_at)) / 1000))
    : null;
  return (
    <>
      {session.mode && <Pill>{MODE_LABEL[session.mode] ?? session.mode}</Pill>}
      {callSec !== null && Number.isFinite(callSec) && <Pill><span className="pc-mono">{fmtDuration(callSec)}</span>&nbsp;call</Pill>}
      <Pill>{monthDay(session.created_at)}</Pill>
    </>
  );
}

export function ProcessingView(p: { session: Session; job?: JobProgress | null; phase: ProcessingPhase; bare?: boolean }) {
  const { session, phase } = p;
  const { steps, live, startedAt } = processingSteps(session, p.job, phase);
  const estimate = estimateFor(phase, session);
  return (
    <Shell bare={p.bare}><div className="pc">
      <PageHeader back={BACK} title={session.title} meta={metaFor(session, phase)} />
      <StageProgress
        title={titleFor(phase)}
        steps={steps}
        live={live}
        startedAt={startedAt}
        note={estimate ? `${estimate} ${LEAVE_NOTE}` : LEAVE_NOTE}
      />
    </div></Shell>
  );
}

const ERROR_HEADING: Record<ErrorStage, string> = {
  plan: "Planning failed",
  transcript: "Couldn't fetch the transcript",
  feedback: "Couldn't write your notes",
  call: "The call didn't finish cleanly",
};

export function ErrorView(p: { detail: SessionDetail; onChanged: () => void | Promise<void> }) {
  const { detail } = p;
  const s = detail.session;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const stage = s.error?.stage ?? "plan";
  const steps = errorSteps(detail);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr(null);
    try { await fn(); await p.onChanged(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Shell><div className="pc">
      <PageHeader back={BACK} title={s.title} />
      <Card className="pc-card">
        <div className="pc-head">
          <span className="pc-tile pc-tile--danger" aria-hidden="true"><TriangleAlert size={20} /></span>
          <div className="pc-text">
            <h2 className="pc-h">{ERROR_HEADING[stage]}</h2>
            <p className="pc-msg" role="alert">{s.error?.message ?? "Unknown error."}</p>
          </div>
        </div>
        <div className="row pc-row">
          {stage === "plan" && <button className="btn btn-primary" disabled={busy} onClick={() => run(() => api.startPlan(s.id))}>Retry planning</button>}
          {stage === "transcript" && <button className="btn btn-primary" disabled={busy} onClick={() => run(() => api.finish(s.id))}>Retry fetching transcript</button>}
          {stage === "feedback" && <button className="btn btn-primary" disabled={busy} onClick={() => run(() => api.retryFeedback(s.id))}>Retry feedback</button>}
          {stage === "call" && <button className="btn btn-primary" disabled={busy} onClick={() => run(() => api.finish(s.id))}>Finish and get notes</button>}
          <a className="btn" href={hrefs.list()}>Sessions</a>
        </div>
        {err && <Callout tone="danger" role="alert">{err}</Callout>}
      </Card>
      {steps && <StageProgress title="Where it stopped" steps={steps} live={null} />}
    </div></Shell>
  );
}

export function StuckLiveView(p: { detail: SessionDetail; onChanged: () => void | Promise<void> }) {
  const s = p.detail.session;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const finish = async () => {
    setBusy(true); setErr(null);
    try { await api.finish(s.id); await p.onChanged(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Shell><div className="pc">
      <PageHeader back={BACK} title={s.title} />
      <Card className="pc-card">
        <div className="pc-head">
          <span className="pc-tile" aria-hidden="true"><CircleDot size={20} /></span>
          <div className="pc-text">
            <h2 className="pc-h">This session is marked live but has no active view.</h2>
          </div>
        </div>
        <div className="row pc-row">
          <button className="btn btn-primary" disabled={busy} onClick={finish}>Finish and get notes</button>
          <a className="btn" href={hrefs.list()}>Sessions</a>
        </div>
        {err && <Callout tone="danger" role="alert">{err}</Callout>}
      </Card>
    </div></Shell>
  );
}
