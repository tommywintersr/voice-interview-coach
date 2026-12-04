// The Drills page (docs/plans/ui-overhaul.md §7.9): one question, about four minutes, on the same call screen.
// Suggested for you (up to three, then the mixed set), sets built from his jobs, core drills as compact tiles, recent takes.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Hammer, Trash2 } from "lucide-react";
import type { AppConfigPublic, Competency, RepItemView, RepOverview, RepSetRequest, VoiceId } from "../../../server/types.ts";
import { api } from "../api.ts";
import { errMsg, fmtDate, useElapsed } from "../util.ts";
import Callout from "../components/Callout.tsx";
import Collapsible from "../components/Collapsible.tsx";
import FilterChips from "../components/FilterChips.tsx";
import InfoTip from "../components/InfoTip.tsx";
import { ListRow, ListRows } from "../components/ListRow.tsx";
import Page from "../components/Page.tsx";
import PageHeader from "../components/PageHeader.tsx";
import Pill from "../components/Pill.tsx";
import Section from "../components/Section.tsx";
import Skeleton from "../components/Skeleton.tsx";
import Toolbar from "../components/Toolbar.tsx";
import { hrefs, useHashParam } from "../shell/routes.ts";
import { readPref, writePref } from "../shell/persist.ts";
import { goHref, StatusText } from "./drill/pills.tsx";
import ItemRow, { ItemTile } from "./reps/ItemRow.tsx";
import ItemSheet from "./reps/ItemSheet.tsx";
import MixCard from "./reps/MixCard.tsx";
import BuildSet from "./reps/BuildSet.tsx";
import { startRep } from "./reps/start.ts";
import {
  allItemViews, clearQueue, COMPETENCY_LABEL, COMPETENCY_ORDER, competencyLabel, fmtSeconds, findItemView, filterViews, groupByCompetency,
  parseDrillsQuery, readVoice, REP_COST_LINE, storeVoice, suggestionReason, takePill, todayLine, writeQueue,
} from "./reps/derive.ts";
import { VOICES } from "./setup/choices.ts";
import "./drill/drill.css";
import "./reps/reps.css";

const POLL_MS = 2000;
const RECENT_KEY = "app.drills.recent";
const SKILLS = ["all", ...COMPETENCY_ORDER] as const;

