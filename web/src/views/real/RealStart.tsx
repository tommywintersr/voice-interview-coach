// "Add a real interview": a right Sheet opened from the Sessions header's Real tab (`?add=1`, G18). Same shape as
// DebriefStart. Two required consent boxes (G6); "Start" is the Sheet's one filled primary (R4). The file is sent as a
// raw body with its bytes only (api.createRealInterview never sends the name).
import { useEffect, useId, useState } from "react";
import type { FormEvent } from "react";
import { FileAudio } from "lucide-react";
import type { AppConfigPublic, JdListItem, RealRound } from "../../../../server/types.ts";
import { ApiRequestError, api, createRealInterview } from "../../api.ts";
import { errMsg, go } from "../../util.ts";
import Callout from "../../components/Callout.tsx";
import Sheet from "../../components/Sheet.tsx";
import {
  buildMeta, COMPANY_MAX, emptyForm, FILE_ACCEPT, fileKind, fileProblem, fmtBytes, formProblems, REAL_ROUNDS, ROLE_MAX, TITLE_MAX, todayIso,
  TRANSCRIPT_MAX_BYTES, transcriptType, uploadErrorMessage,
} from "./form.ts";
import type { RealFormState } from "./form.ts";
import "./real.css";

const PANEL_ID = "rl-start-panel";

/** The Real tab's header button; the form itself is RealStart. */
export function RealButton(props: { open: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="btn rl-btn" aria-expanded={props.open} aria-controls={PANEL_ID} onClick={props.onToggle}>
      <FileAudio size={16} aria-hidden="true" /> Add a real interview
    </button>
  );
}


