// Level-calibrated bar (docs/plans/competitor-features.md feature 6; Gate G6, G8, G22). Pure: no I/O and no
// imports from sources.ts. The level is resolved once in POST /api/sessions and stored in input.target_level;
// everything else reads that field and never derives it again. Absent level = no level text anywhere.
//
// LEVEL_ANCHORS are rules of thumb, not research and not any company's ladder. First draft from
// docs/research/pm-interview-bar.md §1 (practitioner sources, not validated against hiring outcomes). Edit freely;
// a change here changes the planner and notes prompts of sessions that have a target_level only.
import type { LevelRead, PmLevel } from "./types.ts";

export const LEVEL_ORDER: readonly PmLevel[] = ["pm", "senior", "staff", "principal", "group"];

/** Mirrored in web/src/util.ts like ROUND_LABEL. */
export const LEVEL_LABEL: Record<PmLevel, string> = {
  pm: "PM",
  senior: "Senior PM",
  staff: "Staff PM",
  principal: "Principal PM",
  group: "Group PM / Director",
};

export interface LevelAnchor { scope: string; ambiguity: string; influence: string; strategy: string }

export const LEVEL_ANCHORS: Record<PmLevel, LevelAnchor> = {
  pm: {
    scope: "one feature or a slice of a product",
    ambiguity: "given a goal, finds the path",
    influence: "works well with their own team and escalates conflict",
    strategy: "uses existing metrics and can read an experiment",
  },
  senior: {
    scope: "a product area, owns its roadmap",
    ambiguity: "defines the problem within a given area",
    influence: "moves engineering, design and partner teams; pushes back on executives with reasons",
    strategy: "owns a metric tree; names and quantifies trade-offs",
  },
  staff: {
    scope: "several teams or a cross-cutting capability",
    ambiguity: "chooses which problem matters, with no assigned brief",
    influence: "makes decisions other teams adopt; sequences work across orgs",
    strategy: "leads with strategy, builds frameworks others reuse, ties work to business outcomes",
  },
  principal: {
    scope: "an org or company bet, over several years",
    ambiguity: "shapes the portfolio, not only one product",
    influence: "executive and external influence; builds coalitions",
    strategy: "goes from vision to pillars to measurable first steps; makes the business case",
  },
  group: {
    scope: "people plus a portfolio of products",
    ambiguity: "shapes the portfolio, not only one product",
    influence: "develops other PMs and sets the bar for them",
    strategy: "vision to pillars to measurable first steps, a business case, and org design",
  },
};

// ---------- Title -> level (Gate G6 with the owner's defaults: Lead -> Senior; Director, Head of, VP -> Group) ----------

// A product-management title. Product design, marketing, analytics, engineering and operations titles are not.
const NOT_PM_AFTER = String.raw`(?!\s+(?:design|designer|marketing|marketer|analyst|analytics|engineer|engineering|operations|ops|support|scientist|specialist)\b)`;
const PRODUCT_ROLE_RE = new RegExp([
  String.raw`\bproduct\s+manag(?:er|ers|ement)\b`,
  String.raw`\bproduct\s+owner\b`,
  String.raw`\bproduct\s+lead\b`,
  String.raw`\b(?:pm|gpm)\b`,
  String.raw`\bhead\s+of\s+product\b${NOT_PM_AFTER}`,
  String.raw`\b(?:director|vp|vice\s+president)\b[\s,:-]*(?:of\s+)?product\b${NOT_PM_AFTER}`,
].join("|"), "i");

const RULES: Array<[RegExp, PmLevel | null]> = [
  // Word boundaries keep "Internal Tools" and "International" from reading as an internship.
  [/\b(?:associate|junior|apm|intern|interns|internship)\b/i, null],
  [/\bprincipal\b/i, "principal"],
  [/\bstaff\b/i, "staff"],
  [/\bgroup\b|\bgpm\b|\bdirector\b|\bhead\s+of\b|\bvp\b|\bvice\s+president\b/i, "group"],
  [/\bsenior\b|\bsr\b|\blead\b/i, "senior"],
  [/product\s+manag|\bpm\b|product\s+owner|product\s+lead/i, "pm"],
];

/** Job title -> level, or null (no title, not a product-management title, Associate/APM/intern, or no match). */
export function levelFromTitle(title: string | null | undefined): PmLevel | null {
  const t = (title ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!t || !PRODUCT_ROLE_RE.test(t)) return null;
  for (const [re, level] of RULES) if (re.test(t)) return level;
  return null;
}

/** The level directly under `level`, or null for PM. */
export function levelBelow(level: PmLevel): PmLevel | null {
  const i = LEVEL_ORDER.indexOf(level);
  return i > 0 ? LEVEL_ORDER[i - 1] : null;
}

export function levelsUnder(level: PmLevel): PmLevel[] {
  return LEVEL_ORDER.slice(0, Math.max(0, LEVEL_ORDER.indexOf(level)));
}

// ---------- Prompt text ----------

/** "scope: …; ambiguity: …; influence: …; strategy and metrics: …" */
export function anchorLine(level: PmLevel): string {
  const a = LEVEL_ANCHORS[level];
  return `scope: ${a.scope}; ambiguity: ${a.ambiguity}; influence: ${a.influence}; strategy and metrics: ${a.strategy}`;
}

