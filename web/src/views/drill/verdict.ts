import type { DrillVerdict, SessionStatus } from "../../../../server/types.ts";
import type { PillTone } from "../../components/Pill.tsx";

export function verdictPill(verdict: DrillVerdict | null, status?: SessionStatus): { label: string; tone: PillTone } {
  switch (verdict) {
    case "improved": return { label: "Improved", tone: "success" };
    case "partly": return { label: "Partly better", tone: "accent" };
    case "same": return { label: "No clear change", tone: "neutral" };
    case "worse": return { label: "Weaker", tone: "warning" };
    case "not_answered": return { label: "No answer recorded", tone: "neutral" };
  }
  if (status === "error") return { label: "Not compared", tone: "warning" };
  if (status === "live") return { label: "In progress", tone: "neutral" };
  return { label: "Comparing…", tone: "neutral" };
}
