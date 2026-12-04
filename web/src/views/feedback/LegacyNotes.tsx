// Older sessions without a valid feedback.json: render feedback.md (marked is loaded lazily, only here).
import { useEffect, useState } from "react";
import { Info } from "lucide-react";

export default function LegacyNotes({ markdown }: { markdown: string }) {
  const [html, setHtml] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    import("marked")
      .then(({ marked }) => { if (live) setHtml(marked.parse(markdown, { async: false }) as string); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [markdown]);
  return (
    <div className="fb-legacy-wrap">
      <p className="fb-legacy-note">
        <Info size={16} aria-hidden="true" />
        <span>These notes use the older format. Re-run notes for the new view.</span>
      </p>
      {failed ? (
        <pre className="fb-legacy fb-legacy--raw">{markdown}</pre>
      ) : html === null ? (
        <p className="fb-muted">Loading notes…</p>
      ) : (
        // feedback.md is written by the server with HTML characters escaped (feedback.ts md()).
        <div className="fb-legacy prose" dangerouslySetInnerHTML={{ __html: html }} />
      )}
    </div>
  );
}
