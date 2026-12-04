// One live run of the real-interview notes job with the real LLM (claude -p): the question pass, then the notes.
// Not part of any check script. Prints counts and timings only: never company, names, question or transcript text.
//
//   pnpm exec tsx scripts/smoke-real-notes.ts <session-id>       a session in the LIVE data dir that is in needs_input
//                                                                 (picks the guessed voice and writes its notes there)
//   pnpm exec tsx scripts/smoke-real-notes.ts --m4a <file>       temp data dir: imports the file with whisper and the
//                                                                 diarizer (as an upload would), then the same steps
//   pnpm exec tsx scripts/smoke-real-notes.ts --fixture          temp data dir: scripts/fixtures/real/notes-raw.json
//                                                                 (no audio tools needed)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "../server/config.ts";
import { createSession, getSession, readJsonArtifact, updateSession, writeArtifact } from "../server/store.ts";
import { Feedback as FeedbackSchema, Plan as PlanSchema, RealSpec, SetupInput } from "../server/types.ts";
import type { JobProgress } from "../server/types.ts";
import { REAL_UPLOAD_TMP, realDir, writeRealOpts } from "../server/real.ts";
import { defaultDeps, runImport, speakersViewFor, submitSpeakers, waitRealNotes } from "../server/real-flow.ts";

const args = process.argv.slice(2);
const enqueue = async <T,>(f: () => Promise<T>) => f();
let tmp: string | null = null;

function tempDir(): void {
  const realData = config.dataDir;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-real-notes-"));
  (config as { dataDir: string }).dataDir = path.join(tmp, "data");
  fs.mkdirSync(config.dataDir, { recursive: true });
  // Models are linked read-only from the real data dir (as smoke-real.ts does).
  try { fs.symlinkSync(path.join(realData, "models"), path.join(config.dataDir, "models")); } catch { /* no models: tools report unavailable */ }
}

function newRealSession(): string {
  const input = SetupInput.parse({
    company: "Smoke Test Co", role: "Senior Product Manager", round: "hiring_manager", difficulty: "realistic", length_min: 30,
    voice_id: "nolan", share_background_summary: false, check_against_career_history: false,
  });
  const s = createSession(input, "Real interview · smoke test");
  const now = new Date().toISOString();
  updateSession(s.id, {
    real: RealSpec.parse({
      real_round: "hiring_manager", real_date: now.slice(0, 10), interviewer_title: null, source: "recording",
      recording_consent_at: now, claude_consent_at: now, hide_names: [], speakers: null, engine: null,
    }),
    status: "analyzing",
  });
  return s.id;
}

async function main(): Promise<number> {
  let id: string;
  if (args[0] === "--fixture") {
    tempDir();
    id = newRealSession();
    writeArtifact(id, "real_raw.json", JSON.parse(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "fixtures", "real", "notes-raw.json"), "utf8")));
    updateSession(id, { status: "needs_input", real: { ...getSession(id)!.real!, speakers: { mode: "diarized", labels: ["A", "B"], me: null } } });
  } else if (args[0] === "--m4a" && args[1]) {
    const file = path.resolve(args[1]);
    tempDir();
    id = newRealSession();
    writeRealOpts(id, { channel_split: false });
    fs.copyFileSync(file, path.join(realDir(id), REAL_UPLOAD_TMP));
    const t = Date.now();
    await runImport(id, defaultDeps());
    console.log(`import status=${getSession(id)?.status} ms=${Date.now() - t}`);
  } else if (args[0] && !args[0].startsWith("--")) {
    id = args[0];
  } else {
    console.log("usage: smoke-real-notes.ts <session-id> | --m4a <file> | --fixture");
    return 2;
  }

  const s = getSession(id);
  if (!s?.real) { console.log("not a real interview session"); return 1; }
  if (s.status !== "needs_input") { console.log(`status is ${s.status}, expected needs_input`); return 1; }
  const view = speakersViewFor(id);
  const me = view.guess ?? view.speakers[0]?.label;
  if (!me) { console.log("no voices"); return 1; }
  console.log(`voices=${view.speakers.length} mode=${view.mode} picked=guess:${view.guess ? 1 : 0} turns=${view.turns.length}`);

  const t0 = Date.now();
  submitSpeakers(id, { me }, enqueue);
  await waitRealNotes(id);
  const ms = Date.now() - t0;

  const after = getSession(id)!;
  const plan = PlanSchema.safeParse(readJsonArtifact<unknown>(id, "plan.json"));
  const fb = FeedbackSchema.safeParse(readJsonArtifact<unknown>(id, "feedback.json"));
  const job = readJsonArtifact<JobProgress>(id, "job.json");
  const steps = (job?.steps ?? []).map((x) => `${x.key}:${x.state}:${x.started_at && x.ended_at ? Date.parse(x.ended_at) - Date.parse(x.started_at) : "-"}`).join(",");
  console.log(`status=${after.status} error_stage=${after.error?.stage ?? "-"} session_outcome=${after.outcome ?? "null"}`);
  console.log(`questions_kept=${plan.success ? plan.data.questions.length : 0}`
    + ` went_well=${fb.success ? fb.data.went_well.length : 0} improvements=${fb.success ? fb.data.improvements.length : 0}`
    + ` gaps=${fb.success ? fb.data.gaps.length : 0} outcome=${fb.success ? fb.data.overall.outcome : "-"} enough_signal=${fb.success ? fb.data.enough_signal : "-"} ms=${ms}`);
  console.log(`steps=${steps}`);
  return after.status === "done" ? 0 : 1;
}

const code = await main().catch((e) => { console.log(`failed: ${e instanceof Error ? e.name : "error"}`); return 1; });
if (tmp && !args.includes("--keep")) fs.rmSync(tmp, { recursive: true, force: true });
else if (tmp) console.log(`kept temp dir (delete it yourself): ${tmp}`);
process.exit(code);
