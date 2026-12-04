// Shared page header (R2, R3, R16). Back link or button, eyebrow, h1 (Newsreader), info tip, summary line, meta, actions, tabs.
// size="page": list and reading pages. size="object": adds the key-facts meta row (callers put the Details toggle in `actions`). size="display": page layout with the display-size title.
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import "./components.css";

export interface PageHeaderProps {
  title: ReactNode;
  eyebrow?: ReactNode;
  subtitle?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  back?: { label: string; href?: string; onClick?: () => void };
  titleId?: string;
  info?: ReactNode;           // an InfoTip shown next to the title
  tabs?: ReactNode;           // a Tabs strip rendered under the header
  size?: "page" | "object" | "display"; // "display": the 32 px title (Home greeting); drops to the 24 px step on phones
}

export default function PageHeader({ title, eyebrow, subtitle, meta, actions, back, titleId, info, tabs, size = "page" }: PageHeaderProps) {
  const backEl = back
    ? back.href
      ? <a className="ph-back" href={back.href} onClick={back.onClick}><ArrowLeft size={16} aria-hidden="true" />{back.label}</a>
      : <button type="button" className="ph-back" onClick={back.onClick}><ArrowLeft size={16} aria-hidden="true" />{back.label}</button>
    : null;
  return (
    <div className={`ph ph--${size}${tabs ? " ph--tabs" : ""}`}>
      {backEl}
      <div className="ph-row">
        <div className="ph-text">
          {eyebrow ? <div className="eyebrow ph-eyebrow">{eyebrow}</div> : null}
          <div className="ph-titlerow">
            <h1 className="ph-title" id={titleId}>{title}</h1>
            {info ? <span className="ph-info">{info}</span> : null}
          </div>
          {subtitle ? <p className="ph-subtitle">{subtitle}</p> : null}
          {meta ? <div className="ph-meta">{meta}</div> : null}
        </div>
        {actions ? <div className="ph-actions">{actions}</div> : null}
      </div>
      {tabs ? <div className="ph-tabs">{tabs}</div> : null}
    </div>
  );
}

export { PageHeader };
