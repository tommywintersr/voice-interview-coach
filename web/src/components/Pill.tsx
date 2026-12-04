// Shared presentational pill (feedback-ui.md §3.1). No onClick, no role: wrap in a <button> for a clickable chip.
// `status` (R12, soft only) wins over `tone`; `tone` keeps rendering every current tone until callers move over.
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { Status } from "./status.ts";
import "./components.css";

export type PillTone = "neutral" | "accent" | "success" | "warning" | "danger" | "info";
export interface PillProps {
  tone?: PillTone;              // default "neutral"
  status?: Status;              // good | watch | problem | neutral; wins over tone, always soft
  variant?: "soft" | "solid";   // default "soft"; solid is for the accent tone only
  size?: "sm" | "md";           // default "md"; sm for counts and inline tags
  icon?: LucideIcon;            // 14px (sm 12px), aria-hidden
  lead?: "spinner" | "dot";     // status-pill lead mark for in-progress and live states
  bold?: boolean;               // bold label (a neutral "Ready" or "Partly better")
  children: ReactNode;          // always visible text; colour is never the only signal
  srLabel?: string;             // replaces the visible text for screen readers ("5" read as "5 items")
  title?: string;
  className?: string;
}

export default function Pill({ tone = "neutral", status, variant = "soft", size = "md", icon: Icon, lead, bold, children, srLabel, title, className }: PillProps) {
  const kind = status ? `pill--s-${status}` : `pill--${tone}`;
  const cls = `pill ${kind} pill--${status ? "soft" : variant} pill--${size}${bold ? " pill--bold" : ""}${className ? ` ${className}` : ""}`;
  const leadEl = lead ? <span className={`pill-lead pill-lead--${lead}`} aria-hidden="true" /> : null;
  const icon = Icon ? <Icon className="pill-icon" size={size === "sm" ? 12 : 14} aria-hidden="true" strokeWidth={2.25} /> : null;
  if (srLabel) {
    return (
      <span className={cls} title={title}>
        {leadEl}{icon}
        <span aria-hidden="true">{children}</span>
        <span className="sr-only">{srLabel}</span>
      </span>
    );
  }
  return <span className={cls} title={title}>{leadEl}{icon}{children}</span>;
}

/** A status pill: `status` is required; the pill is soft and carries text. */
export function StatusPill(props: Omit<PillProps, "tone" | "variant" | "status"> & { status: Status }) {
  return <Pill {...props} />;
}

export { Pill };
