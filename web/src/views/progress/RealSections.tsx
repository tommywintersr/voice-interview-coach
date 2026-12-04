// Real view of Progress: the "Repeated questions" tab and the empty state (docs/plans/real-interview-lessons.md, G27).
import { BarChart3, Repeat } from "lucide-react";
import type { ProgressPayload, ProgressSession } from "../../../../server/types.ts";
import EmptyState from "../../components/EmptyState.tsx";
import { hrefs } from "../../shell/routes.ts";
import { monthDay } from "./derive.ts";
import { ADD_REAL_HREF, realEmptyBody, repeatedLine, repeatedList } from "./real.ts";
import "./real.css";

export function RealEmpty({ sessions }: { sessions: ProgressSession[] }) {
  return (
    <EmptyState icon={BarChart3} title="Not enough real interviews yet"
      action={<a className="btn" href={ADD_REAL_HREF}>Add a real interview</a>}>
      {realEmptyBody(sessions)}
    </EmptyState>
  );
}

export function RepeatedQuestions({ data }: { data: ProgressPayload }) {
  const list = repeatedList(data.repeated_questions);
  const byId = new Map(data.sessions.map((s) => [s.id, s]));
  if (list.length === 0) {
    return (
      <div className="pg-panel">
        <EmptyState icon={Repeat} size="inline" title="No question asked twice yet">
          A question shows here once interviewers have asked it in two or more of your real interviews.
        </EmptyState>
      </div>
    );
  }
  return (
    <div className="pg-panel">
      <p className="muted small pg-cap-line">Questions interviewers asked in more than one real interview, most often first. Wording is matched loosely.</p>
      <ul className="pg-rq" aria-label="Questions asked more than once">
        {list.map((q) => (
          <li key={q.text} className="pg-rq-item">
            <p className="pg-rq-text">{q.text}</p>
            <p className="muted small pg-rq-line">{repeatedLine(q)}</p>
            <p className="small pg-rq-links">
              {q.session_ids.map((id, i) => {
                const s = byId.get(id);
                return (
                  <span key={id}>
                    {i > 0 && " · "}
                    <a href={hrefs.session(id)} title={s?.title}>{s ? `${monthDay(s.created_at)} ${s.job_label}` : "Interview"}</a>
                  </span>
                );
              })}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}
