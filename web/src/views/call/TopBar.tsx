// Top bar: session title + connection chip on the left, the call timer pinned top-right.
import { memo } from "react";
import type { InterviewPhase } from "../../phonic/client.ts";
import { CallTimer } from "./CallTimer.tsx";
import { ConnectionChip } from "./ConnectionChip.tsx";

interface Props {
  title: string;
  phase: InterviewPhase | null;
  joining: boolean;
  readyAtMs: number | null;
  lengthMin: number;
  announce: (msg: string) => void;
}

export const TopBar = memo(function TopBar(p: Props) {
  return (
    <header className="call-topbar">
      <div className="call-topbar-left">
        <h1 className="call-title" title={p.title}>{p.title}</h1>
        <ConnectionChip phase={p.phase} joining={p.joining} />
      </div>
      <CallTimer readyAtMs={p.readyAtMs} lengthMin={p.lengthMin} running={p.phase !== "ended"} announce={p.announce} />
    </header>
  );
});
