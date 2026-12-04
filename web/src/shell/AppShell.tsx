// App shell (docs/plans/ui-overhaul.md §5). DOM order: skip link -> sidebar (>= 768 px) or top bar + drawer (< 768 px)
// -> status slot (LineBanner) -> main -> ⌘K menu; the toast region comes from ToastProvider. The call screen hides
// everything but main through one CSS rule in shell.css (body:has(.call-root)), no props.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import type { SessionListItem } from "../../../server/types.ts";
import { api } from "../api.ts";
import Callout from "../components/Callout.tsx";
import { ToastProvider } from "../components/Toast.tsx";
import LineBanner from "../views/LineBanner.tsx";
import { attentionCount, ensureSince, readSeen, SEEN_EVENT, SEEN_KEY } from "./attention.ts";
import CommandMenu, { pushRecent } from "./CommandMenu.tsx";
import MobileBar from "./MobileBar.tsx";
import type { CommandActionId } from "./nav.ts";
import { visibleItems } from "./nav.ts";
import { routeKey, routeTitle } from "./routes.ts";
import type { Route } from "./routes.ts";
import Sidebar from "./Sidebar.tsx";
import type { NavCounts } from "./SidebarContent.tsx";
import { getThemePref, setThemePref } from "./theme.ts";
import { getMotionPref, setMotionPref } from "./motion.ts";
import { useMedia } from "./useMedia.ts";
import { useSidebar } from "./useSidebar.ts";
import "./shell.css";

const APP_NAME = "Interview Practice";
const WIDE_MQ = "(min-width: 768px)";

/**
 * On a new route (name and id; never a query-only change): set the title, remember nav pages for ⌘K Recent, and
 * after the first render scroll to the top and focus main (SessionPage sets its own title).
 */
function useRouteFocus(route: Route, mainRef: RefObject<HTMLElement | null>) {
  const first = useRef(true);
  const key = routeKey(route);
  const routeRef = useRef(route);
  routeRef.current = route;
  useEffect(() => {
    const r = routeRef.current;
    const t = routeTitle(r);
    if (t) document.title = `${t} · ${APP_NAME}`;
    const navItem = visibleItems().find((i) => i.isActive(r) && r.name !== "session");
    if (navItem) pushRecent({ label: navItem.label, href: navItem.href });
    if (first.current) { first.current = false; return; }
    window.scrollTo(0, 0);
    mainRef.current?.focus({ preventScroll: true });
  }, [key, mainRef]);
}

/**
 * Sidebar counts (§5.5, R6). Sessions: api.listSessions() on mount and on visits to Home, Sessions or a session (no
 * polling), recounted when markSeen fires.
 */
function useNavCounts(route: Route): NavCounts {
  const [items, setItems] = useState<SessionListItem[] | null>(null);
  const [seenTick, setSeenTick] = useState(0);
  const [since] = useState(() => ensureSince());
  const key = routeKey(route);
  const sessionsKey = route.name === "home" || route.name === "list" || route.name === "session" ? key : "";
  const firstS = useRef(true);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  // A fetch is never cancelled by leaving the page: a late answer still updates the count.
  useEffect(() => {
    if (!sessionsKey && !firstS.current) return;
    firstS.current = false;
    api.listSessions().then((v) => { if (alive.current) setItems(v); }).catch(() => { /* keep the last count */ });
  }, [sessionsKey]);

  useEffect(() => {
    const bump = () => setSeenTick((n) => n + 1);
    const onStorage = (e: StorageEvent) => { if (e.key === SEEN_KEY || e.key === null) bump(); };
    window.addEventListener(SEEN_EVENT, bump);
    window.addEventListener("storage", onStorage);
    return () => { window.removeEventListener(SEEN_EVENT, bump); window.removeEventListener("storage", onStorage); };
  }, []);

  const sessions = useMemo(
    () => (items ? attentionCount(items, readSeen(), since, Date.now()) : 0),
    // seenTick: markSeen changed the stored set
    [items, since, seenTick],
  );
  return { sessions };
}

function toggleTheme(): void {
  const pref = getThemePref();
  let dark = pref === "dark";
  if (pref === "system") {
    try { dark = window.matchMedia("(prefers-color-scheme: dark)").matches; } catch { dark = false; }
  }
  setThemePref(dark ? "light" : "dark");
}

export default function AppShell(props: { route: Route; configError: string | null; children: ReactNode }) {
  const { route, configError } = props;
  const mainRef = useRef<HTMLElement>(null);
  useRouteFocus(route, mainRef);

  const wide = useMedia(WIDE_MQ);
  const sidebar = useSidebar(wide);
  const counts = useNavCounts(route);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);

  // The drawer closes on a route change and when the viewport crosses 768 px.
  const key = routeKey(route);
  useEffect(() => { setDrawerOpen(false); }, [key, wide]);

  // ⌘K / Ctrl+K opens (or closes) the command menu anywhere, except on the call screen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.isComposing || e.altKey || e.shiftKey) return;
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k") return;
      if (document.querySelector(".call-root")) return;
      e.preventDefault();
      setDrawerOpen(false);
      setCmdOpen((o) => !o);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const openSearch = useCallback(() => {
    if (document.querySelector(".call-root")) return;
    if (!wide) {
      // Let the drawer close (and hand focus back to the Menu button) before the menu opens over it.
      setDrawerOpen(false);
      requestAnimationFrame(() => setCmdOpen(true));
      return;
    }
    setCmdOpen(true);
  }, [wide]);

  const closeCmd = useCallback(() => setCmdOpen(false), []);
  const onAction = useCallback((a: CommandActionId) => {
    if (a === "theme") toggleTheme();
    else if (a === "motion") setMotionPref(getMotionPref() === "reduce" ? "system" : "reduce");
    else if (a === "sidebar") { if (wide) sidebar.toggle(); else setDrawerOpen(true); }
  }, [wide, sidebar]);

  const errText = configError?.replace(/[.\s]+$/, "");

  return (
    <ToastProvider>
      <div className="shell" data-sidebar={wide ? sidebar.state : "phone"}>
        <a
          className="shell-skip" href="#main"
          onClick={(e) => { e.preventDefault(); mainRef.current?.focus(); }}
        >
          Skip to content
        </a>
        {wide
          ? <Sidebar route={route} state={sidebar.state} counts={counts} onToggle={sidebar.toggle} onSearch={openSearch} />
          : <MobileBar route={route} counts={counts} drawerOpen={drawerOpen} onDrawer={setDrawerOpen} onSearch={openSearch} />}
        <div className="shell-status">
          <LineBanner currentSessionId={route.name === "session" ? route.id : null} />
        </div>
        <main id="main" ref={mainRef} tabIndex={-1} className="shell-main">
          {errText && (
            <Callout tone="danger" role="alert" className="shell-alert">
              Can't reach the local server: {errText}. Retrying…
            </Callout>
          )}
          {props.children}
        </main>
        <CommandMenu open={cmdOpen} onClose={closeCmd} onAction={onAction} />
      </div>
    </ToastProvider>
  );
}
