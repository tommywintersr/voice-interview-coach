// "Dial in": he calls the practice line (docs/plans/phone-in.md §7). The view is a function of InboundStatus +
// PhoneLine. One poll: inbound-status every 2 s. The countdown uses the server clock (expires_at − server_now).
import { RETAKE_SHOWN_MIN } from "./drill/constants.ts";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Clock, LoaderCircle, Phone, PhoneCall, PhoneOff, Plus, RotateCcw, UserX, X } from "lucide-react";
import type { InboundStatus, PhoneLine, Session } from "../../../server/types.ts";
import { api } from "../api.ts";
import { errMsg, fmtDuration, go } from "../util.ts";
import Callout from "../components/Callout.tsx";
import Card from "../components/Card.tsx";
import Page from "../components/Page.tsx";
import PageHeader from "../components/PageHeader.tsx";
import Pill from "../components/Pill.tsx";
import "./CallIn.css";

const POLL_MS = 2000;
export const LINE_CHANGED_EVENT = "phoneline:changed";
const announceLine = () => window.dispatchEvent(new Event(LINE_CHANGED_EVENT));

function useNow(): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

export default function CallIn(props: { session: Session; onBack: () => void; onEnded: () => void }) {
  const { session: s } = props;
  const [st, setSt] = useState<InboundStatus | null>(null);
  const [line, setLine] = useState<PhoneLine | null>(null);
  const [offsetMs, setOffsetMs] = useState(0); // server clock − client clock
  const [busy, setBusy] = useState<null | "arm" | "close" | "extend" | "end" | "notme" | "disarm">(null);
  const [err, setErr] = useState<string | null>(null);
  const [includeBg, setIncludeBg] = useState(false);
  const [engaged, setEngaged] = useState(s.call_in?.state === "armed" || (s.status === "live" && s.mode === "call_in"));
  const ended = useRef(false);
  const now = useNow();

  const take = useCallback((x: InboundStatus) => {
    setSt(x);
    setOffsetMs(Date.parse(x.server_now) - Date.now());
    if (x.state === "armed" || x.state === "on_call") setEngaged(true);
  }, []);

  const refreshLine = useCallback(async () => {
    try { setLine(await api.phoneLine()); } catch (e) { setErr(errMsg(e)); }
  }, []);

  useEffect(() => { void refreshLine(); }, [refreshLine]);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const x = await api.inboundStatus(s.id);
        if (alive) take(x);
      } catch (e) {
        if (alive) setErr(errMsg(e));
      }
    };
    void tick();
    const t = setInterval(tick, POLL_MS);
    return () => { alive = false; clearInterval(t); };
  }, [s.id, take]);

  // A normal end: the server has started the notes; hand back to the session page (analyzing → Feedback).
  useEffect(() => {
    if (!st || ended.current) return;
    if (st.state === "ended" && st.conversation_id) {
      ended.current = true;
      announceLine();
      props.onEnded();
    }
  }, [st]);

  const run = async (kind: NonNullable<typeof busy>, fn: () => Promise<unknown>) => {
    setBusy(kind); setErr(null);
    try { await fn(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(null); announceLine(); void refreshLine(); }
  };

  const open = () => run("arm", async () => { setEngaged(true); take(await api.armInbound(s.id, { include_background: includeBg })); });
  const close = () => run("close", async () => { await api.disarmLine(); take(await api.inboundStatus(s.id)); });
  const extend = () => run("extend", async () => { take(await api.extendInbound(s.id)); });
  const endCall = () => run("end", async () => { await api.cancelCall(s.id); take(await api.inboundStatus(s.id)); });
  const notMe = () => run("notme", async () => {
    try { await api.cancelCall(s.id); } catch { /* already ended; arm resets the session anyway */ }
    take(await api.armInbound(s.id, { include_background: s.call_in?.include_background ?? includeBg }));
  });
  const disarmNow = () => run("disarm", async () => { setLine(await api.disarmLine()); });

  const state = st?.state ?? "idle";
  const lineState = st?.line ?? line?.state ?? "unknown";
  const number = line?.number_display ?? null;
  const tel = line?.number_e164 ? `tel:${line.number_e164}` : null;
  const interviewer = s.plan_summary?.interviewer;
  const loaded = (
    <p className="callin-loaded">
      Loaded: <strong>{s.title}</strong>{interviewer ? <> with {interviewer.name}, {interviewer.title}</> : null}
    </p>
  );
  const message = st?.message ? <Callout tone="warning" role="status" className="ci-callout">{st.message}</Callout> : null;
  const errorLine = err ? <Callout tone="danger" role="alert" className="ci-callout">{err}</Callout> : null;

  // The page header shows the "Plan" back link only in the states that have a Back button.
  const frame = (body: ReactNode, opts: { back?: boolean; busy?: boolean } = {}) => (
    <Page width="narrow">
      <PageHeader title={s.title} back={opts.back ? { label: "Plan", onClick: props.onBack } : undefined} />
      <Card className="ci-card" id="ci-card">
        <div aria-busy={opts.busy ? "true" : undefined}>{body}</div>
      </Card>
    </Page>
  );
  // The phone-only "Call <number>" link is the primary only where nothing else on the card is (the armed state).
  const numberBlock = (callPrimary: boolean) => (
    <>
      {tel ? <a className="callin-number" href={tel}>{number}</a> : <p className="callin-number">{number ?? "the practice line"}</p>}
      {tel && number && (
        <a className={`btn${callPrimary ? " btn-primary" : ""} btn-lg ci-call`} href={tel}><Phone size={16} aria-hidden="true" /> Call {number}</a>
      )}
    </>
  );
  // One callout per view (R5): where a state already shows one, a thrown error is plain text.
  const errorText = err ? <p className="error" role="alert">{err}</p> : null;

  if (!st && !line) {
    return frame(<><p className="ci-busy"><LoaderCircle className="ci-spin" size={18} aria-hidden="true" /> Checking the phone line…</p>{errorLine}</>, { busy: true });
  }

  // 2. Arming
  if (busy === "arm" || busy === "notme") {
    return frame(
      <>
        <p className="ci-busy"><LoaderCircle className="ci-spin" size={18} aria-hidden="true" /> Setting up the line…</p>
        <p className="muted">This takes a few seconds. The number appears once Phonic confirms the update.</p>
      </>,
      { busy: true },
    );
  }

  // 5. On the call
  if (state === "on_call") {
    const startedMs = st?.started_at ? Date.parse(st.started_at) : null;
    const elapsed = startedMs ? Math.max(0, Math.round((now + offsetMs - startedMs) / 1000)) : 0;
    const mine = st?.caller_match === "match" ? " (your number)" : st?.caller_match === "mismatch" ? " (not your saved number)" : "";
    return frame(
      <>
        <div className="callin-head">
          <Pill status="good" lead="dot" icon={PhoneCall}>On the call</Pill>
        </div>
        <p className="callin-timer" aria-live="off">{fmtDuration(elapsed)}</p>
        <p className="muted">Target length {s.drill || s.rep ? RETAKE_SHOWN_MIN : s.input.length_min} minutes. The line is closed to other callers. Notes appear when you hang up.</p>
        {st?.caller_hint && <p className="callin-caller">Call from {st.caller_hint}{mine}</p>}
        {loaded}
        <div className="row">
          <button className="btn btn-danger callin-btn" onClick={endCall} disabled={!!busy}><PhoneOff size={16} aria-hidden="true" /> End call</button>
          <button className="btn callin-btn" onClick={notMe} disabled={!!busy}><UserX size={16} aria-hidden="true" /> Not me: end it and reopen the line</button>
        </div>
        {busy === "end" && <p className="muted small">Ending the call…</p>}
        {errorLine}
      </>,
    );
  }

  // 3. Armed
  if (state === "armed") {
    const left = st?.expires_at ? Math.max(0, Math.round((Date.parse(st.expires_at) - (now + offsetMs)) / 1000)) : 0;
    return frame(
      <>
        <div className="callin-head">
          <Pill status="good" lead="dot" icon={Phone}>Line open</Pill>
          <span className="callin-countdown" aria-label={`Closes in ${fmtDuration(left)}`}><Clock size={16} aria-hidden="true" /> closes in {fmtDuration(left)}</span>
        </div>
        <p className="callin-dial">Dial</p>
        {numberBlock(true)}
        {loaded}
        {errorLine ?? message}
        {st?.pending_signal && <p className="muted" role="status">A call is starting…</p>}
        {((s.plan_summary?.context?.follow_up?.handoff_shared && s.plan_summary.context.follow_up.handoff_ok) || s.plan_summary?.context?.notes) && (
          <p className="muted small">The handoff note and your notes for the interviewer are part of this call. That checkbox only controls the background summary.</p>
        )}
        <p className="muted small">Anyone who dials while the line is open hears this interview. The line closes as soon as your call connects.</p>
        <div className="row">
          <button className="btn callin-btn" onClick={close} disabled={!!busy}><X size={16} aria-hidden="true" /> Close the line</button>
          <button className="btn callin-btn" onClick={extend} disabled={!!busy}><Plus size={16} aria-hidden="true" /> 5 min</button>
        </div>
      </>,
    );
  }

  // 8. Line-level errors (no number / unknown)
  if (lineState === "no_number") {
    return frame(
      <>
        <h2>Dial in</h2>
        <Callout tone="danger" role="alert" className="ci-callout">No phone number is attached to the agent. Add one in the Phonic dashboard, then come back.</Callout>
        <div className="row"><button className="btn callin-btn" onClick={props.onBack}><ArrowLeft size={16} aria-hidden="true" /> Back</button></div>
        {errorText}
      </>,
      { back: true },
    );
  }
  if (lineState === "unknown") {
    return frame(
      <>
        <h2>Dial in</h2>
        <Callout tone="warning" role="status" className="ci-callout">The line may still be open. The server is checking it; if this stays, close it now.</Callout>
        <div className="row">
          <button className="btn btn-danger callin-btn" onClick={disarmNow} disabled={!!busy}><PhoneOff size={16} aria-hidden="true" /> Disarm now</button>
          <button className="btn callin-btn" onClick={props.onBack}><ArrowLeft size={16} aria-hidden="true" /> Back</button>
        </div>
        {errorText}
      </>,
      { back: true },
    );
  }
  if (line?.state === "armed" && line.armed_session_id && line.armed_session_id !== s.id) {
    return frame(
      <>
        <h2>Dial in</h2>
        <p>The phone line is open for another session. Close it first, or go to that session.</p>
        <div className="row">
          <button className="btn callin-btn" onClick={() => go(`/s/${encodeURIComponent(line.armed_session_id!)}`)}>Open that session</button>
          <button className="btn callin-btn" onClick={close} disabled={!!busy}><X size={16} aria-hidden="true" /> Close the line</button>
          <button className="btn callin-btn" onClick={props.onBack}><ArrowLeft size={16} aria-hidden="true" /> Back</button>
        </div>
        {errorLine}
      </>,
      { back: true },
    );
  }

  const againRow = (
    <div className="row">
      <button className="btn btn-primary callin-btn" onClick={open} disabled={!!busy}><RotateCcw size={16} aria-hidden="true" /> Open again</button>
      <button className="btn callin-btn" onClick={props.onBack}><ArrowLeft size={16} aria-hidden="true" /> Back</button>
    </div>
  );

  if (engaged) {
    // 4. Expired / disarmed
    if (state === "expired" || state === "disarmed") {
      return frame(
        <>
          <h2>The line is closed</h2>
          <p>The line closed before a call came in. If you were on a call, your notes will still appear here when it ends.</p>
          {againRow}
          {errorLine}
        </>,
        { back: true },
      );
    }
    // 6. Ended (dropped): the session is back to ready
    if (state === "ended" && !st?.conversation_id) {
      return frame(
        <>
          <h2>The call ended almost at once</h2>
          <p>Open the line and call again?</p>
          {againRow}
          {errorLine}
        </>,
        { back: true },
      );
    }
    // 8. Arm failed
    if (state === "error") {
      return frame(
        <>
          <h2>The line could not be opened</h2>
          <Callout tone="danger" role="alert" className="ci-callout">{st?.message ?? "Something went wrong."} The number is not ready; don't dial yet.</Callout>
          {againRow}
          {errorText}
        </>,
        { back: true },
      );
    }
  }

  // 1. Intro
  const hasBackground = s.input.share_background_summary;
  return frame(
    <>
      <h2>Dial in</h2>
      <p className="callin-dial">Call</p>
      {numberBlock(false)}
      <p className="muted">Open the line first, then dial. The interviewer answers, asks who's calling, and starts the interview. Hang up when it's over; your notes appear here.</p>
      {loaded}
      {hasBackground && (
        <label className="callin-check">
          <input type="checkbox" checked={includeBg} onChange={(e) => setIncludeBg(e.target.checked)} />
          Let the interviewer see my background summary on this call
        </label>
      )}
      <p className="muted small">Anyone who dials while the line is open hears this interview. Follow-up questions can still mention what you say.</p>
      <div className="row">
        <button className="btn btn-primary callin-btn" onClick={open} disabled={!!busy}><Phone size={16} aria-hidden="true" /> Open the line for 10 min</button>
        <button className="btn callin-btn" onClick={props.onBack}><ArrowLeft size={16} aria-hidden="true" /> Back</button>
      </div>
      {errorLine}
    </>,
    { back: true },
  );
}
