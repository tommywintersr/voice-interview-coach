// InfoTip (ui-overhaul.md §4.1, R7): a click toggletip. The (i) button's name is the question ("How this is
// counted"); the panel repeats it as a title and holds the explanation (it may hold a link). Never for consent or
// cost lines, which stay visible text.
import { Info } from "lucide-react";
import type { ReactNode } from "react";
import Popover from "./Popover.tsx";
import type { PopoverAlign } from "./Popover.tsx";
import "./kit.css";

export interface InfoTipProps {
  label: string;          // names the question; the button's accessible name and the panel title
  children: ReactNode;
  align?: PopoverAlign;   // default "start"
}

export default function InfoTip({ label, children, align = "start" }: InfoTipProps) {
  return (
    <Popover
      label={label} align={align} className="itip-panel"
      trigger={{ className: "itip-btn", "aria-label": label, children: <Info size={16} strokeWidth={1.75} aria-hidden="true" /> }}
    >
      <p className="pop-title">{label}</p>
      <div className="itip-body">{children}</div>
    </Popover>
  );
}

export { InfoTip };
