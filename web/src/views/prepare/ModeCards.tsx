// "How do you want to practice?": three mode cards. Texts and handlers as before; adds the Recommended and line-state pills.
import { Monitor, PhoneIncoming, PhoneOutgoing } from "lucide-react";
import type { PhoneLine, Session } from "../../../../server/types.ts";
import Card from "../../components/Card.tsx";
import Pill from "../../components/Pill.tsx";
import type { Status } from "../../components/status.ts";
import type { PracticeMode } from "../Prepare.tsx";
import "./prepare.css";

function linePill(line: PhoneLine | null, sessionId: string): { label: string; status: Status; lead?: "dot" } | null {
  if (!line) return null;
  if (line.state === "no_number") return { label: "No number", status: "problem" };
  if (line.state === "armed") {
    return line.armed_session_id === sessionId
      ? { label: "Open for this session", status: "good", lead: "dot" }
      : { label: "Open for another session", status: "watch" };
  }
  if (line.state === "unknown") return { label: "Line status unknown", status: "watch" };
  return { label: "Line idle", status: "neutral" };
}

export default function ModeCards(props: {
  session: Session; line: PhoneLine | null; phoneEnabled: boolean; phoneHint: string | null; onChoose: (m: PracticeMode) => void;
  /** A page that cannot offer Call me (debriefs) says why here; the card stays disabled and the "Set MY_PHONE_NUMBER" hint is not shown. */
  phoneUnavailable?: string;
}) {
  const { session: s, line } = props;
  const phoneOn = props.phoneEnabled && !props.phoneUnavailable;
  const otherHoldsLine = line?.state === "armed" && line.armed_session_id !== s.id;
  const dialNote = !line
    ? "Call the practice line from your phone."
    : line.state === "no_number"
      ? "No phone number is attached to the agent yet."
      : otherHoldsLine
        ? "The line is open for another session right now."
        : line.number_display
          ? `Call ${line.number_display} from your phone.`
          : "Call the practice line from your phone.";
  const lp = linePill(line, s.id);
  return (
    <section aria-labelledby="pp-modes-h" className="pp-modes-wrap">
      <h2 className="pp-h" id="pp-modes-h">How do you want to practice?</h2>
      <div className="pp-modes">
        <Card className="pp-mode" padding="default">
          <span className="pp-mode-icon" aria-hidden="true"><Monitor size={20} /></span>
          <h3 className="pp-mode-title">In browser <Pill size="sm" status="neutral" bold>Recommended</Pill></h3>
          <p className="pp-mode-text">Talk to the interviewer here. Use headphones so it doesn't hear itself.</p>
          <div className="pp-mode-go"><button type="button" className="btn btn-primary" onClick={() => props.onChoose("web")}>Start in browser</button></div>
        </Card>

        <Card className="pp-mode" padding="default">
          <span className="pp-mode-icon" aria-hidden="true"><PhoneIncoming size={20} /></span>
          <h3 className="pp-mode-title">Dial in {lp && <Pill size="sm" status={lp.status} lead={lp.lead}>{lp.label}</Pill>}</h3>
          <p className="pp-mode-text">{dialNote} The line opens for this interview for 10 minutes.</p>
          <div className="pp-mode-go"><button type="button" className="btn" onClick={() => props.onChoose("call_in")}>Open the line</button></div>
        </Card>

        {/* Picking the card only opens the Call me screen; nothing dials until "Call me now" there. */}
        <Card className={`pp-mode${phoneOn ? "" : " pp-mode--disabled"}`} padding="default">
          <span className="pp-mode-icon" aria-hidden="true"><PhoneOutgoing size={20} /></span>
          <h3 className="pp-mode-title">Call me {!phoneOn && !props.phoneUnavailable && <Pill size="sm" status="neutral">Set MY_PHONE_NUMBER</Pill>}</h3>
          <p className="pp-mode-text" id="pp-call-me-note">
            {phoneOn
              ? `The interviewer rings your phone${props.phoneHint ? ` (${props.phoneHint})` : ""}. Pick up when it rings; headphones help.`
              : props.phoneUnavailable ?? "Add MY_PHONE_NUMBER to .env and restart the server to switch this on."}
          </p>
          {phoneOn && (
            <div className="pp-mode-go">
              <button type="button" className="btn" aria-describedby="pp-call-me-note" onClick={() => props.onChoose("call")}>Call my phone</button>
            </div>
          )}
        </Card>
      </div>
    </section>
  );
}
