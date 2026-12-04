// "Follow up on your {round} from {date}? Use it" (§4.4). Shown only when !followId && candidates.length > 0.
import { GitBranch } from "lucide-react";
import { suggestionText } from "./summaries.ts";
import type { SetupForm } from "./useSetupForm.ts";

export default function FollowSuggestion({ f }: { f: SetupForm }) {
  const s = f.suggestion;
  if (!s) return null;
  return (
    <p className="wz-suggest">
      <GitBranch size={16} aria-hidden="true" className="wz-suggest-icon" />
      <span>{suggestionText(s)}</span>{" "}
      <button type="button" className="btn btn-quiet btn-sm" onClick={() => f.chooseFollow(s.id)}>Use it</button>
    </p>
  );
}
