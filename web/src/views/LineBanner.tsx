// Global phone-line banner (BUILD-round2 user decision). Mounted once by App.tsx above <main>.
// Shows whenever the line is armed: "Phone line open for: <title> · closes in m:ss · [Open] [Close line]".
// Also shows a "may still be open" banner with Disarm now when the line state stays unknown.
import { useCallback, useEffect, useRef, useState } from "react";
import { Phone, PhoneOff, TriangleAlert } from "lucide-react";
import type { PhoneLine } from "../../../server/types.ts";
import { api } from "../api.ts";
import { errMsg, fmtDuration, go } from "../util.ts";
import Callout from "../components/Callout.tsx";
import Pill from "../components/Pill.tsx";
import "./CallIn.css";

const LINE_CHANGED_EVENT = "phoneline:changed"; // dispatched by CallIn after arm / extend / close
const POLL_ARMED_MS = 3000;
const POLL_IDLE_MS = 10000;

export default function LineBanner(props: { currentSessionId?: string | null }) {
  const [line, setLine] = useState<PhoneLine | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [offsetMs, setOffsetMs] = useState(0);
  const [unknownStreak, setUnknownStreak] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const titleFor = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const l = await api.phoneLine();
      setLine(l);
      setUnknownStreak((n) => (l.state === "unknown" ? n + 1 : 0));
      const id = l.state === "armed" ? l.armed_session_id : null;
      if (!id) { setExpiresAt(null); titleFor.current = null; setTitle(null); return; }
      const st = await api.inboundStatus(id);
      setOffsetMs(Date.parse(st.server_now) - Date.now());
      setExpiresAt(st.expires_at ? Date.parse(st.expires_at) : null);
      if (titleFor.current !== id) {
        const list = await api.listSessions();
        titleFor.current = id;
        setTitle(list.find((x) => x.id === id)?.title ?? "a practice session");
      }
    } catch {
      /* the server may be restarting; keep the last state */
    }
  }, []);

  const armed = line?.state === "armed";
  useEffect(() => {
    void load();
    const t = setInterval(load, armed ? POLL_ARMED_MS : POLL_IDLE_MS);
    const on = () => void load();
    window.addEventListener(LINE_CHANGED_EVENT, on);
    return () => { clearInterval(t); window.removeEventListener(LINE_CHANGED_EVENT, on); };
  }, [load, armed]);

  useEffect(() => {
    if (!armed) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [armed]);

  const close = async () => {
    setBusy(true); setErr(null);
    try { setLine(await api.disarmLine()); window.dispatchEvent(new Event(LINE_CHANGED_EVENT)); }
    catch (e) { setErr(errMsg(e)); }
    finally { setBusy(false); void load(); }
  };

  if (armed && line?.armed_session_id) {
    const id = line.armed_session_id;
    const left = expiresAt ? Math.max(0, Math.round((expiresAt - (now + offsetMs)) / 1000)) : null;
    return (
      <Callout tone="info" icon={Phone} size="sm" role="status" className="callin-banner">
        <div className="callin-banner-row">
          <Pill status="good" lead="dot" size="sm">Line open</Pill>
          <span className="callin-banner-text">
            Phone line open for: <strong>{title ?? "…"}</strong>
            {left !== null && <> · closes in <span className="callin-banner-time">{fmtDuration(left)}</span></>}
          </span>
          <span className="callin-banner-actions">
            {props.currentSessionId !== id && (
              <button className="btn btn-sm callin-banner-btn" onClick={() => go(`/s/${encodeURIComponent(id)}`)}>Open</button>
            )}
            <button className="btn btn-sm callin-banner-btn" onClick={close} disabled={busy}>Close line</button>
          </span>
          {err && <span className="callin-banner-err">{err}</span>}
        </div>
      </Callout>
    );
  }

  // Unknown for two polls in a row (not just the second the server takes to check on boot).
  if (line?.state === "unknown" && unknownStreak >= 2) {
    return (
      <Callout tone="danger" icon={TriangleAlert} size="sm" role="alert" className="callin-banner">
        <div className="callin-banner-row">
          <Pill status="problem" size="sm">Line may be open</Pill>
          <span className="callin-banner-text">The phone line may still be open.</span>
          <span className="callin-banner-actions">
            <button className="btn btn-sm callin-banner-btn" onClick={close} disabled={busy}><PhoneOff size={14} aria-hidden="true" /> Disarm now</button>
          </span>
          {err && <span className="callin-banner-err">{err}</span>}
        </div>
      </Callout>
    );
  }
  return null;
}
