// Pure-function checks for the call UI (call-ui.md §10). Run: pnpm exec tsx web/src/views/call/check-call-ui.ts
// Not imported by the app, so it never reaches the bundle.
import assert from "node:assert/strict";
import type { InterviewPhase, InterviewState } from "../../phonic/client.ts";
import {
  announcementFor, avatarHue, chipFor, initials, interviewerActive, pairHues, timerStatus, turnOffsetLabel,
} from "./derive.ts";
import { LocalVad, VAD_HANGOVER_MS, rmsToLevel } from "./levels.ts";
import { parseTextTiming } from "./prefs.ts";
import { shouldIgnoreKey } from "./useHotkeys.ts";
import type { KeyGuardContext, KeyLike } from "./useHotkeys.ts";

let n = 0;
const check = (name: string, fn: () => void) => { fn(); n++; console.log(`ok  ${name}`); };

check("initials", () => {
  assert.equal(initials("Alex Chen"), "AC");
  assert.equal(initials("alex"), "A");
  assert.equal(initials("Mary-Jane O'Neil"), "MO");
  assert.equal(initials(""), "?");
  assert.equal(initials("   "), "?");
});

check("avatarHue deterministic, pair >= 40° apart, never 0–20", () => {
  assert.equal(avatarHue("Alex Chen"), avatarHue("Alex Chen"));
  const names = ["Alex Chen", "Robin", "You", "Priya Raman", "Sam", "Jordan Lee", "Interviewer", "Mary-Jane O'Neil"];
  for (const a of names) {
    const h = avatarHue(a);
    assert.ok(h > 20 && h < 360, `${a}: ${h}`);
    for (const b of names) {
      if (a === b) continue;
      const [x, y] = pairHues(a, b);
      const d = Math.abs(x - y) % 360;
      assert.ok(Math.min(d, 360 - d) >= 40, `${a}/${b}: ${x} vs ${y}`);
    }
  }
});

check("timerStatus boundaries", () => {
  const L = 20 * 60;
  assert.equal(timerStatus(L - 121, 20).status, "normal");
  assert.equal(timerStatus(L - 120, 20).status, "warn");
  assert.equal(timerStatus(L - 1, 20).status, "warn");
  assert.equal(timerStatus(L, 20).status, "over");
  assert.equal(timerStatus(L + 999, 20).progress, 1);
  assert.equal(timerStatus(0, 20).label, "00:00 / 20:00");
  assert.equal(timerStatus(462, 20).label, "07:42 / 20:00");
  assert.equal(timerStatus(0, 20).tooltip, "Planned 20:00 · hard stop 25:00");
  assert.equal(timerStatus(0, 20).hardStopSec, L + 300);
  assert.equal(timerStatus(3600 + 61, 60).label, "1:01:01 / 1:00:00");
});

check("chipFor every phase", () => {
  const exp: Record<InterviewPhase, [string, string]> = {
    idle: ["Connecting", "neutral"], connecting: ["Connecting", "neutral"], live: ["Live", "success"],
    reconnecting: ["Reconnecting", "warning"], ending: ["Wrapping up", "accent"], ended: ["Ended", "neutral"],
  };
  for (const [ph, [label, tone]] of Object.entries(exp)) {
    const c = chipFor(ph as InterviewPhase, false);
    assert.equal(c.label, label);
    assert.equal(c.tone, tone);
    assert.ok(c.icon);
  }
  assert.equal(chipFor(null, true).label, "Connecting");
});

check("interviewerActive", () => {
  const s = (a: boolean, u: boolean, phase: InterviewPhase = "live") => ({ assistantSpeaking: a, userSpeaking: u, phase });
  assert.equal(interviewerActive(s(true, true)), false);
  assert.equal(interviewerActive(s(true, false)), true);
  assert.equal(interviewerActive(s(true, false, "ending")), true);
  assert.equal(interviewerActive(s(true, false, "reconnecting")), false);
  assert.equal(interviewerActive(null), false);
});

check("LocalVad onset after 2 frames, hangover 350 ms", () => {
  const v = new LocalVad();
  assert.equal(v.update(0.5, 0), false);
  assert.equal(v.update(0.5, 20), true);
  assert.equal(v.update(0.0, 40), true);
  assert.equal(v.update(0.0, 20 + VAD_HANGOVER_MS - 1), true);
  assert.equal(v.update(0.0, 20 + VAD_HANGOVER_MS), false);
  assert.equal(v.update(0.5, 1000), false);
  assert.equal(v.update(0.1, 1020), false); // broken run resets the onset count
  assert.equal(v.update(0.5, 1040), false);
});

check("rmsToLevel", () => {
  assert.equal(rmsToLevel(0), 0);
  assert.ok(rmsToLevel(0.003) < 0.02);
  assert.ok(rmsToLevel(0.3) > 0.85);
  assert.equal(rmsToLevel(10), 1);
  let prev = -1;
  for (let r = 0.001; r < 1; r *= 1.3) { const l = rmsToLevel(r); assert.ok(l >= prev); prev = l; }
});

