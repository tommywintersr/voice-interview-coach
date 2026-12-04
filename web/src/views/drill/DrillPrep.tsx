import { useState } from "react";
import { ArrowRight, Monitor, PhoneIncoming, Trash2 } from "lucide-react";
import type { DrillView, Session } from "../../../../server/types.ts";
import { api } from "../../api.ts";
import { errMsg } from "../../util.ts";
import { hrefs } from "../../shell/routes.ts";
import Callout from "../../components/Callout.tsx";
import Collapsible from "../../components/Collapsible.tsx";
import DetailsRail, { DetailsToggle } from "../../components/DetailsRail.tsx";
import Menu from "../../components/Menu.tsx";
import Page from "../../components/Page.tsx";
import PageHeader from "../../components/PageHeader.tsx";
import Section from "../../components/Section.tsx";
import { RETAKE_CAP } from "./constants.ts";
import { readPref, writePref } from "../../shell/persist.ts";

/** Takes with a peek after which the outline needs an extra click (practice-science.md §3.7). */
export const PEEK_LIMIT = 2;
import { REAL_RETAKE_NOTICE } from "../feedback/real.ts";
import { goHref } from "./pills.tsx";
import "./drill.css";

export function TurnList({ turns }: { turns: { idx: number; role: "assistant" | "user"; text: string }[] }) {
  return (
    <ul className="rt-turns">
      {turns.map((t) => (
        <li key={t.idx} className={`rt-turn${t.role === "user" ? " rt-turn--user" : ""}`}>
          <b>{t.role === "user" ? "You" : "Interviewer"}:</b> {t.text}
        </li>
      ))}
    </ul>
  );
}

export const DRILL_RAIL_KEY = "app.rail.drill";
export const DRILL_COST_LINE = "Uses about 2 to 5 minutes of Phonic time (up to about $0.35).";

export default function DrillPrep(props: {
  session: Session;
  view: DrillView;
  onChoose: (m: "web" | "call_in") => void;
}) {
  const { session: s, view, onChoose } = props;
  const { spec } = view;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState({ outline: false, first: false });
  // practice-science.md §3.7: after peeking on two takes of the same target, the outline needs a deliberate extra click.
  const peekKey = `drill.peeks:${view.parent?.id ?? spec.parent_id}:${spec.target_key}`;
  const [peeks] = useState<string[]>(() => readPref<string[]>(peekKey, []).filter((x) => typeof x === "string"));
  const earlierPeeks = peeks.filter((id) => id !== s.id).length;
  const [unlocked, setUnlocked] = useState(false);
  const outlineGated = earlierPeeks >= PEEK_LIMIT && !unlocked;
  const onOutline = (v: boolean) => {
    setOpen((o) => ({ ...o, outline: v }));
    if (v && !peeks.includes(s.id)) writePref(peekKey, [...readPref<string[]>(peekKey, []), s.id].slice(-RETAKE_CAP));
  };
  const parentId = view.parent?.id ?? spec.parent_id;
  const n = view.attempts.find((a) => a.id === s.id)?.attempt ?? view.attempts.length + 1;
  const imp = spec.improvement;
  const fromDebrief = spec.target_key.startsWith("d:");   // feature 8b: a real interviewer's question
  const interviewer = s.plan_summary ? `${s.plan_summary.interviewer.name}, ${s.plan_summary.interviewer.title}` : "your interviewer";

  const del = async () => {
    if (!window.confirm("Delete this re-take from this computer? This can't be undone.")) return;
    setBusy(true); setErr(null);
    try { await api.deleteSession(s.id); goHref(hrefs.session(parentId)); } catch (e) { setErr(errMsg(e)); setBusy(false); }
  };

  return (
    <Page
      header={(
        <PageHeader
          size="object"
          back={{ label: "Notes", href: hrefs.session(parentId) }}
          title={`Re-take: ${spec.label}`}
          meta={<span className="rt-meta">Attempt {n} of {RETAKE_CAP} · {fromDebrief ? "interviewer" : "same interviewer"}: {interviewer}</span>}
          actions={(
            <>
              <DetailsToggle persistKey={DRILL_RAIL_KEY} />
              <Menu label="More actions" items={[{ label: "Delete this re-take", icon: Trash2, danger: true, disabled: busy, onSelect: () => void del() }]} />
            </>
          )}
        />
      )}
      rail={(
        <DetailsRail
          persistKey={DRILL_RAIL_KEY}
          facts={[
            { label: "Attempt", value: `${n} of ${RETAKE_CAP}` },
            { label: "Interviewer", value: interviewer },
            { label: "Length", value: "About 4 min" },
          ]}
        />
      )}
    >
      <div className="rt-body">
        <Section id="drill-strong" title={imp ? "What to change" : "A strong answer shows"}>
          {imp ? (
            <div className="rt-pc">
              <div className="rt-pc-cell"><span className="rt-label">Problem</span><p>{imp.problem}</p></div>
              <ArrowRight className="rt-pc-arrow" size={18} aria-hidden="true" />
              <div className="rt-pc-cell"><span className="rt-label">Change</span><p>{imp.change}</p></div>
            </div>
          ) : (
            <p className="rt-sec-text">{spec.intent || "Your own action, how you decided, and a measurable result."}</p>
          )}
        </Section>

        {imp && imp.better_outline.length > 0 && outlineGated && (
          <div className="rt-peek-gate">
            <p className="rt-muted rt-small">You peeked at the outline on {earlierPeeks} earlier takes. Try this one from memory: that is what sticks.</p>
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => { setUnlocked(true); onOutline(true); }}>Show the outline anyway</button>
          </div>
        )}
        {imp && imp.better_outline.length > 0 && !outlineGated && (
          <Collapsible id="drill-outline" headingLevel={2} title="Peek at the better outline" open={open.outline} onOpenChange={onOutline}>
            <p className="rt-muted rt-small">Try it from memory first.</p>
            <ol className="rt-list">{imp.better_outline.map((b, i) => <li key={i}>{b}</li>)}</ol>
          </Collapsible>
        )}
        {view.before_turns.length > 0 && (
          <Collapsible id="drill-first" headingLevel={2} title={fromDebrief ? "Your recap of the real answer" : view.parent?.real === true ? "Your answer in the real interview" : "Your first answer"} open={open.first} onOpenChange={(v) => setOpen((o) => ({ ...o, first: v }))}>
            <TurnList turns={view.before_turns} />
          </Collapsible>
        )}

        <div>
          <div className="rt-actions">
            <button type="button" className="btn btn-primary btn-lg rt-btn" disabled={busy} onClick={() => onChoose("web")}>
              <Monitor size={18} aria-hidden="true" /> Start in browser
            </button>
            <button type="button" className="btn rt-btn" disabled={busy} onClick={() => onChoose("call_in")}>
              <PhoneIncoming size={16} aria-hidden="true" /> Dial in
            </button>
            <span className="rt-muted rt-small">About 4 min</span>
          </div>
          <p className="rt-cost">{DRILL_COST_LINE}</p>
          {view.parent?.real === true && <p className="rt-cost">{REAL_RETAKE_NOTICE}</p>}
          {err && <Callout tone="danger" role="alert" className="rt-callout">{err}</Callout>}
        </div>
      </div>
    </Page>
  );
}
