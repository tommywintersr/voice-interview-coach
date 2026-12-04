// Elapsed time against the planned length, always visible top-right. The only component that
// re-renders every second.
import { memo, useEffect, useRef, useState } from "react";
import { AlarmClock, Clock } from "lucide-react";
import { timerStatus } from "./derive.ts";
import type { TimerStatus } from "./derive.ts";

interface Props {
  readyAtMs: number | null;
  lengthMin: number;
  running: boolean;
  announce: (msg: string) => void;
}

export const CallTimer = memo(function CallTimer({ readyAtMs, lengthMin, running, announce }: Props) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!running) return;
    setNow(performance.now());
    const t = setInterval(() => setNow(performance.now()), 1000);
    return () => clearInterval(t);
  }, [running]);

  const elapsed = readyAtMs !== null ? (now - readyAtMs) / 1000 : 0;
  const info = timerStatus(elapsed, lengthMin);

  const lastStatus = useRef<TimerStatus>("normal");
  useEffect(() => {
    if (readyAtMs === null || info.status === lastStatus.current) return;
    const prev = lastStatus.current;
    lastStatus.current = info.status;
    if (info.status === "warn" && prev === "normal") announce("2 minutes left");
    if (info.status === "over") announce("Planned time reached. The interviewer will wrap up.");
  }, [info.status, readyAtMs, announce]);

  const Icon = info.status === "normal" ? Clock : AlarmClock;
  return (
    <div
      className="call-timer"
      data-status={info.status}
      data-idle={readyAtMs === null ? "true" : "false"}
      title={info.tooltip}
      role="timer"
      aria-label={`Elapsed ${info.label.replace(" / ", " of ")}`}
    >
      <Icon className="call-timer-icon" size={16} aria-hidden="true" />
      <span className="call-timer-text">{info.label}</span>
      <span className="call-timer-bar" aria-hidden="true">
        <span className="call-timer-fill" data-progress={Math.round(info.progress * 100)} ref={(el) => {
          if (el) el.style.setProperty("--call-progress", info.progress.toFixed(4));
        }} />
      </span>
    </div>
  );
});
