// Step 4: context for the interviewer (ui-shell-wizard.md §4.1, §4.4, Gate 12). Three groups: earlier rounds
// (only with candidates), about you, notes & prep. Captions, labels and conditions are today's, verbatim.
import { AI_SCREEN_NO_FOLLOW, NOTES_MAX } from "../choices.ts";
import FollowSuggestion from "../FollowSuggestion.tsx";
import { followOptionLabel, monDay, prepOptionLabel, resumeOptionLabel } from "../summaries.ts";
import type { SetupForm } from "../useSetupForm.ts";

export default function ContextStep({ f }: { f: SetupForm }) {
  const linkedin = f.profile?.linkedin ?? null;
  const len = f.notes.length;
  // Spoken only when crossing 540 and 600, never per keystroke (the text does not change in between).
  const notesLevel = len >= NOTES_MAX ? "Limit reached" : len >= NOTES_MAX - 60 ? "60 characters left" : "";

  return (
    <>
      {/* "Optional. The planner (Claude) reads these…" is the step heading's InfoTip (Wizard STEP_INFO, R7); the
          consent captions under each field stay visible. */}
      {f.candidates.length > 0 && (
        <div className="wz-group">
          <h3 className="eyebrow wz-group-h">Earlier rounds</h3>
          <label className="wz-field">
            <span className="wz-label">Follow-up to an earlier round</span>
            <select data-wz-first="" value={f.followId} disabled={f.followBlocked} aria-describedby={f.followBlocked ? "wz-follow-cap" : undefined} onChange={(e) => f.chooseFollow(e.target.value)}>
              <option value="">None</option>
              {f.candidates.map((c) => <option key={c.id} value={c.id}>{followOptionLabel(c)}</option>)}
            </select>
          </label>
          {f.followBlocked && <p id="wz-follow-cap" className="wz-caption">{AI_SCREEN_NO_FOLLOW}</p>}
          <FollowSuggestion f={f} />
          {f.followed && (
            <>
              <label className="check wz-check">
                <input type="checkbox" checked={f.shareHandoff} onChange={(e) => f.setShareHandoff(e.target.checked)} aria-describedby="wz-handoff-cap" /> Let the interviewer see a short handoff note from that round (sent to Phonic)
              </label>
              <p id="wz-handoff-cap" className="wz-caption wz-caption--check">The planner (Claude) reads that round's transcript on this computer and writes a note of at most 600 characters. Pay, start date, work authorisation and other applications are left out. On a phone call the note is on the line too.</p>
            </>
          )}
        </div>
      )}

      <div className="wz-group">
        <h3 className="eyebrow wz-group-h">About you</h3>
        <label className="wz-field">
          <span className="wz-label">Resume you sent (optional)</span>
          <select
            data-wz-first="" value={f.resumeId} aria-describedby="wz-resume-cap"
            onChange={(e) => { f.setResumeId(e.target.value); f.setResumeTouched(true); }}
          >
            <option value="">None</option>
            {f.resumes.map((r) => (
              <option key={r.id} value={r.id} disabled={!r.available}>{resumeOptionLabel(r)}</option>
            ))}
          </select>
        </label>
        <p id="wz-resume-cap" className="wz-caption">Read on this computer by the planner. Questions may name employers, titles, projects and numbers from it (sent to Phonic), even with the background summary off. Contact details are never read.</p>

        {linkedin && (
          <div className="wz-sub">
            <label className="check wz-check">
              <input
                type="checkbox" checked={f.useLinkedin && linkedin.available} disabled={!linkedin.available}
                onChange={(e) => f.setUseLinkedin(e.target.checked)} aria-describedby="wz-linkedin-cap"
              />
              Also use my LinkedIn profile{linkedin.date ? ` (exported ${monDay(linkedin.date)})` : ""}
            </label>
            {!linkedin.available && <p id="wz-linkedin-cap" className="wz-caption wz-caption--check">Unavailable: {linkedin.reason ?? "cannot be read"}.</p>}
            {linkedin.available && <p id="wz-linkedin-cap" className="wz-caption wz-caption--check">Only fills gaps the resume leaves. Stays on this computer except for questions that name a role or project from it.</p>}
          </div>
        )}

        <label className="check wz-check">
          <input type="checkbox" checked={f.share} onChange={(e) => f.setShare(e.target.checked)} /> Let the interviewer see a short summary of my background (sent to Phonic)
        </label>
      </div>

      <div className="wz-group">
        <h3 className="eyebrow wz-group-h">Notes &amp; prep</h3>
        <div className="wz-field">
          <div className="wz-label-row">
            <label htmlFor="wz-notes" className="wz-label">Notes for the interviewer (optional)</label>
            <span className="wz-count" aria-hidden="true">{len}/{NOTES_MAX}</span>
          </div>
          <textarea
            id="wz-notes" data-wz-first="" rows={3} maxLength={NOTES_MAX} value={f.notes} aria-describedby="wz-notes-cap"
            onChange={(e) => f.setNotes(e.target.value)}
            placeholder="e.g. The hiring manager is ex-Hooli; the team flagged my AI agent work"
          />
          <span className="sr-only" aria-live="polite">{notesLevel}</span>
          <p id="wz-notes-cap" className="wz-caption">The planner turns this into a short note the interviewer sees (at most 300 characters, sent to Phonic). Pay details are removed.</p>
        </div>
        <label className="wz-field">
          <span className="wz-label">Prep doc (optional)</span>
          <select value={f.prepId} onChange={(e) => f.setPrepId(e.target.value)}>
            <option value="">None</option>
            {f.orderedDocs.map((d) => <option key={d.id} value={d.id}>{prepOptionLabel(d)}</option>)}
          </select>
        </label>
        <label className="check wz-check">
          <input type="checkbox" checked={f.useHistory} onChange={(e) => f.setUseHistory(e.target.checked)} aria-describedby="wz-history-cap" /> Use my past notes to choose questions
        </label>
        <p id="wz-history-cap" className="wz-caption wz-caption--check">Sends up to three problems from earlier notes to the planner (Claude). The interviewer is not told.</p>
      </div>
    </>
  );
}
