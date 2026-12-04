// Call recording on the notes page (docs/plans/audio.md §4, review-player.md §6.1, Gate 12): the player's status line and
// the Details rail's recording fact. Playback itself lives in player/playback.tsx; these read usePlayback() only.
import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { fmtClock } from "./derive.ts";
import { usePlayback } from "./player/playback.tsx";
import "./audio.css";

/** Every status text and handler of the old bar, word for word. Renders nothing when a recording plays and is linked. */
export function AudioStatusLine() {
  const a = usePlayback();
  const st = a.audio?.state;
  let body: ReactNode = null;
  if (a.saved && a.audio) {
    if (a.playError) {
      body = (
        <p className="fb-audio-line fb-small" role="alert">
          <span>Couldn't play the recording file.</span>
          <button type="button" className="btn fb-btn-sm" disabled={a.busy} onClick={() => void a.fetchRecording()}>Try again</button>
        </p>
      );
    } else if (!a.linked) {
      body = <p className="fb-audio-line"><span className="fb-muted fb-small">Timestamps aren't linked to this recording.</span></p>;
    }
  } else if (st === "pending") {
    body = <p className="fb-audio-line fb-small fb-muted" role="status"><Loader2 size={14} className="fb-spin" aria-hidden="true" /> Saving the recording…</p>;
  } else if (st === "failed") {
    body = (
      <p className="fb-audio-line fb-small">
        <span>{a.audio?.message ?? "The recording couldn't be saved."}</span>
        <button type="button" className="btn fb-btn-sm" disabled={a.busy} onClick={() => void a.fetchRecording()}>Try again</button>
      </p>
    );
  } else if (a.offer === "get") {
    body = (
      <p className="fb-audio-line fb-small">
        <span className="fb-muted">Recording not saved.</span>
        <button type="button" className="btn fb-btn-sm" disabled={a.busy} onClick={() => void a.fetchRecording()}>Fetch recording</button>
      </p>
    );
  } else if (a.offer === "no-recording") {
    body = <p className="fb-audio-line fb-small fb-muted">No recording for this call.</p>;
  }
  if (!body && !a.error) return null;
  return (
    <div className="fb-audio" role="group" aria-label="Call recording">
      {body}
      {a.error && <p className="error fb-small" role="alert">{a.error}</p>}
    </div>
  );
}

// ---------- Details rail: recording status (ui-overhaul.md §7.3; "Delete recording" is in the header's menu) ----------

/** The rail's "Recording" value: what is saved here, and whether Phonic still has the call. */
export function RecordingFact({ phonicDeleted, real = false }: { phonicDeleted: boolean; real?: boolean }) {
  const a = usePlayback();
  const st = a.audio?.state;
  let main: ReactNode;
  let note: ReactNode = null;
  if (a.saved && a.audio) {
    const bits = ["Saved on this computer"];
    if (a.audio.bytes) bits.push(`${(a.audio.bytes / 1048576).toFixed(1)} MB`);
    if (a.audio.duration_ms) bits.push(fmtClock(a.audio.duration_ms / 1000));
    main = bits.join(" · ");
    note = real
      ? "The recording is saved on this computer only. Nothing from the upload goes to Phonic."
      : "The recording is saved on this computer only. Phonic keeps its own copy until you delete it there.";
  } else if (st === "pending") {
    main = "Saving the recording…";
  } else if (st === "failed") {
    main = a.audio?.message ?? "The recording couldn't be saved.";
  } else if (a.offer === "get") {
    main = "Not saved on this computer";
  } else if (a.offer === "no-recording") {
    main = "No recording for this call";
  } else {
    main = "None";
  }
  return (
    <span className="fb-rec-fact">
      <span>{main}</span>
      {note && <span className="fb-muted">{note}</span>}
      {phonicDeleted && !real && <span>Deleted from Phonic</span>}
    </span>
  );
}
