// NextStepCard (ui-overhaul.md §4.1, R11, R4): the one follow-up a page ends with. Flat surface, hairline border,
// --title-sm title, one muted line of reason, and the view's filled primary as `action`.
import { useId } from "react";
import type { ReactNode } from "react";
import "./kit.css";

export interface NextStepCardProps {
  title: ReactNode;
  reason: ReactNode;        // one line
  action: ReactNode;        // the view's filled primary (an outlined "Start practice" when it links to #/new)
  headingLevel?: 2 | 3;     // default 2
  className?: string;
}

export default function NextStepCard({ title, reason, action, headingLevel = 2, className }: NextStepCardProps) {
  const H = headingLevel === 3 ? "h3" : "h2";
  const id = useId();
  return (
    <section className={`nsc${className ? ` ${className}` : ""}`} aria-labelledby={id}>
      <div className="nsc-text">
        <H className="nsc-title" id={id}>{title}</H>
        <p className="nsc-reason">{reason}</p>
      </div>
      <div className="nsc-action">{action}</div>
    </section>
  );
}

export { NextStepCard };
