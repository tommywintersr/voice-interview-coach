// Dev-only demo deps (call-ui.md §9): scripted InterviewCallbacks for 8 static scenes.
// Type-only imports from client.ts / server types / deps.ts. No network, no mic, no audio graph.
import type { Turn } from "../../../../../server/types.ts";
import type { EndResult, InterviewCallbacks, InterviewState } from "../../../phonic/client.ts";
import type { CallDeps, CallDriver, CallMedia } from "../deps.ts";

export const DEMO_SCENES = [
  "greenroom", "connecting", "interviewer", "candidate", "muted", "near-end", "reconnecting", "ended-error",
  "captions", "thinking",
] as const;
export type DemoScene = (typeof DEMO_SCENES)[number];
export const DEMO_LENGTH_MIN = 20;
/** `captions` scene: text arrival pace (call-sync Step 3: about 16 chars/s). */
const DEMO_CAPTION_CPS = 16;
/** `thinking` scene: one scripted answer (burst, then quiet) every 7 s, inside the 8 s thinking cap. */
const DEMO_ANSWER_CYCLE_MS = 7_000;

export function parseScene(v: string | null): DemoScene {
  return (DEMO_SCENES as readonly string[]).includes(v ?? "") ? (v as DemoScene) : "greenroom";
}

// ---------- level generator (50 Hz in the call, rAF in the green room) ----------
const NOISE_FLOOR = 0.002;

class LevelGen {
  private burstUntil = 0;
  private gapUntil = 0;
  private amp = 0;
  constructor(public speech: boolean) {}

  next(now: number): number {
    const floor = NOISE_FLOOR * (0.6 + Math.random() * 0.8);
    if (!this.speech) return floor;
    if (now < this.burstUntil) return Math.max(floor, this.amp * (0.65 + Math.random() * 0.35));
    if (now < this.gapUntil) return floor;
    // A syllable-like burst of 120–250 ms at rms 0.03–0.2, then a short gap.
    this.burstUntil = now + 120 + Math.random() * 130;
    this.amp = 0.03 + Math.random() * 0.17;
    this.gapUntil = this.burstUntil + 60 + Math.random() * 180;
    return this.amp;
  }
}

// ---------- scripted transcript (already normalized) ----------
const PRELOADED: Array<[Turn["role"], number, string]> = [
  ["assistant", 3, "Hi Alex, thanks for making the time today. I'm Alex, I lead product for the platform team at Acme Analytics. I'd like to start with a quick overview of your background, then go into a couple of situations from your recent work."],
  ["user", 21, "Thanks for having me. I've spent the last six years in B2B SaaS product management, most recently owning the integrations platform at a scheduling company, where we went from four partner integrations to about forty."],
  ["assistant", 40, "That's a big jump. What was the main constraint you had to solve to scale integrations that quickly?"],
  ["user", 52, "Mostly our own API. Every partner needed bespoke work, so I pushed for a public, versioned API with webhooks and a partner sandbox. It took a quarter, but after that most new partners self-served."],
  ["assistant", 70, "How did you convince leadership to spend a full quarter on that instead of shipping the integrations customers were asking for?"],
  ["user", 81, "I showed the cost per integration over the previous year and modelled the break-even. Leadership agreed once they saw we'd pay it back by the sixth partner, and we committed to two flagship integrations in the same quarter."],
];

const GROWING = "Good. Let's go a level deeper on that. Tell me about a time when the platform roadmap and a major customer's request were in direct conflict. I'm interested in how you framed the trade-off, who you brought into the decision, what data you had and what you wished you had, how you communicated the outcome to the customer, and what you would do differently today if the same situation came up again with the team you have now. Take your time, and feel free to walk me through it step by step, starting with the context and the stakes for the business. I'd also like to hear how you measured whether the decision was right after the fact, and whether anything surprised you once it shipped. If there were people on the team who disagreed, tell me how you handled that, and whether you changed your mind on any part of it as you learned more.";

function buildTurns(callStartWallMs: number, extra: string | null): Turn[] {
  const turns: Turn[] = PRELOADED.map(([role, at, text], idx) => ({
    idx, role, text, started_at: new Date(callStartWallMs + at * 1000).toISOString(), duration_ms: null, source: "client",
  }));
  if (extra !== null) {
    turns.push({ idx: turns.length, role: "assistant", text: extra, started_at: new Date(callStartWallMs + 92_000).toISOString(), duration_ms: null, source: "client" });
  }
  return turns;
}

