// "Debrief a real interview": a right Sheet opened from the Sessions header (G19) with the G16 privacy lines and a required consent box.
// "Start the debrief" is the Sheet's one filled primary (R4).
import { useEffect, useId, useState } from "react";
import type { FormEvent } from "react";
import { ClipboardCheck } from "lucide-react";
import type { AppConfigPublic, JdListItem, RealRound, VoiceId } from "../../../../server/types.ts";
import { api } from "../../api.ts";
import { errMsg, go } from "../../util.ts";
import Callout from "../../components/Callout.tsx";
import Sheet from "../../components/Sheet.tsx";
import { VOICES } from "../setup/choices.ts";
import { buildCreate, formProblems, REAL_ROUNDS, ROLE_MAX, COMPANY_MAX, TITLE_MAX, todayIso } from "./form.ts";
import "./debrief.css";

const PANEL_ID = "db-start-panel";

/** The header button; the form itself is DebriefStart, rendered by the page below the header. */
export function DebriefButton(props: { open: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="btn db-open" aria-expanded={props.open} aria-controls={PANEL_ID} onClick={props.onToggle}>
      <ClipboardCheck size={16} aria-hidden="true" /> Debrief a real interview
    </button>
  );
}

export default function DebriefStart({ open, onClose }: { open: boolean; onClose: () => void }) {
  const uid = useId();
  const [jds, setJds] = useState<JdListItem[] | null>(null);
  const [config, setConfig] = useState<AppConfigPublic | null>(null);
  const [jdId, setJdId] = useState("");
  const [company, setCompany] = useState("");
  const [role, setRole] = useState("");
  const [round, setRound] = useState<RealRound>("hiring_manager");
  const [date, setDate] = useState(() => todayIso());
  const [title, setTitle] = useState("");
  const [voice, setVoice] = useState<VoiceId>("nolan");
  const [careerCheck, setCareerCheck] = useState(false);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open || jds) return;
    let live = true;
    api.listJds().then((l) => { if (live) setJds(l); }).catch(() => { if (live) setJds([]); });
    api.config().then((c) => { if (live) setConfig(c); }).catch(() => {});
    return () => { live = false; };
  }, [open, jds]);

  const state = { jdId, company, role, round, date, title, voice, careerCheck: careerCheck && !!config?.career_history_available, consent };
  const problems = formProblems(state);
  const close = onClose;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = buildCreate(state);
    if (!body || busy) return;
    setBusy(true); setErr(null);
    try {
      const { id } = await api.createDebrief(body);
      go(`/s/${id}`);
    } catch (x) {
      setErr(errMsg(x)); setBusy(false);
    }
  };

  return (
    <Sheet
      id={PANEL_ID}
      open={open}
      onClose={close}
      title="Debrief a real interview"
      footer={(
        <>
          <button type="submit" form={`${uid}-form`} className="btn btn-primary" disabled={problems.length > 0 || busy} aria-describedby={problems.length ? `${uid}-p` : undefined}>
            {busy ? "Creating..." : "Start the debrief"}
          </button>
          <button type="button" className="btn" onClick={close}>Cancel</button>
          {problems.length > 0 && <span className="db-hint" id={`${uid}-p`}>{problems[0]}</span>}
        </>
      )}
    >
      <form id={`${uid}-form`} className="db-start" onSubmit={submit}>
        <p className="db-note">Do this after the interview, not during it. Nothing from the interview itself is recorded.</p>

        <div className="db-grid">
          <label className="db-field db-wide">
            <span className="db-label">Saved listing</span>
            <select value={jdId} onChange={(e) => setJdId(e.target.value)}>
              <option value="">{jds ? "None: type a company instead" : "Loading listings..."}</option>
              {(jds ?? []).map((j) => <option key={j.id} value={j.id}>{j.company} · {j.role}</option>)}
            </select>
          </label>
          {!jdId && (
            <>
              <label className="db-field">
                <span className="db-label">Company</span>
                <input type="text" value={company} maxLength={COMPANY_MAX} onChange={(e) => setCompany(e.target.value)} autoComplete="off" />
              </label>
              <label className="db-field">
                <span className="db-label">Role (optional)</span>
                <input type="text" value={role} maxLength={ROLE_MAX} onChange={(e) => setRole(e.target.value)} autoComplete="off" />
              </label>
            </>
          )}
          <label className="db-field">
            <span className="db-label">Which round was it?</span>
            <select value={round} onChange={(e) => setRound(e.target.value as RealRound)}>
              {REAL_ROUNDS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
            </select>
          </label>
          <label className="db-field">
            <span className="db-label">Date</span>
            <input type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} required />
          </label>
          <label className="db-field">
            <span className="db-label">Interviewer title (optional)</span>
            <input type="text" value={title} maxLength={TITLE_MAX} onChange={(e) => setTitle(e.target.value)} autoComplete="off" aria-describedby={`${uid}-t`} />
            <span className="db-hint" id={`${uid}-t`}>A title, never a name.</span>
          </label>
          <label className="db-field">
            <span className="db-label">Who debriefs with you?</span>
            <select value={voice} onChange={(e) => setVoice(e.target.value as VoiceId)}>
              {VOICES.map((v) => <option key={v.id} value={v.id}>{v.name} · {v.desc}</option>)}
            </select>
          </label>
        </div>

        {config?.career_history_available && (
          <label className="db-check">
            <input type="checkbox" checked={careerCheck} onChange={(e) => setCareerCheck(e.target.checked)} />
            <span>Check my answers against my career history (stays on this computer, goes to Claude)</span>
          </label>
        )}

        <ul className="db-privacy">
          <li><b>Goes to Phonic:</b> what you say in the debrief, including the company's questions and what the interviewer told you. It stays there until you delete it. Phonic gets the company, role, round and your first name, not the interviewer title.</li>
          <li><b>Goes to Claude (local):</b> the debrief transcript, the listing, and your career history if the check is on.</li>
          <li><b>Stays on this computer:</b> the notes and the recording copy.</li>
          <li>Some employers ask candidates not to share their questions. That is your call each time.</li>
        </ul>

        <label className="db-check db-consent">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} required />
          <span>My recap, including their questions, goes to Phonic and Claude</span>
        </label>

        {err && <Callout tone="danger" role="alert" className="db-callout">{err}</Callout>}
      </form>
    </Sheet>
  );
}
