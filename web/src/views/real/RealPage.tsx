// Session page for a real interview that has no notes yet (G15): the import and notes jobs (StageProgress from the
// running job, as DrillPage does), the "Which voice is you?" wait, and a failed run with Retry. App.tsx polls the
// session while it is analyzing and renders this; a finished real session falls through to the Notes page.
import { useState } from "react";
import { RotateCcw } from "lucide-react";
import type { JobStep, SessionDetail } from "../../../../server/types.ts";
import { api } from "../../api.ts";
import { errMsg } from "../../util.ts";
import { hrefs } from "../../shell/routes.ts";
import Callout from "../../components/Callout.tsx";
import Page from "../../components/Page.tsx";
import PageHeader from "../../components/PageHeader.tsx";
import Pill from "../../components/Pill.tsx";
import StageProgress from "../../components/StageProgress.tsx";
import { fmtDay } from "../dates.ts";
import SpeakerPick from "./SpeakerPick.tsx";
import { isSwappedError, REAL_ROUNDS } from "./form.ts";
import "./real.css";

/** A running real job drives the rows; otherwise one honest active row (nothing invented). */
function runSteps(detail: SessionDetail): { steps: JobStep[]; live: string | null; startedAt: string; title: string } {
  const job = detail.job;
  if (job && job.state === "running" && (job.kind === "real_import" || job.kind === "real_notes")) {
    return {
      steps: job.steps, live: job.live ?? null, startedAt: job.started_at,
      title: job.kind === "real_import" ? "Reading your recording" : "Writing your notes",
    };
  }
  const since = detail.session.updated_at;
  return {
    steps: [{ key: "working", label: "Working on your interview", state: "active", started_at: since, ended_at: null, detail: null }],
    live: null, startedAt: since, title: "Working on your interview",
  };
}

export default function RealPage({ detail, onChanged }: { detail: SessionDetail; onChanged: () => void }) {
  const s = detail.session;
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const round = REAL_ROUNDS.find((r) => r.id === s.real?.real_round)?.label ?? "Interview";
  const day = s.real?.real_date ? fmtDay(s.real.real_date) : "";
  const header = (
    <PageHeader
      size="object"
      back={{ label: "Real interviews", href: hrefs.list("tab=real") }}
      title={s.title}
      meta={(
        <span className="rl-meta">
          <Pill>Real interview</Pill>
          <span>{round}{day ? ` · ${day}` : ""}</span>
        </span>
      )}
    />
  );

  const retry = async () => {
    setBusy(true); setErr(null);
    try { await api.retryFeedback(s.id); onChanged(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };

  if (s.status === "needs_input") {
    return (
      <Page header={header}>
        <SpeakerPick id={s.id} onDone={onChanged} />
      </Page>
    );
  }

  if (s.status === "error") {
    const swapped = isSwappedError(s.error?.message);
    const failed = detail.job && detail.job.state === "error" ? detail.job.steps : null;
    return (
      <Page header={header}>
        <div className="rl-stack">
          <Callout tone="danger" role="alert" title="Something went wrong">
            {s.error?.message ?? "Unknown error."}
          </Callout>
          {picking ? (
            <SpeakerPick id={s.id} onDone={() => { setPicking(false); onChanged(); }} />
          ) : (
            <div className="rl-actions">
              {swapped ? (
                <button type="button" className="btn btn-primary" onClick={() => setPicking(true)}>Pick your voice again</button>
              ) : (
                <>
                  <button type="button" className="btn btn-primary rl-btn" disabled={busy} onClick={() => void retry()}>
                    <RotateCcw size={16} aria-hidden="true" /> Retry
                  </button>
                  {s.real?.speakers && (
                    <button type="button" className="btn" onClick={() => setPicking(true)}>Pick your voice again</button>
                  )}
                </>
              )}
            </div>
          )}
          {err && <Callout tone="danger" role="alert">{err}</Callout>}
          {failed && <StageProgress title="Where it stopped" steps={failed} live={null} />}
        </div>
      </Page>
    );
  }

  const { steps, live, startedAt, title } = runSteps(detail);
  return (
    <Page header={header}>
      <StageProgress title={title} steps={steps} live={live} startedAt={startedAt} note="You can leave this page; it keeps going." />
    </Page>
  );
}
