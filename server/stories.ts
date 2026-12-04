// Story labels across sessions (docs/plans/progress.md §4.2): token normalisation, single-link clustering,
// and the earlier labels offered to the notes prompt. Reads past sessions through store.ts exports only.
// Never logs labels.
import type { Competency, ProgressStory, Session } from "./types.ts";
import { Competency as CompetencyEnum, Feedback as FeedbackSchema } from "./types.ts";
import { getSession, listSessions, readJsonArtifact } from "./store.ts";

export interface StoryUse {
  label: string;
  session_id: string;
  created_at: string;
  job_key: string;
  turn_idx: number;
  competencies: Competency[];
  opening?: string | null;          // openingWords() of the story's answer turn; never sent to the page
}

/** Words that open a story: the first OPENING_WORDS words, lowercased, punctuation and um/uh/erm dropped. */
export const OPENING_WORDS = 20;
const FILLER = new Set(["um", "uh", "erm", "uhm", "hmm"]);
export function openingWords(text: string | null | undefined): string | null {
  if (!text) return null;
  const words = text.normalize("NFKC").toLowerCase().replace(/[’']/g, "").split(/[^\p{L}\p{N}]+/u).filter((w) => w && !FILLER.has(w));
  return words.length >= OPENING_WORDS ? words.slice(0, OPENING_WORDS).join(" ") : null;
}

const STOP = new Set(
  "a an the my our their his her of for at in on to with and from by via into about project projects story example case work team time thing"
    .split(" "),
);

/** Normalised content tokens: lowercase, NFKC, internal - and / joined, stopwords out, plural s stripped, deduped. */
export function storyTokens(label: string): string[] {
  const s = label.normalize("NFKC").toLowerCase().replace(/(?<=[\p{L}\p{N}])[-/](?=[\p{L}\p{N}])/gu, "");
  const out: string[] = [];
  for (const raw of s.split(/[^\p{L}\p{N}]+/u)) {
    if (!raw || STOP.has(raw)) continue;
    const t = raw.length > 3 && raw.endsWith("s") && !raw.endsWith("ss") ? raw.slice(0, -1) : raw;
    if (STOP.has(t) || out.includes(t)) continue;
    out.push(t);
  }
  return out;
}

function sameTokens(A: Set<string>, B: Set<string>): boolean {
  if (A.size === 0 || B.size === 0) return false;
  let i = 0;
  for (const t of A) if (B.has(t)) i++;
  if (i === A.size && i === B.size) return true;
  const union = A.size + B.size - i;
  return i >= 2 && i / union >= 0.4;
}

/** Equal non-empty token sets, or at least 2 shared tokens with Jaccard >= 0.4. */
export function sameStory(a: string, b: string): boolean {
  return sameTokens(new Set(storyTokens(a)), new Set(storyTokens(b)));
}

const canon = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
const COMP_ORDER = CompetencyEnum.options;

interface Cluster { tokens: Set<string>[]; uses: StoryUse[] }

/** Single-link clustering, oldest use first; one use per (session, story), keeping the first turn. */
export function clusterStories(uses: StoryUse[]): ProgressStory[] {
  const sorted = [...uses].sort((a, b) =>
    a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.session_id !== b.session_id ? a.session_id.localeCompare(b.session_id) : a.turn_idx - b.turn_idx);
  const clusters: Cluster[] = [];
  for (const u of sorted) {
    const toks = new Set(storyTokens(u.label));
    const hit = clusters.find((c) => c.tokens.some((t) => sameTokens(t, toks)));
    if (hit) {
      hit.uses.push(u);
      hit.tokens.push(toks);
    } else {
      clusters.push({ tokens: [toks], uses: [u] });
    }
  }

  const usedKeys = new Set<string>();
  const out: Array<ProgressStory & { newest: string }> = [];
  for (const c of clusters) {
    const first = c.uses[0];
    const newest = c.uses[c.uses.length - 1];
    const label = newest.label;
    const others: string[] = [];
    const seen = new Set([canon(label)]);
    for (let i = c.uses.length - 1; i >= 0; i--) {
      const l = c.uses[i].label;
      if (seen.has(canon(l))) continue;
      seen.add(canon(l));
      others.push(l);
    }
    const perSession = new Map<string, { session_id: string; turn_idx: number }>();
    for (const u of c.uses) if (!perSession.has(u.session_id)) perSession.set(u.session_id, { session_id: u.session_id, turn_idx: u.turn_idx });
    const comps = new Set(c.uses.flatMap((u) => u.competencies));
    // research TODO (practice-science.md §3.9): the same opening 20 words in two sessions reads as a script.
    const openings = new Map<string, Set<string>>();
    for (const u of c.uses) if (u.opening) openings.set(u.opening, (openings.get(u.opening) ?? new Set()).add(u.session_id));
    const wordForWord = [...openings.values()].filter((ids) => ids.size >= 2).reduce((n, ids) => Math.max(n, ids.size), 0);
    const base = [...storyTokens(first.label)].sort().join("-") || "story";
    let key = base;
    for (let n = 2; usedKeys.has(key); n++) key = `${base}-${n}`;
    usedKeys.add(key);
    out.push({
      key, label, other_labels: others,
      uses: [...perSession.values()],
      session_count: perSession.size,
      job_count: new Set(c.uses.map((u) => u.job_key)).size,
      competencies: COMP_ORDER.filter((x) => comps.has(x)),
      word_for_word: wordForWord,
      newest: newest.created_at,
    });
  }
  out.sort((a, b) => b.session_count - a.session_count || (a.newest < b.newest ? 1 : a.newest > b.newest ? -1 : 0));
  return out.map(({ newest: _n, ...s }) => s);
}

/** Cluster labels from earlier tagged sessions, newest first; [] when "Use my past notes" is off. */
export function knownStoryLabels(current: Session, max = 15): string[] {
  if (current.input.use_history === false) return [];
  const uses: StoryUse[] = [];
  for (const li of listSessions()) {
    if (li.id === current.id || !(li.created_at < current.created_at)) continue;
    const s = getSession(li.id);
    if (!s) continue;
    const fb = FeedbackSchema.safeParse(readJsonArtifact<unknown>(s.id, "feedback.json"));
    if (!fb.success || !fb.data.answer_tags) continue;
    for (const t of fb.data.answer_tags) {
      if (t.story) uses.push({ label: t.story, session_id: s.id, created_at: s.created_at, job_key: "", turn_idx: t.turn_idx, competencies: t.competencies });
    }
  }
  return clusterStories(uses)
    .map((c) => ({ label: c.label, newest: Math.max(...c.uses.map((u) => Date.parse(uses.find((x) => x.session_id === u.session_id)!.created_at))) }))
    .sort((a, b) => b.newest - a.newest)
    .slice(0, max)
    .map((c) => c.label);
}
