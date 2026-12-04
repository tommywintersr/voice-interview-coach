// Desktop sidebar (>= 768 px; docs/plans/ui-overhaul.md §5.1-5.2): sticky, full height, --nav-bg with a hairline
// right border. The collapse toggle is the same element in both states, so focus stays on it.
import SidebarContent from "./SidebarContent.tsx";
import type { NavCounts } from "./SidebarContent.tsx";
import type { Route } from "./routes.ts";
import type { SidebarState } from "./useSidebar.ts";

export default function Sidebar(props: {
  route: Route; state: SidebarState; counts: NavCounts; onToggle: () => void; onSearch: () => void;
}) {
  const { route, state, counts, onToggle, onSearch } = props;
  return (
    <aside className="sb" id="sidebar" data-state={state} aria-label="Sidebar">
      <SidebarContent route={route} mode={state} counts={counts} onToggle={onToggle} onSearch={onSearch} />
    </aside>
  );
}
