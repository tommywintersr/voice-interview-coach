// Progress (ui-overhaul.md §7.7; R2, R7, R8, R9, R10, R11, R13). Header with an InfoTip, the job select in a toolbar,
// up to four stat tiles, then line tabs: Competencies (matrix, Drills, next-step card) · Delivery · Outcomes · Stories.
import { useCallback, useEffect, useMemo, useState } from "react";
import { BarChart3, RotateCcw } from "lucide-react";
import type { ProgressPayload, RepOverview } from "../../../server/types.ts";
import { api } from "../api.ts";
import { errMsg } from "../util.ts";
import Callout from "../components/Callout.tsx";
import EmptyState from "../components/EmptyState.tsx";
import InfoTip from "../components/InfoTip.tsx";
import Page from "../components/Page.tsx";
import PageHeader from "../components/PageHeader.tsx";
import Skeleton from "../components/Skeleton.tsx";
import { Meter, MiniBars } from "../components/stats/MiniCharts.tsx";
import { sessionMinutes, weeklyCounts } from "../components/stats/series.ts";
import StatTile from "../components/stats/StatTile.tsx";
import SegmentedControl from "../components/SegmentedControl.tsx";
import Tabs, { TabPanel } from "../components/Tabs.tsx";
import Toolbar from "../components/Toolbar.tsx";
import { hrefs, useHashParam } from "../shell/routes.ts";
import { countedSessions, filterByJob, monthDay, plural } from "./progress/derive.ts";
import { fmtRecorded, REAL_TABS, realReady, recordedMinutes, VIEWS } from "./progress/real.ts";
import type { ProgressMode, RealTabKey } from "./progress/real.ts";
import { RealEmpty, RepeatedQuestions } from "./progress/RealSections.tsx";
import { Competencies, CountingNote, Delivery, Outcomes, Stories } from "./progress/sections.tsx";
import "./progress.css";
import "./progress/real.css";

const TABS = ["competencies", "delivery", "outcomes", "stories"] as const;
type TabKey = typeof TABS[number] | RealTabKey;
const tabHref = (k: TabKey, view: ProgressMode) => `${hrefs.progress()}?tab=${k}${view === "real" ? "&view=real" : ""}`;
const VIEW_OPTIONS = [{ value: "practice" as const, label: "Practice" }, { value: "real" as const, label: "Real" }];

