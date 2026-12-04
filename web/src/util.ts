import { useEffect, useState } from "react";
import { ApiRequestError } from "./api.ts";

export function errMsg(e: unknown): string {
  if (e instanceof ApiRequestError) return e.message;
  if (e instanceof Error) return e.message;
  return String(e);
}

/** Seconds elapsed since `since` (ISO string or ms); ticks every second. */
export function useElapsed(since: string | number | null | undefined): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!since) return 0;
  const start = typeof since === "number" ? since : Date.parse(since);
  return Math.max(0, Math.round((now - start) / 1000));
}

export function fmtDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function fmtDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export const OUTCOME_LABEL: Record<string, string> = {
  would_advance: "Would advance",
  borderline: "Borderline",
  would_not_advance: "Would not advance",
  not_enough_signal: "Not enough signal",
};

export function go(path: string) {
  window.location.hash = path;
}

/** Mirror of the labels in server/rounds.ts (the web never imports server values). */
export const ROUND_LABEL: Record<string, string> = {
  recruiter: "Recruiter screen",
  hiring_manager: "Hiring manager interview",
  behavioral: "Behavioral",
  product_sense: "Product sense",
  technical: "Technical",
  ai_screen: "AI screen",
};

/** Mirror of LEVEL_LABEL in server/levels.ts (the web never imports server values). */
export const LEVEL_LABEL: Record<string, string> = {
  pm: "PM",
  senior: "Senior PM",
  staff: "Staff PM",
  principal: "Principal PM",
  group: "Group PM / Director",
};

export const MODE_LABEL: Record<string, string> = {
  web: "Browser",
  call_me: "Phone call",
  call_in: "Dial-in call",
};

export const OUTCOME_TONE: Record<string, "success" | "warning" | "danger" | "neutral"> = {
  would_advance: "success",
  borderline: "warning",
  would_not_advance: "danger",
  not_enough_signal: "neutral",
};
