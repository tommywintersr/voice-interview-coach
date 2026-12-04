import { useState } from "react";
import { CloudOff, RotateCcw, Trash2 } from "lucide-react";
import type { DrillResult as Result, DrillView, Session, Turn } from "../../../../server/types.ts";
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
import { VOICES } from "../setup/choices.ts";
import { DeltaSide, followUps, MET, StatRow } from "./compareParts.tsx";
import { RETAKE_CAP } from "./constants.ts";
import { DRILL_COST_LINE, DRILL_RAIL_KEY, TurnList } from "./DrillPrep.tsx";
import { isDebriefTarget } from "../debrief/form.ts";
import { goHref, StatusText } from "./pills.tsx";
import { verdictPill } from "./verdict.ts";
import { monthDay } from "../feedback/derive.ts";
import { REAL_RETAKE_NOTICE } from "../feedback/real.ts";
import "./drill.css";

export default function DrillResult(props: {
  session: Session;
  view: DrillView;
  result: Result;
  transcript: Turn[] | null;
  onChanged: () => void;
}) {
  const { session: s, view, result: r, transcript, onChanged } = props;
  const { spec } = view;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState({ before: false, after: false });
  const parentId = view.parent?.id ?? spec.parent_id;
  const fromDebrief = isDebriefTarget(spec.target_key);
  const beforeLabel = fromDebrief ? "Your recap of the real answer" : "First answer";
  const vp = verdictPill(r.verdict, s.status);
  const n = view.attempts.find((a) => a.id === s.id)?.attempt ?? view.attempts.length;
  const canAgain = view.attempts.length < RETAKE_CAP && !!spec.source;
  const voice = VOICES.find((v) => v.id === s.input.voice_id)?.name ?? null;
  const realParent = view.parent?.real === true;
  const beforeDate = realParent ? monthDay(view.parent?.real_date) : view.parent ? fmtDate(view.parent.created_at) : null;
  const originalLabel = realParent ? `Real interview${beforeDate ? ` · ${beforeDate}` : ""}` : `Original${beforeDate ? ` · ${beforeDate}` : ""}`;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const again = () => run(async () => {
    const { id } = await api.createDrill(parentId, spec.source);
    goHref(hrefs.session(id));
  });
  const delPhonic = () => {
    if (!window.confirm("Delete the audio and transcript of this call from Phonic? Local notes stay.")) return;
    void run(async () => {
      await api.deletePhonicData(s.id);
      onChanged();
    });
  };
  const delSession = () => {
    if (!window.confirm("Delete this re-take from this computer? This can't be undone.")) return;
    void run(async () => { await api.deleteSession(s.id); goHref(hrefs.session(parentId)); });
  };

  const recording = s.phonic_deleted ? "Deleted from Phonic" : s.conversation_id ? "Stored at Phonic" : "No call recorded";

  return (
    <Page
      header={(
        <PageHeader
          size="object"
          back={{ label: "Notes", href: hrefs.session(parentId) }}
          title={s.title}
          info={(
            <InfoTip label="How to read this comparison">
              Doing better on a question you've answered before can be memory. A new question on the same skill shows whether it carries over.
            </InfoTip>
          )}
          meta={(
            <>
              <StatusText p={vp} />
              <span className="rt-meta">Re-take {n} of {RETAKE_CAP} · same question · {spec.label} · {fmtDate(s.created_at)}</span>
            </>
          )}
          actions={(
            <>
              <DetailsToggle persistKey={DRILL_RAIL_KEY} />
              <Menu label="More actions" items={[
                ...(s.conversation_id ? [{ label: s.phonic_deleted ? "Deleted from Phonic" : "Delete from Phonic", icon: CloudOff, disabled: busy || s.phonic_deleted, onSelect: delPhonic }] : []),
                { label: "Delete re-take", icon: Trash2, danger: true, disabled: busy, onSelect: delSession },
              ]} />
            </>
          )}
        />
      )}
      rail={(
        <DetailsRail
          persistKey={DRILL_RAIL_KEY}
          facts={[
            { label: "Date", value: fmtDate(s.created_at) },
            { label: "Attempt", value: `${n} of ${RETAKE_CAP}` },
            ...(voice ? [{ label: "Voice", value: voice }] : []),
            { label: "Cost", value: DRILL_COST_LINE },
            { label: "Recording", value: recording },
            { label: "Compared by", value: `One model from the transcripts. Quotes are checked word for word; ${r.removed_count} removed.` },
          ]}
        >
          <PhonicCleanupLine id={s.id} cleanup={s.phonic_cleanup} onChanged={onChanged} />
        </DetailsRail>
      )}
    >
      <div className="rt-body">
        <div className="rt-group">
          {r.target_met && (
            <p className="rt-lead">{beforeLabel}: {MET[r.target_met.before]}. Re-take: {MET[r.target_met.after]}.</p>
          )}
          {r.question_drift && (
            <p className="rt-note"><Pill status="watch">Question changed</Pill> The interviewer changed the question this time, so read the comparison with care.</p>
          )}
          <StatRow
            after={r.after} fuAfter={followUps(transcript ?? [], r.after.turn_idxs)}
            before={r.before} fuBefore={followUps(view.before_turns, r.before.turn_idxs)} beforeLabel={realParent ? "Real interview" : "Original"}
            hideFillers={realParent}
          />
        </div>

        <Section id="drill-diff" title="Differences">
          {r.deltas.length === 0 ? (
            <p className="rt-muted">No verified differences to show.</p>
          ) : (
            <CompareView
              before={{ label: originalLabel }}
              after={{ label: `Re-take · ${fmtDate(s.created_at)}` }}
              summary={<StatusText p={vp} />}
              rows={r.deltas.map((d, i) => ({
                key: String(i),
                before: <DeltaSide aspect={d.aspect} note={d.before_note} side={d.before} />,
                after: <DeltaSide aspect={d.aspect} direction={d.direction} note={d.after_note} side={d.after} />,
              }))}
            />
          )}
        </Section>

        <Section id="drill-missing" title="Still missing">
          {r.still_missing.length ? (
            <ul className="rt-list">{r.still_missing.map((m, i) => <li key={i}>{m}</li>)}</ul>
          ) : (
            <p className="rt-muted">Nothing missing against the target.</p>
          )}
        </Section>

        <div>
          <Collapsible id="drill-t-before" title={fromDebrief ? "Your recap transcript" : realParent ? "Real interview transcript" : "First answer transcript"} open={open.before} onOpenChange={(v) => setOpen((o) => ({ ...o, before: v }))}>
            <TurnList turns={view.before_turns} />
          </Collapsible>
          <Collapsible id="drill-t-after" title="Re-take transcript" open={open.after} onOpenChange={(v) => setOpen((o) => ({ ...o, after: v }))}>
            <TurnList turns={transcript ?? []} />
          </Collapsible>
        </div>

        {err && <Callout tone="danger" role="alert">{err}</Callout>}

        {canAgain && (
          <NextStepCard
            title="Try it once more"
            reason={`Re-takes are compared with the ${realParent ? "real interview" : "original"}. You've used ${n} of ${RETAKE_CAP}.${realParent ? ` ${REAL_RETAKE_NOTICE}` : ""}`}
            action={(
              <button type="button" className="btn btn-primary rt-btn" disabled={busy} onClick={() => void again()}>
                <RotateCcw size={16} aria-hidden="true" /> Again
              </button>
            )}
          />
        )}
      </div>
    </Page>
  );
}
