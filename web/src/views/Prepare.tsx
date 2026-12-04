import { useEffect, useState } from "react";
import type { AppConfigPublic, JobProgress, PhoneLine, Session } from "../../../server/types.ts";
import { api } from "../api.ts";
import { errMsg, LEVEL_LABEL, ROUND_LABEL } from "../util.ts";
import Callout from "../components/Callout.tsx";
import InfoTip from "../components/InfoTip.tsx";
import Page from "../components/Page.tsx";
import PageHeader from "../components/PageHeader.tsx";
import Pill from "../components/Pill.tsx";
import { hrefs } from "../shell/routes.ts";
import { ProcessingView } from "./postcall/PostCall.tsx";
import ModeCards from "./prepare/ModeCards.tsx";
import { paceName } from "./setup/summaries.ts";
import PlanHero from "./prepare/PlanHero.tsx";
import PlanPeek from "./prepare/PlanPeek.tsx";
import "./prepare/prepare.css";
import PayReadyNote from "./prepare/PayReadyNote.tsx";

/** "call" is the outbound mode; its card needs MY_PHONE_NUMBER (config.phone_enabled). */
export type PracticeMode = "web" | "call" | "call_in";

export default function Prepare(props: {
  session: Session;
  config: AppConfigPublic | null;
  job?: JobProgress | null;
  onChoose: (m: PracticeMode) => void;
  onChanged: () => void;
}) {
  const { session: s } = props;
  const [err, setErr] = useState<string | null>(null);
  const [line, setLine] = useState<PhoneLine | null>(null);

  // A draft never got its plan started (e.g. the tab was closed); start it.
  useEffect(() => {
    if (s.status === "draft") api.startPlan(s.id).then(props.onChanged).catch((e) => setErr(errMsg(e)));
  }, [s.id, s.status]);

  useEffect(() => {
    if (s.status !== "ready") return;
    let alive = true;
    api.phoneLine().then((l) => { if (alive) setLine(l); }).catch(() => { /* card still works; CallIn shows the error */ });
    return () => { alive = false; };
  }, [s.id, s.status]);

  if (s.status !== "ready" || !s.plan_summary) {
    return (
      <Page width="narrow">
        <ProcessingView bare session={s} job={props.job ?? null} phase="planning" />
        {err && <Callout tone="danger" role="alert" className="pp-err">{err}</Callout>}
      </Page>
    );
  }

  const i = s.input;
  const lastDropped = s.call_in?.state === "ended" && s.call_in.message;

  return (
    <Page width="narrow" className="pp">
      <PageHeader
        back={{ label: "Sessions", href: hrefs.list() }}
        title={s.title}
        info={i.round === "ai_screen" ? (
          <InfoTip label="About this interviewer">
            This interviewer is an AI screener. It will ask you to confirm the job's must-haves and then check fit.
          </InfoTip>
        ) : undefined}
        meta={
          <>
            <Pill>{ROUND_LABEL[i.round] ?? i.round}</Pill>
            {i.target_level && <Pill>{LEVEL_LABEL[i.target_level] ?? i.target_level} bar</Pill>}
            <Pill>{i.difficulty[0].toUpperCase() + i.difficulty.slice(1)}</Pill>
            <Pill>{i.length_min} min</Pill>
            {paceName(i.pace) && <Pill>{paceName(i.pace)}</Pill>}
            {i.follow_up_of && <span className="muted small">Follow-up</span>}
          </>
        }
      />
      <PlanHero session={s} />
      <ModeCards
        session={s} line={line} onChoose={props.onChoose}
        phoneEnabled={props.config?.phone_enabled ?? false} phoneHint={props.config?.phone_hint ?? null}
      />
      {lastDropped && <p className="muted small pp-dropped">Last phone attempt: {s.call_in!.message}</p>}
      {err && <Callout tone="danger" role="alert" className="pp-err">{err}</Callout>}
      <PlanPeek sessionId={s.id} />
      <PayReadyNote input={s.input} />
    </Page>
  );
}
