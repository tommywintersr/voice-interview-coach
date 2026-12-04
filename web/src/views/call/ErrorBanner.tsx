// Non-fatal Phonic errors during the call: shown under the top bar, replaced by the next one.
import { memo } from "react";
import { TriangleAlert, X } from "lucide-react";
import type { InterviewError } from "../../phonic/client.ts";

export const ErrorBanner = memo(function ErrorBanner({ error, onDismiss }: { error: InterviewError; onDismiss: () => void }) {
  return (
    <div className="call-banner" role="alert">
      <TriangleAlert className="call-banner-icon" size={18} aria-hidden="true" />
      <div className="call-banner-body">
        <strong>{error.title}</strong> <span>{error.message}</span>
        {error.details.length > 0 && (
          <ul className="call-banner-details">
            {error.details.map((d, i) => <li key={i}><code>{d}</code></li>)}
          </ul>
        )}
      </div>
      <button type="button" className="call-icon-btn" aria-label="Dismiss error" onClick={onDismiss}>
        <X size={18} aria-hidden="true" />
      </button>
    </div>
  );
});
