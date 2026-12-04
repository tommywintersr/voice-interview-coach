// Playback controls (review-player.md §6.3, Gate 11). Native buttons, select and range only; every control carries
// data-rp-ctl so the mini player can hand focus back. Transcript mode: Previous turn / Next turn only.
import { memo } from "react";
import { Pause, Play, RotateCcw, RotateCw, SkipBack, SkipForward, Volume2, VolumeX } from "lucide-react";
import { fmtClock } from "../derive.ts";
import { segmentIndexAt, SKIP_SEC, SPEEDS } from "../review/model.ts";
import { usePlayback, usePlaybackNow, usePositionSeconds } from "./playback.tsx";

/** "02:31 / 13:33" (one render a second). */
export function ClockReadout() {
  const { duration } = usePlayback();
  const sec = usePositionSeconds();
  return <span className="rp-readout" aria-hidden="true">{fmtClock(sec)} / {fmtClock(duration)}</span>;
}

/** "Turn 12 of 37 · 04:55" for transcript mode. */
export function TurnReadout() {
  const { timeline } = usePlayback();
  const { currentIdx } = usePlaybackNow();
  const sec = usePositionSeconds();
  const segs = timeline.segments;
  const k = currentIdx === null ? -1 : segs.findIndex((s) => s.turnIdx === currentIdx);
  if (!segs.length) return null;
  return <span className="rp-readout" aria-hidden="true">Turn {Math.max(1, k + 1)} of {segs.length} · {fmtClock(sec)}</span>;
}

export function SpeakerText({ name, suffix }: { name: string; suffix?: string }) {
  const { mode } = usePlayback();
  const { speaker } = usePlaybackNow();
  const who = mode === "audio" ? null : speaker === "user" ? "You speaking" : speaker === "assistant" ? `${name} speaking` : null;
  if (!who && !suffix) return <span className="rp-speaker" />;
  return <span className="rp-speaker">{who}{suffix ? `${who ? " · " : ""}${suffix}` : ""}</span>;
}

export default memo(function Controls({ name }: { name: string }) {
  const p = usePlayback();
  const { playing } = usePlaybackNow();
  if (p.mode === "transcript") {
    if (!p.timeline.segments.length) return null;
    const k = segmentIndexAt(p.timeline.segments, p.position.get() + 0.001);
    return (
      <div className="rp-controls" role="group" aria-label="Playback">
        <div className="rp-ctl-main">
          <button type="button" className="rp-btn rp-btn--text" data-rp-ctl="prev" disabled={k <= 0 && p.position.get() <= 0} onClick={() => p.stepTurn(-1)}>
            <SkipBack size={16} aria-hidden="true" /> Previous turn
          </button>
          <button type="button" className="rp-btn rp-btn--text" data-rp-ctl="next" onClick={() => p.stepTurn(1)}>
            Next turn <SkipForward size={16} aria-hidden="true" />
          </button>
          <TurnReadout />
          <SpeakerText name={name} />
        </div>
      </div>
    );
  }
  const silent = p.muted || p.volume === 0;
  return (
    <div className="rp-controls" role="group" aria-label="Playback">
      <div className="rp-ctl-main">
        <button type="button" className="rp-btn" data-rp-ctl="back" aria-label="Back 10 seconds" title="Back 10 seconds" onClick={() => p.skip(-SKIP_SEC)}>
          <RotateCcw size={18} aria-hidden="true" />
        </button>
        <button type="button" className="rp-btn rp-btn--play" data-rp-ctl="play" aria-label={playing ? "Pause recording" : "Play recording"} onClick={p.toggle}>
          {playing ? <Pause size={20} aria-hidden="true" /> : <Play size={20} aria-hidden="true" />}
        </button>
        <button type="button" className="rp-btn" data-rp-ctl="fwd" aria-label="Forward 10 seconds" title="Forward 10 seconds" onClick={() => p.skip(SKIP_SEC)}>
          <RotateCw size={18} aria-hidden="true" />
        </button>
        <ClockReadout />
        <SpeakerText name={name} />
      </div>
      <div className="rp-ctl-side">
        <select className="rp-speed" aria-label="Playback speed" data-rp-ctl="speed" value={String(p.rate)} onChange={(e) => p.setRate(Number(e.target.value))}>
          {SPEEDS.map((r) => <option key={r} value={String(r)}>{r}×</option>)}
        </select>
        <button type="button" className="rp-btn" data-rp-ctl="mute" aria-label="Mute" aria-pressed={p.muted} onClick={p.toggleMute}>
          {silent ? <VolumeX size={18} aria-hidden="true" /> : <Volume2 size={18} aria-hidden="true" />}
        </button>
        <input
          type="range" className="rp-volume" aria-label="Volume" data-rp-ctl="volume" min={0} max={1} step={0.05}
          value={p.muted ? 0 : p.volume} onChange={(e) => p.setVolume(Number(e.target.value))}
        />
      </div>
    </div>
  );
});
