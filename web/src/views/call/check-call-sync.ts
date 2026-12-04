// Offline checks for the caption clock, the Path A source and the thinking state (call-sync.md §6.1
// as amended by G5, G6, G9 and the Step 0 decisions). Run: pnpm exec tsx web/src/views/call/check-call-sync.ts
// Not imported by the app. Injected clocks only: no DOM, no audio.
import assert from "node:assert/strict";
import type { Turn } from "../../../../server/types.ts";
import type { InterviewPhase } from "../../phonic/client.ts";
import { pcm16FromBase64 } from "../../phonic/audio.ts";
import { CallbackSource, GEN_IDLE_S, HISTORY_AGE_MS } from "./callbackSource.ts";
import {
  CPS_MAX, CPS_MIN, CaptionClock, DEFAULT_CPS, EMPTY_REVEAL, PACE_CPS, SR,
  applyReveal, firstWords, pickAudible, samplesFromB64, wordSnap,
} from "./captions.ts";
import type { Reveal, RevealEntry, SyncEvent } from "./captions.ts";
import {
  ASSISTANT_TEXT_HOLD_MS, LISTEN_AFTER_MS, MIN_SPEECH_MS, THINKING_CAP_MS, THINK_AFTER_MS, ThinkingMachine,
} from "./thinking.ts";

