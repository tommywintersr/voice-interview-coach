import { useEffect, useRef, useState } from "react";
import type { Session } from "../../../server/types.ts";
import { api } from "../api.ts";
import { errMsg, fmtDuration, useElapsed } from "../util.ts";
import Callout from "../components/Callout.tsx";
import Card from "../components/Card.tsx";
import Page from "../components/Page.tsx";
import PageHeader from "../components/PageHeader.tsx";
import { hrefs } from "../shell/routes.ts";
import "./CallIn.css";

type Phase = "idle" | "dialing" | "on_call" | "timeout";

export default function CallMe({ session, onDone }: { session: Session; onDone: () => void }) {
  const [phase, setPhase] = useState<Phase>(session.status === "live" ? "on_call" : "idle");
  const [startedAt, setStartedAt] = useState<number | null>(session.status === "live" && session.started_at ? Date.parse(session.started_at) : null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sec = useElapsed(startedAt);
  const finishing = useRef(false);
  const limitMs = (session.input.length_min + 10) * 60_000;

  const finish = async () => {
    if (finishing.current) return;
    finishing.current = true;
    setBusy(true);
    try { await api.finish(session.id); onDone(); }
    catch (e) { setErr(errMsg(e)); finishing.current = false; setBusy(false); }
  };

  const dial = async () => {
    setErr(null); setBusy(true); setPhase("dialing");
    try { await api.callMe(session.id); setStartedAt(Date.now()); setPhase("on_call"); }
    catch (e) { setErr(errMsg(e)); setPhase("idle"); }
    finally { setBusy(false); }
  };

  const end = async () => {
    setBusy(true); setErr(null);
    try { await api.cancelCall(session.id); await finish(); }
    catch (e) { setErr(errMsg(e)); setBusy(false); }
  };

  useEffect(() => {
    if (phase !== "on_call") return;
    const begun = startedAt ?? Date.now();
    const t = setInterval(async () => {
      if (Date.now() - begun > limitMs) { setPhase("timeout"); clearInterval(t); return; }
      try {
        const st = await api.callStatus(session.id);
        if (st.ended) { clearInterval(t); finish(); }
      } catch (e) { setErr(errMsg(e)); }
    }, 5000);
    return () => clearInterval(t);
  }, [phase, startedAt]);

  return (
    <Page width="narrow">
      <PageHeader title={session.title} back={{ label: "Sessions", href: hrefs.list() }} />
      <Card className="ci-card">
      {phase === "idle" && (
        <>
          <h2>Call my phone</h2>
          <p>The interviewer will call you. Pick up when it rings; headphones help.</p>
          <div className="row">
            <button className="btn btn-primary" onClick={dial} disabled={busy}>Call me now</button>
            <button className="btn" onClick={onDone}>Back</button>
          </div>
        </>
      )}
      {phase === "dialing" && <p className="stage"><span className="pulse" aria-hidden="true" /> Placing the call…</p>}
      {phase === "on_call" && (
        <>
          <h2>On the call</h2>
          <p className="callin-timer" aria-live="off">{fmtDuration(sec)}</p>
          <p className="muted">Target length {session.input.length_min} minutes. Notes appear when the call ends.</p>
          <button className="btn btn-danger" onClick={end} disabled={busy}>End call</button>
        </>
      )}
      {phase === "timeout" && (
        <>
          <h2>Still waiting?</h2>
          <p>The call should be over by now. Finish up to fetch the transcript and write notes.</p>
          <button className="btn btn-primary" onClick={finish} disabled={busy}>Finish and get notes</button>
        </>
      )}
      {err && <Callout tone="danger" role="alert" className="ci-callout">{err}</Callout>}
      </Card>
    </Page>
  );
}
