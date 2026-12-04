// Shared callout (ui-shell-wizard.md §11.1): the .fb-banner recipe, tone over surface with a tone border.
import { AlertTriangle, CheckCircle2, Info, XCircle, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import "./components.css";

export type CalloutTone = "info" | "warning" | "danger" | "success";
export interface CalloutProps {
  tone: CalloutTone;
  icon?: LucideIcon;
  title?: ReactNode;
  children?: ReactNode;
  role?: "alert" | "status";
  size?: "sm";               // tighter padding for callouts inside rows and sheets
  className?: string;
}

const DEFAULT_ICON: Record<CalloutTone, LucideIcon> = {
  info: Info, warning: AlertTriangle, danger: XCircle, success: CheckCircle2,
};

export default function Callout({ tone, icon, title, children, role, size, className }: CalloutProps) {
  const Icon = icon ?? DEFAULT_ICON[tone];
  return (
    <div className={`co co--${tone}${size ? ` co--${size}` : ""}${className ? ` ${className}` : ""}`} role={role}>
      <Icon className="co-icon" size={size === "sm" ? 16 : 18} aria-hidden="true" />
      <div className="co-body">
        {title ? <div className="co-title">{title}</div> : null}
        {children ? <div className="co-text">{children}</div> : null}
      </div>
    </div>
  );
}

export { Callout };
