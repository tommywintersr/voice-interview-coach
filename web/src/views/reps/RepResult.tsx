// A finished drill: first take (short check), repeat (blind compare with the last take) or no answer.
// Honest numbers: counts and quotes only, no averages. One "Next time" line per drill (Gate 12).
import { useEffect, useState } from "react";
import { ArrowRight, CloudOff, RotateCcw, Shuffle, Trash2 } from "lucide-react";
import type { RepResult as Result, RepView, Session, Turn } from "../../../../server/types.ts";
import { api } from "../../api.ts";
import { errMsg, fmtDate } from "../../util.ts";
import { hrefs } from "../../shell/routes.ts";
import Callout from "../../components/Callout.tsx";
import Collapsible from "../../components/Collapsible.tsx";
import CompareView from "../../components/CompareView.tsx";
import DetailsRail, { DetailsToggle } from "../../components/DetailsRail.tsx";
import InfoTip from "../../components/InfoTip.tsx";
import Menu from "../../components/Menu.tsx";
import NextStepCard from "../../components/NextStepCard.tsx";
import Page from "../../components/Page.tsx";
import PageHeader from "../../components/PageHeader.tsx";
import PhonicCleanupLine from "../../components/PhonicCleanupLine.tsx";
import Pill from "../../components/Pill.tsx";
import Section from "../../components/Section.tsx";
import { DeltaSide, followUps, MET, StatRow } from "../drill/compareParts.tsx";
import { TurnList } from "../drill/DrillPrep.tsx";
import { goHref, StatusText } from "../drill/pills.tsx";
import { verdictPill } from "../drill/verdict.ts";
import { VOICES } from "../setup/choices.ts";
import {
  clearQueue, competencyLabel, isVoice, queuePosition, readQueue, readVoice, relationNote, RELATION_LABEL, REP_COST_LINE, splitMissing, targetPill, writeQueue,
} from "./derive.ts";
import { REP_RAIL_KEY } from "./RepPrep.tsx";
import { startRep } from "./start.ts";
import "../drill/drill.css";
import "./reps.css";

