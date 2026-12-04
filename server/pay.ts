// Recruiter pay question (docs/plans/pay-rehearsal.md, Gate review changes 2, 4, 5, 6, 22, 23).
// Leaf module: imports types.ts only. prompt.ts, planner.ts, handoff.ts and feedback.ts import it; it imports none of
// them. Callers that need namesPay() or PRIVATE_OUT_RE combine them with these helpers at the call site.
// Every string here is fixed text built in code. Nothing reads the plan, the JD or his files, and nothing holds a digit.
import type { Difficulty, Feedback, PayQuestion, SetupInput, TimeCheck, Turn } from "./types.ts";

// ---------- Which sessions ----------

/** The session's pay question, or null. Recruiter screens only (SetupInput refines this; re-takes strip it). */
export function payKind(input: SetupInput): PayQuestion | null {
  return input.round === "recruiter" && input.pay_question ? input.pay_question : null;
}

// ---------- One definition of a pay figure (change 4) ----------

/** The money-like figure filter that interviewer_context has used in every session since the gate finding (unchanged,
 *  re-exported by planner.ts as MONEY_FIGURE_RE): a currency sign or code next to a number, "200k", "150,000", or a
 *  bare 5+ digit number. MONEY_RE below contains it. */
export const MONEY_DIGITS_RE = /[$€£¥]\s?\d|\b(?:usd|cad|eur|gbp|aud)\s?\$?\d|\b\d{1,3}(?:\.\d)?\s?[kK]\b|\b\d{1,3}(?:,\d{3})+\b|\b\d{5,}\b/i;

const NUM = String.raw`\d(?:[\d,]*\d)?(?:\.\d+)?`;
const SCALE = String.raw`(?:\s?(?:k|m|mm|bn|million|billion|thousand|grand)\b)?`;
const W = "a|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety";
const WRUN = String.raw`(?:${W}|hundred|thousand|million|billion)(?:[\s-]+(?:and[\s-]+)?(?:${W}|hundred|thousand|million|billion))*`;
const MONEY_SRC = [
  String.raw`[$€£¥]\s?${NUM}${SCALE}`,                                                    // $111,500 · $2M · €90k
  String.raw`\b(?:usd|cad|eur|gbp|aud)\s?\$?${NUM}${SCALE}`,                              // CAD 150 · USD 111,111
  String.raw`\b${NUM}\s?(?:dollars|bucks|euros|pounds|usd|cad|eur|gbp)\b`,                // 150 dollars
  String.raw`\b${NUM}\s?(?:thousand|grand)\b`,                                            // 150 thousand
  String.raw`\b(?!401\s?k\b)\d{1,3}(?:\.\d+)?\s?k\b`,                                     // 88k (not 401k)
  String.raw`\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b`,                                           // 987,654
  String.raw`\b\d{5,}\b`,                                                                 // 987654 (the old filter's 5+ rule)
  String.raw`\b${WRUN}[\s-]+(?:dollars|bucks|euros|pounds)\b`,                            // two million dollars
  String.raw`\b(?:${W})(?:[\s-]+(?:and[\s-]+)?(?:${W}|hundred|thousand))*[\s-]+(?:and[\s-]+)?(?:hundred|thousand|grand)\b(?:[\s-]+(?:and[\s-]+)?(?:${W}|hundred|thousand))*`,   // a hundred and twenty thousand
  String.raw`\b(?:one|two|three|four|five)[- ](?:ten|fifteen|twenty-five|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b(?:\s?k\b)?`,   // one fifty · one twenty-five
  MONEY_DIGITS_RE.source,
];
/** A money-like amount (change 4). Not global: safe for .test(). */
export const MONEY_RE = new RegExp(MONEY_SRC.join("|"), "i");

/** Words that make a figure in the same sentence a pay figure ("context" mode). */
export const PAY_CONTEXT_RE = /\b(floor|minimum|asking|expect\w*|target\w*|range|band|offer\w*|base|salary|compensation|pay|paid|bonus|equity|TC|OTE|mak(e|ing)|earn\w*|package)\b/i;

function sentences(s: string): string[] {
  return s.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean);
}

