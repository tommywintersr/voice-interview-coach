// Status pills for the Drills family (ui-overhaul.md §4.2). The derive functions keep returning today's tones (check-reps-ui
// asserts them); this file maps a {label, tone} pair onto the four statuses, with the lead mark and bold label §4.2 names.
import Pill from "../../components/Pill.tsx";
import type { PillTone } from "../../components/Pill.tsx";
import { toneToStatus } from "../../components/status.ts";
import type { Status } from "../../components/status.ts";

export interface PillSpecIn { label: string; tone: PillTone }

/** Drill compare and rep target maps (§4.2): "Partly better" neutral and bold, "Partly met" watch, in-progress states lead with a mark. */
export function pillStatus(p: PillSpecIn): { status: Status; lead?: "spinner" | "dot"; bold?: boolean } {
  switch (p.label) {
    case "Partly better": return { status: "neutral", bold: true };
    case "Partly met": return { status: "watch" };
    case "Comparing…":
    case "Reviewing…": return { status: "neutral", lead: "spinner" };
    case "In progress": return { status: "neutral", lead: "dot" };
    default: return { status: toneToStatus(p.tone) };
  }
}

/** One status pill from a derive result. */
export function StatusText({ p, size }: { p: PillSpecIn; size?: "sm" | "md" }) {
  const s = pillStatus(p);
  return <Pill status={s.status} lead={s.lead} bold={s.bold} size={size}>{p.label}</Pill>;
}

/** Sets `window.location.hash` to an href from `shell/routes.ts` hrefs. */
export function goHref(href: string): void {
  window.location.hash = href;
}