// ---------- driver ----------
class DemoDriver implements CallDriver {
  private s: InterviewState = {
    phase: "idle", assistantSpeaking: false, userSpeaking: false, muted: false, readyAtMs: null, lengthMin: null,
  };
  private timeouts = new Set<ReturnType<typeof setTimeout>>();
  private intervals = new Set<ReturnType<typeof setInterval>>();
  private gen = new LevelGen(false);
  private disposed = false;
  private finalized = false;
  /** `thinking` scene: when the scripted answer cycle started (performance.now()). */
  private cycleT0 = 0;

  constructor(private scene: DemoScene, private cb: InterviewCallbacks, private finish: () => Promise<void>) {}

  async start(): Promise<void> {
    this.emit({ phase: "connecting" });
    this.every(20, () => {
      const muted = this.s.muted || this.s.phase === "ended";
      const now = performance.now();
      this.cb.onLevel(muted ? 0 : this.scene === "thinking" ? this.answerLevel(now) : this.gen.next(now));
    });
    if (this.scene === "connecting") return;
    if (this.scene === "greenroom") this.after(1000, () => this.apply("interviewer"));
    else this.apply(this.scene);
  }

  setMuted(m: boolean): void {
    this.emit({ muted: m });
    if (m) this.cb.onLevel(0);
  }

  end(): void {
    if (this.finalized) return;
    this.finalized = true;
    if (this.s.readyAtMs === null && this.s.lengthMin === null) {
      // Like client.ts failBeforeStart: ended, then onEnded{started:false}.
      this.clearAll();
      this.emit({ phase: "ended" });
      this.ended({
        started: false, closeCode: null, clean: false, finishError: null,
        reason: { title: "Interview cancelled", message: "The interview was ended before it connected.", details: [], code: null },
      });
      return;
    }
    this.clearAll();
    this.emit({ phase: "ended", assistantSpeaking: false, userSpeaking: false });
    this.cb.onLevel(0);
    this.after(700, () => this.ended({ started: true, closeCode: 1000, clean: true, reason: null, finishError: null }));
  }

  dispose(): void {
    this.disposed = true;
    this.clearAll();
  }

  /** `thinking`: a 700 ms burst of speech (>= the 300 ms the machine needs), then quiet; repeats every 7 s
   *  so the indicator is always up within its 8 s cap (call-sync Step 3 notes). */
  private answerLevel(now: number): number {
    const t = (now - this.cycleT0) % DEMO_ANSWER_CYCLE_MS;
    if (t >= 200 && t < 900) return 0.1 * (0.8 + Math.random() * 0.4);
    return NOISE_FLOOR * (0.6 + Math.random() * 0.8);
  }

  private apply(scene: DemoScene): void {
    const now = performance.now();
    const L = DEMO_LENGTH_MIN * 60;
    const agoSec = scene === "near-end" ? L - 90 : scene === "reconnecting" ? 300 : 95;
    const readyAtMs = now - agoSec * 1000;
    const callStartWallMs = Date.now() - agoSec * 1000;
    const base: Partial<InterviewState> = { phase: "live", readyAtMs, lengthMin: DEMO_LENGTH_MIN };

    switch (scene) {
      case "interviewer": {
        this.emit({ ...base, assistantSpeaking: true });
        const words = GROWING.split(" ");
        let n = 4;
        this.cb.onTranscript(buildTurns(callStartWallMs, words.slice(0, n).join(" ")));
        const iv = this.every(300, () => {
          n = Math.min(words.length, n + 3 + Math.floor(Math.random() * 3));
          this.cb.onTranscript(buildTurns(callStartWallMs, words.slice(0, n).join(" ")));
          if (n >= words.length) { clearInterval(iv); this.intervals.delete(iv); }
        });
        break;
      }
      case "captions": {
        // The interviewer's words arrive at about speaking pace (16 chars/s) and are revealed as they come.
        this.emit({ ...base, assistantSpeaking: true });
        const t0 = performance.now();
        let n = GROWING.indexOf(" ");
        this.cb.onTranscript(buildTurns(callStartWallMs, GROWING.slice(0, n)));
        const iv = this.every(150, () => {
          const target = Math.floor(((performance.now() - t0) / 1000) * DEMO_CAPTION_CPS);
          if (target <= n) return;
          // Whole words only, like Phonic's word-level text.
          let end = target >= GROWING.length ? GROWING.length : GROWING.indexOf(" ", target);
          if (end < 0) end = GROWING.length;
          if (end <= n) return;
          n = end;
          this.cb.onTranscript(buildTurns(callStartWallMs, GROWING.slice(0, n)));
          if (n >= GROWING.length) {
            clearInterval(iv); this.intervals.delete(iv);
            this.emit({ assistantSpeaking: false });
          }
        });
        break;
      }
      case "thinking":
        // The last row is the candidate's; their mic goes quiet after a burst of speech.
        this.cycleT0 = performance.now();
        this.emit(base);
        this.cb.onTranscript(buildTurns(callStartWallMs, null));
        break;
      case "candidate":
        this.gen.speech = true;
        this.emit({ ...base, userSpeaking: true });
        this.cb.onTranscript(buildTurns(callStartWallMs, null));
        break;
      case "muted":
        this.emit({ ...base, muted: true });
        this.cb.onLevel(0);
        this.cb.onTranscript(buildTurns(callStartWallMs, null));
        break;
      case "near-end":
      case "reconnecting":
        this.emit({ ...base, phase: scene === "reconnecting" ? "reconnecting" : "live" });
        this.cb.onTranscript(buildTurns(callStartWallMs, null));
        break;
      case "ended-error":
        this.emit(base);
        this.cb.onTranscript(buildTurns(callStartWallMs, null));
        this.after(400, () => {
          this.finalized = true;
          this.clearAll();
          this.emit({ phase: "ended", assistantSpeaking: false, userSpeaking: false });
          this.cb.onLevel(0);
          // Like client.ts finalize: call finish once; the demo's first finish() rejects.
          this.after(500, () => {
            void this.finish().then(() => null, (e: unknown) => (e instanceof Error ? e.message : String(e))).then((finishError) => {
              this.ended({
                started: true, closeCode: 4506, clean: false,
                reason: {
                  title: "Connection closed (code 4506)",
                  message: "Phonic stopped receiving audio from this page (audio timeout). Keep this tab open and in the foreground during the interview.",
                  details: [], code: 4506,
                },
                finishError,
              });
            });
          });
        });
        break;
      default:
        this.emit(base);
    }
  }

