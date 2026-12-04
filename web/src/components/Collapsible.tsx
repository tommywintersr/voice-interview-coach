// Shared disclosure section (feedback-ui.md §3.2): APG disclosure, heading stays a real heading,
// closed panels use the plain `hidden` attribute so print CSS can force them open.
import type { LucideIcon } from "lucide-react";
import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import "./components.css";

export interface CollapsibleProps {
  id: string;                         // section anchor + aria-controls base
  title: ReactNode;
  icon?: LucideIcon;
  meta?: ReactNode;                   // pills in the header (use srLabel so the button name reads as words)
  open: boolean;                      // controlled
  onOpenChange: (open: boolean) => void;
  headingLevel?: 2 | 3 | 4;           // default 2
  actions?: ReactNode;                // right-side header buttons (outside the toggle)
  children: ReactNode;
  className?: string;
}

export default function Collapsible({ id, title, icon: Icon, meta, open, onOpenChange, headingLevel = 2, actions, children, className }: CollapsibleProps) {
  const H = headingLevel === 4 ? "h4" : headingLevel === 3 ? "h3" : "h2";
  return (
    <section className={`cl${open ? " cl--open" : ""}${className ? ` ${className}` : ""}`} id={id} aria-labelledby={`${id}-h`}>
      <div className="cl-head">
        <H className="cl-h" id={`${id}-h`}>
          <button type="button" className="cl-toggle" aria-expanded={open} aria-controls={`${id}-p`} onClick={() => onOpenChange(!open)}>
            <ChevronDown className="cl-chev" size={16} aria-hidden="true" />
            {Icon && <Icon className="cl-icon" size={17} aria-hidden="true" />}
            <span className="cl-title">{title}</span>
            {meta && <span className="cl-meta">{meta}</span>}
          </button>
        </H>
        {actions && <div className="cl-actions">{actions}</div>}
      </div>
      <div className="cl-panel" id={`${id}-p`} hidden={!open}>
        {children}
      </div>
    </section>
  );
}

export { Collapsible };
