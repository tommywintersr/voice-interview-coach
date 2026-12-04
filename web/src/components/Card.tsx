// Flat hairline card (R16, R17): wraps the `.card` class. A Card never holds another bordered Card.
import type { ElementType, ReactNode } from "react";
import "./components.css";

export interface CardProps {
  as?: ElementType;
  tone?: "default" | "inset";          // inset = a quiet well on --surface-2
  padding?: "default" | "compact";     // 16 px / 12 px
  className?: string;
  children?: ReactNode;
  id?: string;
}

export default function Card({ as, tone = "default", padding = "default", className, children, id }: CardProps) {
  const Tag: ElementType = as ?? "div";
  const cls = `card${tone === "inset" ? " card--inset" : ""}${padding === "compact" ? " card--compact" : ""}${className ? ` ${className}` : ""}`;
  return <Tag className={cls} id={id}>{children}</Tag>;
}

export { Card };
