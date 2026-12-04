// AI screen report (feature 7, gate G4): what the hiring team would see after an AI screen.
import type { QuestionRef, ScreenReport as ScreenReportData } from "../../../../../server/types.ts";
import Pill from "../../../components/Pill.tsx";
import { toneToStatus } from "../../../components/status.ts";
import { TimeRef } from "../bits.tsx";
import { qualView, topicLabel, topicRatingView } from "./model.ts";
import "./extras.css";

export default function ScreenReport({ report, questions }: { report: ScreenReportData; questions: QuestionRef[] | null }) {
  return (
    <section className="rp-sum-block ne-block" aria-labelledby="ne-screen-h">
      <h2 className="rp-sum-h ne-h" id="ne-screen-h">What the hiring team would see</h2>
      <p className="ne-summary">{report.summary}</p>

      {(report.pros.length > 0 || report.cons.length > 0) && (
        <div className="ne-cols">
          {report.pros.length > 0 && (
            <div>
              <h3 className="ne-sub">Pros</h3>
              <ul className="ne-bullets">{report.pros.map((t, i) => <li key={i}>{t}</li>)}</ul>
            </div>
          )}
          {report.cons.length > 0 && (
            <div>
              <h3 className="ne-sub">Cons</h3>
              <ul className="ne-bullets">{report.cons.map((t, i) => <li key={i}>{t}</li>)}</ul>
            </div>
          )}
        </div>
      )}

      {report.topics.length > 0 && (
        <>
          <h3 className="ne-sub">Topics</h3>
          <ul className="ne-list">
            {report.topics.map((t, i) => {
              const v = topicRatingView(t.rating);
              return (
                <li key={i} className="ne-ev">
                  <p className="ne-row"><strong>{topicLabel(questions, t.question_id)}</strong> <Pill status={toneToStatus(v.tone)}>{v.text}</Pill></p>
                  <p className="ne-signal">{t.finding}{t.turn_idx !== null && <> <TimeRef turnIdx={t.turn_idx} /></>}</p>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {report.min_quals.length > 0 && (
        <>
          <h3 className="ne-sub">Must-haves</h3>
          <ul className="ne-list">
            {report.min_quals.map((q, i) => {
              const v = qualView(q.confirmed);
              return (
                <li key={i} className="ne-ev">
                  <p className="ne-row"><strong>{q.requirement}</strong> <Pill status={toneToStatus(v.tone)}>{v.text}</Pill></p>
                  {q.quote && <blockquote className="ne-quote">“{q.quote}”</blockquote>}
                  {q.turn_idx !== null && <p className="ne-signal"><TimeRef turnIdx={q.turn_idx} quote={q.quote} /></p>}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {report.questions_asked.length > 0 && (
        <>
          <h3 className="ne-sub">Questions you asked</h3>
          <ul className="ne-list">
            {report.questions_asked.map((q, i) => (
              <li key={i} className="ne-ev">
                <blockquote className="ne-quote">“{q.quote}”</blockquote>
                <p className="ne-signal">{q.note} <TimeRef turnIdx={q.turn_idx} quote={q.quote} /></p>
              </li>
            ))}
          </ul>
        </>
      )}

      <p className="ne-caption">A practice read of how an AI screener's report could look. Real screens differ by company.</p>
    </section>
  );
}
