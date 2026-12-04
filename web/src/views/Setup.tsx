// New interview (ui-shell-wizard.md §4; ui-overhaul.md §7.6). State and effects live in setup/useSetupForm.ts;
// the step-by-step UI is setup/Wizard.tsx. The submitted SetupInput is setup/summaries.buildInput.
// Links into the wizard, all in the hash query, and the form is keyed by the query so a second link while on /new
// starts a fresh form:
//   #/new?jd=<listing id>[&round=]                            job link: preselects a saved listing (and a round)
//   #/new?from=<sessionId>                                    quick start (§7.6 L): pre-filled from that session's
//                                                             input, opens at Review; a missing or unknown id, or a
//                                                             drill, rep or debrief session, opens step 1
import { useEffect, useMemo, useState } from "react";
import type { AppConfigPublic, JdListItem } from "../../../server/types.ts";
import { api } from "../api.ts";
import Page from "../components/Page.tsx";
import PageHeader from "../components/PageHeader.tsx";
import Skeleton from "../components/Skeleton.tsx";
import { useToast } from "../components/Toast.tsx";
import { useRoute } from "../shell/routes.ts";
import { parseJobLink } from "./setup/link.ts";
import { parseFromId, quickStartFrom, quickStartStep } from "./setup/prefill.ts";
import { useSetupForm } from "./setup/useSetupForm.ts";
import type { QuickStart } from "./setup/useSetupForm.ts";
import Wizard from "./setup/Wizard.tsx";
import "./setup/setup.css";

/** The session quick start: null without a usable `from=`, "loading" while the session (and its listing) load. */
function useQuickStart(fromId: string | null): QuickStart | null | "loading" {
  const toast = useToast();
  const [done, setDone] = useState<{ id: string; value: QuickStart | null } | null>(null);
  useEffect(() => {
    if (!fromId) return;
    let live = true;
    (async () => {
      let value: QuickStart | null = null;
      let note: string | null = null;
      try {
        const d = await api.getSession(fromId);
        const prefill = quickStartFrom(d.session);
        if (prefill) {
          let jd: JdListItem | null = null;
          if (prefill.jdId) jd = await api.getJd(prefill.jdId).then((r) => r.item).catch(() => null);
          value = { prefill, jd };
        } else {
          note = "Drills, reps and debriefs can't be practised again from here, so this is a new interview.";
        }
      } catch {
        note = "Couldn't load that session, so this is a new interview.";
      }
      if (!live) return;
      if (note) toast(note);
      setDone({ id: fromId, value });
    })();
    return () => { live = false; };
    // toast is stable for the app's lifetime
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromId]);
  if (!fromId) return null;
  return done && done.id === fromId ? done.value : "loading";
}

function SetupInner({ config, qs, quick }: { config: AppConfigPublic | null; qs: string; quick: QuickStart | null }) {
  const link = useMemo(
    () => (quick ? null : parseJobLink(new URLSearchParams(qs))),
    [qs, quick],
  );
  const f = useSetupForm(config, link, quick);
  return <Wizard f={f} initialStep={quick ? quickStartStep(quick.prefill, !!quick.jd) : 0} />;
}

export default function Setup({ config }: { config: AppConfigPublic | null }) {
  const route = useRoute();
  const qs = route.name === "new" ? route.query.toString() : "";
  const fromId = useMemo(() => parseFromId(new URLSearchParams(qs)), [qs]);
  const quick = useQuickStart(fromId);
  if (quick === "loading") {
    return (
      <Page width="narrow">
        <PageHeader title="New interview" />
        <div className="wz-loading" aria-busy="true">
          <span className="sr-only" role="status">Loading the earlier session…</span>
          <Skeleton shape="header" />
          <Skeleton lines={4} />
        </div>
      </Page>
    );
  }
  return <SetupInner key={qs} config={config} qs={qs} quick={quick} />;
}