export default function RealStart({ open, onClose }: { open: boolean; onClose: () => void }) {
  const uid = useId();
  const [jds, setJds] = useState<JdListItem[] | null>(null);
  const [config, setConfig] = useState<AppConfigPublic | null>(null);
  const [form, setForm] = useState<RealFormState>(() => emptyForm());
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = <K extends keyof RealFormState>(k: K, v: RealFormState[K]) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    if (!open || jds) return;
    let live = true;
    api.listJds().then((l) => { if (live) setJds(l); }).catch(() => { if (live) setJds([]); });
    api.config().then((c) => { if (live) setConfig(c); }).catch(() => {});
    return () => { live = false; };
  }, [open, jds]);

  // The name is read here only to tell a transcript from a recording; it never leaves the browser.
  const kind = file ? fileKind(file.name, file.type) : null;
  const isText = kind === "transcript";
  const state: RealFormState = { ...form, file: file ? { size: file.size, type: file.type, kind: kind ?? undefined } : null, careerCheck: form.careerCheck && !!config?.career_history_available };
  const problems = formProblems(state);
  const fileMsg = fileProblem(state.file);
  const close = () => { if (!busy) onClose(); };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const meta = buildMeta(state);
    if (!meta || !file || busy) return;
    setBusy(true); setErr(null); setProgress(0);
    try {
      // A transcript goes as text/vtt or text/plain whatever the browser guessed (.srt has no standard type).
      const body = isText ? new Blob([file], { type: transcriptType(file.name) }) : file;
      const { id } = await createRealInterview(meta, body, setProgress);
      go(`/s/${id}`);
    } catch (x) {
      const code = x instanceof ApiRequestError ? x.code : "";
      setErr(uploadErrorMessage(code) ?? errMsg(x));
      setBusy(false);
    }
  };

  const pct = Math.round(progress * 100);

  return (
    <Sheet
      id={PANEL_ID}
      open={open}
      onClose={close}
      title="Add a real interview"
      footer={(
        <>
          <button type="submit" form={`${uid}-form`} className="btn btn-primary" disabled={problems.length > 0 || busy} aria-describedby={problems.length ? `${uid}-p` : undefined}>
            {busy ? "Uploading..." : "Start"}
          </button>
          <button type="button" className="btn" onClick={close} disabled={busy}>Cancel</button>
          {problems.length > 0 && !busy && <span className="rl-hint" id={`${uid}-p`}>{problems[0]}</span>}
        </>
      )}
    >
      <form id={`${uid}-form`} onSubmit={submit}>
        <p className="rl-note">Upload a recording of an interview that already happened, or its transcript from Zoom, Teams or Otter. A recording is transcribed on this computer; either way you get the same notes as a practice session.</p>

        <div className="rl-grid">
          <label className="rl-field rl-wide">
            <span className="rl-label">Recording or transcript</span>
            <input
              type="file" accept={FILE_ACCEPT} disabled={busy} required
              onChange={(e) => { setFile(e.target.files?.[0] ?? null); setErr(null); }}
              aria-describedby={`${uid}-f`}
            />
            <span className="rl-hint" id={`${uid}-f`}>
              {file
                ? `${isText ? "Transcript" : "Recording"} · ${fmtBytes(file.size)}${fileMsg ? `. ${fileMsg}` : ""}`
                : `Audio or video up to ${fmtBytes(512 * 1024 * 1024)}, or a .vtt, .srt or .txt transcript with speaker names up to ${fmtBytes(TRANSCRIPT_MAX_BYTES)}. The file name is never sent.`}
            </span>
          </label>

          <label className="rl-field rl-wide">
            <span className="rl-label">Saved listing</span>
            <select value={form.jdId} onChange={(e) => set("jdId", e.target.value)} disabled={busy}>
              <option value="">{jds ? "None: type a company instead" : "Loading listings..."}</option>
              {(jds ?? []).map((j) => <option key={j.id} value={j.id}>{j.company} · {j.role}</option>)}
            </select>
          </label>
          {!form.jdId && (
            <>
              <label className="rl-field">
                <span className="rl-label">Company</span>
                <input type="text" value={form.company} maxLength={COMPANY_MAX} onChange={(e) => set("company", e.target.value)} autoComplete="off" disabled={busy} />
              </label>
              <label className="rl-field">
                <span className="rl-label">Role (optional)</span>
                <input type="text" value={form.role} maxLength={ROLE_MAX} onChange={(e) => set("role", e.target.value)} autoComplete="off" disabled={busy} />
              </label>
            </>
          )}
          <div className="rl-pair rl-wide">
          <label className="rl-field">
            <span className="rl-label">Which round was it?</span>
            <select value={form.round} onChange={(e) => set("round", e.target.value as RealRound)} disabled={busy}>
              {REAL_ROUNDS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
            </select>
          </label>
          <label className="rl-field">
            <span className="rl-label">Date</span>
            <input type="date" value={form.date} max={todayIso()} onChange={(e) => set("date", e.target.value)} required disabled={busy} />
          </label>
          </div>
          <label className="rl-field rl-wide">
            <span className="rl-label">Interviewer title (optional)</span>
            <input type="text" value={form.title} maxLength={TITLE_MAX} onChange={(e) => set("title", e.target.value)} autoComplete="off" disabled={busy} aria-describedby={`${uid}-t`} />
            <span className="rl-hint" id={`${uid}-t`}>A title, not a name.</span>
          </label>
          <label className="rl-field rl-wide">
            <span className="rl-label">Names to hide (optional)</span>
            <input type="text" value={form.hideNames} onChange={(e) => set("hideNames", e.target.value)} autoComplete="off" disabled={busy} placeholder="First names, separated by commas" aria-describedby={`${uid}-h`} />
            <span className="rl-hint" id={`${uid}-h`}>Up to 8 first names. They are replaced with &quot;the interviewer&quot; before anything goes to Claude. {isText ? "The file's speaker names are shown only on this computer." : "The audio still has them and stays on this computer."}</span>
          </label>
        </div>

        {!isText && (
          <label className="rl-check">
            <input type="checkbox" checked={form.channelSplit} onChange={(e) => set("channelSplit", e.target.checked)} disabled={busy} />
            <span>Each speaker is on their own channel (a two-channel recording, you on one and them on the other)</span>
          </label>
        )}
        {config?.career_history_available && (
          <label className="rl-check">
            <input type="checkbox" checked={form.careerCheck} onChange={(e) => set("careerCheck", e.target.checked)} disabled={busy} />
            <span>Check my answers against my career history (stays on this computer, goes to Claude)</span>
          </label>
        )}

        <div className="rl-law">
          {!isText && <p>Recording laws differ by place, and some employers don&apos;t allow it. This is your call each time.</p>}
          <p>Re-takes use a Phonic voice.</p>
        </div>

        {!isText && (
          <label className="rl-check rl-consent">
            <input type="checkbox" checked={form.recordingConsent} onChange={(e) => set("recordingConsent", e.target.checked)} required disabled={busy} />
            <span>Everyone in this interview knew it was being recorded.</span>
          </label>
        )}
        <label className="rl-check rl-consent">
          <input type="checkbox" checked={form.claudeConsent} onChange={(e) => set("claudeConsent", e.target.checked)} required disabled={busy} />
          <span>The transcript, including the interviewer&apos;s words, goes to Claude to write notes.</span>
        </label>

        {busy && (
          <div className="rl-up" role="status">
            <div className="rl-up-row"><span>{isText ? (pct < 100 ? "Uploading the transcript" : "Reading the transcript") : pct < 100 ? "Uploading the recording" : "Saving the recording"}</span><span>{pct}%</span></div>
            <div className="rl-bar" role="progressbar" aria-label="Upload progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
              <div className="rl-bar-fill" style={{ width: `${pct}%` }} />
            </div>
            <span className="rl-hint">Keep this window open until it finishes.</span>
          </div>
        )}
        {err && <Callout tone="danger" role="alert" className="rl-callout">{err}</Callout>}
      </form>
    </Sheet>
  );
}
