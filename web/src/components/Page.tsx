// Page (ui-overhaul.md §4.1, R2, R3): the content column inside the shell's main column. `width` is the content
// column (narrow 760 / default 960 / wide 1280); `rail` sits outside it to the right, so wide + rail is 1280 + 280
// px. The Page is its own size container: at >= 1100px of its width the rail is a side column, below that it stacks
// directly under `header` (pass the PageHeader as `header` on object pages so the rail lands under it). The Page
// owns the gutter and the vertical padding.
import type { ReactNode } from "react";
import "./kit.css";

export interface PageProps {
  width?: "narrow" | "default" | "wide";   // default "default"
  rail?: ReactNode;                         // usually a DetailsRail
  header?: ReactNode;                       // spans content + rail; the rail stacks under it below 1100px
  children: ReactNode;
  className?: string;
}

export default function Page({ width = "default", rail, header, children, className }: PageProps) {
  return (
    <div className={`kp kp--${width}${className ? ` ${className}` : ""}`}>
      <div className={`kp-grid${rail ? " kp-grid--rail" : ""}`}>
        {header ? <div className="kp-head">{header}</div> : null}
        <div className="kp-main">{children}</div>
        {rail ? <div className="kp-rail">{rail}</div> : null}
      </div>
    </div>
  );
}

export { Page };
