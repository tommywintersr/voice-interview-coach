// The open wizard step (ui-overhaul.md §7.6, P6): one step at a time in the main column. The heading is the focus
// target on every step change (tabIndex -1) and carries "Step n of 5" for screen readers; the visible step count
// lives in the summary rail (§7.11 item 13). An InfoTip next to the heading holds the step's explanation (R7).
import type { ReactNode } from "react";

export const stepHeadId = (i: number) => `wz-step-${i}-head`;
export const stepPanelId = (i: number) => `wz-step-${i}-panel`;

export default function StepSection(p: {
  index: number; total: number; title: string; optional?: boolean; info?: ReactNode; children: ReactNode;
}) {
  const headId = stepHeadId(p.index);
  return (
    <section className="wz-step" aria-labelledby={headId}>
      <div className="wz-step-headrow">
        <h2 className="wz-step-h" id={headId} tabIndex={-1}>
          <span className="sr-only">Step {p.index + 1} of {p.total}: </span>
          {p.title}
          {p.optional ? <span className="wz-optional"><span className="sr-only">, </span>optional</span> : null}
        </h2>
        {p.info ? <div className="wz-step-info">{p.info}</div> : null}
      </div>
      <div id={stepPanelId(p.index)} className="wz-step-panel">
        {p.children}
      </div>
    </section>
  );
}