let n = 0;
const check = (name: string, fn: () => void) => { fn(); n++; console.log(`ok  ${name}`); };
const near = (a: number, b: number, eps: number, msg?: string) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ""} ${a} vs ${b}`);

// ---------- helpers ----------
const T0 = Date.parse("2026-11-26T10:00:00.000Z");
const iso = (sec: number) => new Date(T0 + sec * 1000).toISOString();
const row = (idx: number, role: Turn["role"], text: string, sec: number): Turn =>
  ({ idx, role, text, started_at: iso(sec), duration_ms: null, source: "client" });
const textOf = (m: Reveal, k: string) => m.get(k)?.text ?? null;

/** Clock fed directly with SyncEvents (Path B style when samples are given). */
function direct() {
  const c = new CaptionClock();
  return { c, e: (ev: SyncEvent) => c.ingest(ev) };
}

/** Path A: the real CallbackSource over a clock, with an injected render clock (s) = wall clock. */
class PathA {
  clock = new CaptionClock();
  source: CallbackSource;
  st = { phase: "live" as InterviewPhase, assistantSpeaking: false, userSpeaking: false };
  rows: Turn[] = [];
  constructor(opts: { assumeStream?: boolean } = {}) {
    this.source = new CallbackSource((e) => this.clock.ingest(e), opts);
  }
  state(t: number, patch: Partial<PathA["st"]>) {
    this.st = { ...this.st, ...patch };
    this.source.onState({ ...this.st }, t);
  }
  /** Sets the last assistant row (key at `keySec`) to `text` at render time t. */
  say(t: number, keySec: number, text: string) {
    const k = iso(keySec);
    const i = this.rows.findIndex((r) => r.started_at === k);
    if (i >= 0) this.rows[i] = { ...this.rows[i], text };
    else this.rows.push(row(this.rows.length, "assistant", text, keySec));
    return this.source.onTranscript(this.rows.slice(), t, T0 + keySec * 1000 + 100);
  }
  user(t: number, keySec: number, text: string) {
    this.rows.push(row(this.rows.length, "user", text, keySec));
    return this.source.onTranscript(this.rows.slice(), t, T0 + t * 1000);
  }
  at(A: number) { this.source.tick(A); return this.clock.reveal(A); }
}

// ---------- 1. samplesFromB64 ----------
check("samplesFromB64 = pcm16FromBase64().byteLength/2 (0/1/2 padding, 882-sample frame, random)", () => {
  const b64 = (bytes: number) => Buffer.from(new Uint8Array(bytes).map((_, i) => (i * 37) & 255)).toString("base64");
  for (const bytes of [0, 1, 2, 3, 4, 5, 6, 1764]) {
    const s = b64(bytes);
    assert.equal(samplesFromB64(s), pcm16FromBase64(s).byteLength / 2, `bytes ${bytes}`);
  }
  assert.equal(samplesFromB64(b64(1764)), 882);
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < 300; i++) {
    const s = b64(Math.floor(rnd() * 5000));
    assert.equal(samplesFromB64(s), pcm16FromBase64(s).byteLength / 2);
  }
});

check("wordSnap / firstWords: whole words only", () => {
  const t = "Hello there, how are you";
  assert.equal(wordSnap(t, -1), "");
  assert.equal(wordSnap(t, 0), "Hello");
  assert.equal(wordSnap(t, 5), "Hello");
  assert.equal(wordSnap(t, 6), "Hello there,");
  assert.equal(wordSnap(t, 99), t);
  assert.equal(firstWords("A quick  brown fox", 3), "A quick  brown");
  assert.equal(firstWords("A quick", 0), "");
  assert.equal(firstWords("A quick", 9), "A quick");
});

check("pickAudible clamps (G5)", () => {
  const base = { currentTime: 10, outputLatency: 0.03, baseLatency: 0.01, prev: 0, closed: false };
  near(pickAudible({ ...base, outputTs: 9.98 }), 9.98, 1e-9);
  near(pickAudible({ ...base, outputTs: 0 }), 9.96, 1e-9);           // 0 -> fallback
  near(pickAudible({ ...base, outputTs: 10.5 }), 9.96, 1e-9);        // above currentTime -> fallback
  near(pickAudible({ ...base, outputTs: 8.5 }), 9.96, 1e-9);         // > 1 s below -> fallback
  assert.equal(pickAudible({ ...base, outputTs: 9.98, prev: 9.99 }), 9.99); // never below the previous value
  assert.equal(pickAudible({ ...base, outputTs: 9.98, prev: 7, closed: true }), 7); // frozen when closed
  assert.ok(pickAudible({ ...base, outputLatency: -5, outputTs: undefined }) <= 10); // never above currentTime
});

// ---------- 2. word-level, real time (Path A) ----------
check("word-level pieces in real time: each word appears when its audio starts, not before", () => {
  const s = new PathA();
  s.state(0, {});
  const words = ["Thanks", " for", " joining", " today.", " Let's", " start."];
  let text = "";
  const at: number[] = [];
  words.forEach((w, i) => {
    const t = 1 + i * 0.32;
    at.push(t);
    text += w;
    if (i === 0) s.state(t - 0.05, { assistantSpeaking: true });
    s.say(t, 1, text);
  });
  const k = iso(1);
  for (let i = 0; i < words.length; i++) {
    const before = textOf(s.at(at[i] - 0.004), k) ?? "";
    assert.ok(!before.includes(words[i].trim()) || words.slice(0, i).some((w) => w.trim() === words[i].trim()), `word ${i} early: "${before}"`);
    const after = textOf(s.at(at[i] + 0.003), k) ?? "";
    assert.equal(after, text.slice(0, words.slice(0, i + 1).join("").length).trim(), `word ${i} at its start`);
  }
});

// ---------- 3. sentence-level text (proportional) ----------
check("sentence-level text: proportional, monotonic, fully shown exactly when its audio ends", () => {
  const { c, e } = direct();
  const k = iso(1);
  const sentence = "This is a sentence that arrives all at once with its first chunk.";
  e({ t: "turn", turnAt: k });
  e({ t: "text", turnAt: k, delta: sentence, at: 1, samples: 882 });
  for (let i = 0; i < 199; i++) e({ t: "audio", turnAt: k, at: 1 + i * 0.001, samples: 882 }); // 4 s of audio burst in
  e({ t: "gen_done", turnAt: k });
  const end = 1 + (200 * 882) / SR;
  let prevLen = 0;
  for (let A = 0.9; A < end - 0.01; A += 0.05) {
    const m = c.reveal(A);
    const shown = textOf(m, k) ?? "";
    assert.ok(shown.length >= prevLen, "monotonic");
    assert.ok(sentence.startsWith(shown), "prefix");
    assert.equal(m.get(k)!.done, false);
    if (A > 1.2) {
      const expectChars = ((A - 1) / (end - 1)) * sentence.length;
      assert.ok(shown.length <= expectChars + 12, `not ahead at ${A.toFixed(2)}: ${shown.length} vs ${expectChars.toFixed(0)}`);
    }
    prevLen = shown.length;
  }
  const fin = c.reveal(end + 0.001);
  assert.equal(textOf(fin, k), sentence);
  assert.equal(fin.get(k)!.done, true);
});

// ---------- 4. burst arrival ----------
check("burst arrival: reveal follows audible time, not arrival", () => {
  const { c, e } = direct();
  const k = iso(1);
  e({ t: "turn", turnAt: k });
  // 10 s of word chunks (0.5 s each) delivered within 1 s.
  const ws = Array.from({ length: 20 }, (_, i) => (i ? ` w${i}` : "w0"));
  ws.forEach((w, i) => e({ t: "text", turnAt: k, delta: w, at: 1 + i * 0.05, samples: Math.round(0.5 * SR) }));
  const m = c.reveal(1.99); // arrival is over; audible is about 1 s into 10 s
  assert.equal(textOf(m, k), "w0 w1");
  assert.equal(textOf(c.reveal(6.01), k), ws.slice(0, 11).join(""));
});

check("Path A burst: pieces without audio length are held to PACE_CPS", () => {
  const s = new PathA();
  s.state(0, { assistantSpeaking: true });
  const k = iso(1);
  s.say(1.0, 1, "One");
  s.say(1.01, 1, "One two");
  s.say(1.02, 1, "One two three");
  assert.equal(textOf(s.at(1.02), k), "One");
  assert.equal(textOf(s.at(1 + 3 / PACE_CPS + 0.001), k), "One two");
});

// ---------- 5. hold, then release (the frozen client's backlog) ----------
check("hold then release: held text reveals nothing; after release it plays behind the held stream", () => {
  const s = new PathA();
  s.state(0, { assistantSpeaking: true });
  const k = iso(9);
  s.say(9.5, 9, "So");
  s.state(10, { userSpeaking: true });  // flush(true); the reply keeps streaming, queued
  s.say(11, 9, "So mm");                // arrives held
  s.say(11.3, 9, "So mm hmm.");
  assert.equal(textOf(s.at(11.5), k), "So");
  assert.equal(textOf(s.at(11.9), k), "So");
  s.state(12, { userSpeaking: false }); // release: 1 s of stream was queued ahead of "mm"
  assert.equal(textOf(s.at(12.9), k), "So");
  assert.equal(textOf(s.at(13.002), k), "So mm");
  assert.equal(textOf(s.at(13.302), k), "So mm hmm.");
});

check("a new interviewer row while held = assistant_started_speaking released the hold", () => {
  const s = new PathA();
  s.state(0, { assistantSpeaking: true });
  s.state(10, { userSpeaking: true });
  const k = iso(11);
  s.say(11, 11, "Right");
  assert.equal(textOf(s.at(10.99), k), "");
  assert.equal(textOf(s.at(12.001), k), "Right"); // behind the 1 s of stream held since 10
});

check("hold backlog (frozen client): a reply after the release is shown when heard, not on arrival", () => {
  const s = new PathA();
  s.state(0, { assistantSpeaking: true }); // padding keeps the player busy
  s.state(5, { userSpeaking: true });
  s.state(9, { userSpeaking: false });     // 4 s of held padding ahead of anything new
  const k = iso(9.2);
  s.say(9.2, 9.2, "Great");
  s.say(9.5, 9.2, "Great answer.");
  assert.equal(textOf(s.at(12.0), k), "");
  assert.equal(textOf(s.at(13.19), k), "");
  assert.equal(textOf(s.at(13.201), k), "Great");
  assert.equal(textOf(s.at(13.501), k), "Great answer.");
});

check("after the hold fix: an empty queue at the release (drained evidence) drops the modelled backlog", () => {
  const s = new PathA();
  s.state(0, { assistantSpeaking: true });
  s.state(5, { userSpeaking: true });
  s.state(5.01, { assistantSpeaking: false });             // fixed client: nothing queued during the hold
  s.state(9, { userSpeaking: false });                     // onState: not speaking, not held -> drained
  const k = iso(9.2);
  s.state(9.19, { assistantSpeaking: true });
  s.say(9.2, 9.2, "Great");
  assert.equal(textOf(s.at(9.199), k), "");
  assert.equal(textOf(s.at(9.201), k), "Great");
});

// ---------- 6. flush + interrupted (G5, G9) ----------
check("barge-in: flush cuts at render time; display = heard words of Phonic's text, a whole-word prefix", () => {
  const s = new PathA();
  s.state(0, { assistantSpeaking: true });
  const k = iso(1);
  const full = "So tell me about the hardest migration you ran";
  const ws = full.split(" ");
  for (let i = 0; i < 4; i++) s.say(1 + i * 0.3, 1, ws.slice(0, i + 1).join(" ")); // "about" at 1.9
  assert.equal(textOf(s.at(1.85), k), "So tell me");
  s.state(2.0, { userSpeaking: true });           // flush at render 2.0 (audible still ~1.96)
  s.say(2.2, 1, "So tell me about the");          // held while he speaks
  s.say(2.5, 1, "So tell me about the hardest");
  const fin = "So tell me about the";             // interrupted_response text (Phonic's, real time)
  s.say(2.6, 1, fin);
  const pre = s.at(1.96);
  assert.equal(textOf(pre, k), "So tell me about");
  assert.equal(pre.get(k)!.done, false, "resolved only when audible reaches the cut");
  const m = s.at(2.0);
  assert.equal(textOf(m, k), "So tell me about");
  assert.equal(m.get(k)!.done, true);
  assert.equal(m.get(k)!.interrupted, true);
  s.state(3, { userSpeaking: false });
  const later = s.at(10);
  assert.equal(textOf(later, k), "So tell me about");
  assert.equal(firstWords(fin, 4), textOf(later, k), "a whole-word prefix of final");
});

check("final shorter than the heard words: never longer than Phonic's text", () => {
  const s = new PathA();
  s.state(0, { assistantSpeaking: true });
  const k = iso(1);
  ["One", "One two", "One two three", "One two three four"].forEach((t, i) => s.say(1 + i * 0.3, 1, t));
  s.at(2.5);
  s.state(2.6, { userSpeaking: true });
  s.say(2.6, 1, "One two");
  assert.equal(textOf(s.at(3), k), "One two");
});

check("flush with nothing heard hides the row (applyReveal drops it)", () => {
  const s = new PathA();
  s.state(0, { assistantSpeaking: true });
  s.state(5, { userSpeaking: true });
  s.state(9, { userSpeaking: false });   // 4 s backlog
  const k = iso(9.1);
  s.say(9.1, 9.1, "Okay so");
  s.say(9.4, 9.1, "Okay so next");
  s.state(10, { userSpeaking: true });   // barge-in before any of it was heard
  s.say(10.05, 9.1, "Okay");
  const m = s.at(11);
  assert.equal(textOf(m, k), "");
  assert.equal(m.get(k)!.done, true);
  const turns = [row(0, "assistant", "Welcome.", 0), row(1, "user", "Hi.", 3), row(2, "assistant", "Okay", 9.1)];
  const r = applyReveal(turns, m, "synced");
  assert.equal(r.turns.length, 2);
  assert.equal(r.hiddenIdx, 2);
});

// ---------- 7. cough: flush then continue ----------
check("flush then continue (cough): skipped words appear with the next span; done at the end", () => {
  const s = new PathA();
  s.state(0, { assistantSpeaking: true });
  const k = iso(1);
  s.say(1.0, 1, "Alpha");
  s.say(1.3, 1, "Alpha beta");
  s.state(1.5, { userSpeaking: true }); // cough: held
  s.say(1.6, 1, "Alpha beta gamma");    // arrives held, dropped by nothing: queued
  s.state(1.7, { userSpeaking: false }); // input_cancelled -> release
  assert.equal(textOf(s.at(1.69), k), "Alpha beta");
  // gamma was queued 0.1 s into the hold: plays at 1.7 + 0.1
  assert.equal(textOf(s.at(1.79), k), "Alpha beta");
  assert.equal(textOf(s.at(1.801), k), "Alpha beta gamma");
  // A second flush drops a queued piece; the next piece shows the skipped word at once.
  s.state(2.0, { userSpeaking: true });
  s.say(2.1, 1, "Alpha beta gamma delta"); // held, then dropped by the next flush
  s.state(2.2, { userSpeaking: false });
  s.state(2.25, { userSpeaking: true });   // flush drops "delta" (scheduled at 2.3)
  s.state(2.3, { userSpeaking: false });
  s.say(2.4, 1, "Alpha beta gamma delta epsilon");
  // epsilon plays behind the 0.05 s of stream queued during the second hold: 2.4 + 0.05
  assert.equal(textOf(s.at(2.449), k), "Alpha beta gamma");
  assert.equal(textOf(s.at(2.451), k), "Alpha beta gamma delta epsilon");
  s.state(2.45, { assistantSpeaking: true });
  const m = s.at(2.4 + GEN_IDLE_S + 1);
  assert.equal(m.get(k)!.done, true);
  assert.equal(textOf(m, k), "Alpha beta gamma delta epsilon");
});

// ---------- 8. drained ----------
check("drained (assistantSpeaking false, not held) completes every active turn", () => {
  const s = new PathA();
  s.state(0, { assistantSpeaking: true });
  s.state(1, { userSpeaking: true });
  s.state(3, { userSpeaking: false }); // 2 s backlog modelled
  const k = iso(3.1);
  s.say(3.1, 3.1, "Right");
  assert.equal(textOf(s.at(3.2), k), "");
  s.state(3.3, { assistantSpeaking: false }); // evidence: the queue is empty
  const m = s.at(3.3);
  assert.equal(textOf(m, k), "Right");
  assert.equal(m.get(k)!.done, true);
  assert.equal(s.clock.active(), false);
});

// ---------- G5: suspended / throttled clock ----------
check("a clock that stops for 5 s mid-turn reveals nothing during the stop", () => {
  const s = new PathA();
  s.state(0, { assistantSpeaking: true });
  const k = iso(1);
  s.say(1.0, 1, "First");
  s.say(1.3, 1, "First second");
  const before = s.at(1.35);
  assert.equal(textOf(before, k), "First second");
  // Context suspended: currentTime frozen at 1.6 for 5 s of wall time (100 frames at 50 ms);
  // the socket keeps delivering text, read at the frozen render time.
  for (let i = 0; i < 100; i++) {
    if (i === 10) s.say(1.6, 1, "First second third");
    if (i === 30) s.say(1.6, 1, "First second third fourth");
    const m = s.at(1.6 - 0.005);
    assert.equal(textOf(m, k), "First second");
  }
  assert.equal(s.clock.reveal(1.6 - 0.005), s.clock.reveal(1.6 - 0.005), "same Map while nothing changes");
  assert.equal(textOf(s.at(1.601), k), "First second third");
  assert.equal(textOf(s.at(1.6 + " third".length / PACE_CPS + 0.001), k), "First second third fourth");
});

// ---------- 11. cps ----------
check("cps EMA learns from closed spans only, clamped", () => {
  const { c, e } = direct();
  const k = iso(1);
  assert.equal(c.cps, DEFAULT_CPS);
  e({ t: "text", turnAt: k, delta: "abc", at: 1 });              // open span: nothing learned
  assert.equal(c.cps, DEFAULT_CPS);
  e({ t: "text", turnAt: k, delta: " k", at: 1.1 });             // closed, 0.1 s < 0.3 s: not learned
  assert.equal(c.cps, DEFAULT_CPS);
  e({ t: "text", turnAt: k, delta: " lmnopqrstuvwxyz", at: 2.1 }); // " k" span: 2 chars / 1.0 s -> clamp to 8
  near(c.cps, DEFAULT_CPS + 0.3 * (CPS_MIN - DEFAULT_CPS), 1e-9);
  const { c: c2, e: e2 } = direct();
  e2({ t: "text", turnAt: k, delta: "x".repeat(100), at: 1, samples: SR }); // 100 chars over 1 s -> clamp 30
  e2({ t: "text", turnAt: k, delta: " y", at: 1.5, samples: 100 });
  near(c2.cps, DEFAULT_CPS + 0.3 * (CPS_MAX - DEFAULT_CPS), 1e-9);
});

// ---------- 9. applyReveal (G6) ----------
const E = (text: string, done = false, interrupted = false): RevealEntry => ({ text, done, interrupted });

check("applyReveal: same array when nothing is held back; rows without clock data pass through", () => {
  const turns = [row(0, "assistant", "Hello there.", 0), row(1, "user", "Hi.", 2)];
  assert.equal(applyReveal(turns, EMPTY_REVEAL, "synced").turns, turns);
  const m: Reveal = new Map([[iso(0), E("Hello there.", true)]]);
  const r = applyReveal(turns, m, "synced");
  assert.equal(r.turns, turns);
  assert.equal(r.hiddenIdx, null);
  const other: Reveal = new Map([[iso(-5), E("x")]]); // a key before every assistant row
  assert.equal(applyReveal(turns, other, "synced").turns, turns);
});

check("applyReveal: merged rows, next ASSISTANT row bounds the range, partial reveal", () => {
  // User row pushed at input_text carries an earlier started_at than the assistant row before it.
  const turns = [
    row(0, "assistant", "Welcome. First question?", 0),
    row(1, "user", "My answer.", 4),
    row(2, "assistant", "Thanks. Next one?", 10),
  ];
  turns[1] = { ...turns[1], started_at: iso(-1) };
  const m: Reveal = new Map([
    [iso(0), E("Welcome.", true)],
    [iso(3), E("First question?", true)],
    [iso(10), E("Thanks.", false)],
  ]);
  const r = applyReveal(turns, m, "synced");
  assert.equal(r.turns[0], turns[0], "merged parts equal the row: same object");
  assert.equal(r.turns[2].text, "Thanks.");
  assert.equal(turns[2].text, "Thanks. Next one?", "input untouched");
});

check("applyReveal: mode after, hiddenIdx, only trailing or interrupted rows dropped", () => {
  const turns = [row(0, "assistant", "Welcome.", 0), row(1, "user", "Hi.", 2), row(2, "assistant", "Tell me more.", 5)];
  const m: Reveal = new Map([[iso(0), E("Welcome.", true)], [iso(5), E("Tell me", false)]]);
  const syn = applyReveal(turns, m, "synced");
  assert.equal(syn.turns[2].text, "Tell me");
  const aft = applyReveal(turns, m, "after");
  assert.equal(aft.turns.length, 2);
  assert.equal(aft.hiddenIdx, 2);
  // A non-trailing row that is not done yet in "after" mode fails open (never hidden mid-transcript).
  const turns2 = [...turns, row(3, "user", "Sure.", 9)];
  const aft2 = applyReveal(turns2, m, "after");
  assert.equal(aft2.turns.length, 4);
  assert.equal(aft2.turns[2].text, "Tell me more.");
  // An interrupted row with nothing heard is dropped even mid-transcript.
  const m3: Reveal = new Map([[iso(5), E("", true, true)]]);
  const r3 = applyReveal(turns2, m3, "synced");
  assert.deepEqual(r3.turns.map((t) => t.idx), [0, 1, 3]);
  assert.equal(r3.hiddenIdx, null);
});

check("applyReveal invariant: all parts done, none interrupted -> output deep-equals input (same array)", () => {
  const s = new PathA();
  s.state(0, { assistantSpeaking: true });
  s.say(0.5, 0, "Welcome");
  s.say(0.8, 0, "Welcome to the call.");
  s.user(5, 3, "Thanks, happy to be here.");
  s.say(6, 6, "Let's");
  s.say(6.3, 6, "Let's begin.");
  s.state(7, { assistantSpeaking: false }); // drained
  const m = s.at(7);
  const turns = s.rows.slice();
  const r = applyReveal(turns, m, "synced");
  assert.deepEqual(r.turns, turns);
  assert.equal(r.turns, turns);
  assert.equal(applyReveal(turns, m, "after").turns, turns);
});

check("fail open at the end: phase ended returns the input; the source resets the clock", () => {
  const s = new PathA();
  s.state(0, { assistantSpeaking: true });
  const k = iso(1);
  s.say(1, 1, "Half");
  s.say(1.3, 1, "Half of this was never heard");
  const turns = s.rows.slice();
  const m = s.at(1.1);
  assert.equal(applyReveal(turns, m, "synced").turns[0].text, "Half");
  assert.equal(applyReveal(turns, m, "synced", true).turns, turns);
  s.state(2, { phase: "ended", assistantSpeaking: false });
  const after = s.at(2);
  assert.equal(after.size, 0);
  assert.equal(textOf(after, k), null);
  assert.equal(applyReveal(turns, after, "synced").turns, turns);
});

check("Path A parts: growth after an idle gap or an interruption starts a sub-part that joins like normalizeTurns", () => {
  const s = new PathA();
  s.state(0, { assistantSpeaking: true });
  s.say(1, 1, "Welcome.");
  s.at(1 + GEN_IDLE_S + 0.1); // gen_done after the idle gap
  s.say(3, 1, "Welcome. First question?");
  const m = s.at(3.01);
  assert.equal(textOf(m, iso(1)), "Welcome.");
  assert.equal(textOf(m, `${iso(1)}#1`), "First");
  s.state(4, { userSpeaking: true });
  s.say(4.01, 1, "Welcome. First question");
  s.state(4.5, { userSpeaking: false });
  s.say(5, 1, "Welcome. First question Sorry, go on.");
  s.state(5.5, { assistantSpeaking: false });
  const fin = s.at(9);
  const r = applyReveal(s.rows.slice(), fin, "synced");
  assert.equal(r.turns[0].text, "Welcome. First question Sorry, go on.");
});

