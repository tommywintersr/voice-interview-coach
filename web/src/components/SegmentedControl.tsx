// SegmentedControl (ui-overhaul.md §4.1, R10, R18): different views of the same data. Native radios (like
// ThemeSwitch), so arrows move and select; the selected segment is a raised surface with a hairline, not the accent.
import { useId } from "react";
import "./kit.css";

export interface SegmentOption<V extends string = string> {
  value: V;
  label: string;
  count?: number | string | null;
  srCount?: string;   // screen-reader wording for the count ("12 jobs")
}

export interface SegmentedControlProps<V extends string = string> {
  options: SegmentOption<V>[];
  value: V;
  onChange: (value: V) => void;
  label: string;       // the group's accessible name ("View")
  className?: string;
}

export default function SegmentedControl<V extends string = string>({ options, value, onChange, label, className }: SegmentedControlProps<V>) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label={label} className={`seg${className ? ` ${className}` : ""}`}>
      {options.map((o) => {
        const hasCount = o.count !== undefined && o.count !== null && o.count !== "";
        return (
          <label key={o.value} className="seg-opt">
            <input
              type="radio" className="seg-input" name={name} value={o.value}
              checked={o.value === value} onChange={() => onChange(o.value)}
            />
            <span>{o.label}</span>
            {hasCount ? (
              o.srCount
                ? <><span className="kit-count" aria-hidden="true">{o.count}</span><span className="sr-only">{o.srCount}</span></>
                : <span className="kit-count">{o.count}</span>
            ) : null}
          </label>
        );
      })}
    </div>
  );
}

export { SegmentedControl };
