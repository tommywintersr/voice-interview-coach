// "Pay question" card on the notes page (pay-rehearsal.md §2.5, §2.7). Mounted in NotesExtras for pay-question sessions.
// The note and quote arrive already masked ([amount]); nothing here adds or unmasks a figure.
import { CircleDashed, Minus, ThumbsDown, ThumbsUp } from "lucide-react";
import type { PracticalReview } from "../../../../../server/types.ts";
import Pill from "../../../components/Pill.tsx";
import type { PillTone } from "../../../components/Pill.tsx";
import { toneToStatus } from "../../../components/status.ts";
import { payVariantLabel } from "../../setup/summaries.ts";
import { TimeRef } from "../bits.tsx";
import "./practical.css";

const RATING: Record<PracticalReview["rating"], { text: string; tone: PillTone; icon: typeof Minus }> = {
  strong: { text: "Strong", tone: "success", icon: ThumbsUp },
  ok: { text: "OK", tone: "neutral", icon: Minus },
  weak: { text: "Needs work", tone: "warning", icon: ThumbsDown },
  not_asked: { text: "Not asked", tone: "neutral", icon: CircleDashed },
};

export default function PracticalSection({ practical }: { practical: PracticalReview }) {
  const r = RATING[practical.rating];
  return (
    <section className="rp-sum-block practical-block" aria-labelledby="practical-h">
      <h2 className="rp-sum-h practical-h" id="practical-h">Pay question: {payVariantLabel(practical.kind)}</h2>
      <p className="practical-verdict"><Pill status={toneToStatus(r.tone)} icon={r.icon}>{r.text}</Pill></p>

      {!practical.asked || practical.rating === "not_asked" ? (
        <p className="practical-note">The interviewer did not ask the practical question in this call.</p>
      ) : (
        <>
          {practical.note && <p className="practical-note">{practical.note}</p>}
          {practical.quote && (
            <figure className="practical-ev">
              <blockquote className="practical-quote">“{practical.quote}”</blockquote>
              {practical.turn_idx !== null && (
                <figcaption className="practical-ref"><TimeRef turnIdx={practical.turn_idx} quote={practical.quote} /></figcaption>
              )}
            </figure>
          )}
          {practical.try_next && (
            <>
              <h3 className="practical-sub">Try next</h3>
              <p className="practical-try">{practical.try_next}</p>
            </>
          )}
        </>
      )}

      <p className="practical-caption">Amounts you said are masked in these notes. The transcript and recording on this computer keep them.</p>
    </section>
  );
}
