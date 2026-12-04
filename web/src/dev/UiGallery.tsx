// Dev-only UI gallery (/?gallery=1[&theme=light|dark]): every kit component (docs/plans/ui-overhaul.md §4) in the
// current theme; switch light/dark with the bar or ?theme=. Kit components only: no imports from views/ or shell/
// (gate M18). Invented data from ./fixtures.ts; nothing here calls the API.
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Copy, Download, FileText, Filter, Inbox, Mic, Play, Printer, RotateCcw, Trash2 } from "lucide-react";
import Callout from "../components/Callout.tsx";
import Card from "../components/Card.tsx";
import Collapsible from "../components/Collapsible.tsx";
import CompareView from "../components/CompareView.tsx";
import DataTable from "../components/DataTable.tsx";
import type { DataColumn, SortDir } from "../components/DataTable.tsx";
import DetailsRail, { DetailsToggle } from "../components/DetailsRail.tsx";
import EmptyState from "../components/EmptyState.tsx";
import FilterChips, { AppliedChips } from "../components/FilterChips.tsx";
import InfoTip from "../components/InfoTip.tsx";
import ListRow, { ListRows } from "../components/ListRow.tsx";
import Menu from "../components/Menu.tsx";
import type { MenuItem } from "../components/Menu.tsx";
import NextStepCard from "../components/NextStepCard.tsx";
import Page from "../components/Page.tsx";
import PageHeader from "../components/PageHeader.tsx";
import Pagination from "../components/Pagination.tsx";
import Pill, { StatusPill } from "../components/Pill.tsx";
import Popover from "../components/Popover.tsx";
import Section from "../components/Section.tsx";
import SegmentedControl from "../components/SegmentedControl.tsx";
import Sheet from "../components/Sheet.tsx";
import Skeleton from "../components/Skeleton.tsx";
import StageProgress from "../components/StageProgress.tsx";
import StatTile from "../components/stats/StatTile.tsx";
import type { Status } from "../components/status.ts";
import Tabs, { TabPanel } from "../components/Tabs.tsx";
import { ToastProvider, useToast } from "../components/Toast.tsx";
import Toolbar from "../components/Toolbar.tsx";
import { COMPARE_ROWS, JOBS, RAIL_FACTS, SESSIONS, STEPS_ACTIVE, STEPS_DONE, STEPS_ERROR, STEPS_PENDING } from "./fixtures.ts";
import type { GalleryJob, GalleryKind, GallerySession, GalleryRating } from "./fixtures.ts";

function Block({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="gal-block" aria-labelledby={`${id}-h`}>
      <h2 className="gal-h" id={`${id}-h`}>{title}</h2>
      {children}
    </section>
  );
}
const Sub = ({ children }: { children: ReactNode }) => <p className="gal-sub">{children}</p>;

const RATING_STATUS: Record<GalleryRating, Status> = { Strong: "good", Mixed: "watch", Weak: "neutral" };
const OUTCOME_STATUS: Record<NonNullable<GallerySession["outcome"]>, { status: Status; label: string }> = {
  would_advance: { status: "good", label: "Would advance" },
  borderline: { status: "watch", label: "Borderline" },
  would_not_advance: { status: "problem", label: "Would not advance" },
};

function sessionPill(s: GallerySession) {
  switch (s.state) {
    case "done": return s.outcome
      ? <StatusPill status={OUTCOME_STATUS[s.outcome].status}>{OUTCOME_STATUS[s.outcome].label}</StatusPill>
      : <StatusPill status="good">Notes ready</StatusPill>;
    case "analyzing": return <StatusPill status="neutral" lead="spinner">Writing notes</StatusPill>;
    case "ready": return <StatusPill status="neutral" bold>Ready</StatusPill>;
    case "live": return <StatusPill status="good" lead="dot">Live</StatusPill>;
    case "error": return <StatusPill status="problem">Error</StatusPill>;
    default: return <StatusPill status="neutral">Draft</StatusPill>;
  }
}

