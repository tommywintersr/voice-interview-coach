// The mixed-set card (Gate 11): three drills in a row on different skills, each its own call. Locked until two skills have a finished take.
import type { RepOverview } from "../../../../server/types.ts";
import { competencyLabel, MIX_LOCKED, mixCopy } from "./derive.ts";
import "../drill/drill.css";
import "./reps.css";

export default function MixCard(props: {
  mix: RepOverview["mix"];
  labels: Record<string, string>;      // item id -> label
  busy: boolean;
  primary?: boolean;                   // the page's filled primary (only when there is no suggestion)
  onStart: () => void;
}) {
  const { mix, labels, busy, primary, onStart } = props;
  if (!mix || mix.item_ids.length < 2) {
    return (
      <section className="card dr-mix dr-mix--locked" aria-label="Mixed set">
        <h3 className="dr-card-h">Mixed set</h3>
        <p className="rt-muted dr-card-p">{MIX_LOCKED}</p>
      </section>
    );
  }
  return (
    <section className="card dr-mix" aria-label="Mixed set">
      <h3 className="dr-card-h">Mixed set</h3>
      <p className="dr-card-p">{mixCopy(mix.item_ids.length)}</p>
      <ol className="dr-mix-list">
        {mix.item_ids.map((id, i) => (
          <li key={id}>
            <b>{labels[id] ?? id}</b>
            <span className="rt-muted"> · {competencyLabel(mix.competencies[i] ?? "")}</span>
          </li>
        ))}
      </ol>
      <div className="dr-card-foot">
        <button type="button" className={`btn${primary ? " btn-primary" : ""}`} disabled={busy} onClick={onStart}>
          Start mixed set
        </button>
      </div>
    </section>
  );
}