check("history rows (demo preload, older than HISTORY_AGE_MS) are not tracked", () => {
  let got = 0;
  const s2 = new CallbackSource(() => { got++; });
  s2.onState({ phase: "live", assistantSpeaking: false, userSpeaking: false }, 0);
  got = 0;
  const turns = [row(0, "assistant", "An old question.", 0), row(1, "user", "An old answer.", 10)];
  const r = s2.onTranscript(turns, 1, T0 + HISTORY_AGE_MS + 60_000);
  assert.equal(r.text, false);
  assert.equal(got, 1, "only the synthetic stream event, no turn or text");
});

// ---------- 10. thinking (mic-driven) ----------
const VOICE = 0.05;
const QUIET = 0.002;
function speak(m: ThinkingMachine, from: number, ms: number, rms = VOICE): number {
  let t = from;
  for (; t < from + ms; t += 20) m.level(rms, t);
  return t;
}
function liveMachine() {
  const m = new ThinkingMachine();
  m.phase("live");
  return m;
}

check("thinking: nothing before the candidate has spoken; listening at 400 ms quiet, thinking at 1.5 s", () => {
  const m = liveMachine();
  speak(m, 0, 3000, QUIET);
  assert.equal(m.state(3000), null);
  const end = speak(m, 3000, 2000); // 2 s of speech; last voiced frame at end - 20
  const last = end - 20;
  speak(m, end, 3000, QUIET);
  assert.equal(m.state(last + LISTEN_AFTER_MS - 1), null);
  assert.equal(m.state(last + LISTEN_AFTER_MS), "listening");
  assert.equal(m.state(last + THINK_AFTER_MS - 1), "listening");
  assert.equal(m.state(last + THINK_AFTER_MS), "thinking");
});

