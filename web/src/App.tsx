import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionDetail, AppConfigPublic } from "../../server/types.ts";
import { api } from "./api.ts";
import { errMsg } from "./util.ts";
import AppShell from "./shell/AppShell.tsx";
import { markSeen } from "./shell/attention.ts";
import { pushRecent } from "./shell/CommandMenu.tsx";
import { hrefs, useRoute } from "./shell/routes.ts";
import { useConfig } from "./shell/useConfig.ts";
import Page from "./components/Page.tsx";
import Callout from "./components/Callout.tsx";
import Skeleton from "./components/Skeleton.tsx";
import Home from "./views/Home.tsx";
import Setup from "./views/Setup.tsx";
import Sessions from "./views/Sessions.tsx";
import Prepare from "./views/Prepare.tsx";
import CallMe from "./views/CallMe.tsx";
import Feedback from "./views/Feedback.tsx";
import Interview from "./views/Interview.tsx";
import CallIn from "./views/CallIn.tsx";
import ProgressView from "./views/Progress.tsx";
import DrillPage from "./views/drill/DrillPage.tsx";
import DrillsView from "./views/Drills.tsx";
import RepPage from "./views/reps/RepPage.tsx";
import DebriefPage from "./views/debrief/DebriefPage.tsx";
import RealPage from "./views/real/RealPage.tsx";
import { ErrorView, ProcessingView, StuckLiveView } from "./views/postcall/PostCall.tsx";

export default function App() {
  const route = useRoute();
  const { config, error } = useConfig();

  return (
    <AppShell route={route} configError={error}>
      {route.name === "home" && <Home />}
      {route.name === "list" && <Sessions />}
      {route.name === "new" && <Setup config={config} />}
      {route.name === "progress" && <ProgressView />}
      {route.name === "drills" && <DrillsView query={route.query} config={config} />}
      {route.name === "session" && <SessionPage key={route.id} id={route.id} config={config} />}
    </AppShell>
  );
}

const POLL_STATUSES = new Set(["draft", "planning", "wrapping_up", "analyzing"]);

function SessionPage({ id, config }: { id: string; config: AppConfigPublic | null }) {
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [chosen, setChosen] = useState<"web" | "call" | "call_in" | null>(null);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const d = await api.getSession(id);
      if (alive.current) { setDetail(d); setErr(null); }
    } catch (e) {
      if (alive.current) setErr(errMsg(e));
    }
  }, [id]);

  useEffect(() => { alive.current = true; load(); return () => { alive.current = false; }; }, [load]);

  const status = detail?.session.status;
  useEffect(() => {
    if (!status || !POLL_STATUSES.has(status)) return;
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [status, load]);

  // One stable element for the live conversation so it never remounts when status flips ready -> live.
  const s0 = detail?.session ?? null;
  const showWeb = !!s0 && (chosen === "web" || (s0.status === "live" && s0.mode === "web"));
  const showCall = !!s0 && (chosen === "call" || (s0.status === "live" && s0.mode === "call_me"));
  const showCallIn = !!s0 && (chosen === "call_in" || s0.call_in?.state === "armed" || (s0.status === "live" && s0.mode === "call_in"));

  const title = s0?.title;
  useEffect(() => {
    if (title) document.title = `${showWeb ? "In call · " : ""}${title} · Interview Practice`;
  }, [title, showWeb]);
  useEffect(() => {
    if (title) pushRecent({ label: `Session: ${title}`, href: hrefs.session(id) });
  }, [title, id]);

  // Opening a finished session of any kind clears it from the attention count (§5.5, gate M3).
  useEffect(() => {
    if (status === "done") markSeen(id);
  }, [status, id]);

  if (!detail) {
    if (err) {
      return (
        <Page width="default">
          <div className="shell-page-error">
            <Callout tone="danger" role="alert">{err}</Callout>
            <a className="btn" href={hrefs.list()}>Sessions</a>
          </div>
        </Page>
      );
    }
    return <SessionSkeleton />;
  }
  const s = detail.session;

  if (showCallIn && !showWeb) {
    return <CallIn session={s} onBack={() => { setChosen(null); load(); }} onEnded={() => { setChosen(null); load(); }} />;
  }
  if (showWeb) {
    return (
      <Interview session={s} config={config} onFinished={() => { void load().then(() => setChosen(null)); }} onLeave={s.status === "ready" ? () => setChosen(null) : undefined} />
    );
  }
  if (showCall) {
    return <CallMe session={s} onDone={() => { setChosen(null); load(); }} />;
  }

  if (s.real && (s.status === "needs_input" || ((s.status === "analyzing" || s.status === "error") && !detail.feedback && !detail.feedback_markdown))) return <RealPage detail={detail} onChanged={load} />;
  if (s.debrief) return <DebriefPage detail={detail} config={config} onChoose={setChosen} onChanged={load} />;
  if (s.drill) return <DrillPage detail={detail} config={config} onChoose={setChosen} onChanged={load} />;
  if (s.rep) return <RepPage detail={detail} config={config} onChoose={setChosen} onChanged={load} />;

  switch (s.status) {
    case "draft":
    case "planning":
    case "ready":
      return <Prepare session={s} config={config} job={detail.job ?? null} onChoose={setChosen} onChanged={load} />;
    case "live":
      return <StuckLiveView detail={detail} onChanged={load} />;
    case "wrapping_up":
      return <ProcessingView session={s} job={detail.job ?? null} phase="wrapping_up" />;
    case "analyzing":
      if (detail.feedback || detail.feedback_markdown) return <Feedback detail={detail} onChanged={load} rerun={{ since: s.updated_at }} />;
      return <ProcessingView session={s} job={detail.job ?? null} phase="analyzing" />;
    case "done":
      return <Feedback detail={detail} onChanged={load} />;
    case "error":
      if (s.error?.stage === "feedback" && (detail.feedback || detail.feedback_markdown)) return <Feedback detail={detail} onChanged={load} rerunError={s.error.message} />;
      return <ErrorView detail={detail} onChanged={load} />;
    case "needs_input":
      return <RealPage detail={detail} onChanged={load} />;
  }
}

function SessionSkeleton() {
  return (
    <Page width="default">
      <div className="shell-skel" aria-busy="true">
        <span className="sr-only" role="status">Loading…</span>
        <div className="shell-skel-block" aria-hidden="true">
          <Skeleton shape="line" width="90px" />
          <Skeleton shape="header" />
          <Skeleton shape="line" width="220px" />
        </div>
        <div className="shell-skel-block" aria-hidden="true">
          <Skeleton shape="line" lines={3} />
        </div>
        <div className="shell-skel-block" aria-hidden="true">
          <Skeleton shape="line" lines={2} />
        </div>
      </div>
    </Page>
  );
}