// ---------- object page: Page + PageHeader(object) + DetailsRail + Tabs + Section + NextStepCard ----------
type NoteTab = "summary" | "answers" | "delivery" | "recording";
const NOTE_TABS: Array<{ key: NoteTab; label: string; count?: number; srCount?: string }> = [
  { key: "summary", label: "Summary" },
  { key: "answers", label: "Answers", count: 9, srCount: "9 answers" },
  { key: "delivery", label: "Delivery" },
  { key: "recording", label: "Recording" },
];

function ObjectPageDemo({ menuItems }: { menuItems: MenuItem[] }) {
  const [tab, setTab] = useState<NoteTab>("summary");
  const toast = useToast();
  const railKey = "gallery.rail";
  const header = (
    <PageHeader
      size="object"
      back={{ label: "Sessions", href: "#/sessions" }}
      title="Northwind Labs · Senior PM · Hiring manager interview"
      info={<InfoTip label="What this page shows">The notes one model wrote after the call. Nothing here is a score.</InfoTip>}
      meta={<><span>Hiring manager</span><span>27 Nov</span><span>18 min</span><StatusPill status="good">Would advance</StatusPill></>}
      actions={<>
        <a className="btn" href="#/sessions">Practise again</a>
        <DetailsToggle persistKey={railKey} />
        <Menu label="More actions" items={menuItems} />
      </>}
      tabs={<Tabs<NoteTab> idBase="gal-notes" label="Notes" tabs={NOTE_TABS} active={tab} onSelect={setTab} />}
    />
  );
  const rail = (
    <DetailsRail persistKey={railKey} facts={RAIL_FACTS} collapsed={tab === "recording"}>
      <p className="gal-muted">The Phonic clean-up line and other housekeeping go here.</p>
    </DetailsRail>
  );
  return (
    <Page width="wide" header={header} rail={rail}>
      <TabPanel idBase="gal-notes" k="summary" active={tab}>
        <Section id="gal-start" title="Start here" info={<InfoTip label="How this is chosen">One thing that went well and the top two fixes.</InfoTip>}>
          <p className="gal-p">You opened with the outcome, which kept the story short. Next time, name the trade-off before the result.</p>
        </Section>
        <Section id="gal-level" title="Level read" divider actions={<button type="button" className="btn btn-sm">Copy</button>}>
          <p className="gal-p">Reads as senior; the target was senior. Two answers ran past 2:30.</p>
        </Section>
        <NextStepCard
          title="Re-take your weakest answer"
          reason="“Tell me about a time you disagreed” ran 3:10 and buried the decision."
          action={<button type="button" className="btn btn-primary" onClick={() => toast("Starting a re-take (gallery only)")}>Re-take this answer</button>}
        />
      </TabPanel>
      <TabPanel idBase="gal-notes" k="answers" active={tab}><p className="gal-p">Answers tab: ListRows open the answer Sheet.</p></TabPanel>
      <TabPanel idBase="gal-notes" k="delivery" active={tab}><p className="gal-p">Delivery tab.</p></TabPanel>
      <TabPanel idBase="gal-notes" k="recording" active={tab}><p className="gal-p">Recording tab: the rail is collapsed here (the Details button can still open it for now).</p></TabPanel>
    </Page>
  );
}

// ---------- list page: Toolbar + SegmentedControl + search + Filter popover + AppliedChips + DataTable + Pagination ----------
type View = "act" | "applied" | "all" | "rejected";
type JobSort = "rank" | "added" | "practice";
const PAGE_SIZE = 50;
const isRejected = (j: GalleryJob) => j.status === "Archived" || j.status === "Stalled";
const isApplied = (j: GalleryJob) => j.status !== null && !isRejected(j);
const VIEW_FILTER: Record<View, (j: GalleryJob) => boolean> = {
  act: (j) => !isRejected(j) && (j.status !== null || j.rating === "Strong"),
  applied: isApplied,
  all: () => true,
  rejected: isRejected,
};

