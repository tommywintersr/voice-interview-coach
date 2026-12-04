// Hash routes (ui-shell-wizard.md §3.3; docs/plans/ui-overhaul.md §5.4). Home is `#/` (and `#/home`); Sessions moved
// to `#/sessions`. Unknown paths land on Home. This is the only file that writes the "#/" literal.
import { useCallback, useEffect, useState } from "react";
import { readPref, writePref } from "./persist.ts";

export type Route =
  | { name: "home" }
  | { name: "list"; query: URLSearchParams }      // Sessions: kind=review|practice|drills|debriefs, q=, status=, debrief=1
  | { name: "new"; query: URLSearchParams }       // wizard: from=<sessionId> (quick start)
  | { name: "progress" }
  | { name: "drills"; query: URLSearchParams }
  | { name: "session"; id: string; query: URLSearchParams };   // Notes: tab=, answer=

function split(hash: string): { path: string; query: URLSearchParams } {
  const h = hash.replace(/^#/, "");
  const q = h.indexOf("?");
  return { path: q === -1 ? h : h.slice(0, q), query: new URLSearchParams(q === -1 ? "" : h.slice(q + 1)) };
}

export function parseHash(hash: string = window.location.hash): Route {
  const { path, query } = split(hash);
  if (path === "" || path === "/" || path === "/home") return { name: "home" };
  if (path === "/sessions") return { name: "list", query };
  if (path === "/new") return { name: "new", query };
  if (path === "/progress") return { name: "progress" };
  if (path === "/drills") return { name: "drills", query };
  const m = path.match(/^\/s\/([^/?]+)/);
  if (m) {
    try { return { name: "session", id: decodeURIComponent(m[1]), query }; } catch { /* malformed escape: fall through */ }
  }
  return { name: "home" };
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash());
  useEffect(() => {
    const on = () => setRoute(parseHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

/** Route identity for focus and title handling: name and id, never the query (§5.4, S2). */
export function routeKey(r: Route): string {
  return "id" in r ? `${r.name}:${r.id}` : r.name;
}

const withQuery = (base: string, q?: string | URLSearchParams): string => {
  const s = q === undefined ? "" : typeof q === "string" ? q.replace(/^\?/, "") : q.toString();
  return s ? `${base}?${s}` : base;
};

export const hrefs = {
  home: () => "#/",
  list: (q?: string | URLSearchParams) => withQuery("#/sessions", q),
  newInterview: (q?: string | URLSearchParams) => withQuery("#/new", q),
  progress: () => "#/progress",
  drills: (q?: string) => withQuery("#/drills", q),
  session: (id: string, q?: string | URLSearchParams) => withQuery(`#/s/${encodeURIComponent(id)}`, q),
};

/** Document title part for a route; "" where the page sets its own title. */
export function routeTitle(r: Route): string {
  switch (r.name) {
    case "home": return "Home";
    case "list": return "Sessions";
    case "new": return "New interview";
    case "progress": return "Progress";
    case "drills": return "Drills";
    case "session": return "";        // SessionPage sets its own title
  }
}

/* ---------------- hash query params (§5.4, R14) ---------------- */

const HASH_PARAM_EVENT = "app:hashparam";

/** The current hash query, read fresh. */
export function hashQuery(): URLSearchParams {
  return split(window.location.hash).query;
}

/**
 * Sets (or with null, deletes) one key of the hash query with history.replaceState: no hashchange, no remount, no
 * scroll. Other useHashParam hooks on the page re-read through a local event.
 */
export function replaceHashParam(key: string, value: string | null): void {
  const { path, query } = split(window.location.hash);
  if (value === null) query.delete(key); else query.set(key, value);
  const s = query.toString();
  const next = `#${path || "/"}${s ? `?${s}` : ""}`;
  if (next === window.location.hash) return;
  try {
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}${next}`);
  } catch { /* replaceState refused (sandbox): the value just isn't in the URL */ }
  window.dispatchEvent(new Event(HASH_PARAM_EVENT));
}

/**
 * One allowed value of a hash query key. Precedence (R14): the URL, then the remembered value under `opts.persistKey`,
 * then `fallback`. Setting the fallback removes the key from the URL. Listens for hashchange, so Back and real links
 * re-seed it. A page that uses this hook does not read the same key from a route `query` prop. For a Sheet that should
 * push a history entry (R8), assign `location.hash` instead.
 */
export function useHashParam<T extends string>(
  key: string, allowed: readonly T[], fallback: T, opts: { persistKey?: string } = {},
): [T, (v: T) => void] {
  const { persistKey } = opts;
  const read = useCallback((): T => {
    const fromUrl = hashQuery().get(key);
    if (fromUrl !== null && (allowed as readonly string[]).includes(fromUrl)) return fromUrl as T;
    if (persistKey) {
      const stored = readPref<string | null>(persistKey, null);
      if (stored !== null && (allowed as readonly string[]).includes(stored)) return stored as T;
    }
    return fallback;
    // `allowed` is usually an inline array literal: keyed by content so callers needn't memoise it.
  }, [key, fallback, persistKey, allowed.join("\u0000")]);

  const [value, setValue] = useState<T>(read);

  useEffect(() => {
    const on = () => setValue(read());
    on();
    window.addEventListener("hashchange", on);
    window.addEventListener(HASH_PARAM_EVENT, on);
    return () => { window.removeEventListener("hashchange", on); window.removeEventListener(HASH_PARAM_EVENT, on); };
  }, [read]);

  const set = useCallback((v: T) => {
    setValue(v);
    replaceHashParam(key, v === fallback ? null : v);
    if (persistKey) writePref(persistKey, v);
  }, [key, fallback, persistKey]);

  return [value, set];
}