/** Planner rule line (G8): added to the planner's rules only when input.target_level is set. */
export function plannerLevelRule(level: PmLevel): string {
  return `Calibrate the scope of questions and follow-ups to a ${LEVEL_LABEL[level]} bar: ${anchorLine(level)}. Follow-ups should probe for evidence at that scope (how many teams, what the candidate decided that others did not, who they moved). Never name the level in a question.`;
}

/** Notes-prompt section (G8, G22): the target level and the one below it. */
export function levelBlock(level: PmLevel): string {
  const below = levelBelow(level);
  const lines = [
    "# Level bar (rules of thumb, not a company's ladder)",
    `Target: ${LEVEL_LABEL[level]}. Titles and levels differ by company, so read these anchors as a rough guide, not a grade.`,
    `- ${LEVEL_LABEL[level]} (the target): ${anchorLine(level)}`,
  ];
  if (below) lines.push(`- ${LEVEL_LABEL[below]} (the level below): ${anchorLine(below)}`);
  return lines.join("\n");
}

/** The rule that keeps every other field level-independent (G8). */
export const LEVEL_ONLY_RULE = "The level bar applies to level_read only. Judge every other field exactly as you would without it.";

/** The level_read field line (G8, G22: scope first; supports; confidence rules). */
export function levelReadField(level: PmLevel, enoughSignal: boolean): string {
  const under = levelsUnder(level);
  const supports = under.length
    ? `supports = only when verdict is "below", the highest level the answers do support (one of ${under.map((l) => `"${l}"`).join(", ")}); otherwise null.`
    : `supports = null (there is no level under this one).`;
  return [
    `level_read: a rough read of the answers against the ${LEVEL_LABEL[level]} bar in the Level bar section.`,
    `Judge scope first: the largest scope any answer shows through a concrete story (a feature, a product area, several teams, an org bet), and who the candidate moved and what they resisted; then ambiguity, influence, and strategy and metrics.`,
    `Judge the scope shown, not how confidently it was said; a claim with no story behind it is not evidence.`,
    `target = "${level}". verdict = "above", "at", "below" or "unclear"; "unclear" is a valid verdict when the answers give too little to judge.`,
    supports,
    `confidence = "low" when there are fewer than two evidence items or no answer tells a story with a stated scope; "medium" or "high" only when several answers point the same way.`,
    `evidence = up to three items: turn_idx = a Candidate turn, quote = verbatim under the quote rule, signal = at most 15 words naming the scope or level signal that quote shows.`,
    `to_reach_bar = up to three concrete things the candidate would need to show to meet this bar, each tied to an answer in this transcript; never add a number that is not in it.`,
    ...(enoughSignal ? [] : [`enough_signal is false, so verdict must be "unclear" and confidence "low".`]),
  ].join(" ");
}

// ---------- Verification (G8) ----------

export interface LevelVerifyCtx {
  target: PmLevel;                                   // the session's stored input.target_level
  enoughSignal: boolean;
  quoteOk: (turnIdx: number, quote: string) => boolean;   // a Candidate turn and a verbatim span of it
  cleanQuote: (quote: string) => string;
  scrub: (lines: string[]) => string[];              // feedback.scrubNumbers against the allowed sources
}

export const LEVEL_EVIDENCE_MAX = 3;
export const LEVEL_TO_REACH_MAX = 3;

/** Code floor under the prompt rules. `removed` counts evidence whose quote failed; it never feeds the notes retry. */
export function verifyLevelRead(raw: LevelRead, ctx: LevelVerifyCtx): { read: LevelRead; removed: number } {
  let removed = 0;
  const evidence: LevelRead["evidence"] = [];
  for (const e of raw.evidence ?? []) {
    if (!ctx.quoteOk(e.turn_idx, e.quote)) { removed++; continue; }
    if (evidence.length < LEVEL_EVIDENCE_MAX) evidence.push({ turn_idx: e.turn_idx, quote: ctx.cleanQuote(e.quote), signal: e.signal.trim() });
  }
  const to_reach_bar = ctx.scrub((raw.to_reach_bar ?? []).map((s) => s.trim()).filter(Boolean).slice(0, LEVEL_TO_REACH_MAX));

  let verdict = raw.verdict;
  let confidence = raw.confidence;
  if (new Set(evidence.map((e) => e.turn_idx)).size < 2) confidence = "low";
  if (evidence.length === 0 || !ctx.enoughSignal) {
    verdict = "unclear";
    confidence = "low";
  }
  const under = levelsUnder(ctx.target);
  const supports = verdict === "below" && raw.supports !== null && under.includes(raw.supports) ? raw.supports : null;
  return { read: { target: ctx.target, verdict, confidence, supports, evidence, to_reach_bar }, removed };
}

// ---------- Markdown ----------

export const LEVEL_READ_CAPTION = "A rough read against a rule-of-thumb bar. Levels differ by company.";

/** "Below the Staff PM bar · reads as Senior PM · low confidence" */
export function levelReadHeadline(r: LevelRead): string {
  const bar = `the ${LEVEL_LABEL[r.target]} bar`;
  const head = r.verdict === "above" ? `Above ${bar}` : r.verdict === "at" ? `At ${bar}` : r.verdict === "below" ? `Below ${bar}` : `Unclear against ${bar}`;
  return [head, ...(r.verdict === "below" && r.supports ? [`reads as ${LEVEL_LABEL[r.supports]}`] : []), `${r.confidence} confidence`].join(" · ");
}