function ListPageDemo({ onOpen, openId }: { onOpen: (j: GalleryJob) => void; openId: string | null }) {
  const [view, setView] = useState<View>("act");
  const [q, setQ] = useState("");
  const [ratings, setRatings] = useState<GalleryRating[]>([]);
  const [sort, setSort] = useState<{ key: JobSort; dir: SortDir }>({ key: "rank", dir: "asc" });
  const [page, setPage] = useState(1);

  const counts = useMemo(() => Object.fromEntries((Object.keys(VIEW_FILTER) as View[]).map((v) => [v, JOBS.filter(VIEW_FILTER[v]).length])) as Record<View, number>, []);
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const out = JOBS.filter(VIEW_FILTER[view])
      .filter((j) => ratings.length === 0 || ratings.includes(j.rating))
      .filter((j) => !needle || `${j.company} ${j.role}`.toLowerCase().includes(needle));
    const dir = sort.dir === "asc" ? 1 : -1;
    if (sort.key === "added") out.sort((a, b) => a.added.localeCompare(b.added) * dir);
    else if (sort.key === "practice") out.sort((a, b) => (a.practised - b.practised) * dir);
    else if (dir < 0) out.reverse();
    return out;
  }, [view, q, ratings, sort]);
  useEffect(() => { setPage(1); }, [view, q, ratings, sort]);
  const shown = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const onSort = (key: JobSort) => setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "rank" ? "asc" : "desc" }));
  const toggleRating = (v: GalleryRating) => setRatings((cur) => (cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v]));

  const columns: DataColumn<GalleryJob, JobSort>[] = [
    { key: "company", label: "Company · Role", primary: true, render: (j) => <span title={`${j.company} · ${j.role}`}>{j.company} · <span className="gal-muted">{j.role}</span></span> },
    { key: "rating", label: "Rating", sortKey: "rank", render: (j) => <StatusPill status={RATING_STATUS[j.rating]} size="sm">{j.rating}</StatusPill> },
    { key: "status", label: "Status", render: (j) => j.status ?? <span className="gal-muted">Not started</span> },
    { key: "added", label: "Added", sortKey: "added", render: (j) => j.added },
    { key: "practised", label: "Practised", sortKey: "practice", align: "end", render: (j) => j.practised },
    {
      key: "actions", label: "", srLabel: "Actions", width: "88px",
      render: (j) => (
        <span className="gal-row-actions">
          <button type="button" className="kit-icon-btn" aria-label={`Practice ${j.company}`} title="Practice"><Play size={16} strokeWidth={1.75} aria-hidden="true" /></button>
          <Menu label={`More for ${j.company}`} triggerClassName="kit-icon-btn" items={[{ label: "Open full page", icon: FileText, onSelect: () => onOpen(j) }, { label: "Copy link", icon: Copy, onSelect: () => undefined }]} />
        </span>
      ),
    },
  ];

  return (
    <>
      <Toolbar
        label="Filter jobs"
        end={<span className="gal-muted">{rows.length} jobs</span>}
        below={<AppliedChips
          chips={ratings.map((v) => ({ key: v, label: `Rating: ${v}` }))}
          onRemove={(v) => toggleRating(v)} onClear={() => setRatings([])}
        />}
      >
        <SegmentedControl<View>
          label="View" value={view} onChange={setView}
          options={[
            { value: "act", label: "To act on", count: counts.act },
            { value: "applied", label: "In progress", count: counts.applied },
            { value: "all", label: "All", count: counts.all },
            { value: "rejected", label: "Archived", count: counts.rejected },
          ]}
        />
        <input type="search" aria-label="Search jobs" placeholder="Search jobs" value={q} onChange={(e) => setQ(e.target.value)} />
        <Popover label="Filters" trigger={{ className: "btn", children: <><Filter size={16} strokeWidth={1.75} aria-hidden="true" />Filter{ratings.length ? ` (${ratings.length})` : ""}</> }}>
          {(close) => (
            <fieldset className="gal-fieldset">
              <legend className="pop-title">Rating</legend>
              {(["Strong", "Mixed", "Weak"] as GalleryRating[]).map((v) => (
                <label key={v} className="gal-check">
                  <input type="checkbox" checked={ratings.includes(v)} onChange={() => toggleRating(v)} /> {v}
                  <span className="kit-count">{JOBS.filter((j) => j.rating === v).length}</span>
                </label>
              ))}
              <div className="gal-pop-foot"><button type="button" className="btn btn-sm" onClick={close}>Done</button></div>
            </fieldset>
          )}
        </Popover>
      </Toolbar>
      <DataTable<GalleryJob, JobSort>
        caption="Jobs" columns={columns} rows={shown} rowKey={(j) => j.id} sort={sort} onSort={onSort}
        rowHref={(j) => `#/sessions?job=${j.id}`} onRowOpen={onOpen} selectedKey={openId}
        empty={<EmptyState size="inline" icon={Inbox} title="No jobs match." action={<button type="button" className="btn" onClick={() => { setQ(""); setRatings([]); }}>Clear filters</button>} />}
        renderRow={(j) => (
          <ListRow
            key={j.id} onClick={() => onOpen(j)} title={`${j.company} · ${j.role}`} subtitle={j.status ?? "Not started"}
            meta={<StatusPill status={RATING_STATUS[j.rating]} size="sm">{j.rating}</StatusPill>} selected={openId === j.id}
          />
        )}
      />
      <Pagination page={page} pageSize={PAGE_SIZE} total={rows.length} onPage={setPage} noun="jobs" />
    </>
  );
}

