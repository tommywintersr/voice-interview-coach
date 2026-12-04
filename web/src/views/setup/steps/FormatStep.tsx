// Step 2: round (radio cards), difficulty, length and interviewer pace (segmented radios: form choices, not views),
// level bar. Long explanations sit in InfoTips next to a one-line caption (R7).
import { Bot, Briefcase, Code, Lightbulb, MessagesSquare, UserRound } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import InfoTip from "../../../components/InfoTip.tsx";
import type { PmLevel, RoundType } from "../../../../../server/types.ts";
import { LEVEL_LABEL, ROUND_LABEL } from "../../../util.ts";
import { RadioCards, Segmented } from "../ChoiceCards.tsx";
import { DIFFICULTIES, LENGTHS, PACES, LEVEL_ORDER, ROUND_DESC, ROUND_ORDER } from "../choices.ts";
import PayQuestionCard from "../PayQuestionCard.tsx";
import type { SetupForm } from "../useSetupForm.ts";

const ROUND_ICON: Record<RoundType, LucideIcon> = {
  recruiter: UserRound,
  hiring_manager: Briefcase,
  behavioral: MessagesSquare,
  product_sense: Lightbulb,
  technical: Code,
  ai_screen: Bot,
};

export default function FormatStep({ f }: { f: SetupForm }) {
  return (
    <>
      <RadioCards
        legend="Round" name="wz-round" value={f.round} onChange={f.setRound}
        options={ROUND_ORDER.map((r) => {
          const Icon = ROUND_ICON[r];
          return {
            value: r, label: ROUND_LABEL[r], desc: ROUND_DESC[r],
            media: <span className="wz-tile" aria-hidden="true"><Icon size={20} /></span>,
          };
        })}
      />
      {f.round === "recruiter" && (
        <PayQuestionCard on={f.payOn} onToggle={f.setPayOn} variant={f.payVariant} onVariant={f.setPayVariant} />
      )}
      <div className="wz-seg-row">
        <Segmented
          legend="Difficulty" name="wz-difficulty" value={f.difficulty} onChange={f.setDifficulty}
          options={DIFFICULTIES.map((d) => ({ value: d.id, label: d.label }))}
        />
        <Segmented
          legend="Length" name="wz-length" value={f.length} onChange={f.setLength}
          options={LENGTHS.map((l) => ({ value: l.id, label: l.label }))}
        />
      </div>
      <Segmented
        legend="Interviewer pace" name="wz-pace" value={f.pace} onChange={f.setPace}
        options={PACES.map((p) => ({ value: p.id, label: p.label }))}
      />
      <div className="wz-caption-row">
        <p className="wz-caption wz-pace-cap">Browser calls only. Your choice is remembered for next time.</p>
        <InfoTip label="What the pace changes">
          How fast the interviewer talks and how long it waits after you stop. Browser calls only; phone calls keep
          their own pace. Your choice is remembered for next time.
        </InfoTip>
      </div>
      <label className="wz-field">
        <span className="wz-label">Level bar</span>
        <select value={f.level} aria-describedby="wz-level-cap" onChange={(e) => f.setLevel(e.target.value as PmLevel | "")}>
          <option value="">Auto (from the job title)</option>
          {LEVEL_ORDER.map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}
        </select>
      </label>
      <div className="wz-caption-row">
        <p id="wz-level-cap" className="wz-caption">Auto reads the level from the job title. Pick one to override it.</p>
        <InfoTip label="How the level bar works">
          Auto reads the level from the job title; you'll see it on the next screen. Pick a level to override it. The
          notes give a rough read against that bar.
        </InfoTip>
      </div>
    </>
  );
}
