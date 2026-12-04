// The wizard's stepper and summary (ui-overhaul.md §7.6, P6, R10): the five steps in order with a state mark,
// the summaries.ts line for each reached step, aria-current="step" on the open one and an Edit link per reachable
// step. Rendered twice by Wizard: in the right rail (main column >= 960 px) and inside the phone "Your choices"
// section above the footer; CSS shows one of them.
import { Check, TriangleAlert } from "lucide-react";
import { StatusPill } from "../../components/Pill.tsx";

export interface RailStep { id: string; title: string; optional?: boolean }

export default function StepRail(p: {
  steps: RailStep[]; open: number; furthest: number; summaries: Array<string | undefined>;
  /** The step that needs attention (only step 1 can be invalid), or null. */
  attention: number | null;
  onEdit: (i: number) => void;
}) {
  const last = p.steps.length - 1;
  return (
    <ol className="wz-rail-list">
      {p.steps.map((s, i) => {
        const state = i === p.open ? "open" : i <= p.furthest ? "done" : "upcoming";
        const att = p.attention === i;
        const summary = i <= p.furthest ? p.summaries[i] : undefined;
        const stateText = att ? "needs attention" : state === "open" ? "current step" : state === "done" ? "done" : "not reached yet";
        return (
          <li
            key={s.id} className="wz-rail-item" data-state={state} data-attention={att ? "true" : undefined}
            aria-current={state === "open" ? "step" : undefined}
          >
            <span className="wz-rail-mark" aria-hidden="true">
              {att ? <TriangleAlert size={13} /> : state === "done" ? <Check size={13} strokeWidth={2.5} /> : i + 1}
            </span>
            <div className="wz-rail-text">
              <span className="wz-rail-title">
                {s.title}
                {s.optional ? <span className="wz-optional"><span className="sr-only">, </span>optional</span> : null}
                <span className="sr-only">, {stateText}</span>
              </span>
              {att ? <span className="wz-rail-att"><StatusPill status="problem" size="sm">Needs attention</StatusPill></span> : null}
              {summary ? <span className="wz-rail-summary" title={summary}>{summary}</span> : null}
            </div>
            {state === "done" ? (
              <button
                type="button" className="wz-rail-edit" onClick={() => p.onEdit(i)}
                aria-label={i === last ? `Go to ${s.title}` : `Edit ${s.title}`}
              >
                {i === last ? "Open" : "Edit"}
              </button>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
