// Shared empty state: neutral icon tile, heading, one muted line, one action, optional learn-more link.
// size="page" (default) sits in a bordered card; "inline" has no border, for use inside a container that already has one.
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import "./components.css";

export interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  size?: "page" | "inline";
  learnMore?: { label: string; href: string };
}

export default function EmptyState({ icon: Icon, title, children, action, size = "page", learnMore }: EmptyStateProps) {
  return (
    <div className={`es es--${size}${size === "page" ? " card" : ""}`}>
      <div className="es-icon"><Icon size={22} aria-hidden="true" /></div>
      <h2 className="es-title">{title}</h2>
      {children ? <p className="es-body">{children}</p> : null}
      {action ? <div className="es-action">{action}</div> : null}
      {learnMore ? <a className="es-learn" href={learnMore.href}>{learnMore.label}</a> : null}
    </div>
  );
}

export { EmptyState };
