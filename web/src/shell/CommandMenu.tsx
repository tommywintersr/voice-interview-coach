// ⌘K command menu (docs/plans/ui-overhaul.md §5.6, item H). Hand-rolled: a modal <dialog> holding an APG combobox
// (input) and a grouped listbox. Empty query: Recent, Go to, Do. Typing also searches Sessions, Jobs and Drills,
// loaded once on the first open; client-side substring match, 8 per group. No new route.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { Clock, Dumbbell, FileText, Search } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { RepItemView, SessionListItem } from "../../../server/types.ts";
import { api } from "../api.ts";
import { errMsg } from "../util.ts";
import { allItemViews, readVoice } from "../views/reps/derive.ts";
import { startRep } from "../views/reps/start.ts";
import { NAV_COMMANDS } from "./nav.ts";
import type { CommandActionId } from "./nav.ts";
import { readPref, writePref } from "./persist.ts";
import { hrefs } from "./routes.ts";

/* ---------------- recents (persist.ts) ---------------- */

export const RECENT_KEY = "app.cmdk.recent";
export const RECENT_MAX = 5;
export interface RecentEntry { label: string; href: string }

export function readRecents(): RecentEntry[] {
  return readPref<unknown[]>(RECENT_KEY, [])
    .filter((x): x is RecentEntry => !!x && typeof x === "object"
      && typeof (x as RecentEntry).label === "string" && typeof (x as RecentEntry).href === "string"
      && (x as RecentEntry).href.startsWith("#/"))
    .slice(0, RECENT_MAX);
}

/** Newest first, one entry per href (without its query), at most RECENT_MAX. */
export function pushRecent(entry: RecentEntry): void {
  const label = entry.label.trim().slice(0, 120);
  if (!label || !entry.href.startsWith("#/")) return;
  const base = (h: string) => h.split("?")[0];
  const rest = readRecents().filter((r) => base(r.href) !== base(entry.href));
  writePref(RECENT_KEY, [{ label, href: entry.href }, ...rest].slice(0, RECENT_MAX));
}

/* ---------------- options ---------------- */

type GroupId = "recent" | "goto" | "do" | "sessions" | "drills";
const GROUP_LABEL: Record<GroupId, string> = {
  recent: "Recent", goto: "Go to", do: "Do", sessions: "Sessions", drills: "Drills",
};
const PER_GROUP = 8;

interface Option {
  key: string;
  group: GroupId;
  label: string;
  hint?: string;
  icon: LucideIcon;
  href?: string;                 // navigate (and remember in Recent)
  recentLabel?: string;
  action?: CommandActionId;
  drill?: RepItemView;
}

interface Data {
  sessions: SessionListItem[] | null;
  drills: RepItemView[] | null;
  errors: string[];
}

const dateFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
function shortDate(iso: string): string {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? dateFmt.format(t) : "";
}

function buildOptions(query: string, data: Data, recents: RecentEntry[]): Option[] {
  const q = query.trim().toLowerCase();
  const match = (s: string) => !q || s.toLowerCase().includes(q);
  const out: Option[] = [];

  if (!q) {
    recents.forEach((r, i) => out.push({ key: `recent:${i}`, group: "recent", label: r.label, icon: Clock, href: r.href, recentLabel: r.label }));
  }
  for (const c of NAV_COMMANDS) {
    if (!match(c.label)) continue;
    if ("href" in c) out.push({ key: c.id, group: c.group, label: c.label, icon: c.icon, href: c.href, recentLabel: c.label });
    else out.push({ key: c.id, group: c.group, label: c.label, icon: c.icon, action: c.action });
  }
  if (!q) return out;

  const sessions = (data.sessions ?? []).filter((s) => match(s.title)).slice(0, PER_GROUP);
  for (const s of sessions) {
    const label = `Session: ${s.title}`;
    out.push({ key: `s:${s.id}`, group: "sessions", label, hint: shortDate(s.created_at), icon: FileText, href: hrefs.session(s.id), recentLabel: label });
  }
  const drills = (data.drills ?? []).filter((v) => match(v.item.label)).slice(0, PER_GROUP);
  for (const v of drills) {
    out.push({ key: `d:${v.item.id}`, group: "drills", label: v.item.label, hint: v.pending_id ? "Continue drill" : "Start drill", icon: Dumbbell, drill: v });
  }
  return out;
}

/* ---------------- component ---------------- */

export interface CommandMenuProps {
  open: boolean;
  onClose: () => void;
  onAction: (a: CommandActionId) => void;
}

