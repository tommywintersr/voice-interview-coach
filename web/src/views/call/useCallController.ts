// The real wiring that used to live in Interview.tsx: join, mute, end, retryFinish, the
// beforeunload guard, dispose-on-unmount and the onEnded branching (call-ui.md §2 Controller rules).
import { useCallback, useEffect, useRef, useState } from "react";
import type { Turn } from "../../../../server/types.ts";
import type { EndResult, InterviewCallbacks, InterviewError, InterviewState } from "../../phonic/client.ts";
import type { CallDeps, CallDriver } from "./deps.ts";
import type { Reveal } from "./captions.ts";
import { announcementFor } from "./derive.ts";
import { LevelBus } from "./levels.ts";
import type { ThinkingState } from "./thinking.ts";
import { useCaptions } from "./useCaptions.ts";

export interface CallController {
  state: InterviewState | null;
  /** The full transcript, exactly as client.ts emits it (the saved transcript). Display it through
   *  applyReveal(turns, reveal, timing, phase === "ended") from captions.ts. */
  turns: Turn[];
  /** Interviewer text as heard so far, keyed by turn started_at (call-sync.md §2.3, G6). Changes at word boundaries only. */
  reveal: Reveal;
  /** Mic-driven interviewer-tile state after the candidate goes quiet; null otherwise. No aria-live (G7). */
  thinking: ThinkingState;
  /** Non-fatal onError, shown in the ErrorBanner. */
  error: InterviewError | null;
  /** Join failures (beginJoin, mic, onEnded{started:false}), shown in the green room. */
  joinError: InterviewError | null;
  ended: EndResult | null;
  /** Join clicked and the call screen is up (until a failed start sends us back). */
  inCall: boolean;
  retrying: boolean;
  /** Wall-clock ms at readyAtMs, set once; for transcript timestamps. */
  callStartWallMs: number | null;
  bus: LevelBus;
  join(): void;
  toggleMute(): void;
  end(): void;
  retryFinish(): Promise<void>;
  dismissError(): void;
}

function plainError(title: string, message: string): InterviewError {
  return { title, message, details: [], code: null };
}

