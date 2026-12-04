import { useCallback, useEffect, useRef, useState } from "react";
import { RotateCcw, Trash2 } from "lucide-react";
import type { AppConfigPublic, DrillView, JobStep, SessionDetail } from "../../../../server/types.ts";
import { api } from "../../api.ts";
import { errMsg } from "../../util.ts";
import { hrefs } from "../../shell/routes.ts";
import Callout from "../../components/Callout.tsx";
import Page from "../../components/Page.tsx";
import PageHeader from "../../components/PageHeader.tsx";
import Skeleton from "../../components/Skeleton.tsx";
import StageProgress from "../../components/StageProgress.tsx";
import { errorSteps } from "../postcall/stages.ts";
import DrillPrep from "./DrillPrep.tsx";
import DrillResult from "./DrillResult.tsx";
import { goHref } from "./pills.tsx";
import "./drill.css";

/** A running drill_compare job drives the rows; otherwise one honest active row (Gate 20). */
function compareSteps(detail: SessionDetail): { steps: JobStep[]; live: string | null; startedAt: string } {
  const job = detail.job;
  if (job && job.kind === "drill_compare" && job.state === "running") {
    return { steps: job.steps, live: job.live ?? null, startedAt: job.started_at };
  }
  const since = detail.session.updated_at;
  return {
    steps: [{ key: "compare", label: "Compare your two answers", state: "active", started_at: since, ended_at: null, detail: null }],
    live: null,
    startedAt: since,
  };
}

export default function DrillPage(props: {
  detail: SessionDetail;
  config: AppConfigPublic | null;
  onChoose: (m: "web" | "call_in") => void;
  onChanged: () => void;
}) {
  const { detail, onChoose, onChanged } = props;
  const s = detail.session;
  const [view, setView] = useState<DrillView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const v = await api.getDrill(s.id);
      if (alive.current) { setView(v); setErr(null); }
    } catch (e) {
      if (alive.current) setErr(errMsg(e));
    }
  }, [s.id]);

  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; }; }, [load, s.status]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr(null);
    try { await fn(); onChanged(); await load(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };

  const parentId = view?.parent?.id ?? s.drill?.parent_id ?? null;
  const backProp = parentId ? { label: "Notes", href: hrefs.session(parentId) } : { label: "Sessions", href: hrefs.list() };
  const del = (
    <button type="button" className="btn btn-danger-quiet rt-btn" disabled={busy} onClick={() => {
      if (!window.confirm("Delete this re-take from this computer? This can't be undone.")) return;
      void run(async () => { await api.deleteSession(s.id); goHref(parentId ? hrefs.session(parentId) : hrefs.list()); });
    }}>
      <Trash2 size={16} aria-hidden="true" /> Delete re-take
    </button>
  );
  const frame = (children: React.ReactNode, extra?: React.ReactNode) => (
    <Page header={<PageHeader size="object" back={backProp} title={s.title} />}>
      <div className="rt-body">
        <div>{children}</div>
        {extra}
      </div>
    </Page>
  );
  const errLine = err && <Callout tone="danger" role="alert" className="rt-callout">{err}</Callout>;

  if (!view) {
    if (err) {
      return (
        <Page header={<PageHeader size="object" back={{ label: "Sessions", href: hrefs.list() }} title={s.title} />}>
          <Callout tone="danger" role="alert">
            {err}
            <div className="rt-actions">
              <button type="button" className="btn btn-sm" onClick={() => void load()}><RotateCcw size={16} aria-hidden="true" /> Retry</button>
            </div>
          </Callout>
        </Page>
      );
    }
    return (
      <Page header={<PageHeader size="object" back={{ label: "Sessions", href: hrefs.list() }} title={s.title} />}>
        <div className="rt-skel" aria-busy="true"><Skeleton shape="row" /><Skeleton shape="tile" /><Skeleton shape="tile" /></div>
      </Page>
    );
  }

  switch (s.status) {
    case "ready":
      return <DrillPrep session={s} view={view} onChoose={onChoose} />;
    case "live":
      return frame(
        <>
          <p>This re-take is marked live but has no active view.</p>
          <div className="rt-actions">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void run(() => api.finish(s.id))}>Finish and compare</button>
          </div>
          {errLine}
        </>,
      );
    case "wrapping_up":
    case "analyzing": {
      const { steps, live, startedAt } = compareSteps(detail);
      return (
        <Page header={<PageHeader size="object" back={backProp} title={s.title} />}>
          <StageProgress title="Comparing your answers" steps={steps} live={live} startedAt={startedAt} note="You can leave this page; it keeps going." />
        </Page>
      );
    }
    case "done":
      if (view.result) return <DrillResult session={s} view={view} result={view.result} transcript={detail.transcript} onChanged={() => { onChanged(); void load(); }} />;
      return frame(<><p className="rt-muted">No comparison was saved for this re-take.</p><div className="rt-actions">{del}</div>{errLine}</>);
    case "error": {
      const stage = s.error?.stage;
      const failed = errorSteps(detail);
      return frame(
        <>
          <Callout tone="danger" role="alert" title={`Something went wrong${stage ? ` (${stage})` : ""}`}>
            {s.error?.message ?? "Unknown error."}
          </Callout>
          <div className="rt-actions">
            <button type="button" className="btn btn-primary" disabled={busy}
              onClick={() => void run(() => (stage === "feedback" ? api.retryFeedback(s.id) : api.finish(s.id)))}>
              <RotateCcw size={16} aria-hidden="true" /> Retry
            </button>
            {del}
          </div>
          {errLine}
        </>,
        failed && <StageProgress title="Where it stopped" steps={failed} live={null} />,
      );
    }
    default:
      return frame(<><p className="rt-muted">This re-take isn't ready yet.</p><div className="rt-actions">{del}</div>{errLine}</>);
  }
}
