// Home sections (docs/plans/ui-overhaul.md §6.1). Display only; data comes from Home. No pay figures, scores or URLs.
import { useState } from "react";
import type { ReactNode } from "react";
import type { ProgressPayload, RepOverview, SessionListItem } from "../../../../server/types.ts";
import ListRow, { ListRows } from "../../components/ListRow.tsx";
import NextStepCard from "../../components/NextStepCard.tsx";
import { StatusPill } from "../../components/Pill.tsx";
import Section from "../../components/Section.tsx";
import { Meter, MiniBars } from "../../components/stats/MiniCharts.tsx";
import { sessionMinutes, weeklyCounts } from "../../components/stats/series.ts";
import StatTile from "../../components/stats/StatTile.tsx";
import { attentionReason } from "../../shell/attention.ts";
import { hrefs } from "../../shell/routes.ts";
import { errMsg, go } from "../../util.ts";
import { competencyLabel, drillsHref, readVoice, suggestionReason } from "../reps/derive.ts";
import { startRep } from "../reps/start.ts";
import { dayBucket, timeOfDay } from "../sessions/derive.ts";
import { dayPossessive, practiceMinutes, sessionsByWeek } from "./derive.ts";
import type { NextStep } from "./derive.ts";

/** A source Home reads: loading, loaded, or failed (a failed source hides only its own tile or line). */
export type Src<T> = { k: "loading" } | { k: "ok"; v: T } | { k: "error" };

function useStartRep(): { start: (itemId: string) => void; busy: boolean; err: string | null } {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const start = (itemId: string) => {
    setBusy(true); setErr(null);
    startRep(itemId, readVoice())
      .then((id) => { if (id) go(`/s/${id}`); })
      .catch((e) => setErr(errMsg(e)))
      .finally(() => setBusy(false));
  };
  return { start, busy, err };
}

// ---------- Next step (R11; the view's filled primary, R4) ----------
export function NextStep({ step, now }: { step: NextStep; now: Date }) {
  const rep = useStartRep();
  let card: { title: string; reason: string; action: ReactNode };
  switch (step.kind) {
    case "ready":
      card = {
        title: `Start ${step.item.title}`,
        reason: "Planned and ready. You haven't started it yet.",
        action: <a className="btn btn-primary" href={hrefs.session(step.item.id)}>Open session</a>,
      };
      break;
    case "review":
      card = {
        title: `Review ${dayPossessive(step.item.created_at, now)} notes`,
        reason: `${step.item.title}: your notes are ready.`,
        action: <a className="btn btn-primary" href={hrefs.session(step.item.id)}>Read the notes</a>,
      };
      break;
    case "drill":
      card = {
        title: `Continue ${step.view.item.label}`,
        reason: "This drill is set up and not started yet.",
        action: <a className="btn btn-primary" href={hrefs.session(step.view.pending_id!)}>Continue</a>,
      };
      break;
    case "weakest": {
      const s = step.suggestion;
      card = {
        title: `Practise ${competencyLabel(s.competency)}`,
        reason: suggestionReason(s),
        action: s.item_id
          ? <button type="button" className="btn btn-primary" disabled={rep.busy} onClick={() => rep.start(s.item_id!)}>Practise it</button>
          : <a className="btn btn-primary" href={drillsHref({ competency: s.competency })}>See the drills</a>,
      };
      break;
    }
    case "first":
      card = {
        title: "Run a 10-minute recruiter screen to get your first feedback",
        reason: "Pick a job or a topic, talk it through out loud, then read your notes.",
        action: <a className="btn" href={hrefs.newInterview()}>Start practice</a>,
      };
      break;
    case "none":
      card = {
        title: "Practise another round",
        reason: "Nothing is waiting on you right now.",
        action: <a className="btn" href={hrefs.newInterview()}>Start practice</a>,
      };
      break;
  }
  return (
    <div className="hm-next">
      <NextStepCard title={card.title} reason={card.reason} action={card.action} />
      {rep.err && <p className="hm-err" role="alert">{rep.err}</p>}
    </div>
  );
}

// ---------- Tiles (R13; at most four) ----------
export interface TilesProps {
  items: Src<SessionListItem[]>;
  progress: Src<ProgressPayload>;
  reps: Src<RepOverview>;
  now: Date;
}

export function Tiles({ items, progress, reps, now }: TilesProps) {
  const week = items.k === "ok" ? sessionsByWeek(items.v, now) : null;
  const minutes = progress.k === "ok" ? practiceMinutes(progress.v, now) : null;
  const today = reps.k === "ok" ? reps.v.today : null;
  const anyShown = items.k !== "error" || progress.k !== "error" || reps.k !== "error";
  if (!anyShown) return null;
  const dash = <span className="hm-wait" aria-label="Loading">–</span>;
  const weekBars = items.k === "ok" ? weeklyCounts(items.v.filter((i) => i.status !== "draft").map((i) => i.created_at), now) : null;
  const minuteBars = progress.k === "ok" ? sessionMinutes(progress.v.sessions, 12, now.getTime() - 30 * 86_400_000) : null;
  return (
    <dl className="st-grid hm-tiles" aria-busy={[items, progress, reps].some((s) => s.k === "loading") || undefined}>
      {items.k !== "error" && (
        <StatTile label="Sessions this week" value={week ? week.thisWeek : dash} compare={week ? `Last week: ${week.lastWeek}` : undefined} href={hrefs.list()}
          chart={weekBars && weekBars.some((p) => p.value > 0) ? <MiniBars points={weekBars} label={`Sessions per week, last 8 weeks: ${weekBars.map((p) => p.value).join(", ")}`} /> : undefined} />
      )}
      {progress.k !== "error" && (
        <StatTile label="Practice minutes, 30 days" value={minutes ?? dash} href={hrefs.progress()}
          chart={minuteBars && minuteBars.length > 1 ? <MiniBars points={minuteBars} label={`Minutes per session, last 30 days: ${minuteBars.map((p) => p.value).join(", ")}`} /> : undefined} />
      )}
      {reps.k !== "error" && (
        <StatTile label="Drills today" value={today ? today.started : dash} compare={today ? `Soft cap: ${today.cap} a day` : undefined} href={drillsHref()}
          chart={today && today.cap > 0 ? <Meter value={today.started} max={today.cap} tone={today.started >= today.cap ? "warn" : "current"} label={`${today.started} of ${today.cap} drills today`} /> : undefined} />
      )}
    </dl>
  );
}

