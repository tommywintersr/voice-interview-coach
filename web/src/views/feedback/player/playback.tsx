// One playback controller for the review player (docs/plans/review-player.md §6, Gate 6–12).
// The only file that renders the media element or sets currentTime / playbackRate / volume / muted, or starts and
// stops playback. Everything else calls the context. Two contexts: what rarely changes (usePlayback) and what changes
// per turn (usePlaybackNow). The position is an external store, never React state per frame.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import type { AskedQuestion, DeliveryMetrics, Feedback, QuestionRef, Session, SessionAudio, Turn } from "../../../../../server/types.ts";
import { api } from "../../../api.ts";
import { errMsg } from "../../../util.ts";
import { answerWindow, PREROLL_SEC } from "../audioSync.ts";
import { prefersReducedMotion, useStable } from "../bits.tsx";
import { buildTimeline, collectNotes, segmentIndexAt, speakerAt, SPEEDS, turnIdxAt } from "../review/model.ts";
import type { Timeline } from "../review/model.ts";

export type PlaybackMode = "linked" | "audio" | "transcript";
export interface PositionStore { get(): number; subscribe(fn: () => void): () => void }

export interface PlaybackApi {
  mode: PlaybackMode; timeline: Timeline; duration: number; position: PositionStore;
  rate: number; setRate(r: number): void;
  volume: number; muted: boolean; setVolume(v: number): void; toggleMute(): void;
  play(): void; pause(): void; toggle(): void;
  seek(sec: number): void; skip(deltaSec: number): void;
  seekToTurn(idx: number): void; stepTurn(dir: 1 | -1): void;
  playAnswer(idx: number): void; isLinked(idx: number): boolean;
  follow: boolean; setFollow(on: boolean): void;
  audio: SessionAudio | null; saved: boolean; linked: boolean;
  offer: "none" | "get" | "no-recording";
  fetchRecording(): Promise<void>; busy: boolean; error: string | null; playError: boolean;
}
export interface PlaybackNow { playing: boolean; currentIdx: number | null; speaker: Turn["role"] | null; answerIdx: number | null }

const RATE_KEY = "fb.audio.rate";
const VOLUME_KEY = "fb.audio.volume";

function loadRate(): number {
  try {
    const v = Number(window.localStorage.getItem(RATE_KEY));
    return (SPEEDS as readonly number[]).includes(v) ? v : 1;
  } catch { return 1; }
}
function loadVolume(): number {
  try {
    const raw = window.localStorage.getItem(VOLUME_KEY);
    const v = raw === null ? NaN : Number(raw);
    return Number.isFinite(v) && v >= 0 && v <= 1 ? v : 1;
  } catch { return 1; }
}

class Store implements PositionStore {
  private v = 0;
  private fns = new Set<() => void>();
  get = () => this.v;
  subscribe = (fn: () => void) => { this.fns.add(fn); return () => { this.fns.delete(fn); }; };
  set(v: number) {
    if (v === this.v) return;
    this.v = v;
    for (const fn of this.fns) fn();
  }
}

const EMPTY_TIMELINE: Timeline = { axis: "none", duration: 0, segments: [], starts: new Map(), markers: [], ticks: [] };
const NOOP_STORE: PositionStore = { get: () => 0, subscribe: () => () => {} };
const NOOP_API: PlaybackApi = {
  mode: "transcript", timeline: EMPTY_TIMELINE, duration: 0, position: NOOP_STORE,
  rate: 1, setRate: () => {}, volume: 1, muted: false, setVolume: () => {}, toggleMute: () => {},
  play: () => {}, pause: () => {}, toggle: () => {}, seek: () => {}, skip: () => {}, seekToTurn: () => {}, stepTurn: () => {},
  playAnswer: () => {}, isLinked: () => false, follow: false, setFollow: () => {},
  audio: null, saved: false, linked: false, offer: "none", fetchRecording: async () => {}, busy: false, error: null, playError: false,
};
const NOOP_NOW: PlaybackNow = { playing: false, currentIdx: null, speaker: null, answerIdx: null };

