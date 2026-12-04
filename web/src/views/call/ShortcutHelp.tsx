// "?" popover: the shortcut list and the single-key shortcuts switch (WCAG 2.1.4).
import { memo, useEffect, useRef } from "react";
import { X } from "lucide-react";
import type { TextTiming } from "./captions.ts";

interface Props {
  open: boolean;
  enabled: boolean;
  onToggleEnabled: () => void;
  onClose: () => void;
  /** Interviewer text timing (call-sync G10). Optional so the popover still renders without it. */
  textTiming?: TextTiming;
  onTextTiming?: (t: TextTiming) => void;
}

export const PAUSE_LINE = "Pauses are fine. The interviewer waits.";
const TIMING_OPTIONS: Array<[TextTiming, string]> = [
  ["synced", "As it's spoken"],
  ["after", "After each answer"],
];

const ROWS: Array<[string, string]> = [
  ["M", "Mute or unmute"],
  ["T", "Show or hide the transcript"],
  ["E", "End the interview (asks first)"],
  ["?", "This help"],
  ["Esc", "Close the panel or this help"],
];

export const ShortcutHelp = memo(function ShortcutHelp({ open, enabled, onToggleEnabled, onClose, textTiming = "synced", onTextTiming }: Props) {
  const switchRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => { if (open) switchRef.current?.focus(); }, [open]);
  if (!open) return null;
  return (
    <div className="call-help" role="dialog" aria-modal="false" aria-labelledby="call-help-title">
      <div className="call-help-head">
        <h2 id="call-help-title" className="call-help-title">Keyboard shortcuts</h2>
        <button type="button" className="call-icon-btn" aria-label="Close keyboard shortcuts" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <dl className="call-help-list" data-off={enabled ? "false" : "true"}>
        {ROWS.map(([k, v]) => (
          <div key={k} className="call-help-row"><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>
        ))}
      </dl>
      <button
        ref={switchRef}
        type="button"
        role="switch"
        aria-checked={enabled}
        className="call-switch"
        onClick={onToggleEnabled}
      >
        <span className="call-switch-track" aria-hidden="true"><span className="call-switch-thumb" /></span>
        <span>Single-key shortcuts</span>
      </button>
      {onTextTiming && (
        <fieldset className="call-help-timing">
          <legend>Interviewer text</legend>
          {TIMING_OPTIONS.map(([v, label]) => (
            <label key={v} className="call-radio">
              <input
                type="radio"
                name="call-text-timing"
                value={v}
                checked={textTiming === v}
                onChange={() => onTextTiming(v)}
              />
              <span>{label}</span>
            </label>
          ))}
        </fieldset>
      )}
      <p className="call-help-note">{PAUSE_LINE}</p>
    </div>
  );
});
