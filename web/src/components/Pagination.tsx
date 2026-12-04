// Pagination (ui-overhaul.md §4.1, R17): "1–50 of 141" with Previous / Next. Pages are 1-based; the owner resets
// to page 1 on any view, filter or sort change. Renders nothing when there is nothing to page.
import { ChevronLeft, ChevronRight } from "lucide-react";
import "./kit.css";

export interface PaginationProps {
  page: number;          // 1-based
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
  label?: string;        // the nav's accessible name (default "Pages")
  noun?: string;         // screen-reader wording for the range ("jobs")
}

export default function Pagination({ page, pageSize, total, onPage, label = "Pages", noun }: PaginationProps) {
  if (total <= 0 || pageSize <= 0) return null;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const p = Math.min(Math.max(1, page), pages);
  const from = (p - 1) * pageSize + 1;
  const to = Math.min(total, p * pageSize);
  return (
    <nav className="pgn" aria-label={label}>
      <span className="pgn-range" aria-live="polite">
        {from}–{to} of {total}{noun ? <span className="sr-only"> {noun}</span> : null}
      </span>
      {pages > 1 ? (
        <>
          <button type="button" className="btn btn-sm pgn-btn" disabled={p <= 1} onClick={() => onPage(p - 1)}>
            <ChevronLeft size={16} strokeWidth={1.75} aria-hidden="true" />Previous
          </button>
          <button type="button" className="btn btn-sm pgn-btn" disabled={p >= pages} onClick={() => onPage(p + 1)}>
            Next<ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </>
      ) : null}
    </nav>
  );
}

export { Pagination };
