// Phone shell (< 768 px; docs/plans/ui-overhaul.md §5.3): a sticky top bar (Menu, brand, New interview icon button) and
// a left drawer (kit Sheet side="left") with the same SidebarContent. The drawer closes on Escape and scrim click (Sheet),
// on a route change and when the viewport crosses 768 px (AppShell); focus returns to the Menu button (Sheet).
import { Menu } from "lucide-react";
import Sheet from "../components/Sheet.tsx";
import BrandMark from "./BrandMark.tsx";
import { PRIMARY_ACTION } from "./nav.ts";
import SidebarContent from "./SidebarContent.tsx";
import type { NavCounts } from "./SidebarContent.tsx";
import type { Route } from "./routes.ts";

export default function MobileBar(props: {
  route: Route; counts: NavCounts; drawerOpen: boolean; onDrawer: (open: boolean) => void; onSearch: () => void;
}) {
  const { route, counts, drawerOpen, onDrawer, onSearch } = props;
  const NewIcon = PRIMARY_ACTION.icon;
  const newActive = PRIMARY_ACTION.isActive(route);
  const attention = counts.sessions > 0;

  return (
    <>
      <header className="sb-topbar">
        <button
          type="button" className="icon-btn sb-topbar-btn sb-menu-btn" aria-label="Menu"
          aria-expanded={drawerOpen} aria-controls="sb-drawer" onClick={() => onDrawer(true)}
        >
          <Menu size={20} strokeWidth={1.75} aria-hidden="true" />
          {attention && <span className="sb-dot sb-menu-dot" aria-hidden="true" />}
        </button>
        <BrandMark asLink />
        <span className="sb-topbar-space" />
        <a
          className="btn sb-topbar-btn sb-topbar-new" href={PRIMARY_ACTION.href}
          aria-label={PRIMARY_ACTION.label} aria-current={newActive ? "page" : undefined}
        >
          <NewIcon size={20} strokeWidth={1.75} aria-hidden="true" />
        </a>
      </header>
      <Sheet id="sb-drawer" className="sb-drawer" open={drawerOpen} onClose={() => onDrawer(false)} title="Menu" hideTitle side="left" closeLabel="Close menu">
        {drawerOpen && <SidebarContent route={route} mode="drawer" counts={counts} onSearch={onSearch} />}
      </Sheet>
    </>
  );
}
