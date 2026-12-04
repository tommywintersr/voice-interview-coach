// Home (`#/`; docs/plans/ui-overhaul.md §6). Greeting → next-step card → four tiles → Jobs in play | Practise next →
// Needs your attention. Each source loads on its own; a failed one hides only its own tile or line. No pay figures,
// scores or URLs anywhere on this page.
import { useEffect, useMemo, useState } from "react";
import type { ProgressPayload, RepOverview, SessionListItem } from "../../../server/types.ts";
import { api } from "../api.ts";
import Callout from "../components/Callout.tsx";
import Page from "../components/Page.tsx";
import PageHeader from "../components/PageHeader.tsx";
import Skeleton from "../components/Skeleton.tsx";
import { needsReview, readSeen, readSince, SEEN_EVENT } from "../shell/attention.ts";
import { useConfig } from "../shell/useConfig.ts";
import { greeting, pickNextStep } from "./home/derive.ts";
import { Attention, NextStep, PractiseNext, Tiles } from "./home/sections.tsx";
import type { Src } from "./home/sections.tsx";
import "./home/home.css";

function useSource<T>(fetcher: () => Promise<T>): Src<T> {
  const [s, setS] = useState<Src<T>>({ k: "loading" });
  useEffect(() => {
    let alive = true;
    fetcher().then((v) => { if (alive) setS({ k: "ok", v }); }, () => { if (alive) setS({ k: "error" }); });
    return () => { alive = false; };
    // Fetched once per visit (no polling).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return s;
}

export default function Home() {
  const { config } = useConfig();
  const items = useSource<SessionListItem[]>(api.listSessions);
  const progress = useSource<ProgressPayload>(api.progress);
  const reps = useSource<RepOverview>(api.reps);

  // Recount when a session is marked seen elsewhere (same predicate as the sidebar count, R6).
  const [seenTick, setSeenTick] = useState(0);
  useEffect(() => {
    const bump = () => setSeenTick((n) => n + 1);
    window.addEventListener(SEEN_EVENT, bump);
    window.addEventListener("storage", bump);
    return () => { window.removeEventListener(SEEN_EVENT, bump); window.removeEventListener("storage", bump); };
  }, []);
  const seen = useMemo(() => { void seenTick; return readSeen(); }, [seenTick]);
  const since = useMemo(() => { void seenTick; return readSince(); }, [seenTick]);

  const now = new Date();
  const settled = [items, reps].every((s) => s.k !== "loading");
  const step = settled
    ? pickNextStep({
      items: items.k === "ok" ? items.v : null,
      reps: reps.k === "ok" ? reps.v : null,
      isReview: (i) => needsReview(i, seen, since, now.getTime()),
      now,
    })
    : null;

  const header = (
    <PageHeader
      size="display"
      title={greeting(now, config?.candidate_name)}
      subtitle={now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}
    />
  );

  return (
    <Page width="default" header={header} className="hm">
      {items.k === "error" && <Callout tone="danger" role="alert" className="hm-callout">Couldn&apos;t load your sessions. Is the server running?</Callout>}
      {step ? <NextStep step={step} now={now} /> : (
        <div className="hm-next" aria-busy="true" aria-label="Loading your next step"><Skeleton shape="tile" /></div>
      )}
      <Tiles items={items} progress={progress} reps={reps} now={now} />
      <div className="hm-cols">
        <PractiseNext reps={reps} />
      </div>
      <Attention items={items} seen={seen} since={since} now={now} />
    </Page>
  );
}