export default function DrillsView(props: { query?: URLSearchParams; config?: AppConfigPublic | null }) {
  const q = useMemo(() => parseDrillsQuery(props.query), [props.query]);
  const [o, setO] = useState<RepOverview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [actErr, setActErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [skill, setSkill] = useHashParam<"all" | Competency>("competency", SKILLS, "all", { persistKey: "app.drills.skill" });
  const filter: Competency | null = skill === "all" ? null : skill;
  const [voice, setVoice] = useState<VoiceId>(() => readVoice());
  const [gen, setGen] = useState<RepOverview["generating"] | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [recentOpen, setRecentOpen] = useState<boolean>(() => readPref<boolean>(RECENT_KEY, false));
  const [buildOpen, setBuildOpen] = useState<boolean>(!!q.jd);
  const [sheetId, setSheetId] = useState<string | null>(null);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const v = await api.reps();
      if (alive.current) { setO(v); setGen(v.generating); setErr(null); }
    } catch (e) {
      if (alive.current) setErr(errMsg(e));
    }
  }, []);

  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; }; }, [load]);
  // A link with ?jd= opens the build Sheet.
  useEffect(() => { if (q.jd) setBuildOpen(true); }, [q.jd]);

  // While a set is building, poll the small generating state only, then reload the overview once (Gate 22).
  const running = gen?.state === "running";
  const elapsed = useElapsed(running ? gen?.started_at ?? null : null);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => {
      api.repsGenerating().then((g) => {
        if (!alive.current) return;
        setGen(g);
        if (g.state !== "running") void load();
      }).catch(() => { /* keep polling; a failed poll is not a failed build */ });
    }, POLL_MS);
    return () => clearInterval(t);
  }, [running, load]);

  const views = useMemo(() => (o ? allItemViews(o) : []), [o]);
  const labels = useMemo(() => Object.fromEntries(views.map((v) => [v.item.id, v.item.label])), [views]);
  const sheetView = sheetId ? views.find((v) => v.item.id === sheetId) ?? null : null;

  const act = async (fn: () => Promise<void>) => {
    setBusy(true); setActErr(null);
    try { await fn(); } catch (e) { setActErr(errMsg(e)); } finally { setBusy(false); }
  };
  const begin = (itemId: string, pendingId: string | null) => act(async () => {
    if (pendingId) { goHref(hrefs.session(pendingId)); return; }
    const id = await startRep(itemId, voice);
    if (id) goHref(hrefs.session(id));
  });
  const startRow = (v: RepItemView) => void begin(v.item.id, v.pending_id);
  const startMix = () => act(async () => {
    const ids = o?.mix?.item_ids ?? [];
    if (ids.length < 2) return;
    writeQueue({ item_ids: ids, next: 1 });
    try {
      const id = await startRep(ids[0], voice, { keepQueue: true });
      if (id) goHref(hrefs.session(id)); else clearQueue();
    } catch (e) { clearQueue(); throw e; }
  });
  const build = async (body: RepSetRequest) => {
    await api.createRepSet(body);
    setGen({ state: "running", started_at: new Date().toISOString(), message: null });
    void load();
  };
  const deleteSet = (setId: string, name: string) => act(async () => {
    if (!window.confirm(`Delete the drills built from ${name}? Past takes stay.`)) return;
    await api.deleteRepSet(setId);
    await load();
  });
  const onVoice = (v: VoiceId) => { setVoice(v); storeVoice(v); };
  const onRecent = (v: boolean) => { setRecentOpen(v); writePref(RECENT_KEY, v); };

  const header = (actions?: React.ReactNode) => (
    <PageHeader
      title="Drills"
      subtitle="One question, about 4 minutes, compared with your last take."
      info={(
        <InfoTip label="How drills work">
          One question, about 4 minutes, on the same call screen. Repeat a drill and it's compared with your last take.
        </InfoTip>
      )}
      actions={actions}
    />
  );

  if (err && !o) {
    return (
      <Page header={header()}>
        <Callout tone="danger" role="alert" title="Drills did not load">
          {err}
          <div className="rt-actions"><button type="button" className="btn btn-sm" onClick={() => void load()}>Retry</button></div>
        </Callout>
      </Page>
    );
  }
  if (!o) {
    return (
      <Page header={header()}>
        <div className="rt-skel" aria-busy="true"><Skeleton shape="row" /><Skeleton shape="tile" /><Skeleton shape="row" /><Skeleton shape="row" /></div>
      </Page>
    );
  }

  const shownCore = filterViews(o.core, filter);
  const generating = gen ?? o.generating;
  const suggestions = o.suggestions.slice(0, 3);
  const firstStartable = suggestions.findIndex((s) => !!findItemView(o, s.item_id));
  const mixPrimary = firstStartable < 0;

  return (
    <Page
      header={header(
        <button type="button" className="btn rt-btn" onClick={() => setBuildOpen(true)}>
          <Hammer size={16} aria-hidden="true" /> Build drills from a job
        </button>,
      )}
    >
      <div className="dr-page">
        {actErr && <Callout tone="danger" role="alert">{actErr}</Callout>}
        {generating.state === "error" && !buildOpen && (
          <Callout tone="danger" role="alert">{generating.message ?? "Building the drills failed."}</Callout>
        )}
        {running && <p className="rt-muted" role="status">Building drills… {fmtSeconds(elapsed)}</p>}

        <Toolbar
          label="Filter drills"
          end={(
            <div className="dr-voice">
              <label htmlFor="dr-voice">Voice</label>
              <select id="dr-voice" value={voice} onChange={(e) => onVoice(e.target.value as VoiceId)}>
                {VOICES.map((v) => <option key={v.id} value={v.id}>{v.name} · {v.desc}</option>)}
              </select>
            </div>
          )}
        >
          <FilterChips
            label="Skill"
            removable
            options={COMPETENCY_ORDER.map((c) => ({ key: c, label: COMPETENCY_LABEL[c] }))}
            value={filter}
            onChange={(k) => setSkill(k ?? "all")}
          />
        </Toolbar>

        <Section id="dr-sugg" title="Suggested for you">
          {suggestions.length === 0 && <p className="rt-muted dr-empty">Finish an interview with notes to get suggestions. Meanwhile, pick any drill.</p>}
          <div className="dr-suggs">
            {suggestions.map((s, i) => {
              const v = findItemView(o, s.item_id);
              return (
                <div className="card dr-sugg" key={s.competency}>
                  <h3 className="dr-card-h">{competencyLabel(s.competency)}</h3>
                  <p className="rt-muted rt-small dr-card-p">{suggestionReason(s)}</p>
                  {v ? <p className="dr-sugg-item">{v.item.label}</p> : null}
                  <div className="dr-card-foot">
                    {v ? (
                      <button type="button" className={`btn${i === firstStartable ? " btn-primary" : ""}`} disabled={busy || v.busy}
                        aria-label={`${v.pending_id ? "Continue" : "Start"}: ${v.item.label}`}
                        onClick={() => void begin(v.item.id, v.pending_id)}>
                        {v.busy ? "In progress" : v.pending_id ? "Continue" : "Start"}
                      </button>
                    ) : (
                      <a className="btn" href={hrefs.drills(`competency=${encodeURIComponent(s.competency)}`)}>Browse {competencyLabel(s.competency)} drills</a>
                    )}
                  </div>
                </div>
              );
            })}
            <MixCard mix={o.mix} labels={labels} busy={busy} primary={mixPrimary} onStart={() => void startMix()} />
          </div>
        </Section>

        <Section id="dr-sets" title="From your jobs">
          {o.sets.length === 0 && <p className="rt-muted dr-empty">Nothing built yet. Use "Build drills from a job" above.</p>}
          {o.sets.map(({ set, items }, i) => {
            const shown = filterViews(items, filter);
            if (filter && shown.length === 0) return null;
            const name = [set.company, set.role].filter(Boolean).join(" · ") || "General";
            return (
              <Collapsible
                key={set.id} id={`dr-set-${set.id}`} headingLevel={3}
                title={name}
                open={open[set.id] ?? i === 0}
                onOpenChange={(v) => setOpen((s) => ({ ...s, [set.id]: v }))}
                meta={<>
                  {set.resume_label && <Pill size="sm" srLabel={`Resume ${set.resume_label}`}>{set.resume_label}</Pill>}
                  <span className="rt-muted rt-small">{fmtDate(set.created_at)}</span>
                  {set.dropped > 0 && <span className="rt-muted rt-small">{set.dropped} dropped by checks</span>}
                </>}
                actions={(
                  <button type="button" className="btn btn-quiet btn-danger-quiet btn-sm rt-btn" disabled={busy} onClick={() => void deleteSet(set.id, name)}>
                    <Trash2 size={14} aria-hidden="true" /> Delete set
                  </button>
                )}
              >
                {shown.length === 0 ? <p className="rt-muted">No drills in this set.</p> : (
                  <ListRows label={`Drills for ${name}`}>
                    {shown.map((v) => <ItemRow key={v.item.id} view={v} busy={busy} onStart={startRow} onOpen={(x) => setSheetId(x.item.id)} selected={sheetId === v.item.id} />)}
                  </ListRows>
                )}
              </Collapsible>
            );
          })}
        </Section>

        <Section id="dr-core" title="Core drills">
          {shownCore.length === 0 && <p className="rt-muted dr-empty">No core drills for {filter ? COMPETENCY_LABEL[filter] : "this filter"}.</p>}
          {groupByCompetency(shownCore).map((g) => (
            <div key={g.competency} className="dr-group">
              <h3 className="dr-group-h">{g.label}</h3>
              <ul className="dr-tiles">
                {g.views.map((v) => <ItemTile key={v.item.id} view={v} busy={busy} onStart={startRow} onOpen={(x) => setSheetId(x.item.id)} />)}
              </ul>
            </div>
          ))}
        </Section>

        <Collapsible id="dr-recent" title="Recent drills" open={recentOpen} onOpenChange={onRecent}>
          {o.recent.length === 0 ? <p className="rt-muted">No drills yet.</p> : (
            <ListRows label="Recent drills">
              {o.recent.map((t) => (
                <ListRow
                  key={t.id}
                  href={hrefs.session(t.id)}
                  title={t.label}
                  subtitle={fmtDate(t.created_at)}
                  meta={<StatusText size="sm" p={takePill(t)} />}
                />
              ))}
            </ListRows>
          )}
          <p className="dr-all"><a href={hrefs.list("kind=drills")}>All drills in Sessions</a></p>
        </Collapsible>

        <p className="rt-cost">
          {REP_COST_LINE} <span className="dr-today">{todayLine(o.today)}</span>
        </p>
      </div>

      <ItemSheet view={sheetView} busy={busy} onClose={() => setSheetId(null)} onStart={startRow} />
      <BuildSet open={buildOpen} onClose={() => setBuildOpen(false)} initialJd={q.jd ?? null} extraJd={null} note={null} generating={generating} onBuild={build} />
    </Page>
  );
}
