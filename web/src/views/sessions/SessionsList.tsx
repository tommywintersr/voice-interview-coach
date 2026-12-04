// Pure list markup: items, now and filters in; day groups of divider rows out (ui-overhaul.md §7.1, R16).
import { AudioLines, SearchX } from "lucide-react";
import type { SessionListItem } from "../../../../server/types.ts";
import EmptyState from "../../components/EmptyState.tsx";
import { ListRows } from "../../components/ListRow.tsx";
import { hrefs } from "../../shell/routes.ts";
import SessionRow from "./SessionRow.tsx";
import { applyFilters, groupByDay, sectionOf } from "./derive.ts";
import type { KindFilter, SessionSection, StatusFilter } from "./derive.ts";
import "./sessions.css";

export interface SessionsListProps {
  items: SessionListItem[];
  now: Date;
  query?: string;
  status?: StatusFilter;
  kind?: KindFilter;
  isReview?: (i: SessionListItem) => boolean;
  onClearFilters?: () => void;
  section?: SessionSection;        // which tab's items to list (default practice)
  onDebrief?: () => void;          // Real tab empty state: opens the debrief Sheet
  onAddReal?: () => void;          // Real tab empty state: opens the "Add a real interview" Sheet
}

export default function SessionsList({ items: all, now, query = "", status = "all", kind = "all", isReview, onClearFilters, section = "practice", onDebrief, onAddReal }: SessionsListProps) {
  const items = all.filter((i) => sectionOf(i) === section);
  if (items.length === 0 && section === "real") {
    return (
      <EmptyState
        icon={AudioLines}
        title="No real interviews yet."
        action={(
          <span className="ss-empty-actions">
            {onAddReal && <button type="button" className="btn btn-primary" onClick={onAddReal}>Add a recording</button>}
            <button type="button" className="btn" onClick={onDebrief}>Debrief a real interview</button>
          </span>
        )}
      >
        Upload a recording of a real interview, or debrief one by voice. They show up here, apart from practice.
      </EmptyState>
    );
  }
  if (items.length === 0) {
    return (
      <EmptyState
        icon={AudioLines}
        title="No sessions yet."
        action={<a className="btn" href={hrefs.newInterview()}>Start practice</a>}
      >
        Run a 10-minute recruiter screen to get your first feedback.
      </EmptyState>
    );
  }
  const shown = applyFilters(items, query, status, section === "real" ? "all" : kind, isReview, section);
  if (shown.length === 0) {
    const onlyReview = kind === "review" && status === "all" && !query.trim();
    return (
      <EmptyState
        icon={SearchX}
        title={onlyReview ? "Nothing needs review. You're all caught up." : "No sessions match."}
        action={onClearFilters ? <button type="button" className="btn" onClick={onClearFilters}>{onlyReview ? "Show all sessions" : "Clear filters"}</button> : undefined}
      />
    );
  }
  return (
    <div className="ss-groups">
      {groupByDay(shown, now).map((g, i) => (
        <section key={`${g.label}-${i}`} className="ss-group" aria-labelledby={`ss-day-${i}`}>
          <h2 className="ss-day" id={`ss-day-${i}`}>{g.label}</h2>
          <ListRows label={g.label}>
            {g.items.map((it) => <SessionRow key={it.id} item={it} />)}
          </ListRows>
        </section>
      ))}
    </div>
  );
}
