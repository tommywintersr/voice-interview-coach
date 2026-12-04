// Call-style stage (review-player.md §4.3): two read-only ParticipantTiles; the tile of the speaker under the playhead
// glows. aria-hidden: the speaker is in the visible "… speaking" text.
import { memo } from "react";
import { ParticipantTile } from "../../call/ParticipantTile.tsx";
import { initials, pairHues } from "../../call/derive.ts";
import "../../call.css";
import { usePlayback, usePlaybackNow } from "./playback.tsx";

export default memo(function ReviewStage({ name, title }: { name: string; title: string }) {
  const { mode } = usePlayback();
  const { speaker, playing } = usePlaybackNow();
  const [hueThem, hueYou] = pairHues(name, "You");
  const glow = mode !== "audio";
  // A real upload's interviewer has no name, so name and title can both be "Interviewer": show it once.
  const plateTitle = title.trim().toLowerCase() === name.trim().toLowerCase() ? "" : title;
  return (
    <div className="rp-stage" aria-hidden="true" data-playing={playing && mode !== "transcript" ? "true" : "false"}>
      <ParticipantTile
        kind="interviewer" initials={initials(name)} hue={hueThem} plateName={name} plateTitle={plateTitle}
        label={`${name}, interviewer`} active={glow && speaker === "assistant"} showMeter={false}
      />
      <ParticipantTile
        kind="self" initials={initials("You")} hue={hueYou} plateName="You" plateTitle="Candidate"
        label="You" active={glow && speaker === "user"} showMeter={false}
      />
    </div>
  );
});