/** A short bare figure ("My floor is 987.", "target 987 base"): 2 or 3 digits that are not a percentage, a time span,
 *  an ordinal, a date or a turn number (the mask's keep rules). Counts only next to a pay word (context mode). */
export function hasShortFigure(s: string): boolean {
  for (const m of s.matchAll(/\b\d{2,3}(?:\.\d+)?\b/g)) {
    const at = m.index ?? 0;
    const before = s.slice(0, at);
    const after = s.slice(at + m[0].length);
    if (/^\s?(%|percent\b)/i.test(after) || /[\d,.]$/.test(before)) continue;
    if (keepMatch(m[0], before, after)) continue;
    return true;
  }
  return false;
}
const figureIn = (s: string) => MONEY_RE.test(s) || hasShortFigure(s);

export type PayFigureMode = "any" | "context" | "either";

/** One sentence, read with the sentence before it when that one has no figure (an abbreviation such as "approx." can
 *  split a figure from its pay word: "Base pay is approx. $150k."). any = a money-like amount; context = a figure (money-like or short) with a
 *  pay word in this sentence or the one before; either = any or context. */
export function payFigureSentence(sentence: string, prev: string, mode: PayFigureMode): boolean {
  const any = MONEY_RE.test(sentence);
  if (mode === "any") return any;
  // The sentence before counts only when it holds no figure of its own (a split like "Base pay is approx." / "$150k.").
  const ctx = figureIn(sentence) && (PAY_CONTEXT_RE.test(sentence) || (!!prev && !figureIn(prev) && PAY_CONTEXT_RE.test(prev)));
  return mode === "context" ? ctx : any || ctx;
}

/** Whether a text holds a pay figure (see payFigureSentence); every sentence is read with the one before it. */
export function hasPayFigure(s: string, mode: PayFigureMode): boolean {
  if (!s) return false;
  if (mode === "any") return MONEY_RE.test(s);
  for (const line of s.split("\n")) {
    const parts = sentences(line);
    if (parts.some((x, i) => payFigureSentence(x, i ? parts[i - 1] : "", mode))) return true;
  }
  return false;
}

/** Drop the sentences `drop` matches, line by line (`prev` is the sentence before, on the same line). A line with
 *  nothing dropped is kept character for character; a line that loses a sentence is rejoined with single spaces; an
 *  emptied line goes. */
export function dropSentencesWhere(text: string, drop: (sentence: string, prev: string) => boolean): { text: string; dropped: number } {
  if (!text) return { text, dropped: 0 };
  let dropped = 0;
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const parts = sentences(line);
    const kept = parts.filter((p, i) => !drop(p, i ? parts[i - 1] : ""));
    if (kept.length === parts.length) { out.push(line); continue; }
    dropped += parts.length - kept.length;
    if (kept.length) out.push(kept.join(" "));
  }
  return { text: dropped ? out.join("\n").trim() : text, dropped };
}

/** Sentence-wise drop of pay figures; other sentences untouched. */
export function dropPayFigures(text: string, mode: PayFigureMode): string {
  return dropSentencesWhere(text, (x, prev) => payFigureSentence(x, prev, mode)).text;
}

// ---------- JD input for the planner (change 2) ----------

const PAY_LABEL_LINE_RE = /^\s*[-*]\s*(\*\*)?(pay|salary|compensation|base)\b[^:\n]{0,40}:/i;   // the PREP_PAY_LINE_RE shape
const SCORER_LINE_RE = /^\s*[-*]?\s*(\*\*)?\s*(fit score|analysis \+ resume plan)\b/i;
const PAY_NAME_RE = /\b(salar(y|ies)|compensation|comp|pay|paid|base|bonus(es)?|equity|stock|RSUs?|OTE|wages?|remuneration|per annum|annual(ly)?|range|band)\b/i;

/** The JD text the planner sees in a pay-question session: list lines that start with a pay label, the folder's own
 *  scoring header lines, any line that names pay and holds an amount, and an amount line right under a short
 *  pay heading are dropped. Everything else is kept line for line. */
