// A debrief session's page (G19): ready, processing, done, error. Data from GET /api/sessions/:id/debrief.
import { useCallback, useEffect, useRef, useState } from "react";
import { RotateCcw, Trash2 } from "lucide-react";
import type { AppConfigPublic, DebriefView, SessionDetail } from "../../../../server/types.ts";
import { api } from "../../api.ts";
import { errMsg, ROUND_LABEL } from "../../util.ts";
import { hrefs } from "../../shell/routes.ts";
import { goHref } from "../drill/pills.tsx";
import Callout from "../../components/Callout.tsx";
import Page from "../../components/Page.tsx";
import PageHeader from "../../components/PageHeader.tsx";
import Skeleton from "../../components/Skeleton.tsx";
import StageProgress from "../../components/StageProgress.tsx";
import ModeCards from "../prepare/ModeCards.tsx";
import { ProcessingView } from "../postcall/PostCall.tsx";
import { errorSteps } from "../postcall/stages.ts";
import DebriefViewPanel from "./DebriefView.tsx";
import { REAL_ROUNDS } from "./form.ts";
import "./debrief.css";

const BACK = { label: "Sessions", href: hrefs.list() };

export default function DebriefPage(props: {
  detail: SessionDetail;
  config: AppConfigPublic | null;
  onChoose: (m: "web" | "call_in") => void;
  onChanged: () => void;
}) {
  const { detail, onChoose, onChanged } = props;
  const s = detail.session;
  const spec = s.debrief;
  const [view, setView] = useState<DebriefView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<Parameters<typeof ModeCards>[0]["line"]>(null);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const v = await api.getDebrief(s.id);
      if (alive.current) { setView(v); setErr(null); }
    } catch (e) {
      if (alive.current) setErr(errMsg(e));
    }
  }, [s.id]);

  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; }; }, [load, s.status]);
  useEffect(() => {
    if (s.status !== "ready") return;
    api.phoneLine().then((l) => { if (alive.current) setLine(l); }).catch(() => {});
  }, [s.status]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr(null);
    try { await fn(); onChanged(); await load(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const roundLabel = spec ? REAL_ROUNDS.find((r) => r.id === spec.real_round)?.label ?? ROUND_LABEL[spec.real_round] ?? spec.real_round : "";
  const meta = spec && <span className="rt-meta">Debrief · {roundLabel} · {spec.real_date}</span>;
  const header = <PageHeader size="object" back={BACK} title={s.title} meta={meta} />;
  const errLine = err && <Callout tone="danger" role="alert" className="db-callout">{err}</Callout>;
  const delSession = (
    <button type="button" className="btn btn-danger-quiet db-btn" disabled={busy} onClick={() => {
      if (!window.confirm("Delete this debrief from this computer? This can't be undone.")) return;
      void run(async () => { await api.deleteSession(s.id); goHref(hrefs.list()); });
    }}>
      <Trash2 size={16} aria-hidden="true" /> Delete session
    </button>
  );

  const page = (children: React.ReactNode) => <Page header={header}>{children}</Page>;

  switch (s.status) {
    case "ready":
      return page(
        <div className="db-stack">
          <p className="db-note">
            Talk it through while it is fresh. Say "the interviewer", not names. What you say goes to Phonic and Claude; nothing from the real interview was recorded.
          </p>
          <ModeCards session={s} line={line} phoneEnabled={false} phoneHint={null} phoneUnavailable="Not available for debriefs yet." onChoose={(m) => { if (m === "web" || m === "call_in") onChoose(m); }} />
          {errLine}
          <div className="db-actions">{delSession}</div>
        </div>,
      );
    case "wrapping_up":
    case "analyzing":
      return <ProcessingView session={s} job={detail.job} phase={s.status} />;
    case "done":
      if (!view) {
        return err ? page(
          <Callout tone="danger" role="alert">
            {err}
            <div className="db-actions"><button type="button" className="btn btn-sm" onClick={() => void load()}><RotateCcw size={16} aria-hidden="true" /> Retry</button></div>
          </Callout>,
        ) : page(
          <div className="db-stack" aria-busy="true"><Skeleton shape="tile" /><Skeleton shape="row" /><Skeleton shape="row" /></div>,
        );
      }
      return <DebriefViewPanel session={s} view={view} onChanged={() => { onChanged(); void load(); }} />;
    case "error": {
      const stage = s.error?.stage;
      const failed = errorSteps(detail);
      return page(
        <div className="db-stack">
          <Callout tone="danger" role="alert" title={`Something went wrong${stage ? ` (${stage})` : ""}`}>
            {s.error?.message ?? "Unknown error."}
          </Callout>
          <div className="db-actions">
            <button type="button" className="btn btn-primary db-btn" disabled={busy}
              onClick={() => void run(() => (stage === "feedback" ? api.retryFeedback(s.id) : api.finish(s.id)))}>
              <RotateCcw size={16} aria-hidden="true" /> Retry
            </button>
            {delSession}
          </div>
          {errLine}
          {failed && <StageProgress title="Where it stopped" steps={failed} live={null} />}
        </div>,
      );
    }
    default:
      return page(
        <>
          <p className="db-muted">This debrief isn't ready yet.</p>
          <div className="db-actions">{delSession}</div>
          {errLine}
        </>,
      );
  }
}
