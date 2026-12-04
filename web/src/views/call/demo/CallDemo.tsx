// Dev-only demo of the call screen (?demo=1&scene=…&panel=open|closed&theme=light|dark).
// Renders the same CallScreen with scripted deps; never opens a connection (call-ui.md §9).
import { useLayoutEffect, useMemo, useState } from "react";
import type { Session } from "../../../../../server/types.ts";
import CallScreen from "../CallScreen.tsx";
import { DEMO_LENGTH_MIN, demoDeps, parseScene } from "./demoDeps.ts";

const DEMO_SESSION: Session = {
  id: "demo",
  created_at: "2026-11-26T09:00:00.000Z",
  updated_at: "2026-11-26T09:00:00.000Z",
  input: {
    company: "Acme Analytics",
    role: "Senior PM, Platform",
    round: "hiring_manager",
    difficulty: "realistic",
    length_min: DEMO_LENGTH_MIN,
    voice_id: "nolan",
    share_background_summary: false,
    check_against_career_history: false,
  },
  title: "Acme Analytics · Senior PM, Platform · Hiring manager",
  status: "ready",
  error: null,
  mode: "web",
  conversation_id: null,
  started_at: null,
  ended_at: null,
  plan_summary: {
    interviewer: { name: "Alex Chen", title: "Hiring manager, Acme Analytics" },
    core_count: 5,
    optional_count: 2,
    topics: [],
    basis: "company_role",
  },
  outcome: null,
  transcript_source: null,
  phonic_deleted: false,
};

export default function CallDemo({ params }: { params: URLSearchParams }) {
  const scene = parseScene(params.get("scene"));
  const panelParam = params.get("panel");
  const initialPanel = panelParam === "open" || panelParam === "closed" ? panelParam : undefined;
  const theme = params.get("theme");
  const deps = useMemo(() => demoDeps(scene), [scene]);
  const [done, setDone] = useState<null | "finished" | "left">(null);

  useLayoutEffect(() => {
    if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
    document.title = `Call demo · ${scene}`;
  }, [theme, scene]);

  if (done) {
    return (
      <div className="call-ended">
        <div className="call-ended-card">
          <p className="call-ended-title">{done === "finished" ? "Demo call finished, reload to restart" : "Demo: Back pressed, reload to restart"}</p>
          <p className="call-ended-sub">Scene: {scene}. No request left this page.</p>
        </div>
      </div>
    );
  }
  return (
    <CallScreen
      session={DEMO_SESSION}
      candidateName="Alex"
      deps={deps}
      onFinished={() => setDone("finished")}
      onLeave={() => setDone("left")}
      initialPanel={initialPanel}
      autoJoin={scene !== "greenroom"}
    />
  );
}