check("thinking: user_finished (commit) switches listening to thinking early", () => {
  const m = liveMachine();
  m.userSpeaking(true, 100);
  const end = speak(m, 100, 1500);
  const last = end - 20;
  assert.equal(m.state(last + 600), "listening");
  m.userSpeaking(false, last + 700);
  assert.equal(m.state(last + 700), "thinking");
});

check("thinking: cleared when the candidate speaks again; a cough alone never starts it", () => {
  const m = liveMachine();
  let t = speak(m, 0, 1000);
  t = speak(m, t, 600, QUIET);
  assert.equal(m.state(t), "listening");
  t = speak(m, t, 60);
  assert.equal(m.state(t), null);
  const c = liveMachine();
  const ce = speak(c, 0, MIN_SPEECH_MS - 60);
  assert.equal(c.state(ce + 2000), null);
});

check("thinking: cleared on the reply's first text (new turn), not on the raw assistantSpeaking flag", () => {
  const m = liveMachine();
  const end = speak(m, 0, 1500);
  // Phonic's text-free padding keeps assistantSpeaking true the whole time: the machine never sees it,
  // and the indicator shows.
  assert.equal(m.state(end + 2000), "thinking");
  m.assistantText(true, end + 2100);
  assert.equal(m.state(end + 2100), null);
  // Stays clear after the reply's text (no new answer yet), even after the text hold expires.
  assert.equal(m.state(end + 2100 + ASSISTANT_TEXT_HOLD_MS + 5000), null);
});

