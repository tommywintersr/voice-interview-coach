// After the call: "Saving…" while the client finishes, then the reason and/or the finish error.
import { memo, useEffect, useRef } from "react";
import { LoaderCircle, TriangleAlert } from "lucide-react";
import type { EndResult } from "../../phonic/client.ts";

interface Props {
  ended: EndResult | null;
  retrying: boolean;
  onRetry: () => void;
  onContinue: () => void;
}

export const EndedOverlay = memo(function EndedOverlay({ ended, retrying, onRetry, onContinue }: Props) {
  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const reason = ended?.reason ?? null;
  const finishError = ended?.finishError ?? null;
  const kind = finishError ? "finish" : reason ? "reason" : "saving";
  useEffect(() => { if (kind !== "saving") primaryRef.current?.focus(); }, [kind]);

  return (
    <div className="call-ended">
      <div className="call-ended-card">
        {kind === "saving" ? (
          <div className="call-ended-saving" role="status">
            <LoaderCircle className="call-spin" size={28} aria-hidden="true" />
            <p className="call-ended-title">Saving your interview…</p>
            <p className="call-ended-sub">Your notes will start in a moment.</p>
          </div>
        ) : (
          <>
            {reason && (
              <div className="call-ended-reason" role="alert">
                <p className="call-ended-title"><TriangleAlert size={20} aria-hidden="true" /> {reason.title}</p>
                <p>{reason.message}</p>
                {reason.details.length > 0 && (
                  <ul className="call-banner-details">{reason.details.map((d, i) => <li key={i}><code>{d}</code></li>)}</ul>
                )}
              </div>
            )}
            {finishError ? (
              <div className="call-ended-finish" role={reason ? undefined : "alert"}>
                <p>The interview ended, but notes couldn't start: {finishError}</p>
                <button ref={primaryRef} type="button" className="call-btn call-btn--primary" onClick={onRetry} disabled={retrying}>
                  {retrying ? "Trying…" : "Try again"}
                </button>
              </div>
            ) : (
              <div className="call-ended-finish">
                <p>Your transcript so far has been saved.</p>
                <button ref={primaryRef} type="button" className="call-btn call-btn--primary" onClick={onContinue}>Continue to notes</button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
});
