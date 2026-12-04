// Step 3: interviewer voice (radio cards). Initials and hue come from the call screen's helpers (read-only),
// so the colour family matches the call tiles; the colour itself is derived from --accent in setup.css.
import type { CSSProperties } from "react";
import { avatarHue, initials } from "../../call/derive.ts";
import { RadioCards } from "../ChoiceCards.tsx";
import { VOICES } from "../choices.ts";
import type { SetupForm } from "../useSetupForm.ts";

export default function InterviewerStep({ f }: { f: SetupForm }) {
  return (
    <RadioCards
      legend="Voice" name="wz-voice" value={f.voice} onChange={f.setVoice} className="wz-cards--voices"
      hint="The planner picks the interviewer's name and title; this sets the voice."
      options={VOICES.map((v) => ({
        value: v.id, label: v.name, desc: v.desc,
        media: (
          <span className="wz-avatar" aria-hidden="true" style={{ "--wz-hue": String(avatarHue(v.name)) } as CSSProperties}>
            {initials(v.name)}
          </span>
        ),
      }))}
    />
  );
}