check("thinking: never visible while the interviewer's current turn has text in flight or is audible", () => {
  const m = liveMachine();
  m.assistantText(true, 0);
  // The candidate talks over the interviewer, then goes quiet while the interviewer is still talking.
  let t = speak(m, 100, 800);
  m.assistantText(false, t + 300);
  assert.equal(m.state(t + 600), null, "assistant text within the hold");
  assert.equal(m.state(t + 300 + ASSISTANT_TEXT_HOLD_MS), "thinking");
  m.assistantAudible(true);
  assert.equal(m.state(t + 300 + ASSISTANT_TEXT_HOLD_MS), null, "captioned audio audible");
  m.assistantAudible(false);
  t = t + 300 + ASSISTANT_TEXT_HOLD_MS;
  assert.equal(m.state(t), "thinking");
});

check("thinking: phase not live clears it; 8 s cap", () => {
  const m = liveMachine();
  const end = speak(m, 0, 1000);
  const last = end - 20;
  assert.equal(m.state(last + 500), "listening");
  m.phase("reconnecting");
  assert.equal(m.state(last + 500), null);
  m.phase("live");
  assert.equal(m.state(last + 500), null, "a new answer is needed after a phase change");
  const m2 = liveMachine();
  const e2 = speak(m2, 0, 1000) - 20;
  assert.equal(m2.state(e2 + LISTEN_AFTER_MS + THINKING_CAP_MS - 1), "thinking");
  assert.equal(m2.state(e2 + LISTEN_AFTER_MS + THINKING_CAP_MS), null);
  const m3 = liveMachine();
  speak(m3, 0, 1000);
  m3.phase("ending");
  assert.equal(m3.state(3000), null);
});

check("thinking end to end: source text clears it via the same path useCaptions uses", () => {
  const s = new PathA();
  const m = liveMachine();
  s.state(0, { assistantSpeaking: true });
  const end = speak(m, 0, 1500);
  m.userSpeaking(true, 0);
  m.userSpeaking(false, end + 1800);
  assert.equal(m.state(end + 1900), "thinking");
  const r = s.say((end + 2000) / 1000, (end + 2000) / 1000, "Interesting");
  assert.equal(r.newTurn, true);
  m.assistantText(r.newTurn, end + 2000);
  assert.equal(m.state(end + 2000), null);
  const r2 = s.say((end + 2300) / 1000, (end + 2000) / 1000, "Interesting point");
  assert.equal(r2.newTurn, false);
});

console.log(`\n${n} checks passed`);
