// Theme switch (ui-shell-wizard.md §3.2; docs/plans/ui-overhaul.md §5.1). Mounted once, in the sidebar footer.
// Expanded sidebar and phone drawer: three native radios styled as icons (native arrow keys). Rail: one button that
// cycles System -> Light -> Dark, labelled with the current choice.
import { useId } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useThemePref } from "./theme.ts";
import type { ThemePref } from "./theme.ts";

const OPTIONS: Array<{ value: ThemePref; label: string; icon: LucideIcon }> = [
  { value: "system", label: "System", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];

export default function ThemeSwitch({ compact = false, className }: { compact?: boolean; className?: string }) {
  const [pref, setPref] = useThemePref();
  const name = useId();

  if (compact) {
    const i = Math.max(0, OPTIONS.findIndex((o) => o.value === pref));
    const cur = OPTIONS[i];
    const next = OPTIONS[(i + 1) % OPTIONS.length];
    const Icon = cur.icon;
    const label = `Theme: ${cur.label}`;
    return (
      <button
        type="button" className={`icon-btn shell-theme-cycle${className ? ` ${className}` : ""}`}
        aria-label={label} title={`${label} (switch to ${next.label})`} onClick={() => setPref(next.value)}
      >
        <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
    );
  }

  return (
    <div role="radiogroup" aria-label="Theme" className={`shell-theme${className ? ` ${className}` : ""}`}>
      {OPTIONS.map((o) => {
        const Icon = o.icon;
        return (
          <label key={o.value} className="shell-theme-opt" title={o.label}>
            <input
              type="radio" className="shell-theme-input" name={name} value={o.value}
              checked={pref === o.value} onChange={() => setPref(o.value)}
            />
            <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
            <span className="sr-only">{o.label}</span>
          </label>
        );
      })}
    </div>
  );
}
