// The ready screen's hero card: interviewer avatar (same hue as the green room), name, counts, context lines, topics.
import { GitBranch, Paperclip } from "lucide-react";
import type { Session } from "../../../../server/types.ts";
import Card from "../../components/Card.tsx";
import Pill from "../../components/Pill.tsx";
import { initials } from "../call/derive.ts";
import { monthDay as monDay, ROUND_LABELS } from "../feedback/derive.ts";
import "./prepare.css";

export default function PlanHero({ session: s }: { session: Session }) {
  const p = s.plan_summary!;
  const ctx = p.context;
  const using = ctx ? [
    ctx.resume_label ? `${ctx.resume_label}${ctx.resume_sent_on ? `, sent ${monDay(ctx.resume_sent_on)}` : ""}` : null,
    ctx.linkedin_date ? `LinkedIn (${monDay(ctx.linkedin_date)})` : null,
    ctx.notes ? "your notes" : null,
  ].filter((x): x is string => !!x) : [];
  const hasCtx = !!ctx && (!!ctx.follow_up || using.length > 0);
  return (
    <Card as="section" className="pp-hero" id="pp-hero">
      <div className="pp-who">
        <span className="pp-avatar" aria-hidden="true">
          <span>{initials(p.interviewer.name)}</span>
        </span>
        <div className="pp-who-text">
          <div className="eyebrow">Your interviewer</div>
          <h2 className="pp-name">{p.interviewer.name}</h2>
          <p className="pp-role">{p.interviewer.title}</p>
          <p className="pp-counts">{p.core_count} core questions, {p.optional_count} optional. Based on {p.basis === "jd" ? "the job description" : p.basis === "company_role" ? "company and role" : "your topic"}.</p>
        </div>
      </div>
      {hasCtx && ctx && (
        <div className="pp-ctx">
          {ctx.follow_up && (
            <p className="pp-ctx-line">
              <GitBranch size={16} aria-hidden="true" />
              <span>
                Follow-up to <a href={`#/s/${encodeURIComponent(ctx.follow_up.id)}`}>{ROUND_LABELS[ctx.follow_up.round]}{ctx.follow_up.interviewer_name ? ` with ${ctx.follow_up.interviewer_name}` : ""}, {monDay(ctx.follow_up.created_at)}</a>.
                {" "}{!ctx.follow_up.handoff_ok
                  ? "The handoff note could not be written, so the plan does not use it."
                  : ctx.follow_up.handoff_shared ? "The interviewer has the handoff note." : "The handoff note is for planning only."}
              </span>
            </p>
          )}
          {using.length > 0 && (
            <p className="pp-ctx-line"><Paperclip size={16} aria-hidden="true" /><span>Using: {using.join(" · ")}</span></p>
          )}
        </div>
      )}
      {p.topics.length > 0 && (
        <ul className="pp-chips" aria-label="Topics">
          {p.topics.map((t) => <li key={t}><Pill size="sm">{t}</Pill></li>)}
        </ul>
      )}
    </Card>
  );
}
