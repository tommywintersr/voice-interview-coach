// Plain-text transcript for "Download transcript (.txt)" on the Notes page. Pure: no React, no DOM.
// Built from SessionDetail.transcript, which the server has already masked (private pay and logistics turns), so the
// file holds exactly what the Recording/Transcript tab shows. Timestamps are offsets from the first turn.
import type { Turn } from "../../../../server/types.ts";

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
};

/** "Title\nDate\n\n[0:07] You: …" with one blank line between turns. Turns without a time get no stamp. */
export function transcriptText(turns: Turn[], o: { title: string; date?: string | null; interviewer?: string }): string {
  const who = (t: Turn) => (t.role === "user" ? "You" : o.interviewer?.trim() || "Interviewer");
  const t0 = turns.map((t) => Date.parse(t.started_at)).find((n) => Number.isFinite(n));
  const lines = turns.map((t) => {
    const at = Date.parse(t.started_at);
    const stamp = t0 !== undefined && Number.isFinite(at) ? `[${clock(at - t0)}] ` : "";
    return `${stamp}${who(t)}: ${t.text.replace(/\s+/g, " ").trim()}`;
  });
  return [o.title, ...(o.date ? [o.date] : []), "", lines.join("\n\n"), ""].join("\n");
}

/** Saves text as a file through a temporary object URL. */
export function saveText(text: string, filename: string, type = "text/plain;charset=utf-8"): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
