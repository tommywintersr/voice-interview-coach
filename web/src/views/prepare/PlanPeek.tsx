// "Peek at the full plan": closed by default, fetches the plan on first open.
import { useState } from "react";
import { Eye } from "lucide-react";
import type { Plan } from "../../../../server/types.ts";
import { api } from "../../api.ts";
import { errMsg } from "../../util.ts";
import Callout from "../../components/Callout.tsx";
import Collapsible from "../../components/Collapsible.tsx";
import Pill from "../../components/Pill.tsx";
import "./prepare.css";

export default function PlanPeek({ sessionId }: { sessionId: string }) {
  const [open, setOpen] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const change = async (next: boolean) => {
    setOpen(next);
    if (next && !plan && !loading) {
      setLoading(true); setErr(null);
      try { setPlan(await api.getPlan(sessionId)); } catch (e) { setErr(errMsg(e)); } finally { setLoading(false); }
    }
  };

  return (
    <div className="pp-peek">
      <Collapsible
        id="plan-peek"
        title="Peek at the full plan"
        icon={Eye}
        meta={<Pill status="watch" size="sm">Spoils realism</Pill>}
        open={open}
        onOpenChange={change}
        className="pp-peek-cl"
      >
        {loading && (
          <div className="pp-skel" aria-busy="true" aria-label="Loading the plan">
            <span className="skeleton" /><span className="skeleton" /><span className="skeleton" />
          </div>
        )}
        {err && <Callout tone="danger" role="alert">{err}</Callout>}
        {plan && (
          <div className="pp-peek-body">
            <p className="muted">Reading the questions spoils realism. Skip this if you want a true cold run.</p>
            {(plan.interviewer_context?.trim() || (plan.handoff?.shared && plan.handoff.note.trim())) && (
              <div className="pp-told">
                <h3 className="pp-told-h">What the interviewer was told</h3>
                {plan.interviewer_context?.trim() && <p>{plan.interviewer_context}</p>}
                {plan.handoff?.shared && plan.handoff.note.trim() && <p>{plan.handoff.note}</p>}
              </div>
            )}
            <ol className="pp-qs">
              {plan.questions.map((q) => (
                <li key={q.id}>
                  <Pill size="sm" status="neutral" bold={q.priority === "core"}>{q.priority}</Pill>
                  <span>{q.text}</span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </Collapsible>
    </div>
  );
}