// ---------- sessions-like list: FilterChips + ListRows ----------
function SessionsDemo() {
  const [kind, setKind] = useState<GalleryKind | null>("all");
  const k = kind ?? "all";
  const items = SESSIONS.filter((s) => k === "all" || s.kind === k);
  const count = (x: GalleryKind) => (x === "all" ? SESSIONS.length : SESSIONS.filter((s) => s.kind === x).length);
  return (
    <>
      <Toolbar label="Filter sessions">
        <FilterChips<GalleryKind>
          label="Kind" value={k} onChange={setKind}
          options={[
            { key: "all", label: "All" },
            { key: "review", label: "Needs review", count: count("review"), srCount: `${count("review")} to review` },
            { key: "practice", label: "Practice", count: count("practice") },
            { key: "drills", label: "Drills", count: count("drills") },
            { key: "debriefs", label: "Debriefs", count: count("debriefs") },
          ]}
        />
      </Toolbar>
      <ListRows label="Sessions">
        {items.map((s) => (
          <ListRow
            key={s.id} href={`#/session/${s.id}`} title={s.title} indent={s.followUp}
            subtitle={s.followUp ? `Follow-up · ${s.when}` : s.when}
            leading={<Mic size={16} strokeWidth={1.75} aria-hidden="true" />}
            meta={sessionPill(s)}
            trailing={<button type="button" className="kit-icon-btn" aria-label={`Delete ${s.title}`} title="Delete"><Trash2 size={16} strokeWidth={1.75} aria-hidden="true" /></button>}
          />
        ))}
      </ListRows>
      <Sub>FilterChips with removable (pressing the selected chip clears it)</Sub>
      <FilterChips label="Skill" value={null} onChange={() => undefined} removable options={[{ key: "story", label: "Storytelling", count: 4 }, { key: "metrics", label: "Metrics", count: 2 }, { key: "conflict", label: "Conflict", count: 1 }]} />
    </>
  );
}

function ToastButtons() {
  const toast = useToast();
  const [n, setN] = useState(1);
  return (
    <div className="gal-row">
      <button type="button" className="btn" onClick={() => { toast(`Copied as Markdown (${n})`); setN(n + 1); }}>Show a toast</button>
      <button type="button" className="btn" onClick={() => { ["Working…", "Deleted from Phonic.", "Saved.", "Fourth (pushes the oldest out)"].forEach((t) => toast(t)); }}>Show four</button>
    </div>
  );
}

function SegmentedDemo() {
  const [v, setV] = useState("week");
  return <SegmentedControl label="Period" value={v} onChange={setV} options={[{ value: "week", label: "Week" }, { value: "month", label: "Month" }, { value: "all", label: "All time", count: 42 }]} />;
}

function CollapsibleDemo() {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible id="gal-cl" title="Full assessment" open={open} onOpenChange={setOpen}>
      <p className="gal-p">A whole section shown closed by default (R9).</p>
    </Collapsible>
  );
}

