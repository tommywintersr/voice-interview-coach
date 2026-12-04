// Offline checks for derive.quickStats (review-player.md Gate 27). Run: pnpm exec tsx web/src/views/feedback/check-quickstats.ts
import assert from "node:assert/strict";
import type { DeliveryMetrics, RealSpec, Session, SessionDetail } from "../../../../server/types.ts";
import { quickStats } from "./derive.ts";
import { transcriptText } from "./exportText.ts";
import { FILLERS_NOT_COUNTED, FILLERS_NOT_COUNTED_LINE, nextRoundHref, REAL_RETAKE_NOTICE, realDateLong, realRoundLabel, realSourceLabel, transcriptionLine } from "./real.ts";

function detail(delivery: DeliveryMetrics | null): SessionDetail {
  return {
    session: { id: "x", started_at: null, ended_at: null } as unknown as SessionDetail["session"],
    feedback_markdown: null, transcript: null, feedback: null, delivery, feedback_meta: null, questions: null, basis: null,
  };
}
const base: DeliveryMetrics = {
  answers: [], talk_ratio: 0.8, candidate_interruptions: null, interruptions_both_directions: null, hedges: {}, call_minutes: 5,
};
const offsets = new Map<number, number | null>();
let pass = 0;
const check = (name: string, fn: () => void) => { fn(); pass++; console.log(`PASS ${name}`); };

check("no delivery: not measured", () => {
  const q = quickStats(detail(null), offsets);
  assert.equal(q.longest, null);
  assert.equal(q.longestWhy, "not_measured");
  assert.equal(q.answers, null);
  assert.equal(q.fillersTotal, null);
  assert.equal(q.wpm, null);
});
check("delivery with zero answers: no_answers", () => {
  const q = quickStats(detail(base), offsets);
  assert.equal(q.answers, 0);
  assert.equal(q.longest, null);
  assert.equal(q.longestWhy, "no_answers");
  assert.equal(q.talkPct, 80);
});
check("longest answer is the max seconds; longestWhy null", () => {
  const q = quickStats(detail({
    ...base,
    answers: [
      { turn_idx: 3, words: 100, seconds: 40, estimated: false, flag: null },
      { turn_idx: 7, words: 200, seconds: 90, estimated: false, flag: null },
      { turn_idx: 9, words: 50, seconds: 15, estimated: true, flag: "short" },
    ],
  }), offsets);
  assert.equal(q.answers, 3);
  assert.equal(q.longest?.turn_idx, 7);
  assert.equal(q.longest?.seconds, 90);
  assert.equal(q.longestWhy, null);
});
check("speech: fillers summed, wpm rounded", () => {
  const q = quickStats(detail({
    ...base,
    speech: { fillers: { um: 3, uh: 2, erm: 1 }, fillers_per_min: 2.1, wpm_median: 147.6, user_speaking_sec: 300 },
  }), offsets);
  assert.equal(q.fillersTotal, 6);
  assert.equal(q.fillersPerMin, 2.1);
  assert.equal(q.wpm, 148);
});
check("speech with nulls: zero fillers, no pace", () => {
  const q = quickStats(detail({
    ...base,
    speech: { fillers: {}, fillers_per_min: null, wpm_median: null, user_speaking_sec: 10 },
  }), offsets);
  assert.equal(q.fillersTotal, 0);
  assert.equal(q.fillersPerMin, null);
  assert.equal(q.wpm, null);
});
check("no speech object (older session): fillersTotal null", () => {
  assert.equal(quickStats(detail(base), offsets).fillersTotal, null);
});

// ---------- real interviews (real-interview-lessons.md G17, G21, G23, G24) ----------
check("fillers_unreliable: no um/uh numbers, flag set", () => {
  const q = quickStats(detail({
    ...base,
    speech: { fillers: { um: 0 }, fillers_per_min: 0, wpm_median: 130, user_speaking_sec: 300, fillers_unreliable: true },
  }), offsets);
  assert.equal(q.fillersUnreliable, true);
  assert.equal(q.fillersTotal, null);
  assert.equal(q.fillersPerMin, null);
  assert.equal(q.wpm, 130);
});
check("practice speech: fillersUnreliable false", () => {
  assert.equal(quickStats(detail({ ...base, speech: { fillers: { um: 1 }, fillers_per_min: 1, wpm_median: 120, user_speaking_sec: 60 } }), offsets).fillersUnreliable, false);
  assert.equal(quickStats(detail(base), offsets).fillersUnreliable, false);
});
check("real labels, links and facts", () => {
  assert.equal(realRoundLabel("hiring_manager"), "Hiring manager interview");
  assert.equal(realRoundLabel("other"), "Other");
  assert.equal(FILLERS_NOT_COUNTED_LINE, `${FILLERS_NOT_COUNTED.text} ${FILLERS_NOT_COUNTED.why}`);
  assert.equal(REAL_RETAKE_NOTICE, "A re-take sends this one question, as the interviewer asked it, to Phonic.");
  assert.equal(realDateLong("nope"), "");
  const real = {
    real_round: "recruiter", real_date: "2026-11-24", interviewer_title: null, source: "recording", recording_consent_at: "2026-11-30T10:00:00.000Z",
    claude_consent_at: "2026-11-30T10:00:00.000Z", hide_names: [], speakers: { mode: "diarized", labels: ["A", "B"], me: "A" },
    engine: { transcriber: "whisper.cpp", model: "small.en", diarizer: "sherpa-onnx" },
  } as unknown as RealSpec;
  assert.equal(realSourceLabel(real), "Uploaded recording");
  assert.equal(transcriptionLine(real), "whisper.cpp · small.en · voices diarized");
  assert.equal(transcriptionLine({ ...real, engine: null, speakers: null }), null);
  assert.equal(transcriptionLine({ ...real, source: "transcript", recording_consent_at: null, engine: { transcriber: "import", model: "vtt", diarizer: "none" } }), "Imported .vtt file · speakers from the file");
  const sess = () => ({ id: "20261130-aaaa", input: { company: "Acme", role: "PM" } }) as unknown as Session;
  const from = (p: URLSearchParams) => `#/new?${p.toString()}`;
  assert.equal(nextRoundHref(sess(), from), "#/new?from=20261130-aaaa");
  assert.ok(!nextRoundHref(sess(), from).includes("round="), "no round is guessed");
});

console.log(`${pass} checks passed`);

// Download transcript (.txt)
{
  const turns = [
    { idx: 0, role: "assistant", text: "Tell me about  a launch.", started_at: "2026-11-28T12:00:00.000Z", duration_ms: 2000, source: "upload" },
    { idx: 1, role: "user", text: "Sure, last year\nI led onboarding.", started_at: "2026-11-28T12:01:07.000Z", duration_ms: 9000, source: "upload" },
  ] as const;
  const txt = transcriptText([...turns] as never, { title: "Real interview · Acme", date: "Fri, Nov 28, 2026", interviewer: "Morgan" });
  assert.equal(txt, "Real interview · Acme\nFri, Nov 28, 2026\n\n[0:00] Morgan: Tell me about a launch.\n\n[1:07] You: Sure, last year I led onboarding.\n");
  const bare = transcriptText([{ ...turns[1], started_at: "" }] as never, { title: "T" });
  assert.equal(bare, "T\n\nYou: Sure, last year I led onboarding.\n");
  console.log("ok  transcriptText: stamps from the first turn, squashed whitespace, no stamp without a time");
}