export default function ProgressView() {
  // G27: Practice · Real above the toolbar. `view` is in the hash (`?view=real`) and remembered.
  const [view, setView] = useHashParam<ProgressMode>("view", VIEWS, "practice", { persistKey: "progress:view" });
  const isReal = view === "real";
  const [loaded, setLoaded] = useState<{ view: ProgressMode; payload: ProgressPayload } | null>(null);
  const payload = loaded && loaded.view === view ? loaded.payload : null;
  const [err, setErr] = useState<string | null>(null);
  const [demo, setDemo] = useState(false);
  // Drills overview for the next-step card and the Drills section. A failure is ignored: Progress renders without it.
  const [reps, setReps] = useState<RepOverview | null>(null);
  useEffect(() => {
    let live = true;
    api.reps().then((r) => { if (live) setReps(r); }).catch(() => { /* optional */ });
    return () => { live = false; };
  }, []);

  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => { setErr(null); setLoaded(null); setAttempt((n) => n + 1); }, []);

  useEffect(() => {
    let live = true;
    setErr(null);
    const done = (p: ProgressPayload) => { if (live) setLoaded({ view, payload: p }); };
    const fail = (e: unknown) => { if (live) setErr(errMsg(e)); };
    // Dev-only preview of the n >= 3 paths. Keep the condition written exactly like this so the
    // production build drops the demo chunk.
    if (view === "practice" && import.meta.env.DEV && new URLSearchParams(location.search).get("progress_demo") === "1") {
      import("./progress/demoPayload.ts").then((m) => { if (live) setDemo(true); done(m.demoPayload); }).catch(fail);
    } else {
      setDemo(false);
      (view === "real" ? api.progress("real") : api.progress()).then(done).catch(fail);
    }
    return () => { live = false; };
  }, [attempt, view]);

  // The job select is only worth showing when at least 2 jobs have a counted session.
  const jobsWithCounted = payload ? payload.jobs.filter((j) => payload.sessions.some((s) => s.job_key === j.key && s.enough_signal)) : [];
  const showFilter = jobsWithCounted.length >= 2;
  const [job, setJob] = useHashParam<string>("job", showFilter && payload ? ["", ...payload.jobs.map((j) => j.key)] : [""], "", { persistKey: "progress:job" });
  const [tab, setTab] = useHashParam<TabKey>("tab", isReal ? REAL_TABS : TABS, "competencies", { persistKey: isReal ? "progress:tab:real" : "progress:tab" });

  const data = useMemo(() => (payload ? filterByJob(payload, job || null) : null), [payload, job]);

  const switcher = (
    <SegmentedControl className="pg-view" label="Progress view" value={view} onChange={setView} options={VIEW_OPTIONS} />
  );

  if (err) {
    return (
      <Page>
        <PageHeader title="Progress" />
        {switcher}
        <Callout tone="danger" role="alert" title="Progress did not load">
          {err}
          <div className="pg-retry"><button type="button" className="btn btn-sm" onClick={retry}><RotateCcw size={16} aria-hidden="true" /> Retry</button></div>
        </Callout>
      </Page>
    );
  }
  if (!payload || !data) {
    return (
      <Page>
        <PageHeader title="Progress" />
        {switcher}
        <div className="pg-skel" aria-busy="true">
          <span className="sr-only" role="status">Loading…</span>
          <div className="pg-skel-tiles"><Skeleton shape="tile" /><Skeleton shape="tile" /><Skeleton shape="tile" /><Skeleton shape="tile" /></div>
          <Skeleton shape="row" /><Skeleton shape="row" /><Skeleton shape="row" />
        </div>
      </Page>
    );
  }

  // G27: under 3 real interviews with enough signal the Real view is an empty state, not a callout (R5).
  if (isReal && !realReady(payload.sessions)) {
    return (
      <Page>
        <PageHeader title="Progress" />
        {switcher}
        <RealEmpty sessions={payload.sessions} />
      </Page>
    );
  }

  if (payload.sessions.length === 0) {
    return (
      <Page>
        <PageHeader title="Progress" />
        {switcher}
        <EmptyState icon={BarChart3} title="No finished sessions yet"
          action={<a className="btn" href={hrefs.newInterview()}>Start practice</a>}>
          Progress fills in after your first interview.
        </EmptyState>
      </Page>
    );
  }

  const counted = countedSessions(data.sessions);
  const allCounted = countedSessions(payload.sessions);
  const minutes = isReal ? recordedMinutes(data.sessions) : Math.round(data.sessions.reduce((n, s) => n + (s.delivery?.call_minutes ?? 0), 0));
  const last = data.sessions[data.sessions.length - 1];
  const lastMinutes = last?.delivery?.call_minutes != null ? Math.round(last.delivery.call_minutes) : null;
  const weekBars = weeklyCounts(data.sessions.map((s) => s.created_at), new Date());
  const minuteBars = sessionMinutes(data.sessions);
  const shortCount = data.sessions.length - counted.length;
  const reused = data.stories.filter((s) => s.session_count >= 2).length;
  const otherJobsCount = !!job && counted.length === 0 && allCounted.length > 0;
  const noun = isReal ? "real interview" : "session";

  const info = (
    <InfoTip label="How this is counted">
      {isReal
        ? <p>Only interviews you uploaded as recordings, counted apart from practice. Small numbers move around, so read patterns across interviews rather than single values. Uploaded recordings carry no um/uh counts.</p>
        : <p>A practice diary, not a measurement. Small numbers move around, so read patterns across sessions rather than single values.</p>}
      {counted.length === 1 && <p>One full session so far. Treat this as a baseline, not a trend: comparisons start to mean something from the third session.</p>}
      {counted.length === 2 && <p>Two full sessions so far. Comparisons start to mean something from the third.</p>}
      {!isReal && shortCount > 0 && counted.length > 0 && <p>{plural(shortCount, "short session")} listed under Outcomes, not counted elsewhere.</p>}
      <CountingNote />
    </InfoTip>
  );

  const observed = counted.filter((s) => s.tagged).length > 0
    ? data.competencies.filter((c) => counted.some((s) => s.competencies.some((o) => o.id === c.id))).length
    : 0;
  const repeatedCount = (data.repeated_questions ?? []).filter((q) => q.count >= 2).length;
  const baseTabs = [
    { key: "competencies" as const, label: "Competencies", count: observed || null, srCount: `${observed} observed` },
    { key: "delivery" as const, label: "Delivery", count: counted.length || null, srCount: plural(counted.length, "session") },
  ];
  const storiesTab = { key: "stories" as const, label: "Stories", count: data.stories.length || null, srCount: plural(data.stories.length, "story", "stories") };
  const tabs: Array<{ key: TabKey; label: string; count: number | null; srCount: string }> = isReal
    ? [...baseTabs, storiesTab, { key: "repeated" as const, label: "Repeated questions", count: repeatedCount || null, srCount: plural(repeatedCount, "question") }]
    : [...baseTabs, { key: "outcomes" as const, label: "Outcomes", count: data.sessions.length, srCount: plural(data.sessions.length, "session") }, storiesTab];

  return (
    <Page>
      <PageHeader title="Progress" info={info} subtitle={last ? `${isReal ? "Last real interview" : "Last practice"} ${monthDay(last.created_at)}` : undefined} />
      {switcher}
      {demo
        ? <Callout tone="warning" role="status" className="pg-callout">Demo data. Invented sessions for previewing the charts; nothing here is yours.</Callout>
        : counted.length === 0 && (
          <Callout tone="info" className="pg-callout">
            None of {job ? "this job's" : "your"} sessions had enough answers to count yet (at least 3 answers and 150 words). Finish a full interview to fill this in.
            {otherJobsCount && <> Other jobs have counted sessions: choose &ldquo;All jobs&rdquo;.</>}
          </Callout>
        )}

      {showFilter && (
        <Toolbar label="Filter progress">
          <div className="pg-filter">
            <label htmlFor="pg-job">Job</label>
            <select id="pg-job" value={job} onChange={(e) => setJob(e.target.value)}>
              <option value="">All jobs ({payload.sessions.length})</option>
              {payload.jobs.map((j) => (
                <option key={j.key} value={j.key}>{j.label} ({payload.sessions.filter((s) => s.job_key === j.key).length})</option>
              ))}
            </select>
          </div>
        </Toolbar>
      )}

      <dl className="st-grid pg-tiles" aria-label={isReal ? "Real interview summary" : "Practice summary"}>
        <StatTile label={isReal ? "Real interviews" : "Sessions"} value={data.sessions.length} href={isReal ? hrefs.list("tab=real") : hrefs.list()}
          caption={shortCount > 0 ? `${shortCount} too short to count` : undefined}
          chart={weekBars.some((p) => p.value > 0) ? <MiniBars points={weekBars} label={`Finished ${noun}s per week, last 8 weeks: ${weekBars.map((p) => p.value).join(", ")}`} /> : undefined} />
        <StatTile label="With enough signal" value={counted.length} href={tabHref("competencies", view)}
          caption={`of ${plural(data.sessions.length, noun)}`}
          chart={data.sessions.length > 0 ? <Meter value={counted.length} max={data.sessions.length} label={`${counted.length} of ${plural(data.sessions.length, noun)} had enough signal`} /> : undefined} />
        <StatTile label={isReal ? "Recorded time" : "Practice time"} value={minutes > 0 ? <>{isReal ? fmtRecorded(minutes) : `${minutes} min`}</> : null}
          empty={{ text: "None", why: isReal ? "No recording length saved" : "No call time recorded" }}
          compare={lastMinutes != null && data.sessions.length > 1 ? `last ${isReal ? "interview" : "session"}: ${lastMinutes} min` : undefined}
          chart={minuteBars.length > 1 ? <MiniBars points={minuteBars} label={`Minutes per ${noun}, latest ${minuteBars.length}: ${minuteBars.map((p) => p.value).join(", ")}`} /> : undefined} />
        <StatTile label="Stories" value={data.stories.length > 0 ? data.stories.length : null} href={tabHref("stories", view)}
          empty={{ text: "None", why: "No story found in the notes yet" }}
          caption={reused > 0 ? `${reused} used in 2 or more ${noun}s` : "none reused yet"}
          chart={data.stories.length > 0 ? <Meter value={reused} max={data.stories.length} label={`${reused} of ${plural(data.stories.length, "story", "stories")} used in 2 or more ${noun}s`} /> : undefined} />
      </dl>

      <Tabs tabs={tabs} active={tab} onSelect={setTab} idBase="pg" label="Progress sections" className="pg-tabs" />
      <TabPanel idBase="pg" k="competencies" active={tab}><Competencies data={data} counted={counted} reps={isReal ? null : reps} /></TabPanel>
      <TabPanel idBase="pg" k="delivery" active={tab}><Delivery counted={counted} real={isReal} /></TabPanel>
      {isReal
        ? <TabPanel idBase="pg" k="repeated" active={tab}><RepeatedQuestions data={data} /></TabPanel>
        : <TabPanel idBase="pg" k="outcomes" active={tab}><Outcomes sessions={data.sessions} /></TabPanel>}
      <TabPanel idBase="pg" k="stories" active={tab}><Stories data={data} /></TabPanel>
    </Page>
  );
}
