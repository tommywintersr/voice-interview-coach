// Toolbar (ui-overhaul.md §4.1, R9): one row holding the page's one toolbar facet (SegmentedControl or
// FilterChips), search and the Filter popover button; `below` is the applied-filter chips row. On phone the row
// scrolls sideways inside itself. A labelled group, not role="toolbar" (it holds a text field).
import type { ReactNode } from "react";
import "./kit.css";

export interface ToolbarProps {
  label: string;          // accessible name ("Filter jobs")
  children: ReactNode;    // start side: facet, search, Filter button
  end?: ReactNode;        // end side (e.g. a count or a sort select)
  below?: ReactNode;      // the AppliedChips row
  className?: string;
}

export default function Toolbar({ label, children, end, below, className }: ToolbarProps) {
  return (
    <div className={`tbar${className ? ` ${className}` : ""}`}>
      <div className="tbar-row" role="group" aria-label={label}>
        <div className="tbar-start">{children}</div>
        {end ? <div className="tbar-end">{end}</div> : null}
      </div>
      {below ? <div className="tbar-below">{below}</div> : null}
    </div>
  );
}

export { Toolbar };
