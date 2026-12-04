// npx tsx scripts/backfill-tags.ts [--run] [--id <session id>] (docs/plans/progress.md §4.5)
// Adds answer_tags to enough_signal notes written before progress tracking. Default is a dry run (no LLM call).
// Claude (claude -p) gets the private-filtered transcript only, plus up to 15 earlier labels. Nothing goes to Phonic.
// Merges one key into feedback.json; never touches feedback.md or feedback.meta.json. Prints ids and counts only.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { config } from "../server/config.ts";
import { Feedback as FeedbackSchema } from "../server/types.ts";
import type { AnswerTag, Session } from "../server/types.ts";
import { getSession, listSessions, readJsonArtifact, readTextArtifact, writeArtifact } from "../server/store.ts";
import { buildSessionDetail } from "../server/detail.ts";
import { complete } from "../server/llm.ts";
import { filterPrivateTurns, PRIVATE_OUT_RE } from "../server/handoff.ts";
import { ROUNDS } from "../server/rounds.ts";
import { AnswerTagRaw, answerTagsField, taggableTurns, verifyAnswerTags } from "../server/competencies.ts";
import { knownStoryLabels } from "../server/stories.ts";

const RUN = process.argv.includes("--run");
const idArg = (() => { const i = process.argv.indexOf("--id"); return i >= 0 ? process.argv[i + 1] ?? "" : null; })();
const SYSTEM = "You tag interview answers by competency and by the example used. Return only the JSON object the schema describes.";
const backupDir = path.join(config.dataDir, "dev", "backfill-backup");

interface Eligible { s: Session; allowed: number[] }

function eligible(s: Session): Eligible | null {
  if (s.status === "analyzing") return null;
  const fb = FeedbackSchema.safeParse(readJsonArtifact<unknown>(s.id, "feedback.json"));
  if (!fb.success || !fb.data.enough_signal || fb.data.answer_tags !== undefined) return null;
  if (readJsonArtifact<unknown>(s.id, "plan.json") === null) return null;
  const d = buildSessionDetail(s);
  if (!d.transcript || !d.delivery) return null;
  const priv = new Set(filterPrivateTurns(d.transcript).omitted);
  const allowed = taggableTurns(d.delivery, priv);
  // Nothing to tag: a call would only return [], which would mark the notes tagged for good.
  if (!allowed.length) { console.log(`  ${s.id} not eligible: no answer turns detected`); return null; }
  return { s, allowed };
}

// Oldest first, so a later session can reuse labels the earlier one just got.
const items = listSessions()
  .filter((li) => idArg === null || li.id === idArg)
  .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
const todo: Eligible[] = [];
for (const li of items) {
  if (li.drill_of) continue;
  const s = getSession(li.id);
  const e = s ? eligible(s) : null;
  if (e) todo.push(e);
}
console.log(`eligible=${todo.length}${idArg !== null ? ` (limited to ${idArg})` : ""}`);
for (const e of todo) console.log(`  ${e.s.id} answer_turns=${e.allowed.length}`);
if (!RUN) {
  console.log("dry run: no LLM call, nothing written (pass --run to tag)");
  process.exit(0);
}

let failed = 0;
for (const { s: s0, allowed } of todo) {
  const id = s0.id;
  const t0 = Date.now();
  try {
    const before = readTextArtifact(id, "feedback.json");
    const s = getSession(id);
    if (before === null || !s) { console.log(`${id} skipped: notes missing`); continue; }
    const beforeObj = JSON.parse(before) as Record<string, unknown>;
    const d = buildSessionDetail(s);
    const filtered = filterPrivateTurns(d.transcript ?? []).turns;
    const prompt = [
      `# Interview\n- Round: ${ROUNDS[s.input.round].label}`,
      `# Transcript (speech recognition; [n] is turn_idx; turns about pay and logistics are left out)\n${filtered
        .map((t) => `[${t.idx}] ${t.role === "user" ? "Candidate" : "Interviewer"}: ${t.text}`).join("\n")}`,
      `# Fields\n- ${answerTagsField(allowed, knownStoryLabels(s))}`,
    ].join("\n\n");
    const raw = await complete({
      system: SYSTEM, prompt,
      schema: z.object({ answer_tags: z.array(AnswerTagRaw) }),
      effort: "medium", timeoutMs: 120_000,
    });
    const v = verifyAnswerTags(raw.answer_tags as AnswerTag[], d.transcript ?? [], {
      allowed: new Set(allowed), isPrivateText: (x) => PRIVATE_OUT_RE.test(x),
    });
    const merged = { ...beforeObj, answer_tags: v.kept };
    const { answer_tags: _t, ...rest } = merged;
    if (!isDeepStrictEqual(rest, JSON.parse(before)) || !FeedbackSchema.safeParse(merged).success) {
      console.log(`${id} FAILED: merge check`);
      failed++;
      continue;
    }
    // Guard against a notes re-run during the call (gate change 4).
    const nowText = readTextArtifact(id, "feedback.json");
    const nowS = getSession(id);
    if (nowText !== before || !nowS || nowS.status === "analyzing") {
      console.log(`${id} skipped: notes changed`);
      continue;
    }
    fs.mkdirSync(backupDir, { recursive: true });
    const backup = path.join(backupDir, `${id}.feedback.json`);
    if (!fs.existsSync(backup)) fs.writeFileSync(backup, before, { encoding: "utf8", flag: "wx" });
    writeArtifact(id, "feedback.json", merged);
    const comps = new Set(v.kept.flatMap((t) => t.competencies)).size;
    const stories = v.kept.filter((t) => t.story).length;
    console.log(`${id} tags=${v.kept.length} dropped=${v.dropped} competencies=${comps} stories=${stories} ms=${Date.now() - t0}`);
  } catch (e) {
    failed++;
    console.log(`${id} FAILED: ${(e as Error).name} ${(e as { kind?: string }).kind ?? ""} ms=${Date.now() - t0}`);
  }
}
process.exit(failed ? 1 : 0);
