// The connection chip: the shared Pill (feedback-ui.md §3.1), never a call-local copy.
import { memo } from "react";
import Pill from "../../components/Pill.tsx";
import type { InterviewPhase } from "../../phonic/client.ts";
import { chipFor } from "./derive.ts";

export const ConnectionChip = memo(function ConnectionChip({ phase, joining }: { phase: InterviewPhase | null; joining: boolean }) {
  const c = chipFor(phase, joining);
  return (
    <Pill tone={c.tone} variant="soft" size="md" icon={c.icon} className={c.className} title={`Connection: ${c.label}`}>
      {c.label}
    </Pill>
  );
});
