// FilterChips (ui-overhaul.md §4.1, R9, R14): the toolbar facet for a single choice with five or more options or
// counts that can be cleared (Sessions kind, Drills skill). Toggle buttons with aria-pressed; the selected chip is
// --surface-3, --text, weight 500 (never the accent). `AppliedChips` is the row under a toolbar that shows what a
// Filter popover applied, each chip removable.
import { X } from "lucide-react";
import "./kit.css";

export interface FilterChipOption<K extends string = string> {
  key: K;
  label: string;
  count?: number | string | null;
  srCount?: string;   // screen-reader wording for the count ("2 to review")
}

export interface FilterChipsProps<K extends string = string> {
  options: FilterChipOption<K>[];
  value: K | null;
  onChange: (key: K | null) => void;
  label: string;          // the group's accessible name ("Kind")
  removable?: boolean;    // the selected chip shows a remove mark and pressing it again clears (onChange(null))
  className?: string;
}

export default function FilterChips<K extends string = string>({ options, value, onChange, label, removable, className }: FilterChipsProps<K>) {
  return (
    <div role="group" aria-label={label} className={`fchips${className ? ` ${className}` : ""}`}>
      {options.map((o) => {
        const on = o.key === value;
        const hasCount = o.count !== undefined && o.count !== null && o.count !== "";
        return (
          <button
            key={o.key} type="button" className="fchip" aria-pressed={on}
            onClick={() => onChange(on && removable ? null : o.key)}
          >
            <span>{o.label}</span>
            {hasCount ? (
              o.srCount
                ? <><span className="kit-count" aria-hidden="true">{o.count}</span><span className="sr-only">{o.srCount}</span></>
                : <span className="kit-count">{o.count}</span>
            ) : null}
            {on && removable ? <span className="fchip-x" aria-hidden="true"><X size={14} strokeWidth={1.75} /></span> : null}
          </button>
        );
      })}
    </div>
  );
}

export interface AppliedChip<K extends string = string> { key: K; label: string }

export interface AppliedChipsProps<K extends string = string> {
  chips: AppliedChip<K>[];
  onRemove: (key: K) => void;
  onClear?: () => void;      // shows "Clear all" when two or more chips are applied
  label?: string;            // default "Applied filters"
  className?: string;
}

/** What a Filter popover applied, as removable chips (R9). Renders nothing when no filter is applied. */
export function AppliedChips<K extends string = string>({ chips, onRemove, onClear, label = "Applied filters", className }: AppliedChipsProps<K>) {
  if (chips.length === 0) return null;
  return (
    <div role="group" aria-label={label} className={`fchips-applied${className ? ` ${className}` : ""}`}>
      {chips.map((c) => (
        <span key={c.key} className="fchip-applied">
          <span>{c.label}</span>
          <button type="button" className="fchip-remove" aria-label={`Remove ${c.label}`} title={`Remove ${c.label}`} onClick={() => onRemove(c.key)}>
            <X size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </span>
      ))}
      {onClear && chips.length > 1 ? <button type="button" className="fchips-clear" onClick={onClear}>Clear all</button> : null}
    </div>
  );
}

export { FilterChips };