export function jdWithoutPay(text: string): { text: string; dropped: number } {
  const lines = text.split("\n");
  const out: string[] = [];
  let dropped = 0;
  let prev = "";
  for (const line of lines) {
    const heading = prev.trim().length > 0 && prev.trim().length <= 60 && PAY_NAME_RE.test(prev) && !MONEY_RE.test(prev);
    const drop = PAY_LABEL_LINE_RE.test(line) || SCORER_LINE_RE.test(line)
      || (PAY_NAME_RE.test(line) && MONEY_RE.test(line)) || (heading && MONEY_RE.test(line));
    if (drop) dropped++;
    else out.push(line);
    if (line.trim()) prev = line;
  }
  return { text: out.join("\n"), dropped };
}

// ---------- Interviewer prompt pieces (§2.2 with change 6) ----------

export const PAY_QUESTIONS: Record<PayQuestion, string> = {
  expectations: "What are you looking for in terms of base compensation for this role?",
  current: "What are you making in your current role?",
  logistics: "When could you start, including any notice period with your current employer?",
};
export const SPONSORSHIP_QUESTION = "Do you need any visa sponsorship for this role?";

const PUSH_RULE: Record<Difficulty, string> = {
  friendly: "accept that",
  realistic: 'ask once more for a ballpark ("Even a rough range helps me make sure we\'re aligned.")',
  tough: 'ask twice more, the second time firmly ("Without a number it\'s hard for me to move this forward.")',
};

export function followUpRule(kind: PayQuestion, difficulty: Difficulty): string {
  if (kind === "expectations") return `If they give no number, ${PUSH_RULE[difficulty]} then move on.`;
  if (kind === "current") return 'If they decline, accept it after at most one gentle push ("It just helps me calibrate.") and move on. Never ask again.';
  return `Then ask once: "${SPONSORSHIP_QUESTION}" Accept the answer and move on.`;
}

/** The practical block (change 6, final text). Holds no digit and no amount. */
export function practicalBlock(kind: PayQuestion, difficulty: Difficulty): string {
  return `Practical question
Ask this once, in these words or very close to them: "${PAY_QUESTIONS[kind]}"
- You have no pay figures for this role. Never state or guess a salary, range, band, bonus, equity or benefit. If they ask for the range, say it depends on level and you would like to hear what they are looking for first. If they ask again, say you will confirm the band after the call.
- ${followUpRule(kind, difficulty)}
- If they give a number or a range, acknowledge it neutrally ("Okay, noted.") and move on. Never repeat their number back. Never say whether it is high, low or workable, and never advise them.
- Do not ask about pay, notice period, start date, work authorization or other interviews anywhere else in the interview.`;
}

/** The inserted step's text; prompt.ts numbers it. */
export const PRACTICAL_STEP = "Then ask the practical question below, even if time is short; skip optional questions to make room.";

export const CLOCK_LINE_PHONE_PAY =
  "You cannot see a clock. After the last core question, ask the practical question, then go to candidate questions and then close. Do not add questions that are not in the plan.";

/** prompt.ts timeChecks with the 80% message changed (the 50% and 100% messages are the same; check-pay asserts it). */
export function payTimeChecks(lengthMin: number): TimeCheck[] {
  const total = lengthMin * 60;
  const remaining = Math.max(1, Math.round(lengthMin * 0.2));
  return [
    {
      at_sec: Math.round(total * 0.5),
      message: "Time check: about half the interview time is used. Keep to the plan; skip optional questions if you are behind.",
    },
    {
      at_sec: Math.round(total * 0.8),
      message: `Time check: about ${remaining} minutes remain. Finish the current question, ask the practical question if you have not yet, then ask whether the candidate has questions for you.`,
    },
    {
      at_sec: total,
      message: "Time is up. Answer any open candidate question in one or two sentences, thank them, say what happens next, and end the conversation.",
    },
  ];
}

/** The planner rule line (pay-question sessions only) and the size it adds to the "fixed rules" hint. */
export const PLANNER_PAY_RULE =
  "The interviewer asks one fixed practical question about pay or logistics, written by the app. Do not write questions or follow-ups about pay, notice period, start date, work authorization or other processes. role_brief: never include pay, a salary range, bonus, equity or benefits.";
export const PRACTICAL_BLOCK_CHARS = 900;

// ---------- The private window and asked detection (changes 5, 6) ----------

/** Interviewer words that open the private window in a pay-question session: both scripted pushes, both scripted
 *  range deflections and the calibrate push. Tested on interviewer turns only (handoff.ts filterPrivateTurns). */