export default function RepResult(props: {
  session: Session;
  view: RepView;
  result: Result;
  transcript: Turn[] | null;
  onChanged: () => void;
}) {
  const { session: s, view, result: r, transcript, onChanged } = props;
  const { spec } = view;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState({ also: false, prev: false, now: false });
  // The mixed-set queue lives in this tab only; a drill that is not the queue's current one drops it (Gate 11).
  const [qpos] = useState(() => queuePosition(readQueue(), spec.item_id));
  useEffect(() => { if (!qpos || !qpos.nextItemId) clearQueue(); }, [qpos]);

  const voice = isVoice(s.input.voice_id) ? s.input.voice_id : readVoice();
  const voiceName = VOICES.find((v) => v.id === voice)?.name ?? null;
  const cmp = r.mode === "compare" ? r.compare : null;
  const chk = r.mode === "check" ? r.check : null;
  const targetNow = cmp?.target_met?.after ?? chk?.target_met ?? null;
  const head = cmp
    ? verdictPill(cmp.verdict, s.status)
    : chk ? targetPill(chk.target_met) : { label: "No answer recorded", tone: "neutral" as const };
  const missing = splitMissing(cmp?.still_missing ?? chk?.still_missing ?? []);
  const note = relationNote(view.relation);
  const removed = cmp?.removed_count ?? chk?.removed_count ?? 0;
  const prevTurns = view.previous?.turns ?? [];
  const take = view.takes.findIndex((t) => t.id === s.id) + 1;
  const skills = spec.competencies.map(competencyLabel).join(" · ");
  const recording = s.phonic_deleted ? "Deleted from Phonic" : s.conversation_id ? "Stored at Phonic" : "No call recorded";
  const lastLabel = `Last take${view.previous ? ` · ${fmtDate(view.previous.created_at)}` : ""}`;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const startAnother = (itemId: string, keepQueue = false) => run(async () => {
    const id = await startRep(itemId, voice, { keepQueue });
    if (id) goHref(hrefs.session(id));
  });
  const nextInSet = () => run(async () => {
    const q = readQueue();
    const pos = queuePosition(q, spec.item_id);
    if (!q || !pos?.nextItemId) return;
    writeQueue({ item_ids: q.item_ids, next: q.next + 1 });
    try {
      const id = await startRep(pos.nextItemId, voice, { keepQueue: true });
      if (id) goHref(hrefs.session(id)); else writeQueue(q);
    } catch (e) { writeQueue(q); throw e; }
  });
  const delPhonic = () => {
    if (!window.confirm("Delete the audio and transcript of this call from Phonic? Local notes stay.")) return;
    void run(async () => { await api.deletePhonicData(s.id); onChanged(); });
  };
  const delSession = () => {
    if (!window.confirm("Delete this drill from this computer? This can't be undone.")) return;
    void run(async () => { await api.deleteSession(s.id); goHref(hrefs.drills()); });
  };

  const inSet = !!(qpos && qpos.nextItemId);
  const againButton = (
    <button type="button" className="btn btn-primary rt-btn" disabled={busy} onClick={() => void startAnother(spec.item_id)}>
      <RotateCcw size={16} aria-hidden="true" /> Again
    </button>
  );

  return (
    <Page
      header={(
        <PageHeader
          size="object"
          back={{ label: "Drills", href: hrefs.drills() }}
          title={s.title}
          info={note ? <InfoTip label="How to read this result">{note}</InfoTip> : undefined}
          meta={(
            <>
              <StatusText p={head} />
              <span className="rt-meta">{take > 0 ? `Take ${take} · ` : ""}{RELATION_LABEL[view.relation]} · {spec.label} · {fmtDate(s.created_at)}</span>
            </>
          )}
          actions={(
            <>
              <DetailsToggle persistKey={REP_RAIL_KEY} />
              {view.another_item_id && (
                <button type="button" className="btn rt-btn" disabled={busy} onClick={() => void startAnother(view.another_item_id!)}>
                  <Shuffle size={16} aria-hidden="true" /> New question, same skill
                </button>
              )}
              <Menu label="More actions" items={[
                ...(view.in_library && inSet ? [{ label: "Again", icon: RotateCcw, disabled: busy, onSelect: () => void startAnother(spec.item_id) }] : []),
                ...(s.conversation_id ? [{ label: s.phonic_deleted ? "Deleted from Phonic" : "Delete from Phonic", icon: CloudOff, disabled: busy || s.phonic_deleted, onSelect: delPhonic }] : []),
                { label: "Delete drill", icon: Trash2, danger: true, disabled: busy, onSelect: delSession },
              ]} />
            </>
          )}
        />
      )}
      rail={(
        <DetailsRail
          persistKey={REP_RAIL_KEY}
          facts={[
            { label: "Date", value: fmtDate(s.created_at) },
            { label: "Skills", value: skills },
            ...(voiceName ? [{ label: "Voice", value: voiceName }] : []),
            { label: "Cost", value: REP_COST_LINE },
            { label: "Recording", value: recording },
            { label: "Reviewed by", value: `One model from the transcript. Quotes are checked word for word; ${removed} removed.` },
          ]}
        >
          <PhonicCleanupLine id={s.id} cleanup={s.phonic_cleanup} onChanged={onChanged} />
        </DetailsRail>
      )}
    >
      <div className="rt-body">
        <div className="rt-group">
          {cmp?.target_met && (
            <p className="rt-lead">Last take: {MET[cmp.target_met.before]}. This take: {MET[cmp.target_met.after]}.</p>
          )}
          {chk && <p className="rt-lead">This take {MET[chk.target_met]}.</p>}
          {r.mode === "not_answered" && <p className="rt-lead rt-muted">No answer was recorded.</p>}
          {r.question_drift && (
            <p className="rt-note"><Pill status="watch">Question changed</Pill> The interviewer changed the question this time, so read the result with care.</p>
          )}
          {cmp && (
            <StatRow
              after={cmp.after} fuAfter={followUps(transcript ?? [], cmp.after.turn_idxs)}
              before={cmp.before} fuBefore={followUps(prevTurns, cmp.before.turn_idxs)} beforeLabel="Last take"
            />
          )}
          {chk && <StatRow after={r.answer} fuAfter={followUps(transcript ?? [], r.answer.turn_idxs)} />}
        </div>

        {view.relation === "new_question" && view.transfer_from && (
          <Section id="rep-transfer" title="Same skill, earlier question">
            <div className="rt-cells">
              <div className="rt-cell">
                <span className="rt-label">Earlier</span>
                <p><b>{view.transfer_from.label}</b> · {fmtDate(view.transfer_from.created_at)}</p>
                <p><StatusText size="sm" p={targetPill(view.transfer_from.target_met)} /></p>
              </div>
              <div className="rt-cell">
                <span className="rt-label">This drill</span>
                <p><b>{spec.label}</b> · {fmtDate(s.created_at)}</p>
                <p><StatusText size="sm" p={targetPill(targetNow)} /></p>
              </div>
            </div>
          </Section>
        )}

        {cmp && (
          <Section id="rep-diff" title="Differences">
            {cmp.deltas.length === 0 ? (
              <p className="rt-muted">No verified differences to show.</p>
            ) : (
              <CompareView
                before={{ label: lastLabel }}
                after={{ label: `This take · ${fmtDate(s.created_at)}` }}
                summary={<StatusText p={head} />}
                rows={cmp.deltas.map((d, i) => ({
                  key: String(i),
                  before: <DeltaSide aspect={d.aspect} note={d.before_note} side={d.before} />,
                  after: <DeltaSide aspect={d.aspect} direction={d.direction} note={d.after_note} side={d.after} />,
                }))}
              />
            )}
          </Section>
        )}

        {chk && (
          <Section id="rep-target" title="Against the target">
            {chk.points.length === 0 ? (
              <p className="rt-muted">No verified points to show.</p>
            ) : (
              <ul className="rt-points">
                {chk.points.map((p, i) => (
                  <li key={i} className="rt-point">
                    <div className="rt-delta-head">
                      <h3 className="rt-delta-aspect">{p.aspect}</h3>
                      <StatusText size="sm" p={{ label: p.kind === "strength" ? "Strength" : "Missing", tone: p.kind === "strength" ? "success" : "warning" }} />
                    </div>
                    {p.note && <p className="rt-delta-note">{p.note}</p>}
                    {p.quote ? <blockquote className="rt-quote">{p.quote.quote}</blockquote> : <p className="rt-none">Not in this answer</p>}
                  </li>
                ))}
              </ul>
            )}
          </Section>
        )}

        {r.mode !== "not_answered" && (
          <Section id="rep-next" title="Next time">
            {missing.next ? <p className="rt-sec-text">{missing.next}</p> : <p className="rt-muted">Nothing missing against the target.</p>}
            {missing.rest.length > 0 && (
              <Collapsible id="rep-also" headingLevel={3} title={`Also missing (${missing.rest.length})`} open={open.also} onOpenChange={(v) => setOpen((o) => ({ ...o, also: v }))}>
                <ul className="rt-list">{missing.rest.map((m, i) => <li key={i}>{m}</li>)}</ul>
              </Collapsible>
            )}
          </Section>
        )}

        <div>
          {cmp && prevTurns.length > 0 && (
            <Collapsible id="rep-t-prev" title="Last take transcript" open={open.prev} onOpenChange={(v) => setOpen((o) => ({ ...o, prev: v }))}>
              <TurnList turns={prevTurns} />
            </Collapsible>
          )}
          <Collapsible id="rep-t-now" title="This take transcript" open={open.now} onOpenChange={(v) => setOpen((o) => ({ ...o, now: v }))}>
            <TurnList turns={transcript ?? []} />
          </Collapsible>
        </div>

        {qpos && !qpos.nextItemId && <p className="rt-muted">That was the last drill in this set ({qpos.total} of {qpos.total}).</p>}
        {err && <Callout tone="danger" role="alert">{err}</Callout>}

        {inSet && qpos ? (
          <NextStepCard
            title={`Next in this set (${qpos.position + 1} of ${qpos.total})`}
            reason="Three skills in a row. Each drill is its own call."
            action={(
              <button type="button" className="btn btn-primary rt-btn" disabled={busy} onClick={() => void nextInSet()}>
                <ArrowRight size={16} aria-hidden="true" /> Next drill
              </button>
            )}
          />
        ) : view.in_library ? (
          <NextStepCard
            title="Practise it again"
            reason={r.mode === "not_answered" ? "Same question; answer out loud this time." : "Same question; your next take is compared with this one."}
            action={againButton}
          />
        ) : null}
      </div>
    </Page>
  );
}
