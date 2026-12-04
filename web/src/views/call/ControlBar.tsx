// Bottom control bar: Mic, Transcript and the red hang-up, plus the "?" shortcut help.
// Tooltips are CSS-only; the accessible name comes from aria-label (+ aria-keyshortcuts).
import { memo } from "react";
import type { RefObject } from "react";
import { Keyboard, Mic, MicOff, PanelRight, PhoneOff } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { TextTiming } from "./captions.ts";
import { ShortcutHelp } from "./ShortcutHelp.tsx";

interface IconButtonProps {
  icon: LucideIcon;
  label: string;
  caption: string;
  tip: string;
  shortcut: string;
  shortcutsEnabled: boolean;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
  variant?: "default" | "danger";
  btnRef?: RefObject<HTMLButtonElement | null>;
  controls?: string;
  hasPopup?: "dialog";
}

function IconButton(p: IconButtonProps) {
  const Icon = p.icon;
  return (
    <div className="call-ctl">
      <button
        ref={p.btnRef}
        type="button"
        className={`call-ctl-btn${p.variant === "danger" ? " call-ctl-btn--danger" : ""}`}
        aria-label={p.label}
        aria-pressed={p.pressed}
        aria-keyshortcuts={p.shortcutsEnabled ? p.shortcut : undefined}
        aria-controls={p.controls}
        aria-haspopup={p.hasPopup}
        onClick={p.onClick}
        disabled={p.disabled}
      >
        <Icon size={22} aria-hidden="true" />
        <span className="call-tip" aria-hidden="true">{p.tip}{p.shortcutsEnabled ? ` (${p.shortcut})` : ""}</span>
      </button>
      <span className="call-ctl-label" aria-hidden="true">{p.caption}</span>
    </div>
  );
}

interface Props {
  muted: boolean;
  micDisabled: boolean;
  panelOpen: boolean;
  hangDisabled: boolean;
  ending: boolean;
  shortcutsEnabled: boolean;
  helpOpen: boolean;
  onMute: () => void;
  onTranscript: () => void;
  onHangUp: () => void;
  onHelp: () => void;
  onCloseHelp: () => void;
  onToggleShortcuts: () => void;
  textTiming?: TextTiming;
  onTextTiming?: (t: TextTiming) => void;
  micRef: RefObject<HTMLButtonElement | null>;
  transcriptRef: RefObject<HTMLButtonElement | null>;
  hangRef: RefObject<HTMLButtonElement | null>;
  helpRef: RefObject<HTMLButtonElement | null>;
}

export const ControlBar = memo(function ControlBar(p: Props) {
  return (
    <footer className="call-controls">
      <div className="call-controls-spacer" />
      <div className="call-controls-center">
        <IconButton
          icon={p.muted ? MicOff : Mic}
          label="Mute microphone"
          caption={p.muted ? "Unmute" : "Mute"}
          tip={p.muted ? "Unmute" : "Mute"}
          shortcut="M"
          shortcutsEnabled={p.shortcutsEnabled}
          pressed={p.muted}
          onClick={p.onMute}
          disabled={p.micDisabled}
          btnRef={p.micRef}
        />
        <IconButton
          icon={PanelRight}
          label="Transcript"
          caption="Transcript"
          tip={p.panelOpen ? "Hide transcript" : "Show transcript"}
          shortcut="T"
          shortcutsEnabled={p.shortcutsEnabled}
          pressed={p.panelOpen}
          onClick={p.onTranscript}
          btnRef={p.transcriptRef}
          controls="call-transcript"
        />
        <IconButton
          icon={PhoneOff}
          label={p.ending ? "Leave now" : "End interview"}
          caption={p.ending ? "Leave" : "End"}
          tip={p.ending ? "Leave now" : "End interview"}
          shortcut="E"
          shortcutsEnabled={p.shortcutsEnabled}
          onClick={p.onHangUp}
          disabled={p.hangDisabled}
          variant="danger"
          btnRef={p.hangRef}
          hasPopup="dialog"
        />
      </div>
      <div className="call-controls-right">
        <button
          ref={p.helpRef}
          type="button"
          className="call-help-btn"
          aria-label="Keyboard shortcuts"
          aria-expanded={p.helpOpen}
          aria-keyshortcuts={p.shortcutsEnabled ? "Shift+?" : undefined}
          onClick={p.onHelp}
        >
          <Keyboard size={18} aria-hidden="true" />
          <span className="call-tip call-tip--end" aria-hidden="true">Keyboard shortcuts{p.shortcutsEnabled ? " (?)" : ""}</span>
        </button>
        <ShortcutHelp
          open={p.helpOpen}
          enabled={p.shortcutsEnabled}
          onToggleEnabled={p.onToggleShortcuts}
          onClose={p.onCloseHelp}
          textTiming={p.textTiming}
          onTextTiming={p.onTextTiming}
        />
      </div>
    </footer>
  );
});
