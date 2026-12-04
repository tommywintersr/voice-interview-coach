// Timeline (review-player.md §5, §10.2; amendments C1, C5, C6): one slider (speaker lanes + playhead) and two toolbars
// (note markers, Q ticks) as siblings, plus a visible legend. In audio mode it is a plain progress slider.
import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent as RPointerEvent } from "react";
import { spokenClock } from "../derive.ts";
import { clusterMarkers, clusterTicks, segmentIndexAt, SKIP_SEC } from "../review/model.ts";
import type { MarkerStack, NoteType, TickStack } from "../review/model.ts";
import { usePlayback, usePlaybackNow, usePositionListener } from "./playback.tsx";

const TYPE_WORD: Record<NoteType, string> = { good: "went well", gap: "gap", improve: "improve", accuracy: "accuracy" };
const TYPE_LEGEND: Record<NoteType, string> = { good: "Went well", gap: "Gap", improve: "Improve", accuracy: "Accuracy" };

/** Marker shape (colour is never the only signal): good circle, gap diamond, improve rounded square, accuracy triangle. */
export function Shape({ type, outline = false }: { type: NoteType; outline?: boolean }) {
  const paint = outline
    ? { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinejoin: "round" as const }
    : { fill: "currentColor" };
  return (
    <svg className={`rp-shape rp-shape--${type}`} viewBox="0 0 10 10" width="9" height="9" aria-hidden="true" focusable="false">
      {type === "good" ? <circle cx="5" cy="5" r="4.2" {...paint} />
        : type === "gap" ? <path d="M5 .6 9.4 5 5 9.4 .6 5Z" {...paint} />
        : type === "improve" ? <rect x=".8" y=".8" width="8.4" height="8.4" rx="2" {...paint} />
        : <path d="M5 .9 9.3 9.1H.7Z" {...paint} />}
    </svg>
  );
}

