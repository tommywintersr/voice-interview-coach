import type { JdListItem, Pace, RoundType, SetupInput, TurnTaking } from "./types.ts";

// Interviewer pace (docs/plans/interviewer-pace.md): browser calls only. normal = today's behaviour (compose emits nothing).
export const PACE: Record<Pace, { audio_speed: number; shift: -1 | 0 | 1 }> = {
  slower: { audio_speed: 1.0, shift: 1 },
  normal: { audio_speed: 1.2, shift: 0 }, // documents WEB_AUDIO_SPEED; compose never emits it for normal (check-pace guards it)
  brisk: { audio_speed: 1.4, shift: -1 },
};
const TT_ORDER: TurnTaking[] = ["eager", "standard", "relaxed", "measured", "patient", "very_patient"];
/** Lowest turn_taking Brisk may reach: only probe-tested values (call-sync G12: measured passed). */
export const PACE_TT_FLOOR: TurnTaking = "measured";
/** Shift the round's web turn_taking one step by pace, clamped to [min(base, floor), very_patient]. */
export function paceTurnTaking(base: TurnTaking, pace: Pace, floor: TurnTaking = PACE_TT_FLOOR): TurnTaking {
  const idx = TT_ORDER.indexOf(base);
  const lo = Math.min(idx, TT_ORDER.indexOf(floor));
  const hi = TT_ORDER.indexOf("very_patient");
  return TT_ORDER[Math.max(lo, Math.min(hi, idx + PACE[pace].shift))];
}

// turn_taking: phone (arm patch) value, unchanged. turn_taking_web: browser calls only (call-sync.md G11);
// per G12: recruiter, hiring_manager, behavioral → measured (probe run 2: no start in the 1.5 s pause);
// product_sense, technical stay very_patient (run 1: patient started in the 2.5 s pause). call-sync.md "Run 2 result".
export const ROUNDS: Record<RoundType, { label: string; rubric: string; turn_taking: "patient" | "very_patient"; turn_taking_web: TurnTaking; has_case: boolean }> = {
  recruiter: {
    label: "Recruiter screen",
    rubric: [
      "- Clear, brief account of the candidate's background and why this role and company",
      "- Basic fit with the role's level, location and must-have requirements",
      "- Motivation and what they are looking for next",
      "- Practical constraints: notice period, compensation expectations, work authorization",
      "- Communication: concise, organized, easy to follow",
    ].join("\n"),
    turn_taking: "patient",
    turn_taking_web: "measured",
    has_case: false,
  },
  hiring_manager: {
    label: "Hiring manager interview",
    rubric: [
      "- Depth of experience against the role's top requirements, with specific scope and results",
      "- Ownership: what the candidate personally did versus the team",
      "- Judgment and prioritization in real tradeoffs they have faced",
      "- Working style with engineering, design and stakeholders",
      "- Self-awareness: mistakes, lessons and how they handle feedback",
      "- Thoughtful questions about the team and the role",
    ].join("\n"),
    turn_taking: "patient",
    turn_taking_web: "measured",
    has_case: false,
  },
  behavioral: {
    label: "Behavioral",
    rubric: [
      "- Concrete past examples told in a clear structure: situation, action, result",
      "- Personal contribution stated as \"I\", not only \"we\"",
      "- Measurable or observable outcomes",
      "- Handling of conflict, ambiguity, failure and influence without authority",
      "- Reflection: what they would do differently",
    ].join("\n"),
    turn_taking: "patient",
    turn_taking_web: "measured",
    has_case: false,
  },
  product_sense: {
    label: "Product sense",
    rubric: [
      "- Clarifies the problem, user and goal before proposing solutions",
      "- Segments users and picks one with a stated reason",
      "- Generates distinct options and makes a justified choice",
      "- Defines success metrics and notes tradeoffs and risks",
      "- Structured thinking out loud, adapts when given new facts",
      "- Takes time to think without losing the thread",
    ].join("\n"),
    turn_taking: "very_patient",
    turn_taking_web: "very_patient",
    has_case: true,
  },
  technical: {
    label: "Technical",
    rubric: [
      "- Understanding of the technical domain relevant to the role, at the right depth",
      "- Breaks a design or system problem into components and states assumptions",
      "- Reasons about tradeoffs: scale, reliability, cost, security, complexity",
      "- Asks clarifying questions and responds to new constraints",
      "- Explains technical ideas clearly to a mixed audience",
      "- Pauses to think; communicates the reasoning, not just the answer",
    ].join("\n"),
    turn_taking: "very_patient",
    turn_taking_web: "very_patient",
    has_case: true,
  },
  // Feature 7 (competitor-features.md G10): no vendor name in the label (it goes into titles and prompts).
  // turn_taking_web "patient": probe-tested in call-sync run 1 (held through the 1.5 s pause; commits after about
  // 2.0 s of silence, against about 1.7 s for "measured"). Evidence-first answers with must-have confirmations
  // need the extra room, and only probe-tested values ship (call-sync G12). Phone keeps "patient" as the other screens.
  ai_screen: {
    label: "AI screen",
    rubric: [
      "- Answers the question asked first, in the opening sentence, then adds detail",
      "- Specific evidence for each topic: a named example, what they personally did and the result",
      "- States must-have requirements plainly when asked: yes or no, then one line of proof",
      "- Keeps answers under about two minutes, with no rapport to lean on",
      "- Asks a real question about the role or the team",
    ].join("\n"),
    turn_taking: "patient",
    turn_taking_web: "patient",
    has_case: false,
  },
};

export function sessionTitle(input: SetupInput, jd?: JdListItem | null): string {
  const label = ROUNDS[input.round].label;
  const company = jd?.company ?? input.company?.trim();
  const role = jd?.role ?? input.role?.trim();
  if (company || role) return [company, role, label].filter(Boolean).join(" · ");
  if (input.topic?.trim()) {
    const t = input.topic.trim().replace(/\s+/g, " ");
    return `Topic: ${t.length > 60 ? t.slice(0, 57) + "..." : t} · ${label}`;
  }
  return `Pasted job description · ${label}`;
}
