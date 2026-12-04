// Right-hand transcript panel: docked on wide screens, an overlay drawer below 960 px.
// Stays mounted for the whole call; auto-scrolls while pinned, else offers "Jump to latest".
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { ArrowDown, X } from "lucide-react";
import type { Turn } from "../../../../server/types.ts";
import { turnOffsetLabel } from "./derive.ts";
import { prefersReducedMotion } from "../../shell/motion.ts";
import type { ThinkingState } from "./thinking.ts";

const PIN_SLACK_PX = 48;

interface RowProps {
  role: Turn["role"];
  label: string;
  time: string;
  wallTitle: string;
  text: string;
  streaming: boolean;
}

/** Primitive props only: normalizeTurns returns new objects on every emit, so compare fields. */
const TurnRow = memo(function TurnRow({ role, label, time, wallTitle, text, streaming }: RowProps) {
  return (
    <li className={`call-turn call-turn--${role}`}>
      <div className="call-turn-head">
        <span className="call-turn-who">{label}</span>
        <time className="call-turn-time" title={wallTitle}>{time}</time>
      </div>
      <p className="call-turn-text">
        {text}
        {streaming && <span className="call-caret" aria-hidden="true" />}
      </p>
    </li>
  );
});

function wallClock(iso: string): string {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toLocaleTimeString() : "";
}

interface Props {
  turns: Turn[];
  interviewerName: string;
  callStartWallMs: number | null;
  /** The interviewer is speaking: show a caret on the last row if it is theirs. */
  streaming: boolean;
  /** Mic-driven state: shows a calm placeholder row for the reply that has not started (aria-hidden, G7). */
  thinking?: ThinkingState;
  /** idx of the held-back trailing interviewer row (applyReveal.hiddenIdx); the placeholder reuses it as its key. */
  hiddenIdx?: number | null;
  open: boolean;
  mode: "docked" | "drawer";
  onClose: () => void;
  closeRef: RefObject<HTMLButtonElement | null>;
}

export const TranscriptPanel = memo(function TranscriptPanel(p: Props) {
  const placeholder = p.thinking ?? null;
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const pinned = useRef(true);
  const [hasNew, setHasNew] = useState(false);
  const hasNewRef = useRef(false);
  hasNewRef.current = hasNew;

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const onScroll = () => {
      if (el.clientHeight === 0) return; // hidden: keep the last pinned state
      pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < PIN_SLACK_PX;
      if (pinned.current && hasNewRef.current) setHasNew(false);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  // Streaming growth of the last row counts as a change (turns is a new array each flush).
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el || (p.turns.length === 0 && !placeholder)) return;
    if (pinned.current) el.scrollTop = el.scrollHeight;
    else if (!hasNewRef.current) setHasNew(true);
  }, [p.turns, placeholder]);

  // Re-pin when the panel becomes visible again.
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (p.open && el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [p.open, p.mode]);

  const jump = () => {
    const el = bodyRef.current;
    if (!el) return;
    const reduced = prefersReducedMotion();
    el.scrollTo({ top: el.scrollHeight, behavior: reduced ? "auto" : "smooth" });
    pinned.current = true;
    setHasNew(false);
  };

  const last = p.turns.length - 1;
  const closed = !p.open;
  return (
    <section
      id="call-transcript"
      className="call-panel"
      data-mode={p.mode}
      data-open={p.open ? "true" : "false"}
      aria-labelledby="call-panel-title"
      hidden={p.mode === "docked" && closed}
      inert={p.mode === "drawer" && closed}
    >
      <header className="call-panel-head">
        <h2 id="call-panel-title" className="call-panel-title">Transcript</h2>
        <button ref={p.closeRef} type="button" className="call-icon-btn" aria-label="Hide transcript" onClick={p.onClose}>
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <div className="call-panel-body" ref={bodyRef}>
        {p.turns.length === 0 && !placeholder ? (
          <p className="call-panel-empty">The transcript will appear here as you talk.</p>
        ) : (
          <ol className="call-turns">
            {p.turns.map((t, i) => (
              <TurnRow
                key={t.idx}
                role={t.role}
                label={t.role === "assistant" ? p.interviewerName : "You"}
                time={turnOffsetLabel(t.started_at, p.callStartWallMs)}
                wallTitle={wallClock(t.started_at)}
                text={t.text}
                streaming={p.streaming && i === last && t.role === "assistant"}
              />
            ))}
            {placeholder && (
              <li key={`ph-${p.hiddenIdx ?? p.turns.length}`} className="call-turn call-turn--assistant call-turn--thinking" aria-hidden="true">
                <div className="call-turn-head">
                  <span className="call-turn-who">{p.interviewerName}</span>
                </div>
                <p className="call-turn-text">{placeholder === "thinking" ? "thinking…" : "listening…"}</p>
              </li>
            )}
          </ol>
        )}
      </div>
      {hasNew && (
        <button type="button" className="call-jump" onClick={jump}>
          <ArrowDown size={16} aria-hidden="true" /> New messages
        </button>
      )}
    </section>
  );
});