function GalleryBody() {
  const params = new URLSearchParams(location.search);
  const [theme, setTheme] = useState<string>(params.get("theme") === "dark" ? "dark" : params.get("theme") === "light" ? "light" : "system");
  useEffect(() => {
    const el = document.documentElement;
    if (theme === "system") delete el.dataset.theme; else el.dataset.theme = theme;
  }, [theme]);
  const toast = useToast();
  const [sheet, setSheet] = useState<null | "right" | "bottom" | "left">(null);
  const [job, setJob] = useState<GalleryJob | null>(null);

  const menuItems: MenuItem[] = [
    { label: "Re-run notes", icon: RotateCcw, onSelect: () => toast("Re-running notes (gallery only)") },
    { label: "Copy as Markdown", icon: Copy, onSelect: () => toast("Copied as Markdown") },
    { label: "Download .md", icon: Download, onSelect: () => toast("Downloaded (gallery only)") },
    { label: "Print", icon: Printer, onSelect: () => undefined, disabled: true },
    { label: "Delete session", icon: Trash2, onSelect: () => toast("Delete asked for confirmation (gallery only)"), danger: true },
  ];

  return (
    <div className="gal">
      <style>{`
        .gal { max-width: 1440px; margin: 0 auto; padding: var(--space-7) var(--gutter) var(--space-10); }
        .gal-top { display: flex; flex-wrap: wrap; gap: var(--space-3); align-items: center; margin: 0 0 var(--space-8); }
        .gal-top strong { font-size: var(--title-md); line-height: var(--lh-title-md); margin-inline-end: var(--space-4); }
        .gal-block { margin: 0 0 var(--space-9); }
        .gal-h { margin: 0 0 var(--space-4); font-size: var(--title-sm); line-height: var(--lh-title-sm); font-weight: var(--weight-semibold); }
        .gal-sub { margin: var(--space-6) 0 var(--space-3); color: var(--text-muted); font-size: var(--text-sm); font-weight: var(--weight-medium); }
        .gal-row { display: flex; flex-wrap: wrap; gap: var(--space-3); align-items: center; }
        .gal-stack { display: flex; flex-direction: column; gap: var(--space-5); }
        .gal-frame { border: 1px dashed var(--border-strong); border-radius: var(--radius); background: var(--bg); overflow: hidden; }
        .gal-pad { padding: var(--space-5); }
        .gal-p { margin: 0 0 var(--space-4); }
        .gal-muted { color: var(--text-muted); }
        .gal-row-actions { display: inline-flex; gap: var(--space-1); }
        .gal-fieldset { border: 0; margin: 0; padding: 0; min-width: 220px; }
        .gal-check { flex-direction: row; align-items: center; gap: var(--space-3); font-weight: var(--weight-regular); min-height: var(--control-h); }
        .gal-pop-foot { display: flex; justify-content: flex-end; margin-top: var(--space-3); }
        .gal-tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: var(--space-4); margin: 0; }
      `}</style>
      <div className="gal-top" role="group" aria-label="Theme">
        <strong>UI gallery</strong>
        {(["system", "light", "dark"] as const).map((t) => (
          <button key={t} type="button" className="btn btn-sm" aria-pressed={theme === t} onClick={() => setTheme(t)}>{t}</button>
        ))}
      </div>

      <Block id="gal-object" title="Object page: Page (wide + rail), PageHeader object, Tabs, TabPanel, DetailsRail, DetailsToggle, Section, InfoTip, Menu, NextStepCard">
        <Sub>The rail is a side column at 1100 px of page width and above (Details toggles it, remembered); below that it is a closed Details disclosure under the header. Collapsed on the Recording tab.</Sub>
        <div className="gal-frame"><ObjectPageDemo menuItems={menuItems} /></div>
      </Block>

      <Block id="gal-list" title="List page: Toolbar, SegmentedControl, search, Filter Popover, AppliedChips, DataTable, Pagination">
        <Sub>Sort by Rating, Added or Practised; a row opens a Sheet; below 768 px the table becomes ListRows. Filter to Weak and search “zzz” for the empty state.</Sub>
        <ListPageDemo onOpen={setJob} openId={job?.id ?? null} />
      </Block>

      <Block id="gal-rows" title="FilterChips and ListRow">
        <SessionsDemo />
        <Sub>Static row, button row and selected row</Sub>
        <ListRows label="Row variants">
          <ListRow title="A static row with no link" subtitle="Plain facts only" meta={<span>3:10</span>} />
          <ListRow onClick={() => toast("Row pressed")} title="A button row" subtitle="Opens a Sheet" meta={<StatusPill status="watch">Not reviewed</StatusPill>} />
          <ListRow href="#/sessions" title="A selected link row" selected meta={<StatusPill status="neutral" lead="spinner">Reviewing…</StatusPill>} />
        </ListRows>
      </Block>

      <Block id="gal-overlays" title="Popover, InfoTip, Menu, Sheet, Toast">
        <div className="gal-row">
          <Popover label="About this list" trigger={{ className: "btn", children: "Open a popover" }}>
            <p className="pop-title">About this list</p>
            <p>Read-only demo data. <a href="#/sessions">Open Sessions</a></p>
          </Popover>
          <span>How this is counted <InfoTip label="How this is counted">A session counts when it has at least 3 answers and 150 words.</InfoTip></span>
          <Menu label="More actions" items={menuItems} />
          <Menu label="Session actions" trigger={<>Actions</>} items={menuItems} align="start" />
        </div>
        <Sub>Sheet: right (bottom below 768 px), bottom, and the left nav drawer</Sub>
        <div className="gal-row">
          <button type="button" className="btn" onClick={() => setSheet("right")}>Open right sheet</button>
          <button type="button" className="btn" onClick={() => setSheet("bottom")}>Open bottom sheet</button>
          <button type="button" className="btn" onClick={() => setSheet("left")}>Open left drawer</button>
        </div>
        <Sub>Toast (bottom-right; bottom-centre on phone; 5 s; at most 3; above open sheets)</Sub>
        <ToastButtons />
      </Block>

      <Block id="gal-segments" title="SegmentedControl">
        <SegmentedDemo />
      </Block>

      <Block id="gal-compare" title="CompareView">
        <CompareView
          summary={<StatusPill status="good">Improved</StatusPill>}
          before={{ label: "Original · 3 Nov" }}
          after={{ label: "Re-take · 28 Nov" }}
          rows={COMPARE_ROWS.map((r) => ({
            key: r.key,
            before: <><p className="gal-muted gal-p">{r.label}</p><p className="gal-p">{r.before}</p></>,
            after: <><p className="gal-muted gal-p">{r.label}</p><p className="gal-p">{r.after}</p></>,
          }))}
        />
      </Block>

      <Block id="gal-next" title="NextStepCard">
        <NextStepCard title="Run a 10-minute recruiter screen" reason="Your first session gives you feedback to build on." action={<a className="btn" href="#/new">Start practice</a>} />
      </Block>

      <Block id="gal-existing" title="Existing kit: PageHeader, StatTile, Pill and StatusPill, Callout, EmptyState, Collapsible, Card, Skeleton, StageProgress">
        <div className="gal-stack">
          <PageHeader title="Sessions" subtitle="12 sessions, last one today" actions={<button type="button" className="btn">Debrief a real interview</button>} />
          <dl className="st-grid gal-tiles">
            <StatTile label="Sessions this week" value={4} compare="3 last week" href="#/sessions" />
            <StatTile label="Practice minutes, 30 days" value={86} />
            <StatTile label="Drills today" value={<>2 <span className="gal-muted">of 5</span></>} />
            <StatTile label="To review" value={null} empty={{ text: "None", why: "No sessions yet" }} />
          </dl>
          <div className="gal-row">
            {(["good", "watch", "problem", "neutral"] as Status[]).map((s) => <StatusPill key={s} status={s}>{s}</StatusPill>)}
            <StatusPill status="neutral" lead="spinner">Planning</StatusPill>
            <StatusPill status="good" lead="dot">Live</StatusPill>
            <StatusPill status="neutral" bold>Ready</StatusPill>
            <Pill size="sm" srLabel="4 good notes">4</Pill>
          </div>
          <Callout tone="danger" role="alert" title="The notes could not be re-run">The model timed out. Try again in a minute.</Callout>
          <Callout tone="warning" size="sm" title="The recording is still downloading">Reload in a minute.</Callout>
          <EmptyState icon={Inbox} title="No sessions yet" action={<a className="btn" href="#/new">Start practice</a>} learnMore={{ label: "How sessions work", href: "#/sessions" }}>
            Run a 10-minute recruiter screen to get your first feedback.
          </EmptyState>
          <Card><EmptyState size="inline" icon={Inbox} title="Nothing in this list">An inline empty state inside a card.</EmptyState></Card>
          <CollapsibleDemo />
          <Card padding="compact"><Skeleton shape="header" /><Skeleton lines={3} /><Skeleton shape="row" /><Skeleton shape="tile" width={180} /></Card>
          <StageProgress title="Writing your notes" steps={STEPS_ACTIVE} live="Checking 14 quotes against the transcript" startedAt={STEPS_ACTIVE[0].started_at} note="You can leave this page; it keeps going." />
          <StageProgress title="All pending" steps={STEPS_PENDING} live={null} />
          <StageProgress title="Done" steps={STEPS_DONE} live={null} />
          <StageProgress title="Error" steps={STEPS_ERROR} live={null} />
        </div>
      </Block>

      <Sheet
        open={sheet !== null && sheet !== "left"} onClose={() => setSheet(null)} side={sheet === "bottom" ? "bottom" : "right"}
        title="Tell me about a time you disagreed"
        headerActions={<Menu label="Answer actions" triggerClassName="kit-icon-btn" items={menuItems} />}
        footer={<><button type="button" className="btn" onClick={() => setSheet(null)}>Close</button><button type="button" className="btn btn-primary" onClick={() => toast("Re-take started (gallery only)")}>Re-take this answer</button></>}
      >
        <p className="gal-p">A Sheet is its own view and may hold one filled primary (R4). Escape, the scrim and the close button close it; focus returns to the button that opened it.</p>
        <div className="gal-p">Overlays inside a sheet open above it: <InfoTip label="What the guides mean">20 s is short, 2:30 is long.</InfoTip></div>
        <Popover label="Filters in a sheet" trigger={{ className: "btn btn-sm", children: "Popover in a sheet" }}><p>This sits in the top layer above the sheet.</p></Popover>
        {Array.from({ length: 12 }, (_, i) => <p key={i} className="gal-p gal-muted">Filler line {i + 1} so the body scrolls inside the sheet.</p>)}
      </Sheet>
      <Sheet open={sheet === "left"} onClose={() => setSheet(null)} side="left" title="Menu" hideTitle>
        <ListRows label="Main">
          {["Home", "Sessions", "Drills", "Progress"].map((l) => <ListRow key={l} href="#/sessions" title={l} current={l === "Sessions"} selected={l === "Sessions"} />)}
        </ListRows>
      </Sheet>
      <Sheet
        open={job !== null} onClose={() => setJob(null)} title={job ? `${job.company} · ${job.role}` : ""}
        headerActions={<a className="btn btn-sm" href="#/sessions">Open full page</a>}
        footer={<button type="button" className="btn btn-primary" onClick={() => toast("Practice this round (gallery only)")}>Practise this round</button>}
      >
        {job ? (
          <dl className="drail-facts">
            <div className="drail-fact"><dt>Rating</dt><dd><StatusPill status={RATING_STATUS[job.rating]}>{job.rating}</StatusPill></dd></div>
            <div className="drail-fact"><dt>Status</dt><dd>{job.status ?? "Not started"}</dd></div>
            <div className="drail-fact"><dt>Added</dt><dd>{job.added}</dd></div>
            <div className="drail-fact"><dt>Practised</dt><dd>{job.practised}</dd></div>
          </dl>
        ) : null}
      </Sheet>
    </div>
  );
}

export default function UiGallery() {
  return (
    <ToastProvider>
      <GalleryBody />
    </ToastProvider>
  );
}