// ---------- Practise next ----------
export function PractiseNext({ reps }: { reps: Src<RepOverview> }) {
  const rep = useStartRep();
  if (reps.k === "loading") return <Section id="hm-practise" title="Practise next"><ListRows label="Drills loading"><li className="hm-skel-row" aria-hidden="true" /></ListRows></Section>;
  if (reps.k === "error") return <Section id="hm-practise" title="Practise next"><p className="hm-muted">Couldn&apos;t load your drills.</p></Section>;
  const o = reps.v;
  const weakest = o.suggestions[0];
  if (!weakest) {
    return (
      <Section id="hm-practise" title="Practise next">
        <p className="hm-line">Finish a full interview and your weakest skill shows here. <a href={drillsHref()}>Browse the drills</a></p>
      </Section>
    );
  }
  const pending = [...o.core, ...o.sets.flatMap((s) => s.items)].find((v) => v.pending_id && !v.busy);
  const second = o.suggestions[1];
  const skillRow = (s: typeof weakest, label: string) => (
    <ListRow
      key={`${label}-${s.competency}`}
      href={drillsHref({ competency: s.competency })}
      title={`${label}: ${competencyLabel(s.competency)}`}
      subtitle={suggestionReason(s)}
      trailing={s.item_id
        ? <button type="button" className="btn btn-quiet btn-sm" disabled={rep.busy} onClick={() => rep.start(s.item_id!)}>Practise it</button>
        : <a className="btn btn-quiet btn-sm" href={drillsHref({ competency: s.competency })}>Practise it</a>}
    />
  );
  return (
    <Section id="hm-practise" title="Practise next" actions={<a className="btn btn-quiet btn-sm" href={drillsHref()}>Drills</a>}>
      <ListRows label="Practise next">
        {skillRow(weakest, "Weakest skill")}
        {pending ? (
          <ListRow
            href={hrefs.session(pending.pending_id!)}
            title={`Suggested drill: ${pending.item.label}`}
            subtitle="Set up and not started yet"
            trailing={<a className="btn btn-quiet btn-sm" href={hrefs.session(pending.pending_id!)} aria-label={`Continue ${pending.item.label}`}>Continue</a>}
          />
        ) : o.mix ? (
          <ListRow
            href={drillsHref()}
            title="Suggested drill: Mixed set"
            subtitle={`${o.mix.item_ids.length} drills on ${o.mix.competencies.map(competencyLabel).join(", ")}`}
            trailing={<a className="btn btn-quiet btn-sm" href={drillsHref()} aria-label="Mixed set on the Drills page">Mixed set</a>}
          />
        ) : second ? skillRow(second, "Next skill") : null}
      </ListRows>
      {rep.err && <p className="hm-err" role="alert">{rep.err}</p>}
    </Section>
  );
}

// ---------- Needs your attention (R6: same predicate as the sidebar count) ----------
export function Attention({ items, seen, since, now }: { items: Src<SessionListItem[]>; seen: ReadonlySet<string>; since: number | null; now: Date }) {
  const seeAll = <a className="btn btn-quiet btn-sm" href={hrefs.list("kind=review")}>See all</a>;
  if (items.k === "loading") return <Section id="hm-attn" title="Needs your attention"><ListRows label="Sessions loading"><li className="hm-skel-row" aria-hidden="true" /></ListRows></Section>;
  if (items.k === "error") return <Section id="hm-attn" title="Needs your attention"><p className="hm-muted">Couldn&apos;t load your sessions.</p></Section>;
  const t = now.getTime();
  const list = items.v
    .map((i) => ({ i, why: attentionReason(i, seen, since, t) }))
    .filter((x): x is { i: SessionListItem; why: "error" | "review" } => x.why !== null)
    .sort((a, b) => b.i.created_at.localeCompare(a.i.created_at));
  return (
    <Section id="hm-attn" title="Needs your attention" actions={list.length > 0 ? seeAll : undefined}>
      {list.length === 0 ? (
        <p className="hm-line">You&apos;re all caught up.</p>
      ) : (
        <ListRows label="Needs your attention">
          {list.slice(0, 3).map(({ i, why }) => (
            <ListRow
              key={i.id}
              href={hrefs.session(i.id)}
              title={i.title}
              subtitle={`${dayBucket(i.created_at, now)} · ${timeOfDay(i.created_at)}`}
              meta={why === "error"
                ? <StatusPill status="problem" size="sm">Error</StatusPill>
                : <StatusPill status="watch" size="sm">Notes to review</StatusPill>}
            />
          ))}
        </ListRows>
      )}
    </Section>
  );
}