check("shouldIgnoreKey", () => {
  const live: KeyGuardContext = { dialogOpen: false, shortcutsEnabled: true, screen: "call", phase: "live" };
  const body = { tagName: "BODY", closest: () => null };
  const button = { tagName: "BUTTON", closest: () => null };
  const k = (extra: Partial<KeyLike> = {}, target: unknown = body): KeyLike => ({ key: "m", target, ...extra });
  assert.equal(shouldIgnoreKey(k(), live), false);
  assert.equal(shouldIgnoreKey(k({}, button), live), false);
  for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) assert.equal(shouldIgnoreKey(k({}, { tagName: tag }), live), true);
  assert.equal(shouldIgnoreKey(k({}, { tagName: "DIV", isContentEditable: true }), live), true);
  assert.equal(shouldIgnoreKey(k({}, { tagName: "SPAN", closest: (s: string) => (s.includes("textbox") ? {} : null) }), live), true);
  assert.equal(shouldIgnoreKey(k({ composedPath: () => [{ tagName: "INPUT" }] }), live), true);
  for (const f of ["ctrlKey", "metaKey", "altKey", "repeat", "isComposing", "defaultPrevented"] as const) {
    assert.equal(shouldIgnoreKey(k({ [f]: true }), live), true, f);
  }
  assert.equal(shouldIgnoreKey(k(), { ...live, dialogOpen: true }), true);
  assert.equal(shouldIgnoreKey(k(), { ...live, shortcutsEnabled: false }), true);
  assert.equal(shouldIgnoreKey(k(), { ...live, screen: "greenroom" }), true);
  assert.equal(shouldIgnoreKey(k(), { ...live, screen: "ended" }), true);
  assert.equal(shouldIgnoreKey(k(), { ...live, phase: "connecting" }), true);
  assert.equal(shouldIgnoreKey(k(), { ...live, phase: "reconnecting" }), false);
  assert.equal(shouldIgnoreKey(k(), { ...live, phase: "ending" }), false);
});

check("G10: with a radio (the ? popover's text-timing group) focused, M/T/E are ignored (INPUT is an editable target); Esc is not", () => {
  const live: KeyGuardContext = { dialogOpen: false, shortcutsEnabled: true, screen: "call", phase: "live" };
  const radio = { tagName: "INPUT", type: "radio", closest: () => null };
  for (const key of ["m", "t", "e", "?"]) {
    assert.equal(shouldIgnoreKey({ key, target: radio }, live), true, key);
  }
  // The hotkey hook handles Escape before shouldIgnoreKey, so the popover still closes from a radio.
  assert.equal(parseTextTiming(null), "synced");
  assert.equal(parseTextTiming("after"), "after");
  assert.equal(parseTextTiming("instant"), "synced");
});

check("turnOffsetLabel clamps negatives", () => {
  const start = Date.parse("2026-11-26T10:00:00.000Z");
  assert.equal(turnOffsetLabel("2026-11-26T09:59:50.000Z", start), "00:00");
  assert.equal(turnOffsetLabel("2026-11-26T10:01:05.000Z", start), "01:05");
  assert.equal(turnOffsetLabel("2026-11-26T10:01:05.000Z", null), "00:00");
});

check("announcementFor (failed join is never announced as ended)", () => {
  const base: InterviewState = { phase: "idle", assistantSpeaking: false, userSpeaking: false, muted: false, readyAtMs: null, lengthMin: null };
  const at = (p: Partial<InterviewState>): InterviewState => ({ ...base, ...p });
  assert.equal(announcementFor(null, at({ phase: "connecting" })), "Connecting to the interviewer");
  assert.equal(announcementFor(at({ phase: "connecting" }), at({ phase: "live", readyAtMs: 1 })), "Connected");
  assert.equal(announcementFor(at({ phase: "live" }), at({ phase: "reconnecting" })), "Connection lost, reconnecting");
  assert.equal(announcementFor(at({ phase: "reconnecting" }), at({ phase: "live" })), "Reconnected");
  assert.equal(announcementFor(at({ phase: "live" }), at({ phase: "ending" })), "The interviewer is wrapping up");
  assert.equal(announcementFor(at({ phase: "connecting" }), at({ phase: "ended" })), null);
  assert.equal(announcementFor(at({ phase: "live", readyAtMs: 1 }), at({ phase: "ended", readyAtMs: 1 })), "Interview ended");
  assert.equal(announcementFor(at({ phase: "live" }), at({ phase: "live", muted: true })), "Microphone muted");
  assert.equal(announcementFor(at({ phase: "live", muted: true }), at({ phase: "live" })), "Microphone on");
});

console.log(`\n${n} checks passed`);
