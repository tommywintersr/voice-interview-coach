// One participant tile: initials avatar, name plate, active-speaker ring, and (self only) the
// level meter or the muted badge. The meter reads --call-level, written by the rAF level driver.
import { memo } from "react";
import type { CSSProperties, RefObject } from "react";
import { AudioLines, MicOff } from "lucide-react";

export const LevelMeter = memo(function LevelMeter() {
  return (
    <span className="call-meter" aria-hidden="true">
      <span className="call-meter-bar" />
      <span className="call-meter-bar" />
      <span className="call-meter-bar" />
      <span className="call-meter-bar" />
    </span>
  );
});

interface Props {
  kind: "interviewer" | "self";
  initials: string;
  hue: number;
  plateName: string;
  plateTitle: string;
  /** Accessible group name, e.g. "Alex Chen, interviewer". */
  label: string;
  active: boolean;
  muted?: boolean;
  showMeter?: boolean;
  tileRef?: RefObject<HTMLDivElement | null>;
  /** Calm static label under the call-sync "listening / thinking" state (G7: sr-only text, no aria-live). */
  status?: "listening" | "thinking" | null;
}

export const ParticipantTile = memo(function ParticipantTile(p: Props) {
  const hueVars = { "--call-hue": String(p.hue) } as CSSProperties;
  return (
    <div
      ref={p.tileRef}
      className={`call-tile call-tile--${p.kind}`}
      data-active={p.active ? "true" : "false"}
      role="group"
      aria-label={p.label}
      style={hueVars}
    >
      <div className="call-avatar" aria-hidden="true"><span>{p.initials}</span></div>
      {p.active && <AudioLines className="call-tile-speaking" size={20} aria-hidden="true" />}
      {!p.active && p.status && (
        <span className="call-tile-status" data-status={p.status} aria-hidden="true">
          {p.status === "thinking" ? "Thinking…" : "Listening…"}
        </span>
      )}
      <span className="sr-only">{p.active ? "speaking" : p.status ?? ""}</span>
      <div className="call-plate">
        <span className="call-plate-name">{p.plateName}</span>
        {p.plateTitle && <span className="call-plate-title">{p.plateTitle}</span>}
      </div>
      {p.kind === "self" && (p.muted ? (
        <span className="call-muted-badge" role="img" aria-label="Your microphone is muted">
          <MicOff size={18} aria-hidden="true" />
        </span>
      ) : p.showMeter !== false ? <LevelMeter /> : null)}
    </div>
  );
});
