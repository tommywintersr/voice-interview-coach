// Level read card (feature 6, gate G4/G8): verdict against a rule-of-thumb bar, evidence with jumps, what to change.
import { Info, TrendingDown, TrendingUp } from "lucide-react";
import type { LevelRead as LevelReadData } from "../../../../../server/types.ts";
import Pill from "../../../components/Pill.tsx";
import { toneToStatus } from "../../../components/status.ts";
import { LEVEL_LABEL } from "../../../util.ts";
import { TimeRef } from "../bits.tsx";
import { readsAs, verdictView } from "./model.ts";
import "./extras.css";

const label = (lvl: string) => LEVEL_LABEL[lvl] ?? lvl;

export default function LevelRead({ level }: { level: LevelReadData }) {
  const v = verdictView(level, label);
  const reads = readsAs(level, label);
  const Icon = v.tone === "warning" ? TrendingDown : v.tone === "success" ? TrendingUp : Info;
  return (
    <section className="rp-sum-block ne-block" aria-labelledby="ne-level-h">
      <h2 className="rp-sum-h ne-h" id="ne-level-h">Level read: {label(level.target)} bar</h2>
      <p className="ne-verdict">
        <Pill status={toneToStatus(v.tone)} icon={Icon}>{v.text}</Pill>
        <span className="ne-conf">{v.confidence}</span>
        {reads && <span className="ne-reads">{reads}</span>}
      </p>

      {level.evidence.length > 0 && (
        <>
          <h3 className="ne-sub">What the read rests on</h3>
          <ul className="ne-list">
            {level.evidence.map((e, i) => (
              <li key={i} className="ne-ev">
                <blockquote className="ne-quote">“{e.quote}”</blockquote>
                <p className="ne-signal">{e.signal} <TimeRef turnIdx={e.turn_idx} quote={e.quote} /></p>
              </li>
            ))}
          </ul>
        </>
      )}

      {level.to_reach_bar.length > 0 && (
        <>
          <h3 className="ne-sub">To reach the bar</h3>
          <ul className="ne-bullets">
            {level.to_reach_bar.map((t, i) => <li key={i}>{t}</li>)}
          </ul>
        </>
      )}

      <p className="ne-caption">Level anchors are rules of thumb, not a company's ladder. A rough read; levels differ by company.</p>
    </section>
  );
}
