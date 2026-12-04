// The two participant tiles plus the reconnect overlay. The candidate ring is the Phonic speech
// signal OR the local VAD (instant onset, like Meet); only VAD flips cause a render here.
import { memo, useCallback, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import type { InterviewPhase } from "../../phonic/client.ts";
import { candidateActive, initials } from "./derive.ts";
import type { LevelBus } from "./levels.ts";
import { useLevelDriver } from "./levels.ts";
import { ParticipantTile } from "./ParticipantTile.tsx";
import type { ThinkingState } from "./thinking.ts";

interface Props {
  phase: InterviewPhase | null;
  interviewerName: string;
  interviewerTitle: string;
  interviewerHue: number;
  interviewerSpeaking: boolean;
  candidateName: string;
  candidatePlate: string;
  candidateHue: number;
  userSpeaking: boolean;
  muted: boolean;
  bus: LevelBus;
  /** Mic-driven interviewer state (call-sync); null when idle. Optional so older callers keep working. */
  thinking?: ThinkingState;
}

export const Stage = memo(function Stage(p: Props) {
  const selfRef = useRef<HTMLDivElement | null>(null);
  const [vad, setVad] = useState(false);
  const onVad = useCallback((on: boolean) => setVad(on), []);
  const metering = !p.muted && p.phase !== "ended";
  useLevelDriver(p.bus, selfRef, onVad, metering);

  const joining = p.phase === null || p.phase === "idle" || p.phase === "connecting";
  const selfActive = candidateActive({ phase: p.phase ?? "idle", muted: p.muted, userSpeaking: p.userSpeaking }, vad);
  const reconnecting = p.phase === "reconnecting";
  // Checked at render as well as cleared by the machine (G8): never with the interviewer or candidate speaking.
  const status = p.phase === "live" && !p.interviewerSpeaking && !p.userSpeaking ? (p.thinking ?? null) : null;

  return (
    <div className="call-stage" data-dim={reconnecting ? "true" : "false"}>
      <div className="call-stage-grid">
        <ParticipantTile
          kind="interviewer"
          initials={initials(p.interviewerName)}
          hue={p.interviewerHue}
          plateName={p.interviewerName}
          plateTitle={joining ? "Joining…" : p.interviewerTitle}
          label={`${p.interviewerName}, interviewer`}
          active={p.interviewerSpeaking}
          status={status}
        />
        <ParticipantTile
          kind="self"
          tileRef={selfRef}
          initials={initials(p.candidateName)}
          hue={p.candidateHue}
          plateName={p.candidatePlate}
          plateTitle="Candidate"
          label={`${p.candidatePlate}, candidate`}
          active={selfActive}
          muted={p.muted}
        />
      </div>
      {reconnecting && (
        <div className="call-reconnect">
          <div className="call-reconnect-card">
            <LoaderCircle className="call-spin" size={22} aria-hidden="true" />
            <span>Reconnecting… your interview is paused</span>
          </div>
        </div>
      )}
    </div>
  );
});
