// Section (ui-overhaul.md §4.1, R16): a titled block grouped by spacing, not a box. Optional InfoTip by the title,
// actions at the end of the heading row and a hairline divider above.
import type { ReactNode } from "react";
import "./kit.css";

export interface SectionProps {
  id: string;                 // section anchor; the heading is `${id}-h`
  title: ReactNode;
  info?: ReactNode;           // an InfoTip
  actions?: ReactNode;        // quiet or outlined buttons, a Menu
  headingLevel?: 2 | 3;       // default 2
  children: ReactNode;
  divider?: boolean;          // hairline rule above the section
  className?: string;
  titleClassName?: string;    // e.g. a Newsreader head on Notes
}

export default function Section({ id, title, info, actions, headingLevel = 2, children, divider, className, titleClassName }: SectionProps) {
  const H = headingLevel === 3 ? "h3" : "h2";
  return (
    <section id={id} aria-labelledby={`${id}-h`} className={`sec${divider ? " sec--divider" : ""}${className ? ` ${className}` : ""}`}>
      <div className="sec-head">
        <H id={`${id}-h`} className={`sec-title${titleClassName ? ` ${titleClassName}` : ""}`}>{title}</H>
        {info ? <span className="sec-info">{info}</span> : null}
        {actions ? <div className="sec-actions">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

export { Section };
