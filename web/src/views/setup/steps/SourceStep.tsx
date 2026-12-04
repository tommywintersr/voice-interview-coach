// Step 1: what you're practising for (ui-shell-wizard.md §4.3). The three job sources are APG tabs with
// automatic activation (line style, neutral underline: R10, R4); all panels stay mounted, and every filled value
// is still sent ("They combine").
import { useRef } from "react";
import { TriangleAlert } from "lucide-react";
import type { JdListItem } from "../../../../../server/types.ts";
import FollowSuggestion from "../FollowSuggestion.tsx";
import JdPicker from "../JdPicker.tsx";
import type { SetupForm, SourceTab } from "../useSetupForm.ts";

const TABS: Array<{ id: SourceTab; label: string }> = [
  { id: "listing", label: "Saved listing" },
  { id: "paste", label: "Paste JD" },
  { id: "company", label: "Company & role" },
];

export const SOURCE_ERROR = "Give a job listing, pasted JD, company + role, or a topic.";

export default function SourceStep({ f, showErr, errId }: { f: SetupForm; showErr: boolean; errId: string }) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const filled: Record<SourceTab, boolean> = {
    listing: !!f.jd,
    paste: !!f.jdText.trim(),
    company: !!(f.company.trim() || f.role.trim()),
  };
  const invalid = showErr && !f.canSubmit
    ? { "aria-invalid": true as const, "aria-describedby": errId }
    : undefined;

  const onTabKey = (e: React.KeyboardEvent, i: number) => {
    let n: number;
    switch (e.key) {
      case "ArrowRight": n = (i + 1) % TABS.length; break;
      case "ArrowLeft": n = (i + TABS.length - 1) % TABS.length; break;
      case "Home": n = 0; break;
      case "End": n = TABS.length - 1; break;
      default: return;
    }
    e.preventDefault();
    f.setTab(TABS[n].id);
    tabRefs.current[n]?.focus();
  };

  const pasteStub = (j: JdListItem) => {
    f.setTab("paste");
    if (!f.company.trim()) f.setCompany(j.company);
    if (!f.role.trim()) f.setRole(j.role);
    requestAnimationFrame(() => document.getElementById("wz-jdtext")?.focus());
  };

  // Advisory only (Gate 13): a lone company plus a topic still submits.
  const otherSource = !!(f.jd || f.jdText.trim() || f.topic.trim() || f.followId);
  const crAdvice = otherSource ? null
    : f.company.trim() && !f.role.trim() ? "Add the role too"
    : !f.company.trim() && f.role.trim() ? "Add the company too"
    : null;

  return (
    <>
      {/* "Use any of these. They combine…" is the step heading's InfoTip (Wizard STEP_INFO, R7). */}
      {showErr && !f.canSubmit && (
        <p id={errId} className="wz-step-error" role="alert">
          <TriangleAlert size={16} aria-hidden="true" />{SOURCE_ERROR}
        </p>
      )}

      <div className="wz-tabs" role="tablist" aria-label="Job source">
        {TABS.map((t, i) => (
          <button
            key={t.id} ref={(el) => { tabRefs.current[i] = el; }} type="button" role="tab"
            id={`wz-tab-${t.id}`} aria-selected={f.tab === t.id} aria-controls={`wz-panel-${t.id}`}
            tabIndex={f.tab === t.id ? 0 : -1} className="wz-tab"
            onClick={() => f.setTab(t.id)} onKeyDown={(e) => onTabKey(e, i)}
          >
            {t.label}
            {filled[t.id] && <><span className="wz-tab-dot" aria-hidden="true" /><span className="sr-only"> (filled)</span></>}
          </button>
        ))}
      </div>

      <div role="tabpanel" id="wz-panel-listing" aria-labelledby="wz-tab-listing" className="wz-tabpanel" hidden={f.tab !== "listing"}>
        <JdPicker f={f} invalid={invalid} onPasteStub={pasteStub} />
      </div>

      <div role="tabpanel" id="wz-panel-paste" aria-labelledby="wz-tab-paste" className="wz-tabpanel" hidden={f.tab !== "paste"}>
        <textarea
          id="wz-jdtext" data-wz-first="" rows={8} aria-label="Pasted job description" value={f.jdText} maxLength={30000}
          onChange={(e) => f.setJdText(e.target.value)} placeholder="Paste the full text here" {...invalid}
        />
        <p className="wz-count wz-count--below">{f.jdText.length.toLocaleString("en-US")} characters</p>
      </div>

      <div role="tabpanel" id="wz-panel-company" aria-labelledby="wz-tab-company" className="wz-tabpanel" hidden={f.tab !== "company"}>
        <div className="wz-pair">
          <label className="wz-field wz-field--tight">
            <span className="wz-label">Company</span>
            <input
              data-wz-first="" aria-label="Company" placeholder="Company" value={f.company} maxLength={120}
              onChange={(e) => f.setCompany(e.target.value)}
              aria-invalid={invalid ? true : undefined}
              aria-describedby={[invalid?.["aria-describedby"], crAdvice ? "wz-cr-advice" : null].filter(Boolean).join(" ") || undefined}
            />
          </label>
          <label className="wz-field wz-field--tight">
            <span className="wz-label">Role</span>
            <input
              aria-label="Role" placeholder="Role" value={f.role} maxLength={160}
              onChange={(e) => f.setRole(e.target.value)}
              aria-invalid={invalid ? true : undefined}
              aria-describedby={[invalid?.["aria-describedby"], crAdvice ? "wz-cr-advice" : null].filter(Boolean).join(" ") || undefined}
            />
          </label>
        </div>
        {crAdvice && <p id="wz-cr-advice" className="wz-advice">{crAdvice}</p>}
      </div>

      <label className="wz-field">
        <span className="wz-label">Topic or focus (optional with a job, enough on its own)</span>
        <input
          id="wz-topic" aria-label="Topic" placeholder="e.g. prioritization trade-offs, or API platform strategy"
          value={f.topic} maxLength={500} onChange={(e) => f.setTopic(e.target.value)} {...invalid}
        />
      </label>

      <FollowSuggestion f={f} />
    </>
  );
}
