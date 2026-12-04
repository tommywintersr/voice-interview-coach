// ListRow (ui-overhaul.md §4.1, R8, R12, R16, R17): one divider row inside a `ListRows` container. The whole row is
// the link (href) or button (onClick) via a stretched hit area; `trailing` quiet actions sit above it and stay
// separately clickable. Glance = `meta` (one status pill), summary = `subtitle` (one line, truncated). Long titles
// truncate with a tooltip. Rows are 36px (two-line rows grow; 44px on phone).
import type { ReactNode } from "react";
import "./kit.css";

export interface ListRowProps {
  href?: string;
  onClick?: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  leading?: ReactNode;      // a small icon or avatar
  meta?: ReactNode;         // the row's one status pill, or plain muted facts
  trailing?: ReactNode;     // quiet actions (icon or quiet buttons, or one Menu); never a filled button (R4)
  titleTip?: string;        // tooltip for a truncated title; defaults to `title` when it is a string
  selected?: boolean;       // e.g. the row whose Sheet is open
  indent?: boolean;         // a follow-up under its parent
  current?: boolean;        // aria-current="page" on the link
  className?: string;
}

export default function ListRow({ href, onClick, title, subtitle, leading, meta, trailing, titleTip, selected, indent, current, className }: ListRowProps) {
  const tip = titleTip ?? (typeof title === "string" ? title : undefined);
  const interactive = href !== undefined || onClick !== undefined;
  const titleEl = href !== undefined
    ? <a className="lr-main lr-title" href={href} title={tip} aria-current={current ? "page" : undefined} onClick={onClick ? () => onClick() : undefined}>{title}</a>
    : onClick
      ? <button type="button" className="lr-main lr-title" title={tip} onClick={onClick}>{title}</button>
      : <span className="lr-title" title={tip}>{title}</span>;
  const cls = `lr${interactive ? " lr--link" : ""}${selected ? " lr--selected" : ""}${indent ? " lr--indent" : ""}${className ? ` ${className}` : ""}`;
  return (
    <li className={cls}>
      {leading ? <span className="lr-leading">{leading}</span> : null}
      <span className="lr-text">
        {titleEl}
        {subtitle ? <span className="lr-subtitle">{subtitle}</span> : null}
      </span>
      {meta ? <span className="lr-meta">{meta}</span> : null}
      {trailing ? <span className="lr-trailing">{trailing}</span> : null}
    </li>
  );
}

export interface ListRowsProps {
  children: ReactNode;
  label?: string;          // accessible name of the list
  className?: string;
}

/** The one bordered container that holds divider rows (R16). */
export function ListRows({ children, label, className }: ListRowsProps) {
  return <ul className={`lr-list${className ? ` ${className}` : ""}`} aria-label={label}>{children}</ul>;
}

export { ListRow };