  private emit(patch: Partial<InterviewState>): void {
    this.s = { ...this.s, ...patch };
    if (!this.disposed) this.cb.onState({ ...this.s });
  }

  private ended(r: EndResult): void {
    if (!this.disposed) this.cb.onEnded(r);
  }

  private after(ms: number, fn: () => void): void {
    const t = setTimeout(() => { this.timeouts.delete(t); if (!this.disposed) fn(); }, ms);
    this.timeouts.add(t);
  }

  private every(ms: number, fn: () => void): ReturnType<typeof setInterval> {
    const t = setInterval(() => { if (!this.disposed) fn(); }, ms);
    this.intervals.add(t);
    return t;
  }

  private clearAll(): void {
    for (const t of this.timeouts) clearTimeout(t);
    for (const t of this.intervals) clearInterval(t);
    this.timeouts.clear();
    this.intervals.clear();
  }
}

// ---------- media ----------
class DemoMedia implements CallMedia {
  private listeners = new Set<(rms: number) => void>();
  private raf = 0;
  private openTimer: ReturnType<typeof setTimeout> | null = null;
  private gen = new LevelGen(true);

  openPreview(): Promise<{ ok: true }> {
    this.closePreview();
    return new Promise((resolve) => {
      this.openTimer = setTimeout(() => {
        this.openTimer = null;
        const tick = (now: number) => {
          const v = this.gen.next(now);
          for (const l of this.listeners) l(v);
          this.raf = requestAnimationFrame(tick);
        };
        this.raf = requestAnimationFrame(tick);
        resolve({ ok: true });
      }, 300);
    });
  }

  onPreviewLevel(cb: (rms: number) => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  beginJoin(): { ok: true; ctx: null } {
    return { ok: true, ctx: null };
  }

  takeStream(): Promise<{ ok: true; stream: null }> {
    this.closePreview();
    return Promise.resolve({ ok: true, stream: null });
  }

  closePreview(): void {
    if (this.openTimer) clearTimeout(this.openTimer);
    this.openTimer = null;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  release(): Promise<void> {
    return Promise.resolve();
  }
}

export function demoDeps(scene: DemoScene): CallDeps {
  let finishCalls = 0;
  // Resolves, except in ended-error where the first call (made by the driver, as client.ts
  // does in finalize) rejects; the Try again that follows then succeeds.
  const finish = async (): Promise<void> => {
    finishCalls += 1;
    await new Promise((r) => setTimeout(r, 250));
    if (scene === "ended-error" && finishCalls === 1) throw new Error("The local server didn't respond.");
  };
  return {
    createDriver: (cb) => new DemoDriver(scene, cb, finish),
    media: new DemoMedia(),
    finish,
    guardUnload: false,
  };
}
