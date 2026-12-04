// The one sidebar body (docs/plans/ui-overhaul.md §5.1, §5.3): rendered in the desktop aside (expanded or rail) or in the
// phone drawer, never both, so ThemeSwitch and the nav mount once. Top to bottom: brand + collapse toggle, the quiet
// New interview button, the search trigger, the nav groups with counts, the theme switch.
import { PanelLeftClose, PanelLeftOpen, Search } from "lucide-react";
import BrandMark from "./BrandMark.tsx";
import { PRIMARY_ACTION, visibleSections } from "./nav.ts";
import type { NavCountKey } from "./nav.ts";
import type { Route } from "./routes.ts";
import ThemeSwitch from "./ThemeSwitch.tsx";
import { isMacLike } from "./useSidebar.ts";

export type SidebarMode = "expanded" | "rail" | "drawer";
export type NavCounts = Record<NavCountKey, number>;

const COUNT_SR: Record<NavCountKey, (n: number) => string> = {
  sessions: (n) => `${n} to review`,
};

export interface SidebarContentProps {
  route: Route;
  mode: SidebarMode;
  counts: NavCounts;
  onToggle?: () => void;     // the collapse toggle (aside only)
  onSearch: () => void;      // opens the ⌘K menu
}

export default function SidebarContent({ route, mode, counts, onToggle, onSearch }: SidebarContentProps) {
  const rail = mode === "rail";
  const mod = isMacLike() ? "⌘" : "Ctrl+";
  const newActive = PRIMARY_ACTION.isActive(route);
  const NewIcon = PRIMARY_ACTION.icon;
  const toggleLabel = rail ? "Expand sidebar" : "Collapse sidebar";

  return (
    <div className={`sb-content sb-content--${mode}`}>
      {mode !== "drawer" && (
        <div className="sb-head">
          <BrandMark collapsed={rail} asLink />
          {onToggle && (
            <button
              type="button" className="icon-btn sb-toggle" onClick={onToggle}
              aria-expanded={!rail} aria-controls="sidebar" aria-label={toggleLabel} title={`${toggleLabel} (${mod}B)`}
            >
              {rail ? <PanelLeftOpen size={16} strokeWidth={1.75} aria-hidden="true" /> : <PanelLeftClose size={16} strokeWidth={1.75} aria-hidden="true" />}
            </button>
          )}
        </div>
      )}

      <div className="sb-actions">
        <a className="btn sb-new" href={PRIMARY_ACTION.href} aria-current={newActive ? "page" : undefined}>
          <NewIcon size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="sb-label">{PRIMARY_ACTION.label}</span>
          {rail && <span className="sb-tip" aria-hidden="true">{PRIMARY_ACTION.label}</span>}
        </a>
        <button type="button" className="sb-search" onClick={onSearch} aria-keyshortcuts={isMacLike() ? "Meta+K" : "Control+K"}>
          <Search size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="sb-label">Search…</span>
          {!rail && <kbd className="sb-kbd" aria-hidden="true">{mod}K</kbd>}
          {rail && <span className="sb-tip" aria-hidden="true">Search ({mod}K)</span>}
        </button>
      </div>

      <nav className="sb-nav" aria-label="Main">
        {visibleSections().map((section) => {
          const labelId = `sb-group-${section.id}`;
          return (
            <div className="sb-group" key={section.id}>
              <p className="sb-group-label" id={labelId}>{section.label}</p>
              <ul className="sb-list" aria-labelledby={labelId}>
                {section.items.map((item) => {
                  const active = item.isActive(route);
                  const Icon = item.icon;
                  const n = item.count ? counts[item.count] : 0;
                  const sr = item.count && n > 0 ? COUNT_SR[item.count](n) : null;
                  return (
                    <li key={item.id}>
                      <a className="sb-link" href={item.href} aria-current={active ? "page" : undefined}>
                        <Icon className="sb-icon" size={16} strokeWidth={1.75} aria-hidden="true" />
                        <span className="sb-label">{item.label}</span>
                        {sr && (rail
                          ? <span className="sb-dot" aria-hidden="true" />
                          : <span className="sb-count" aria-hidden="true">{n}</span>)}
                        {sr && <span className="sr-only">, {sr}</span>}
                        {rail && <span className="sb-tip" aria-hidden="true">{item.label}{sr ? ` · ${sr}` : ""}</span>}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>

      <div className="sb-foot">
        <ThemeSwitch compact={rail} />
      </div>
    </div>
  );
}
