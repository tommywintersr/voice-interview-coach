// Um/uh and pace from existing transcript turns (improvements B1). Pure: no I/O.
import type { SpeechStats, Turn } from "./types.ts";

const ACK_RE = /\b(?:uh|um|mm+)[-\s]?(?:huh|hmm+|hm)\b/gi;
const FILLER_RE = /\b(?:u+m+|u+h+|e+r+m+)\b/gi;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Um/uh and pace as plain text (lower bound, no target). null when there is nothing to say. When the transcriber drops
 *  fillers (`fillers_unreliable`, uploaded recordings, real-interview-lessons.md G17) the um/uh part is left out;
 *  without the flag the text is exactly as before. */
export function speechText(sp: SpeechStats | null | undefined): string | null {
  if (!sp) return null;
  const parts: string[] = [];
  if (!sp.fillers_unreliable) {
    const total = Object.values(sp.fillers).reduce((n, v) => n + v, 0);
    parts.push(total > 0
      ? `um/uh: at least ${total}${sp.fillers_per_min !== null ? ` (about ${Number(sp.fillers_per_min.toFixed(1))} a minute)` : ""}`
      : "um/uh: none transcribed");
  }
  if (sp.wpm_median !== null) parts.push(`pace: about ${Math.round(sp.wpm_median)} words a minute`);
  return parts.length ? parts.join("; ") : null;
}

export function speechStats(turns: Turn[]): SpeechStats {
  const fillers: Record<string, number> = { um: 0, uh: 0, erm: 0 };
  let speakingMs = 0;
  const wpms: number[] = [];
  for (const t of turns) {
    if (t.role !== "user") continue;
    const text = t.text.replace(ACK_RE, " ");
    for (const m of text.match(FILLER_RE) ?? []) {
      const w = m.toLowerCase();
      const key = w.startsWith("e") ? "erm" : w.endsWith("h") ? "uh" : "um";
      fillers[key]++;
    }
    if (t.duration_ms && t.duration_ms > 0) {
      speakingMs += t.duration_ms;
      const words = t.text.trim().split(/\s+/).filter(Boolean).length;
      if (words >= 20) {
        const wpm = words / (t.duration_ms / 60000);
        if (wpm >= 40 && wpm <= 400) wpms.push(wpm);
      }
    }
  }
  const total = fillers.um + fillers.uh + fillers.erm;
  const sec = speakingMs / 1000;
  return {
    fillers,
    fillers_per_min: sec >= 60 ? Math.round((total / (sec / 60)) * 10) / 10 : null,
    wpm_median: wpms.length >= 3 ? Math.round(median(wpms)) : null,
    user_speaking_sec: Math.round(sec * 10) / 10,
  };
}
