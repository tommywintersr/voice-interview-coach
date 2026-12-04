// Before a drill: what a strong answer shows, the last take when there is one, and the two ways to start.
import { useState } from "react";
import { Monitor, PhoneIncoming, Trash2 } from "lucide-react";
import type { RepView, Session } from "../../../../server/types.ts";
import { api } from "../../api.ts";
import { errMsg, fmtDate } from "../../util.ts";
import { hrefs } from "../../shell/routes.ts";
import Callout from "../../components/Callout.tsx";
import Collapsible from "../../components/Collapsible.tsx";
import DetailsRail, { DetailsToggle } from "../../components/DetailsRail.tsx";
import Menu from "../../components/Menu.tsx";
import Page from "../../components/Page.tsx";
import PageHeader from "../../components/PageHeader.tsx";
import Section from "../../components/Section.tsx";
import { goHref } from "../drill/pills.tsx";
import { TurnList } from "../drill/DrillPrep.tsx";
import { VOICES } from "../setup/choices.ts";
import { competencyLabel, PREP_FIRST, PREP_REPEAT, REP_COST_LINE, relationNote, RELATION_LABEL } from "./derive.ts";
import "../drill/drill.css";
import "./reps.css";

export const REP_RAIL_KEY = "app.rail.rep";

export default function RepPrep(props: {
  session: Session;
  view: RepView;
  onChoose: (m: "web" | "call_in") => void;
}) {
  const { session: s, view, onChoose } = props;
  const { spec } = view;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [lastOpen, setLastOpen] = useState(false);
  const prev = view.previous && view.previous.turns.length > 0 ? view.previous : null;
  const persona = s.plan_summary ? `${s.plan_summary.interviewer.name}, ${s.plan_summary.interviewer.title}` : "your interviewer";
  const skills = spec.competencies.map(competencyLabel).join(" · ");
  const voice = VOICES.find((v) => v.id === s.input.voice_id)?.name ?? null;

  const del = async () => {
    if (!window.confirm("Delete this drill from this computer? This can't be undone.")) return;
    setBusy(true); setErr(null);
    try { await api.deleteSession(s.id); goHref(hrefs.drills()); } catch (e) { setErr(errMsg(e)); setBusy(false); }
  };

  return (
    <Page
      header={(
        <PageHeader
          size="object"
          back={{ label: "Drills", href: hrefs.drills() }}
          title={`Drill: ${spec.label}`}
          meta={<span className="rt-meta">{skills} · interviewer: {persona}</span>}
          actions={(
            <>
              <DetailsToggle persistKey={REP_RAIL_KEY} />
              <Menu label="More actions" items={[{ label: "Delete this drill", icon: Trash2, danger: true, disabled: busy, onSelect: () => void del() }]} />
            </>
          )}
        />
      )}
      rail={(
        <DetailsRail
          persistKey={REP_RAIL_KEY}
          facts={[
            { label: "Skills", value: skills },
            { label: "Interviewer", value: persona },
            ...(voice ? [{ label: "Voice", value: voice }] : []),
            { label: "Length", value: "About 4 min" },
          ]}
        />
      )}
    >
      <div className="rt-body">
        <Section id="rep-strong" title="A strong answer shows">
          <p className="rt-sec-text">{spec.intent || "Your own action, how you decided, and a measurable result."}</p>
          {view.relation === "new_question" && view.transfer_from && (
            <p className="rt-muted rt-small rt-gap">{RELATION_LABEL.new_question}: you answered "{view.transfer_from.label}" on {fmtDate(view.transfer_from.created_at)}. {relationNote("new_question")}</p>
          )}
          {view.focus && (
            <p className="rt-gap"><span className="rt-label">Last time's one thing to add</span> {view.focus}</p>
          )}
        </Section>

        {prev && (
          <Collapsible id="rep-last" title={`Your last take (${fmtDate(prev.created_at)})`} open={lastOpen} onOpenChange={setLastOpen}>
            <TurnList turns={prev.turns} />
          </Collapsible>
        )}

        <div>
          <p className="rt-muted rt-small">{prev ? PREP_REPEAT : PREP_FIRST}{prev ? " The question is the same each time." : ""}</p>
          <div className="rt-actions">
            <button type="button" className="btn btn-primary btn-lg rt-btn" disabled={busy} onClick={() => onChoose("web")}>
              <Monitor size={18} aria-hidden="true" /> Start in browser
            </button>
            <button type="button" className="btn rt-btn" disabled={busy} onClick={() => onChoose("call_in")}>
              <PhoneIncoming size={16} aria-hidden="true" /> Dial in
            </button>
            <span className="rt-muted rt-small">About 4 min</span>
          </div>
          <p className="rt-cost">{REP_COST_LINE}</p>
          {err && <Callout tone="danger" role="alert" className="rt-callout">{err}</Callout>}
        </div>
      </div>
    </Page>
  );
}