export const PRACTICAL_TALK_RE = /\b(ballpark|number|figure|range|band|rough idea|your expectations?|aligned|calibrate|move this forward|depends on level|confirm the band|looking for first)\b/i;

const ASKED_RE: Record<PayQuestion, RegExp> = {
  expectations: /\b(base compensation|compensation|salary expectations?|pay expectations?|in terms of (base|pay|salary|comp))\b/i,
  current: /\b((what|how much) (are|do) you (make|making|earn|earning)|current (base|salary|compensation|pay|comp)|making (now|today|currently|in your current))\b/i,
  logistics: /\b(when (could|can|would) you (be able to )?start|start date|notice period)\b/i,
};

/** True when an interviewer turn asks the session's practical question (set in code; the model cannot claim it). */
export function askedPractical(turns: Turn[], kind: PayQuestion): boolean {
  return turns.some((t) => t.role === "assistant" && typeof t.text === "string" && ASKED_RE[kind].test(t.text));
}

// ---------- The notes mask (change 22) ----------

const MONTH_RE = /\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t|tember)?|oct(ober)?|nov(ember)?|dec(ember)?)\.?\s*$/i;
const TURN_Q_RE = /\b(turns?|q)\s*$/i;
const TIME_UNIT_RE = /^\s*-?\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|quarters?|years?|yrs?)\b/i;
const STRICT_EXTRA = [String.raw`\b\d+(?:\.\d+)?\s?(?:%|percent\b)`, String.raw`\b\d{2,4}(?:\.\d+)?\b`];
const LOOSE_G = new RegExp(MONEY_SRC.join("|"), "gi");
const STRICT_G = new RegExp([...MONEY_SRC, ...STRICT_EXTRA].join("|"), "gi");

function keepMatch(m: string, before: string, after: string): boolean {
  const t = m.trim();
  if (/^401\s?k$/i.test(t)) return true;                       // a retirement plan, not an amount
  if (/^(19|20)\d{2}$/.test(t)) return true;                   // a year
  if (TIME_UNIT_RE.test(after)) return true;                   // "20 minutes", "2 weeks"
  if (/^(st|nd|rd|th)\b/i.test(after)) return true;            // an ordinal
  if (/^\d/.test(t) && (MONTH_RE.test(before) || TURN_Q_RE.test(before))) return true;   // "January 15", "turn 12", "Q 3"
  return false;
}

/** Replace money-like amounts with [amount]. loose = MONEY_RE only; strict adds a bare 2 to 4 digit number and a number
 *  before % or "percent". A single number word, time spans, ordinals, years, dates, turn numbers and 401k survive. */
export function maskAmounts(s: string, mode: "strict" | "loose"): string {
  if (!s) return s;
  const re = mode === "strict" ? STRICT_G : LOOSE_G;
  re.lastIndex = 0;
  return s.replace(re, (m: string, ...rest: unknown[]) => {
    const offset = rest[rest.length - 2] as number;
    const full = rest[rest.length - 1] as string;
    return keepMatch(m, full.slice(0, offset), full.slice(offset + m.length)) ? m : "[amount]";
  });
}

/** True when a string still holds something maskAmounts(…, "strict") would change. */
export function hasMaskable(s: string, mode: "strict" | "loose" = "strict"): boolean {
  return maskAmounts(s, mode) !== s;
}

/** The figures he said in private turns, as they were transcribed (strict-mask matches minus the keep rules),
 *  longest first. maskFeedback masks these exact tokens in every notes string (review SHOULD 15). */
