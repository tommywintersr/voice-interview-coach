// Config fetch with retry (ui-shell-wizard.md §10.1, Gate 9). Fetch at once; while config is null, try again
// every 3 s (skipped while the tab is hidden; becoming visible tries at once). The error shows only after two
// failures in a row, so a tsx-watch restart does not flash it. On success it stops for good.
import { useEffect, useState } from "react";
import type { AppConfigPublic } from "../../../server/types.ts";
import { api } from "../api.ts";
import { errMsg } from "../util.ts";

const RETRY_MS = 3000;
const SHOW_AFTER_FAILURES = 2;

export function useConfig(): { config: AppConfigPublic | null; error: string | null } {
  const [config, setConfig] = useState<AppConfigPublic | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    let inFlight = false;
    let failures = 0;
    let timer: ReturnType<typeof setInterval> | null = null;

    const stop = () => {
      stopped = true;
      if (timer) clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
    const attempt = () => {
      if (stopped || inFlight) return;
      inFlight = true;
      api.config()
        .then((c) => {
          if (stopped) return;
          setConfig(c);
          setError(null);
          stop();
        })
        .catch((e) => {
          if (stopped) return;
          failures += 1;
          if (failures >= SHOW_AFTER_FAILURES) setError(errMsg(e));
        })
        .finally(() => { inFlight = false; });
    };
    function onVisible() { if (!document.hidden) attempt(); }

    attempt();
    timer = setInterval(() => { if (!document.hidden) attempt(); }, RETRY_MS);
    document.addEventListener("visibilitychange", onVisible);
    return stop;
  }, []);

  return { config, error };
}
