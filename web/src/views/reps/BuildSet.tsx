// "Build drills from a job": pick a listing and/or a resume (or tick career history), then Claude writes a set on this computer.
// Opens as a Sheet from the Drills header; "Build drills" is the Sheet's one filled primary (R4).
import { useEffect, useMemo, useState } from "react";
import type { JdListItem, RepOverview, RepSetRequest, ResumeItem } from "../../../../server/types.ts";
import { api } from "../../api.ts";
import { errMsg, useElapsed } from "../../util.ts";
import Callout from "../../components/Callout.tsx";
import Sheet from "../../components/Sheet.tsx";
import { resumeOptionLabel } from "../setup/summaries.ts";
import { buildSetRequest, fmtSeconds, REP_BUILD_CAPTION, resumeForJd } from "./derive.ts";
import "../drill/drill.css";
import "./reps.css";

function jdLabel(j: JdListItem): string {
  return `${j.company || "Unknown company"} · ${j.role || "Role"}${j.date ? ` (${j.date})` : ""}`;
}

export default function BuildSet(props: {
  open: boolean;
  onClose: () => void;
  initialJd: string | null;                       // ?jd=
  extraJd: JdListItem | null;                     // an extra listing, in case the list has not got it
  note: string | null;                            // an optional status line
  generating: RepOverview["generating"];
  onBuild: (body: RepSetRequest) => Promise<void>;
}) {
  const { open, onClose, initialJd, extraJd, note, generating, onBuild } = props;
  const [jds, setJds] = useState<JdListItem[]>([]);
  const [resumes, setResumes] = useState<ResumeItem[]>([]);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [jdId, setJdId] = useState(initialJd ?? "");
  const [resumeId, setResumeId] = useState("");
  const [resumeTouched, setResumeTouched] = useState(false);
  const [career, setCareer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open || jds.length > 0 || resumes.length > 0) return;
    let live = true;
    Promise.all([api.listJds(), api.listResumes()])
      .then(([j, r]) => { if (live) { setJds(j); setResumes(r); } })
      .catch((e) => { if (live) setLoadErr(errMsg(e)); });
    return () => { live = false; };
  }, [open, jds.length, resumes.length]);

  // A route change (?jd=) pre-selects the listing.
  useEffect(() => { if (initialJd) setJdId(initialJd); }, [initialJd]);

  // Pre-select the resume that was written for the chosen listing, until he picks one himself.
  useEffect(() => {
    if (resumeTouched) return;
    setResumeId(resumeForJd(resumes, jdId)?.id ?? "");
  }, [jdId, resumes, resumeTouched]);

  const options = useMemo(() => {
    const list = [...jds];
    if (extraJd && !list.some((j) => j.id === extraJd.id)) list.unshift(extraJd);
    return list;
  }, [jds, extraJd]);

  const running = generating.state === "running";
  const elapsed = useElapsed(running ? generating.started_at : null);
  const body = buildSetRequest(jdId, resumeId, career);

  const submit = async () => {
    if (!body) return;
    setBusy(true); setErr(null);
    try { await onBuild(body); onClose(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Build drills from a job"
      footer={(
        <>
          <button type="button" className="btn btn-primary" disabled={!body || busy || running} onClick={() => void submit()}>
            Build drills
          </button>
          {running && <span className="rt-muted" role="status">Building… {fmtSeconds(elapsed)}</span>}
        </>
      )}
    >
      <div className="dr-build">
        {note && <p className="rt-muted" role="status">{note}</p>}
        <div className="dr-field">
          <label htmlFor="dr-jd">Job listing</label>
          <select id="dr-jd" value={jdId} onChange={(e) => setJdId(e.target.value)} disabled={running}>
            <option value="">None</option>
            {options.map((j) => <option key={j.id} value={j.id}>{jdLabel(j)}</option>)}
          </select>
        </div>
        <div className="dr-field">
          <label htmlFor="dr-resume">Resume</label>
          <select id="dr-resume" value={resumeId} disabled={running}
            onChange={(e) => { setResumeTouched(true); setResumeId(e.target.value); }}>
            <option value="">None</option>
            {resumes.map((r) => <option key={r.id} value={r.id} disabled={!r.available}>{resumeOptionLabel(r)}</option>)}
          </select>
        </div>
        <label className="dr-check">
          <input type="checkbox" checked={career && !resumeId} disabled={!!resumeId || running} onChange={(e) => setCareer(e.target.checked)} />
          <span>Use my career history where there is no resume</span>
        </label>
        <p className="rt-muted rt-small">{REP_BUILD_CAPTION}</p>
        {!body && !running && <p className="rt-muted rt-small">Pick a job listing, a resume, or your career history.</p>}
        {loadErr && <Callout tone="danger" role="alert" size="sm">Couldn't load your listings or resumes: {loadErr}</Callout>}
        {generating.state === "error" && (
          <Callout tone="danger" role="alert" size="sm">{generating.message ?? "Building the drills failed."}</Callout>
        )}
        {err && <Callout tone="danger" role="alert" size="sm">{err}</Callout>}
      </div>
    </Sheet>
  );
}
