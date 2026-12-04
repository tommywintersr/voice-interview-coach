// DataTable (ui-overhaul.md §4.1, R4, R12, R17): a sortable compact table on desktop (32px rows), the owner's
// ListRows below 768px. Sortable headers are buttons inside a th with aria-sort; the sort icon shows only on the
// sorted column (others on hover and :focus-visible). Numeric columns align end. With rowHref / onRowOpen the
// primary column's cell becomes the row's link (stretched over the row), so its render must not return a link;
// controls in other cells sit above it. No filled buttons in rows (R4).
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { Fragment } from "react";
import type { MouseEvent, ReactNode } from "react";
import { useMedia } from "../shell/useMedia.ts";
import "./kit.css";

export type SortDir = "asc" | "desc";

export interface DataColumn<T, S extends string = string> {
  key: string;
  label: ReactNode;
  render: (row: T) => ReactNode;
  align?: "start" | "end";     // "end" for numbers
  sortKey?: S;                 // makes the header a sort button
  primary?: boolean;           // the row's link cell (default: the first column)
  srLabel?: string;            // header text for screen readers when `label` is an icon or empty (the actions column)
  width?: string;              // CSS width for the column
}

export interface DataTableProps<T, S extends string = string> {
  columns: DataColumn<T, S>[];
  rows: T[];
  rowKey: (row: T) => string;
  renderRow: (row: T) => ReactNode;          // the ListRow used below 768px
  caption: string;                           // the table's name (visually hidden)
  sort?: { key: S; dir: SortDir } | null;
  onSort?: (key: S) => void;                 // the owner flips or sets the direction
  rowHref?: (row: T) => string;
  onRowOpen?: (row: T) => void;              // with rowHref: plain clicks call this, modified clicks follow the link
  selectedKey?: string | null;               // e.g. the row whose Sheet is open
  empty?: ReactNode;                         // shown instead of the table when there are no rows
  className?: string;
}

const PHONE = "(max-width: 767.98px)";

export default function DataTable<T, S extends string = string>({
  columns, rows, rowKey, renderRow, caption, sort, onSort, rowHref, onRowOpen, selectedKey, empty, className,
}: DataTableProps<T, S>) {
  const phone = useMedia(PHONE);
  if (rows.length === 0 && empty !== undefined) return <>{empty}</>;

  if (phone) {
    return (
      <ul className={`lr-list${className ? ` ${className}` : ""}`} aria-label={caption}>
        {rows.map((r) => <Fragment key={rowKey(r)}>{renderRow(r)}</Fragment>)}
      </ul>
    );
  }

  const primaryIdx = Math.max(0, columns.findIndex((c) => c.primary));
  const opens = rowHref !== undefined || onRowOpen !== undefined;

  const openCell = (row: T, content: ReactNode) => {
    if (rowHref) {
      const onClick = onRowOpen
        ? (e: MouseEvent<HTMLAnchorElement>) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            e.preventDefault();
            onRowOpen(row);
          }
        : undefined;
      return <a className="dt-open" href={rowHref(row)} onClick={onClick}>{content}</a>;
    }
    if (onRowOpen) return <button type="button" className="dt-open" onClick={() => onRowOpen(row)}>{content}</button>;
    return <span>{content}</span>;
  };

  return (
    <div className={`dt-wrap${className ? ` ${className}` : ""}`}>
      <table className="dt">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {columns.map((c) => {
              const sorted = sort && c.sortKey !== undefined && sort.key === c.sortKey;
              const ariaSort = sorted ? (sort!.dir === "asc" ? "ascending" : "descending") : undefined;
              const cls = c.align === "end" ? "dt-end" : undefined;
              const labelEl = c.srLabel && !c.label ? <span className="sr-only">{c.srLabel}</span> : c.label;
              return (
                <th key={c.key} scope="col" className={cls} aria-sort={ariaSort} style={c.width ? { width: c.width } : undefined}>
                  {c.sortKey !== undefined && onSort ? (
                    <button type="button" className="dt-sort" onClick={() => onSort(c.sortKey as S)}>
                      <span>{labelEl}</span>
                      {sorted
                        ? (sort!.dir === "asc"
                          ? <ArrowUp className="dt-sort-icon" size={14} strokeWidth={1.75} aria-hidden="true" />
                          : <ArrowDown className="dt-sort-icon" size={14} strokeWidth={1.75} aria-hidden="true" />)
                        : <ArrowUpDown className="dt-sort-icon dt-sort-icon--idle" size={14} strokeWidth={1.75} aria-hidden="true" />}
                    </button>
                  ) : labelEl}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const key = rowKey(r);
            const cls = `dt-row${opens ? " dt-row--open" : ""}${selectedKey === key ? " dt-row--selected" : ""}`;
            return (
              <tr key={key} className={cls}>
                {columns.map((c, i) => {
                  const content = c.render(r);
                  const isPrimary = i === primaryIdx;
                  const tdCls = [isPrimary ? "dt-primary" : "", c.align === "end" ? "dt-end" : ""].filter(Boolean).join(" ") || undefined;
                  return <td key={c.key} className={tdCls}>{isPrimary && opens ? openCell(r, content) : content}</td>;
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length === 0 ? <p className="dt-empty">Nothing to show.</p> : null}
    </div>
  );
}

export { DataTable };
