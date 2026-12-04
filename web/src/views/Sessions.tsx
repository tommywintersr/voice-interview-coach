// Sessions (`#/sessions`; ui-overhaul.md §7.1, P7; real-interview-lessons.md G9). Two line tabs: Practice · Real
// interviews (`tab=`, remembered; `debrief=1` selects Real). The Debrief button is in the Real tab's header only.
// Toolbar: Practice has kind FilterChips (`kind=` in the hash, remembered); both tabs get search and the status
// Filter popover once there are more than FILTER_MIN_SESSIONS. Day groups of divider rows linking to each session.
import { Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SessionListItem } from "../../../server/types.ts";
import { api } from "../api.ts";
import Callout from "../components/Callout.tsx";
import FilterChips, { AppliedChips } from "../components/FilterChips.tsx";
import Page from "../components/Page.tsx";
import PageHeader from "../components/PageHeader.tsx";
import Skeleton from "../components/Skeleton.tsx";
import Tabs, { TabPanel } from "../components/Tabs.tsx";
import Toolbar from "../components/Toolbar.tsx";
import { needsReview, readSeen, readSince, SEEN_EVENT } from "../shell/attention.ts";
import { hashQuery, replaceHashParam, useHashParam } from "../shell/routes.ts";
import { errMsg } from "../util.ts";
import DebriefStart, { DebriefButton } from "./debrief/DebriefStart.tsx";
import RealStart, { RealButton } from "./real/RealStart.tsx";
import SessionFilters, { statusLabel } from "./sessions/SessionFilters.tsx";
import SessionsList from "./sessions/SessionsList.tsx";
import { countByKind, FILTER_MIN_SESSIONS, KIND_FILTERS, KIND_LABEL, needsPoll, sectionOf, STATUS_FILTERS } from "./sessions/derive.ts";
import type { KindFilter, SessionSection, StatusFilter } from "./sessions/derive.ts";
import "./sessions/sessions.css";

const SECTION_TABS = ["practice", "real"] as const;
type SectionTab = typeof SECTION_TABS[number];
const POLL_MS = 4000;
const Q_MAX = 100;