export function useCallController(
  deps: CallDeps,
  onFinished: () => void,
  announce: (msg: string) => void,
  autoJoin = false,
): CallController {
  const clientRef = useRef<CallDriver | null>(null);
  const cancelledRef = useRef(false);
  const inCallRef = useRef(autoJoin);
  const stateRef = useRef<InterviewState | null>(null);
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;
  const announceRef = useRef(announce);
  announceRef.current = announce;
  const busRef = useRef<LevelBus | null>(null);
  if (!busRef.current) busRef.current = new LevelBus();
  const bus = busRef.current;
  const captions = useCaptions();
  const capFeed = captions.feed;

  const [state, setState] = useState<InterviewState | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [error, setError] = useState<InterviewError | null>(null);
  const [joinError, setJoinError] = useState<InterviewError | null>(null);
  const [ended, setEnded] = useState<EndResult | null>(null);
  const [inCall, setInCall] = useState(autoJoin);
  const [retrying, setRetrying] = useState(false);
  const [callStartWallMs, setCallStartWallMs] = useState<number | null>(null);
  const callStartRef = useRef<number | null>(null);

  // Transcript updates are coalesced to one setTurns per animation frame (required: the panel
  // is open by default and onTranscript fires on every text chunk).
  const pendingTurns = useRef<Turn[] | null>(null);
  const turnsRaf = useRef(0);
  const flushTurns = useCallback(() => {
    if (turnsRaf.current) cancelAnimationFrame(turnsRaf.current);
    turnsRaf.current = 0;
    const t = pendingTurns.current;
    pendingTurns.current = null;
    if (t) setTurns(t);
  }, []);

  const backToGreenRoom = useCallback((reason: InterviewError | null) => {
    capFeed.reset();
    stateRef.current = null;
    setState(null);
    inCallRef.current = false;
    setInCall(false);
    setError(null);
    setJoinError(reason);
  }, [capFeed]);

  const runJoin = useCallback((ctx: AudioContext | null) => {
    inCallRef.current = true;
    setInCall(true);
    // The caption clock reads this context's clock only; the client owns the context (G18).
    capFeed.start(ctx);
    // Synchronous ownership take: the green room unmounting next cannot stop these tracks.
    const streamP = deps.media.takeStream();
    const callbacks: InterviewCallbacks = {
      onState: (s) => {
        capFeed.onState(s);
        const prev = stateRef.current;
        stateRef.current = s;
        setState(s);
        if (s.readyAtMs !== null && callStartRef.current === null) {
          callStartRef.current = Date.now() - (performance.now() - s.readyAtMs);
          setCallStartWallMs(callStartRef.current);
        }
        if (s.phase === "ended") flushTurns();
        const msg = announcementFor(prev, s);
        if (msg) announceRef.current(msg);
      },
      onTranscript: (t) => {
        // First, synchronously: the arrival time is the piece's anchor, and the captions frame is
        // requested before the turns frame, so a new row never renders ahead of its reveal.
        capFeed.onTranscript(t);
        pendingTurns.current = t;
        if (!turnsRaf.current) {
          turnsRaf.current = requestAnimationFrame(() => {
            turnsRaf.current = 0;
            flushTurns();
          });
        }
      },
      onLevel: (rms) => {
        bus.push(rms);
        capFeed.onLevel(rms);
      },
      onError: (e) => setError(e),
      onEnded: (r) => {
        clientRef.current = null; // a driver is single-use
        if (!r.started) {
          // Never went live: back to the green room with why, and allow another try.
          backToGreenRoom(r.reason);
          return;
        }
        flushTurns();
        setEnded(r);
        if (r.reason) setError(null); // shown in the EndedOverlay only
        if (r.clean && !r.finishError && !r.reason) onFinishedRef.current();
      },
    };
    void (async () => {
      const s = await streamP;
      if (cancelledRef.current) {
        void deps.media.release(ctx, s.ok ? s.stream : null);
        return;
      }
      if (!s.ok) {
        await deps.media.release(ctx, null);
        backToGreenRoom(plainError("Microphone unavailable", s.message));
        return;
      }
      const client = deps.createDriver(callbacks);
      clientRef.current = client;
      await client.start(ctx, s.stream);
    })();
  }, [deps, bus, flushTurns, backToGreenRoom, capFeed]);

  /** Must run synchronously from the click: beginJoin creates the AudioContext. */
  const join = useCallback(() => {
    if (inCallRef.current || clientRef.current) return;
    const j = deps.media.beginJoin();
    if (!j.ok) {
      setJoinError(plainError(j.title, j.message));
      return;
    }
    setJoinError(null);
    setError(null);
    setEnded(null);
    callStartRef.current = null;
    setCallStartWallMs(null);
    pendingTurns.current = null;
    setTurns([]);
    runJoin(j.ctx);
  }, [deps, runJoin]);

  // Demo only: scenes that start in the call screen. beginJoin there needs no gesture.
  useEffect(() => {
    if (!autoJoin) return;
    const j = deps.media.beginJoin();
    if (j.ok) runJoin(j.ctx);
    else backToGreenRoom(plainError(j.title, j.message));
  }, []);

  // Unmount: end quietly (saves and finishes), close the preview, cancel pending frames.
  useEffect(() => {
    cancelledRef.current = false;
    return () => {
      cancelledRef.current = true;
      clientRef.current?.dispose();
      clientRef.current = null;
      deps.media.closePreview();
      if (turnsRaf.current) cancelAnimationFrame(turnsRaf.current);
      turnsRaf.current = 0;
      capFeed.reset();
    };
  }, [deps, capFeed]);

  // Warn before reloading or closing the tab while the call is up.
  const guarded = deps.guardUnload && !!state && state.phase !== "idle" && state.phase !== "ended";
  useEffect(() => {
    if (!guarded) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [guarded]);

  const toggleMute = useCallback(() => {
    const c = clientRef.current;
    const s = stateRef.current;
    if (!c || !s) return;
    c.setMuted(!s.muted);
  }, []);

  const end = useCallback(() => { clientRef.current?.end(); }, []);

  const retryFinish = useCallback(async () => {
    setRetrying(true);
    try {
      await deps.finish();
      onFinishedRef.current();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setEnded((prev) => prev && { ...prev, finishError: msg });
    } finally {
      setRetrying(false);
    }
  }, [deps]);

  const dismissError = useCallback(() => setError(null), []);

  return {
    state, turns, reveal: captions.reveal, thinking: captions.thinking,
    error, joinError, ended, inCall, retrying, callStartWallMs, bus,
    join, toggleMute, end, retryFinish, dismissError,
  };
}
