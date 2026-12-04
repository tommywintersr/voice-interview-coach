// React glue for the caption clock and the thinking state (call-sync.md §2.3/§4, G5, G17, G18).
// Owns one CaptionClock, its Path A CallbackSource and a ThinkingMachine. The rAF loop runs only
// while the clock has something left to reveal; React state changes only when the reveal map
// changes (word boundaries) or the thinking state flips. Never closes, resumes or otherwise
// touches the AudioContext; it only reads its clock (G18).
import { useEffect, useRef, useState } from "react";
import type { Turn } from "../../../../server/types.ts";
import type { InterviewState } from "../../phonic/client.ts";
import { CallbackSource } from "./callbackSource.ts";
import { CAPTION_EXTRA_LAG_MS, CaptionClock, EMPTY_REVEAL, pickAudible } from "./captions.ts";
import type { Reveal } from "./captions.ts";
import { ThinkingMachine } from "./thinking.ts";
import type { ThinkingState } from "./thinking.ts";

const DEV = (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true;

/** The sample being heard now on the context's clock (G5 clamps). Demo (ctx null): performance time. */
export function audibleTime(ctx: AudioContext | null, prev: number): number {
  if (!ctx) return performance.now() / 1000;
  let ts: number | undefined;
  try {
    ts = typeof ctx.getOutputTimestamp === "function" ? ctx.getOutputTimestamp().contextTime : undefined;
  } catch {
    ts = undefined;
  }
  return pickAudible({
    currentTime: ctx.currentTime,
    outputTs: ts,
    outputLatency: ctx.outputLatency || 0,
    baseLatency: ctx.baseLatency || 0,
    prev,
    closed: ctx.state === "closed",
  });
}

export interface CaptionFeed {
  /** Join: the client's AudioContext (null in the demo). Resets everything. */
  start(ctx: AudioContext | null): void;
  onState(s: InterviewState): void;
  /** Call synchronously from onTranscript (arrival time matters), before any coalescing. */
  onTranscript(turns: Turn[]): void;
  /** The client's onLevel (mic RMS, 50 Hz). O(1), never throws. */
  onLevel(rms: number): void;
  reset(): void;
}

export interface Captions {
  reveal: Reveal;
  thinking: ThinkingState;
  /** Stable for the component's lifetime. */
  feed: CaptionFeed;
}

export function useCaptions(): Captions {
  const [reveal, setReveal] = useState<Reveal>(EMPTY_REVEAL);
  const [thinking, setThinking] = useState<ThinkingState>(null);
  const feedRef = useRef<{ feed: CaptionFeed; arm: () => void; dispose: () => void } | null>(null);

  if (!feedRef.current) {
    let ctx: AudioContext | null = null;
    let lastRender = 0;
    let lastAudible = 0;
    let raf = 0;
    let disposed = false;
    let shownReveal: Reveal = EMPTY_REVEAL;
    let shownThinking: ThinkingState = null;
    let turnNo = 0;

    const clock = new CaptionClock();
    const source = new CallbackSource((e) => clock.ingest(e));
    const machine = new ThinkingMachine();
    if (DEV) {
      clock.onPartDone = (i) => {
        turnNo++;
        console.debug(`[sync] turn ${turnNo}: ${i.words} words, cps ${i.cps}${i.interrupted ? ", interrupted" : ""}`);
      };
    }

    const renderNow = (): number => {
      if (!ctx) return performance.now() / 1000;
      if (ctx.state !== "closed") lastRender = ctx.currentTime;
      return lastRender;
    };
    const publishThinking = () => {
      const t = machine.state(performance.now());
      if (t !== shownThinking) {
        shownThinking = t;
        if (!disposed) setThinking(t);
      }
    };
    const frame = () => {
      raf = 0;
      if (disposed) return;
      source.tick(renderNow());
      lastAudible = audibleTime(ctx, lastAudible);
      const m = clock.reveal(lastAudible - CAPTION_EXTRA_LAG_MS / 1000);
      if (m !== shownReveal) {
        shownReveal = m;
        setReveal(m);
      }
      const active = clock.active();
      machine.assistantAudible(active && clock.speaking());
      publishThinking();
      if (active) raf = requestAnimationFrame(frame);
    };
    const kick = () => {
      if (!raf && !disposed) raf = requestAnimationFrame(frame);
    };
    const resetAll = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      source.reset();
      machine.reset();
      lastAudible = 0;
      lastRender = 0;
      turnNo = 0;
      shownReveal = EMPTY_REVEAL;
      shownThinking = null;
      if (!disposed) {
        setReveal(EMPTY_REVEAL);
        setThinking(null);
      }
    };

    const feed: CaptionFeed = {
      start(c) {
        resetAll();
        ctx = c;
      },
      onState(s) {
        source.onState(s, renderNow());
        machine.phase(s.phase);
        machine.userSpeaking(s.userSpeaking, performance.now());
        publishThinking();
        kick();
      },
      onTranscript(turns) {
        const r = source.onTranscript(turns, renderNow(), Date.now());
        if (r.text) {
          machine.assistantText(r.newTurn, performance.now());
          publishThinking();
        }
        kick();
      },
      onLevel(rms) {
        try {
          machine.level(rms, performance.now());
          publishThinking();
        } catch {
          /* never let the indicator break the audio path */
        }
      },
      reset() {
        resetAll();
        ctx = null;
      },
    };
    feedRef.current = {
      feed,
      arm: () => { disposed = false; },
      dispose: () => {
        disposed = true;
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        ctx = null;
      },
    };
  }

  // Re-armed on (re)mount so React StrictMode's mount/unmount/mount keeps a working feed.
  useEffect(() => {
    feedRef.current?.arm();
    return () => feedRef.current?.dispose();
  }, []);

  return { reveal, thinking, feed: feedRef.current.feed };
}