const ApiCtx = createContext<PlaybackApi>(NOOP_API);
const NowCtx = createContext<PlaybackNow>(NOOP_NOW);
export function usePlayback(): PlaybackApi { return useContext(ApiCtx); }
export function usePlaybackNow(): PlaybackNow { return useContext(NowCtx); }

/** Floored seconds of the position; for the small mm:ss readouts only (one render a second). */
export function usePositionSeconds(): number {
  const { position } = usePlayback();
  return useSyncExternalStore(position.subscribe, () => Math.floor(position.get()));
}

/** Calls fn with the position on every change (per frame while playing). For refs that move; never set React state in fn. */
export function usePositionListener(fn: (sec: number) => void): void {
  const { position } = usePlayback();
  const f = useRef(fn);
  f.current = fn;
  useLayoutEffect(() => {
    const run = () => f.current(position.get());
    run();
    return position.subscribe(run);
  }, [position]);
}

export function PlaybackProvider(p: {
  session: Session; turns: Turn[] | null; delivery: DeliveryMetrics | null; feedback: Feedback | null;
  asked: AskedQuestion[] | null; questions: QuestionRef[] | null; showConsistency: boolean; accuracyOn: boolean;
  onChanged: () => void; children: ReactNode;
}) {
  const { session, turns, delivery, feedback, asked, questions, showConsistency, accuracyOn, onChanged } = p;
  const id = session.id;
  const audio = useStable<SessionAudio | null>(session.audio ?? null);
  const saved = audio?.state === "saved" && !!audio.file;
  const savedAt = audio?.saved_at ?? null;

  // ---------- element errors and metadata ----------
  const [playError, setPlayError] = useState(false);
  const [reloadN, setReloadN] = useState(0);
  const [meta, setMeta] = useState<{ at: string | null; sec: number } | null>(null);
  const playErrRef = useRef(playError);
  playErrRef.current = playError;
  useEffect(() => { setPlayError(false); }, [savedAt]);
  const durationSec = (meta && meta.at === savedAt ? meta.sec : null) ?? (audio?.duration_ms ? audio.duration_ms / 1000 : 0);
  const playable = saved && !playError;

  // ---------- timeline ----------
  const notes = useMemo(() => collectNotes(feedback, { accuracyOn, showConsistency }), [feedback, accuracyOn, showConsistency]);
  const timeline = useMemo(() => buildTimeline({
    turns, delivery, notes, asked, questions,
    audio: playable ? { t0: audio?.t0 ?? null, durationSec } : null,
  }), [turns, delivery, notes, asked, questions, playable, audio?.t0, durationSec]);
  const linked = playable && timeline.axis === "audio";
  const mode: PlaybackMode = playable ? (linked ? "linked" : "audio") : "transcript";
  const duration = mode === "transcript" ? timeline.duration : (durationSec || timeline.duration);

  const tl = useRef(timeline);
  tl.current = timeline;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const durRef = useRef(duration);
  durRef.current = duration;
  const turnsRef = useRef(turns);
  turnsRef.current = turns;

  // ---------- position + "now" state ----------
  const store = useMemo(() => new Store(), []);
  const [playing, setPlaying] = useState(false);
  const [currentIdx, setCurrentIdx] = useState<number | null>(null);
  const [speaker, setSpeaker] = useState<Turn["role"] | null>(null);
  const [answerIdx, setAnswerIdx] = useState<number | null>(null);
  const idxRef = useRef<number | null>(null);
  const spRef = useRef<Turn["role"] | null>(null);
  const playingRef = useRef(false);

  const setNow = useCallback((idx: number | null, sp: Turn["role"] | null) => {
    if (idx !== idxRef.current) { idxRef.current = idx; setCurrentIdx(idx); }
    if (sp !== spRef.current) { spRef.current = sp; setSpeaker(sp); }
  }, []);

  /** Derive the row and the speaker from a position (Gate 10). */
  const updateNow = useCallback((t: number) => {
    const m = modeRef.current;
    const segs = tl.current.segments;
    if (m === "audio") { setNow(null, null); return; }
    if (m === "transcript") {
      const k = segmentIndexAt(segs, t + 0.001);
      const s = k >= 0 ? segs[k] : null;
      setNow(s ? s.turnIdx : null, s ? s.role : null);
      return;
    }
    setNow(turnIdxAt(segs, t), speakerAt(segs, t));
  }, [setNow]);

  // ---------- element ----------
  const elRef = useRef<HTMLAudioElement | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const answerRef = useRef<{ idx: number; from: number; to: number } | null>(null);
  const answerRaf = useRef(0);
  const headRaf = useRef(0);
  const pendingTurn = useRef<number | null>(null);
  const [rate, setRateState] = useState<number>(loadRate);
  const [volume, setVolumeState] = useState<number>(loadVolume);
  const [muted, setMuted] = useState(false);
  const prefs = useRef({ rate, volume, muted });
  prefs.current = { rate, volume, muted };

  const applyPrefs = useCallback((el: HTMLAudioElement) => {
    el.playbackRate = prefs.current.rate;
    el.volume = prefs.current.volume;
    el.muted = prefs.current.muted;
  }, []);
  useEffect(() => { if (elRef.current) applyPrefs(elRef.current); }, [rate, volume, muted, applyPrefs]);

  const clearAnswer = useCallback(() => {
    answerRef.current = null;
    if (answerRaf.current) { cancelAnimationFrame(answerRaf.current); answerRaf.current = 0; }
    setAnswerIdx(null);
  }, []);

  /** Stops the element once an "answer only" playback has passed its end (or the user wandered off). */
  const checkAnswer = useCallback(() => {
    const a = answerRef.current;
    const el = elRef.current;
    if (!a || !el) return false;
    if (el.currentTime >= a.to || el.currentTime < a.from - 1) {
      el.pause();
      clearAnswer();
      return true;
    }
    return false;
  }, [clearAnswer]);

  const startAnswerRaf = useCallback(() => {
    if (answerRaf.current) return;
    const tick = () => {
      answerRaf.current = 0;
      if (!answerRef.current || checkAnswer()) return;
      answerRaf.current = requestAnimationFrame(tick);
    };
    answerRaf.current = requestAnimationFrame(tick);
  }, [checkAnswer]);

  const stopHead = useCallback(() => {
    if (headRaf.current) { cancelAnimationFrame(headRaf.current); headRaf.current = 0; }
  }, []);
  /** Playhead loop while playing; none under reduced motion (timeupdate only, Gate 28). */
  const startHead = useCallback(() => {
    if (headRaf.current || prefersReducedMotion()) return;
    const tick = () => {
      headRaf.current = 0;
      const el = elRef.current;
      if (!el || !playingRef.current) return;
      store.set(el.currentTime);
      updateNow(el.currentTime);
      headRaf.current = requestAnimationFrame(tick);
    };
    headRaf.current = requestAnimationFrame(tick);
  }, [store, updateNow]);

  const seekElToTurn = useCallback((el: HTMLAudioElement, idx: number) => {
    const start = tl.current.axis === "audio" ? tl.current.starts.get(idx) : undefined;
    if (start === undefined) return false;
    const t = Math.max(0, start - PREROLL_SEC);
    el.currentTime = t;
    store.set(t);
    setNow(idx, speakerAt(tl.current.segments, t));
    return true;
  }, [store, setNow]);

  const registerEl = useCallback((el: HTMLAudioElement | null) => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    elRef.current = el;
    if (!el) { playingRef.current = false; setPlaying(false); stopHead(); return; }
    const onTime = () => {
      store.set(el.currentTime);
      if (checkAnswer()) return;
      updateNow(el.currentTime);
    };
    const onPlay = () => { playingRef.current = true; setPlaying(true); startHead(); };
    const onPause = () => { playingRef.current = false; setPlaying(false); stopHead(); clearAnswer(); };
    const onMeta = () => {
      if (Number.isFinite(el.duration) && el.duration > 0) setMeta({ at: audio?.saved_at ?? null, sec: el.duration });
      applyPrefs(el);
      if (pendingTurn.current !== null) {
        const idx = pendingTurn.current;
        pendingTurn.current = null;
        seekElToTurn(el, idx);
      }
    };
    el.addEventListener("timeupdate", onTime);
    el.addEventListener("seeked", onTime);
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("ended", onPause);
    el.addEventListener("loadedmetadata", onMeta);
    applyPrefs(el);
    if (el.readyState >= 1) onMeta();
    cleanupRef.current = () => {
      el.removeEventListener("timeupdate", onTime);
      el.removeEventListener("seeked", onTime);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("ended", onPause);
      el.removeEventListener("loadedmetadata", onMeta);
    };
  }, [store, checkAnswer, updateNow, startHead, stopHead, clearAnswer, applyPrefs, seekElToTurn, audio?.saved_at]);

  useEffect(() => () => {
    cleanupRef.current?.();
    if (answerRaf.current) cancelAnimationFrame(answerRaf.current);
    if (headRaf.current) cancelAnimationFrame(headRaf.current);
  }, []);

  // ---------- mode changes (§6.1): keep the cursor's turn ----------
  const prevMode = useRef(mode);
  useEffect(() => {
    const was = prevMode.current;
    prevMode.current = mode;
    if (was === mode) { updateNow(store.get()); return; }
    const idx = idxRef.current;
    if (mode === "transcript") {
      const at = idx !== null ? tl.current.starts.get(idx) : undefined;
      store.set(at ?? 0);
      updateNow(at ?? 0);
    } else if (was === "transcript" && mode === "linked") {
      store.set(0);
      setNow(null, null);
      const el = elRef.current;
      if (idx !== null) {
        if (el && el.readyState >= 1) seekElToTurn(el, idx);
        else pendingTurn.current = idx;
      }
    } else {
      updateNow(store.get());
    }
  }, [mode, timeline, store, updateNow, setNow, seekElToTurn]);

  // ---------- controls ----------
  const [follow, setFollowState] = useState(true);
  const setFollow = useCallback((on: boolean) => setFollowState(on), []);

  const setRate = useCallback((r: number) => {
    if (!(SPEEDS as readonly number[]).includes(r)) return;
    setRateState(r);
    try { window.localStorage.setItem(RATE_KEY, String(r)); } catch { /* storage unavailable */ }
  }, []);
  const setVolume = useCallback((v: number) => {
    const x = Math.min(1, Math.max(0, v));
    setVolumeState(x);
    if (x > 0) setMuted(false);
    try { window.localStorage.setItem(VOLUME_KEY, String(x)); } catch { /* storage unavailable */ }
  }, []);
  const toggleMute = useCallback(() => setMuted((m) => !m), []);

  const play = useCallback(() => {
    const el = elRef.current;
    if (!el || modeRef.current === "transcript") return;
    setFollowState(true);
    el.play().catch(() => {});
  }, []);
  const pause = useCallback(() => { elRef.current?.pause(); }, []);
  const toggle = useCallback(() => {
    const el = elRef.current;
    if (!el || modeRef.current === "transcript") return;
    if (el.paused) { setFollowState(true); el.play().catch(() => {}); } else el.pause();
  }, []);

  const seek = useCallback((sec: number) => {
    const t = Math.min(Math.max(0, sec), durRef.current || 0);
    if (modeRef.current === "transcript") { store.set(t); updateNow(t); return; }
    const el = elRef.current;
    if (!el) return;
    clearAnswer();
    el.currentTime = t;
    store.set(t);
    updateNow(t);
  }, [store, updateNow, clearAnswer]);

  const skip = useCallback((d: number) => seek(store.get() + d), [seek, store]);

  const seekToTurn = useCallback((idx: number) => {
    const m = modeRef.current;
    if (m === "audio") return;
    if (m === "transcript") {
      const at = tl.current.starts.get(idx);
      if (at === undefined) return;
      store.set(at);
      updateNow(at);
      return;
    }
    const el = elRef.current;
    if (!el) return;
    if (tl.current.starts.get(idx) === undefined) return;
    clearAnswer();
    seekElToTurn(el, idx);
  }, [store, updateNow, clearAnswer, seekElToTurn]);

  const stepTurn = useCallback((dir: 1 | -1) => {
    const segs = tl.current.segments;
    if (!segs.length || modeRef.current === "audio") return;
    const pos = store.get();
    const transcript = modeRef.current === "transcript";
    const k = segmentIndexAt(segs, transcript ? pos + 0.001 : pos + PREROLL_SEC + 0.02);
    let target: number;
    if (dir === 1) target = Math.min(segs.length - 1, k + 1);
    else if (k < 0) target = 0;
    else if (!transcript && pos > segs[k].start + 1.5) target = k;
    else target = Math.max(0, k - 1);
    seekToTurn(segs[target].turnIdx);
  }, [store, seekToTurn]);

  const playAnswer = useCallback((idx: number) => {
    const el = elRef.current;
    if (!el || modeRef.current !== "linked") return;
    if (answerRef.current?.idx === idx) { el.pause(); clearAnswer(); return; }
    const w = answerWindow(turnsRef.current ?? [], idx, tl.current.starts, durRef.current);
    if (!w) return;
    answerRef.current = { idx, ...w };
    setAnswerIdx(idx);
    setFollowState(true);
    el.currentTime = w.from;
    store.set(w.from);
    startAnswerRaf();
    el.play().catch(() => clearAnswer());
  }, [clearAnswer, startAnswerRaf, store]);

  const isLinked = useCallback((idx: number) => tl.current.axis === "audio" && modeRef.current === "linked" && tl.current.starts.has(idx), []);

  // ---------- fetch / pending poll (AudioPlayer.tsx today, unchanged) ----------
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fetchRecording = useCallback(async () => {
    setBusy(true); setError(null);
    try { await api.fetchAudio(id); onChanged(); } catch (e) { setError(errMsg(e)); } finally {
      setBusy(false);
      if (playErrRef.current) { setReloadN((n) => n + 1); setPlayError(false); }
    }
  }, [id, onChanged]);

  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const pending = audio?.state === "pending";
  useEffect(() => {
    if (!pending) return;
    const until = Date.now() + 5 * 60_000;
    const t = window.setInterval(() => {
      if (Date.now() > until) window.clearInterval(t);
      else onChangedRef.current();
    }, 3000);
    return () => window.clearInterval(t);
  }, [pending]);

  const finished = session.status === "done" || session.status === "error";
  const offer: PlaybackApi["offer"] =
    audio?.state === "unavailable" ? "no-recording"
    : !audio && session.conversation_id && finished ? (session.phonic_deleted ? "no-recording" : "get")
    : "none";

  const apiValue = useMemo<PlaybackApi>(() => ({
    mode, timeline, duration, position: store,
    rate, setRate, volume, muted, setVolume, toggleMute,
    play, pause, toggle, seek, skip, seekToTurn, stepTurn, playAnswer, isLinked,
    follow, setFollow, audio, saved, linked, offer, fetchRecording, busy, error, playError,
  }), [mode, timeline, duration, store, rate, setRate, volume, muted, setVolume, toggleMute, play, pause, toggle, seek, skip,
    seekToTurn, stepTurn, playAnswer, isLinked, follow, setFollow, audio, saved, linked, offer, fetchRecording, busy, error, playError]);

  const nowValue = useMemo<PlaybackNow>(() => ({ playing, currentIdx, speaker, answerIdx }), [playing, currentIdx, speaker, answerIdx]);

  return (
    <ApiCtx.Provider value={apiValue}>
      <NowCtx.Provider value={nowValue}>
        {p.children}
        {saved && (
          <audio
            key={`${savedAt ?? "saved"}-${reloadN}`}
            ref={registerEl}
            className="rp-audio-el"
            preload="metadata"
            src={api.audioUrl(id)}
            onError={() => setPlayError(true)}
          />
        )}
      </NowCtx.Provider>
    </ApiCtx.Provider>
  );
}