export default function Sessions() {
  const [items, setItems] = useState<SessionListItem[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [kind, setKind] = useHashParam<KindFilter>("kind", KIND_FILTERS, "all", { persistKey: "app.sessions.kind" });
  const [status, setStatus] = useHashParam<StatusFilter>("status", STATUS_FILTERS, "all", { persistKey: "app.sessions.status" });
  const [debrief, setDebrief] = useHashParam<"0" | "1">("debrief", ["0", "1"], "0");
  const [add, setAdd] = useHashParam<"0" | "1">("add", ["0", "1"], "0");
  const [tabParam, setTabParam] = useHashParam<SectionTab>("tab", SECTION_TABS, "practice", { persistKey: "app.sessions.tab" });
  // Search text lives in the URL only, never remembered (R14).
  const [query, setQueryState] = useState(() => (hashQuery().get("q") ?? "").slice(0, Q_MAX));
  const setQuery = useCallback((q: string) => {
    const v = q.slice(0, Q_MAX);
    setQueryState(v);
    replaceHashParam("q", v.trim() ? v : null);
  }, []);
  useEffect(() => {
    const on = () => setQueryState((hashQuery().get("q") ?? "").slice(0, Q_MAX));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  const [seenTick, setSeenTick] = useState(0);
  useEffect(() => {
    const bump = () => setSeenTick((n) => n + 1);
    window.addEventListener(SEEN_EVENT, bump);
    window.addEventListener("storage", bump);
    return () => { window.removeEventListener(SEEN_EVENT, bump); window.removeEventListener("storage", bump); };
  }, []);
  const isReview = useMemo(() => {
    void seenTick;
    const seen = readSeen();
    const since = readSince();
    const now = Date.now();
    return (i: SessionListItem) => needsReview(i, seen, since, now);
  }, [seenTick, items]);

  const alive = useRef(true);
  const load = useCallback(async () => {
    try {
      const list = await api.listSessions();
      if (alive.current) { setItems(list); setErr(null); }
    } catch (e) {
      if (alive.current) setErr(errMsg(e)); // keep the last list
    }
  }, []);

  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; }; }, [load]);

  // Poll every 4 s while something is running; paused while the tab is hidden; stops when nothing is.
  const polling = needsPoll(items);
  useEffect(() => {
    if (!polling) return;
    const tick = () => { if (!document.hidden) void load(); };
    const t = setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", tick); };
  }, [polling, load]);

  // ?debrief=1 and ?add=1 always land on the Real tab.
  const onReal = debrief === "1" || add === "1";
  const tab: SectionTab = onReal ? "real" : tabParam;
  useEffect(() => { if (onReal && tabParam !== "real") setTabParam("real"); }, [onReal, tabParam, setTabParam]);
  const closeAdd = () => setAdd("0");
  const section: SessionSection = tab;
  const practiceN = useMemo(() => (items ?? []).filter((i) => sectionOf(i) === "practice").length, [items]);
  const realN = useMemo(() => (items ?? []).filter((i) => sectionOf(i) === "real").length, [items]);
  const total = section === "real" ? realN : practiceN;
  const filtersOn = total > FILTER_MIN_SESSIONS;
  const counts = useMemo(() => countByKind(items ?? [], isReview), [items, isReview]);
  const tabItems = useMemo(() => (items ?? []).filter((i) => sectionOf(i) === section), [items, section]);
  const clear = () => { setQuery(""); setStatus("all"); setKind("all"); };
  const selectTab = (t: SectionTab) => { setTabParam(t); if (t === "practice") { if (debrief === "1") setDebrief("0"); if (add === "1") closeAdd(); } };

  const header = (
    <PageHeader
      title="Sessions"
      subtitle={items && total > 0 ? (section === "real" ? `${total} real interview${total === 1 ? "" : "s"}` : `${total} session${total === 1 ? "" : "s"}`) : undefined}
      actions={section === "real" ? (
        <>
          <RealButton open={add === "1"} onToggle={() => { if (add === "1") closeAdd(); else { setDebrief("0"); setAdd("1"); } }} />
          <DebriefButton open={debrief === "1"} onToggle={() => { if (debrief === "1") setDebrief("0"); else { if (add === "1") closeAdd(); setDebrief("1"); } }} />
        </>
      ) : undefined}
    />
  );

  return (
    <Page width="default" header={header} className="ss-root">
      <DebriefStart open={debrief === "1"} onClose={() => setDebrief("0")} />
      <RealStart open={add === "1"} onClose={closeAdd} />
      {err && <Callout tone="danger" role="alert" className="ss-note">{err}</Callout>}
      {!items ? (
        !err && (
          <div className="ss-skel" aria-busy="true" aria-label="Loading sessions">
            <Skeleton shape="line" width="50%" />
            {[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} shape="row" />)}
          </div>
        )
      ) : (
        <>
          <Tabs
            tabs={[
              { key: "practice" as const, label: "Practice", count: practiceN || null, srCount: `${practiceN} session${practiceN === 1 ? "" : "s"}` },
              { key: "real" as const, label: "Real interviews", count: realN || null, srCount: `${realN} real interview${realN === 1 ? "" : "s"}` },
            ]}
            active={tab} onSelect={selectTab} idBase="ss" label="Session sections" className="ss-tabs"
          />
          <TabPanel idBase="ss" k={tab} active={tab}>
          {total > 0 && (section === "practice" || filtersOn) && (
            <Toolbar
              label="Filter sessions"
              below={filtersOn && status !== "all"
                ? <AppliedChips chips={[{ key: "status", label: `Status: ${statusLabel(status)}` }]} onRemove={() => setStatus("all")} />
                : undefined}
            >
              {section === "practice" && (
                <FilterChips<KindFilter>
                  label="Kind"
                  value={kind}
                  onChange={(k) => setKind(k ?? "all")}
                  options={KIND_FILTERS.map((k) => ({
                    key: k, label: KIND_LABEL[k], count: counts[k],
                    srCount: k === "review" ? `${counts[k]} to review` : `${counts[k]} session${counts[k] === 1 ? "" : "s"}`,
                  }))}
                />
              )}
              {filtersOn && (
                <>
                  <span className="ss-search">
                    <Search size={16} aria-hidden="true" />
                    <input type="search" aria-label="Search sessions" placeholder="Search sessions" value={query} onChange={(e) => setQuery(e.target.value)} />
                  </span>
                  <SessionFilters items={tabItems} status={status} onStatus={setStatus} />
                </>
              )}
            </Toolbar>
          )}
          <SessionsList
            items={items}
            section={section}
            now={new Date()}
            query={filtersOn ? query : ""}
            status={filtersOn ? status : "all"}
            kind={kind}
            isReview={isReview}
            onClearFilters={clear}
            onDebrief={() => setDebrief("1")}
            onAddReal={() => { setDebrief("0"); setAdd("1"); }}
          />
          </TabPanel>
        </>
      )}
    </Page>
  );
}
