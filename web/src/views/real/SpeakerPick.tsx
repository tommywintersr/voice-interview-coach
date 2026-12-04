// "Which voice is you?" (G16). One radio per speaker with the guess preselected, three sample lines each played from the
// session's local audio (#t=start,end), and a "Check the turns" list where any single turn can be flipped.
// Continue is the page's one filled primary.
import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import type { RealSpeakersView } from "../../../../server/types.ts";
import { api } from "../../api.ts";
import { errMsg, fmtDuration } from "../../util.ts";
import Callout from "../../components/Callout.tsx";
import Collapsible from "../../components/Collapsible.tsx";
import Pill from "../../components/Pill.tsx";
import Skeleton from "../../components/Skeleton.tsx";
import { clock, FROM_FILE_LINE, MODE_LINE } from "./form.ts";
import "./real.css";

export default function SpeakerPick({ id, onDone }: { id: string; onDone: () => void }) {
  const [view, setView] = useState<RealSpeakersView | null>(null);
  const [me, setMe] = useState("");
  const [flips, setFlips] = useState<Set<number>>(() => new Set());
  const [turnsOpen, setTurnsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [playErr, setPlayErr] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);
  const endAt = useRef<number | null>(null);

  useEffect(() => {
    let live = true;
    api.realSpeakers(id).then((v) => {
      if (!live) return;
      setView(v);
      setMe(v.guess ?? v.speakers[0]?.label ?? "");
      setTurnsOpen(v.mode === "manual" && !v.from_file);
    }).catch((e) => { if (live) setLoadErr(errMsg(e)); });
    return () => { live = false; };
  }, [id]);

  const stop = () => { audio.current?.pause(); endAt.current = null; setPlaying(null); };
  useEffect(() => () => { audio.current?.pause(); }, []);

  const toggle = (key: string, startMs: number, endMs: number) => {
    const a = audio.current;
    if (!a) return;
    if (playing === key) { stop(); return; }
    setPlayErr(false);
    endAt.current = endMs / 1000;
    a.src = `${api.audioUrl(id)}#t=${(startMs / 1000).toFixed(2)},${(endMs / 1000).toFixed(2)}`;
    setPlaying(key);
    a.play().catch(() => { setPlayErr(true); setPlaying(null); });
  };

  const continueClick = async () => {
    if (!view || !me || busy) return;
    stop();
    setBusy(true); setErr(null);
    try {
      const sorted = [...flips].sort((x, y) => x - y);
      await api.setRealSpeakers(id, sorted.length ? { me, flips: sorted } : { me });
      onDone();
    } catch (e) {
      setErr(errMsg(e)); setBusy(false);
    }
  };

  if (loadErr) return <Callout tone="danger" role="alert">{loadErr}</Callout>;
  if (!view) return <div className="rl-stack" aria-busy="true" aria-label="Loading speakers"><Skeleton shape="tile" /><Skeleton shape="tile" /></div>;

  const flip = (idx: number) => setFlips((s) => { const n = new Set(s); if (n.has(idx)) n.delete(idx); else n.add(idx); return n; });

  return (
    <div className="rl-pick">
      <audio
        ref={audio} preload="none"
        onTimeUpdate={(e) => { if (endAt.current !== null && e.currentTarget.currentTime >= endAt.current) stop(); }}
        onEnded={stop}
        onError={() => { if (audio.current?.getAttribute("src")) { setPlayErr(true); setPlaying(null); } }}
      />
      <p className="rl-note">{view.from_file ? FROM_FILE_LINE : MODE_LINE[view.mode]} Pick the {view.from_file ? "speaker" : "voice"} that is you; everyone else is the interviewer.</p>

      <fieldset className="rl-pick-fs">
        <legend className="rl-pick-legend">{view.from_file ? "Which speaker is you?" : "Which voice is you?"}</legend>
        {view.speakers.map((sp) => (
          <div key={sp.label} className={`rl-spk${me === sp.label ? " rl-spk--on" : ""}`}>
            <label className="rl-spk-head">
              <input type="radio" name="rl-me" value={sp.label} checked={me === sp.label} onChange={() => setMe(sp.label)} disabled={busy} />
              <span>{sp.name ? `${sp.name} (speaker ${sp.label})` : `Speaker ${sp.label}`}</span>
              {view.guess === sp.label && <Pill size="sm" tone="info">Our guess</Pill>}
              <span className="rl-spk-stats">{sp.turns} turn{sp.turns === 1 ? "" : "s"} · {sp.words} words · {fmtDuration(sp.seconds)}</span>
            </label>
            {sp.samples.length > 0 && (
              <ul className="rl-samples" aria-label={`Sample lines from speaker ${sp.label}`}>
                {sp.samples.map((m, i) => {
                  const key = `${sp.label}:${m.turn_idx}`;
                  const on = playing === key;
                  return (
                    <li key={key} className="rl-sample">
                      {!view.from_file && <button
                        type="button" className="kit-icon-btn" onClick={() => toggle(key, m.start_ms, m.end_ms)}
                        aria-label={`${on ? "Pause" : "Play"} sample ${i + 1} from speaker ${sp.label}`} aria-pressed={on}
                      >
                        {on ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
                      </button>}
                      <p className="rl-sample-text">&ldquo;{m.text}&rdquo;</p>
                      <span className="rl-sample-at">{clock(m.start_ms)}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        ))}
      </fieldset>
      {playErr && <p className="rl-hint">That clip couldn&apos;t be played. You can still pick from the text.</p>}

      <Collapsible
        id="rl-turns" title="Check the turns" headingLevel={3} open={turnsOpen} onOpenChange={setTurnsOpen}
        meta={<Pill size="sm" srLabel={`${view.turns.length} turns`}>{view.turns.length}</Pill>}
      >
        <p className="rl-turns-note">Every turn as it was heard. If a turn is under the wrong speaker, switch it.</p>
        <ul className="rl-turns">
          {view.turns.map((t) => {
            const flipped = flips.has(t.idx);
            const mine = (t.label === me) !== flipped;
            return (
              <li key={t.idx} className="rl-turn">
                <div className="rl-turn-main">
                  <div className="rl-turn-head">
                    <Pill size="sm" tone={mine ? "accent" : "neutral"}>{mine ? "You" : "Interviewer"}</Pill>
                    <span>{view.speakers.find((x) => x.label === t.label)?.name ?? `Speaker ${t.label}`} · {clock(t.start_ms)}</span>
                  </div>
                  <p className="rl-turn-text">{t.text}</p>
                </div>
                <button type="button" className="btn btn-sm" aria-pressed={flipped} onClick={() => flip(t.idx)} disabled={busy}>
                  {flipped ? "Switched" : "Switch speaker"}
                </button>
              </li>
            );
          })}
        </ul>
      </Collapsible>

      {err && <Callout tone="danger" role="alert">{err}</Callout>}
      <div className="rl-actions">
        <button type="button" className="btn btn-primary" onClick={() => void continueClick()} disabled={busy || !me}>
          {busy ? "Continuing..." : "Continue"}
        </button>
        {flips.size > 0 && <span className="rl-muted">{flips.size} turn{flips.size === 1 ? "" : "s"} switched</span>}
      </div>
    </div>
  );
}
