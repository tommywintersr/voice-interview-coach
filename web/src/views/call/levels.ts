// Mic level handling that bypasses React: onLevel (50 Hz) -> LevelBus -> one rAF loop
// -> a CSS custom property on one element. React state changes only on VAD on/off flips.
import { useEffect, useRef } from "react";
import type { RefObject } from "react";

/** Level at or above which a frame counts as speech (about rms 0.019). */
export const VAD_ON_LEVEL = 0.35;
/** Consecutive frames above the threshold before the VAD turns on. */
export const VAD_ONSET_FRAMES = 2;
/** The VAD stays on this long after the last frame above the threshold. */
export const VAD_HANGOVER_MS = 350;
/** Only write the CSS variable when the level moved by more than this. */
const LEVEL_EPSILON = 0.01;

/** Speech RMS is roughly 0.01–0.3; map it on a log curve to 0..1. */
export function rmsToLevel(rms: number): number {
  if (!(rms > 0)) return 0;
  return Math.min(1, Math.max(0, (Math.log10(rms) + 2.5) / 2.2));
}

/** Fast attack, slower release, so the meter feels responsive without flicker. */
export function smooth(prev: number, next: number): number {
  const k = next > prev ? 0.6 : 0.18;
  return prev + (next - prev) * k;
}

export class LocalVad {
  active = false;
  private above = 0;
  private lastAboveMs = Number.NEGATIVE_INFINITY;

  update(level: number, nowMs: number): boolean {
    if (level >= VAD_ON_LEVEL) {
      this.above += 1;
      this.lastAboveMs = nowMs;
      if (this.above >= VAD_ONSET_FRAMES) this.active = true;
    } else {
      this.above = 0;
      if (this.active && nowMs - this.lastAboveMs >= VAD_HANGOVER_MS) this.active = false;
    }
    return this.active;
  }

  reset(): void {
    this.active = false;
    this.above = 0;
    this.lastAboveMs = Number.NEGATIVE_INFINITY;
  }
}

/** A mutable latest/peak cell. push() is O(1), allocation-free and never throws, because
 *  client.ts calls onLevel before ws.send inside onFrame; it is safe after unmount. */
export class LevelBus {
  latest = 0;
  peak = 0;

  push(rms: number): void {
    try {
      const v = Number.isFinite(rms) ? rms : 0;
      this.latest = v;
      if (v > this.peak) this.peak = v;
    } catch {
      /* never let a level update break the audio path */
    }
  }

  /** Peak since the last read (so short bursts between frames still show), then reset. */
  read(): number {
    const p = Math.max(this.peak, this.latest);
    this.peak = 0;
    return p;
  }
}

/**
 * One rAF loop: reads the bus, sets `--call-level` on target (only when it moved), and feeds
 * the local VAD. onVadChange fires only on flips. Stops when the component unmounts or when
 * `enabled` is false (the variable is reset to 0).
 */
export function useLevelDriver(
  bus: LevelBus,
  targetRef: RefObject<HTMLElement | null>,
  onVadChange: (on: boolean) => void,
  enabled = true,
): void {
  const vadCb = useRef(onVadChange);
  vadCb.current = onVadChange;

  useEffect(() => {
    const el0 = targetRef.current;
    if (!enabled) {
      el0?.style.setProperty("--call-level", "0");
      return;
    }
    const vad = new LocalVad();
    let shown = 0;
    let level = 0;
    let raf = 0;
    let lastVad = false;
    const frame = (now: number) => {
      level = smooth(level, rmsToLevel(bus.read()));
      if (level < 0.005) level = 0;
      const el = targetRef.current;
      if (el && Math.abs(level - shown) > LEVEL_EPSILON) {
        shown = level;
        el.style.setProperty("--call-level", level.toFixed(3));
      } else if (el && level === 0 && shown !== 0) {
        shown = 0;
        el.style.setProperty("--call-level", "0");
      }
      const on = vad.update(level, now);
      if (on !== lastVad) {
        lastVad = on;
        vadCb.current(on);
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      targetRef.current?.style.setProperty("--call-level", "0");
      if (lastVad) vadCb.current(false);
    };
  }, [bus, targetRef, enabled]);
}
