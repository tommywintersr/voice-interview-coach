// Native radio groups styled as cards or a segmented track (ui-shell-wizard.md §4.5). Arrow keys are native.
import { Check } from "lucide-react";
import type { ReactNode } from "react";

interface Option<T> { value: T; label: ReactNode; desc?: ReactNode; media?: ReactNode }

export function RadioCards<T extends string | number>(p: {
  legend: string; name: string; value: T; options: Array<Option<T>>; onChange: (v: T) => void;
  className?: string; hint?: ReactNode;
}) {
  return (
    <fieldset className="wz-fieldset">
      <legend className="wz-legend">{p.legend}</legend>
      <div className={`wz-cards${p.className ? ` ${p.className}` : ""}`}>
        {p.options.map((o) => {
          const checked = o.value === p.value;
          return (
            <label key={String(o.value)} className="wz-card" data-checked={checked ? "true" : undefined}>
              <input
                type="radio" className="wz-card-input" name={p.name} value={String(o.value)}
                checked={checked} onChange={() => p.onChange(o.value)}
              />
              {o.media}
              <span className="wz-card-text">
                <span className="wz-card-label">{o.label}</span>
                {o.desc ? <span className="wz-card-desc">{o.desc}</span> : null}
              </span>
              <Check className="wz-card-check" size={16} aria-hidden="true" strokeWidth={2.5} />
            </label>
          );
        })}
      </div>
      {p.hint ? <p className="wz-caption">{p.hint}</p> : null}
    </fieldset>
  );
}

export function Segmented<T extends string | number>(p: {
  legend: string; name: string; value: T; options: Array<{ value: T; label: ReactNode }>; onChange: (v: T) => void;
}) {
  return (
    <fieldset className="wz-fieldset wz-seg-field">
      <legend className="wz-legend">{p.legend}</legend>
      <div className="wz-seg">
        {p.options.map((o) => {
          const checked = o.value === p.value;
          return (
            <label key={String(o.value)} className="wz-seg-opt" data-checked={checked ? "true" : undefined}>
              <input
                type="radio" className="wz-seg-input" name={p.name} value={String(o.value)}
                checked={checked} onChange={() => p.onChange(o.value)}
              />
              <span>{o.label}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
