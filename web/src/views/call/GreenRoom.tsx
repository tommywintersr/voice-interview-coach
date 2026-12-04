// Pre-join green room: self preview with a live mic check, the interviewer card, a headphones
// hint and Join. The preview mic is the unchanged openMicrophone(); no device picker.
import { memo, useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { PAUSE_LINE } from "./ShortcutHelp.tsx";
import { ArrowLeft, Headphones, Hourglass, LoaderCircle, RotateCw, TriangleAlert } from "lucide-react";
import type { InterviewError } from "../../phonic/client.ts";
import type { CallMedia } from "./deps.ts";
import { initials } from "./derive.ts";
import { LevelBus, useLevelDriver } from "./levels.ts";
import { ParticipantTile } from "./ParticipantTile.tsx";

interface Props {
  interviewerName: string;
  interviewerTitle: string;
  interviewerHue: number;
  lengthMin: number;
  coreCount: number | null;
  candidateName: string;
  candidatePlate: string;
  candidateHue: number;
  media: CallMedia;
  joinError: InterviewError | null;
  rejoin: boolean;
  onJoin: () => void;
  onLeave?: () => void;
}

type Preview = { kind: "requesting" } | { kind: "ready" } | { kind: "error"; message: string };

export const GreenRoom = memo(function GreenRoom(p: Props) {
  const { media } = p;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const busRef = useRef<LevelBus | null>(null);
  if (!busRef.current) busRef.current = new LevelBus();
  const bus = busRef.current;
  const [preview, setPreview] = useState<Preview>({ kind: "requesting" });
  const [heard, setHeard] = useState(false);
  const [vad, setVad] = useState(false);
  const attempt = useRef(0);

  const open = useCallback(() => {
    const n = ++attempt.current;
    setPreview({ kind: "requesting" });
    void media.openPreview().then((r) => {
      if (n !== attempt.current) return;
      setPreview(r.ok ? { kind: "ready" } : { kind: "error", message: r.message });
    });
  }, [media]);

  useEffect(() => {
    const off = media.onPreviewLevel((rms) => bus.push(rms));
    open();
    return () => {
      attempt.current++;
      off();
      media.closePreview(); // a no-op for the tracks once Join has taken the stream
    };
  }, [media, bus, open]);

  const onVad = useCallback((on: boolean) => {
    setVad(on);
    if (on) setHeard(true);
  }, []);
  useLevelDriver(bus, rootRef, onVad, preview.kind === "ready");

  const ready = preview.kind === "ready";
  const micText = preview.kind === "requesting"
    ? "Allow microphone access in the address bar"
    : preview.kind === "error" ? "Microphone unavailable"
      : heard ? "We can hear you" : "Say something to check your mic";
  const interviewerVars = { "--call-hue": String(p.interviewerHue) } as CSSProperties;
  const facts = [`${p.lengthMin} min`];
  if (p.coreCount !== null) facts.push(`${p.coreCount} core question${p.coreCount === 1 ? "" : "s"}`);

  return (
    <div className="call-green" ref={rootRef}>
      <div className="call-green-top">
        {p.onLeave && (
          <button type="button" className="call-back" onClick={p.onLeave}>
            <ArrowLeft size={18} aria-hidden="true" /> Back
          </button>
        )}
      </div>
      <div className="call-green-body">
        <div className="call-green-preview">
          <ParticipantTile
            kind="self"
            initials={initials(p.candidateName)}
            hue={p.candidateHue}
            plateName={p.candidatePlate}
            plateTitle="Candidate"
            label={`${p.candidatePlate}, preview`}
            active={ready && vad}
            showMeter={ready}
          />
          <p className="call-hint">
            <Headphones size={18} aria-hidden="true" />
            <span>Use headphones so the interviewer can't hear itself and cut you off.</span>
          </p>
          <p className="call-hint">
            <Hourglass size={18} aria-hidden="true" />
            <span>{PAUSE_LINE}</span>
          </p>
        </div>
        <div className="call-green-side">
          <h1 className="call-green-title">{p.rejoin ? "Ready to rejoin?" : "Ready to join?"}</h1>
          <div className="call-green-card">
            <span className="call-green-avatar" aria-hidden="true" style={interviewerVars}>{initials(p.interviewerName)}</span>
            <div>
              <p className="call-green-name">{p.interviewerName}</p>
              {p.interviewerTitle && <p className="call-green-role">{p.interviewerTitle}</p>}
              <p className="call-green-facts">{facts.join(" · ")}</p>
            </div>
          </div>

          <div className="call-mic-check" data-state={preview.kind}>
            <span className="call-mic-check-label">Mic check</span>
            <span className="call-mic-bar" aria-hidden="true"><span className="call-mic-fill" /></span>
            <p className="call-mic-text" role="status">
              {preview.kind === "requesting" && <LoaderCircle className="call-spin" size={14} aria-hidden="true" />}
              {micText}
            </p>
          </div>

          {preview.kind === "error" && (
            <div className="call-callout" role="alert">
              <TriangleAlert size={18} aria-hidden="true" />
              <div>
                <strong>Microphone unavailable</strong>
                <p>{preview.message}</p>
                <button type="button" className="call-btn" onClick={open}>
                  <RotateCw size={16} aria-hidden="true" /> Try again
                </button>
              </div>
            </div>
          )}

          {p.joinError && (
            <div className="call-callout" role="alert">
              <TriangleAlert size={18} aria-hidden="true" />
              <div>
                <strong>{p.joinError.title}</strong>
                <p>{p.joinError.message}</p>
                {p.joinError.details.length > 0 && (
                  <ul className="call-banner-details">{p.joinError.details.map((d, i) => <li key={i}><code>{d}</code></li>)}</ul>
                )}
              </div>
            </div>
          )}

          <button type="button" className="call-btn call-btn--primary call-join" onClick={p.onJoin} disabled={!ready}>
            {p.rejoin ? "Rejoin interview" : "Join interview"}
          </button>
        </div>
      </div>
    </div>
  );
});
