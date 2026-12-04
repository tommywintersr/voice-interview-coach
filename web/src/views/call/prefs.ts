// localStorage access for call preferences. Every access is wrapped: privacy mode may throw.
import type { TextTiming } from "./captions.ts";

export type PrefKey = "call.transcriptOpen" | "call.shortcutsEnabled" | "call.textTiming";

export function getPref(key: PrefKey): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function setPref(key: PrefKey, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: keep the in-memory value only */
  }
}

/** Interviewer text timing: "synced" (default) or "after" each answer. Anything else reads as the default. */
export function parseTextTiming(v: string | null): TextTiming {
  return v === "after" ? "after" : "synced";
}

export function getTextTiming(): TextTiming {
  return parseTextTiming(getPref("call.textTiming"));
}

export function getBoolPref(key: PrefKey, fallback: boolean): boolean {
  const v = getPref(key);
  return v === "1" ? true : v === "0" ? false : fallback;
}
