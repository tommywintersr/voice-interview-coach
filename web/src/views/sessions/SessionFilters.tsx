// The Sessions Filter popover (R9): the status filter with counts. Controlled; rendered by Sessions only above
// FILTER_MIN_SESSIONS, next to the search field. What it applied shows as a removable chip under the toolbar.
import { ListFilter } from "lucide-react";
import { useId } from "react";
import type { SessionListItem } from "../../../../server/types.ts";
import Popover from "../../components/Popover.tsx";
import { countByGroup, STATUS_FILTERS, STATUS_GROUP_LABEL } from "./derive.ts";
import type { StatusFilter } from "./derive.ts";
import "./sessions.css";

export const statusLabel = (f: StatusFilter): string => (f === "all" ? "All" : STATUS_GROUP_LABEL[f]);

export interface SessionFiltersProps {
  items: SessionListItem[];
  status: StatusFilter;
  onStatus: (s: StatusFilter) => void;
}

export default function SessionFilters({ items, status, onStatus }: SessionFiltersProps) {
  const name = useId();
  const counts = countByGroup(items);
  return (
    <Popover
      label="Filter sessions"
      className="ss-pop"
      trigger={{ className: "btn", children: <><ListFilter size={16} strokeWidth={1.75} aria-hidden="true" />Filter{status !== "all" ? <span className="kit-count">1</span> : null}</> }}
    >
      <p className="pop-title">Filter sessions</p>
      <fieldset className="ss-fs">
        <legend className="ss-legend">Status</legend>
        {STATUS_FILTERS.map((f) => (
          <label key={f} className="ss-radio">
            <input type="radio" name={name} value={f} checked={status === f} onChange={() => onStatus(f)} />
            <span>{statusLabel(f)}</span>
            <span className="kit-count">{counts[f]}</span>
          </label>
        ))}
      </fieldset>
    </Popover>
  );
}
