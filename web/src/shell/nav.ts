// Data-driven nav (ui-shell-wizard.md §3.5; docs/plans/ui-overhaul.md §5.1, §5.4, §14). Order in the array is the nav order.
import { Dumbbell, FileAudio, House, LayoutList, MessagesSquare, PanelLeft, Plus, Snail, SunMoon, TrendingUp } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { hrefs } from "./routes.ts";
import type { Route } from "./routes.ts";

/** Which sidebar counter an item shows (R6, §5.5). */
export type NavCountKey = "sessions";

export interface NavItem {
  id: string; label: string; href: string; icon: LucideIcon;
  isActive: (r: Route) => boolean;
  count?: NavCountKey;
  hidden?: boolean;            // built-but-off, or not built yet
}
export interface NavSection { id: string; label: string; items: NavItem[]; hidden?: boolean }

export const NAV_SECTIONS: NavSection[] = [
  { id: "practice", label: "Practice", items: [
    { id: "home", label: "Home", href: hrefs.home(), icon: House,
      isActive: (r) => r.name === "home" },
    { id: "sessions", label: "Sessions", href: hrefs.list(), icon: LayoutList, count: "sessions",
      isActive: (r) => r.name === "list" || r.name === "session" },
    { id: "drills", label: "Drills", href: hrefs.drills(), icon: Dumbbell,
      isActive: (r) => r.name === "drills" },
    { id: "progress", label: "Progress", href: hrefs.progress(), icon: TrendingUp,
      isActive: (r) => r.name === "progress" },
  ] },
  // VISION slots, hidden until built (data only; nothing renders them):
  { id: "profile", label: "Profile", hidden: true, items: [] },
  { id: "search", label: "Search", hidden: true, items: [] },
  { id: "applications", label: "Applications", hidden: true, items: [] },
];

/** The one New interview control (sidebar top, phone top bar); rendered quiet (R4). */
export const PRIMARY_ACTION = {
  id: "new", label: "New interview", href: hrefs.newInterview(), icon: Plus,
  isActive: (r: Route) => r.name === "new",
};

/** Drops hidden sections, hidden items and sections left empty. */
export function visibleSections(): NavSection[] {
  return NAV_SECTIONS
    .filter((s) => !s.hidden)
    .map((s) => ({ ...s, items: s.items.filter((i) => !i.hidden) }))
    .filter((s) => s.items.length > 0);
}

export function visibleItems(): NavItem[] {
  return visibleSections().flatMap((s) => s.items);
}

/* ---------------- ⌘K commands (§5.6) ---------------- */

export type CommandActionId = "theme" | "sidebar" | "motion";
export type NavCommand =
  | { id: string; label: string; group: "goto" | "do"; icon: LucideIcon; href: string }
  | { id: string; label: string; group: "do"; icon: LucideIcon; action: CommandActionId };

/** "Go to" (every visible nav page) then "Do". */
export const NAV_COMMANDS: NavCommand[] = [
  ...visibleItems().map((i): NavCommand => ({ id: `goto:${i.id}`, label: i.label, group: "goto", icon: i.icon, href: i.href })),
  { id: "do:new", label: PRIMARY_ACTION.label, group: "do", icon: PRIMARY_ACTION.icon, href: PRIMARY_ACTION.href },
  { id: "do:add-real", label: "Add a real interview", group: "do", icon: FileAudio, href: hrefs.list("tab=real&add=1") },
  { id: "do:debrief", label: "Debrief a real interview", group: "do", icon: MessagesSquare, href: hrefs.list("tab=real&debrief=1") },
  { id: "do:theme", label: "Toggle theme", group: "do", icon: SunMoon, action: "theme" },
  { id: "do:motion", label: "Toggle reduced animation", group: "do", icon: Snail, action: "motion" },
  { id: "do:sidebar", label: "Toggle sidebar", group: "do", icon: PanelLeft, action: "sidebar" },
];
