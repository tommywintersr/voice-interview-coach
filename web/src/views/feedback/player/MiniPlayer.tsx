// Mini player (review-player.md §7.3, Gate 4, 11, 19; ui-overhaul.md §7.3): a zero-height sticky anchor directly under
// the Notes page tablist, outside every tab panel. The 48 px bar shows on the Recording tab once the sentinel under the
// big player has left the top of the viewport (today's rule), and on every other tab once playback has started (the
// sentinel has no box while its panel is hidden). Linked and audio modes only.
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { Pause, Play } from "lucide-react";
import { ClockReadout, SpeakerText } from "./Controls.tsx";
import { usePlayback, usePlaybackNow, usePositionListener } from "./playback.tsx";

export default function MiniPlayer({ sentinelRef, name, onRecording }: {
  sentinelRef: RefObject<HTMLElement | null>;
  name: string;
  onRecording: boolean;   // the page's Recording tab is the selected one
}) {
  const p = usePlayback();
  const { playing, currentIdx } = usePlaybackNow();
  const [past, setPast] = useState(false);
  const [started, setStarted] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLSpanElement>(null);
  const active = p.mode !== "transcript";
  const shown = active && (onRecording ? past : started);

  useEffect(() => { if (playing) setStarted(true); }, [playing]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !active || !onRecording || typeof IntersectionObserver === "undefined") { setPast(false); return; }
    const io = new IntersectionObserver(([e]) => setPast(!e.isIntersecting && e.boundingClientRect.top < 0), { threshold: [0] });
    io.observe(el);
    return () => io.disconnect();
  }, [sentinelRef, active, onRecording]);

  // Focus hand-back: hiding while focus is inside moves it to the same control in the big player.
  useEffect(() => {
    if (shown) return;
    const bar = barRef.current;
    const f = document.activeElement as HTMLElement | null;
    if (!bar || !f || !bar.contains(f)) return;
    const ctl = f.dataset.rpCtl ?? "play";
    document.querySelector<HTMLElement>(`.rp-player [data-rp-ctl="${ctl}"]`)?.focus();
  }, [shown]);

  usePositionListener((sec) => {
    const f = p.duration > 0 ? Math.min(1, Math.max(0, sec / p.duration)) : 0;
    if (fillRef.current) fillRef.current.style.transform = `scaleX(${f.toFixed(4)})`;
  });

  if (!active) return null;
  const at = currentIdx !== null ? p.timeline.starts.get(currentIdx) : undefined;
  const tick = at === undefined ? undefined : [...p.timeline.ticks].reverse().find((t) => t.at <= at);
  return (
    // Off the Recording tab the bar takes its own room in the flow (it would cover the panel's first row at the top).
    <div className={`rp-mini-anchor${shown && !onRecording ? " rp-mini-anchor--inflow" : ""}`}>
      <div
        ref={barRef} className="rp-mini" data-shown={shown ? "true" : "false"}
        role="region" aria-label="Mini player" aria-hidden={shown ? undefined : true} inert={!shown}
      >
        <button type="button" className="rp-btn rp-btn--play rp-btn--mini" data-rp-ctl="play" aria-label={playing ? "Pause recording" : "Play recording"} onClick={p.toggle}>
          {playing ? <Pause size={18} aria-hidden="true" /> : <Play size={18} aria-hidden="true" />}
        </button>
        <ClockReadout />
        <span className="rp-mini-bar" aria-hidden="true"><span className="rp-fill" ref={fillRef} /></span>
        <SpeakerText name={name} suffix={tick?.label} />
      </div>
    </div>
  );
}
