// Step 5: review & plan (ui-shell-wizard.md §4.7, Gate 17). Full summaries with Edit buttons (the full-detail
// layer under the rail's one-line summaries), the "Where your information goes" block derived only from the
// toggles, and the career-history check.
import { ShieldCheck } from "lucide-react";
import Callout from "../../../components/Callout.tsx";
import {
  contextSummary, formatSummary, interviewerSummary, privacyLines, retentionLine, sourceParts,
} from "../summaries.ts";
import type { ContextExtras } from "../summaries.ts";
import type { SetupForm } from "../useSetupForm.ts";

export default function ReviewStep({ f, extras, onEdit }: {
  f: SetupForm; extras: ContextExtras; onEdit: (step: 0 | 1 | 2 | 3) => void;
}) {
  const v = f.values;
  const p = privacyLines(v);
  const rows: Array<{ step: 0 | 1 | 2 | 3; term: string; lines: string[] }> = [
    { step: 0, term: "Source", lines: sourceParts(v, f.followed, true) },
    { step: 1, term: "Format", lines: [formatSummary(v)] },
    { step: 2, term: "Interviewer", lines: [interviewerSummary(v)] },
    { step: 3, term: "Context", lines: [contextSummary(v, extras)] },
  ];

  return (
    <>
      <dl className="wz-review">
        {rows.map((r) => (
          <div className="wz-review-row" key={r.term}>
            <dt>{r.term}</dt>
            <dd>
              <span className="wz-review-lines">
                {r.lines.length
                  ? r.lines.map((l, i) => <span key={i} className="wz-review-line">{l}</span>)
                  : <span className="wz-review-line wz-review-empty">Nothing chosen yet</span>}
              </span>
              <button type="button" className="btn btn-quiet btn-sm wz-review-edit" aria-label={`Edit ${r.term.toLowerCase()}`} onClick={() => onEdit(r.step)}>
                Edit
              </button>
            </dd>
          </div>
        ))}
      </dl>

      {/* Consent text: visible, not a tip (R7); a titled block, not a callout (R5 keeps callouts for errors). */}
      <section className="wz-privacy" aria-labelledby="wz-privacy-title">
        <h3 id="wz-privacy-title" className="wz-privacy-title"><ShieldCheck size={16} aria-hidden="true" />Where your information goes</h3>
        <p className="wz-privacy-h">Sent to Phonic for the call</p>
        <ul className="wz-privacy-list">{p.phonic.map((l) => <li key={l}>{l}</li>)}</ul>
        {p.planner.length > 0 && (
          <>
            <p className="wz-privacy-h">Read by the planner (Claude) on this computer</p>
            <ul className="wz-privacy-list">{p.planner.map((l) => <li key={l}>{l}</li>)}</ul>
          </>
        )}
        {p.local.length > 0 && (
          <>
            <p className="wz-privacy-h">Local only</p>
            <ul className="wz-privacy-list">{p.local.map((l) => <li key={l}>{l}</li>)}</ul>
          </>
        )}
        <p className="wz-privacy-h">Read by Claude after the call (on this computer)</p>
        <ul className="wz-privacy-list">{p.after.map((l) => <li key={l}>{l}</li>)}</ul>
        <p className="wz-privacy-retention">{retentionLine(v)}</p>
      </section>

      <div className="wz-group wz-after">
        <h3 className="eyebrow wz-group-h">After the call</h3>
        <label className="check wz-check">
          <input type="checkbox" checked={f.autoDelete} onChange={(e) => f.setAutoDelete(e.target.checked)} />
          {" "}Delete this call from Phonic once the transcript and recording are saved here
        </label>
        <label className="check wz-check">
          <input
            type="checkbox" checked={f.careerOk && f.check} disabled={!f.careerOk}
            onChange={(e) => f.setCheck(e.target.checked)}
            aria-describedby={f.config && !f.careerOk ? "wz-career-cap" : undefined}
          /> Check my answers against my career history (local only)
        </label>
        {f.config && !f.careerOk && <p id="wz-career-cap" className="wz-caption wz-caption--check">No career history file found, so this check is unavailable.</p>}
      </div>

      {f.err && (
        <div id="wz-submit-err" tabIndex={-1} className="wz-submit-err">
          <Callout tone="danger" role="alert">{f.err}</Callout>
        </div>
      )}
    </>
  );
}
