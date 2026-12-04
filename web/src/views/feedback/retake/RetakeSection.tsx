// "Re-take a question" (the Answers tab's last section, ui-overhaul.md §7.3). Row buttons are outlined: the page's one
// filled button is the Summary tab's NextStepCard. The drill overview is fetched once by the page (useDrillOverview)
// and shared with the NextStepCard and the answer Sheet.
import { useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import type { DrillOverview, DrillTarget } from "../../../../../server/types.ts";
import { api } from "../../../api.ts";
import { errMsg, fmtDuration, go } from "../../../util.ts";
import Collapsible from "../../../components/Collapsible.tsx";
import Pill from "../../../components/Pill.tsx";
import { verdictPill } from "../../drill/verdict.ts";
import { RETAKE_CAP } from "../../drill/constants.ts";
import { REAL_RETAKE_NOTICE } from "../real.ts";
import "../../drill/drill.css";

export const BLOCK_REASON: Record<string, string> = {
  not_asked: "Not asked in this session",
  cap: `${RETAKE_CAP} of ${RETAKE_CAP} used`,
  busy: "A re-take is in progress",
};

/** data: undefined while loading, null after an error (err holds the message). */
export interface OverviewState { data: DrillOverview | null | undefined; err: string | null }

export function useDrillOverview(parentId: string, enabled: boolean): OverviewState {
  const [state, setState] = useState<OverviewState>({ data: undefined, err: null });
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    api.drillOverview(parentId)
      .then((d) => { if (alive) setState({ data: d, err: null }); })
      .catch((e) => { if (alive) setState({ data: null, err: errMsg(e) }); });
    return () => { alive = false; };
  }, [parentId, enabled]);
  return state;
}

function Row({ parentId, t }: { parentId: string; t: DrillTarget }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const start = async () => {
    if (!t.source) return;
    setBusy(true); setErr(null);
    try {
      const { id } = await api.createDrill(parentId, t.source);
      go(`/s/${id}`);
    } catch (e) {
      setErr(errMsg(e));
      setBusy(false);
    }
  };
  const live = t.attempts.find((a) => a.status === "live" || a.status === "wrapping_up" || a.status === "analyzing");
  const reason = t.blocked ? BLOCK_REASON[t.blocked] : null;
  return (
    <li className="rt-row">
      <span className="rt-row-label">{t.label}</span>
      {t.priority && <Pill size="sm">{t.priority}</Pill>}
      {t.source?.kind === "improvement" && <Pill size="sm" tone="neutral">From your notes</Pill>}
      {t.pending_id ? (
        <button type="button" className="btn rt-row-btn" onClick={() => go(`/s/${t.pending_id}`)}>Continue</button>
      ) : t.blocked ? (
        t.blocked === "busy" && live
          ? <a className="rt-reason" href={`#/s/${live.id}`}>{reason}</a>
          : <span className="rt-reason">{reason}</span>
      ) : (
        <button type="button" className="btn rt-row-btn rt-btn" disabled={busy || !t.source} onClick={() => void start()}>
          <RotateCcw size={14} aria-hidden="true" /> {t.attempts.length ? "Again" : "Redo"}
        </button>
      )}
      {t.attempts.length > 0 && (
        <div className="rt-chips">
          {t.attempts.map((a) => {
            const vp = verdictPill(a.verdict, a.status);
            return (
              <a key={a.id} className="rt-chip" href={`#/s/${a.id}`}>
                <Pill size="sm" tone={vp.tone}>#{a.attempt} {vp.label}{a.after_sec != null ? ` · ${fmtDuration(a.after_sec)}` : ""}</Pill>
              </a>
            );
          })}
        </div>
      )}
      {err && <p className="rt-err rt-redo-err" role="alert">{err}</p>}
    </li>
  );
}

export default function RetakeSection({ parentId, overview, real = false }: { parentId: string; overview: OverviewState; real?: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const data = overview.data ?? null;
  const err = overview.err;

  const total = data ? data.targets.reduce((n, t) => n + t.attempts.length, 0) : 0;
  const isOpen = open ?? total > 0;
  return (
    <Collapsible
      id="retakes"
      title="Re-take a question"
      icon={RotateCcw}
      open={isOpen}
      onOpenChange={setOpen}
      meta={total > 0 ? <Pill size="sm" srLabel={`${total} re-takes`}>{total}</Pill> : undefined}
    >
      <div className="rt-section">
        {real
          ? <p className="rt-muted rt-small">Answer one question again, about 2 to 5 minutes. Up to {RETAKE_CAP} tries per question. {REAL_RETAKE_NOTICE}</p>
          : <p className="rt-muted rt-small">Answer one question again with the same interviewer, about 2 to 5 minutes. Up to {RETAKE_CAP} tries per question.</p>}
        {err && <p className="rt-err" role="alert">{err}</p>}
        {overview.data === undefined && !err && <p className="rt-muted">Loading…</p>}
        {data && data.targets.length === 0 && <p className="rt-muted">Nothing to re-take in this session.</p>}
        {data && data.targets.length > 0 && (
          <ul className="rt-rows">{data.targets.map((t) => <Row key={t.key} parentId={parentId} t={t} />)}</ul>
        )}
      </div>
    </Collapsible>
  );
}
