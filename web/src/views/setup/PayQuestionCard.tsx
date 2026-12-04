// Recruiter screens: "Practise the pay question" (pay-rehearsal.md §2.7). A checkbox card with a variant picker.
// Controlled by the caller; the wizard shows it only while the round is the recruiter screen.
import type { PayQuestion } from "../../../../server/types.ts";
import { Segmented } from "./ChoiceCards.tsx";
import { PAY_VARIANTS } from "./summaries.ts";

export default function PayQuestionCard({ on, onToggle, variant, onVariant }: {
  on: boolean; onToggle: (on: boolean) => void; variant: PayQuestion; onVariant: (v: PayQuestion) => void;
}) {
  return (
    <div className="wz-pay" data-on={on ? "true" : undefined}>
      <label className="check wz-check wz-pay-check">
        <input type="checkbox" checked={on} aria-describedby="wz-pay-cap" onChange={(e) => onToggle(e.target.checked)} />
        <span className="wz-pay-title">Practise the pay question</span>
      </label>
      <p id="wz-pay-cap" className="wz-caption wz-pay-cap">
        The interviewer asks one question about pay or logistics. They have no figures, not yours and not the job's.
      </p>
      {on && (
        <Segmented
          legend="The question" name="wz-pay-variant" value={variant} onChange={onVariant}
          options={PAY_VARIANTS.map((p) => ({ value: p.id, label: p.label }))}
        />
      )}
    </div>
  );
}
