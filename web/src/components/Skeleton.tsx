// Loading blocks in --surface-2 shaped like the content (R15). The parent sets aria-busy.
import type { CSSProperties } from "react";
import "./components.css";

export interface SkeletonProps {
  shape?: "line" | "tile" | "row" | "header";
  lines?: number;                      // shape "line": how many lines (the last is shorter)
  width?: string | number;
  className?: string;
}

export default function Skeleton({ shape = "line", lines = 1, width, className }: SkeletonProps) {
  const style: CSSProperties | undefined = width !== undefined ? { width } : undefined;
  const cls = (extra = "") => `skeleton skeleton--${shape}${extra}${className ? ` ${className}` : ""}`;
  if (shape === "line" && lines > 1) {
    return (
      <span className="skeleton-lines" aria-hidden="true">
        {Array.from({ length: lines }, (_, i) => (
          <span key={i} className={cls()} style={i === lines - 1 ? { width: width ?? "60%" } : style} />
        ))}
      </span>
    );
  }
  return <span className={cls()} style={style} aria-hidden="true" />;
}

export { Skeleton };
