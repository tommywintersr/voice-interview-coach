// The review player (review-player.md §3, §4): stage, timeline, controls and the recording status line.
import { memo } from "react";
import type { MarkerStack, TickStack } from "../review/model.ts";
import { AudioStatusLine } from "../AudioPlayer.tsx";
import Controls from "./Controls.tsx";
import ReviewStage from "./ReviewStage.tsx";
import Timeline from "./Timeline.tsx";
import "./player.css";

export default memo(function ReviewPlayer({ name, title, onMarker, onTick }: {
  name: string;
  title: string;
  onMarker: (s: MarkerStack) => void;
  onTick: (t: TickStack) => void;
}) {
  return (
    <section className="rp-player" aria-label="Call replay">
      <ReviewStage name={name} title={title} />
      <Timeline name={name} onMarker={onMarker} onTick={onTick} />
      <Controls name={name} />
      <AudioStatusLine />
    </section>
  );
});
