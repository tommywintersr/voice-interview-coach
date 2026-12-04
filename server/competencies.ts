// Competency ids, answer-tag checks and the notes-prompt line for progress tracking (docs/plans/progress.md §3).
// Pure: no I/O. Never logs anything.
import { z } from "zod";
import type { AnswerTag, CompetencyInfo, CompetencySignal, DeliveryMetrics, Turn } from "./types.ts";
import { Competency } from "./types.ts";

/** Fixed order; labels and blurbs are also the prompt definitions. Stable ids: never rename, only add. */
export const COMPETENCY_INFO: CompetencyInfo[] = [
  { id: "motivation_fit", label: "Motivation & fit", blurb: "why this role and company, what next" },
  { id: "communication", label: "Communication", blurb: "concise, structured, easy to follow" },
  { id: "ownership_impact", label: "Ownership & impact", blurb: "own actions (\"I\" not \"we\"), scope and results" },
  { id: "stakeholder_influence", label: "Stakeholder influence", blurb: "engineering, design, executives, conflict, influence without authority" },
  { id: "prioritisation_execution", label: "Prioritisation & execution", blurb: "trade-offs, roadmap, delivery" },
  { id: "product_sense", label: "Product sense", blurb: "users, problems, options and a choice" },
  { id: "metrics_analytics", label: "Metrics & analytics", blurb: "success metrics and use of data" },
  { id: "technical_depth", label: "Technical depth", blurb: "technical or domain fluency at the right depth" },
  { id: "self_awareness", label: "Self-awareness", blurb: "mistakes, lessons, handling feedback" },
];

/** §3.3: praised > 0 and to_fix = 0 → praised; both > 0 → mixed; only to_fix → to_fix; neither → none. */
export function signalFor(praised: number, toFix: number): CompetencySignal {
  if (praised > 0) return toFix > 0 ? "mixed" : "praised";
  return toFix > 0 ? "to_fix" : "none";
}

/** LLM shape: no array caps (gate change 1); verifyAnswerTags caps in code. */
export const AnswerTagRaw = z.object({
  turn_idx: z.number().int(),
  competencies: z.array(Competency),
  story: z.string().nullable(),
});
export type AnswerTagRaw = z.infer<typeof AnswerTagRaw>;

/** delivery.answers minus private turns, ascending and unique. */
export function taggableTurns(delivery: DeliveryMetrics, privateTurns: Set<number>): number[] {
  const out = new Set<number>();
  for (const a of delivery.answers) if (!privateTurns.has(a.turn_idx)) out.add(a.turn_idx);
  return [...out].sort((a, b) => a - b);
}

const MAX_COMPETENCIES = 2;
const MAX_TAGS = 40;
const STORY_MAX_WORDS = 8;
const STORY_MAX_CHARS = 60;

function cleanStory(raw: string | null, isPrivateText: (s: string) => boolean): string | null {
  if (raw === null) return null;
  let s = raw.normalize("NFKC").trim().replace(/\s+/g, " ");
  s = s.replace(/^["'“”‘’«»`\s]+|["'“”‘’«»`\s]+$/g, "");
  s = s.replace(/[\s.,;:!?…]+$/u, "").trim();
  const words = s ? s.split(" ").length : 0;
  if (words === 0 || words > STORY_MAX_WORDS || s.length > STORY_MAX_CHARS || isPrivateText(s)) return null;
  return s;
}

/** §3.1 rules: drop tags off the allowed Candidate turns, merge per turn, cap, clean stories, sort. */
export function verifyAnswerTags(raw: AnswerTag[], turns: Turn[], opts: {
  allowed: Set<number>;
  isPrivateText: (s: string) => boolean;
}): { kept: AnswerTag[]; dropped: number } {
  const userIdx = new Set(turns.filter((t) => t.role === "user").map((t) => t.idx));
  let dropped = 0;
  const byTurn = new Map<number, AnswerTag>();
  const order: number[] = [];
  for (const t of raw) {
    if (!userIdx.has(t.turn_idx) || !opts.allowed.has(t.turn_idx)) { dropped++; continue; }
    const comps = (Array.isArray(t.competencies) ? t.competencies : []).filter((c) => Competency.safeParse(c).success);
    const story = typeof t.story === "string" ? t.story : null;
    const cur = byTurn.get(t.turn_idx);
    if (!cur) {
      byTurn.set(t.turn_idx, { turn_idx: t.turn_idx, competencies: [...comps], story });
      order.push(t.turn_idx);
      continue;
    }
    dropped++;
    cur.competencies.push(...comps);
    if ((cur.story === null || !cur.story.trim()) && story !== null && story.trim()) cur.story = story;
  }
  const kept = order.slice(0, MAX_TAGS).map((idx) => {
    const t = byTurn.get(idx)!;
    return {
      turn_idx: idx,
      competencies: [...new Set(t.competencies)].slice(0, MAX_COMPETENCIES),
      story: cleanStory(t.story, opts.isPrivateText),
    };
  });
  kept.sort((a, b) => a.turn_idx - b.turn_idx);
  return { kept, dropped };
}

const MAX_KNOWN = 15;

/** The exact `# Fields` entry for answer tags (§3.2). */
export function answerTagsField(answerTurns: number[], known: string[]): string {
  if (answerTurns.length === 0) return "answer_tags: return [] (no answers were detected).";
  let line = `answer_tags: one entry for each of these Candidate answer turns: ${answerTurns.join(", ")}. turn_idx = that turn's [n]. competencies = the one or two competencies the answer gives the clearest evidence for, by id, from this list only: motivation_fit (why this role and company, what next); communication (concise, structured, easy to follow; use it only when how the answer was told is its main strength or weakness); ownership_impact (own actions, "I" not "we", scope and results); stakeholder_influence (engineering, design, executives, conflict, influence without authority); prioritisation_execution (trade-offs, roadmap, delivery); product_sense (users, problems, options and a choice); metrics_analytics (success metrics and use of data); technical_depth (technical or domain fluency at the right depth); self_awareness (mistakes, lessons, handling feedback). Use [] for answers that give no evidence. story = a two-to-six-word label for the main real example the answer uses (the project or situation, not the question), or null when the answer has no concrete example. Give the same example the same label in every answer.`;
  const labels = known.slice(0, MAX_KNOWN).map((l) => l.replace(/"/g, "'"));
  if (labels.length) {
    line += ` Labels from earlier sessions; reuse one word for word when the answer uses that same example: ${labels.map((l) => `"${l}"`).join("; ")}`;
  }
  return line;
}
