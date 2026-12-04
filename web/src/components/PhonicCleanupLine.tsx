// Status line for the automatic "delete from Phonic" (pay-rehearsal.md §2.7, Gate 10, 24). Renders all five states of
// Session.phonic_cleanup. Mounted beside the existing Delete-from-Phonic control on the notes page and in the debrief view.
// `onChanged` is called after an action so the page can reload the session.
import { AlertTriangle, CheckCircle2, Hourglass, Loader2 } from "lucide-react";
import { useState } from "react";
import type { PhonicCleanup } from "../../../server/types.ts";
import { api } from "../api.ts";
import { errMsg } from "../util.ts";
import Callout from "./Callout.tsx";
import { cleanupText, NO_REPLAY_TEXT } from "./phonicCleanupText.ts";
import "./phonic-cleanup.css";

export default function PhonicCleanupLine({ id, cleanup, onChanged }: {
  id: string; cleanup: PhonicCleanup | null | undefined; onChanged?: () => void;
}) {
  const [busy, setBusy] = useState<"" | "save" | "delete">("");
  const [confirm, setConfirm] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!cleanup) return null;

  const run = async (kind: "save" | "delete", fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(kind); setErr(null);
    try { await fn(); onChanged?.(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(""); setConfirm(false); }
  };
  const text = cleanupText(cleanup);
  const noReplay = cleanup.state === "deleted" && !cleanup.audio_kept;

  if (cleanup.state === "held" || cleanup.state === "failed") {
    const held = cleanup.state === "held";
    const audioHeld = held && cleanup.reason !== "no_transcript";
    return (
      <Callout tone="warning" icon={AlertTriangle} role="status" className="pcl pcl--needs">
        <p className="pcl-text">{text}</p>
        {held && cleanup.message && <p className="pcl-sub">{cleanup.message}</p>}
        <div className="pcl-actions">
          {audioHeld && (
            <>
              <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => run("save", () => api.fetchAudio(id))}>
                {busy === "save" ? "Saving…" : "Try saving again"}
              </button>
              {!confirm ? (
                <button type="button" className="btn btn-quiet btn-sm" disabled={!!busy} onClick={() => setConfirm(true)}>
                  Delete from Phonic anyway
                </button>
              ) : (
                <span className="pcl-confirm" role="group" aria-label="Confirm delete">
                  <span className="pcl-confirm-text">This removes the call and its recording from Phonic. You will not get a replay.</span>
                  <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => run("delete", () => api.deletePhonicData(id, { withoutAudio: true }))}>
                    {busy === "delete" ? "Deleting…" : "Delete anyway"}
                  </button>
                  <button type="button" className="btn btn-quiet btn-sm" disabled={!!busy} onClick={() => setConfirm(false)}>Cancel</button>
                </span>
              )}
            </>
          )}
          {cleanup.state === "failed" && (
            <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => run("delete", () => api.deletePhonicData(id))}>
              {busy === "delete" ? "Deleting…" : "Delete from Phonic"}
            </button>
          )}
        </div>
        {err && <p className="pcl-err" role="alert">{err}</p>}
      </Callout>
    );
  }

  const Icon = cleanup.state === "deleted" ? CheckCircle2 : cleanup.state === "deleting" ? Loader2 : Hourglass;
  return (
    <div className={`pcl pcl--${cleanup.state}${cleanup.state === "deleted" && !cleanup.verified ? " pcl--pending" : ""}`} role="status">
      <Icon className={`pcl-icon${cleanup.state === "deleting" ? " pcl-spin" : ""}`} size={16} aria-hidden="true" />
      <span className="pcl-body">
        <span className="pcl-text">{text}</span>
        {noReplay && <span className="pcl-sub">{NO_REPLAY_TEXT}</span>}
      </span>
    </div>
  );
}