export function spokenFigures(texts: string[]): string[] {
  const out = new Set<string>();
  for (const t of texts) {
    if (!t) continue;
    for (const m of t.matchAll(STRICT_G)) {
      const at = m.index ?? 0;
      if (!keepMatch(m[0], t.slice(0, at), t.slice(at + m[0].length)) && m[0].trim().length >= 2) out.add(m[0].trim());
    }
  }
  return [...out].sort((a, b) => b.length - a.length);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ENUM_KEYS = new Set(["outcome", "status", "kind", "rating", "verdict", "confidence", "target", "supports", "question_id", "source", "competencies"]);

function maskTokensDeep<T>(v: T, re: RegExp, count: { n: number }, key = ""): T {
  if (typeof v === "string") {
    if (ENUM_KEYS.has(key)) return v;
    const out = v.replace(re, (m: string, ...rest: unknown[]) => {
      const offset = rest[rest.length - 2] as number;
      const full = rest[rest.length - 1] as string;
      return keepMatch(m, full.slice(0, offset), full.slice(offset + m.length)) ? m : "[amount]";
    });
    if (out !== v) count.n++;
    return out as T;
  }
  if (Array.isArray(v)) return v.map((x) => maskTokensDeep(x, re, count, key)) as T;
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, maskTokensDeep(x, re, count, k)])) as T;
  }
  return v;
}

/** The saved notes with amounts masked (pay-question sessions only, after verify). Items tied to a private turn are
 *  masked strictly (accuracy and consistency items there are dropped); summary fields loosely; then the exact figures
 *  he said in private turns (`heard`, from spokenFigures) are masked in every text field. Everything else tied to a
 *  non-private turn, enums and ids are untouched. Pure. */
export function maskFeedback(fb: Feedback, privateSet: Set<number>, heard: string[] = []): { fb: Feedback; masked: number; dropped: number } {
  const r = maskFeedbackFields(fb, privateSet);
  if (!heard.length) return r;
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${heard.map(escapeRe).join("|")})(?![\\p{L}\\p{N}])`, "giu");
  const count = { n: 0 };
  const out = maskTokensDeep(r.fb, re, count);
  return { fb: out, masked: r.masked + count.n, dropped: r.dropped };
}

function maskFeedbackFields(fb: Feedback, privateSet: Set<number>): { fb: Feedback; masked: number; dropped: number } {
  let masked = 0;
  let dropped = 0;
  const m = (s: string, mode: "strict" | "loose") => {
    const out = maskAmounts(s, mode);
    if (out !== s) masked++;
    return out;
  };
  const priv = (i: number | null | undefined) => i !== null && i !== undefined && privateSet.has(i);
  const out: Feedback = {
    ...fb,
    overall: { ...fb.overall, read: m(fb.overall.read, "loose"), reason: m(fb.overall.reason, "loose") },
    went_well: fb.went_well.map((w) => (priv(w.turn_idx) ? { ...w, point: m(w.point, "strict"), quote: m(w.quote, "strict") } : w)),
    gaps: fb.gaps.map((g) => {
      if (g.turn_idx === null) return { ...g, requirement: m(g.requirement, "loose"), evidence: m(g.evidence, "loose") };
      return priv(g.turn_idx) ? { ...g, requirement: m(g.requirement, "strict"), evidence: m(g.evidence, "strict") } : g;
    }),
    improvements: fb.improvements.map((im) => (priv(im.turn_idx)
      ? {
          ...im,
          problem: m(im.problem, "strict"), change: m(im.change, "strict"),
          better_outline: im.better_outline.map((b) => m(b, "strict")),
          facts_used: im.facts_used.map((f) => ({ ...f, fact: m(f.fact, "strict") })),
        }
      : im)),
    accuracy: fb.accuracy.filter((a) => {
      if (!priv(a.turn_idx)) return true;
      dropped++;
      return false;
    }),
    next_practice: {
      drills: fb.next_practice.drills.map((d) => m(d, "loose")),
      suggested_setup: m(fb.next_practice.suggested_setup, "loose"),
    },
  };
  if (fb.consistency) {
    out.consistency = fb.consistency.filter((c) => {
      if (!priv(c.turn_idx)) return true;
      dropped++;
      return false;
    });
  }
  if (fb.level_read) {
    out.level_read = {
      ...fb.level_read,
      evidence: fb.level_read.evidence.map((e) => (priv(e.turn_idx) ? { ...e, quote: m(e.quote, "strict"), signal: m(e.signal, "strict") } : e)),
      to_reach_bar: fb.level_read.to_reach_bar.map((x) => m(x, "loose")),
    };
  }
  if (fb.practical) {
    const p = fb.practical;
    out.practical = { ...p, note: m(p.note, "strict"), quote: m(p.quote, "strict"), try_next: m(p.try_next, "strict") };
  }
  return { fb: out, masked, dropped };
}