function stackName(s: MarkerStack): string {
  const words = s.markers.map((m) => (m.type === "accuracy" && m.accKind === "contradicts_record" ? "contradicts your record" : TYPE_WORD[m.type]));
  const n = s.markers.reduce((k, m) => k + m.noteIds.length, 0);
  const list = words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}` : words[0];
  return `${list[0].toUpperCase()}${list.slice(1)} ${n === 1 ? "note" : "notes"} at ${spokenClock(s.at)}`;
}
function tickName(t: TickStack): string {
  return t.ticks.map((q) => `${q.label}, ${q.name}${q.priority ? `, ${q.priority}` : ""}, at ${spokenClock(q.at)}`).join("; ");
}

function useWidth(ref: React.RefObject<HTMLElement | null>, mounted: boolean): number {
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, mounted]);
  return w;
}

/** Roving tabindex for a toolbar of buttons (←/→/Home/End). */
function useRoving(count: number) {
  const [active, setActive] = useState(0);
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  useEffect(() => { if (active >= count) setActive(Math.max(0, count - 1)); }, [count, active]);
  const onKeyDown = (e: KeyboardEvent) => {
    let k = active;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") k = Math.min(count - 1, active + 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") k = Math.max(0, active - 1);
    else if (e.key === "Home") k = 0;
    else if (e.key === "End") k = count - 1;
    else return;
    e.preventDefault();
    setActive(k);
    refs.current[k]?.focus();
  };
  return { active, setActive, refs, onKeyDown };
}

export default memo(function Timeline({ name, onMarker, onTick }: {
  name: string;
  onMarker: (s: MarkerStack) => void;
  onTick: (t: TickStack) => void;
}) {
  const p = usePlayback();
  const { currentIdx, playing } = usePlaybackNow();
  const { timeline, duration, mode } = p;
  const wrapRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLSpanElement>(null);
  const fillRef = useRef<HTMLSpanElement>(null);
  const lanes = mode !== "audio" && timeline.axis !== "none" && timeline.segments.length > 0;
  const width = useWidth(wrapRef, duration > 0 || timeline.segments.length > 0);
  const totalId = useId();

  // ---------- per-frame: playhead and fill through refs only ----------
  usePositionListener((sec) => {
    const f = duration > 0 ? Math.min(1, Math.max(0, sec / duration)) : 0;
    if (headRef.current) headRef.current.style.transform = `translateX(${(f * 100).toFixed(3)}%)`;
    if (fillRef.current) fillRef.current.style.transform = `scaleX(${f.toFixed(4)})`;
  });

  // ---------- slider value: on user seeks at once, while playing only per turn (no chatter) ----------
  const [valueNow, setValueNow] = useState(0);
  const sync = () => setValueNow(Math.floor(p.position.get()));
  useEffect(sync, [currentIdx, playing, mode, duration]); // eslint-disable-line react-hooks/exhaustive-deps
  const segs = timeline.segments;
  const transcriptMode = mode === "transcript";
  const kNow = transcriptMode ? segmentIndexAt(segs, valueNow + 0.999) : -1;
  const valueText = transcriptMode && segs.length
    ? `Turn ${Math.max(1, kNow + 1)}, ${spokenClock(valueNow)}`
    : spokenClock(valueNow);
  const totalText = transcriptMode ? `${segs.length} turns, ${spokenClock(duration)}` : `Call length ${spokenClock(duration)}`;

  // ---------- pointer (throttled seeks while dragging) ----------
  const drag = useRef<{ last: number; sec: number } | null>(null);
  const secAt = (clientX: number, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 ? Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * duration : 0;
  };
  const go = (sec: number) => {
    if (transcriptMode) {
      const k = segmentIndexAt(segs, sec);
      const s = segs[Math.max(0, k)];
      if (s) p.seekToTurn(s.turnIdx);
    } else p.seek(sec);
    p.setFollow(true);
    sync();
  };
  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || duration <= 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const sec = secAt(e.clientX, e.currentTarget);
    drag.current = { last: performance.now(), sec };
    go(sec);
  };
  const onPointerMove = (e: RPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    d.sec = secAt(e.clientX, e.currentTarget);
    const now = performance.now();
    if (now - d.last >= 100) { d.last = now; go(d.sec); }
  };
  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d) go(d.sec);
  };

  // ---------- keys (§10.1; transcript mode steps turn by turn, Gate 11) ----------
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const pos = p.position.get();
    const big = e.shiftKey ? SKIP_SEC : 5;
    let handled = true;
    if (transcriptMode) {
      if (["ArrowRight", "ArrowUp", "PageDown"].includes(e.key)) p.stepTurn(1);
      else if (["ArrowLeft", "ArrowDown", "PageUp"].includes(e.key)) p.stepTurn(-1);
      else if (e.key === "Home" && segs[0]) p.seekToTurn(segs[0].turnIdx);
      else if (e.key === "End" && segs.length) p.seekToTurn(segs[segs.length - 1].turnIdx);
      else handled = false;
    } else if (e.key === "ArrowRight" || e.key === "ArrowUp") p.seek(pos + big);
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") p.seek(pos - big);
    else if (e.key === "PageDown") { if (lanes) p.stepTurn(1); else p.skip(SKIP_SEC); }
    else if (e.key === "PageUp") { if (lanes) p.stepTurn(-1); else p.skip(-SKIP_SEC); }
    else if (e.key === "Home") p.seek(0);
    else if (e.key === "End") p.seek(duration);
    else handled = false;
    if (!handled) return;
    e.preventDefault();
    p.setFollow(true);
    sync();
  };

  // ---------- markers and ticks ----------
  const stacks = useMemo(() => (lanes ? clusterMarkers(timeline.markers, duration, width) : []), [lanes, timeline.markers, duration, width]);
  const ticks = useMemo(() => (lanes ? clusterTicks(timeline.ticks, duration, width) : []), [lanes, timeline.ticks, duration, width]);
  const mk = useRoving(stacks.length);
  const tk = useRoving(ticks.length);
  const pct = (sec: number) => `${duration > 0 ? Math.min(100, Math.max(0, (sec / duration) * 100)) : 0}%`;
  const types = new Set(timeline.markers.map((m) => m.type));
  const hasLong = segs.some((s) => s.long);
  const hasOutline = timeline.markers.some((m) => m.type === "accuracy" && !m.filled);
  const hasFilledAcc = timeline.markers.some((m) => m.type === "accuracy" && m.filled);

  if (duration <= 0 && !segs.length) return null;

  return (
    <div className="rp-timeline" role="group" aria-label="Timeline" data-lanes={lanes ? "true" : "false"}>
      <div className="rp-tl-area" ref={wrapRef}>
        {lanes && stacks.length > 0 && (
          <div className="rp-marks" role="toolbar" aria-label="Notes on the timeline" onKeyDown={mk.onKeyDown}>
            {stacks.map((s, k) => (
              <button
                key={s.key} type="button" className="rp-mark" style={{ left: `${s.leftPct}%` }}
                ref={(el) => { mk.refs.current[k] = el; }}
                tabIndex={k === mk.active ? 0 : -1}
                aria-label={stackName(s)} title={stackName(s)}
                onFocus={() => mk.setActive(k)}
                onClick={() => { mk.setActive(k); onMarker(s); }}
              >
                {s.markers.map((m) => <Shape key={m.type} type={m.type} outline={!m.filled} />)}
              </button>
            ))}
          </div>
        )}
        <div
          className="rp-track" role="slider" tabIndex={0} data-rp-ctl="slider"
          aria-label="Position in the call" aria-orientation="horizontal"
          aria-valuemin={0} aria-valuemax={Math.max(0, Math.round(duration))} aria-valuenow={Math.min(valueNow, Math.max(0, Math.round(duration)))}
          aria-valuetext={valueText} aria-describedby={totalId}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
          onKeyDown={onKeyDown}
        >
          {lanes ? (
            <>
              <span className="rp-lane rp-lane--them" aria-hidden="true">
                {segs.filter((s) => s.role === "assistant").map((s) => (
                  <span key={s.turnIdx} className="rp-seg" style={{ left: pct(s.start), width: pct(s.end - s.start) }} title={`${name}, by transcript turn`} />
                ))}
              </span>
              <span className="rp-lane rp-lane--you" aria-hidden="true">
                {segs.filter((s) => s.role === "user").map((s) => (
                  <span key={s.turnIdx} className={`rp-seg${s.long ? " is-long" : ""}`} style={{ left: pct(s.start), width: pct(s.end - s.start) }} title={s.long ? "You, long answer" : "You, by transcript turn"} />
                ))}
              </span>
            </>
          ) : (
            <span className="rp-bar" aria-hidden="true"><span className="rp-fill" ref={fillRef} /></span>
          )}
          <span className="rp-head-clip" aria-hidden="true"><span className="rp-playhead" ref={headRef}><span className="rp-playhead-line" /></span></span>
        </div>
        <span id={totalId} className="sr-only">{totalText}</span>
        {lanes && ticks.length > 0 && (
          <div className="rp-ticks" role="toolbar" aria-label="Questions" onKeyDown={tk.onKeyDown}>
            {ticks.map((t, k) => (
              <button
                key={t.key} type="button" className="rp-tick" style={{ left: `${t.leftPct}%` }}
                ref={(el) => { tk.refs.current[k] = el; }}
                tabIndex={k === tk.active ? 0 : -1}
                aria-label={tickName(t)} title={tickName(t)}
                onFocus={() => tk.setActive(k)}
                onClick={() => { tk.setActive(k); onTick(t); }}
              >
                <span className="rp-tick-dot" aria-hidden="true" />
                {t.showLabel && <span className="rp-tick-label" aria-hidden="true">{t.ticks[0].label}</span>}
              </button>
            ))}
          </div>
        )}
      </div>
      {lanes && (
        <ul className="rp-legend">
          <li title="By transcript turn"><span className="rp-key rp-key--them" aria-hidden="true" />{name}</li>
          <li title="By transcript turn"><span className="rp-key rp-key--you" aria-hidden="true" />You</li>
          {(["good", "gap", "improve"] as NoteType[]).filter((t) => types.has(t)).map((t) => (
            <li key={t}><Shape type={t} />{TYPE_LEGEND[t]}</li>
          ))}
          {hasFilledAcc && <li><Shape type="accuracy" />Contradicts your record</li>}
          {hasOutline && <li><Shape type="accuracy" outline />{hasFilledAcc ? "Other accuracy note" : TYPE_LEGEND.accuracy}</li>}
          {hasLong && <li><span className="rp-key rp-key--long" aria-hidden="true" />Long answer</li>}
          {timeline.ticks.length > 0 && <li><span className="rp-tick-dot" aria-hidden="true" />Question asked</li>}
        </ul>
      )}
    </div>
  );
});
