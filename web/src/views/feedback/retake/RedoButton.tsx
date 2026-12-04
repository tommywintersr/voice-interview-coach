import { useState } from "react";
import { RotateCcw } from "lucide-react";
import type { DrillSource } from "../../../../../server/types.ts";
import { api } from "../../../api.ts";
import { errMsg, go } from "../../../util.ts";
import { REAL_RETAKE_NOTICE } from "../real.ts";
import "../../drill/drill.css";

/** Starts a re-take drill for one answer. `variant`: "quiet" (default; transcript cards, the answer Sheet) or "primary"
 *  (the Summary tab's NextStepCard, the page's one filled button). */
export default function RedoButton({ parentId, source, label = "Redo this answer", variant = "quiet", real = false }: {
  parentId: string;
  source: DrillSource;
  label?: string;
  variant?: "quiet" | "primary";
  real?: boolean;   // the parent is a real interview: show what a re-take sends to Phonic as visible text (R7)
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const click = async () => {
    setBusy(true); setErr(null);
    try {
      const { id } = await api.createDrill(parentId, source);
      go(`/s/${id}`);
    } catch (e) {
      setErr(errMsg(e));
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" className={`btn ${variant === "primary" ? "btn-primary" : "btn-quiet"} rt-redo`} disabled={busy} onClick={() => void click()}>
        <RotateCcw size={14} aria-hidden="true" /> {label}
      </button>
      {real && <span className="rt-muted rt-small">{REAL_RETAKE_NOTICE}</span>}
      {err && <p className="rt-err rt-redo-err" role="alert">{err}</p>}
    </>
  );
}