export default function CommandMenu({ open, onClose, onAction }: CommandMenuProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const loadedRef = useRef(false);
  const baseId = useId();
  const listId = `${baseId}-list`;

  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [recents, setRecents] = useState<RecentEntry[]>([]);
  const [data, setData] = useState<Data>({ sessions: null, drills: null, errors: [] });
  const [busy, setBusy] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  // Open and close the native dialog; remember and restore focus.
  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (open && !d.open) {
      returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setQuery(""); setActive(0); setRunError(null); setRecents(readRecents());
      try { d.showModal(); } catch { d.setAttribute("open", ""); }
      inputRef.current?.focus();
    } else if (!open && d.open) {
      d.close();
    }
  }, [open]);

  // The dialog's own close (Escape) and the restore of focus.
  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    const onDialogClose = () => {
      const el = returnTo.current;
      returnTo.current = null;
      if (el && el.isConnected) el.focus({ preventScroll: true });
      onClose();
    };
    d.addEventListener("close", onDialogClose);
    return () => d.removeEventListener("close", onDialogClose);
  }, [onClose]);

  // Lazy load on the first open; each source fails on its own.
  useEffect(() => {
    if (!open || loadedRef.current) return;
    loadedRef.current = true;
    const fail = (what: string) => (e: unknown) => setData((d) => ({ ...d, errors: [...d.errors, `${what}: ${errMsg(e)}`] }));
    api.listSessions().then((sessions) => setData((d) => ({ ...d, sessions }))).catch(fail("Sessions"));
    api.reps().then((o) => setData((d) => ({ ...d, drills: allItemViews(o) }))).catch(fail("Drills"));
  }, [open]);

  const options = useMemo(() => buildOptions(query, data, recents), [query, data, recents]);
  const activeIdx = options.length === 0 ? -1 : Math.min(active, options.length - 1);
  const activeOpt = activeIdx >= 0 ? options[activeIdx] : null;
  const optId = (o: Option) => `${baseId}-o-${o.key.replace(/[^A-Za-z0-9_-]/g, "_")}`;

  const activeDomId = activeOpt ? optId(activeOpt) : undefined;

  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => {
    if (activeDomId) document.getElementById(activeDomId)?.scrollIntoView({ block: "nearest" });
  }, [activeDomId]);

  const close = useCallback(() => { dialogRef.current?.close(); }, []);

  const run = useCallback(async (o: Option) => {
    setRunError(null);
    if (o.action) {
      close();
      onAction(o.action);
      return;
    }
    if (o.href) {
      if (o.recentLabel) pushRecent({ label: o.recentLabel, href: o.href });
      close();
      window.location.hash = o.href;
      return;
    }
    if (o.drill) {
      const v = o.drill;
      if (v.pending_id) {
        close();
        window.location.hash = hrefs.session(v.pending_id);
        return;
      }
      setBusy(o.key);
      try {
        const id = await startRep(v.item.id, readVoice());
        if (id) {
          pushRecent({ label: `Session: ${v.item.label}`, href: hrefs.session(id) });
          close();
          window.location.hash = hrefs.session(id);
        }
      } catch (e) {
        setRunError(`Couldn't start the drill: ${errMsg(e)}`);
      } finally {
        setBusy(null);
      }
    }
  }, [close, onAction]);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    const n = options.length;
    if (e.key === "ArrowDown" && n) { e.preventDefault(); setActive((activeIdx + 1) % n); }
    else if (e.key === "ArrowUp" && n) { e.preventDefault(); setActive((activeIdx - 1 + n) % n); }
    else if (e.key === "PageDown" && n) { e.preventDefault(); setActive(Math.min(n - 1, activeIdx + 5)); }
    else if (e.key === "PageUp" && n) { e.preventDefault(); setActive(Math.max(0, activeIdx - 5)); }
    else if (e.key === "Enter" && activeOpt) { e.preventDefault(); if (!busy) void run(activeOpt); }
  };

  const typed = query.trim() !== "";
  const pending = (data.sessions === null ? 1 : 0) + (data.drills === null ? 1 : 0);
  const loading = typed && pending > data.errors.length;
  const failed = data.errors.map((x) => x.split(":")[0]).join(", ");
  const footer = runError
    ?? (loading ? "Loading…" : null)
    ?? (options.length === 0 ? "No matches." : null)
    ?? (typed && failed ? `Couldn't load ${failed}.` : null);

  // Group the flat list for rendering; indexes stay in the flat order for keyboard moves.
  const groups: Array<{ id: GroupId; items: Array<{ o: Option; i: number }> }> = [];
  options.forEach((o, i) => {
    const last = groups[groups.length - 1];
    if (last && last.id === o.group) last.items.push({ o, i });
    else groups.push({ id: o.group, items: [{ o, i }] });
  });

  return (
    <dialog
      ref={dialogRef} className="shell-cmd" aria-label="Command menu"
      onClick={(e) => { if (e.target === dialogRef.current) close(); }}
    >
      {open && (
        <div className="shell-cmd-panel">
          <div className="shell-cmd-field">
            <Search className="shell-cmd-search-icon" size={16} strokeWidth={1.75} aria-hidden="true" />
            <input
              ref={inputRef} className="shell-cmd-input" type="text" value={query}
              onChange={(e) => setQuery(e.target.value)} onKeyDown={onKeyDown}
              role="combobox" aria-expanded="true" aria-controls={listId} aria-autocomplete="list"
              aria-activedescendant={activeDomId}
              aria-label="Search pages, sessions and drills" placeholder="Search or jump to…"
              autoComplete="off" spellCheck={false}
            />
            <kbd className="shell-cmd-esc" aria-hidden="true">Esc</kbd>
          </div>
          <div id={listId} role="listbox" aria-label="Results" className="shell-cmd-list">
            {groups.map((g) => {
              const gid = `${baseId}-g-${g.id}`;
              return (
                <div key={g.id} role="group" aria-labelledby={gid} className="shell-cmd-group">
                  <div id={gid} role="presentation" className="shell-cmd-group-label">{GROUP_LABEL[g.id]}</div>
                  {g.items.map(({ o, i }) => {
                    const Icon = o.icon;
                    return (
                      <div
                        key={o.key} id={optId(o)} role="option" aria-selected={i === activeIdx}
                        aria-busy={busy === o.key || undefined}
                        className="shell-cmd-opt"
                        onMouseMove={() => { if (i !== activeIdx) setActive(i); }}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => { if (!busy) void run(o); }}
                      >
                        <Icon className="shell-cmd-opt-icon" size={16} strokeWidth={1.75} aria-hidden="true" />
                        <span className="shell-cmd-opt-label" title={o.label}>{o.label}</span>
                        {o.hint && <span className="shell-cmd-opt-hint">{busy === o.key ? "Starting…" : o.hint}</span>}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
          <div className="shell-cmd-foot" role="status" hidden={!footer}>{footer}</div>
        </div>
      )}
    </dialog>
  );
}
